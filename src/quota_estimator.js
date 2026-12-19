/* Локальный оценщик расхода и остатка квот для корпоративных аккаунтов Antigravity и Gemini Workspace.
 * - Antigravity (ag_usage_ledger.json): инкрементально читает transcript.jsonl по byte offset и считает мега-юниты шагов
 * - Gemini Workspace (gemini_workspace_quota.json): учитывает реальные запросы пользователей по весу модели и объёму текста
 * - Единые скользящие окна 5ч и 7д (~XX%), расчёт времени возврата квоты и автокалибровка потолка по реальным 429
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');

const FIVE_H_MS = 5 * 60 * 60 * 1000;
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const PRUNE_AGE_MS = 8 * 24 * 60 * 60 * 1000;
const BUCKET_MS = 15 * 60 * 1000;

// Базовые стартовые ёмкости для уровня AI Pro (1.0x), откалиброванные по реальным логам Antigravity:
// 5ч окно AI Pro ≈ 24 мега-юнита, недельное окно AI Pro ≈ 115 мега-юнитов.
// Для Team Premium / Enterprise применяется множитель 5.0x (120 / 575 мега-юнитов),
// для Team Standard — 1.0x (24 / 115 мега-юнитов).
const DEFAULT_PRO_5H = 24;
const DEFAULT_PRO_WEEK = 115;

// Стартовые ёмкости для Gemini Workspace / Enterprise (в взвешенных запрос-юнитах):
// базовый ориентир Workspace = 100 ед. за 5ч / 500 ед. за 7д; Enterprise = 1.6x (160 / 800 ед.).
const DEFAULT_GEM_WS_5H = 100;
const DEFAULT_GEM_WS_WEEK = 500;
const DEFAULT_GEM_ENT_MULT = 1.6;
const DEFAULT_LIMIT_COOLDOWN_MS = 60 * 60 * 1000;
const GEM_DEDUP_WINDOW_MS = 3000;
const MAX_RECENT_GEM_EVENTS = 30;

const EMA_ALPHA_PRO = 0.35;
const EMA_ALPHA_429 = 0.45;
const MIN_DELTA_PCT_CALIB = 0.03;

const DEFAULT_BRAIN_DIR = path.join(os.homedir(), '.gemini', 'antigravity', 'brain');

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function round6(v) {
  return Math.round((Number(v) || 0) * 1e6) / 1e6;
}

/** Относительный весовой коэффициент стоимости модели Antigravity. */
function modelWeight(model) {
  const m = String(model || '').toLowerCase();
  if (/neon|ultra|\bpro\b/.test(m)) {
    if (/xhigh|extra/.test(m)) return 3.0;
    if (/high/.test(m)) return 2.5;
    if (/medium|low/.test(m)) return 2.0;
    return 2.5;
  }
  if (/carbon/.test(m)) return 1.5;
  if (/helium/.test(m)) return 0.8;
  if (/hydrogen|flash|lite/.test(m)) return 0.4;
  return 1.0;
}

/** Считает стоимость одного шага PLANNER_RESPONSE в мега-юнитах. */
function calcStepUnits(model, inputTokens, cacheReadTokens, outputTokens) {
  const inp = Math.max(0, Number(inputTokens) || 0);
  const cache = Math.max(0, Number(cacheReadTokens) || 0);
  const out = Math.max(0, Number(outputTokens) || 0);
  const effTokens = inp + cache * 0.1 + out * 4;
  if (effTokens <= 0) return 0;
  return (effTokens * modelWeight(model)) / 1_000_000;
}

function createEmptyLedger() {
  return {
    version: 1,
    initialized: false,
    fileOffsets: {},
    accounts: {},
    calibration: {
      pro5h: DEFAULT_PRO_5H,
      proWeek: DEFAULT_PRO_WEEK,
      pro5hSamples: 0,
      proWeekSamples: 0,
      teamPremium5h: null,
      teamPremiumWeek: null,
      teamStandard5h: null,
      teamStandardWeek: null,
      enterprise5h: null,
      enterpriseWeek: null,
      samples429: 0,
      updatedAt: 0,
    },
    consumerSnapshots: {},
  };
}

function normalizeLedger(raw) {
  const base = createEmptyLedger();
  if (!raw || typeof raw !== 'object') return base;
  base.initialized = !!raw.initialized;
  base.fileOffsets = (raw.fileOffsets && typeof raw.fileOffsets === 'object') ? raw.fileOffsets : {};
  base.accounts = (raw.accounts && typeof raw.accounts === 'object') ? raw.accounts : {};
  base.consumerSnapshots = (raw.consumerSnapshots && typeof raw.consumerSnapshots === 'object') ? raw.consumerSnapshots : {};
  if (raw.calibration && typeof raw.calibration === 'object') {
    base.calibration = Object.assign(base.calibration, raw.calibration);
  }
  if (!isFinite(base.calibration.pro5h) || base.calibration.pro5h <= 0) base.calibration.pro5h = DEFAULT_PRO_5H;
  if (!isFinite(base.calibration.proWeek) || base.calibration.proWeek <= 0) base.calibration.proWeek = DEFAULT_PRO_WEEK;
  return base;
}

function loadLedger(ledgerFile) {
  try {
    if (!ledgerFile || !fs.existsSync(ledgerFile)) return createEmptyLedger();
    const txt = fs.readFileSync(ledgerFile, 'utf8').replace(/^\uFEFF/, '');
    return normalizeLedger(JSON.parse(txt));
  } catch (e) {
    return createEmptyLedger();
  }
}

function saveLedger(ledgerFile, ledger) {
  if (!ledgerFile) return;
  try {
    fs.mkdirSync(path.dirname(ledgerFile), { recursive: true });
    const tmp = ledgerFile + '.' + process.pid + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(ledger, null, 2), 'utf8');
    fs.renameSync(tmp, ledgerFile);
  } catch (e) {
    try { fs.writeFileSync(ledgerFile, JSON.stringify(ledger, null, 2), 'utf8'); } catch (e2) { /* ignore */ }
  }
}

/** Определяет категорию тарифа (для выбора множителя и слота 429-калибровки). */
function resolveTierBucketKey(planInfo) {
  const p = planInfo || {};
  const kind = String(p.accountKind || '').toLowerCase();
  const id = String(p.planTierId || '').toLowerCase();
  const name = String(p.planName || '').toLowerCase();
  if (id === 'ws-gemini-teams-standard-tier' || /team\s*(standard|std)/i.test(name)) {
    return { key: 'teamStandard', mult: 1.0 };
  }
  if (kind === 'enterprise' || /enterprise/i.test(id) || /enterprise/i.test(name)) {
    return { key: 'enterprise', mult: 5.0 };
  }
  if (kind === 'workspace_payg' || /payg/i.test(id) || /payg/i.test(name)) {
    return { key: 'teamPremium', mult: 5.0 };
  }
  // Team Premium и прочие корпоративные Team по умолчанию 5.0x от AI Pro
  return { key: 'teamPremium', mult: 5.0 };
}

/** Множитель consumer-тарифа относительно AI Pro (1.0x) для автокалибровки. */
function consumerScaleForPro(planInfo) {
  const p = planInfo || {};
  const id = String(p.planTierId || '').toLowerCase();
  const name = String(p.planName || '').toLowerCase();
  if (id === 'g1-pro-tier' || /\bai\s+pro\b/i.test(name)) return 1.0;
  if (id === 'g1-ultra-tier' || /\bai\s+ultra\b/i.test(name)) {
    if (/lite/i.test(id) || /lite/i.test(name)) return 2.5;
    return 5.0;
  }
  return 0; // Starter / AI Plus не используем для калибровки шкалы Pro
}

/** Извлекает хронологию активных аккаунтов из panel.log для точного первичного backfill. */
function parseSwitchTimeline(logFile, knownEmails) {
  const timeline = [];
  if (!logFile || !fs.existsSync(logFile)) return timeline;
  const canonical = new Map();
  for (const em of (knownEmails || [])) {
    if (em) canonical.set(String(em).trim().toLowerCase(), String(em).trim());
  }
  try {
    const lines = fs.readFileSync(logFile, 'utf8').split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!line || line.indexOf('[ag]') === -1) continue;
      const m = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z)\s+\[ag\]\s+(?:switched to|keep-alive:.*для)\s+([^\s(,]+@[^\s(,]+)/i.exec(line);
      if (!m) continue;
      const ts = Date.parse(m[1]);
      if (!isFinite(ts)) continue;
      const rawEm = m[2].trim();
      const email = canonical.get(rawEm.toLowerCase()) || rawEm;
      timeline.push({ ts, email });
    }
    timeline.sort((a, b) => a.ts - b.ts);
  } catch (e) { /* ignore */ }
  return timeline;
}

function lookupTimelineEmail(timeline, ts) {
  if (!timeline || !timeline.length) return '';
  let lo = 0;
  let hi = timeline.length - 1;
  let idx = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (timeline[mid].ts <= ts) {
      idx = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return idx >= 0 ? timeline[idx].email : '';
}

function ensureAccountRecord(ledger, email) {
  const key = String(email || '').trim();
  if (!key) return null;
  if (!ledger.accounts[key] || typeof ledger.accounts[key] !== 'object') {
    ledger.accounts[key] = { buckets: [], totalUnits: 0 };
  }
  const rec = ledger.accounts[key];
  if (!Array.isArray(rec.buckets)) rec.buckets = [];
  if (!isFinite(rec.totalUnits)) {
    rec.totalUnits = rec.buckets.reduce((s, b) => s + (Number(b && b.units) || 0), 0);
  }
  return rec;
}

/** Добавляет одно событие PLANNER_RESPONSE в 15-минутный бакет аккаунта. */
function addEventToLedger(ledger, email, ev) {
  const rec = ensureAccountRecord(ledger, email);
  if (!rec) return false;
  const bTs = Math.floor(ev.ts / BUCKET_MS) * BUCKET_MS;
  let bucket = null;
  // Обычно события идут хронологически — проверяем с конца
  for (let i = rec.buckets.length - 1; i >= 0; i--) {
    if (rec.buckets[i].ts === bTs) {
      bucket = rec.buckets[i];
      break;
    }
    if (rec.buckets[i].ts < bTs) break;
  }
  if (!bucket) {
    bucket = { ts: bTs, units: 0, calls: 0, inTok: 0, cacheTok: 0, outTok: 0, byModel: {} };
    rec.buckets.push(bucket);
    if (rec.buckets.length > 1 && rec.buckets[rec.buckets.length - 2].ts > bTs) {
      rec.buckets.sort((a, b) => a.ts - b.ts);
    }
  }
  bucket.units = round6(bucket.units + ev.units);
  bucket.calls += 1;
  bucket.inTok += ev.inTok;
  bucket.cacheTok += ev.cacheTok;
  bucket.outTok += ev.outTok;
  if (ev.model) {
    bucket.byModel = bucket.byModel || {};
    bucket.byModel[ev.model] = round6((bucket.byModel[ev.model] || 0) + ev.units);
  }
  rec.totalUnits = round6((rec.totalUnits || 0) + ev.units);
  return true;
}

/** Удаляет бакеты и оффсеты старше 8 дней. */
function pruneLedger(ledger, now) {
  const t = now || Date.now();
  const cutoff = t - PRUNE_AGE_MS;
  let changed = false;
  for (const em of Object.keys(ledger.accounts || {})) {
    const rec = ledger.accounts[em];
    if (!rec || !Array.isArray(rec.buckets)) continue;
    const before = rec.buckets.length;
    rec.buckets = rec.buckets.filter((b) => b && typeof b.ts === 'number' && b.ts >= cutoff);
    if (rec.buckets.length !== before) changed = true;
  }
  for (const convId of Object.keys(ledger.fileOffsets || {})) {
    const fo = ledger.fileOffsets[convId];
    if (!fo || (fo.mtimeMs && (t - fo.mtimeMs) > PRUNE_AGE_MS + 86400000)) {
      delete ledger.fileOffsets[convId];
      changed = true;
    }
  }
  return changed;
}

/** Читает новые полные строки JSONL с указанного byte offset (не трогая незавершённый хвост без \n). */
function readNewJsonlChunk(filePath, startOffset, fileSize) {
  const len = fileSize - startOffset;
  if (len <= 0) return { lines: [], nextOffset: startOffset };
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.allocUnsafe(len);
    let totalRead = 0;
    while (totalRead < len) {
      const n = fs.readSync(fd, buf, totalRead, len - totalRead, startOffset + totalRead);
      if (n <= 0) break;
      totalRead += n;
    }
    if (totalRead <= 0) return { lines: [], nextOffset: startOffset };
    const slice = totalRead === len ? buf : buf.subarray(0, totalRead);
    const lastNl = slice.lastIndexOf(0x0a); // '\n'
    if (lastNl < 0) {
      // Строка ещё не дописана Antigravity — вернёмся на следующем тике
      return { lines: [], nextOffset: startOffset };
    }
    const text = slice.subarray(0, lastNl).toString('utf8');
    return {
      lines: text.split(/\r?\n/),
      nextOffset: startOffset + lastNl + 1,
    };
  } finally {
    try { fs.closeSync(fd); } catch (e) { /* ignore */ }
  }
}

/**
 * Инкрементально сканирует transcript.jsonl в папке brain и дозаписывает расход в ledger.
 * При первом запуске (!ledger.initialized) выполняет одноразовый backfill по panel.log.
 */
function syncTranscripts(ledger, opts) {
  const o = opts || {};
  const now = typeof o.now === 'number' ? o.now : Date.now();
  const brainDir = o.brainDir || DEFAULT_BRAIN_DIR;
  const activeEmail = String(o.activeEmail || '').trim();
  const prevActiveEmail = String(o.prevActiveEmail || '').trim();
  const lastSwitchAt = Number(o.lastSwitchAt) || 0;
  const isFirstInit = !ledger.initialized;

  // Не двигаем fileOffsets, пока не определён активный аккаунт (иначе новые шаги потеряются)
  if (!activeEmail) {
    return { dirty: false, newEvents: 0 };
  }

  const knownEmails = Array.isArray(o.knownEmails) ? o.knownEmails.slice() : [];
  if (activeEmail) knownEmails.push(activeEmail);
  if (prevActiveEmail) knownEmails.push(prevActiveEmail);
  const canonical = new Map();
  for (const em of knownEmails) {
    if (em) canonical.set(String(em).trim().toLowerCase(), String(em).trim());
  }

  let timeline = null;
  if (isFirstInit && o.logFile) {
    timeline = parseSwitchTimeline(o.logFile, knownEmails);
  }

  let dirty = pruneLedger(ledger, now);
  let newEvents = 0;

  if (!fs.existsSync(brainDir)) {
    if (isFirstInit) { ledger.initialized = true; dirty = true; }
    return { dirty, newEvents };
  }

  let dirs;
  try { dirs = fs.readdirSync(brainDir); } catch (e) { return { dirty, newEvents }; }

  for (let d = 0; d < dirs.length; d++) {
    const convId = dirs[d];
    const filePath = path.join(brainDir, convId, '.system_generated', 'logs', 'transcript.jsonl');
    let st;
    try { st = fs.statSync(filePath); } catch (e) { continue; }
    if (!st.isFile()) continue;
    if (now - st.mtimeMs > PRUNE_AGE_MS) continue;

    const prev = ledger.fileOffsets[convId];
    if (prev && prev.size === st.size && prev.mtimeMs === st.mtimeMs && prev.offset === st.size) {
      continue;
    }

    let startOffset = (prev && typeof prev.offset === 'number') ? prev.offset : 0;
    let lastStep = (prev && typeof prev.lastStep === 'number') ? prev.lastStep : -1;
    if (st.size < startOffset) {
      startOffset = 0;
      lastStep = -1;
    }

    let chunk;
    try {
      chunk = readNewJsonlChunk(filePath, startOffset, st.size);
    } catch (e) {
      continue;
    }

    for (let i = 0; i < chunk.lines.length; i++) {
      const line = chunk.lines[i];
      if (!line || line.indexOf('PLANNER_RESPONSE') === -1) continue;
      let obj;
      try { obj = JSON.parse(line); } catch (e) { continue; }
      if (!obj || obj.type !== 'PLANNER_RESPONSE' || !obj.model) continue;

      const stepIdx = typeof obj.step_index === 'number' ? obj.step_index : null;
      if (stepIdx !== null && stepIdx <= lastStep) continue;
      if (stepIdx !== null && stepIdx > lastStep) lastStep = stepIdx;

      const ts = Date.parse(obj.created_at);
      if (!isFinite(ts) || (now - ts) > PRUNE_AGE_MS) continue;

      const inTok = Math.max(0, Number(obj.input_tokens) || 0);
      const cacheTok = Math.max(0, Number(obj.cache_read_tokens) || 0);
      const outTok = Math.max(0, Number(obj.output_tokens) || 0);
      const units = calcStepUnits(obj.model, inTok, cacheTok, outTok);
      if (units <= 0 && inTok === 0 && cacheTok === 0 && outTok === 0) continue;

      let owner = '';
      if (isFirstInit) {
        owner = lookupTimelineEmail(timeline, ts);
        // Если panel.log пуст/отсутствует, события из текущего 5ч окна после lastSwitchAt относим к активному аккаунту
        if (!owner && activeEmail && (!timeline || timeline.length === 0) && (now - ts) <= FIVE_H_MS) {
          if (!lastSwitchAt || ts >= lastSwitchAt - 3000) owner = activeEmail;
        }
      } else {
        if (lastSwitchAt > 0 && ts < lastSwitchAt - 3000) {
          // Событие произошло до последнего переключения — никогда не вешаем его на новый аккаунт
          owner = prevActiveEmail || '';
        } else {
          owner = activeEmail;
        }
      }
      if (!owner) continue;
      owner = canonical.get(owner.toLowerCase()) || owner;

      addEventToLedger(ledger, owner, { ts, model: String(obj.model), units, inTok, cacheTok, outTok });
      newEvents++;
      dirty = true;
    }

    if (
      !prev ||
      prev.offset !== chunk.nextOffset ||
      prev.size !== st.size ||
      prev.mtimeMs !== st.mtimeMs ||
      prev.lastStep !== lastStep
    ) {
      ledger.fileOffsets[convId] = {
        offset: chunk.nextOffset,
        size: st.size,
        mtimeMs: st.mtimeMs,
        lastStep,
      };
      dirty = true;
    }
  }

  if (isFirstInit) {
    ledger.initialized = true;
    dirty = true;
  }

  return { dirty, newEvents };
}

/** Возвращает агрегированный расход аккаунта в скользящих окнах 5ч и 7д. */
function summarizeAccountUsage(ledger, email, now) {
  const t = now || Date.now();
  const rec = (ledger && ledger.accounts && ledger.accounts[email]) || null;
  const buckets = (rec && Array.isArray(rec.buckets)) ? rec.buckets : [];
  const cutoff5h = t - FIVE_H_MS;
  const cutoffWeek = t - WEEK_MS;

  let used5hUnits = 0, calls5h = 0, inTok5h = 0, cacheTok5h = 0, outTok5h = 0, earliest5hTs = 0;
  let usedWeekUnits = 0, callsWeek = 0, inTokWeek = 0, cacheTokWeek = 0, outTokWeek = 0, earliestWeekTs = 0;

  for (let i = 0; i < buckets.length; i++) {
    const b = buckets[i];
    if (!b || typeof b.ts !== 'number') continue;
    const bEnd = b.ts + BUCKET_MS;
    if (bEnd > cutoffWeek) {
      const u = Number(b.units) || 0;
      usedWeekUnits += u;
      callsWeek += Number(b.calls) || 0;
      inTokWeek += Number(b.inTok) || 0;
      cacheTokWeek += Number(b.cacheTok) || 0;
      outTokWeek += Number(b.outTok) || 0;
      if (u > 0 && (!earliestWeekTs || b.ts < earliestWeekTs)) earliestWeekTs = b.ts;
    }
    if (bEnd > cutoff5h) {
      const u = Number(b.units) || 0;
      used5hUnits += u;
      calls5h += Number(b.calls) || 0;
      inTok5h += Number(b.inTok) || 0;
      cacheTok5h += Number(b.cacheTok) || 0;
      outTok5h += Number(b.outTok) || 0;
      if (u > 0 && (!earliest5hTs || b.ts < earliest5hTs)) earliest5hTs = b.ts;
    }
  }

  return {
    totalUnits: rec ? (Number(rec.totalUnits) || 0) : 0,
    used5hUnits: round6(used5hUnits),
    calls5h,
    inTok5h,
    cacheTok5h,
    outTok5h,
    earliest5hTs,
    usedWeekUnits: round6(usedWeekUnits),
    callsWeek,
    inTokWeek,
    cacheTokWeek,
    outTokWeek,
    earliestWeekTs,
  };
}

/** Рассчитывает примерный остаток 5ч и нед (~XX%) для корпоративного аккаунта. */
function estimateAccountQuota(ledger, email, info, now) {
  const t = now || Date.now();
  const meta = info || {};
  const cal = (ledger && ledger.calibration) || createEmptyLedger().calibration;
  const tier = resolveTierBucketKey(meta);

  const direct5h = cal[tier.key + '5h'];
  const directWeek = cal[tier.key + 'Week'];
  const cap5h = (typeof direct5h === 'number' && direct5h > 0) ? direct5h : (cal.pro5h * tier.mult);
  const capWeek = (typeof directWeek === 'number' && directWeek > 0) ? directWeek : (cal.proWeek * tier.mult);

  let calibrationSource = 'default';
  if ((typeof direct5h === 'number' && direct5h > 0) || (typeof directWeek === 'number' && directWeek > 0)) {
    calibrationSource = 'calibrated_429';
  } else if ((cal.pro5hSamples || 0) > 0 || (cal.proWeekSamples || 0) > 0) {
    calibrationSource = 'calibrated_pro';
  }

  const s = summarizeAccountUsage(ledger, email, t);
  let pct5h = cap5h > 0 ? clamp(1 - s.used5hUnits / cap5h, 0, 1) : 1;
  let pctWeek = capWeek > 0 ? clamp(1 - s.usedWeekUnits / capWeek, 0, 1) : 1;
  let reset5h = s.earliest5hTs ? new Date(s.earliest5hTs + BUCKET_MS + FIVE_H_MS).toISOString() : '';
  let resetWeek = s.earliestWeekTs ? new Date(s.earliestWeekTs + BUCKET_MS + WEEK_MS).toISOString() : '';

  const exMs = meta.exhaustedUntil ? Date.parse(meta.exhaustedUntil) : NaN;
  const exActive = isFinite(exMs) && exMs > t;
  if (exActive) {
    pct5h = 0;
    reset5h = new Date(exMs).toISOString();
    if ((exMs - t) > 12 * 60 * 60 * 1000) {
      pctWeek = 0;
      resetWeek = new Date(exMs).toISOString();
    }
  }

  return {
    fiveh: { pct: round6(pct5h), reset: reset5h, estimated: true },
    weekly: { pct: round6(pctWeek), reset: resetWeek, estimated: true },
    estimated: true,
    calibrationSource,
    cap5h: Math.round(cap5h * 10) / 10,
    capWeek: Math.round(capWeek * 10) / 10,
    stats: {
      used5hUnits: Math.round(s.used5hUnits * 100) / 100,
      calls5h: s.calls5h,
      inTok5h: s.inTok5h,
      cacheTok5h: s.cacheTok5h,
      outTok5h: s.outTok5h,
      usedWeekUnits: Math.round(s.usedWeekUnits * 100) / 100,
      callsWeek: s.callsWeek,
      inTokWeek: s.inTokWeek,
      cacheTokWeek: s.cacheTokWeek,
      outTokWeek: s.outTokWeek,
    },
  };
}

function sameResetWindow(r1, r2) {
  if (!r1 || !r2) return false;
  const t1 = Date.parse(r1);
  const t2 = Date.parse(r2);
  if (!isFinite(t1) || !isFinite(t2)) return r1 === r2;
  return Math.abs(t1 - t2) <= 3 * 60 * 1000;
}

/**
 * Автокалибровка уровня 1: по двум замерам официальной квоты consumer-аккаунта (AI Pro / AI Ultra)
 * внутри одного окна сброса (Δpct >= 3% и локальный Δunits > 0).
 */
function observeConsumerQuota(ledger, email, info, now) {
  if (!ledger || !email || !info) return false;
  const scale = consumerScaleForPro(info);
  if (scale <= 0) return false;

  const t = now || Date.now();
  const s = summarizeAccountUsage(ledger, email, t);
  ledger.consumerSnapshots = ledger.consumerSnapshots || {};
  const snap = ledger.consumerSnapshots[email] || {};
  ledger.consumerSnapshots[email] = snap;

  let changed = false;
  const windows = [
    { key: 'fiveh', q: info.fiveh, calField: 'pro5h', sampleField: 'pro5hSamples', minCap: 4, maxCap: 250 },
    { key: 'weekly', q: info.weekly, calField: 'proWeek', sampleField: 'proWeekSamples', minCap: 20, maxCap: 1500 },
  ];

  for (const w of windows) {
    if (!w.q || w.q.estimated || typeof w.q.pct !== 'number') continue;
    const curPct = clamp(w.q.pct, 0, 1);
    const curReset = String(w.q.reset || '');
    const prev = snap[w.key];

    if (!prev || !curReset || !sameResetWindow(prev.reset, curReset) || curPct > prev.pct + 0.01) {
      // Первое наблюдение или произошёл сброс окна — сохраняем новую опорную точку
      snap[w.key] = { pct: curPct, reset: curReset, totalUnits: s.totalUnits, at: t };
      changed = true;
      continue;
    }

    const deltaPct = prev.pct - curPct;
    const deltaUnits = s.totalUnits - (Number(prev.totalUnits) || 0);
    if (deltaPct >= MIN_DELTA_PCT_CALIB && deltaUnits > 0.05) {
      const observedCap = (deltaUnits / deltaPct) / scale;
      if (isFinite(observedCap) && observedCap >= w.minCap && observedCap <= w.maxCap) {
        const curCap = Number(ledger.calibration[w.calField]) || (w.key === 'fiveh' ? DEFAULT_PRO_5H : DEFAULT_PRO_WEEK);
        const nextCap = curCap * (1 - EMA_ALPHA_PRO) + observedCap * EMA_ALPHA_PRO;
        ledger.calibration[w.calField] = Math.round(nextCap * 100) / 100;
        ledger.calibration[w.sampleField] = (ledger.calibration[w.sampleField] || 0) + 1;
        ledger.calibration.updatedAt = t;
      }
      snap[w.key] = { pct: curPct, reset: curReset, totalUnits: s.totalUnits, at: t };
      changed = true;
    }
  }
  return changed;
}

/**
 * Автокалибровка уровня 2: при реальном 429 / QUOTA_EXHAUSTED на корпоративном аккаунте
 * фиксирует фактический потолок из накопленного расхода за 5ч (или 7д при длинном сбросе).
 */
function observeTeamLimitHit(ledger, email, info, now) {
  if (!ledger || !email || !info) return false;
  const t = now || Date.now();
  const s = summarizeAccountUsage(ledger, email, t);
  const tier = resolveTierBucketKey(info);
  const cal = ledger.calibration;
  const exMs = info.exhaustedUntil ? Date.parse(info.exhaustedUntil) : NaN;
  const isLongReset = isFinite(exMs) && (exMs - t) > 12 * 60 * 60 * 1000;

  let changed = false;
  if (!isLongReset && s.used5hUnits >= 2) {
    const field = tier.key + '5h';
    const observed = clamp(s.used5hUnits, 10, 1500);
    const prev = (typeof cal[field] === 'number' && cal[field] > 0) ? cal[field] : (cal.pro5h * tier.mult);
    cal[field] = Math.round((prev * (1 - EMA_ALPHA_429) + observed * EMA_ALPHA_429) * 100) / 100;
    cal.samples429 = (cal.samples429 || 0) + 1;
    cal.updatedAt = t;
    changed = true;
  } else if (isLongReset && s.usedWeekUnits >= 10) {
    const field = tier.key + 'Week';
    const observed = clamp(s.usedWeekUnits, 50, 8000);
    const prev = (typeof cal[field] === 'number' && cal[field] > 0) ? cal[field] : (cal.proWeek * tier.mult);
    cal[field] = Math.round((prev * (1 - EMA_ALPHA_429) + observed * EMA_ALPHA_429) * 100) / 100;
    cal.samples429 = (cal.samples429 || 0) + 1;
    cal.updatedAt = t;
    changed = true;
  }
  return changed;
}

// ===========================================================================
// Неймспейс Gemini Workspace (gemini_workspace_quota.json)
// ===========================================================================

function normGemEmail(email) {
  return String(email || '').trim().toLowerCase();
}

/** Определяет, является ли промпт служебной задачей самого свитчера (generateAiBrief / СЛУЖЕБНАЯ ЗАДАЧА). */
function isGeminiServicePrompt(input) {
  if (!input) return false;
  if (typeof input === 'object') {
    if (input.isService === true) return true;
    if (String(input.source || '').toLowerCase() === 'generateaibrief') return true;
    const txt = String(input.promptText || input.text || input.promptSnippet || '');
    return isGeminiServicePrompt(txt);
  }
  const s = String(input);
  if (!s) return false;
  return /СЛУЖЕБНАЯ\s+ЗАДАЧА\s*\(перенос\s+контекста|СЛУЖЕБНАЯ\s+ЗАДАЧА|Проанализируй\s+АБСОЛЮТНО\s+ВЕСЬ\s+наш\s+текущий\s+диалог|generateAiBrief/i.test(s);
}

/** Весовой коэффициент модели/режима в веб-интерфейсе Gemini (Pro/Thinking выше Fast/Flash). */
function geminiModelWeight(model) {
  const m = String(model || '').toLowerCase();
  if (/deep\s*research|\bultra\b/.test(m)) return 3.0;
  if (/\bpro\b|think|рассужд|думающ|advanced|эксперимент/.test(m)) return 2.0;
  if (/\bfast\b|\bflash\b|\blite\b|быстр/.test(m)) return 0.6;
  return 1.0;
}

/** Оценивает условные токены (~chars/4) и взвешенные юниты одного запроса в Gemini. */
function calcGeminiPromptUnits(model, promptChars, responseChars) {
  const pChars = Math.max(0, Math.round(Number(promptChars) || 0));
  const rChars = Math.max(0, Math.round(Number(responseChars) || 0));
  const inTok = pChars > 0 ? Math.max(1, Math.round(pChars / 4)) : 0;
  const outTok = rChars > 0 ? Math.max(1, Math.round(rChars / 4)) : 0;
  const weight = geminiModelWeight(model);
  const sizeFactor = clamp(1 + (inTok + outTok * 1.5) / 16000, 1.0, 2.5);
  const units = round6(weight * sizeFactor);
  return {
    units,
    weight,
    inTok,
    outTok,
    promptChars: pChars,
    responseChars: rChars,
  };
}

function createGeminiWorkspaceLedger() {
  return {
    version: 1,
    namespace: 'gemini_workspace',
    initialized: true,
    accounts: {},
    calibration: {
      base5h: DEFAULT_GEM_WS_5H,
      baseWeek: DEFAULT_GEM_WS_WEEK,
      workspace5h: null,
      workspaceWeek: null,
      enterprise5h: null,
      enterpriseWeek: null,
      samples429: 0,
      updatedAt: 0,
    },
  };
}

function normalizeGeminiWorkspaceLedger(raw) {
  const base = createGeminiWorkspaceLedger();
  if (!raw || typeof raw !== 'object') return base;
  base.initialized = raw.initialized !== false;
  base.accounts = (raw.accounts && typeof raw.accounts === 'object') ? raw.accounts : {};
  if (raw.calibration && typeof raw.calibration === 'object') {
    base.calibration = Object.assign(base.calibration, raw.calibration);
  }
  if (!isFinite(base.calibration.base5h) || base.calibration.base5h <= 0) {
    base.calibration.base5h = DEFAULT_GEM_WS_5H;
  }
  if (!isFinite(base.calibration.baseWeek) || base.calibration.baseWeek <= 0) {
    base.calibration.baseWeek = DEFAULT_GEM_WS_WEEK;
  }
  return base;
}

function loadGeminiWorkspaceLedger(ledgerFile) {
  try {
    if (!ledgerFile || !fs.existsSync(ledgerFile)) return createGeminiWorkspaceLedger();
    const txt = fs.readFileSync(ledgerFile, 'utf8').replace(/^\uFEFF/, '');
    return normalizeGeminiWorkspaceLedger(JSON.parse(txt));
  } catch (e) {
    return createGeminiWorkspaceLedger();
  }
}

function saveGeminiWorkspaceLedger(ledgerFile, ledger) {
  saveLedger(ledgerFile, ledger);
}

function resolveGeminiTierSlot(info) {
  const p = info || {};
  const kind = String(p.accountKind || p.tier || '').toLowerCase();
  const isEnt = Boolean(
    p.isEnterprise ||
    kind === 'enterprise' ||
    /business\.gemini\.google/i.test(String(p.baseUrl || ''))
  );
  return isEnt
    ? { key: 'enterprise', mult: DEFAULT_GEM_ENT_MULT }
    : { key: 'workspace', mult: 1.0 };
}

/** Парсит время сброса лимита из текста ошибки/тоста Gemini (RU + EN) в ISO-строку. */
function parseLimitResetText(text, now) {
  if (!text) return '';
  const t = typeof now === 'number' ? now : Date.now();
  const s = String(text);

  // 1. Явная ISO-дата
  let m = s.match(/(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))/);
  if (m) {
    const ms = Date.parse(m[1]);
    if (isFinite(ms) && ms > t) return new Date(ms).toISOString();
  }

  // 2. Относительная длительность ("через 2 ч 30 мин", "in 45 minutes", "after 3 hours")
  m = s.match(/(?:через|спустя|in|after|for)\s+((?:\d+(?:[.,]\d+)?\s*(?:d|days?|h|hrs?|hours?|m|mins?|minutes?|s|secs?|seconds?|дн\w*|д\.?|ч\.?|час\w*|м\.?|мин\w*)\s*(?:and|и)?\s*)+)/i);
  if (m && m[1]) {
    let totalMs = 0;
    const durRe = /(\d+(?:[.,]\d+)?)\s*(d|days?|h|hrs?|hours?|m|mins?|minutes?|s|secs?|seconds?|дн\w*|д\.?|ч\.?|час\w*|м\.?|мин\w*)/gi;
    let dm;
    while ((dm = durRe.exec(m[1])) !== null) {
      const val = parseFloat(dm[1].replace(',', '.'));
      const u = dm[2].toLowerCase();
      if (!isFinite(val) || val <= 0) continue;
      if (u.startsWith('d') || u.startsWith('д')) totalMs += val * 86400000;
      else if (u.startsWith('h') || u.startsWith('ч')) totalMs += val * 3600000;
      else if (u.startsWith('m') || u.startsWith('м')) totalMs += val * 60000;
      else if (u.startsWith('s') || u.startsWith('с')) totalMs += val * 1000;
    }
    if (totalMs >= 30000 && totalMs <= 14 * 86400000) {
      return new Date(t + Math.round(totalMs)).toISOString();
    }
  }

  // 3. Локальное время суток ("после 18:30", "до 14:00", "в 09:15", "at 3:30 PM", "until 18:00")
  m = s.match(/(?:после|до|в|к|at|until|after)\s+(\d{1,2}):(\d{2})(?:\s*(AM|PM))?/i);
  if (m) {
    let hh = parseInt(m[1], 10);
    const mm = parseInt(m[2], 10);
    const ampm = (m[3] || '').toUpperCase();
    if (ampm === 'PM' && hh < 12) hh += 12;
    if (ampm === 'AM' && hh === 12) hh = 0;
    if (hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59) {
      const d = new Date(t);
      d.setHours(hh, mm, 0, 0);
      if (d.getTime() <= t) d.setDate(d.getDate() + 1);
      return d.toISOString();
    }
  }

  return '';
}

function ensureGemAccountRecord(ledger, email) {
  const key = normGemEmail(email);
  if (!key) return { key: '', rec: null };
  const rec = ensureAccountRecord(ledger, key);
  if (rec) {
    if (!rec.email) rec.email = String(email || '').trim();
    if (!Array.isArray(rec.recentEvents)) rec.recentEvents = [];
    if (typeof rec.exhaustedUntil !== 'string') rec.exhaustedUntil = '';
    if (typeof rec.exhaustedReason !== 'string') rec.exhaustedReason = '';
    if (!isFinite(rec.exhaustedAt)) rec.exhaustedAt = 0;
  }
  return { key, rec };
}

/**
 * Записывает один отправленный запрос на Workspace/Enterprise-аккаунте Gemini.
 * Строго отбрасывает служебные промпты generateAiBrief / СЛУЖЕБНАЯ ЗАДАЧА и дубликаты в окне 3с.
 */
function recordGeminiPrompt(ledger, ev, now) {
  if (!ledger || !ev || typeof ev !== 'object') {
    return { recorded: false, reason: 'invalid_args' };
  }
  if (isGeminiServicePrompt(ev)) {
    return { recorded: false, ignoredService: true, reason: 'service_prompt' };
  }
  const t = typeof ev.ts === 'number' && isFinite(ev.ts) ? ev.ts : (typeof now === 'number' ? now : Date.now());
  const { key, rec } = ensureGemAccountRecord(ledger, ev.email);
  if (!rec) return { recorded: false, reason: 'no_email' };

  pruneLedger(ledger, t);

  const model = String(ev.model || '').trim();
  const promptText = typeof ev.promptText === 'string' ? ev.promptText : '';
  const pChars = Math.max(
    0,
    Math.round(Number(ev.promptChars != null ? ev.promptChars : promptText.length) || 0)
  );
  const rChars = Math.max(0, Math.round(Number(ev.responseChars) || 0));
  const eventId = String(ev.eventId || ev.turnId || '').trim();

  // Дедупликация по eventId или по срабатыванию fetch + DOM в окне 3 секунд
  for (let i = rec.recentEvents.length - 1; i >= 0; i--) {
    const prev = rec.recentEvents[i];
    if (!prev) continue;
    const sameId = Boolean(eventId && prev.id && prev.id === eventId);
    const closeInTime = Math.abs(t - prev.ts) <= GEM_DEDUP_WINDOW_MS && (!eventId || !prev.id || sameId);
    if (sameId || closeInTime) {
      // Если новое событие принесло более точный объём текста/модель — дообновим бакет без инкремента calls
      const mergedModel = model || prev.model || '';
      const mergedPChars = Math.max(prev.promptChars || 0, pChars);
      const mergedRChars = Math.max(prev.responseChars || 0, rChars);
      if (mergedPChars !== prev.promptChars || mergedRChars !== prev.responseChars || mergedModel !== prev.model) {
        const calcNext = calcGeminiPromptUnits(mergedModel, mergedPChars, mergedRChars);
        const dUnits = round6(calcNext.units - (prev.units || 0));
        const dIn = calcNext.inTok - (prev.inTok || 0);
        const dOut = calcNext.outTok - (prev.outTok || 0);
        const bucket = rec.buckets.find((b) => b && b.ts === prev.bTs);
        if (bucket) {
          bucket.units = Math.max(0, round6(bucket.units + dUnits));
          bucket.inTok = Math.max(0, bucket.inTok + dIn);
          bucket.outTok = Math.max(0, bucket.outTok + dOut);
        }
        rec.totalUnits = Math.max(0, round6((rec.totalUnits || 0) + dUnits));
        prev.model = mergedModel;
        prev.weight = calcNext.weight;
        prev.promptChars = mergedPChars;
        prev.responseChars = mergedRChars;
        prev.inTok = calcNext.inTok;
        prev.outTok = calcNext.outTok;
        prev.units = calcNext.units;
      }
      if (eventId && !prev.id) prev.id = eventId;
      return {
        recorded: false,
        duplicate: true,
        units: prev.units,
        inTok: prev.inTok,
        outTok: prev.outTok,
        weight: prev.weight,
      };
    }
  }

  const calc = calcGeminiPromptUnits(model, pChars, rChars);
  const bTs = Math.floor(t / BUCKET_MS) * BUCKET_MS;
  addEventToLedger(ledger, key, {
    ts: t,
    model: model || 'gemini',
    units: calc.units,
    inTok: calc.inTok,
    cacheTok: 0,
    outTok: calc.outTok,
  });

  rec.recentEvents.push({
    id: eventId,
    ts: t,
    bTs,
    email: String(ev.email || '').trim(),
    model: model || '',
    weight: calc.weight,
    promptChars: calc.promptChars,
    responseChars: calc.responseChars,
    inTok: calc.inTok,
    outTok: calc.outTok,
    units: calc.units,
  });
  if (rec.recentEvents.length > MAX_RECENT_GEM_EVENTS) {
    rec.recentEvents = rec.recentEvents.slice(-MAX_RECENT_GEM_EVENTS);
  }

  return {
    recorded: true,
    duplicate: false,
    units: calc.units,
    inTok: calc.inTok,
    outTok: calc.outTok,
    weight: calc.weight,
  };
}

/** Дозаписывает объём полученного ответа (responseChars -> outTok) к последнему запросу аккаунта без дубля calls. */
function updateGeminiPromptResponse(ledger, ev, now) {
  if (!ledger || !ev || !ev.email) return false;
  const rChars = Math.max(0, Math.round(Number(ev.responseChars) || 0));
  if (rChars <= 0) return false;
  const t = typeof now === 'number' ? now : Date.now();
  const { rec } = ensureGemAccountRecord(ledger, ev.email);
  if (!rec || !Array.isArray(rec.recentEvents) || !rec.recentEvents.length) return false;

  const eventId = String(ev.eventId || '').trim();
  let target = null;
  for (let i = rec.recentEvents.length - 1; i >= 0; i--) {
    const item = rec.recentEvents[i];
    if (!item) continue;
    if (eventId && item.id === eventId) {
      target = item;
      break;
    }
    if (!eventId && (t - item.ts) <= 180000 && (item.responseChars || 0) === 0) {
      target = item;
      break;
    }
  }
  if (!target || rChars <= (target.responseChars || 0)) return false;

  const calcNext = calcGeminiPromptUnits(target.model, target.promptChars, rChars);
  const dUnits = round6(calcNext.units - (target.units || 0));
  const dOut = calcNext.outTok - (target.outTok || 0);
  const bucket = rec.buckets.find((b) => b && b.ts === target.bTs);
  if (bucket) {
    bucket.units = Math.max(0, round6(bucket.units + dUnits));
    bucket.outTok = Math.max(0, bucket.outTok + dOut);
  }
  rec.totalUnits = Math.max(0, round6((rec.totalUnits || 0) + dUnits));
  target.responseChars = rChars;
  target.outTok = calcNext.outTok;
  target.units = calcNext.units;
  return true;
}

/**
 * Фиксирует срабатывание лимита 429 на корпоративном аккаунте и калибрует потолок ('оценка' -> 'по 429').
 */
function recordLimitHit(ledger, email, opts, now) {
  if (!ledger || !email) return null;
  const o = (opts && typeof opts === 'object') ? opts : {};
  const t = typeof now === 'number' ? now : Date.now();
  const isGemLedger = ledger.namespace === 'gemini_workspace';
  const key = isGemLedger ? normGemEmail(email) : String(email).trim();
  const rec = isGemLedger ? ensureGemAccountRecord(ledger, email).rec : ensureAccountRecord(ledger, key);
  if (!rec) return null;

  let resetIso = '';
  const directReset = String(o.reset || o.exhaustedUntil || '').trim();
  if (directReset) {
    const parsedMs = Date.parse(directReset);
    if (isFinite(parsedMs) && parsedMs > t) resetIso = new Date(parsedMs).toISOString();
  }
  if (!resetIso) {
    resetIso = parseLimitResetText(String(o.text || o.reason || ''), t);
  }
  if (!resetIso) {
    const fallbackMs = (typeof o.defaultCooldownMs === 'number' && o.defaultCooldownMs > 0)
      ? o.defaultCooldownMs
      : DEFAULT_LIMIT_COOLDOWN_MS;
    resetIso = new Date(t + fallbackMs).toISOString();
  }

  const reason = String(o.reason || 'HTTP 429').trim().slice(0, 180);
  rec.exhaustedUntil = resetIso;
  rec.exhaustedReason = reason;
  rec.exhaustedAt = t;

  let calibrated = false;
  if (isGemLedger) {
    const s = summarizeAccountUsage(ledger, key, t);
    const tier = resolveGeminiTierSlot(o);
    const cal = ledger.calibration || createGeminiWorkspaceLedger().calibration;
    ledger.calibration = cal;
    const exMs = Date.parse(resetIso);
    const isLongReset = isFinite(exMs) && (exMs - t) > 12 * 60 * 60 * 1000;

    if (!isLongReset && s.used5hUnits > 0) {
      const field = tier.key + '5h';
      const observed = clamp(s.used5hUnits, 1, 5000);
      const hasPrev = typeof cal[field] === 'number' && cal[field] > 0;
      cal[field] = hasPrev
        ? Math.round((cal[field] * (1 - EMA_ALPHA_429) + observed * EMA_ALPHA_429) * 100) / 100
        : Math.round(observed * 100) / 100;
      cal.samples429 = (cal.samples429 || 0) + 1;
      cal.updatedAt = t;
      calibrated = true;
    } else if (isLongReset && s.usedWeekUnits > 0) {
      const field = tier.key + 'Week';
      const observed = clamp(s.usedWeekUnits, 2, 25000);
      const hasPrev = typeof cal[field] === 'number' && cal[field] > 0;
      cal[field] = hasPrev
        ? Math.round((cal[field] * (1 - EMA_ALPHA_429) + observed * EMA_ALPHA_429) * 100) / 100
        : Math.round(observed * 100) / 100;
      cal.samples429 = (cal.samples429 || 0) + 1;
      cal.updatedAt = t;
      calibrated = true;
    } else if (s.usedWeekUnits > 0) {
      const field = tier.key + 'Week';
      const observed = clamp(s.usedWeekUnits, 2, 25000);
      const hasPrev = typeof cal[field] === 'number' && cal[field] > 0;
      cal[field] = hasPrev
        ? Math.round((cal[field] * (1 - EMA_ALPHA_429) + observed * EMA_ALPHA_429) * 100) / 100
        : Math.round(observed * 100) / 100;
      cal.samples429 = (cal.samples429 || 0) + 1;
      cal.updatedAt = t;
      calibrated = true;
    }
  } else {
    calibrated = observeTeamLimitHit(ledger, key, Object.assign({}, o, { exhaustedUntil: resetIso }), t);
  }

  return {
    exhaustedUntil: resetIso,
    exhaustedReason: reason,
    calibrated,
  };
}

/** Сбрасывает активный статус лимита 429 у аккаунта вручную (сохраняя накопленную калибровку потолка). */
function resetLimit(ledger, email) {
  if (!ledger || !email || !ledger.accounts) return false;
  const isGemLedger = ledger.namespace === 'gemini_workspace';
  const key = isGemLedger ? normGemEmail(email) : String(email).trim();
  const rec = ledger.accounts[key] || ledger.accounts[String(email).trim()];
  if (!rec) return false;
  const had = Boolean(rec.exhaustedUntil || rec.exhaustedReason);
  rec.exhaustedUntil = '';
  rec.exhaustedReason = '';
  rec.exhaustedAt = 0;
  return had;
}

/** Рассчитывает скользящие окна 5ч / 7д, время возврата квоты и статус 429 для Gemini Workspace/Enterprise. */
function estimateGeminiWorkspaceQuota(ledger, email, info, now) {
  const t = typeof now === 'number' ? now : Date.now();
  const meta = info || {};
  const key = normGemEmail(email);
  const rec = (ledger && ledger.accounts && ledger.accounts[key]) || null;
  const cal = (ledger && ledger.calibration) || createGeminiWorkspaceLedger().calibration;
  const tier = resolveGeminiTierSlot(meta);

  const base5h = (Number(cal.base5h) || DEFAULT_GEM_WS_5H) * tier.mult;
  const baseWeek = (Number(cal.baseWeek) || DEFAULT_GEM_WS_WEEK) * tier.mult;
  const direct5h = cal[tier.key + '5h'];
  const directWeek = cal[tier.key + 'Week'];
  const cap5h = (typeof direct5h === 'number' && direct5h > 0) ? direct5h : base5h;
  const capWeek = (typeof directWeek === 'number' && directWeek > 0)
    ? directWeek
    : ((typeof direct5h === 'number' && direct5h > 0) ? Math.max(direct5h * 4, baseWeek * (direct5h / base5h)) : baseWeek);

  const calibrationSource = ((typeof direct5h === 'number' && direct5h > 0) || (typeof directWeek === 'number' && directWeek > 0))
    ? 'calibrated_429'
    : 'default';

  const s = summarizeAccountUsage(ledger, key, t);
  let pct5h = cap5h > 0 ? clamp(1 - s.used5hUnits / cap5h, 0, 1) : 1;
  let pctWeek = capWeek > 0 ? clamp(1 - s.usedWeekUnits / capWeek, 0, 1) : 1;
  let reset5h = s.earliest5hTs ? new Date(s.earliest5hTs + BUCKET_MS + FIVE_H_MS).toISOString() : '';
  let resetWeek = s.earliestWeekTs ? new Date(s.earliestWeekTs + BUCKET_MS + WEEK_MS).toISOString() : '';

  const rawExUntil = String(meta.exhaustedUntil || (rec && rec.exhaustedUntil) || '').trim();
  const exMs = rawExUntil ? Date.parse(rawExUntil) : NaN;
  const exActive = isFinite(exMs) && exMs > t;
  if (!exActive && rec && (rec.exhaustedUntil || rec.exhaustedReason)) {
    rec.exhaustedUntil = '';
    rec.exhaustedReason = '';
    rec.exhaustedAt = 0;
  }
  if (exActive) {
    pct5h = 0;
    reset5h = new Date(exMs).toISOString();
    if ((exMs - t) > 12 * 60 * 60 * 1000) {
      pctWeek = 0;
      resetWeek = new Date(exMs).toISOString();
    }
  }

  return {
    fiveh: { pct: round6(pct5h), reset: reset5h, estimated: true },
    weekly: { pct: round6(pctWeek), reset: resetWeek, estimated: true },
    estimated: true,
    calibrationSource,
    exhaustedActive: exActive,
    exhaustedUntil: exActive ? new Date(exMs).toISOString() : '',
    exhaustedReason: exActive ? String(meta.exhaustedReason || (rec && rec.exhaustedReason) || '') : '',
    cap5h: Math.round(cap5h * 10) / 10,
    capWeek: Math.round(capWeek * 10) / 10,
    stats: {
      used5hUnits: Math.round(s.used5hUnits * 100) / 100,
      calls5h: s.calls5h,
      inTok5h: s.inTok5h,
      cacheTok5h: s.cacheTok5h,
      outTok5h: s.outTok5h,
      usedWeekUnits: Math.round(s.usedWeekUnits * 100) / 100,
      callsWeek: s.callsWeek,
      inTokWeek: s.inTokWeek,
      cacheTokWeek: s.cacheTokWeek,
      outTokWeek: s.outTokWeek,
    },
  };
}

module.exports = {
  FIVE_H_MS,
  WEEK_MS,
  PRUNE_AGE_MS,
  BUCKET_MS,
  DEFAULT_PRO_5H,
  DEFAULT_PRO_WEEK,
  DEFAULT_GEM_WS_5H,
  DEFAULT_GEM_WS_WEEK,
  DEFAULT_BRAIN_DIR,
  modelWeight,
  calcStepUnits,
  createEmptyLedger,
  normalizeLedger,
  loadLedger,
  saveLedger,
  resolveTierBucketKey,
  consumerScaleForPro,
  parseSwitchTimeline,
  syncTranscripts,
  summarizeAccountUsage,
  estimateAccountQuota,
  observeConsumerQuota,
  observeTeamLimitHit,
  // Gemini Workspace namespace API
  isGeminiServicePrompt,
  geminiModelWeight,
  calcGeminiPromptUnits,
  createGeminiWorkspaceLedger,
  normalizeGeminiWorkspaceLedger,
  loadGeminiWorkspaceLedger,
  saveGeminiWorkspaceLedger,
  parseLimitResetText,
  recordGeminiPrompt,
  updateGeminiPromptResponse,
  recordLimitHit,
  resetLimit,
  estimateGeminiWorkspaceQuota,
};
