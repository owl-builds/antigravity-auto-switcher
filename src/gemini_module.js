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
const https = require('https');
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
const GEMINI_NOCDP_FLAG = path.join(SW_DATA, 'gemini.nocdp');
const UI_FILE = path.join(__dirname, 'gemini_ui.js');
const PS_EXE = path.join(process.env.WINDIR || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');

const DEFAULT_SETTINGS = store.DEFAULT_CONFIG.gemini;

const MAX_PROMPT_CHARS = 48000;
const AUTO_THRESHOLD_5H = 0.10;   // переключать при <= 10% на 5ч окне
const AUTO_THRESHOLD_WEEK = 0.01; // переключать при <= 1% на недельном окне
const AUTO_CANDIDATE_MIN = 0.15;  // кандидат должен иметь > 15% на обоих окнах
const AUTO_COOLDOWN_MS = 120 * 1000;
const QUOTA_REFRESH_MS = 45 * 1000;
const TICK_MS = 3000;
const COLD_BOOT_UPTIME_SEC = 300;        // первые 5 мин после загрузки Windows считаем холодным стартом
const FRESH_PROC_MAX_MS = 45 * 1000;     // процесс Gemini младше 45с безопасен для автоперезапуска с CDP
const START_GRACE_MS = 12 * 1000;        // окно старта самого модуля
const START_FRESH_PROC_MAX_MS = 120 * 1000;
const CDP_WARMUP_MS = 15 * 1000;         // время прогрева Electron при старте с --remote-debugging-port
const AUTO_RESTART_COOLDOWN_MS = 35 * 1000;
const AUTO_RESTART_WINDOW_MS = 10 * 60 * 1000;
const AUTO_RESTART_MAX_IN_WINDOW = 3;

let running = false;
let tickTimer = null;
let quotaTimer = null;
let injectTimer = null;
let tickInFlight = false;
let cdpRestartInProgress = false;
let settings = Object.assign({}, DEFAULT_SETTINGS);
let cdp = null;
let cdpUrl = null;
let attachedTargetId = '';
let injecting = false;
let busy = false;
let refreshingQuotas = false;
let lastSwitchAt = 0;
let autoSwitchDismissedFor = '';
let pendingHandoff = null; // { targetEmail, promptText, autoSend, title, createdAt }
let pendingLogin = null;   // { email, expectedSlot, knownEmails, triedSlots, startedAt }
let dismissedBootstrapSlots = new Set();
const sessionMissCounts = new Map(); // emailLower -> { count, reason }
const SWITCH_EXPIRE_GRACE_MS = 25 * 1000;
const EXPIRE_CONFIRM_MIN_COUNT = 2;
let uiSource = '';
let geminiNoCdpState = false;
let geminiNoCdpReason = '';
let lastDiagKey = '';
let moduleStartedAt = 0;
let lastPatchAttemptAt = 0;
let autoRestartTimestamps = [];
let attemptedNoCdpPids = new Set();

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

/** Логирует диагностическое состояние только при его смене (без спама на каждый тик). */
function logDiag(key, ...args) {
  if (key === lastDiagKey) return;
  lastDiagKey = key;
  log(...args);
}

/** Обновляет файл-флаг gemini.nocdp для честного статуса и кнопки перезапуска в трее. */
function updateGeminiNoCdpFlag(noCdp, reason) {
  const next = !!noCdp;
  const cleanReason = next ? String(reason || 'CDP недоступен') : '';
  if (next === geminiNoCdpState && cleanReason === geminiNoCdpReason) return;
  geminiNoCdpState = next;
  geminiNoCdpReason = cleanReason;
  try {
    if (next) {
      fs.mkdirSync(SW_DATA, { recursive: true });
      fs.writeFileSync(GEMINI_NOCDP_FLAG, cleanReason || '1', 'utf8');
    } else if (fs.existsSync(GEMINI_NOCDP_FLAG)) {
      fs.unlinkSync(GEMINI_NOCDP_FLAG);
    }
  } catch (e) { /* ignore */ }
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

function saveAccountEntry(email, authUser, tier, unhide, opts) {
  if (!email) return;
  const key = String(email).trim().toLowerCase();
  if (!unhide && store.isEmailHidden(email)) return;
  const data = loadAccountsRaw();
  if (!unhide && data.hidden.includes(key)) return;
  if (unhide) data.hidden = data.hidden.filter((x) => x !== key);
  const prev = data.accounts[key] || {};
  const hasExplicitSlot = !opts || opts.hasExplicitSlot !== false;
  let idx;
  if (Number.isInteger(authUser) && authUser >= 0) {
    // Если URL без /u/N/ (например /app), detectAuthUser даёт 0 — не перетираем старый слот > 0, если слот 0 уже занят другим живым аккаунтом
    const slot0Owner = Object.keys(data.accounts).find(
      (k) => k !== key && data.accounts[k] && data.accounts[k].authUser === 0 && !data.accounts[k].sessionExpired
    );
    if (!hasExplicitSlot && authUser === 0 && Number.isInteger(prev.authUser) && prev.authUser > 0 && slot0Owner) {
      idx = prev.authUser;
    } else {
      idx = authUser;
    }
  } else {
    idx = Number.isInteger(prev.authUser) ? prev.authUser : 0;
  }
  data.accounts[key] = {
    email: String(email).trim(),
    authUser: idx,
    tier: tier || prev.tier || '',
    addedAt: prev.addedAt || new Date().toISOString(),
    lastSeenAt: new Date().toISOString(),
    sessionExpired: false,
    needsActivation: false,
    sessionExpiredReason: '',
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

function saveScannedQuotas(rows, scanMeta) {
  const safeRows = Array.isArray(rows) ? rows : [];
  const meta = scanMeta || {};
  const osidRedirectSlots = Array.isArray(meta.osidRedirectSlots) ? meta.osidRedirectSlots : [];
  const fallbackSlots = Array.isArray(meta.fallbackSlots) ? meta.fallbackSlots : [];
  const checkedSlots = Number.isInteger(meta.checkedSlots) ? meta.checkedSlots : 0;
  const googleSessions = Array.isArray(meta.googleSessions) && meta.googleSessions.length > 0 ? meta.googleSessions : null;
  const nodeChecks = meta.nodeChecks instanceof Map ? meta.nodeChecks : new Map();
  const inSwitchGrace = !!meta.inSwitchGrace;
  const activeEmailLow = String(state.active || '').trim().toLowerCase();

  if (!safeRows.length && !osidRedirectSlots.length && !fallbackSlots.length && !googleSessions && nodeChecks.size === 0) {
    return { statusChanged: false, knownSlots: new Set(), newUnbootstrappedSlots: [] };
  }

  const accData = loadAccountsRaw();
  const qData = loadQuotasRaw();
  const now = Date.now();

  const foundEmails = [];
  const foundKeys = new Set();
  const liveSlotOwner = new Map(); // authUser -> emailLower
  let statusChanged = false;

  // 1. Сначала фиксируем все реально живые слоты из /u/N/usage и автоматически чиним authUser
  for (const row of safeRows) {
    if (!row || !row.email) continue;
    const key = String(row.email).trim().toLowerCase();
    if (accData.hidden.includes(key) || store.isEmailHidden(row.email)) continue;

    foundEmails.push(String(row.email).trim());
    foundKeys.add(key);
    sessionMissCounts.delete(key);
    const prev = accData.accounts[key] || {};
    const slot = Number.isInteger(row.authUser) ? row.authUser : (prev.authUser || 0);
    liveSlotOwner.set(slot, key);
    if (prev.sessionExpired || prev.needsActivation || prev.authUser !== slot) {
      statusChanged = true;
      if (Number.isInteger(prev.authUser) && prev.authUser !== slot) {
        log('автопочинка слота Gemini для', row.email + ':', '/u/' + prev.authUser, '->', '/u/' + slot);
      }
    }

    const tLbl = tierLabel(row.tier) || prev.tier || '';
    accData.accounts[key] = {
      email: String(row.email).trim(),
      authUser: slot,
      tier: tLbl,
      addedAt: prev.addedAt || new Date().toISOString(),
      lastSeenAt: new Date().toISOString(),
      sessionExpired: false,
      needsActivation: false,
      sessionExpiredReason: '',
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

  // Индекс реальных Google-слотов из accounts.google.com/ListAccounts (если получен)
  const googleByEmail = new Map();
  if (googleSessions) {
    for (const gs of googleSessions) {
      if (gs && gs.email) {
        googleByEmail.set(String(gs.email).trim().toLowerCase(), gs);
      }
    }
  }

  const osidSlotMap = new Map();
  for (const osItem of osidRedirectSlots) {
    if (osItem && Number.isInteger(osItem.authUser)) {
      osidSlotMap.set(osItem.authUser, String(osItem.reason || 'osid_redirect'));
    }
  }
  const fallbackSlotSet = new Set();
  for (const fsItem of fallbackSlots) {
    if (fsItem && Number.isInteger(fsItem.authUser)) fallbackSlotSet.add(fsItem.authUser);
  }

  // 2. Сопоставляем оставшиеся сохранённые аккаунты: чётко разделяем "Сессия не активирована" vs "Сессия истекла"
  const knownSlots = new Set();
  for (const key of Object.keys(accData.accounts)) {
    const a = accData.accounts[key];
    if (!a) continue;
    if (foundKeys.has(key)) {
      if (Number.isInteger(a.authUser) && a.authUser >= 0) knownSlots.add(a.authUser);
      continue;
    }

    const gs = googleByEmail.get(key);
    const nodeCheck = Number.isInteger(a.authUser) && a.authUser >= 0 ? nodeChecks.get(a.authUser) : null;
    let nextExpired = !!a.sessionExpired;
    let nextNeedsAct = !!a.needsActivation;
    let nextReason = a.sessionExpiredReason || '';
    let candidateExpired = false;
    let candidateReason = '';

    const nodeCheckEmailLow = nodeCheck && nodeCheck.email ? String(nodeCheck.email).trim().toLowerCase() : '';
    const nodeCheckMatchesAccount = nodeCheck && (
      nodeCheck.status === 'tech_redirect' ||
      (nodeCheck.status === 'ok' && (!nodeCheckEmailLow || nodeCheckEmailLow === key))
    );

    const isWorkspaceDomain = !/@(gmail|googlemail)\.com$/i.test(key);
    const usageUnavailableForWorkspace = isWorkspaceDomain && nodeCheck &&
      (nodeCheck.reason === 'http_403' || nodeCheck.reason === 'http_404' || /^other_redirect_/.test(String(nodeCheck.reason || '')));

    if (nodeCheckMatchesAccount || usageUnavailableForWorkspace) {
      // Реальный HTTP-ответ /u/N/usage подтвердил живую сессию (либо у Workspace-домена недоступна потребительская страница /usage)
      sessionMissCounts.delete(key);
      nextExpired = false;
      nextNeedsAct = false;
      nextReason = '';
    } else if (nodeCheck && nodeCheck.status === 'osid_unactivated') {
      // Реальный Location подтвердил пассивный OSID-редирект с живой Google-сессией
      sessionMissCounts.delete(key);
      nextExpired = false;
      nextNeedsAct = true;
      nextReason = nodeCheck.reason || 'osid_unactivated';
    } else if (gs) {
      // Аккаунт реально присутствует в Google-сессии Chromium Electron — обновляем его фактический слот
      if (Number.isInteger(gs.authUser) && gs.authUser >= 0 && a.authUser !== gs.authUser) {
        a.authUser = gs.authUser;
        statusChanged = true;
      }
      if (gs.validSession) {
        // Google-сессия валидна, но /u/N/usage не отдал HTML -> нужна 1-клик активация OSID для Gemini
        sessionMissCounts.delete(key);
        nextExpired = false;
        nextNeedsAct = true;
        nextReason = 'osid_unactivated';
      } else {
        // Google-сессия сообщила validSession === false — требуем подтверждение
        candidateExpired = true;
        candidateReason = 'google_signed_out';
      }
    } else if (nodeCheck && nodeCheck.status === 'login_required') {
      // Реальный Location подтвердил редирект на страницу входа accounts.google.com/v3/signin или ServiceLogin
      candidateExpired = true;
      candidateReason = nodeCheck.reason || 'auth_redirect_confirmed';
    } else if (nodeCheck && nodeCheck.status === 'fallback') {
      candidateExpired = true;
      candidateReason = 'slot_fallback';
    } else if (nodeCheck && nodeCheck.status === 'unknown') {
      // Сетевая ошибка или неясный ответ — не трогаем статус сессии
    } else if (googleSessions !== null) {
      // ListAccounts вернул непустой список, но этого аккаунта в нём нет
      candidateExpired = true;
      candidateReason = 'not_signed_in';
    } else {
      // Фоллбэк без ListAccounts и без Node-проверки: различаем OSID-редирект и fallback на /u/0
      if (osidSlotMap.has(a.authUser)) {
        sessionMissCounts.delete(key);
        nextExpired = false;
        nextNeedsAct = true;
        nextReason = osidSlotMap.get(a.authUser);
      } else if (fallbackSlotSet.has(a.authUser)) {
        candidateExpired = true;
        candidateReason = 'slot_fallback';
      } else if (liveSlotOwner.has(a.authUser) && liveSlotOwner.get(a.authUser) !== key) {
        candidateExpired = true;
        candidateReason = 'slot_reassigned';
      } else if (safeRows.length > 0 && (checkedSlots === 0 || a.authUser < checkedSlots)) {
        candidateExpired = true;
        candidateReason = 'session_missing';
      }
    }

    if (candidateExpired) {
      const recentlySeen = a.lastSeenAt && (Date.now() - Date.parse(a.lastSeenAt)) < SWITCH_EXPIRE_GRACE_MS;
      const skipForGrace = inSwitchGrace || (key === activeEmailLow && safeRows.length === 0) || (!a.sessionExpired && recentlySeen);
      if (skipForGrace) {
        // Сразу после переключения или при неполном опросе не вешаем ложный слёт сессии
      } else if (a.sessionExpired) {
        nextExpired = true;
        nextNeedsAct = false;
        nextReason = candidateReason || nextReason;
      } else {
        const prevMiss = sessionMissCounts.get(key) || { count: 0, reason: '' };
        const nextCount = prevMiss.count + 1;
        sessionMissCounts.set(key, { count: nextCount, reason: candidateReason });
        if (nextCount >= EXPIRE_CONFIRM_MIN_COUNT) {
          nextExpired = true;
          nextNeedsAct = false;
          nextReason = candidateReason;
        } else {
          log('предварительный промах проверки сессии для', a.email, '(/u/' + a.authUser + ', причина:', candidateReason + ', попытка ' + nextCount + '/' + EXPIRE_CONFIRM_MIN_COUNT + ') — ожидаю подтверждение');
        }
      }
    }

    if (Number.isInteger(a.authUser) && a.authUser >= 0) knownSlots.add(a.authUser);

    if (!!a.sessionExpired !== nextExpired || !!a.needsActivation !== nextNeedsAct || (a.sessionExpiredReason || '') !== nextReason) {
      statusChanged = true;
      if (nextExpired && !a.sessionExpired) {
        log('сессия Gemini истекла для', a.email, '(/u/' + a.authUser + ', причина:', nextReason + ') — исключён из автопереключения');
      } else if (nextNeedsAct && !a.needsActivation) {
        log('слот Gemini не активирован для', a.email, '(/u/' + a.authUser + ') — требуется активация OSID');
      }
    }
    a.sessionExpired = nextExpired;
    a.needsActivation = nextNeedsAct;
    a.sessionExpiredReason = nextReason;
    if (nextExpired && !a.sessionExpiredAt) a.sessionExpiredAt = new Date().toISOString();
    if (!nextExpired) delete a.sessionExpiredAt;
  }

  // 3. Определяем действительно НОВЫЕ неактивированные слоты (неизвестные в gemini_accounts.json)
  const newUnbootstrappedSlots = [];
  if (googleSessions !== null) {
    for (const gs of googleSessions) {
      if (!gs || !gs.validSession || !gs.email) continue;
      const low = String(gs.email).trim().toLowerCase();
      if (foundKeys.has(low) || accData.accounts[low] || accData.hidden.includes(low)) continue;
      if (Number.isInteger(gs.authUser) && gs.authUser >= 0) {
        newUnbootstrappedSlots.push(gs.authUser);
      }
    }
  } else {
    for (const osItem of osidRedirectSlots) {
      if (osItem && Number.isInteger(osItem.authUser) && !knownSlots.has(osItem.authUser) && !fallbackSlotSet.has(osItem.authUser)) {
        newUnbootstrappedSlots.push(osItem.authUser);
      }
    }
  }

  writeJson(ACCOUNTS_FILE, accData);
  writeJson(QUOTAS_FILE, qData);
  if (foundEmails.length) store.registerEmailsBatch(foundEmails, 'gemini');
  return { statusChanged, knownSlots, newUnbootstrappedSlots };
}

/** Открывает нативный диалог Windows "Сохранить как..." поверх окна Gemini и возвращает результат. */
function pickSaveFilePath(defaultFileName) {
  return new Promise((resolve) => {
    const safeName = String(defaultFileName || 'gemini_chat.md')
      .replace(/[\r\n\0]/g, '')
      .replace(/'/g, "''");
    const psScript = [
      'try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch {}',
      '$ErrorActionPreference = "Stop"',
      'Add-Type -AssemblyName System.Windows.Forms',
      'Add-Type -AssemblyName System.Drawing',
      '[System.Windows.Forms.Application]::EnableVisualStyles()',
      'try {',
      "  Add-Type -Namespace Win32 -Name NativeDialog -MemberDefinition '[DllImport(\"user32.dll\")] public static extern bool SetForegroundWindow(IntPtr hWnd); [DllImport(\"user32.dll\")] public static extern bool BringWindowToTop(IntPtr hWnd);'",
      '} catch {}',
      '$owner = $null',
      '$dlg = $null',
      'try {',
      '  $owner = New-Object System.Windows.Forms.Form',
      '  $owner.Text = "AG+G Switcher"',
      '  $owner.TopMost = $true',
      '  $owner.TopLevel = $true',
      '  $owner.ShowInTaskbar = $false',
      '  $owner.FormBorderStyle = [System.Windows.Forms.FormBorderStyle]::FixedToolWindow',
      '  $owner.StartPosition = [System.Windows.Forms.FormStartPosition]::CenterScreen',
      '  $owner.Opacity = 0',
      '  $owner.Size = New-Object System.Drawing.Size(1, 1)',
      '  $owner.Show()',
      '  $owner.Activate()',
      '  $owner.BringToFront()',
      '  try { [Win32.NativeDialog]::BringWindowToTop($owner.Handle) | Out-Null; [Win32.NativeDialog]::SetForegroundWindow($owner.Handle) | Out-Null } catch {}',
      '  $dlg = New-Object System.Windows.Forms.SaveFileDialog',
      "  $dlg.Title = 'Сохранить чат Gemini'",
      "  $dlg.Filter = 'Markdown (*.md)|*.md|Text (*.txt)|*.txt|All files (*.*)|*.*'",
      "  $dlg.FileName = '" + safeName + "'",
      '  $dlg.RestoreDirectory = $true',
      '  $dlg.AddExtension = $true',
      "  $dlg.DefaultExt = 'md'",
      '  $res = $dlg.ShowDialog($owner)',
      '  if ($res -eq [System.Windows.Forms.DialogResult]::OK) {',
      '    [Console]::Out.Write($dlg.FileName)',
      '  }',
      '} finally {',
      '  if ($dlg) { try { $dlg.Dispose() } catch {} }',
      '  if ($owner) { try { $owner.Close(); $owner.Dispose() } catch {} }',
      '}',
    ].join('\r\n');

    const encoded = Buffer.from(psScript, 'utf16le').toString('base64');
    execFile(
      PS_EXE,
      ['-STA', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
      { windowsHide: true, timeout: 180000, encoding: 'utf8' },
      (err, stdout, stderr) => {
        const outPath = String(stdout || '').replace(/^\uFEFF/, '').trim();
        const errText = String(stderr || '').replace(/^\uFEFF/, '').trim();
        if (err) {
          const code = err.code != null ? err.code : (err.killed ? 'timeout' : 'error');
          log('SaveFileDialog ошибка (code=' + code + '):', err.message, errText ? ('| stderr: ' + errText.slice(0, 400)) : '');
          return resolve({
            ok: false,
            path: '',
            cancelled: false,
            error: err.killed ? 'Таймаут диалога сохранения файла.' : ('Ошибка диалога сохранения (code ' + code + ').'),
          });
        }
        if (errText) {
          log('SaveFileDialog stderr (exit 0):', errText.slice(0, 400));
        }
        if (!outPath) {
          log('SaveFileDialog: выбор файла отменён пользователем');
          return resolve({ ok: true, path: '', cancelled: true, error: '' });
        }
        resolve({ ok: true, path: outPath, cancelled: false, error: '' });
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
      sessionExpired: !!a.sessionExpired,
      needsActivation: !a.sessionExpired && !!a.needsActivation,
      sessionExpiredReason: a.sessionExpiredReason || '',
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
      sessionExpired: false,
      needsActivation: false,
      sessionExpiredReason: '',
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

async function findGeminiTargets() {
  try {
    const res = await requestJson('http://127.0.0.1:' + settings.cdpPort + '/json/list', 2500);
    if (res.status !== 200 || !Array.isArray(res.json)) {
      return { alive: false, primary: null, auth: null, list: [] };
    }
    const list = res.json;
    const primary = list.find((t) =>
      t.type === 'page' && /^https:\/\/gemini\.google\.com(\/|$)/i.test(String(t.url))
    ) || null;
    const auth = list.find((t) =>
      t.type === 'page' && /^https:\/\/(accounts|myaccount)\.google\.com(\/|$)/i.test(String(t.url))
    ) || null;
    return { alive: true, primary, auth, list };
  } catch (e) {
    return { alive: false, primary: null, auth: null, list: [] };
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

async function checkPromptBusy() {
  if (!cdp || cdp.closed) return true;
  try {
    const res = await evaluate('!!(window.__gemSwitcher && window.__gemSwitcher.isPromptBusy && window.__gemSwitcher.isPromptBusy())');
    state.promptBusy = !!res;
  } catch (e) {
    return true;
  }
  return state.promptBusy;
}

function getKnownAuthUserSlots() {
  const data = loadAccountsRaw();
  const slots = [];
  for (const key of Object.keys(data.accounts)) {
    const a = data.accounts[key];
    if (a && Number.isInteger(a.authUser) && a.authUser >= 0 && !slots.includes(a.authUser)) {
      slots.push(a.authUser);
    }
  }
  return slots;
}

/**
 * Тихо запрашивает список реальных Google-слотов текущей сессии Electron через accounts.google.com/ListAccounts
 * с куками из CDP (без навигации основного окна). Возвращает массив [{ authUser, email, validSession }] или null.
 */
async function fetchGoogleSessionList() {
  if (!cdp || cdp.closed) return null;
  try {
    const ck = await cdp.send('Network.getCookies', { urls: ['https://accounts.google.com/'] });
    const cookies = (ck && Array.isArray(ck.cookies)) ? ck.cookies : [];
    if (!cookies.length) return null;
    const cookieHeader = cookies.map((c) => c.name + '=' + c.value).join('; ');
    const body = await new Promise((resolve, reject) => {
      const req = https.request({
        hostname: 'accounts.google.com',
        path: '/ListAccounts?gpsia=1&source=ogb&mo=1&origin=https%3A%2F%2Fgemini.google.com',
        method: 'POST',
        headers: {
          Cookie: cookieHeader,
          'Content-Type': 'application/x-www-form-urlencoded',
          'Content-Length': 0,
        },
        timeout: 4500,
      }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          if (res.statusCode !== 200) return resolve('');
          resolve(Buffer.concat(chunks).toString('utf8'));
        });
      });
      req.on('timeout', () => { req.destroy(); resolve(''); });
      req.on('error', () => resolve(''));
      req.end();
    });
    if (!body) return null;
    const parsed = JSON.parse(body.replace(/^\)\]\}'\s*/, ''));
    const list = Array.isArray(parsed && parsed[1]) ? parsed[1] : null;
    if (!list) return null;
    const out = [];
    for (let idx = 0; idx < list.length; idx++) {
      const a = list[idx];
      if (!Array.isArray(a) || !a[3]) continue;
      out.push({
        authUser: idx,
        email: String(a[3]).trim(),
        validSession: a[9] === 1 || a[9] === true,
      });
    }
    return out.length > 0 ? out : null;
  } catch (e) {
    return null;
  }
}

/** Выполняет одиночный HTTPS GET без авто-редиректов и возвращает { statusCode, location, body }. */
function httpsGetNoRedirect(targetUrl, cookieHeader, timeoutMs) {
  return new Promise((resolve) => {
    let u;
    try { u = new URL(targetUrl); } catch (e) { return resolve(null); }
    const req = https.request({
      hostname: u.hostname,
      port: u.port || 443,
      path: u.pathname + u.search,
      method: 'GET',
      headers: {
        Cookie: cookieHeader || '',
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        Accept: 'text/html,application/xhtml+xml,*/*;q=0.8',
      },
      timeout: timeoutMs || 4500,
    }, (res) => {
      const statusCode = res.statusCode || 0;
      const location = res.headers && res.headers.location ? String(res.headers.location) : '';
      // Для 3xx тело не нужно — сразу завершаем чтение
      if (statusCode >= 300 && statusCode < 400) {
        res.resume();
        return resolve({ statusCode, location, body: '' });
      }
      const chunks = [];
      let total = 0;
      res.on('data', (c) => {
        if (total < 65536) {
          chunks.push(c);
          total += c.length;
        }
      });
      res.on('end', () => {
        resolve({ statusCode, location, body: Buffer.concat(chunks).toString('utf8') });
      });
    });
    req.on('timeout', () => { req.destroy(); resolve(null); });
    req.on('error', () => resolve(null));
    req.end();
  });
}

/**
 * Проверяет реальный HTTP-статус и заголовок Location для /u/N/usage через Node HTTPS с куками из CDP.
 * Отличает технические редиректы Google (?pli=1, passive OSID, CheckCookie) от реального разлогина (v3/signin, интерактивный ServiceLogin).
 */
async function inspectUsageSlotViaNode(authUser, gemCookieHeader, accCookieHeader) {
  if (!Number.isInteger(authUser) || authUser < 0 || !gemCookieHeader) {
    return { status: 'unknown', reason: 'no_cookies' };
  }
  const startUrl = 'https://gemini.google.com/u/' + authUser + '/usage';
  const r1 = await httpsGetNoRedirect(startUrl, gemCookieHeader, 4500);
  if (!r1) return { status: 'unknown', reason: 'net_error' };

  if (r1.statusCode === 200) {
    const mEmail = r1.body.match(/"oPEP7c":"([^"]+@[^"]+)"/);
    if (mEmail) return { status: 'ok', email: mEmail[1].trim() };
    const looksLikeLogin = /accounts\.google\.com\/(?:ServiceLogin|v3\/signin|InteractiveLogin)/i.test(r1.body);
    return looksLikeLogin
      ? { status: 'login_required', reason: 'http_200_login' }
      : { status: 'unknown', reason: 'http_200_no_email' };
  }

  if (r1.statusCode >= 300 && r1.statusCode < 400 && r1.location) {
    let loc1;
    try { loc1 = new URL(r1.location, startUrl); } catch (e) { return { status: 'unknown', reason: 'bad_location' }; }
    const host1 = loc1.hostname.toLowerCase();
    const path1 = loc1.pathname || '';

    if (host1 === 'gemini.google.com') {
      const mSlot = path1.match(/^\/u\/(\d+)(?:\/|$)/);
      const targetSlot = mSlot ? parseInt(mSlot[1], 10) : -1;
      if (authUser > 0 && (targetSlot === 0 || (targetSlot === -1 && /^\/(usage|app)(\/|$)/i.test(path1)))) {
        return { status: 'fallback', reason: 'slot_fallback', location: loc1.href };
      }
      return { status: 'tech_redirect', reason: 'same_origin_redirect', location: loc1.href };
    }

    if (host1 === 'accounts.google.com') {
      const isInteractiveLogin = /\/(?:v3\/signin|InteractiveLogin|AccountChooser|signin\/)/i.test(path1);
      const isServiceLogin = /\/ServiceLogin/i.test(path1);
      const hasPassiveOrOsid = loc1.searchParams.has('passive') || loc1.searchParams.get('osid') === '1';
      const isTechAuth = /\/(?:CheckCookie|MergeSession|SetOSID)/i.test(path1);

      if (isInteractiveLogin || (isServiceLogin && !hasPassiveOrOsid)) {
        return { status: 'login_required', reason: 'auth_redirect_confirmed', location: loc1.href };
      }

      if ((isServiceLogin && hasPassiveOrOsid) || isTechAuth) {
        // Делаем один проверочный шаг на accounts.google.com с куками, чтобы отличить живой OSID от истёкшей сессии
        if (accCookieHeader) {
          const r2 = await httpsGetNoRedirect(loc1.href, accCookieHeader, 4500);
          if (r2 && r2.statusCode >= 300 && r2.statusCode < 400 && r2.location) {
            try {
              const loc2 = new URL(r2.location, loc1.href);
              const host2 = loc2.hostname.toLowerCase();
              const path2 = loc2.pathname || '';
              if (host2 === 'gemini.google.com' || /\/(?:CheckCookie|MergeSession|SetOSID)/i.test(path2)) {
                return { status: 'osid_unactivated', reason: 'osid_passive_ok', location: loc2.href };
              }
              if (host2 === 'accounts.google.com' && (
                /\/(?:v3\/signin|InteractiveLogin|AccountChooser|signin\/)/i.test(path2) ||
                (/\/ServiceLogin/i.test(path2) && !loc2.searchParams.has('passive'))
              )) {
                return { status: 'login_required', reason: 'auth_redirect_confirmed', location: loc2.href };
              }
            } catch (e) { /* ignore */ }
          }
        }
        return { status: 'osid_unactivated', reason: 'osid_redirect', location: loc1.href };
      }
    }
    return { status: 'unknown', reason: 'other_redirect_' + r1.statusCode };
  }

  return { status: 'unknown', reason: 'http_' + r1.statusCode };
}

/** Проверяет через Node HTTPS реальные Location для слотов, которые не вернули HTML в браузерном опросе. */
async function inspectMissingSlotsViaNode(slotsToCheck) {
  const result = new Map();
  if (!cdp || cdp.closed || !slotsToCheck.length) return result;
  try {
    const [gemCk, accCk] = await Promise.all([
      cdp.send('Network.getCookies', { urls: ['https://gemini.google.com/'] }),
      cdp.send('Network.getCookies', { urls: ['https://accounts.google.com/'] }),
    ]);
    const gemHeader = ((gemCk && gemCk.cookies) || []).map((c) => c.name + '=' + c.value).join('; ');
    const accHeader = ((accCk && accCk.cookies) || []).map((c) => c.name + '=' + c.value).join('; ');
    if (!gemHeader) return result;

    await Promise.all(slotsToCheck.map(async (slot) => {
      const info = await inspectUsageSlotViaNode(slot, gemHeader, accHeader);
      result.set(slot, info);
    }));
  } catch (e) { /* ignore */ }
  return result;
}

/** Фоновый опрос реальных 5ч и недельных квот всех залогиненных аккаунтов (/u/0..N/usage) без редиректа основного окна. */
async function refreshQuotasFromPage() {
  if (refreshingQuotas || busy || !cdp || cdp.closed) return;
  refreshingQuotas = true;
  try {
    const knownSlots = getKnownAuthUserSlots();
    const [res, googleSessions] = await Promise.all([
      evaluate(
        'window.__gemSwitcher && window.__gemSwitcher.fetchAllAccountQuotas ? window.__gemSwitcher.fetchAllAccountQuotas(10, ' +
        JSON.stringify(knownSlots) + ') : null'
      ),
      fetchGoogleSessionList(),
    ]);
    if (!res) return;
    if (res.skippedHost) return;

    const rows = Array.isArray(res) ? res : (Array.isArray(res.rows) ? res.rows : []);
    const osidRedirectSlots = res && Array.isArray(res.osidRedirectSlots) ? res.osidRedirectSlots : [];
    const fallbackSlots = res && Array.isArray(res.fallbackSlots) ? res.fallbackSlots : [];
    const checkedSlots = res && Number.isInteger(res.checkedSlots) ? res.checkedSlots : 0;

    // Для слотов известных аккаунтов, не попавших в rows, проверяем реальный Location через Node HTTPS
    const foundEmailsSet = new Set(rows.filter((r) => r && r.email).map((r) => String(r.email).trim().toLowerCase()));
    const accDataNow = loadAccountsRaw();
    const slotsToVerify = [];
    for (const key of Object.keys(accDataNow.accounts)) {
      if (foundEmailsSet.has(key)) continue;
      const a = accDataNow.accounts[key];
      if (a && Number.isInteger(a.authUser) && a.authUser >= 0 && !slotsToVerify.includes(a.authUser)) {
        slotsToVerify.push(a.authUser);
      }
    }
    const nodeChecks = await inspectMissingSlotsViaNode(slotsToVerify);
    const inSwitchGrace = (Date.now() - lastSwitchAt) < SWITCH_EXPIRE_GRACE_MS;

    const scanResult = saveScannedQuotas(rows, {
      osidRedirectSlots,
      fallbackSlots,
      checkedSlots,
      googleSessions,
      nodeChecks,
      inSwitchGrace,
    });
    const newSlots = Array.isArray(scanResult.newUnbootstrappedSlots) ? scanResult.newUnbootstrappedSlots : [];

    // Если ожидаем завершение входа через Google AddSession — проверяем появление аккаунта или активируем новый слот
    // Никогда не уводим основное окно навигацией, если сейчас идёт генерация (promptBusy)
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
          const promptActive = state.promptBusy || (await checkPromptBusy());
          if (!promptActive && activeNow.toLowerCase() !== targetEmail.toLowerCase()) {
            log('переключаю окно на только что вошедший аккаунт:', targetEmail, '(/u/' + targetSlot + ')');
            await pushState();
            await cdp.send('Page.navigate', { url: 'https://gemini.google.com/u/' + targetSlot + '/app' });
            return;
          }
          state.active = targetEmail;
          state.activeAuthUser = targetSlot;
        } else if (!state.promptBusy && !(await checkPromptBusy())) {
          // Если ListAccounts уже показал ожидаемый аккаунт с validSession=true — активируем именно его слот
          let targetSlotToActivate = null;
          if (googleSessions && wantLow) {
            const gsMatch = googleSessions.find((g) => g && g.validSession && g.email.toLowerCase() === wantLow);
            if (gsMatch && !pendingLogin.triedSlots[gsMatch.authUser]) {
              targetSlotToActivate = gsMatch.authUser;
            }
          }
          if (targetSlotToActivate == null) {
            targetSlotToActivate = newSlots.find((s) => !pendingLogin.triedSlots[s]);
          }
          if (targetSlotToActivate != null) {
            pendingLogin.triedSlots[targetSlotToActivate] = true;
            state.unbootstrappedSlot = null;
            log('активация OSID-сессии для нового слота Google /u/' + targetSlotToActivate);
            await cdp.send('Page.navigate', { url: 'https://gemini.google.com/u/' + targetSlotToActivate + '/app' });
            return;
          }
        }
      }
    }

    // Баннер активации нового слота показываем ТОЛЬКО для реально нового активного Google-слота
    const visibleBootstrap = newSlots.filter((s) => !dismissedBootstrapSlots.has(s));
    const prevBoot = state.unbootstrappedSlot;
    state.unbootstrappedSlot = !pendingLogin && visibleBootstrap.length > 0 ? visibleBootstrap[0] : null;

    if (rows.length > 0 || scanResult.statusChanged || state.unbootstrappedSlot !== prevBoot) {
      await pushState();
      if (rows.length > 0 && !pendingLogin) await maybeAutoSwitch();
    }
  } catch (e) {
    log('ошибка опроса квот:', e.message);
  } finally {
    refreshingQuotas = false;
  }
}

function scheduleInject(delayMs, forceReinject) {
  if (!running) return;
  if (injectTimer) {
    clearTimeout(injectTimer);
    injectTimer = null;
  }
  injectTimer = setTimeout(async () => {
    injectTimer = null;
    if (!running || !cdp || cdp.closed) return;
    try { await cdp.send('Runtime.addBinding', { name: '__gemSwitcherSend' }); } catch (e) { /* ignore */ }
    await injectPanel(!!forceReinject);
  }, delayMs || 650);
}

async function injectPanel(forceReinject) {
  if (injecting || !cdp || cdp.closed) return false;
  injecting = true;
  try {
    const probe = await evaluate(
      '(function(){' +
      'var h=document.getElementById("gem-switcher-host");' +
      'var mounted=!!(window.__gemSwitcher && window.__gemSwitcherInstalled && h && document.body && document.body.contains(h) && h.shadowRoot);' +
      'return {' +
      '  hostname: String(location.hostname || ""),' +
      '  readyState: String(document.readyState || ""),' +
      '  hasBody: !!document.body,' +
      '  mounted: mounted,' +
      '  hasOldApi: !!(window.__gemSwitcher && typeof window.__gemSwitcher.destroy === "function")' +
      '};' +
      '})()'
    );
    if (!probe) return false;
    if (probe.hostname !== 'gemini.google.com') {
      logDiag('page_other:' + probe.hostname, 'ожидаю страницу gemini.google.com (сейчас: ' + (probe.hostname || 'blank') + ')');
      return false;
    }
    if (!probe.hasBody || probe.readyState === 'loading') {
      scheduleInject(500, forceReinject);
      return false;
    }
    if (probe.mounted && !forceReinject) {
      return true;
    }

    if (probe.hasOldApi) {
      try { await evaluate('window.__gemSwitcher && window.__gemSwitcher.destroy && window.__gemSwitcher.destroy()'); } catch (e) { /* ignore */ }
    }
    try { await cdp.send('Runtime.addBinding', { name: '__gemSwitcherSend' }); } catch (e) { /* ignore */ }

    if (!uiSource) uiSource = fs.readFileSync(UI_FILE, 'utf8');
    await evaluate(uiSource);
    const mounted = await evaluate(
      '(function(){var h=document.getElementById("gem-switcher-host");return !!(window.__gemSwitcher && window.__gemSwitcherInstalled && h && document.body && document.body.contains(h) && h.shadowRoot);})()'
    );
    if (!mounted) {
      logDiag('inject_retry', 'DOM Gemini ещё перестраивается — повторная инъекция оверлея…');
      scheduleInject(1000, false);
      return false;
    }
    await pushState();
    lastDiagKey = 'injected:' + attachedTargetId;
    log('панель инжектирована в Gemini');
    await tryDeliverPendingHandoff();
    refreshQuotasFromPage();
    return true;
  } catch (e) {
    log('ошибка инъекции:', e.message);
    return false;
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
  if (target.needsLogin || target.sessionExpired || target.needsActivation || target.authUser < 0) {
    if (!auto) {
      state.warn = target.needsActivation
        ? 'Сессия Gemini для ' + target.email + ' ещё не активирована — нажмите «Активировать».'
        : 'Сессия ' + target.email + ' истекла — нажмите «Войти» рядом с аккаунтом для переавторизации.';
      await pushState();
    } else {
      log('автопереключение отменено: слот не готов ->', target.email);
    }
    return;
  }
  if (auto && (state.promptBusy || (await checkPromptBusy()))) {
    state.pendingSwitch = { email: target.email, reason: 'ожидаю завершения ответа' };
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
    !a.needsLogin &&
    !a.sessionExpired &&
    !a.needsActivation &&
    Number.isInteger(a.authUser) && a.authUser >= 0 &&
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

  if (state.promptBusy || (await checkPromptBusy())) {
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
      saveAccountEntry(state.active, authUser, '', shouldUnhide, {
        hasExplicitSlot: msg.hasExplicitSlot !== false,
      });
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
    state.error = '';
    state.warn = '';
    state.info = '';
    try {
      await setProgress(20, 'Собираю чат для скачивания…');
      const extracted = await extractChatFromPage(msg.chatSource || 'current', msg.chatUrl);
      if (!extracted || !extracted.messages || !extracted.messages.length) {
        state.warn = 'В выбранном чате нет сообщений для выгрузки.';
      } else {
        await setProgress(70, 'Выберите папку для сохранения файла…');
        const defaultName = sanitizeSlug(extracted.title || 'gemini_chat') + '.md';
        const pick = await pickSaveFilePath(defaultName);
        if (!pick.ok) {
          state.error = pick.error || 'Не удалось открыть диалог сохранения файла.';
        } else if (pick.path) {
          const md = formatChatAsMarkdown(state.active, extracted.title, extracted.url, extracted.messages);
          fs.writeFileSync(pick.path, md, 'utf8');
          state.info = 'Чат «' + (extracted.title || 'Чат') + '» сохранён: ' + path.basename(pick.path);
          log('чат сохранён в файл:', pick.path);
        }
      }
    } catch (e) {
      state.error = 'Не удалось выгрузить чат: ' + e.message;
      log('ошибка выгрузки чата:', e.message);
    } finally {
      state.handoffProgress = null;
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
// Основной цикл подключения, детекции отсутствия CDP и self-healing
// ---------------------------------------------------------------------------
function closeCdp() {
  if (injectTimer) { clearTimeout(injectTimer); injectTimer = null; }
  if (cdp) {
    try { cdp.close(); } catch (e) { /* ignore */ }
    cdp = null;
    cdpUrl = null;
    attachedTargetId = '';
  }
}

/** Обрабатывает отсутствие доступного CDP-порта: проверка патча, процессов, безопасный автоперезапуск и флаг трея. */
async function handleMissingCdp() {
  if (cdpRestartInProgress || !running) return;

  let patchSt = { found: false, ready: false };
  try {
    patchSt = patcher.inspectPatchStatus();
  } catch (e) {
    logDiag('patch_inspect_err', 'ошибка проверки патча Gemini:', e.message);
  }

  const proc = await patcher.inspectGeminiProcess();
  if (!proc.running) {
    updateGeminiNoCdpFlag(false);
    if (patchSt.found && !patchSt.ready && (Date.now() - lastPatchAttemptAt >= 15000)) {
      lastPatchAttemptAt = Date.now();
      try {
        const pr = await patcher.ensurePatched(log, { allowStopProcess: false });
        if (pr && pr.ok && pr.patchedNow) {
          patchSt = pr.status || patcher.inspectPatchStatus();
        } else if (pr && pr.locked) {
          logDiag('patch_locked_idle', 'файлы новой версии Gemini (' + (patchSt.version || '') + ') временно заняты — повторю патч позже');
        }
      } catch (e) {
        logDiag('patch_err_idle', 'ошибка патча Gemini:', e.message);
      }
    }
    logDiag(
      'gemini_stopped:' + (patchSt.version || 'none') + ':' + !!patchSt.ready,
      'Gemini.exe не запущен (версия: ' + (patchSt.version || 'не найдена') + ', патч: ' + (patchSt.ready ? 'готов' : 'не применён') + ') — ожидаю запуск'
    );
    return;
  }

  const patchReady = !!(patchSt.found && patchSt.ready);
  const wrongPort = proc.hasCdpArg && proc.cdpPortArg !== settings.cdpPort;
  const isWarmingUp = proc.hasCdpArg && !wrongPort && patchReady && proc.uptimeMs < CDP_WARMUP_MS;
  if (isWarmingUp) {
    logDiag(
      'cdp_warming:' + proc.mainPid,
      'Gemini.exe (PID ' + proc.mainPid + ') запускается с --remote-debugging-port=' + settings.cdpPort + ', ожидаю порт…'
    );
    return;
  }

  let reason = 'порт CDP ' + settings.cdpPort + ' не отвечает';
  if (!patchSt.found) reason = 'не найдена папка установки Gemini Desktop';
  else if (!patchReady) reason = 'требуется 2-байтный патч для новой версии ' + patchSt.version;
  else if (!proc.hasCdpArg) reason = 'запущен без --remote-debugging-port=' + settings.cdpPort;
  else if (wrongPort) reason = 'запущен с другим CDP-портом (' + proc.cdpPortArg + ')';

  const now = Date.now();
  autoRestartTimestamps = autoRestartTimestamps.filter((ts) => (now - ts) < AUTO_RESTART_WINDOW_MS);
  const lastAuto = autoRestartTimestamps.length ? autoRestartTimestamps[autoRestartTimestamps.length - 1] : 0;
  const cooldownOk = (now - lastAuto) >= AUTO_RESTART_COOLDOWN_MS;
  const quotaOk = autoRestartTimestamps.length < AUTO_RESTART_MAX_IN_WINDOW;
  const pidFresh = !proc.mainPid || !attemptedNoCdpPids.has(proc.mainPid);

  const isColdBoot = os.uptime() < COLD_BOOT_UPTIME_SEC;
  const isFreshProcess = proc.uptimeMs > 0 && proc.uptimeMs < FRESH_PROC_MAX_MS;
  const isStartGraceFresh = (now - moduleStartedAt) < START_GRACE_MS && proc.uptimeMs < START_FRESH_PROC_MAX_MS;
  const safeToAutoRestart = patchSt.found && (isColdBoot || isFreshProcess || isStartGraceFresh) && pidFresh && cooldownOk && quotaOk;

  if (safeToAutoRestart) {
    if (proc.mainPid) attemptedNoCdpPids.add(proc.mainPid);
    autoRestartTimestamps.push(now);
    const trigger = isColdBoot
      ? 'холодный старт Windows'
      : (isFreshProcess ? 'свежий процесс ' + Math.round(proc.uptimeMs / 1000) + 'с' : 'старт модуля');
    logDiag(
      'auto_restart:' + proc.mainPid,
      'Gemini.exe (PID ' + proc.mainPid + ') ' + reason + ' [' + trigger + '] — выполняю безопасный перезапуск с CDP ' + settings.cdpPort
    );
    cdpRestartInProgress = true;
    try {
      const res = await patcher.ensureGeminiWithCdp(settings.cdpPort, log, {
        restartIfNoCdp: true,
        launchIfStopped: true,
      });
      if (res && res.ok) {
        updateGeminiNoCdpFlag(false);
        lastDiagKey = '';
      } else if (res && res.patchLocked) {
        updateGeminiNoCdpFlag(true, 'файлы Gemini заблокированы (' + (res.error || 'EBUSY') + ')');
        logDiag('patch_locked_restart', 'перезапуск/патч отложен: ' + (res.error || 'файлы заблокированы'));
      } else {
        updateGeminiNoCdpFlag(true, (res && res.timeout) ? ('таймаут открытия порта CDP ' + settings.cdpPort) : reason);
        logDiag('auto_restart_fail:' + proc.mainPid, 'после перезапуска порт CDP ' + settings.cdpPort + ' не открылся — воспользуйтесь кнопкой перезапуска в трее');
      }
    } catch (e) {
      updateGeminiNoCdpFlag(true, e.message || reason);
      logDiag('auto_restart_err:' + proc.mainPid, 'ошибка автоперезапуска Gemini:', e.message);
    } finally {
      cdpRestartInProgress = false;
    }
    return;
  }

  updateGeminiNoCdpFlag(true, reason);
  const ageSec = Math.round((proc.uptimeMs || 0) / 1000);
  const whySkipped = !quotaOk
    ? 'превышен лимит автоперезапусков'
    : (!pidFresh ? 'уже была попытка для PID ' + proc.mainPid : 'процесс работает ' + ageSec + 'с — не прерываю активный чат');
  logDiag(
    'nocdp_manual:' + proc.mainPid + ':' + reason,
    'Gemini.exe (PID ' + proc.mainPid + ') ' + reason + ' (' + whySkipped + ') — перезапустите Gemini из трея'
  );
}

/** Принудительный перезапуск Gemini Desktop с патчем и CDP по явной команде из трея. */
async function restartGeminiWithCdp() {
  if (cdpRestartInProgress) return false;
  cdpRestartInProgress = true;
  attemptedNoCdpPids.clear();
  autoRestartTimestamps = [];
  lastDiagKey = '';
  closeCdp();
  log('перезапуск Gemini Desktop с CDP ' + settings.cdpPort + ' по запросу из трея');
  try {
    const res = await patcher.ensureGeminiWithCdp(settings.cdpPort, log, {
      restartIfNoCdp: true,
      launchIfStopped: true,
      forceRestart: true,
    });
    if (res && res.ok) {
      updateGeminiNoCdpFlag(false);
      if (running && (await attach())) {
        await injectPanel(true);
      }
      return true;
    }
    updateGeminiNoCdpFlag(true, (res && res.error) || 'не удалось открыть CDP порт ' + settings.cdpPort);
    log('перезапуск Gemini не открыл CDP:', (res && res.error) || (res && res.timeout ? 'timeout' : 'unknown'));
    return false;
  } catch (e) {
    updateGeminiNoCdpFlag(true, e.message);
    log('ошибка перезапуска Gemini:', e.message);
    return false;
  } finally {
    cdpRestartInProgress = false;
  }
}

async function attach() {
  const targets = await findGeminiTargets();
  if (!targets.alive) {
    if (cdp) closeCdp();
    await handleMissingCdp();
    return false;
  }

  updateGeminiNoCdpFlag(false);
  const page = targets.primary || targets.auth;
  if (!page || !page.webSocketDebuggerUrl) {
    logDiag('cdp_waiting_target', 'CDP порт ' + settings.cdpPort + ' открыт, ожидаю загрузку таргета Gemini…');
    return false;
  }

  if (cdp && !cdp.closed && cdpUrl === page.webSocketDebuggerUrl) {
    return true;
  }
  closeCdp();

  cdp = await Cdp.connect(page.webSocketDebuggerUrl);
  cdpUrl = page.webSocketDebuggerUrl;
  attachedTargetId = String(page.id || page.webSocketDebuggerUrl);
  cdp.onclose = () => {
    logDiag('cdp_closed', 'cdp отключён');
    if (injectTimer) { clearTimeout(injectTimer); injectTimer = null; }
    cdp = null;
    cdpUrl = null;
    attachedTargetId = '';
  };
  cdp.on('Runtime.bindingCalled', (p) => {
    if (p.name === '__gemSwitcherSend') handleCommand(p.payload);
  });
  cdp.on('Page.domContentEventFired', () => scheduleInject(550, false));
  cdp.on('Page.loadEventFired', () => scheduleInject(750, false));
  cdp.on('Page.frameNavigated', (p) => {
    if (!p || !p.frame || !p.frame.parentId) scheduleInject(700, false);
  });
  cdp.on('Runtime.executionContextCreated', () => scheduleInject(650, false));

  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Runtime.addBinding', { name: '__gemSwitcherSend' });
  logDiag('attached:' + attachedTargetId + ':' + String(page.url).slice(0, 60), 'подключён к', String(page.url).slice(0, 80));
  return true;
}

async function tick(forceReinject) {
  if (tickInFlight || !running) return;
  tickInFlight = true;
  try {
    if (!(await attach())) return;
    if (forceReinject) {
      await injectPanel(true);
      return;
    }
    const status = await evaluate(
      '(function(){' +
      'if (location.hostname !== "gemini.google.com") return "other";' +
      'if (!document.body || document.readyState === "loading") return "loading";' +
      'var h = document.getElementById("gem-switcher-host");' +
      'return (window.__gemSwitcher && window.__gemSwitcherInstalled && h && document.body.contains(h) && h.shadowRoot) ? "ok" : "need";' +
      '})()'
    );
    if (status === 'need') await injectPanel(false);
    else if (status === 'loading') scheduleInject(600, false);
  } catch (e) {
    if (/cdp closed|timeout|Inspected target/i.test(String(e && e.message))) {
      closeCdp();
    } else {
      log('tick error:', e.message);
    }
  } finally {
    tickInFlight = false;
  }
}

async function start() {
  if (running) return;
  running = true;
  moduleStartedAt = Date.now();
  lastDiagKey = '';
  attemptedNoCdpPids.clear();
  cleanupTmpFiles();
  loadSettings();
  rebuildState();
  log('старт модуля Gemini Desktop (CDP port ' + settings.cdpPort + ')');

  // Асинхронно прописываем --remote-debugging-port в ярлыки и прямые записи автозапуска
  patcher.ensureGeminiShortcuts(settings.cdpPort, log).catch(() => {});

  // Первый проход сразу проверяет CDP, патч, наличие процесса без CDP и при успехе переинжектит свежий UI
  await tick(true);

  tickTimer = setInterval(() => { if (running) tick(false); }, TICK_MS);
  quotaTimer = setInterval(() => { if (running && !busy) refreshQuotasFromPage(); }, QUOTA_REFRESH_MS);
}

async function stop() {
  if (!running) return;
  running = false;
  cleanupTmpFiles();
  log('остановка модуля Gemini Desktop');
  updateGeminiNoCdpFlag(false);
  if (tickTimer) { clearInterval(tickTimer); tickTimer = null; }
  if (quotaTimer) { clearInterval(quotaTimer); quotaTimer = null; }
  if (injectTimer) { clearTimeout(injectTimer); injectTimer = null; }
  try { await evaluate('window.__gemSwitcher && window.__gemSwitcher.destroy()'); } catch (e) { /* ignore */ }
  closeCdp();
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

module.exports = {
  start,
  stop,
  isRunning,
  pushState,
  refreshQuotasFromPage,
  restartGeminiWithCdp,
  _internals: {
    state,
    loadAccountsRaw,
    loadQuotasRaw,
    saveAccountEntry,
    saveScannedQuotas,
    rebuildState,
    getKnownAuthUserSlots,
    maybeAutoSwitch,
    doSwitch,
    checkPromptBusy,
  },
};
