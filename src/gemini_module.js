/* Gemini Desktop account-switcher panel daemon.
 * - Подключается к официальному Gemini.exe по CDP (через минимальный 2-байтный патч)
 * - Инжектит панель 1 в 1 со стилем Antigravity Switcher прямо в окно gemini.google.com
 * - Получает НАСТОЯЩИЕ 5ч и недельные лимиты (getUsageInfo) из /u/N/usage для всех аккаунтов в фоне
 * - Бесшовно переключает Google-аккаунты (/u/0/, /u/1/, ...) без перезапуска приложения
 * - Автопереключение при <=10% (5ч) или <=1% (нед) с ожиданием конца ответа (promptBusy)
 * - Переключаемый перенос выбранного чата через контекст-промпт + локальный архив Markdown
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { execFile, execFileSync } = require('child_process');
const patcher = require('./gemini_patch');
const store = require('./shared_store');
const updater = require('./updater');
const ctxCompressor = require('./ctx_compressor');

const APPDATA = store.APPDATA;
const SW_DATA = store.SW_DATA;
const HANDOFF_TMP_DIR = store.HANDOFF_TMP_DIR;
const ACCOUNTS_FILE = store.GEM_ACCOUNTS_FILE;
const QUOTAS_FILE = store.GEM_QUOTAS_FILE;
const UI_FILE = path.join(__dirname, 'gemini_ui.js');
const PS_EXE = path.join(process.env.WINDIR || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');

const DEFAULT_SETTINGS = store.DEFAULT_CONFIG.gemini;

const MAX_PROMPT_CHARS = 48000;
const AUTO_THRESHOLD_5H = 0.10;   // переключать при <= 10% на 5ч окне
const AUTO_THRESHOLD_WEEK = 0.01; // переключать при <= 1% на недельном окне
const AUTO_CANDIDATE_MIN = 0.15;  // кандидат должен иметь > 15% на обоих окнах
const AUTO_COOLDOWN_MS = 120 * 1000;
const QUOTA_REFRESH_MS = 45 * 1000;

let running = false;
let tickTimer = null;
let quotaTimer = null;
let settings = Object.assign({}, DEFAULT_SETTINGS);
let cdp = null;
let cdpUrl = null;
let injecting = false;
let busy = false;
let refreshingQuotas = false;
let lastSwitchAt = 0;
let autoSwitchDismissedFor = '';
let pendingHandoff = null; // { targetEmail, promptText, autoSend, title, createdAt }
let pendingLogin = null;   // { email, expectedSlot, knownEmails, triedSlots, startedAt }
let dismissedBootstrapSlots = new Set();
let uiSource = '';

const state = {
  active: '',
  activeAuthUser: 0,
  activeModel: '',
  currentChatId: '',
  currentChatTitle: '',
  sidebarChats: [],
  localChats: [],
  switching: null,
  autoSwitching: '',
  pendingSwitch: null,
  unbootstrappedSlot: null,
  handoffProgress: null, // { pct: 0..100, step: '...' }
  promptBusy: false,
  error: '',
  warn: '',
  info: '',
  accounts: [],
  settings: Object.assign({}, DEFAULT_SETTINGS),
  modules: { ag: true, gemini: true },
};

// ---------------------------------------------------------------------------
// Логирование и файлы
// ---------------------------------------------------------------------------
function log(...args) {
  store.log('gemini', ...args);
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch (e) {
    return fallback;
  }
}

function writeJson(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(obj, null, 2), 'utf8');
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function sanitizeSlug(s) {
  return String(s || 'chat')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '')
    .replace(/\s+/g, '_')
    .slice(0, 48) || 'chat';
}

// ---------------------------------------------------------------------------
// Настройки, аккаунты, реальные квоты, локальные чаты
// ---------------------------------------------------------------------------
function loadSettings() {
  const cfg = store.loadConfig();
  settings = Object.assign({}, DEFAULT_SETTINGS, cfg.gemini || {});
  state.settings = Object.assign({}, settings);
  return settings;
}

function saveSettings(patch) {
  const next = Object.assign({}, settings, patch || {});
  const cfg = store.saveConfig({ gemini: next });
  settings = Object.assign({}, DEFAULT_SETTINGS, cfg.gemini || {});
  state.settings = Object.assign({}, settings);
}

function loadAccountsRaw() {
  const data = readJson(ACCOUNTS_FILE, { accounts: {}, hidden: [] });
  if (!data.accounts || typeof data.accounts !== 'object') data.accounts = {};
  if (!Array.isArray(data.hidden)) data.hidden = [];
  return data;
}

function saveAccountEntry(email, authUser, tier, unhide) {
  if (!email) return;
  const key = String(email).trim().toLowerCase();
  if (!unhide && store.isEmailHidden(email)) return;
  const data = loadAccountsRaw();
  if (!unhide && data.hidden.includes(key)) return;
  if (unhide) data.hidden = data.hidden.filter((x) => x !== key);
  const prev = data.accounts[key] || {};
  const idx = Number.isInteger(authUser) && authUser >= 0
    ? authUser
    : (Number.isInteger(prev.authUser) ? prev.authUser : 0);
  data.accounts[key] = {
    email: String(email).trim(),
    authUser: idx,
    tier: tier || prev.tier || '',
    addedAt: prev.addedAt || new Date().toISOString(),
    lastSeenAt: new Date().toISOString(),
  };
  writeJson(ACCOUNTS_FILE, data);
  store.registerEmail(email, !!unhide, 'gemini');
}

function removeAccountEntry(email) {
  const key = String(email || '').trim().toLowerCase();
  const data = loadAccountsRaw();
  if (data.accounts[key]) delete data.accounts[key];
  if (key && !data.hidden.includes(key)) data.hidden.push(key);
  writeJson(ACCOUNTS_FILE, data);

  const q = loadQuotasRaw();
  if (q.accounts[key]) {
    delete q.accounts[key];
    writeJson(QUOTAS_FILE, q);
  }
  store.removeEmail(email, 'gemini');
}

function loadQuotasRaw() {
  const data = readJson(QUOTAS_FILE, { accounts: {} });
  if (!data.accounts || typeof data.accounts !== 'object') data.accounts = {};
  return data;
}

function dropExpiredWindow(win) {
  if (!win) return null;
  if (win.reset) {
    const t = Date.parse(win.reset);
    if (!isNaN(t) && t <= Date.now()) return null;
  }
  return win;
}

function tierLabel(rawTier) {
  const t = String(rawTier || '').toUpperCase();
  if (t === 'TIER2' || t.includes('ULTRA')) return 'ULTRA';
  if (t === 'TIER1' || t.includes('PRO')) return 'PRO';
  if (t === 'TIER0' || t.includes('FREE')) return 'FREE';
  return '';
}

function saveScannedQuotas(rows) {
  if (!Array.isArray(rows) || !rows.length) return;
  const accData = loadAccountsRaw();
  const qData = loadQuotasRaw();
  const now = Date.now();

  const foundEmails = [];
  for (const row of rows) {
    if (!row || !row.email) continue;
    const key = String(row.email).trim().toLowerCase();
    if (accData.hidden.includes(key) || store.isEmailHidden(row.email)) continue;

    foundEmails.push(String(row.email).trim());
    const prev = accData.accounts[key] || {};
    const tLbl = tierLabel(row.tier) || prev.tier || '';
    accData.accounts[key] = {
      email: String(row.email).trim(),
      authUser: Number.isInteger(row.authUser) ? row.authUser : (prev.authUser || 0),
      tier: tLbl,
      addedAt: prev.addedAt || new Date().toISOString(),
      lastSeenAt: new Date().toISOString(),
    };

    if (row.fiveh || row.weekly) {
      qData.accounts[key] = {
        fiveh: row.fiveh || null,
        weekly: row.weekly || null,
        tier: tLbl,
        updated: now,
      };
    }
  }

  writeJson(ACCOUNTS_FILE, accData);
  writeJson(QUOTAS_FILE, qData);
  if (foundEmails.length) store.registerEmailsBatch(foundEmails, 'gemini');
}

/** Открывает нативный диалог Windows "Сохранить как..." и возвращает выбранный путь или ''. */
function pickSaveFilePath(defaultFileName) {
  return new Promise((resolve) => {
    const safeName = String(defaultFileName || 'gemini_chat.md').replace(/'/g, "''");
    const cmd = [
      'try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}',
      'Add-Type -AssemblyName System.Windows.Forms',
      '$d = New-Object System.Windows.Forms.SaveFileDialog',
      "$d.Title = 'Сохранить чат Gemini'",
      "$d.Filter = 'Markdown (*.md)|*.md|Text (*.txt)|*.txt|All files (*.*)|*.*'",
      "$d.FileName = '" + safeName + "'",
      'if ($d.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Out.Write($d.FileName) }',
    ].join('; ');
    execFile(
      PS_EXE,
      ['-NoProfile', '-STA', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', cmd],
      { windowsHide: true, timeout: 180000, encoding: 'utf8' },
      (err, stdout) => {
        if (err) return resolve('');
        resolve(String(stdout || '').replace(/^\uFEFF/, '').trim());
      }
    );
  });
}

function formatChatAsMarkdown(email, title, url, messages) {
  const mdLines = [
    '# ' + (title || 'Чат Gemini'),
    '',
    '- **Аккаунт:** ' + (email || 'неизвестен'),
    '- **Дата выгрузки:** ' + new Date().toISOString(),
    url ? '- **URL:** ' + url : '',
    '- **Сообщений:** ' + messages.length,
    '',
    '---',
    '',
  ].filter(Boolean);
  for (const m of messages) {
    mdLines.push('### ' + (m.role === 'user' ? 'Пользователь' : 'Gemini'));
    mdLines.push('');
    mdLines.push(String(m.text || '').trim());
    mdLines.push('');
  }
  return mdLines.join('\n');
}

/** Формирует контекст-промпт для бесшовного продолжения чата на новом аккаунте. */
function buildContextPrompt(title, messages, depth) {
  let slice = Array.isArray(messages) ? messages.slice() : [];
  let truncatedHead = false;
  if (depth && depth > 0 && slice.length > depth) {
    slice = slice.slice(-depth);
    truncatedHead = true;
  }

  const header = [
    'Продолжи наш предыдущий диалог с того места, на котором мы остановились.',
    title ? 'Тема чата: «' + title + '».' : '',
    truncatedHead ? '(Показаны последние ' + slice.length + ' сообщений истории.)' : '',
    '',
    '=== ИСТОРИЯ ДИАЛОГА ===',
  ].filter(Boolean).join('\n');

  const footer = [
    '=== КОНЕЦ ИСТОРИИ ===',
    '',
    'Прими этот контекст. Если в последнем сообщении есть незавершённая задача — продолжи её, иначе просто кратко подтверди готовность и жди мой следующий вопрос.',
  ].join('\n');

  const blocks = slice.map((m) => {
    const tag = m.role === 'user' ? '[Пользователь]' : '[Ассистент]';
    return tag + '\n' + String(m.text || '').trim();
  });

  const budget = MAX_PROMPT_CHARS - header.length - footer.length - 120;
  let joined = blocks.join('\n\n');
  if (joined.length > budget) {
    const kept = [];
    let used = 0;
    for (let i = blocks.length - 1; i >= 0; i--) {
      const b = blocks[i];
      if (used + b.length + 2 > budget && kept.length > 0) break;
      kept.unshift(b.length > budget ? b.slice(-budget) : b);
      used += b.length + 2;
    }
    joined = '[...более ранние сообщения сокращены из-за длины...]\n\n' + kept.join('\n\n');
  }

  return header + '\n\n' + joined + '\n\n' + footer;
}

function parseMessagesFromMarkdown(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8');
  const parts = raw.split(/\r?\n### (Пользователь|Gemini)\r?\n/);
  const messages = [];
  for (let i = 1; i < parts.length; i += 2) {
    const role = parts[i] === 'Пользователь' ? 'user' : 'model';
    const text = String(parts[i + 1] || '').trim();
    if (text) messages.push({ role, text });
  }
  if (!messages.length && raw.trim()) {
    messages.push({ role: 'user', text: raw.slice(-MAX_PROMPT_CHARS) });
  }
  return messages;
}

function buildContextPromptFromMarkdown(filePath, title, depth) {
  return buildContextPrompt(title, parseMessagesFromMarkdown(filePath), depth);
}

/** Очищает все временные файлы переноса в .handoff_tmp. */
function cleanupTmpFiles() {
  try {
    if (!fs.existsSync(HANDOFF_TMP_DIR)) return;
    for (const f of fs.readdirSync(HANDOFF_TMP_DIR)) {
      try { fs.unlinkSync(path.join(HANDOFF_TMP_DIR, f)); } catch (e) { /* ignore */ }
    }
  } catch (e) { /* ignore */ }
}

function deleteTmpFileLater(filePath, delayMs) {
  if (!filePath) return;
  setTimeout(() => {
    try {
      if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
        log('временный файл контекста удалён:', path.basename(filePath));
      }
    } catch (e) { /* ignore */ }
  }, delayMs || 8000);
}

/** Прикрепляет локальный файл в нативный <input type="file"> Gemini через CDP DOM.setFileInputFiles. */
async function attachFileViaCdp(filePath) {
  if (!cdp || cdp.closed || !filePath || !fs.existsSync(filePath)) return false;
  await cdp.send('DOM.enable').catch(() => {});
  for (let attempt = 0; attempt < 20; attempt++) {
    try {
      const doc = await cdp.send('DOM.getDocument', { depth: 1, pierce: false });
      const rootId = doc && doc.root && doc.root.nodeId;
      if (rootId) {
        const q = await cdp.send('DOM.querySelector', {
          nodeId: rootId,
          selector: 'input.hidden-file-input[accept*=".txt"], input[type="file"][accept*=".txt"]',
        });
        if (q && q.nodeId) {
          await cdp.send('DOM.setFileInputFiles', {
            nodeId: q.nodeId,
            files: [filePath],
          });
          return true;
        }
      }
    } catch (e) {
      log('attachFileViaCdp retry:', e.message);
    }
    await sleep(500);
  }
  return false;
}

// ---------------------------------------------------------------------------
// Сборка состояния для UI
// ---------------------------------------------------------------------------
function rebuildState() {
  const accData = loadAccountsRaw();
  const qData = loadQuotasRaw();
  const list = [];
  for (const key of Object.keys(accData.accounts)) {
    const a = accData.accounts[key];
    const q = qData.accounts[key] || {};
    list.push({
      email: a.email,
      authUser: Number.isInteger(a.authUser) ? a.authUser : 0,
      tier: a.tier || q.tier || '',
      fiveh: dropExpiredWindow(q.fiveh || null),
      weekly: dropExpiredWindow(q.weekly || null),
      updated: q.updated || 0,
      needsLogin: false,
    });
  }
  // Добавляем синхронизированные из Antigravity аккаунты, в которые ещё не входили в Gemini Desktop
  const synced = store.getSyncedEmails();
  for (const em of synced) {
    const low = em.toLowerCase();
    if (list.some((x) => x.email.toLowerCase() === low)) continue;
    list.push({
      email: em,
      authUser: -1,
      tier: '',
      fiveh: null,
      weekly: null,
      updated: 0,
      needsLogin: true,
    });
  }
  state.accounts = list;
  state.settings = Object.assign({}, settings);
  state.modules = store.getModules();
  Object.assign(state, updater.getState());
}

// ---------------------------------------------------------------------------
// HTTP & CDP клиент
// ---------------------------------------------------------------------------
function requestJson(url, timeout) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const req = http.get(
      { hostname: u.hostname, port: u.port || 80, path: u.pathname + u.search, timeout: timeout || 3000 },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try { json = JSON.parse(text); } catch (e) { /* ignore */ }
          resolve({ status: res.statusCode, text, json });
        });
      }
    );
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
  });
}

async function findGeminiPage() {
  try {
    const res = await requestJson('http://127.0.0.1:' + settings.cdpPort + '/json/list', 2500);
    const list = Array.isArray(res.json) ? res.json : [];
    const primary = list.find((t) =>
      t.type === 'page' && /^https:\/\/gemini\.google\.com(\/|$)/i.test(String(t.url))
    );
    if (primary) return primary;
    return list.find((t) =>
      t.type === 'page' && /^https:\/\/accounts\.google\.com(\/|$)/i.test(String(t.url))
    ) || null;
  } catch (e) {
    return null;
  }
}

class Cdp {
  constructor(url) {
    this.url = url;
    this.ws = null;
    this.id = 0;
    this.pending = new Map();
    this.handlers = {};
    this.closed = false;
  }

  static connect(url) {
    return new Promise((resolve, reject) => {
      const c = new Cdp(url);
      const ws = new WebSocket(url);
      c.ws = ws;
      const timer = setTimeout(() => reject(new Error('cdp connect timeout')), 8000);
      ws.onopen = () => { clearTimeout(timer); resolve(c); };
      ws.onerror = () => { clearTimeout(timer); reject(new Error('cdp connect error')); };
      ws.onclose = () => {
        c.closed = true;
        for (const p of c.pending.values()) {
          clearTimeout(p.timer);
          p.reject(new Error('cdp closed'));
        }
        c.pending.clear();
        if (c.onclose) c.onclose();
      };
      ws.onmessage = (ev) => {
        let msg;
        try { msg = JSON.parse(ev.data); } catch (e) { return; }
        if (msg.id && c.pending.has(msg.id)) {
          const p = c.pending.get(msg.id);
          c.pending.delete(msg.id);
          clearTimeout(p.timer);
          if (msg.error) p.reject(new Error(JSON.stringify(msg.error)));
          else p.resolve(msg.result);
        } else if (msg.method) {
          const h = c.handlers[msg.method];
          if (h) h(msg.params);
        }
      };
    });
  }

  on(method, fn) { this.handlers[method] = fn; }

  send(method, params) {
    if (this.closed) return Promise.reject(new Error('cdp closed'));
    return new Promise((resolve, reject) => {
      const id = ++this.id;
      const timer = setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error('cdp timeout ' + method));
        }
      }, 30000);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.ws.send(JSON.stringify({ id, method, params: params || {} }));
      } catch (e) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(e);
      }
    });
  }

  close() {
    try { this.ws.close(); } catch (e) { /* ignore */ }
    this.closed = true;
  }
}

async function evaluate(expr) {
  if (!cdp || cdp.closed) return null;
  const r = await cdp.send('Runtime.evaluate', {
    expression: expr,
    awaitPromise: true,
    returnByValue: true,
  });
  if (r && r.exceptionDetails) {
    const desc = (r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text || 'Runtime exception';
    log('page exception:', String(desc).slice(0, 260));
  }
  return r && r.result ? r.result.value : null;
}

async function pushState() {
  rebuildState();
  if (!cdp || cdp.closed) return;
  try {
    await evaluate('window.__gemSwitcher && window.__gemSwitcher.update(' + JSON.stringify(state) + ')');
  } catch (e) { /* ignore */ }
}

function computeNextSlot() {
  const data = loadAccountsRaw();
  let maxSlot = -1;
  for (const key of Object.keys(data.accounts)) {
    const a = data.accounts[key];
    if (a && Number.isInteger(a.authUser) && a.authUser > maxSlot) {
      maxSlot = a.authUser;
    }
  }
  return maxSlot + 1;
}

/** Фоновый опрос реальных 5ч и недельных квот всех залогиненных аккаунтов (/u/0..9/usage). */
async function refreshQuotasFromPage() {
  if (refreshingQuotas || busy || !cdp || cdp.closed) return;
  refreshingQuotas = true;
  try {
    const res = await evaluate('window.__gemSwitcher && window.__gemSwitcher.fetchAllAccountQuotas ? window.__gemSwitcher.fetchAllAccountQuotas(10) : null');
    const rows = Array.isArray(res) ? res : (res && Array.isArray(res.rows) ? res.rows : []);
    const needsBootstrap = res && Array.isArray(res.needsBootstrap) ? res.needsBootstrap : [];

    if (rows.length > 0) {
      saveScannedQuotas(rows);
    }

    // Если ожидаем завершение входа через Google AddSession — проверяем появление аккаунта или активируем его слот
    if (pendingLogin) {
      if (Date.now() - pendingLogin.startedAt > 5 * 60 * 1000) {
        pendingLogin = null;
      } else {
        const wantLow = pendingLogin.email ? pendingLogin.email.toLowerCase() : '';
        const matched = wantLow
          ? rows.find((r) => r && r.email && r.email.toLowerCase() === wantLow)
          : rows.find((r) => r && r.email && !pendingLogin.knownEmails.has(r.email.toLowerCase()));

        if (matched) {
          const targetEmail = matched.email;
          const targetSlot = matched.authUser;
          pendingLogin = null;
          state.unbootstrappedSlot = null;
          saveAccountEntry(targetEmail, targetSlot, tierLabel(matched.tier), true);
          state.info = 'Аккаунт ' + targetEmail + ' подключён к Gemini.';
          const curPageEmail = String((await evaluate('(window.WIZ_global_data && window.WIZ_global_data.oPEP7c) || ""')) || '').trim();
          const activeNow = curPageEmail || state.active || '';
          if (activeNow.toLowerCase() !== targetEmail.toLowerCase()) {
            log('переключаю окно на только что вошедший аккаунт:', targetEmail, '(/u/' + targetSlot + ')');
            await pushState();
            await cdp.send('Page.navigate', { url: 'https://gemini.google.com/u/' + targetSlot + '/app' });
            return;
          }
          state.active = targetEmail;
          state.activeAuthUser = targetSlot;
        } else {
          const nextSlot = needsBootstrap.find((s) => !pendingLogin.triedSlots[s]);
          if (nextSlot != null) {
            pendingLogin.triedSlots[nextSlot] = true;
            state.unbootstrappedSlot = null;
            log('активация OSID-сессии для нового слота Google /u/' + nextSlot);
            await cdp.send('Page.navigate', { url: 'https://gemini.google.com/u/' + nextSlot + '/app' });
            return;
          }
        }
      }
    }

    // Если обнаружен неактивированный слот Google вне процесса входа — предлагаем активировать в 1 клик
    const visibleBootstrap = needsBootstrap.filter((s) => !dismissedBootstrapSlots.has(s));
    state.unbootstrappedSlot = !pendingLogin && visibleBootstrap.length > 0 ? visibleBootstrap[0] : null;

    if (rows.length > 0 || state.unbootstrappedSlot != null) {
      await pushState();
      if (rows.length > 0 && !pendingLogin) await maybeAutoSwitch();
    }
  } catch (e) {
    log('ошибка опроса квот:', e.message);
  } finally {
    refreshingQuotas = false;
  }
}

async function injectPanel() {
  if (injecting || !cdp || cdp.closed) return;
  injecting = true;
  try {
    const ready = await evaluate('location.hostname === "gemini.google.com" && !!document.body');
    if (!ready) return;
    if (!uiSource) uiSource = fs.readFileSync(UI_FILE, 'utf8');
    await evaluate(uiSource);
    const mounted = await evaluate('!!(window.__gemSwitcher && window.__gemSwitcherInstalled && document.getElementById("gem-switcher-host"))');
    if (!mounted) return;
    await pushState();
    log('панель инжектирована в Gemini');
    await tryDeliverPendingHandoff();
    refreshQuotasFromPage();
  } catch (e) {
    log('ошибка инъекции:', e.message);
  } finally {
    injecting = false;
  }
}

function setProgress(pct, step) {
  state.handoffProgress = pct == null ? null : { pct: Math.max(0, Math.min(100, Math.round(pct))), step: String(step || '') };
  return pushState();
}

async function tryDeliverPendingHandoff() {
  if (!pendingHandoff) return;
  if (Date.now() - pendingHandoff.createdAt > 90 * 1000) {
    if (pendingHandoff.filePath) deleteTmpFileLater(pendingHandoff.filePath, 100);
    pendingHandoff = null;
    await setProgress(null);
    return;
  }
  const h = pendingHandoff;
  const curUrl = await evaluate('location.href');
  if (!curUrl || !/^https:\/\/gemini\.google\.com\//i.test(String(curUrl))) return;

  pendingHandoff = null;
  log('доставляю файл контекста (' + (h.method || 'ai') + ') для чата:', h.title || '(без названия)');
  try {
    await setProgress(92, 'Прикрепляю файл контекста и промпт…');
    const attached = await attachFileViaCdp(h.filePath);
    if (attached) {
      await sleep(600);
      const okText = await evaluate(
        'window.__gemSwitcher && window.__gemSwitcher.applyHandoff(' +
        JSON.stringify(h.promptText) + ', ' + JSON.stringify(!!h.autoSend) + ', true)'
      );
      deleteTmpFileLater(h.filePath, h.autoSend ? 6000 : 12000);
      const kb = ((h.fileBytes || 0) / 1024).toFixed(1);
      const tag = h.method === 'ai' ? 'AI-бриф' : 'CTX-1';
      state.info = h.autoSend && okText
        ? tag + ' чата «' + (h.title || 'Чат') + '» (' + kb + ' КБ) отправлен; временный файл удалён.'
        : tag + ' чата «' + (h.title || 'Чат') + '» (' + kb + ' КБ) прикреплён с промптом — проверь и жми Enter.';
    } else {
      deleteTmpFileLater(h.filePath, 100);
      state.warn = 'Не удалось прикрепить файл контекста — проверьте поле ввода Gemini.';
    }
    await setProgress(null);
  } catch (e) {
    if (h.filePath) deleteTmpFileLater(h.filePath, 100);
    await setProgress(null);
    log('ошибка доставки handoff:', e.message);
  }
}

// ---------------------------------------------------------------------------
// Переключение аккаунта и перенос чата
// ---------------------------------------------------------------------------
async function openTargetChatIfNeeded(chatSource, chatUrl) {
  if (chatSource === 'sidebar' && chatUrl) {
    const curUrl = String((await evaluate('location.href')) || '');
    if (curUrl !== chatUrl && !curUrl.includes(chatUrl)) {
      log('открываю выбранный чат для выжимки контекста:', chatUrl);
      await cdp.send('Page.navigate', { url: chatUrl });
      await sleep(1800);
      for (let i = 0; i < 14; i++) {
        const cnt = await evaluate('document.querySelectorAll("user-query, model-response").length');
        if (cnt && cnt > 0) break;
        await sleep(700);
      }
    }
  }
  const hasApi = await evaluate('!!(window.__gemSwitcher && window.__gemSwitcher.extractCurrentChat)');
  if (!hasApi) await injectPanel();
}

async function extractChatFromPage(chatSource, chatUrl) {
  await openTargetChatIfNeeded(chatSource, chatUrl);
  return await evaluate('window.__gemSwitcher ? window.__gemSwitcher.extractCurrentChat(0) : null');
}

async function doSwitch(opts, auto) {
  if (busy) return;
  const email = String(opts && opts.email || '').trim();
  if (!email) return;

  rebuildState();
  const target = state.accounts.find((a) => a.email.toLowerCase() === email.toLowerCase());
  if (!target) {
    state.error = 'Аккаунт ' + email + ' не найден в списке.';
    await pushState();
    return;
  }

  busy = true;
  state.switching = target.email;
  state.autoSwitching = auto ? target.email : '';
  state.pendingSwitch = null;
  state.error = '';
  state.warn = '';
  state.info = '';
  autoSwitchDismissedFor = '';
  await setProgress(8, 'Подготовка переключения на ' + target.email + '…');
  log((auto ? 'автопереключение -> ' : 'переключение -> ') + target.email + ' (/u/' + target.authUser + ')');

  let fakeTicker = null;
  try {
    const handoffMode = (opts && opts.handoffMode) || settings.handoffMode || 'off';
    const handoffMethod = (opts && opts.handoffMethod) || settings.handoffMethod || 'ai';
    const autoSend = opts && opts.autoSend != null ? !!opts.autoSend : !!settings.handoffAutoSend;

    if (pendingHandoff && pendingHandoff.filePath) deleteTmpFileLater(pendingHandoff.filePath, 100);
    pendingHandoff = null;

    if (handoffMode !== 'off') {
      const source = (opts && opts.chatSource) || 'current';
      let title = (opts && opts.chatTitle) || state.currentChatTitle || 'Чат Gemini';
      let fileContent = '';
      let usedMethod = handoffMethod;

      await setProgress(18, source === 'sidebar' ? 'Открываю выбранный чат…' : 'Проверяю текущий чат…');
      await openTargetChatIfNeeded(source, opts && opts.chatUrl);
      const curInfo = await evaluate('window.__gemSwitcher && window.__gemSwitcher.getChatMeta ? window.__gemSwitcher.getChatMeta() : null');
      if (curInfo && curInfo.title) title = curInfo.title;
      const hasMsgs = curInfo && curInfo.msgCount > 0;

      if (hasMsgs && handoffMethod === 'ai') {
        await setProgress(32, 'Генерирую AI-бриф всего чата (модель Fast)…');
        let fakePct = 36;
        fakeTicker = setInterval(() => {
          if (fakePct < 74) {
            fakePct += 4;
            setProgress(fakePct, 'Gemini делает полную выжимку чата…').catch(() => {});
          }
        }, 1400);

        const aiRes = await evaluate(
          'window.__gemSwitcher && window.__gemSwitcher.generateAiBrief ? window.__gemSwitcher.generateAiBrief(' +
          JSON.stringify(ctxCompressor.AI_BRIEF_EXTRACT_PROMPT) + ') : null'
        );
        if (fakeTicker) { clearInterval(fakeTicker); fakeTicker = null; }

        if (aiRes && aiRes.ok && aiRes.briefText) {
          fileContent = ctxCompressor.wrapAiBriefFile(title, aiRes.briefText);
          usedMethod = 'ai';
        } else {
          log('AI-бриф не удался (' + (aiRes && aiRes.reason || 'unknown') + '), откат на локальный CTX-1');
          await setProgress(62, 'AI-бриф недоступен (лимит) — выгружаю локально…');
          usedMethod = 'local';
        }
      }

      if (hasMsgs && !fileContent) {
        await setProgress(66, 'Собираю весь чат локально (CTX-1)…');
        const extracted = await evaluate('window.__gemSwitcher ? window.__gemSwitcher.extractCurrentChat(0) : null');
        if (extracted && Array.isArray(extracted.messages) && extracted.messages.length > 0) {
          title = extracted.title || title;
          fileContent = ctxCompressor.buildCompressedContextFile(title, extracted.messages, 0).content;
          usedMethod = 'local';
        }
      }

      if (fileContent) {
        await setProgress(80, 'Сохраняю временный файл контекста…');
        fs.mkdirSync(HANDOFF_TMP_DIR, { recursive: true });
        const tmpName = 'ctx_' + sanitizeSlug(title).slice(0, 32) + '.md';
        const tmpPath = path.join(HANDOFF_TMP_DIR, tmpName);
        fs.writeFileSync(tmpPath, fileContent, 'utf8');
        pendingHandoff = {
          method: usedMethod,
          targetEmail: target.email,
          filePath: tmpPath,
          fileBytes: Buffer.byteLength(fileContent, 'utf8'),
          promptText: ctxCompressor.buildShortFilePrompt(title),
          autoSend,
          title,
          createdAt: Date.now(),
        };
      }
    }

    await setProgress(88, 'Переключаю на ' + target.email + '…');
    const targetUrl = 'https://gemini.google.com/u/' + target.authUser + '/app';
    await cdp.send('Page.navigate', { url: targetUrl });
    state.active = target.email;
    state.activeAuthUser = target.authUser;
    lastSwitchAt = Date.now();
    log('переход выполнен:', targetUrl);
    if (!pendingHandoff) await setProgress(null);
  } catch (e) {
    if (fakeTicker) { clearInterval(fakeTicker); fakeTicker = null; }
    state.error = 'Ошибка переключения: ' + (e.message || e);
    await setProgress(null);
    log('ошибка switch:', e.message);
  } finally {
    if (fakeTicker) { clearInterval(fakeTicker); fakeTicker = null; }
    state.switching = null;
    state.autoSwitching = '';
    busy = false;
    await pushState();
  }
}

function quotaScore(a) {
  const f = a.fiveh && a.fiveh.pct != null ? a.fiveh.pct : 0;
  const w = a.weekly && a.weekly.pct != null ? a.weekly.pct : 0;
  return Math.min(f, w);
}

/** Автопереключение 1 в 1 с Antigravity: 5ч <= 10% или нед <= 1%, с ожиданием конца ответа. */
async function maybeAutoSwitch() {
  if (busy || !settings.autoSwitch || !state.active) return;
  if (Date.now() - lastSwitchAt < AUTO_COOLDOWN_MS) return;

  rebuildState();
  const active = state.accounts.find((a) => a.email.toLowerCase() === state.active.toLowerCase());
  if (!active) return;

  const fivehLow = active.fiveh && active.fiveh.pct != null && active.fiveh.pct <= AUTO_THRESHOLD_5H;
  const weekLow = active.weekly && active.weekly.pct != null && active.weekly.pct <= AUTO_THRESHOLD_WEEK;
  if (!fivehLow && !weekLow) {
    if (state.pendingSwitch) {
      state.pendingSwitch = null;
      state.warn = '';
      await pushState();
    }
    return;
  }

  if (autoSwitchDismissedFor && autoSwitchDismissedFor.toLowerCase() === state.active.toLowerCase()) {
    state.pendingSwitch = null;
    return;
  }

  const candidates = state.accounts.filter((a) =>
    a.email.toLowerCase() !== state.active.toLowerCase() &&
    a.fiveh && a.fiveh.pct != null && a.fiveh.pct > AUTO_CANDIDATE_MIN &&
    a.weekly && a.weekly.pct != null && a.weekly.pct > AUTO_CANDIDATE_MIN
  );
  if (!candidates.length) {
    state.pendingSwitch = null;
    if (!state.warn) {
      state.warn = 'Лимит на исходе, но запасного аккаунта с достаточным остатком нет.';
      await pushState();
    }
    return;
  }

  candidates.sort((a, b) => quotaScore(b) - quotaScore(a));
  const target = candidates[0];
  const reason = weekLow
    ? 'нед ' + ((active.weekly.pct || 0) * 100).toFixed(1) + '%'
    : '5ч ' + ((active.fiveh.pct || 0) * 100).toFixed(1) + '%';

  if (state.promptBusy) {
    state.pendingSwitch = { email: target.email, reason };
    state.warn = 'Лимит на исходе (' + reason + ') — переключу на ' + target.email + ' после завершения ответа.';
    await pushState();
    return;
  }

  await doSwitch({
    email: target.email,
    handoffMode: settings.handoffMode === 'pick' ? 'current' : settings.handoffMode,
    chatSource: 'current',
  }, true);
}

// ---------------------------------------------------------------------------
// Команды из UI (gemini_ui.js -> __gemSwitcherSend)
// ---------------------------------------------------------------------------
async function handleCommand(raw) {
  let msg;
  try { msg = JSON.parse(raw); } catch (e) { return; }

  if (msg.cmd === 'hello') {
    await pushState();
    refreshQuotasFromPage();
  } else if (msg.cmd === 'pageInfo') {
    if (msg.email) {
      const authUser = Number.isInteger(msg.authUser) ? msg.authUser : 0;
      const cleanEmail = String(msg.email).trim();
      state.active = cleanEmail;
      state.activeAuthUser = authUser;
      let shouldUnhide = false;
      if (pendingLogin && Date.now() - pendingLogin.startedAt <= 5 * 60 * 1000) {
        const low = cleanEmail.toLowerCase();
        const wantLow = pendingLogin.email ? pendingLogin.email.toLowerCase() : '';
        if ((wantLow && low === wantLow) || (!wantLow && !pendingLogin.knownEmails.has(low))) {
          shouldUnhide = true;
          pendingLogin = null;
          state.unbootstrappedSlot = null;
          state.info = 'Аккаунт ' + cleanEmail + ' подключён к Gemini.';
        }
      }
      saveAccountEntry(state.active, authUser, '', shouldUnhide);
    } else if (Number.isInteger(msg.authUser)) {
      state.activeAuthUser = msg.authUser;
    }
    if (msg.activeModel != null) state.activeModel = String(msg.activeModel);
    if (msg.currentChatId != null) state.currentChatId = String(msg.currentChatId);
    if (msg.currentChatTitle != null) state.currentChatTitle = String(msg.currentChatTitle);
    if (Array.isArray(msg.sidebarChats)) state.sidebarChats = msg.sidebarChats.slice(0, 40);
    await pushState();
  } else if (msg.cmd === 'addCurrent') {
    if (!msg.email) {
      state.error = 'Не удалось определить email текущего аккаунта.';
    } else {
      saveAccountEntry(msg.email, Number.isInteger(msg.authUser) ? msg.authUser : state.activeAuthUser, '', true);
      state.active = String(msg.email).trim();
      state.info = 'Аккаунт ' + state.active + ' добавлен.';
      state.error = '';
    }
    await pushState();
    refreshQuotasFromPage();
  } else if (msg.cmd === 'addGoogleAccount') {
    try {
      const cleanEmail = msg.email ? String(msg.email).trim() : '';
      const nextSlot = computeNextSlot();
      pendingLogin = {
        email: cleanEmail,
        expectedSlot: nextSlot,
        knownEmails: new Set(Object.keys(loadAccountsRaw().accounts)),
        triedSlots: {},
        startedAt: Date.now(),
      };
      dismissedBootstrapSlots.clear();
      const continueUrl = 'https://gemini.google.com/u/' + nextSlot + '/app';
      const hint = cleanEmail ? '&Email=' + encodeURIComponent(cleanEmail) : '';
      log('вход в Google-аккаунт:', cleanEmail || '(новый)', '-> continue', continueUrl);
      await cdp.send('Page.navigate', {
        url: 'https://accounts.google.com/AddSession?continue=' + encodeURIComponent(continueUrl) + hint,
      });
    } catch (e) {
      pendingLogin = null;
      state.error = 'Не удалось открыть страницу входа Google: ' + e.message;
      await pushState();
    }
  } else if (msg.cmd === 'activateSlot' && Number.isInteger(msg.authUser) && msg.authUser >= 0) {
    if (busy) return;
    const slot = msg.authUser;
    state.unbootstrappedSlot = null;
    dismissedBootstrapSlots.delete(slot);
    log('активация слота Google /u/' + slot);
    await pushState();
    await cdp.send('Page.navigate', { url: 'https://gemini.google.com/u/' + slot + '/app' });
  } else if (msg.cmd === 'dismissSlot') {
    if (state.unbootstrappedSlot != null) dismissedBootstrapSlots.add(state.unbootstrappedSlot);
    state.unbootstrappedSlot = null;
    await pushState();
  } else if (msg.cmd === 'toggleModule' && msg.module) {
    store.setModuleEnabled(String(msg.module), !!msg.enabled);
  } else if (msg.cmd === 'quitAll') {
    log('полный выход AG+G Switcher по запросу из Gemini UI');
    store.bus.emit('quitAll');
  } else if (msg.cmd === 'remove' && msg.email) {
    if (busy) return;
    removeAccountEntry(msg.email);
    log('удалён аккаунт:', msg.email);
    await pushState();
  } else if (msg.cmd === 'switch') {
    if (busy) return;
    await doSwitch(msg, false);
  } else if (msg.cmd === 'switchNow') {
    if (busy || !state.pendingSwitch) return;
    await doSwitch({
      email: state.pendingSwitch.email,
      handoffMode: settings.handoffMode === 'pick' ? 'current' : settings.handoffMode,
      chatSource: 'current',
    }, true);
  } else if (msg.cmd === 'cancelAutoSwitch') {
    autoSwitchDismissedFor = state.active || '';
    state.pendingSwitch = null;
    state.warn = 'Автопереключение отменено для текущего аккаунта.';
    await pushState();
  } else if (msg.cmd === 'promptBusy') {
    state.promptBusy = !!msg.busy;
    if (!state.promptBusy) {
      // После завершения ответа обновляем реальные квоты и проверяем отложенное переключение
      if (state.pendingSwitch && !busy) {
        const targetEmail = state.pendingSwitch.email;
        await doSwitch({
          email: targetEmail,
          handoffMode: settings.handoffMode === 'pick' ? 'current' : settings.handoffMode,
          chatSource: 'current',
        }, true);
      } else {
        setTimeout(refreshQuotasFromPage, 2500);
      }
    }
  } else if (msg.cmd === 'exportChat') {
    if (busy) return;
    busy = true;
    try {
      await setProgress(20, 'Собираю чат для скачивания…');
      const extracted = await extractChatFromPage(msg.chatSource || 'current', msg.chatUrl);
      if (!extracted || !extracted.messages || !extracted.messages.length) {
        state.warn = 'В выбранном чате нет сообщений для выгрузки.';
        await setProgress(null);
      } else {
        await setProgress(70, 'Выберите папку для сохранения файла…');
        const defaultName = sanitizeSlug(extracted.title || 'gemini_chat') + '.md';
        const savePath = await pickSaveFilePath(defaultName);
        if (savePath) {
          const md = formatChatAsMarkdown(state.active, extracted.title, extracted.url, extracted.messages);
          fs.writeFileSync(savePath, md, 'utf8');
          state.info = 'Чат «' + (extracted.title || 'Чат') + '» сохранён: ' + path.basename(savePath);
        }
        await setProgress(null);
      }
    } catch (e) {
      state.error = 'Не удалось выгрузить чат: ' + e.message;
      await setProgress(null);
    } finally {
      busy = false;
      await pushState();
    }
  } else if (msg.cmd === 'updateSettings' && msg.settings) {
    saveSettings(msg.settings);
    await pushState();
  } else if (msg.cmd === 'clearInfo') {
    state.info = '';
    state.error = '';
    await pushState();
  } else if (msg.cmd === 'refresh') {
    await refreshQuotasFromPage();
  } else if (msg.cmd === 'update') {
    await updater.doUpdate();
  } else if (msg.cmd === 'checkUpdate') {
    await updater.checkUpdates(true);
  } else if (msg.cmd === 'quit') {
    // Отключаем только модуль Gemini, оставляя Antigravity работать
    log('отключение модуля Gemini из UI');
    store.setModuleEnabled('gemini', false);
  }
}

// ---------------------------------------------------------------------------
// Основной цикл подключения
// ---------------------------------------------------------------------------
async function attach() {
  const page = await findGeminiPage();
  if (!page || !page.webSocketDebuggerUrl) return false;
  if (cdp && !cdp.closed && cdpUrl === page.webSocketDebuggerUrl) return true;
  if (cdp) cdp.close();

  cdp = await Cdp.connect(page.webSocketDebuggerUrl);
  cdpUrl = page.webSocketDebuggerUrl;
  cdp.onclose = () => { log('cdp отключён'); cdp = null; cdpUrl = null; };
  cdp.on('Runtime.bindingCalled', (p) => {
    if (p.name === '__gemSwitcherSend') handleCommand(p.payload);
  });
  cdp.on('Page.loadEventFired', () => {
    setTimeout(async () => {
      if (!cdp || cdp.closed) return;
      try { await cdp.send('Runtime.addBinding', { name: '__gemSwitcherSend' }); } catch (e) { /* ignore */ }
      await injectPanel();
    }, 1000);
  });
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Runtime.addBinding', { name: '__gemSwitcherSend' });
  log('подключён к', String(page.url).slice(0, 70));
  return true;
}

async function tick() {
  try {
    if (!(await attach())) return;
    const status = await evaluate('location.hostname === "gemini.google.com" ? (!!(window.__gemSwitcher && window.__gemSwitcherInstalled && document.getElementById("gem-switcher-host")) ? "ok" : "need") : "other"');
    if (status === 'need') await injectPanel();
  } catch (e) {
    log('tick error:', e.message);
  }
}

async function start() {
  if (running) return;
  running = true;
  cleanupTmpFiles();
  loadSettings();
  rebuildState();
  log('старт модуля Gemini Desktop (CDP port ' + settings.cdpPort + ')');

  try {
    await patcher.ensureGeminiWithCdp(settings.cdpPort, log, true);
  } catch (e) {
    log('предупреждение патчера/запуска:', e.message);
  }

  if (await attach()) {
    // Сносим предыдущую версию оверлея в уже открытом окне, чтобы подхватился свежий UI
    try { await evaluate('window.__gemSwitcher && window.__gemSwitcher.destroy && window.__gemSwitcher.destroy()'); } catch (e) { /* ignore */ }
    await injectPanel();
  }
  tickTimer = setInterval(() => { if (running) tick(); }, 4000);
  quotaTimer = setInterval(() => { if (running && !busy) refreshQuotasFromPage(); }, QUOTA_REFRESH_MS);
}

async function stop() {
  if (!running) return;
  running = false;
  cleanupTmpFiles();
  log('остановка модуля Gemini Desktop');
  if (tickTimer) { clearInterval(tickTimer); tickTimer = null; }
  if (quotaTimer) { clearInterval(quotaTimer); quotaTimer = null; }
  try { await evaluate('window.__gemSwitcher && window.__gemSwitcher.destroy()'); } catch (e) { /* ignore */ }
  if (cdp) { cdp.close(); cdp = null; cdpUrl = null; }
}

function isRunning() {
  return running;
}

store.bus.on('accountsChanged', (ev) => {
  if (!running) return;
  if (ev && ev.action === 'remove' && ev.email && ev.source !== 'gemini') {
    const key = String(ev.email).trim().toLowerCase();
    const data = loadAccountsRaw();
    if (data.accounts[key]) delete data.accounts[key];
    if (!data.hidden.includes(key)) data.hidden.push(key);
    writeJson(ACCOUNTS_FILE, data);
  }
  pushState().catch(() => {});
});

store.bus.on('modulesChanged', () => {
  if (running) pushState().catch(() => {});
});

store.bus.on('updateChanged', () => {
  if (running) pushState().catch(() => {});
});

module.exports = { start, stop, isRunning, pushState, refreshQuotasFromPage };
