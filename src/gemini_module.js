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
const estimator = require('./quota_estimator');
const ctxCompressor = require('./ctx_compressor');

const APPDATA = store.APPDATA;
const SW_DATA = store.SW_DATA;
const HANDOFF_TMP_DIR = store.HANDOFF_TMP_DIR;
const ACCOUNTS_FILE = store.GEM_ACCOUNTS_FILE;
const QUOTAS_FILE = store.GEM_QUOTAS_FILE;
const WORKSPACE_QUOTA_FILE = store.GEM_WORKSPACE_QUOTA_FILE;
const GEMINI_NOCDP_FLAG = path.join(SW_DATA, 'gemini.nocdp');
const GEMINI_STATUS_FILE = path.join(SW_DATA, 'gemini.status.json');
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
let deliveringHandoff = false;
let attachImpl = attach;
let pendingLogin = null;   // { email, expectedSlot, knownEmails, triedSlots, startedAt }
let dismissedBootstrapSlots = new Set();
const sessionMissCounts = new Map(); // emailLower -> { count, reason }
const SWITCH_EXPIRE_GRACE_MS = 25 * 1000;
const EXPIRE_CONFIRM_MIN_COUNT = 2;
let uiSource = '';
let geminiNoCdpState = false;
let geminiNoCdpReason = '';
let geminiStatusCache = { state: '', reason: '', url: '' };
let lastDiagKey = '';
let lastPageInfoSig = '';
let lastSlotResolveAt = 0;
let injectFailCount = 0;
let moduleStartedAt = 0;
let lastPatchAttemptAt = 0;
let autoRestartTimestamps = [];
let attemptedNoCdpPids = new Set();
let nativeSignInActive = false;
let gemWsLedger = null;

const state = {
  active: '',
  activeAuthUser: 0,
  activeModel: '',
  nativeSignInActive: false,
  switchedAt: 0,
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
  uiPrefs: null,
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

/** Обновляет структурированный статус gemini.status.json и файл-флаг gemini.nocdp для трея. */
function updateGeminiStatus(nextState, reason, url) {
  const st = String(nextState || 'stopped');
  const cleanReason = String(reason || '');
  const cleanUrl = String(url || '');
  const isProblem = st === 'nocdp' || st === 'no_target' || st === 'inject_failed';

  if (
    geminiStatusCache.state !== st ||
    geminiStatusCache.reason !== cleanReason ||
    geminiStatusCache.url !== cleanUrl
  ) {
    geminiStatusCache = { state: st, reason: cleanReason, url: cleanUrl };
    try {
      writeJson(GEMINI_STATUS_FILE, {
        state: st,
        url: cleanUrl,
        reason: cleanReason,
        updatedAt: Date.now(),
      });
    } catch (e) { /* ignore */ }
  }

  updateGeminiNoCdpFlag(isProblem, isProblem ? (cleanReason || st) : '');
}

/** Обновляет файл-флаг gemini.nocdp для обратной совместимости и кнопки перезапуска в трее. */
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

/** Единые предикаты поддерживаемых хостов и URL Gemini (consumer + Workspace/Enterprise). */
function isSupportedGeminiHost(hostname) {
  const h = String(hostname || '').trim().toLowerCase();
  if (!h) return false;
  return h === 'gemini.google.com' || h === 'business.gemini.google' || /\.gemini\.google$/i.test(h);
}

function isExcludedGeminiPath(pathname) {
  const p = String(pathname || '/');
  return /^\/(?:u\/\d+\/|a\/[^/]+\/)?mini(?:\/|$)/i.test(p);
}

function isSupportedGeminiUrl(rawUrl) {
  if (!rawUrl) return false;
  let u;
  try { u = new URL(String(rawUrl)); } catch (e) { return false; }
  if (u.protocol !== 'https:') return false;
  if (!isSupportedGeminiHost(u.hostname)) return false;
  if (isExcludedGeminiPath(u.pathname)) return false;
  return true;
}

function isPrimaryGeminiChatPath(pathname, hostname) {
  const h = String(hostname || '').trim().toLowerCase();
  const p = String(pathname || '/');
  if (isExcludedGeminiPath(p)) return false;
  if (h === 'business.gemini.google' || /\.gemini\.google$/i.test(h)) {
    return true;
  }
  return /^\/(?:u\/\d+\/|a\/[^/]+\/)?app(?:\/|$)/i.test(p);
}

function isWorkspaceEmail(email) {
  const clean = String(email || '').trim().toLowerCase();
  if (!clean || clean.indexOf('@') < 1) return false;
  return !/@(gmail|googlemail)\.com$/i.test(clean);
}

function buildAccountTargetUrl(acc) {
  const hasSlot = !!(acc && Number.isInteger(acc.authUser) && acc.authUser >= 0);
  const slot = hasSlot ? acc.authUser : 0;
  const baseUrl = String((acc && acc.baseUrl) || '').trim();
  if (baseUrl) {
    try {
      const u = new URL(baseUrl);
      const h = u.hostname.toLowerCase();
      if (h === 'business.gemini.google' || /\.gemini\.google$/i.test(h)) {
        return u.origin + (hasSlot ? '/?authuser=' + slot : '/');
      }
    } catch (e) { /* ignore */ }
  }
  if (acc && acc.workspaceDomain) {
    return 'https://gemini.google.com/a/' + encodeURIComponent(acc.workspaceDomain) + '/app' + (hasSlot ? '?authuser=' + slot : '');
  }
  return 'https://gemini.google.com/u/' + slot + '/app';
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

function normalizeChatId(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (s.includes('/')) {
    let pathname = s;
    try {
      if (/^https?:\/\//i.test(s)) pathname = new URL(s).pathname || '';
    } catch (e) { /* fallback */ }
    pathname = pathname.split(/[?#]/)[0];
    const m = pathname.match(/\/(?:app|chat|c)\/([A-Za-z0-9_-]+)/i);
    return m ? m[1] : '';
  }
  return /^[A-Za-z0-9_-]+$/.test(s) ? s : '';
}

/**
 * Единый предикат ошибок, вызванных штатной навигацией/перезагрузкой WebContents
 * (например, при переключении профиля в Native Sign-In или редиректах Google).
 */
function isTargetNavigatedError(err) {
  if (!err) return false;
  const raw = typeof err === 'string' ? err : String(err.message || err);
  if (
    /Inspected target navigated or closed|Target closed|Session closed|Execution context was destroyed|Cannot find context with specified id|cdp closed|WebSocket is not open/i.test(raw)
  ) {
    return true;
  }
  const trimmed = raw.trim();
  let parsed = null;
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    try { parsed = JSON.parse(trimmed); } catch (e) { /* ignore */ }
  } else {
    const m = raw.match(/\{[^{}]*"code"\s*:\s*-?\d+[^{}]*\}/);
    if (m) {
      try { parsed = JSON.parse(m[0]); } catch (e) { /* ignore */ }
    }
  }
  if (parsed && Number(parsed.code) === -32000) {
    const pmsg = String(parsed.message || '');
    if (!/could not find node|no node with given id/i.test(pmsg)) {
      return true;
    }
  }
  if (/(?:^|\D)-32000(?:\D|$)/.test(raw) && !/could not find node|no node with given id/i.test(raw)) {
    return true;
  }
  return false;
}

/** Проверяет, закрыт ли сам CDP-таргет/соединение (требуется сброс cdp и переподключение). */
function isTargetClosedError(err) {
  if (!err) return false;
  const raw = typeof err === 'string' ? err : String(err.message || err);
  return /Inspected target navigated or closed|Target closed|Session closed|cdp closed|WebSocket is not open/i.test(raw) ||
    (/"code"\s*:\s*-32000\b/.test(raw) && /navigated|closed/i.test(raw));
}

/**
 * Преобразует сырые CDP/JSON-ошибки (в т.ч. {"code":-32000,"message":"..."})
 * в короткий человекочитаемый русский текст для UI-баннера.
 */
function formatHumanError(err) {
  const raw = err == null ? '' : String(typeof err === 'string' ? err : (err.message || err)).trim();
  if (!raw) return 'Неизвестная ошибка.';

  let parsed = null;
  if (raw.startsWith('{') && raw.endsWith('}')) {
    try { parsed = JSON.parse(raw); } catch (e) { /* ignore */ }
  } else {
    const jsonMatch = raw.match(/\{[^{}]*"code"\s*:\s*-?\d+[^{}]*\}/);
    if (jsonMatch) {
      try { parsed = JSON.parse(jsonMatch[0]); } catch (e) { /* ignore */ }
    }
  }

  const code = parsed && parsed.code != null ? Number(parsed.code) : null;
  const innerMsg = parsed && parsed.message ? String(parsed.message).trim() : raw;

  if (isTargetNavigatedError(err) || code === -32000) {
    if (/Execution context was destroyed|Cannot find context with specified id/i.test(innerMsg)) {
      return 'Страница Gemini обновилась во время выполнения операции — повторите попытку.';
    }
    return 'Окно Gemini перезагрузилось во время операции — повторите попытку.';
  }
  if (/cdp timeout|timeout/i.test(innerMsg)) {
    return 'Превышено время ожидания ответа от окна Gemini.';
  }
  if (/cdp connect/i.test(innerMsg)) {
    return 'Не удалось подключиться к окну Gemini Desktop по CDP.';
  }
  if (/ECONNREFUSED|ENOTFOUND|ECONNRESET/i.test(innerMsg)) {
    return 'Потеряно соединение с окном Gemini Desktop.';
  }
  if (parsed && parsed.message) {
    return String(parsed.message).trim();
  }
  return raw.replace(/\{[^{}]*"code"\s*:\s*-?\d+[^{}]*\}/g, 'сбой соединения с окном Gemini').trim();
}

// ---------------------------------------------------------------------------
// Настройки, аккаунты, реальные квоты, локальные чаты
// ---------------------------------------------------------------------------
function loadSettings() {
  const cfg = store.loadConfig();
  settings = Object.assign({}, DEFAULT_SETTINGS, cfg.gemini || {});
  state.settings = Object.assign({}, settings);
  state.uiPrefs = cfg.geminiUi || store.getGeminiUiPrefs();
  return settings;
}

function saveSettings(patch) {
  const next = Object.assign({}, settings, patch || {});
  const cfgPatch = { gemini: next };
  if (
    patch &&
    (Object.prototype.hasOwnProperty.call(patch, 'handoffMode') ||
      Object.prototype.hasOwnProperty.call(patch, 'handoffMethod') ||
      Object.prototype.hasOwnProperty.call(patch, 'handoffAutoSend'))
  ) {
    cfgPatch.geminiUi = {
      handoff: {
        mode: next.handoffMode,
        method: next.handoffMethod,
        autoSend: !!next.handoffAutoSend,
      },
    };
  }
  const cfg = store.saveConfig(cfgPatch);
  settings = Object.assign({}, DEFAULT_SETTINGS, cfg.gemini || {});
  state.settings = Object.assign({}, settings);
  state.uiPrefs = cfg.geminiUi;
}

function loadGemWsLedger() {
  if (!gemWsLedger) {
    gemWsLedger = estimator.loadGeminiWorkspaceLedger(WORKSPACE_QUOTA_FILE);
  }
  return gemWsLedger;
}

function saveGemWsLedger() {
  if (gemWsLedger) {
    estimator.saveGeminiWorkspaceLedger(WORKSPACE_QUOTA_FILE, gemWsLedger);
  }
}

function resolveAccountIsEnterprise(accEntry, keyLow, agCacheAccounts) {
  const a = accEntry || {};
  if (/business\.gemini\.google/i.test(String(a.baseUrl || ''))) return true;
  if (String(a.workspacePlan || '').toLowerCase() === 'enterprise') return true;
  if (String(a.workspacePlan || '').toLowerCase() === 'workspace') return false;
  if (agCacheAccounts && typeof agCacheAccounts === 'object') {
    const direct = agCacheAccounts[a.email] || agCacheAccounts[keyLow];
    const matched = direct || Object.keys(agCacheAccounts).reduce((found, k) => {
      return found || (k.toLowerCase() === keyLow ? agCacheAccounts[k] : null);
    }, null);
    if (matched && String(matched.accountKind || '').toLowerCase() === 'enterprise') return true;
  }
  return false;
}

function loadAccountsRaw() {
  const data = readJson(ACCOUNTS_FILE, { accounts: {}, hidden: [] });
  if (!data.accounts || typeof data.accounts !== 'object') data.accounts = {};
  if (!Array.isArray(data.hidden)) data.hidden = [];
  return data;
}

function saveAccountEntry(email, authUser, tier, unhide, opts) {
  if (!email) return { changed: false, needsSlotResolve: false };
  const key = String(email).trim().toLowerCase();
  if (!unhide && store.isEmailHidden(email)) return { changed: false, needsSlotResolve: false };
  const data = loadAccountsRaw();
  if (!unhide && data.hidden.includes(key)) return { changed: false, needsSlotResolve: false };
  if (unhide) data.hidden = data.hidden.filter((x) => x !== key);
  const prev = data.accounts[key] || {};
  const hasExplicitSlot = !opts || opts.hasExplicitSlot !== false;
  const fromPageInfo = !!(opts && opts.fromPageInfo);
  const confirmedByWiz = !!(opts && opts.confirmedByWiz);
  let needsSlotResolve = false;

  // Защита от пинг-понга sessionExpired из фонового pageInfo, если email не подтверждён WIZ_global_data
  if (fromPageInfo && !confirmedByWiz && prev.sessionExpired && !unhide) {
    return { changed: false, needsSlotResolve: false };
  }

  let idx;
  if (Number.isInteger(authUser) && authUser >= 0) {
    const slot0Owner = !nativeSignInActive && Object.keys(data.accounts).find(
      (k) => k !== key && data.accounts[k] && data.accounts[k].authUser === 0 && !data.accounts[k].sessionExpired
    );
    if (!hasExplicitSlot && authUser === 0 && slot0Owner) {
      // URL без /u/N/ (например /app) и слот 0 уже занят другим живым аккаунтом —
      // НЕ пишем слепо authUser: 0 для нового email
      if (Number.isInteger(prev.authUser) && prev.authUser > 0) {
        idx = prev.authUser;
      } else {
        idx = -1;
        needsSlotResolve = true;
      }
    } else {
      idx = authUser;
    }
  } else if (authUser === -1) {
    idx = Number.isInteger(prev.authUser) && prev.authUser >= 0 ? prev.authUser : -1;
    if (idx < 0 && !nativeSignInActive) needsSlotResolve = true;
  } else {
    idx = Number.isInteger(prev.authUser) ? prev.authUser : -1;
    if (idx < 0 && !nativeSignInActive) needsSlotResolve = true;
  }

  let nextBaseUrl = prev.baseUrl || '';
  if (opts && opts.url) {
    try {
      const u = new URL(String(opts.url));
      if (isSupportedGeminiHost(u.hostname)) {
        nextBaseUrl = u.origin;
      }
    } catch (e) { /* ignore */ }
  }
  const nextWsDomain = (opts && opts.workspaceDomain) || prev.workspaceDomain || '';
  const nextIsWs = isWorkspaceEmail(key) || !!prev.isWorkspace || !!nextWsDomain || /business\.gemini\.google/i.test(nextBaseUrl);
  const isBusinessEntry = /business\.gemini\.google/i.test(nextBaseUrl);
  const hintPlan = (opts && (opts.workspacePlan === 'enterprise' || opts.workspacePlan === 'workspace'))
    ? opts.workspacePlan
    : '';
  const nextWsPlan = isBusinessEntry
    ? 'enterprise'
    : (hintPlan || prev.workspacePlan || '');
  const nextTier = tier || prev.tier || '';

  const entry = {
    email: String(email).trim(),
    authUser: idx,
    nativeId: (opts && opts.nativeId) || prev.nativeId || '',
    tier: nextTier,
    isWorkspace: nextIsWs,
    workspacePlan: nextWsPlan,
    workspaceLive: prev.workspaceLive || (nextIsWs && (confirmedByWiz || isBusinessEntry)),
    baseUrl: nextBaseUrl,
    workspaceDomain: nextWsDomain,
    addedAt: prev.addedAt || new Date().toISOString(),
    lastSeenAt: new Date().toISOString(),
    sessionExpired: false,
    needsActivation: false,
    sessionExpiredReason: '',
  };

  const meaningfulChanged =
    prev.email !== entry.email ||
    prev.authUser !== entry.authUser ||
    (prev.nativeId || '') !== entry.nativeId ||
    (prev.tier || '') !== entry.tier ||
    !!prev.isWorkspace !== !!entry.isWorkspace ||
    (prev.workspacePlan || '') !== entry.workspacePlan ||
    (prev.baseUrl || '') !== entry.baseUrl ||
    !!prev.sessionExpired !== false ||
    !!prev.needsActivation !== false;

  data.accounts[key] = entry;
  writeJson(ACCOUNTS_FILE, data);
  store.registerEmail(email, !!unhide, 'gemini');
  return { changed: meaningfulChanged, needsSlotResolve };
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
  const ledger = loadGemWsLedger();
  if (ledger && ledger.accounts && ledger.accounts[key]) {
    delete ledger.accounts[key];
    saveGemWsLedger();
  }
  store.removeEmail(email, 'gemini');
}

function loadQuotasRaw() {
  const data = readJson(QUOTAS_FILE, { accounts: {} });
  if (!data.accounts || typeof data.accounts !== 'object') data.accounts = {};
  return data;
}

/**
 * Нормализует закэшированное окно consumer-квоты:
 * - пока resetAt в будущем -> сохраняет { pct, reset, credits } без затирания при Native Sign-In
 * - если resetAt уже истёк -> локально обнуляет расход окна ({ pct: 1, reset: '' }), избегая прочерков
 */
function normalizeConsumerWindow(win, now) {
  if (!win || typeof win.pct !== 'number' || !isFinite(win.pct)) return null;
  const t = typeof now === 'number' ? now : Date.now();
  if (win.reset) {
    const rMs = Date.parse(win.reset);
    if (!isNaN(rMs) && rMs <= t) {
      return { pct: 1, reset: '', credits: '' };
    }
  }
  return {
    pct: Math.max(0, Math.min(1, win.pct)),
    reset: String(win.reset || ''),
    credits: String(win.credits || ''),
  };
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
  const isBusinessHost = !!meta.isBusinessHost;
  const isNativeMode = !!meta.nativeSignInActive;
  const nativeAccounts = Array.isArray(meta.nativeAccounts) ? meta.nativeAccounts : null;
  const activeEmailLow = String(state.active || '').trim().toLowerCase();

  if (!safeRows.length && !osidRedirectSlots.length && !fallbackSlots.length && !googleSessions && nodeChecks.size === 0 && !isBusinessHost && !(isNativeMode && nativeAccounts)) {
    return { statusChanged: false, knownSlots: new Set(), newUnbootstrappedSlots: [] };
  }

  const accData = loadAccountsRaw();
  const qData = loadQuotasRaw();
  const now = Date.now();

  const foundEmails = [];
  const foundKeys = new Set();
  const liveSlotOwner = new Map(); // authUser -> emailLower (единый источник правды по владельцам слотов)
  const nativeByEmail = new Map(); // emailLower -> { id, email, isActive }
  let statusChanged = false;

  // -1. В режиме Native Sign-In (Gemini Desktop app-1.29+ / argoLib) аккаунты хранятся в window.geminiNative.listAccounts(),
  // а в cookies браузера в каждый момент присутствует только один активный аккаунт (/u/0).
  // Синхронизируем нативные профили, строго уважая скрытые/удалённые пользователем адреса (hidden).
  if (isNativeMode && nativeAccounts) {
    for (const na of nativeAccounts) {
      if (!na || !na.email) continue;
      const nKey = String(na.email).trim().toLowerCase();
      nativeByEmail.set(nKey, na);
      if (accData.hidden.includes(nKey) || store.isEmailHidden(na.email)) continue;
      foundEmails.push(String(na.email).trim());
      sessionMissCounts.delete(nKey);
      const prev = accData.accounts[nKey] || null;
      const nextIsWs = isWorkspaceEmail(nKey) || !!(prev && prev.isWorkspace);
      if (prev) {
        if (prev.nativeId !== na.id || prev.sessionExpired || prev.needsActivation || (nextIsWs && !prev.isWorkspace)) {
          statusChanged = true;
        }
        prev.nativeId = na.id || prev.nativeId || '';
        prev.isWorkspace = nextIsWs;
        if (nextIsWs) prev.workspaceLive = true;
        prev.sessionExpired = false;
        prev.needsActivation = false;
        prev.sessionExpiredReason = '';
        delete prev.sessionExpiredAt;
        if (na.isActive) {
          prev.authUser = 0;
          prev.lastSeenAt = new Date().toISOString();
        }
      } else {
        accData.accounts[nKey] = {
          email: String(na.email).trim(),
          authUser: na.isActive ? 0 : -1,
          nativeId: na.id || '',
          tier: '',
          isWorkspace: nextIsWs,
          workspaceLive: nextIsWs,
          baseUrl: 'https://gemini.google.com',
          workspaceDomain: '',
          addedAt: new Date().toISOString(),
          lastSeenAt: new Date().toISOString(),
          sessionExpired: false,
          needsActivation: false,
          sessionExpiredReason: '',
        };
        statusChanged = true;
      }
    }
  }

  // 0. Сначала безусловно синхронизируем фактический authUser и validSession из Google ListAccounts
  // для всех известных аккаунтов (включая Workspace/Enterprise), чтобы исключить застревание на authUser: 0
  const googleByEmail = new Map();
  if (googleSessions) {
    for (const gs of googleSessions) {
      if (!gs || !gs.email) continue;
      const gKey = String(gs.email).trim().toLowerCase();
      googleByEmail.set(gKey, gs);
      if (gs.validSession && Number.isInteger(gs.authUser) && gs.authUser >= 0) {
        liveSlotOwner.set(gs.authUser, gKey);
      }
      if (accData.accounts[gKey] && Number.isInteger(gs.authUser) && gs.authUser >= 0) {
        const prevSlot = accData.accounts[gKey].authUser;
        if (prevSlot !== gs.authUser) {
          log('синхронизация слота из ListAccounts для', gs.email + ':', '/u/' + prevSlot, '->', '/u/' + gs.authUser);
          accData.accounts[gKey].authUser = gs.authUser;
          statusChanged = true;
        }
        if (isWorkspaceEmail(gKey)) {
          accData.accounts[gKey].isWorkspace = true;
        }
      }
    }
  }

  // 1. Фиксируем все реально живые слоты из /u/N/usage и автоматически чиним authUser
  for (const row of safeRows) {
    if (!row || !row.email) continue;
    const key = String(row.email).trim().toLowerCase();
    if (accData.hidden.includes(key) || store.isEmailHidden(row.email)) continue;

    foundEmails.push(String(row.email).trim());
    foundKeys.add(key);
    sessionMissCounts.delete(key);
    const prev = accData.accounts[key] || {};
    const gs = googleByEmail.get(key);
    const slot = Number.isInteger(row.authUser) && row.authUser >= 0
      ? row.authUser
      : (gs && Number.isInteger(gs.authUser) && gs.authUser >= 0 ? gs.authUser : (Number.isInteger(prev.authUser) ? prev.authUser : 0));
    liveSlotOwner.set(slot, key);
    if (prev.sessionExpired || prev.needsActivation || prev.authUser !== slot) {
      statusChanged = true;
      if (Number.isInteger(prev.authUser) && prev.authUser !== slot) {
        log('автопочинка слота Gemini для', row.email + ':', '/u/' + prev.authUser, '->', '/u/' + slot);
      }
    }

    const tLbl = tierLabel(row.tier) || prev.tier || '';
    const naRow = nativeByEmail.get(key);
    accData.accounts[key] = {
      email: String(row.email).trim(),
      authUser: slot,
      nativeId: (naRow && naRow.id) || prev.nativeId || '',
      tier: tLbl,
      isWorkspace: isWorkspaceEmail(key) || !!prev.isWorkspace,
      workspacePlan: prev.workspacePlan || '',
      workspaceLive: prev.workspaceLive || isWorkspaceEmail(key),
      baseUrl: prev.baseUrl || '',
      workspaceDomain: prev.workspaceDomain || '',
      addedAt: prev.addedAt || new Date().toISOString(),
      lastSeenAt: new Date().toISOString(),
      sessionExpired: false,
      needsActivation: false,
      sessionExpiredReason: '',
    };

    const prevQ = qData.accounts[key] || {};
    const validFiveh = (row.fiveh && typeof row.fiveh.pct === 'number' && isFinite(row.fiveh.pct))
      ? row.fiveh
      : null;
    const validWeekly = (row.weekly && typeof row.weekly.pct === 'number' && isFinite(row.weekly.pct))
      ? row.weekly
      : null;
    if (validFiveh || validWeekly) {
      qData.accounts[key] = {
        fiveh: validFiveh || prevQ.fiveh || null,
        weekly: validWeekly || prevQ.weekly || null,
        tier: tLbl || prevQ.tier || '',
        updated: now,
      };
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

  // 2. Сопоставляем оставшиеся сохранённые аккаунты с жёсткой проверкой уникальности слота
  const knownSlots = new Set();
  for (const key of Object.keys(accData.accounts)) {
    const a = accData.accounts[key];
    if (!a) continue;
    if (foundKeys.has(key)) {
      if (Number.isInteger(a.authUser) && a.authUser >= 0) knownSlots.add(a.authUser);
      continue;
    }

    const gs = googleByEmail.get(key);
    const slotValid = Number.isInteger(a.authUser) && a.authUser >= 0;
    const slotOwnedByOther = slotValid && liveSlotOwner.has(a.authUser) && liveSlotOwner.get(a.authUser) !== key;
    const nodeCheck = slotValid && !slotOwnedByOther ? nodeChecks.get(a.authUser) : null;

    let nextExpired = !!a.sessionExpired;
    let nextNeedsAct = !!a.needsActivation;
    let nextReason = a.sessionExpiredReason || '';
    let candidateExpired = false;
    let candidateReason = '';

    const isWorkspaceDomain = isWorkspaceEmail(key) || !!a.isWorkspace;
    if (isWorkspaceDomain) a.isWorkspace = true;
    const isEnterpriseAccount = /business\.gemini\.google/i.test(String(a.baseUrl || '')) || (isBusinessHost && key === activeEmailLow);

    const nodeCheckEmailLow = nodeCheck && nodeCheck.email ? String(nodeCheck.email).trim().toLowerCase() : '';
    // Ветка tech_redirect / ok / usageUnavailableForWorkspace НЕ имеет права подтверждать чужой слот (slotOwnedByOther)!
    const nodeCheckMatchesAccount = !slotOwnedByOther && nodeCheck && (
      nodeCheck.status === 'tech_redirect' ||
      nodeCheck.status === 'workspace_app_ok' ||
      (nodeCheck.status === 'ok' && (!nodeCheckEmailLow || nodeCheckEmailLow === key))
    );
    const usageUnavailableForWorkspace = !slotOwnedByOther && isWorkspaceDomain && nodeCheck &&
      (nodeCheck.reason === 'http_403' || nodeCheck.reason === 'http_404' || nodeCheck.status === 'workspace_app_ok' || /^other_redirect_/.test(String(nodeCheck.reason || '')));

    if (isNativeMode && nativeByEmail.has(key)) {
      // В режиме Native Sign-In профиль гарантированно живой в argoLib (переключается по nativeId)
      const na = nativeByEmail.get(key);
      sessionMissCounts.delete(key);
      if (na && na.id && a.nativeId !== na.id) {
        a.nativeId = na.id;
        statusChanged = true;
      }
      nextExpired = false;
      nextNeedsAct = false;
      nextReason = '';
      if (isWorkspaceDomain) a.workspaceLive = true;
    } else if (isNativeMode && nativeAccounts !== null && nativeAccounts.length > 0) {
      // В режиме Native Sign-In непустой listAccounts полный — если аккаунта там нет, его сессии в Gemini Desktop нет
      // (при пустом accounts:[] в момент открытого OAuth/cookie-exchange не сбрасываем сохранённые профили!)
      if (a.nativeId) {
        a.nativeId = '';
        statusChanged = true;
      }
      candidateExpired = true;
      candidateReason = 'not_in_native_accounts';
    } else if (isNativeMode) {
      // Временное состояние rf() (например, идёт OAuth или обмен кук) — не трогаем статусы профилей
    } else if (isBusinessHost && key === activeEmailLow && !slotOwnedByOther) {
      // Текущий активный аккаунт на business.gemini.google гарантированно живой — не вешаем ложный needsActivation/sessionExpired
      sessionMissCounts.delete(key);
      nextExpired = false;
      nextNeedsAct = false;
      nextReason = '';
      a.isWorkspace = true;
      a.workspaceLive = true;
    } else if (gs && gs.validSession) {
      // Аккаунт гарантированно живой в Google ListAccounts — слот уже синхронизирован на шаге 0
      if (Number.isInteger(gs.authUser) && gs.authUser >= 0) {
        liveSlotOwner.set(gs.authUser, key);
      }
      sessionMissCounts.delete(key);
      if (isWorkspaceDomain) {
        // Для Enterprise (business.gemini.google) consumer /u/N/usage неприменим;
        // для остальных Workspace needsActivation ставим только при явно подтверждённом OSID-редиректе на Gemini
        if (!isEnterpriseAccount && nodeCheck && nodeCheck.status === 'osid_unactivated') {
          nextExpired = false;
          nextNeedsAct = true;
          nextReason = nodeCheck.reason || 'osid_unactivated';
        } else {
          nextExpired = false;
          nextNeedsAct = false;
          nextReason = '';
          a.workspaceLive = true;
        }
      } else if (nodeCheckMatchesAccount) {
        nextExpired = false;
        nextNeedsAct = false;
        nextReason = '';
      } else {
        // Consumer-аккаунт есть в ListAccounts, но /u/N/usage не отдал HTML -> нужна 1-клик активация OSID
        nextExpired = false;
        nextNeedsAct = true;
        nextReason = (nodeCheck && nodeCheck.reason) || 'osid_unactivated';
      }
    } else if (gs && !gs.validSession) {
      candidateExpired = true;
      candidateReason = 'google_signed_out';
    } else if (slotOwnedByOther) {
      // Слот этого аккаунта занят другим живым владельцем, а в ListAccounts его нет
      candidateExpired = true;
      candidateReason = 'slot_reassigned';
    } else if (nodeCheckMatchesAccount || usageUnavailableForWorkspace) {
      sessionMissCounts.delete(key);
      nextExpired = false;
      nextNeedsAct = false;
      nextReason = '';
      if (isWorkspaceDomain) a.workspaceLive = true;
      if (slotValid) liveSlotOwner.set(a.authUser, key);
    } else if (nodeCheck && nodeCheck.status === 'osid_unactivated') {
      sessionMissCounts.delete(key);
      nextExpired = false;
      nextNeedsAct = true;
      nextReason = nodeCheck.reason || 'osid_unactivated';
    } else if (nodeCheck && nodeCheck.status === 'login_required') {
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
      // Фоллбэк без ListAccounts и без Node-проверки
      if (slotValid && osidSlotMap.has(a.authUser)) {
        sessionMissCounts.delete(key);
        nextExpired = false;
        nextNeedsAct = true;
        nextReason = osidSlotMap.get(a.authUser);
      } else if (slotValid && fallbackSlotSet.has(a.authUser)) {
        candidateExpired = true;
        candidateReason = 'slot_fallback';
      } else if (safeRows.length > 0 && slotValid && (checkedSlots === 0 || a.authUser < checkedSlots)) {
        candidateExpired = true;
        candidateReason = 'session_missing';
      }
    }

    if (candidateExpired) {
      const recentlySeen = a.lastSeenAt && (Date.now() - Date.parse(a.lastSeenAt)) < SWITCH_EXPIRE_GRACE_MS;
      const skipForGrace = inSwitchGrace || (key === activeEmailLow && safeRows.length === 0 && !slotOwnedByOther) || (!a.sessionExpired && recentlySeen && !slotOwnedByOther);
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
        if (nextCount >= EXPIRE_CONFIRM_MIN_COUNT || slotOwnedByOther) {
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

  // 2.5. Жёсткий инвариант уникальности слотов: два активных (!sessionExpired) аккаунта
  // не могут владеть одним и тем же authUser >= 0
  const claimedActiveSlots = new Map(); // slot -> key
  for (const [slot, ownerKey] of liveSlotOwner.entries()) {
    const owner = accData.accounts[ownerKey];
    if (owner && !owner.sessionExpired && owner.authUser === slot) {
      claimedActiveSlots.set(slot, ownerKey);
    }
  }
  for (const key of Object.keys(accData.accounts)) {
    const a = accData.accounts[key];
    if (!a || a.sessionExpired) continue;
    // В режиме Native Sign-In профили с nativeId разделяются нативно через argoLib, а не через /u/N
    if (isNativeMode && a.nativeId) continue;
    if (!Number.isInteger(a.authUser) || a.authUser < 0) continue;
    const holder = claimedActiveSlots.get(a.authUser);
    if (!holder) {
      claimedActiveSlots.set(a.authUser, key);
    } else if (holder !== key) {
      log('разрешение коллизии слота /u/' + a.authUser + ': владелец', holder + ', сбрасываю слот у', a.email);
      a.authUser = -1;
      a.sessionExpired = true;
      a.needsActivation = false;
      a.sessionExpiredReason = 'slot_collision';
      statusChanged = true;
    }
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

/** Генерирует PowerShell-скрипт для нативного диалога Windows "Сохранить как..." поверх окна Gemini. */
function buildSaveFileDialogScript(defaultFileName) {
  const safeName = String(defaultFileName || 'gemini_chat.md')
    .replace(/[\r\n\0]/g, '')
    .replace(/'/g, "''");
  return [
    '$ProgressPreference = "SilentlyContinue"',
    '$ErrorActionPreference = "Stop"',
    'Add-Type -AssemblyName System.Windows.Forms',
    'Add-Type -AssemblyName System.Drawing',
    '[System.Windows.Forms.Application]::EnableVisualStyles()',
    '$cs = @"',
    'using System;',
    'using System.Runtime.InteropServices;',
    'public static class NativeDlg {',
    '  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();',
    '  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);',
    '  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();',
    '  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);',
    '  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);',
    '  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr hWnd);',
    '  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr hWnd);',
    '}',
    '"@',
    'try { Add-Type -TypeDefinition $cs } catch {}',
    '$ownerForm = $null',
    '$dlg = $null',
    '$attached = $false',
    '$fgTid = [uint32]0',
    '$curTid = [uint32]0',
    'try {',
    '  $targetHwnd = [IntPtr]::Zero',
    '  try {',
    '    $gp = Get-Process -Name "Gemini" -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1',
    '    if ($gp) { $targetHwnd = $gp.MainWindowHandle }',
    '  } catch {}',
    '  if ($targetHwnd -eq [IntPtr]::Zero) { try { $targetHwnd = [NativeDlg]::GetForegroundWindow() } catch {} }',
    '  $ownerForm = New-Object System.Windows.Forms.Form',
    '  $ownerForm.Text = "AG+G Switcher"',
    '  $ownerForm.TopMost = $true',
    '  $ownerForm.TopLevel = $true',
    '  $ownerForm.ShowInTaskbar = $false',
    '  $ownerForm.FormBorderStyle = [System.Windows.Forms.FormBorderStyle]::FixedToolWindow',
    '  $ownerForm.StartPosition = [System.Windows.Forms.FormStartPosition]::CenterScreen',
    '  $ownerForm.Opacity = 0',
    '  $ownerForm.Size = New-Object System.Drawing.Size(1, 1)',
    '  $ownerForm.Show()',
    '  try {',
    '    if ($targetHwnd -ne [IntPtr]::Zero -and [NativeDlg]::IsWindow($targetHwnd)) {',
    '      $tmpPid = [uint32]0',
    '      $fgTid = [NativeDlg]::GetWindowThreadProcessId($targetHwnd, [ref]$tmpPid)',
    '      $curTid = [NativeDlg]::GetCurrentThreadId()',
    '      if ($fgTid -ne 0 -and $curTid -ne 0 -and $fgTid -ne $curTid) {',
    '        $attached = [NativeDlg]::AttachThreadInput($fgTid, $curTid, $true)',
    '      }',
    '    }',
    '    $ownerForm.Activate()',
    '    $ownerForm.BringToFront()',
    '    [NativeDlg]::BringWindowToTop($ownerForm.Handle) | Out-Null',
    '    [NativeDlg]::SetForegroundWindow($ownerForm.Handle) | Out-Null',
    '  } catch {}',
    '  $dlg = New-Object System.Windows.Forms.SaveFileDialog',
    "  $dlg.Title = 'Сохранить чат Gemini'",
    "  $dlg.Filter = 'Markdown (*.md)|*.md|Text (*.txt)|*.txt|All files (*.*)|*.*'",
    "  $dlg.FileName = '" + safeName + "'",
    '  $dlg.RestoreDirectory = $true',
    '  $dlg.AddExtension = $true',
    "  $dlg.DefaultExt = 'md'",
    '  $res = $dlg.ShowDialog($ownerForm)',
    '  if ($res -eq [System.Windows.Forms.DialogResult]::OK) {',
    '    $b64 = [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($dlg.FileName))',
    '    [Console]::Out.Write("OK:" + $b64)',
    '  } else {',
    '    [Console]::Out.Write("CANCEL")',
    '  }',
    '} finally {',
    '  if ($attached -and $fgTid -ne 0 -and $curTid -ne 0) { try { [NativeDlg]::AttachThreadInput($fgTid, $curTid, $false) | Out-Null } catch {} }',
    '  if ($dlg) { try { $dlg.Dispose() } catch {} }',
    '  if ($ownerForm) { try { $ownerForm.Close(); $ownerForm.Dispose() } catch {} }',
    '}',
  ].join('\r\n');
}

/** Открывает нативный диалог Windows "Сохранить как..." поверх окна Gemini и возвращает результат. */
function pickSaveFilePath(defaultFileName) {
  return new Promise((resolve) => {
    const psScript = buildSaveFileDialogScript(defaultFileName);
    const encoded = Buffer.from(psScript, 'utf16le').toString('base64');
    execFile(
      PS_EXE,
      ['-STA', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
      { windowsHide: true, timeout: 180000, encoding: 'utf8' },
      (err, stdout, stderr) => {
        const outRaw = String(stdout || '').replace(/^\uFEFF/, '').trim();
        const rawErr = String(stderr || '').replace(/^\uFEFF/, '').trim();
        // Игнорируем служебный PowerShell CLIXML прогресс-поток
        const errText = /^#<\s*CLIXML/i.test(rawErr) && !/<S S="Error">/i.test(rawErr) ? '' : rawErr;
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
        if (outRaw === 'CANCEL') {
          log('SaveFileDialog: выбор файла отменён пользователем');
          return resolve({ ok: true, path: '', cancelled: true, error: '' });
        }
        if (outRaw.startsWith('OK:')) {
          try {
            const decodedPath = Buffer.from(outRaw.slice(3), 'base64').toString('utf8').trim();
            if (decodedPath) {
              return resolve({ ok: true, path: decodedPath, cancelled: false, error: '' });
            }
          } catch (e) { /* fallback to error below */ }
        }
        log('SaveFileDialog: неожиданный пустой/некорректный вывод -> включаю авто-fallback');
        resolve({ ok: false, path: '', cancelled: false, error: 'Диалог сохранения не вернул путь.' });
      }
    );
  });
}

/** Безопасный авто-fallback: сохраняет .md в %USERPROFILE%\Downloads\Gemini Chats\ с уникальным именем. */
function saveChatFallbackToDownloads(defaultFileName, mdContent) {
  const homeDir = process.env.USERPROFILE || os.homedir();
  const dir = path.join(homeDir, 'Downloads', 'Gemini Chats');
  fs.mkdirSync(dir, { recursive: true });
  const ext = path.extname(defaultFileName) || '.md';
  const base = path.basename(defaultFileName, ext) || 'gemini_chat';
  let outPath = path.join(dir, base + ext);
  if (fs.existsSync(outPath)) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    outPath = path.join(dir, base + '_' + stamp + ext);
  }
  fs.writeFileSync(outPath, mdContent, 'utf8');
  return outPath;
}

/**
 * Страховка от потери подготовленного контекста/выжимки:
 * сохраняет .md в %USERPROFILE%\Downloads\Gemini Chats\ и при возможности копирует текст в буфер обмена.
 */
async function rescueHandoffContext(handoff, reasonPrefix) {
  if (!handoff) return { savedPath: '', copied: false, message: String(reasonPrefix || '').trim() };
  let content = '';
  try {
    if (handoff.filePath && fs.existsSync(handoff.filePath)) {
      content = fs.readFileSync(handoff.filePath, 'utf8');
    }
  } catch (e) { /* fallback below */ }
  if (!content) {
    content = String(handoff.fileContent || handoff.fallbackPromptText || '');
  }
  if (!content.trim()) {
    return { savedPath: '', copied: false, message: String(reasonPrefix || '').trim() };
  }

  const tag = handoff.method === 'ai' ? 'ai_brief' : 'ctx';
  const fileName = tag + '_' + sanitizeSlug(handoff.title || 'gemini_chat').slice(0, 36) + '.md';
  let savedPath = '';
  try {
    savedPath = saveChatFallbackToDownloads(fileName, content);
    log('резервная копия контекста сохранена в:', savedPath);
  } catch (e) {
    log('не удалось сохранить резервную копию контекста:', e.message);
  }

  let copied = false;
  if (!process.env.AG_SWITCHER_SKIP_CLIPBOARD) {
    try {
      copied = await copyTextToClipboard(handoff.fallbackPromptText || content);
    } catch (e) { /* ignore */ }
  }

  const prefix = reasonPrefix ? String(reasonPrefix).replace(/\s+$/, '') + ' ' : '';
  let tail = '';
  if (savedPath && copied) {
    tail = 'Контекст сохранён в ' + savedPath + ' и скопирован в буфер обмена.';
  } else if (savedPath) {
    tail = 'Контекст сохранён в ' + savedPath + '.';
  } else if (copied) {
    tail = 'Контекст скопирован в буфер обмена.';
  } else {
    tail = 'Не удалось сохранить резервную копию контекста на диск.';
  }
  return { savedPath, copied, message: (prefix + tail).trim() };
}

/** Копирует текст в системный буфер обмена Windows через PowerShell Set-Clipboard (с retry при временной блокировке). */
function copyTextToClipboard(text) {
  return new Promise((resolve) => {
    const tmpFile = path.join(HANDOFF_TMP_DIR, '_clip_' + Date.now() + '.txt');
    try {
      fs.mkdirSync(HANDOFF_TMP_DIR, { recursive: true });
      fs.writeFileSync(tmpFile, String(text || ''), 'utf8');
    } catch (e) {
      return resolve(false);
    }
    const safePath = tmpFile.replace(/'/g, "''");
    const ps = [
      "$ProgressPreference='SilentlyContinue'",
      "$ErrorActionPreference='Stop'",
      "$txt = [System.IO.File]::ReadAllText('" + safePath + "', [System.Text.Encoding]::UTF8)",
      'for ($i = 0; $i -lt 3; $i++) {',
      '  try { Set-Clipboard -Value $txt; exit 0 } catch { Start-Sleep -Milliseconds 120 }',
      '}',
      'exit 1',
    ].join('; ');
    const enc = Buffer.from(ps, 'utf16le').toString('base64');
    execFile(
      PS_EXE,
      ['-STA', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', enc],
      { windowsHide: true, timeout: 10000, encoding: 'utf8' },
      (err) => {
        try { if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile); } catch (e) { /* ignore */ }
        resolve(!err);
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

/** Прикрепляет локальный файл в нативный <input type="file"> Gemini через CDP DOM.setFileInputFiles (с pierce: true). */
async function attachFileViaCdp(filePath) {
  if (!cdp || cdp.closed || !filePath || !fs.existsSync(filePath)) return false;
  await cdp.send('DOM.enable').catch(() => {});
  const selectors = [
    'input.hidden-file-input[accept*=".txt"], input[type="file"][accept*=".txt"], input[type="file"][accept*="text"], input[type="file"][accept*=".md"]',
    'input[type="file"]',
  ];
  let triggeredUploadMenu = false;

  for (let attempt = 0; attempt < 16; attempt++) {
    try {
      const doc = await cdp.send('DOM.getDocument', { depth: -1, pierce: true }, 10000);
      const rootId = doc && doc.root && doc.root.nodeId;
      if (rootId) {
        for (const sel of selectors) {
          const q = await cdp.send('DOM.querySelector', { nodeId: rootId, selector: sel }, 8000).catch(() => null);
          if (q && q.nodeId) {
            await cdp.send('DOM.setFileInputFiles', { nodeId: q.nodeId, files: [filePath] }, 10000);
            return true;
          }
        }
      }
      // В обновлённом UI скрытый input[type="file"] иногда создаётся лениво после нажатия кнопки добавления файлов
      if (!triggeredUploadMenu && attempt === 4) {
        triggeredUploadMenu = true;
        await evaluate(
          '(function(){' +
          'var b=document.querySelector(\'button[aria-label*="Upload"],button[aria-label*="Загрузить"],button[aria-label*="Add files"],button[aria-label*="Добавить файл"],button.upload-card-button\');' +
          'if(b && b.offsetParent!==null){b.click();return true;}return false;})()',
          5000
        ).catch(() => {});
      }
    } catch (e) {
      if (isTargetNavigatedError(e)) throw e;
      log('attachFileViaCdp retry:', e.message);
    }
    await sleep(450);
  }
  return false;
}

// ---------------------------------------------------------------------------
// Сборка состояния для UI
// ---------------------------------------------------------------------------
function rebuildState() {
  const now = Date.now();
  const accData = loadAccountsRaw();
  const qData = loadQuotasRaw();
  const agCache = readJson(store.AG_CACHE_FILE, { accounts: {} });
  const agCacheAccounts = (agCache && agCache.accounts) || {};
  const ledger = loadGemWsLedger();
  const list = [];

  for (const key of Object.keys(accData.accounts)) {
    const a = accData.accounts[key];
    const q = qData.accounts[key] || {};
    const isWs = isWorkspaceEmail(a.email || key) || !!a.isWorkspace;
    const isEnt = isWs && resolveAccountIsEnterprise(a, key, agCacheAccounts);
    const cFiveh = normalizeConsumerWindow(q.fiveh || null, now);
    const cWeekly = normalizeConsumerWindow(q.weekly || null, now);
    const hasConsumerOfficial = Boolean(cFiveh || cWeekly);
    const sessionReady = !a.sessionExpired && !a.needsActivation;

    let fiveh = cFiveh;
    let weekly = cWeekly;
    let estimated = false;
    let calibrationSource = '';
    let exhaustedUntil = '';
    let exhaustedReason = '';
    let estMeta = null;

    if (isWs && !hasConsumerOfficial && sessionReady) {
      const est = estimator.estimateGeminiWorkspaceQuota(
        ledger,
        a.email || key,
        { isEnterprise: isEnt, baseUrl: a.baseUrl || '' },
        now
      );
      fiveh = est.fiveh;
      weekly = est.weekly;
      estimated = true;
      calibrationSource = est.calibrationSource;
      exhaustedUntil = est.exhaustedUntil || '';
      exhaustedReason = est.exhaustedReason || '';
      estMeta = {
        cap5h: est.cap5h,
        capWeek: est.capWeek,
        stats: est.stats,
      };
    }

    const tierStr = a.tier || q.tier || '';
    const planLabel = tierStr || (isWs ? (isEnt ? 'Enterprise' : 'Workspace') : '');

    list.push({
      email: a.email,
      authUser: Number.isInteger(a.authUser) ? a.authUser : -1,
      nativeId: a.nativeId || '',
      tier: tierStr,
      isWorkspace: isWs,
      isEnterprise: isEnt,
      accountKind: isWs ? (isEnt ? 'enterprise' : 'workspace') : 'consumer',
      planName: planLabel,
      workspaceLive: !!a.workspaceLive,
      baseUrl: a.baseUrl || '',
      workspaceDomain: a.workspaceDomain || '',
      fiveh,
      weekly,
      estimated,
      calibrationSource,
      exhaustedUntil,
      exhaustedReason,
      estMeta,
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
    const syncedIsWs = isWorkspaceEmail(em);
    const syncedIsEnt = syncedIsWs && resolveAccountIsEnterprise({ email: em }, low, agCacheAccounts);
    list.push({
      email: em,
      authUser: -1,
      nativeId: '',
      tier: '',
      isWorkspace: syncedIsWs,
      isEnterprise: syncedIsEnt,
      accountKind: syncedIsWs ? (syncedIsEnt ? 'enterprise' : 'workspace') : 'consumer',
      planName: syncedIsWs ? (syncedIsEnt ? 'Enterprise' : 'Workspace') : '',
      workspaceLive: false,
      baseUrl: '',
      workspaceDomain: '',
      fiveh: null,
      weekly: null,
      estimated: false,
      calibrationSource: '',
      exhaustedUntil: '',
      exhaustedReason: '',
      estMeta: null,
      updated: 0,
      needsLogin: true,
      sessionExpired: false,
      needsActivation: false,
      sessionExpiredReason: '',
    });
  }
  state.accounts = list;
  state.nativeSignInActive = !!nativeSignInActive;
  state.switchedAt = lastSwitchAt;
  state.settings = Object.assign({}, settings);
  state.uiPrefs = store.getGeminiUiPrefs();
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

/** Чистый скоринг таргетов CDP Gemini (по паттерну selectAgPage): исключает /mini, app://, devtools://, about:blank. */
function selectGeminiTargets(list, currentTargetId) {
  const safeList = Array.isArray(list) ? list : [];
  const tier1 = []; // главное окно чата (/app, /u/N/app, /a/domain/app, business.gemini.google)
  const tier2 = []; // прочие поддерживаемые страницы Gemini (кроме /mini)
  let auth = null;
  let hasMini = false;

  for (let i = 0; i < safeList.length; i++) {
    const t = safeList[i];
    if (!t || t.type !== 'page') continue;
    const rawUrl = String(t.url || '').trim();
    if (!rawUrl || /^(?:app|devtools|chrome|chrome-extension|about|data):/i.test(rawUrl)) continue;
    let u;
    try { u = new URL(rawUrl); } catch (e) { continue; }
    if (u.protocol !== 'https:') continue;
    const host = u.hostname.toLowerCase();
    const pathname = u.pathname || '/';

    if (/^(?:accounts|myaccount)\.google\.com$/i.test(host)) {
      // Игнорируем одноразовые скрытые окна cookie-exchange Electron (MergeSession / CheckCookie / SetSID / SetOSID),
      // чтобы attach() не сбрасывал CDP-соединение с главным окном во время нативного переключения аккаунтов
      if (/\/(?:MergeSession|CheckCookie|SetSID|SetOSID|ClearOSID)(?:\/|$)/i.test(pathname)) continue;
      if (!auth) auth = t;
      continue;
    }

    if (!isSupportedGeminiHost(host)) continue;

    if (isExcludedGeminiPath(pathname)) {
      hasMini = true;
      continue;
    }

    const id = String(t.id || t.webSocketDebuggerUrl || '');
    const entry = {
      target: t,
      id,
      url: u,
      isCurrent: !!(currentTargetId && id && id === currentTargetId),
      isChatDetail: /^\/(?:u\/\d+\/|a\/[^/]+\/)?app\/[A-Za-z0-9_-]+/i.test(pathname),
    };

    if (isPrimaryGeminiChatPath(pathname, host)) {
      tier1.push(entry);
    } else {
      tier2.push(entry);
    }
  }

  const pickBestFrom = (arr) => {
    if (!arr.length) return null;
    if (arr.length === 1) return arr[0].target;
    const sorted = arr.slice().sort((a, b) =>
      (Number(b.isCurrent) - Number(a.isCurrent)) ||
      (Number(b.isChatDetail) - Number(a.isChatDetail))
    );
    return sorted[0].target;
  };

  const primaryCandidates = tier1.length ? tier1 : tier2;
  const primary = pickBestFrom(primaryCandidates);
  return {
    primary,
    auth,
    primaryCandidates: primaryCandidates.map((x) => x.target),
    hasMiniOnly: hasMini && !primary,
  };
}

/** Быстрая проба видимости и размера viewport у кандидата (для разрешения нескольких окон одного приоритета). */
async function probeTargetViewport(wsUrl) {
  if (!wsUrl) return { visible: false, area: 0 };
  let tmp = null;
  try {
    tmp = await Cdp.connect(wsUrl);
    const r = await tmp.send('Runtime.evaluate', {
      expression: '({ visible: document.visibilityState === "visible", area: (window.innerWidth || 0) * (window.innerHeight || 0) })',
      awaitPromise: false,
      returnByValue: true,
    }, 1000);
    const val = r && r.result ? r.result.value : null;
    return {
      visible: !!(val && val.visible),
      area: val && typeof val.area === 'number' ? val.area : 0,
    };
  } catch (e) {
    return { visible: false, area: 0 };
  } finally {
    if (tmp) try { tmp.close(); } catch (e) { /* ignore */ }
  }
}

async function findGeminiTargets() {
  try {
    const res = await requestJson('http://127.0.0.1:' + settings.cdpPort + '/json/list', 2500);
    if (res.status !== 200 || !Array.isArray(res.json)) {
      return { alive: false, primary: null, auth: null, list: [], primaryCandidates: [], hasMiniOnly: false };
    }
    const list = res.json;
    const sel = selectGeminiTargets(list, attachedTargetId);
    let primary = sel.primary;

    // Если кандидатов высшего приоритета несколько и текущий attachedTargetId не среди них —
    // выбираем реально видимое окно с наибольшим viewport (innerWidth * innerHeight)
    if (sel.primaryCandidates.length > 1) {
      const hasAttached = sel.primaryCandidates.some(
        (t) => attachedTargetId && String(t.id || t.webSocketDebuggerUrl || '') === attachedTargetId
      );
      if (!hasAttached) {
        const probed = await Promise.all(
          sel.primaryCandidates.slice(0, 4).map(async (t) => ({
            target: t,
            vp: await probeTargetViewport(t.webSocketDebuggerUrl),
          }))
        );
        probed.sort((a, b) => (Number(b.vp.visible) - Number(a.vp.visible)) || (b.vp.area - a.vp.area));
        if (probed.length && (probed[0].vp.visible || probed[0].vp.area > 0)) {
          primary = probed[0].target;
        }
      }
    }

    return {
      alive: true,
      primary,
      auth: sel.auth,
      list,
      primaryCandidates: sel.primaryCandidates,
      hasMiniOnly: sel.hasMiniOnly,
    };
  } catch (e) {
    return { alive: false, primary: null, auth: null, list: [], primaryCandidates: [], hasMiniOnly: false };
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

  send(method, params, timeoutMs) {
    if (this.closed) return Promise.reject(new Error('cdp closed'));
    const waitMs = (typeof timeoutMs === 'number' && timeoutMs > 0) ? timeoutMs : 30000;
    return new Promise((resolve, reject) => {
      const id = ++this.id;
      const timer = setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error('cdp timeout ' + method));
        }
      }, waitMs);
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

async function evaluate(expr, timeoutMs) {
  if (!cdp || cdp.closed) return null;
  const r = await cdp.send('Runtime.evaluate', {
    expression: expr,
    awaitPromise: true,
    returnByValue: true,
  }, timeoutMs);
  if (r && r.exceptionDetails) {
    const desc = (r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text || 'Runtime exception';
    log('page exception:', String(desc).slice(0, 260));
  }
  return r && r.result ? r.result.value : null;
}

/** Снимает старый оверлей на соединении перед его закрытием, чтобы в окне не оставался «зомби-оверлей». */
async function destroyOverlayOnConnection(conn, timeoutMs) {
  if (!conn || conn.closed) return;
  try {
    await conn.send('Runtime.evaluate', {
      expression: 'window.__gemSwitcher && typeof window.__gemSwitcher.destroy === "function" && window.__gemSwitcher.destroy()',
      awaitPromise: false,
      returnByValue: true,
    }, timeoutMs || 800);
  } catch (e) { /* ignore */ }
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
 * Запрашивает список нативных профилей Gemini Desktop (app-1.29+ / argoLib) через window.geminiNative.listAccounts().
 * Возвращает { nativeSignInActive, accounts: [{ id, email, name, isActive }] } или null, если API недоступен.
 */
async function fetchNativeAccountsInfo() {
  if (!cdp || cdp.closed) return null;
  try {
    const res = await evaluate(
      '(async function(){' +
      'if (!window.geminiNative || typeof window.geminiNative.listAccounts !== "function") return null;' +
      'try {' +
      '  var r = await window.geminiNative.listAccounts();' +
      '  if (!r || typeof r !== "object") return null;' +
      '  var accs = Array.isArray(r.accounts) ? r.accounts.map(function(a){' +
      '    return { id: String(a && a.id || ""), email: String(a && a.email || "").trim(), name: String(a && a.name || ""), isActive: !!(a && a.isActive) };' +
      '  }).filter(function(a){ return !!a.email; }) : [];' +
      '  return { nativeSignInActive: !!r.nativeSignInActive, accounts: accs };' +
      '} catch (e) { return null; }' +
      '})()',
      4000
    );
    if (res && typeof res === 'object') {
      nativeSignInActive = !!res.nativeSignInActive;
      return res;
    }
    return null;
  } catch (e) {
    return null;
  }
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

    if (isSupportedGeminiHost(host1)) {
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
              if (isSupportedGeminiHost(host2) || /\/(?:CheckCookie|MergeSession|SetOSID)/i.test(path2)) {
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

  // Для Workspace/Enterprise consumer-страница /u/N/usage часто отдаёт 403/404:
  // дополнительно проверяем доступность /u/N/app, чтобы отличить живой корпоративный слот от разлогина
  if (r1.statusCode === 403 || r1.statusCode === 404) {
    const appRes = await httpsGetNoRedirect('https://gemini.google.com/u/' + authUser + '/app', gemCookieHeader, 4500);
    if (appRes) {
      if (appRes.statusCode === 200) {
        const mAppEmail = appRes.body.match(/"oPEP7c":"([^"]+@[^"]+)"/);
        const appLogin = /accounts\.google\.com\/(?:ServiceLogin|v3\/signin|InteractiveLogin)/i.test(appRes.body);
        if (mAppEmail || !appLogin) {
          return { status: 'workspace_app_ok', reason: 'http_' + r1.statusCode, email: mAppEmail ? mAppEmail[1].trim() : '' };
        }
      } else if (appRes.statusCode >= 300 && appRes.statusCode < 400 && appRes.location) {
        try {
          const appLoc = new URL(appRes.location, 'https://gemini.google.com/u/' + authUser + '/app');
          if (isSupportedGeminiHost(appLoc.hostname)) {
            return { status: 'workspace_app_ok', reason: 'http_' + r1.statusCode };
          }
        } catch (e) { /* ignore */ }
      }
    }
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
    const [res, googleSessions, nativeInfo] = await Promise.all([
      evaluate(
        'window.__gemSwitcher && window.__gemSwitcher.fetchAllAccountQuotas ? window.__gemSwitcher.fetchAllAccountQuotas(10, ' +
        JSON.stringify(knownSlots) + ') : null'
      ),
      fetchGoogleSessionList(),
      fetchNativeAccountsInfo(),
    ]);
    if (!res) return;
    if (res.skippedHost) return;

    const rows = Array.isArray(res) ? res : (Array.isArray(res.rows) ? res.rows : []);
    const osidRedirectSlots = res && Array.isArray(res.osidRedirectSlots) ? res.osidRedirectSlots : [];
    const fallbackSlots = res && Array.isArray(res.fallbackSlots) ? res.fallbackSlots : [];
    const checkedSlots = res && Number.isInteger(res.checkedSlots) ? res.checkedSlots : 0;

    const isBusinessHost = !!(res && res.isBusinessHost);
    const isNativeNow = !!(nativeInfo && nativeInfo.nativeSignInActive);
    const nativeAccounts = isNativeNow && Array.isArray(nativeInfo.accounts) ? nativeInfo.accounts : null;
    // Для слотов consumer-аккаунтов, не попавших в rows, проверяем реальный Location через Node HTTPS
    // (в режиме Native Sign-In и для Enterprise-аккаунтов на business.gemini.google consumer-страница /u/N/usage неприменима)
    const foundEmailsSet = new Set(rows.filter((r) => r && r.email).map((r) => String(r.email).trim().toLowerCase()));
    const accDataNow = loadAccountsRaw();
    const slotsToVerify = [];
    if (!isNativeNow) {
      for (const key of Object.keys(accDataNow.accounts)) {
        if (foundEmailsSet.has(key)) continue;
        const a = accDataNow.accounts[key];
        if (!a || /business\.gemini\.google/i.test(String(a.baseUrl || ''))) continue;
        if (Number.isInteger(a.authUser) && a.authUser >= 0 && !slotsToVerify.includes(a.authUser)) {
          slotsToVerify.push(a.authUser);
        }
      }
    }
    const nodeChecks = slotsToVerify.length ? await inspectMissingSlotsViaNode(slotsToVerify) : new Map();
    const inSwitchGrace = (Date.now() - lastSwitchAt) < SWITCH_EXPIRE_GRACE_MS;

    const scanResult = saveScannedQuotas(rows, {
      osidRedirectSlots,
      fallbackSlots,
      checkedSlots,
      googleSessions,
      nodeChecks,
      inSwitchGrace,
      isBusinessHost,
      nativeSignInActive: isNativeNow,
      nativeAccounts,
    });
    const newSlots = Array.isArray(scanResult.newUnbootstrappedSlots) ? scanResult.newUnbootstrappedSlots : [];

    // Если ожидаем завершение входа через Google AddSession / нативный OAuth — проверяем появление аккаунта
    // Никогда не уводим основное окно навигацией, если сейчас идёт генерация (promptBusy)
    if (pendingLogin) {
      if (Date.now() - pendingLogin.startedAt > 5 * 60 * 1000) {
        pendingLogin = null;
      } else if (pendingLogin.nativeMode && nativeAccounts) {
        const wantLow = pendingLogin.email ? pendingLogin.email.toLowerCase() : '';
        const matchedNative = wantLow
          ? nativeAccounts.find((a) => a && a.email && a.email.toLowerCase() === wantLow)
          : nativeAccounts.find((a) => a && a.email && !(pendingLogin.knownNativeIds && pendingLogin.knownNativeIds.has(a.id)));
        if (matchedNative) {
          pendingLogin = null;
          state.unbootstrappedSlot = null;
          saveAccountEntry(matchedNative.email, matchedNative.isActive ? 0 : -1, '', true, {
            nativeId: matchedNative.id,
            confirmedByWiz: true,
          });
          state.info = 'Аккаунт ' + matchedNative.email + ' подключён к Gemini.';
          if (matchedNative.isActive) {
            state.active = matchedNative.email;
            state.activeAuthUser = 0;
          }
          await pushState();
        }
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

    // Баннер активации нового слота показываем ТОЛЬКО для реально нового активного Google-слота (не в Native Sign-In)
    const visibleBootstrap = isNativeNow ? [] : newSlots.filter((s) => !dismissedBootstrapSlots.has(s));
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
      'var p=document.body||document.documentElement;' +
      'var mounted=!!(window.__gemSwitcher && window.__gemSwitcherInstalled && h && p && p.contains(h) && h.shadowRoot);' +
      'return {' +
      '  url: String(location.href || ""),' +
      '  hostname: String(location.hostname || ""),' +
      '  pathname: String(location.pathname || ""),' +
      '  readyState: String(document.readyState || ""),' +
      '  hasBody: !!(document.body || document.documentElement),' +
      '  mounted: mounted,' +
      '  hasOldApi: !!(window.__gemSwitcher && typeof window.__gemSwitcher.destroy === "function")' +
      '};' +
      '})()'
    );
    if (!probe) return false;
    if (!isSupportedGeminiUrl(probe.url)) {
      const reason = isExcludedGeminiPath(probe.pathname)
        ? 'активен только служебный таргет /mini'
        : ('ожидаю страницу Gemini (сейчас: ' + (probe.hostname || 'blank') + ')');
      logDiag('page_other:' + probe.hostname + ':' + probe.pathname, reason);
      updateGeminiStatus('no_target', reason, probe.url);
      return false;
    }
    if (!probe.hasBody || probe.readyState === 'loading') {
      scheduleInject(500, forceReinject);
      return false;
    }
    if (probe.mounted && !forceReinject) {
      injectFailCount = 0;
      updateGeminiStatus('ok', '', probe.url);
      return true;
    }

    if (probe.hasOldApi) {
      try { await evaluate('window.__gemSwitcher && window.__gemSwitcher.destroy && window.__gemSwitcher.destroy()', 1500); } catch (e) { /* ignore */ }
    }
    try { await cdp.send('Runtime.addBinding', { name: '__gemSwitcherSend' }); } catch (e) { /* ignore */ }

    if (!uiSource) uiSource = fs.readFileSync(UI_FILE, 'utf8');
    state.uiPrefs = store.getGeminiUiPrefs();
    await evaluate('window.__gemSwitcherInitUi=' + JSON.stringify(state.uiPrefs) + ';\n' + uiSource, 15000);
    const mounted = await evaluate(
      '(function(){var h=document.getElementById("gem-switcher-host");var p=document.body||document.documentElement;return !!(window.__gemSwitcher && window.__gemSwitcherInstalled && h && p && p.contains(h) && h.shadowRoot);})()'
    );
    if (!mounted) {
      injectFailCount++;
      logDiag('inject_retry:' + injectFailCount, 'DOM Gemini ещё перестраивается — повторная инъекция оверлея…');
      if (injectFailCount >= 3) {
        updateGeminiStatus('inject_failed', 'Оверлей не смонтирован (проверьте CSP / Trusted Types)', probe.url);
      }
      scheduleInject(1000, false);
      return false;
    }
    injectFailCount = 0;
    lastPageInfoSig = '';
    updateGeminiStatus('ok', '', probe.url);
    await pushState();
    lastDiagKey = 'injected:' + attachedTargetId;
    log('панель инжектирована в Gemini (' + probe.hostname + ')');
    await tryDeliverPendingHandoff();
    refreshQuotasFromPage();
    return true;
  } catch (e) {
    injectFailCount++;
    log('ошибка инъекции:', e.message);
    if (injectFailCount >= 2) {
      updateGeminiStatus('inject_failed', 'Ошибка инъекции оверлея: ' + (e.message || e), '');
    }
    return false;
  } finally {
    injecting = false;
  }
}

function setProgress(pct, step, hint) {
  if (pct == null) {
    state.handoffProgress = null;
  } else {
    const obj = { pct: Math.max(0, Math.min(100, Math.round(pct))), step: String(step || '') };
    if (hint !== undefined) obj.hint = String(hint);
    state.handoffProgress = obj;
  }
  return pushState();
}

/**
 * Ждёт готовности живой страницы Gemini и смонтированной панели для доставки handoff,
 * автоматически переживая повторные редиректы и переподключая CDP.
 */
async function ensureHandoffTargetReady(targetEmail, maxWaitMs) {
  const deadline = Date.now() + (maxWaitMs || 10000);
  const wantLow = String(targetEmail || '').trim().toLowerCase();
  while (Date.now() < deadline) {
    if (!cdp || cdp.closed) {
      await attachImpl().catch(() => false);
      if (!cdp || cdp.closed) {
        await sleep(300);
        continue;
      }
    }
    try {
      const snap = await evaluate(
        '(function(){' +
        'var href=String(location.href||"");' +
        'var ready=document.readyState!=="loading";' +
        'var hasApi=!!(window.__gemSwitcher && typeof window.__gemSwitcher.applyHandoff==="function");' +
        'var em="";' +
        'try{if(window.WIZ_global_data && typeof window.WIZ_global_data.oPEP7c==="string" && window.WIZ_global_data.oPEP7c.indexOf("@")>0) em=window.WIZ_global_data.oPEP7c.trim();}catch(e){}' +
        'if(!em && window.__gemSwitcher && window.__gemSwitcher.detectEmail) em=window.__gemSwitcher.detectEmail()||"";' +
        'return {href:href,ready:ready,hasApi:hasApi,email:em};' +
        '})()',
        3000
      );
      if (snap && isSupportedGeminiUrl(snap.href) && snap.ready) {
        if (wantLow && snap.email && snap.email.toLowerCase() !== wantLow) {
          return { ok: false, wrongAccount: true, actualEmail: snap.email };
        }
        if (!snap.hasApi) {
          await injectPanel(false).catch(() => false);
          const hasApiAfter = await evaluate(
            '!!(window.__gemSwitcher && typeof window.__gemSwitcher.applyHandoff==="function")',
            2000
          ).catch(() => false);
          if (hasApiAfter) return { ok: true, wrongAccount: false, actualEmail: snap.email || '' };
        } else {
          return { ok: true, wrongAccount: false, actualEmail: snap.email || '' };
        }
      } else if (snap && snap.href && !isSupportedGeminiUrl(snap.href)) {
        await attachImpl().catch(() => false);
      }
    } catch (e) {
      if (isTargetNavigatedError(e)) {
        if (isTargetClosedError(e)) closeCdp();
        await attachImpl().catch(() => false);
      }
    }
    await sleep(300);
  }
  return { ok: false, wrongAccount: false, actualEmail: '' };
}

async function tryDeliverPendingHandoff() {
  if (!pendingHandoff || deliveringHandoff) return false;
  if (Date.now() - pendingHandoff.createdAt > 120 * 1000) {
    const expiredHandoff = pendingHandoff;
    pendingHandoff = null;
    const rescued = await rescueHandoffContext(
      expiredHandoff,
      'Истекло время ожидания доставки контекста чата «' + (expiredHandoff.title || 'Чат') + '».'
    );
    if (expiredHandoff.filePath) deleteTmpFileLater(expiredHandoff.filePath, 100);
    state.warn = rescued.message;
    await setProgress(null);
    return false;
  }

  const h = pendingHandoff;
  pendingHandoff = null;
  deliveringHandoff = true;
  const MAX_DELIVER_ATTEMPTS = 3;
  let delivered = false;
  let lastErr = null;
  let wrongAccountEmail = '';

  log('доставляю файл контекста (' + (h.method || 'ai') + ') для чата:', h.title || '(без названия)');
  try {
    for (let attempt = 1; attempt <= MAX_DELIVER_ATTEMPTS; attempt++) {
      try {
        const readyRes = await ensureHandoffTargetReady(h.targetEmail, attempt === 1 ? 8000 : 10000);
        if (readyRes.wrongAccount) {
          wrongAccountEmail = readyRes.actualEmail || '';
          log('доставка контекста отменена: открыт другой аккаунт (' + wrongAccountEmail + ' вместо ' + h.targetEmail + ')');
          break;
        }
        if (!readyRes.ok) {
          if (attempt < MAX_DELIVER_ATTEMPTS) {
            await sleep(400);
            continue;
          }
          break;
        }

        // Гарантируем, что временный файл на диске существует перед прикреплением
        if (h.filePath && !fs.existsSync(h.filePath) && h.fileContent) {
          try {
            fs.mkdirSync(path.dirname(h.filePath), { recursive: true });
            fs.writeFileSync(h.filePath, h.fileContent, 'utf8');
          } catch (e) { /* ignore */ }
        }

        await setProgress(92, 'Прикрепляю файл контекста и промпт…');
        const attached = await attachFileViaCdp(h.filePath);
        if (attached) {
          await sleep(600);
          const okText = await evaluate(
            'window.__gemSwitcher && window.__gemSwitcher.applyHandoff(' +
            JSON.stringify(h.promptText) + ', ' + JSON.stringify(!!h.autoSend) + ', true)',
            10000
          );
          if (okText) {
            deleteTmpFileLater(h.filePath, h.autoSend ? 6000 : 12000);
            const kb = ((h.fileBytes || 0) / 1024).toFixed(1);
            const tag = h.method === 'ai' ? 'AI-бриф' : 'CTX-1';
            state.info = h.autoSend
              ? tag + ' чата «' + (h.title || 'Чат') + '» (' + kb + ' КБ) отправлен; временный файл удалён.'
              : tag + ' чата «' + (h.title || 'Чат') + '» (' + kb + ' КБ) прикреплён с промптом — проверь и жми Enter.';
            delivered = true;
            break;
          }
        }

        // Fallback: файл не удалось прикрепить или вставить короткий промпт — вставляем компактный текст прямо в поле ввода
        const fallbackText = h.fallbackPromptText || h.fileContent || (h.filePath && fs.existsSync(h.filePath)
          ? fs.readFileSync(h.filePath, 'utf8').slice(0, MAX_PROMPT_CHARS)
          : '');
        let insertedInline = false;
        if (fallbackText) {
          await setProgress(95, 'Вставляю контекст текстом в поле ввода…');
          insertedInline = !!(await evaluate(
            'window.__gemSwitcher && window.__gemSwitcher.applyHandoff(' +
            JSON.stringify(fallbackText) + ', ' + JSON.stringify(!!h.autoSend) + ', false)',
            10000
          ));
        }
        if (insertedInline) {
          deleteTmpFileLater(h.filePath, 100);
          state.info = 'Файл прикрепить не удалось — контекст чата «' + (h.title || 'Чат') + '» вставлен текстом в поле ввода.';
          delivered = true;
          break;
        }
        if (attempt < MAX_DELIVER_ATTEMPTS) {
          await sleep(500);
        }
      } catch (e) {
        lastErr = e;
        if (isTargetNavigatedError(e) && attempt < MAX_DELIVER_ATTEMPTS) {
          log('страница Gemini перезагрузилась во время доставки контекста — переподключаюсь (попытка ' + (attempt + 1) + '/' + MAX_DELIVER_ATTEMPTS + ')');
          if (isTargetClosedError(e)) closeCdp();
          await attachImpl().catch(() => false);
          await sleep(450);
          continue;
        }
        log('ошибка доставки handoff (попытка ' + attempt + '/' + MAX_DELIVER_ATTEMPTS + '):', e.message || e);
        if (attempt >= MAX_DELIVER_ATTEMPTS) break;
        await sleep(400);
      }
    }

    if (!delivered) {
      const reasonPrefix = wrongAccountEmail
        ? 'Доставка контекста чата «' + (h.title || 'Чат') + '» отменена: активен аккаунт ' + wrongAccountEmail + ' вместо ' + (h.targetEmail || 'целевого') + '.'
        : 'Не удалось вставить контекст чата «' + (h.title || 'Чат') + '» в поле ввода' + (h.targetEmail ? ' (' + h.targetEmail + ')' : '') + '.';
      const rescued = await rescueHandoffContext(h, reasonPrefix);
      state.warn = rescued.message;
      if (h.filePath) deleteTmpFileLater(h.filePath, 100);
      if (lastErr) {
        log('доставка handoff не удалась (' + (lastErr.message || lastErr) + ') — сработала страховка в Downloads');
      }
    }
    await setProgress(null);
    return delivered;
  } finally {
    deliveringHandoff = false;
    await pushState();
  }
}

// ---------------------------------------------------------------------------
// Переключение аккаунта и перенос чата
// ---------------------------------------------------------------------------
async function openTargetChatIfNeeded(chatSource, chatUrl) {
  if (!cdp || cdp.closed) {
    await attachImpl().catch(() => {});
  }
  if (chatSource === 'sidebar' && chatUrl) {
    const curUrl = String((await evaluate('location.href')) || '');
    if (curUrl !== chatUrl && !curUrl.includes(chatUrl)) {
      log('открываю выбранный чат для выжимки контекста:', chatUrl);
      await cdp.send('Page.navigate', { url: chatUrl });
      await sleep(1800);
      for (let i = 0; i < 14; i++) {
        const cnt = await evaluate('document.querySelectorAll("user-query, model-response, [data-message-author-role]").length');
        if (cnt && cnt > 0) break;
        await sleep(700);
      }
    }
  }
  const hasApi = await evaluate('!!(window.__gemSwitcher && window.__gemSwitcher.extractCurrentChat)');
  if (!hasApi) await injectPanel(false);
}

/**
 * Выполняет 1 попытку автовозврата на исходный чат sourceUrl после случайной смены чата
 * и ждёт совпадения getCurrentChatId() === expectedChatId и стабилизации DOM (до ~6с).
 */
async function returnToSourceChat(sourceUrl, expectedChatId, maxWaitMs) {
  const targetId = normalizeChatId(expectedChatId || sourceUrl);
  if (!sourceUrl || !targetId) return false;
  if (!cdp || cdp.closed) {
    await attachImpl().catch(() => {});
  }
  if (!cdp || cdp.closed) return false;

  log('автовозврат на исходный чат после смены чата:', sourceUrl, '(expected:', targetId + ')');
  try {
    await cdp.send('Page.navigate', { url: sourceUrl });
  } catch (e) {
    log('ошибка Page.navigate при автовозврате:', e.message || e);
    return false;
  }

  const deadline = Date.now() + (typeof maxWaitMs === 'number' && maxWaitMs > 0 ? maxWaitMs : 6000);
  await sleep(600);
  let stableMatches = 0;
  let lastCount = -1;
  while (Date.now() < deadline) {
    if (!cdp || cdp.closed) {
      await attachImpl().catch(() => {});
      if (!cdp || cdp.closed) {
        await sleep(300);
        continue;
      }
    }
    try {
      const snap = await evaluate(
        '(function(){' +
        'var p=String(location.pathname||"");' +
        'var m=p.match(/\\/(?:app|chat|c)\\/([A-Za-z0-9_-]+)/i);' +
        'var id=(window.__gemSwitcher && window.__gemSwitcher.getCurrentChatId) ? window.__gemSwitcher.getCurrentChatId() : (m ? m[1] : "");' +
        'var cnt=document.querySelectorAll("user-query, model-response, [data-message-author-role]").length;' +
        'return { id: id || "", ready: document.readyState !== "loading", cnt: cnt, hasApi: !!(window.__gemSwitcher && window.__gemSwitcher.extractCurrentChat) };' +
        '})()',
        2500
      );
      if (snap && snap.ready && normalizeChatId(snap.id) === targetId) {
        if (!snap.hasApi) {
          await injectPanel(false).catch(() => {});
        }
        if (snap.cnt > 0 && snap.cnt === lastCount) {
          stableMatches++;
          if (stableMatches >= 2) {
            return true;
          }
        } else {
          lastCount = snap.cnt;
          stableMatches = snap.cnt > 0 ? 1 : 0;
        }
      } else {
        stableMatches = 0;
        lastCount = -1;
      }
    } catch (e) { /* страница ещё грузится */ }
    await sleep(350);
  }

  try {
    const finalSnap = await evaluate(
      '(function(){' +
      'var p=String(location.pathname||"");' +
      'var m=p.match(/\\/(?:app|chat|c)\\/([A-Za-z0-9_-]+)/i);' +
      'var id=(window.__gemSwitcher && window.__gemSwitcher.getCurrentChatId) ? window.__gemSwitcher.getCurrentChatId() : (m ? m[1] : "");' +
      'var cnt=document.querySelectorAll("user-query, model-response, [data-message-author-role]").length;' +
      'return { id: id || "", cnt: cnt, hasApi: !!(window.__gemSwitcher && window.__gemSwitcher.extractCurrentChat) };' +
      '})()',
      2000
    );
    if (finalSnap && normalizeChatId(finalSnap.id) === targetId && finalSnap.cnt > 0) {
      if (!finalSnap.hasApi) await injectPanel(false).catch(() => {});
      return true;
    }
  } catch (e) { /* ignore */ }
  return false;
}

async function extractChatFromPage(chatSource, chatUrl, expectedChatId) {
  await openTargetChatIfNeeded(chatSource, chatUrl);
  let targetChatId = normalizeChatId(expectedChatId || (chatSource === 'sidebar' ? chatUrl : '') || '');
  if (!targetChatId) {
    const curId = await evaluate('window.__gemSwitcher && window.__gemSwitcher.getCurrentChatId ? window.__gemSwitcher.getCurrentChatId() : ""').catch(() => '');
    targetChatId = normalizeChatId(curId || '');
  }
  const res = await evaluate(
    'window.__gemSwitcher ? window.__gemSwitcher.extractCurrentChat(0, ' + JSON.stringify(targetChatId) + ') : null',
    90000
  );
  if (res && (res.reason === 'chat_changed' || res.aborted)) {
    return res;
  }
  if (res && res.ok !== false && targetChatId) {
    const actualId = normalizeChatId(res.chatId || res.id || res.url || '');
    if (actualId !== targetChatId) {
      return {
        ok: false,
        aborted: true,
        reason: 'chat_changed',
        expectedChatId: targetChatId,
        actualChatId: actualId,
      };
    }
  }
  return res;
}

/**
 * Ждёт загрузки живого главного окна Gemini после Page.navigate / geminiNative.switchAccount
 * (игнорируя loading.html, /mini, MergeSession/CheckCookie/SetSID/SetOSID, переподключаясь через attachImpl()
 * при ошибках навигации/закрытия таргета) и возвращает фактический email.
 */
async function waitForLoadedAccountEmail(maxWaitMs, expectedEmail, waitForExpectedOnly, opts) {
  const totalMs = typeof maxWaitMs === 'number' && maxWaitMs > 0 ? maxWaitMs : 9000;
  const startedAt = Date.now();
  const deadline = startedAt + totalMs;
  const wantLow = String(expectedEmail || '').trim().toLowerCase();
  const initialDelayMs = opts && typeof opts.initialDelayMs === 'number' ? opts.initialDelayMs : 700;
  const pollMs = opts && typeof opts.pollMs === 'number' ? opts.pollMs : 450;
  let lastSeen = { ready: false, email: '', url: '' };
  if (initialDelayMs > 0) await sleep(initialDelayMs);

  while (Date.now() < deadline) {
    if (!cdp || cdp.closed) {
      await attachImpl().catch(() => false);
      if (!cdp || cdp.closed) {
        await sleep(pollMs);
        continue;
      }
    }
    try {
      const res = await evaluate(
        '(function(){' +
        'var href=String(location.href||"");' +
        'var host=String(location.hostname||"").toLowerCase();' +
        'var p=String(location.pathname||"/");' +
        'var supported=(/^https:\\/\\//i.test(href)) && (host==="gemini.google.com" || host==="business.gemini.google" || /\\.gemini\\.google$/i.test(host)) && !(/^\\/(?:u\\/\\d+\\/|a\\/[^/]+\\/)?mini(?:\\/|$)/i.test(p));' +
        'if(!supported) return {ready:false,wrongTarget:true,email:"",url:href};' +
        'if(document.readyState==="loading") return {ready:false,wrongTarget:false,email:"",url:href};' +
        'var em="";' +
        'try{if(window.WIZ_global_data && typeof window.WIZ_global_data.oPEP7c==="string" && window.WIZ_global_data.oPEP7c.indexOf("@")>0) em=window.WIZ_global_data.oPEP7c.trim();}catch(e){}' +
        'if(!em && window.__gemSwitcher && window.__gemSwitcher.detectEmail) em=window.__gemSwitcher.detectEmail()||"";' +
        'if(!em){' +
        '  var els=document.querySelectorAll(\'a[aria-label*="@"],button[aria-label*="@"],div[role="button"][aria-label*="@"],[data-email],[data-user-email],[data-account-email]\');' +
        '  for(var i=0;i<els.length;i++){' +
        '    if(els[i].closest && els[i].closest("#gem-switcher-host,user-query,model-response,[data-message-author-role]")) continue;' +
        '    var v=els[i].getAttribute("data-email")||els[i].getAttribute("data-user-email")||els[i].getAttribute("data-account-email")||els[i].getAttribute("aria-label")||"";' +
        '    var m=v.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}/);' +
        '    if(m){em=m[0];break;}' +
        '  }' +
        '}' +
        'return {ready:true,wrongTarget:false,complete:document.readyState==="complete",email:em,url:href};' +
        '})()',
        3000
      );
      if (res && res.wrongTarget) {
        // Таргет сейчас на loading.html, /mini или служебном cookie-exchange (MergeSession/CheckCookie/SetSID/SetOSID) —
        // пробуем переподключиться к живому главному окну Gemini.
        await attachImpl().catch(() => false);
      } else if (res && res.email) {
        lastSeen = res;
        if (!waitForExpectedOnly || !wantLow || res.email.toLowerCase() === wantLow) {
          return res;
        }
      } else if (res && res.ready && res.complete && nativeSignInActive && (Date.now() - startedAt) > Math.min(3500, totalMs * 0.4)) {
        // Резервная проверка для Workspace/Business при Native Sign-In, если WIZ_global_data/DOM ещё не отдали email
        const ni = await fetchNativeAccountsInfo().catch(() => null);
        const activeNative = ni && Array.isArray(ni.accounts) ? ni.accounts.find((a) => a && a.isActive && a.email) : null;
        if (activeNative && activeNative.email) {
          const fallbackRes = { ready: true, email: activeNative.email, url: res.url };
          lastSeen = fallbackRes;
          if (!waitForExpectedOnly || !wantLow || activeNative.email.toLowerCase() === wantLow) {
            return fallbackRes;
          }
        }
      }
    } catch (e) {
      // Штатная перезагрузка/навигация таргета (loading.html / обмен кук / -32000) — не падаем, переподключаемся к живому окну
      if (isTargetNavigatedError(e)) {
        if (isTargetClosedError(e)) closeCdp();
        await attachImpl().catch(() => false);
      }
    }
    await sleep(pollMs);
  }
  return lastSeen;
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

  // Проверяем режим Native Sign-In (Gemini Desktop app-1.29+ / argoLib)
  const nativeInfo = await fetchNativeAccountsInfo().catch(() => null);
  let targetNativeId = '';
  if (nativeInfo && nativeInfo.nativeSignInActive) {
    const targetLow = target.email.toLowerCase();
    const matchedNative = (nativeInfo.accounts || []).find((a) => a && a.email && a.email.toLowerCase() === targetLow);
    if (!matchedNative || !matchedNative.id) {
      const accData = loadAccountsRaw();
      if (accData.accounts[targetLow]) {
        accData.accounts[targetLow].sessionExpired = true;
        accData.accounts[targetLow].needsActivation = false;
        accData.accounts[targetLow].nativeId = '';
        accData.accounts[targetLow].sessionExpiredReason = 'not_in_native_accounts';
        writeJson(ACCOUNTS_FILE, accData);
      }
      if (!auto) {
        state.warn = 'Сессия ' + target.email + ' отсутствует в Gemini Desktop — нажмите «Войти» рядом с аккаунтом.';
        await pushState();
      } else {
        log('автопереключение отменено: нет нативной сессии ->', target.email);
      }
      return;
    }
    targetNativeId = matchedNative.id;
    target.nativeId = targetNativeId;
    target.sessionExpired = false;
    target.needsActivation = false;
    target.needsLogin = false;
    const accData = loadAccountsRaw();
    if (accData.accounts[targetLow] && accData.accounts[targetLow].nativeId !== targetNativeId) {
      accData.accounts[targetLow].nativeId = targetNativeId;
      accData.accounts[targetLow].sessionExpired = false;
      accData.accounts[targetLow].needsActivation = false;
      writeJson(ACCOUNTS_FILE, accData);
    }
  } else {
    // Перед переключением сверяем актуальный слот через свежий ListAccounts (если доступен)
    const freshGoogleSessions = await fetchGoogleSessionList().catch(() => null);
    if (freshGoogleSessions && freshGoogleSessions.length > 0) {
      const targetLow = target.email.toLowerCase();
      const activeLow = String(state.active || '').trim().toLowerCase();
      const targetGs = freshGoogleSessions.find((g) => g && g.email && g.email.toLowerCase() === targetLow);
      const activeGs = activeLow
        ? freshGoogleSessions.find((g) => g && g.email && g.email.toLowerCase() === activeLow)
        : null;

      if (!targetGs || !targetGs.validSession) {
        // Честно помечаем сессию как истёкшую и не перезагружаем текущий /u/0/app впустую
        const accData = loadAccountsRaw();
        if (accData.accounts[targetLow]) {
          accData.accounts[targetLow].sessionExpired = true;
          accData.accounts[targetLow].needsActivation = false;
          accData.accounts[targetLow].sessionExpiredReason = targetGs ? 'google_signed_out' : 'not_signed_in';
          writeJson(ACCOUNTS_FILE, accData);
        }
        if (!auto) {
          state.warn = 'Сессия Google для ' + target.email + ' не найдена или истекла — нажмите «Войти» рядом с аккаунтом.';
          await pushState();
        } else {
          log('автопереключение отменено: нет активной Google-сессии ->', target.email);
        }
        return;
      }

      if (Number.isInteger(targetGs.authUser) && targetGs.authUser >= 0 && target.authUser !== targetGs.authUser) {
        log('обновлён слот перед переключением для', target.email + ':', '/u/' + target.authUser, '->', '/u/' + targetGs.authUser);
        target.authUser = targetGs.authUser;
        const accData = loadAccountsRaw();
        if (accData.accounts[targetLow]) {
          accData.accounts[targetLow].authUser = targetGs.authUser;
          writeJson(ACCOUNTS_FILE, accData);
        }
      }

      const activeSlotNow = activeGs && Number.isInteger(activeGs.authUser) ? activeGs.authUser : state.activeAuthUser;
      if (activeLow && activeLow !== targetLow && target.authUser === activeSlotNow) {
        if (!auto) {
          state.warn = 'Слот /u/' + target.authUser + ' совпадает с активным аккаунтом — нажмите «Войти» для ' + target.email + '.';
          await pushState();
        }
        return;
      }
    } else if (state.active && state.active.toLowerCase() !== target.email.toLowerCase() && target.authUser === state.activeAuthUser && target.authUser >= 0) {
      // Защита от коллизии слотов даже когда ListAccounts недоступен
      const activeAccCheck = state.accounts.find((a) => a.email.toLowerCase() === state.active.toLowerCase());
      if (activeAccCheck && !activeAccCheck.sessionExpired && activeAccCheck.authUser === target.authUser) {
        if (!auto) {
          state.warn = 'У аккаунта ' + target.email + ' конфликт слота (/u/' + target.authUser + ') — нажмите «Войти» для повторной привязки.';
          await pushState();
        }
        return;
      }
    }
  }

  const targetIsEnterpriseDirect = /business\.gemini\.google/i.test(String(target.baseUrl || '')) && !!target.workspaceLive;
  if (!targetNativeId && (target.needsLogin || target.sessionExpired || target.needsActivation || (target.authUser < 0 && !targetIsEnterpriseDirect))) {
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
  log((auto ? 'автопереключение -> ' : 'переключение -> ') + target.email + (targetNativeId ? ' (native: ' + targetNativeId + ')' : ' (/u/' + target.authUser + ')'));

  let fakeTicker = null;
  let preparedHandoff = null;
  let pageNavigatedAway = false;
  try {
    const handoffMode = (opts && opts.handoffMode) || settings.handoffMode || 'off';
    const handoffMethod = (opts && opts.handoffMethod) || settings.handoffMethod || 'ai';
    const autoSend = opts && opts.autoSend != null ? !!opts.autoSend : !!settings.handoffAutoSend;

    if (pendingHandoff && pendingHandoff.filePath) deleteTmpFileLater(pendingHandoff.filePath, 100);
    pendingHandoff = null;

    let handoffAbortedByChatChange = false;
    const abortHandoffOnChatChange = (reasonDetail) => {
      handoffAbortedByChatChange = true;
      log('перенос контекста отменён из-за смены чата' + (reasonDetail ? ' (' + reasonDetail + ')' : ''));
      state.warn = 'Перенос контекста отменён: открыт другой чат во время подготовки.';
    };

    if (handoffMode !== 'off') {
      const source = (opts && opts.chatSource) || 'current';
      let title = (opts && opts.chatTitle) || state.currentChatTitle || 'Чат Gemini';
      let fileContent = '';
      let fallbackPromptText = '';
      let usedMethod = handoffMethod;
      let expectedChatId = normalizeChatId(
        (opts && opts.chatId) ||
        (source === 'sidebar' ? (opts && opts.chatUrl) : (opts && opts.sourceUrl)) ||
        ''
      );
      let sourceUrl = (source === 'sidebar' ? (opts && opts.chatUrl) : (opts && opts.sourceUrl)) || '';
      let returnAttempted = false;

      await setProgress(18, source === 'sidebar' ? 'Открываю выбранный чат…' : 'Проверяю текущий чат…');
      await openTargetChatIfNeeded(source, opts && opts.chatUrl);
      let curInfo = await evaluate('window.__gemSwitcher && window.__gemSwitcher.getChatMeta ? window.__gemSwitcher.getChatMeta() : null');
      const curMetaChatId = normalizeChatId((curInfo && (curInfo.id || curInfo.url)) || '');

      if (!expectedChatId) {
        expectedChatId = curMetaChatId;
      }
      if (!sourceUrl && curInfo && curInfo.url) {
        sourceUrl = curInfo.url;
      }

      if (expectedChatId && curMetaChatId && curMetaChatId !== expectedChatId) {
        if (!returnAttempted && sourceUrl) {
          returnAttempted = true;
          await setProgress(24, 'Обнаружена смена чата — возвращаюсь в исходный чат…');
          const returned = await returnToSourceChat(sourceUrl, expectedChatId, 6000);
          if (returned) {
            curInfo = await evaluate('window.__gemSwitcher && window.__gemSwitcher.getChatMeta ? window.__gemSwitcher.getChatMeta() : null');
          } else {
            abortHandoffOnChatChange('initial_return_failed');
          }
        } else {
          abortHandoffOnChatChange('initial_mismatch');
        }
      }

      if (!handoffAbortedByChatChange) {
        const verifiedStartId = normalizeChatId((curInfo && (curInfo.id || curInfo.url)) || '');
        if (expectedChatId && verifiedStartId && verifiedStartId !== expectedChatId) {
          abortHandoffOnChatChange('start_mismatch:' + verifiedStartId + '!=' + expectedChatId);
        } else {
          if (curInfo && curInfo.title) title = curInfo.title;
          if (!sourceUrl && curInfo && curInfo.url) sourceUrl = curInfo.url;
        }
      }

      const hasMsgs = !handoffAbortedByChatChange && !!(curInfo && !curInfo.isEmptyChat && curInfo.msgCount > 0);

      if (!handoffAbortedByChatChange && !hasMsgs) {
        log('текущий чат пуст — пропускаю перенос контекста и сразу переключаю аккаунт');
      }

      // Превентивный пропуск AI-брифа при 0% лимите, активном 429 или баннере/disabled-отправке в DOM
      const activeAcc = state.active
        ? state.accounts.find((a) => a.email.toLowerCase() === state.active.toLowerCase())
        : null;
      const quotaExhausted = !!(activeAcc && (
        isExhaustedActive(activeAcc) ||
        (activeAcc.fiveh && !activeAcc.fiveh.estimated && activeAcc.fiveh.pct != null && activeAcc.fiveh.pct <= 0.01) ||
        (activeAcc.weekly && !activeAcc.weekly.estimated && activeAcc.weekly.pct != null && activeAcc.weekly.pct <= 0.01)
      ));
      const domBlocked = !!(curInfo && (curInfo.limitBanner || curInfo.composerDisabled));

      if (hasMsgs && handoffMethod === 'ai') {
        if (quotaExhausted || domBlocked) {
          log('лимит активного аккаунта исчерпан (' + (quotaExhausted ? 'quota<=1%' : 'dom_limit_or_disabled') + ') — пропускаю AI-выжимку, мгновенно перехожу на локальный CTX-1');
          await setProgress(54, 'Лимит 0% — пропускаю AI-выжимку, собираю CTX-1 локально…');
          usedMethod = 'local';
        } else {
          await setProgress(32, 'Генерирую AI-бриф всего чата (модель Fast)…');
          let fakePct = 36;
          fakeTicker = setInterval(() => {
            if (fakePct < 74) {
              fakePct += 4;
              setProgress(fakePct, 'Gemini делает полную выжимку чата…').catch(() => {});
            }
          }, 1400);

          let aiRes = null;
          try {
            aiRes = await evaluate(
              'window.__gemSwitcher && window.__gemSwitcher.generateAiBrief ? window.__gemSwitcher.generateAiBrief(' +
              JSON.stringify(ctxCompressor.AI_BRIEF_EXTRACT_PROMPT) + ', ' + JSON.stringify(expectedChatId) + ') : null',
              60000
            );
          } catch (aiErr) {
            const errMsg = String(aiErr && aiErr.message || aiErr);
            if (isTargetNavigatedError(aiErr)) {
              pageNavigatedAway = true;
              log('окно Gemini перегрузилось во время AI-брифа (' + errMsg + ') — отменяю сбор контекста');
            } else {
              log('исключение AI-брифа (' + errMsg + ') — гарантированный откат на локальный CTX-1');
            }
            aiRes = { ok: false, reason: errMsg };
          } finally {
            if (fakeTicker) { clearInterval(fakeTicker); fakeTicker = null; }
          }

          if (aiRes && aiRes.reason === 'chat_changed') {
            if (!returnAttempted && sourceUrl && expectedChatId) {
              returnAttempted = true;
              await setProgress(52, 'Обнаружена смена чата — возвращаюсь в исходный чат…');
              const returned = await returnToSourceChat(sourceUrl, expectedChatId, 6000);
              if (!returned) {
                abortHandoffOnChatChange('ai_brief_return_failed');
              } else {
                await setProgress(58, 'Проверяю готовый AI-бриф исходного чата…');
                let recoveredAi = null;
                try {
                  recoveredAi = await evaluate(
                    'window.__gemSwitcher && window.__gemSwitcher.collectExistingAiBrief ? window.__gemSwitcher.collectExistingAiBrief(' +
                    JSON.stringify(expectedChatId) + ', 12000) : null',
                    18000
                  );
                } catch (recErr) {
                  log('ошибка добора AI-брифа после автовозврата:', recErr.message || recErr);
                }
                const recId = normalizeChatId((recoveredAi && recoveredAi.chatId) || '');
                if (recoveredAi && recoveredAi.reason === 'chat_changed') {
                  abortHandoffOnChatChange('ai_brief_second_chat_changed');
                } else if (recoveredAi && recoveredAi.ok && recoveredAi.briefText && (!expectedChatId || !recId || recId === expectedChatId)) {
                  log('AI-бриф исходного чата успешно забран после автовозврата');
                  fileContent = ctxCompressor.wrapAiBriefFile(title, recoveredAi.briefText);
                  fallbackPromptText = (ctxCompressor.buildShortFilePrompt(title) + '\n\n' + fileContent).slice(0, MAX_PROMPT_CHARS);
                  usedMethod = 'ai';
                } else {
                  log('AI-бриф в исходном чате не готов после автовозврата (' + (recoveredAi && recoveredAi.reason || 'not_ready') + ') — выгружаю исходный чат в CTX-1');
                  await setProgress(62, 'Собираю исходный чат локально (CTX-1)…');
                  usedMethod = 'local';
                }
              }
            } else {
              abortHandoffOnChatChange('ai_brief_chat_changed_no_source');
            }
          } else if (aiRes && aiRes.ok && aiRes.briefText) {
            const aiChatId = normalizeChatId(aiRes.chatId || '');
            if (expectedChatId && aiChatId && aiChatId !== expectedChatId) {
              abortHandoffOnChatChange('ai_brief_chatid_mismatch:' + aiChatId + '!=' + expectedChatId);
            } else {
              fileContent = ctxCompressor.wrapAiBriefFile(title, aiRes.briefText);
              fallbackPromptText = (ctxCompressor.buildShortFilePrompt(title) + '\n\n' + fileContent).slice(0, MAX_PROMPT_CHARS);
              usedMethod = 'ai';
            }
          } else if (!pageNavigatedAway && (!aiRes || aiRes.reason !== 'empty_chat')) {
            log('AI-бриф не удался (' + (aiRes && aiRes.reason || 'unknown') + '), откат на локальный CTX-1');
            await setProgress(62, 'AI-бриф недоступен — выгружаю локально (CTX-1)…');
            usedMethod = 'local';
          }
        }
      }

      if (hasMsgs && !fileContent && !pageNavigatedAway && !handoffAbortedByChatChange) {
        const tryLocalExtract = async () => {
          return await evaluate(
            'window.__gemSwitcher ? window.__gemSwitcher.extractCurrentChat(0, ' + JSON.stringify(expectedChatId) + ') : null',
            90000
          );
        };
        await setProgress(66, 'Собираю весь чат локально (CTX-1)…');
        try {
          let extracted = await tryLocalExtract();
          if (extracted && (extracted.reason === 'chat_changed' || extracted.aborted)) {
            if (!returnAttempted && sourceUrl && expectedChatId) {
              returnAttempted = true;
              await setProgress(68, 'Обнаружена смена чата — возвращаюсь в исходный чат…');
              const returned = await returnToSourceChat(sourceUrl, expectedChatId, 6000);
              if (!returned) {
                abortHandoffOnChatChange('extract_return_failed');
                extracted = null;
              } else {
                await setProgress(72, 'Повторно собираю исходный чат (CTX-1)…');
                extracted = await tryLocalExtract();
                if (extracted && (extracted.reason === 'chat_changed' || extracted.aborted)) {
                  abortHandoffOnChatChange('extract_second_chat_changed');
                  extracted = null;
                }
              }
            } else {
              abortHandoffOnChatChange('extract_chat_changed_repeat_or_no_source');
              extracted = null;
            }
          }

          if (!handoffAbortedByChatChange && extracted && extracted.ok !== false && !extracted.aborted && Array.isArray(extracted.messages) && extracted.messages.length > 0) {
            const extractedChatId = normalizeChatId(extracted.chatId || extracted.id || extracted.url || '');
            if (expectedChatId && extractedChatId !== expectedChatId) {
              abortHandoffOnChatChange('extract_chatid_mismatch:' + extractedChatId + '!=' + expectedChatId);
            } else {
              title = extracted.title || title;
              fileContent = ctxCompressor.buildCompressedContextFile(title, extracted.messages, 0).content;
              fallbackPromptText = buildContextPrompt(title, extracted.messages, 0);
              usedMethod = 'local';
            }
          }
        } catch (extErr) {
          const extMsg = String(extErr && extErr.message || extErr);
          if (isTargetNavigatedError(extErr)) {
            pageNavigatedAway = true;
          }
          log('ошибка локального сбора CTX-1:', extMsg);
        }
      }

      if (fileContent && !handoffAbortedByChatChange) {
        await setProgress(80, 'Сохраняю временный файл контекста…');
        fs.mkdirSync(HANDOFF_TMP_DIR, { recursive: true });
        const tmpName = 'ctx_' + sanitizeSlug(title).slice(0, 32) + '.md';
        const tmpPath = path.join(HANDOFF_TMP_DIR, tmpName);
        fs.writeFileSync(tmpPath, fileContent, 'utf8');
        preparedHandoff = {
          method: usedMethod,
          targetEmail: target.email,
          filePath: tmpPath,
          fileContent,
          fileBytes: Buffer.byteLength(fileContent, 'utf8'),
          promptText: ctxCompressor.buildShortFilePrompt(title),
          fallbackPromptText: fallbackPromptText || fileContent.slice(0, MAX_PROMPT_CHARS),
          autoSend,
          title,
          createdAt: Date.now(),
        };
      }
    }

    if (pageNavigatedAway) {
      log('переключение отменено: страница Gemini была переключена или перезагружена пользователем во время подготовки');
      if (preparedHandoff && preparedHandoff.filePath) deleteTmpFileLater(preparedHandoff.filePath, 100);
      preparedHandoff = null;
      await setProgress(null);
      return;
    }

    await setProgress(88, 'Переключаю на ' + target.email + '…');
    let loaded = null;
    if (targetNativeId) {
      if (!cdp || cdp.closed) await attachImpl().catch(() => false);
      let swNavigatedImmediately = false;
      let swOk = false;
      try {
        swOk = await evaluate(
          'window.geminiNative && window.geminiNative.switchAccount ? window.geminiNative.switchAccount(' +
          JSON.stringify(targetNativeId) + ') : false',
          10000
        );
      } catch (swErr) {
        if (isTargetNavigatedError(swErr)) {
          // Штатный сценарий Native Sign-In: Electron мгновенно перезагружает WebContents (loading.html)
          // до резолва промиса switchAccount — не падаем, переподключаемся и ждём новый аккаунт.
          swNavigatedImmediately = true;
          log('нативное переключение инициировало перезагрузку WebContents (' + (swErr.message || swErr) + ') — ожидаю загрузку ' + target.email);
          closeCdp();
        } else {
          throw swErr;
        }
      }
      if (!swOk && !swNavigatedImmediately) {
        throw new Error('Gemini Desktop отклонил нативное переключение на ' + target.email);
      }
      lastSwitchAt = Date.now();
      if (!swNavigatedImmediately) {
        log('нативное переключение выполнено:', target.email, '(' + targetNativeId + ')');
      }
      await setProgress(90, 'Ожидаю загрузку ' + target.email + '…');
      loaded = await waitForLoadedAccountEmail(25000, target.email, true);
    } else {
      const targetUrl = buildAccountTargetUrl(target);
      try {
        if (!cdp || cdp.closed) await attachImpl().catch(() => false);
        await cdp.send('Page.navigate', { url: targetUrl });
      } catch (navErr) {
        if (isTargetNavigatedError(navErr)) {
          log('Page.navigate инициировал перезагрузку таргета — ожидаю загрузку ' + target.email);
          closeCdp();
        } else {
          throw navErr;
        }
      }
      lastSwitchAt = Date.now();
      log('переход выполнен:', targetUrl);
      await setProgress(90, 'Ожидаю загрузку ' + target.email + '…');
      loaded = await waitForLoadedAccountEmail(12000, target.email, false);
    }

    // Дополнительная сверка для Native Sign-In, если WIZ/DOM не успели отдать email
    if ((!loaded || !loaded.email) && targetNativeId) {
      if (!cdp || cdp.closed) await attachImpl().catch(() => false);
      const curUrlCheck = await evaluate('String(location.href || "")', 2500).catch(() => '');
      if (isSupportedGeminiUrl(curUrlCheck)) {
        const niCheck = await fetchNativeAccountsInfo().catch(() => null);
        const activeN = niCheck && Array.isArray(niCheck.accounts) ? niCheck.accounts.find((a) => a && a.isActive && a.email) : null;
        if (activeN && activeN.email) {
          loaded = { ready: true, email: activeN.email, url: curUrlCheck };
        }
      }
    }

    const loadedLow = loaded && loaded.email ? loaded.email.toLowerCase() : '';
    const targetLow = target.email.toLowerCase();

    // Проверяем фактически загруженный email после навигации ДО публикации pendingHandoff
    // (исключает гонку доставки контекста в старый аккаунт при сбросе multi-login на /u/0)
    if (loadedLow && loadedLow !== targetLow) {
      log('ПРЕДУПРЕЖДЕНИЕ: вместо', target.email, 'загрузился', loaded.email, targetNativeId ? '(таймаут нативного обмена кук)' : '(сброс multi-login / MergeSession)');
      state.active = loaded.email;
      const baseWarn = targetNativeId
        ? 'Ожидание переключения на ' + target.email + ' заняло слишком много времени (сейчас ' + loaded.email + ') — проверьте окно Gemini или повторите попытку.'
        : 'Не удалось переключиться на ' + target.email + ': Gemini вернул аккаунт ' + loaded.email + ' (возможно, сброс multi-login — нажмите «Войти»).';
      if (preparedHandoff) {
        const rescued = await rescueHandoffContext(preparedHandoff, baseWarn);
        state.warn = rescued.message;
        if (preparedHandoff.filePath) deleteTmpFileLater(preparedHandoff.filePath, 100);
        preparedHandoff = null;
      } else {
        state.warn = baseWarn;
      }
      await setProgress(null);
    } else if (!loadedLow && preparedHandoff) {
      log('ПРЕДУПРЕЖДЕНИЕ: не удалось подтвердить загруженный аккаунт ' + target.email + ' после переключения — сохраняю контекст в Downloads');
      const rescued = await rescueHandoffContext(
        preparedHandoff,
        'Не удалось дождаться подтверждения аккаунта ' + target.email + ' после перезагрузки окна.'
      );
      state.warn = rescued.message;
      if (preparedHandoff.filePath) deleteTmpFileLater(preparedHandoff.filePath, 100);
      preparedHandoff = null;
      await setProgress(null);
    } else {
      state.active = target.email;
      state.activeAuthUser = targetNativeId ? 0 : (target.authUser >= 0 ? target.authUser : state.activeAuthUser);
      if (preparedHandoff) {
        pendingHandoff = preparedHandoff;
        preparedHandoff = null;
        await tryDeliverPendingHandoff();
      } else {
        await setProgress(null);
      }
    }
  } catch (e) {
    if (fakeTicker) { clearInterval(fakeTicker); fakeTicker = null; }
    const humanErr = formatHumanError(e);
    if (preparedHandoff) {
      const rescued = await rescueHandoffContext(
        preparedHandoff,
        'Переключение прервалось (' + humanErr + ').'
      );
      if (preparedHandoff.filePath) deleteTmpFileLater(preparedHandoff.filePath, 100);
      preparedHandoff = null;
      state.warn = rescued.message;
      state.error = '';
    } else {
      state.error = 'Ошибка переключения: ' + humanErr;
    }
    await setProgress(null);
    log('ошибка switch:', e.message || e);
  } finally {
    if (fakeTicker) { clearInterval(fakeTicker); fakeTicker = null; }
    state.switching = null;
    state.autoSwitching = '';
    busy = false;
    await pushState();
  }
}

function isExhaustedActive(a, now) {
  if (!a || !a.exhaustedUntil) return false;
  const t = Date.parse(a.exhaustedUntil);
  return isFinite(t) && t > (now || Date.now());
}

function quotaScore(a) {
  if (!a || isExhaustedActive(a)) return 0;
  if (a.isWorkspace && a.estimated && a.weekly && a.weekly.pct != null) {
    return a.weekly.pct;
  }
  const f = a.fiveh && a.fiveh.pct != null ? a.fiveh.pct : 0;
  const w = a.weekly && a.weekly.pct != null ? a.weekly.pct : 0;
  return Math.min(f, w);
}

function isAutoCandidateEligible(a) {
  if (!a || !state.active || a.email.toLowerCase() === state.active.toLowerCase()) return false;
  if (a.needsLogin || a.sessionExpired || a.needsActivation) return false;
  if (isExhaustedActive(a)) return false;
  const hasTransport =
    (nativeSignInActive && !!a.nativeId) ||
    (!nativeSignInActive && Number.isInteger(a.authUser) && a.authUser >= 0) ||
    (/business\.gemini\.google/i.test(String(a.baseUrl || '')) && !!a.workspaceLive);
  if (!hasTransport) return false;
  if (a.isWorkspace && a.estimated) {
    return true;
  }
  if (a.fiveh && !a.fiveh.estimated && a.fiveh.pct != null && a.weekly && !a.weekly.estimated && a.weekly.pct != null) {
    return a.fiveh.pct > AUTO_CANDIDATE_MIN && a.weekly.pct > AUTO_CANDIDATE_MIN;
  }
  if (a.isWorkspace) return true;
  return false;
}

function compareAutoCandidates(a, b) {
  const diff = quotaScore(b) - quotaScore(a);
  if (Math.abs(diff) > 0.0001) return diff;
  if (a.isWorkspace && b.isWorkspace) {
    const sa = (a.estMeta && a.estMeta.stats) || {};
    const sb = (b.estMeta && b.estMeta.stats) || {};
    if ((sa.calls5h || 0) !== (sb.calls5h || 0)) return (sa.calls5h || 0) - (sb.calls5h || 0);
    if ((sa.callsWeek || 0) !== (sb.callsWeek || 0)) return (sa.callsWeek || 0) - (sb.callsWeek || 0);
  }
  return 0;
}

/** Автопереключение 1 в 1 с Antigravity: 5ч <= 10%, нед <= 1% (official) или 429, с резервом на живой Workspace/Enterprise. */
async function maybeAutoSwitch() {
  if (busy || !settings.autoSwitch || !state.active) return;
  if (Date.now() - lastSwitchAt < AUTO_COOLDOWN_MS) return;

  rebuildState();
  const active = state.accounts.find((a) => a.email.toLowerCase() === state.active.toLowerCase());
  if (!active) return;

  // Расчётные % (estimated: true) не дёргают Workspace преждевременно — только официальные % или реальный 429
  const fivehLow = active.fiveh && !active.fiveh.estimated && active.fiveh.pct != null && active.fiveh.pct <= AUTO_THRESHOLD_5H;
  const weekLow = active.weekly && !active.weekly.estimated && active.weekly.pct != null && active.weekly.pct <= AUTO_THRESHOLD_WEEK;
  const activeExhausted = isExhaustedActive(active);
  if (!fivehLow && !weekLow && !activeExhausted) {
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

  const candidates = state.accounts.filter(isAutoCandidateEligible);
  candidates.sort(compareAutoCandidates);

  if (!candidates.length) {
    state.pendingSwitch = null;
    if (!state.warn) {
      state.warn = 'Лимит на исходе, но запасного аккаунта с достаточным остатком нет.';
      await pushState();
    }
    return;
  }

  const target = candidates[0];
  const reason = activeExhausted
    ? ('лимит 429' + (active.exhaustedReason ? ' · ' + active.exhaustedReason.slice(0, 36) : ''))
    : (weekLow
      ? 'нед ' + ((active.weekly.pct || 0) * 100).toFixed(1) + '%'
      : '5ч ' + ((active.fiveh.pct || 0) * 100).toFixed(1) + '%');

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

  if (msg.cmd === 'ping') {
    if (cdp && !cdp.closed) {
      evaluate('window.__gemSwitcher && window.__gemSwitcher.pong && window.__gemSwitcher.pong()', 2000).catch(() => {});
    }
    return;
  }

  if (msg.cmd === 'hello') {
    lastPageInfoSig = '';
    await pushState();
    refreshQuotasFromPage();
  } else if (msg.cmd === 'pageInfo') {
    let accountChanged = false;
    let triggerSlotResolve = false;
    if (msg.email && isSupportedGeminiUrl(msg.url)) {
      const authUser = Number.isInteger(msg.authUser) ? msg.authUser : -1;
      const cleanEmail = String(msg.email).trim();
      state.active = cleanEmail;
      if (authUser >= 0) state.activeAuthUser = authUser;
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
      const saveRes = saveAccountEntry(state.active, authUser, '', shouldUnhide, {
        hasExplicitSlot: msg.hasExplicitSlot === true,
        fromPageInfo: true,
        confirmedByWiz: msg.fromWiz === true,
        url: msg.url || '',
        workspaceDomain: msg.workspaceDomain || '',
        workspacePlan: msg.workspacePlan || '',
      });
      accountChanged = !!(saveRes && saveRes.changed);
      triggerSlotResolve = !!(saveRes && saveRes.needsSlotResolve);
    } else if (Number.isInteger(msg.authUser) && msg.authUser >= 0) {
      state.activeAuthUser = msg.authUser;
    }
    if (msg.activeModel != null) state.activeModel = String(msg.activeModel);
    if (msg.currentChatId != null) state.currentChatId = String(msg.currentChatId);
    if (msg.currentChatTitle != null) state.currentChatTitle = String(msg.currentChatTitle);
    if (Array.isArray(msg.sidebarChats)) state.sidebarChats = msg.sidebarChats.slice(0, 40);

    // Дедупликация pushState: перерисовываем UI только если данные реально изменились
    const sidebarSig = (state.sidebarChats || []).map((c) => (c.id || '') + ':' + (c.title || '')).join('|');
    const nextSig = [
      state.active,
      state.activeAuthUser,
      state.currentChatId,
      state.currentChatTitle,
      state.activeModel,
      sidebarSig,
    ].join('\x1f');
    if (accountChanged || nextSig !== lastPageInfoSig) {
      lastPageInfoSig = nextSig;
      await pushState();
    }
    if (triggerSlotResolve && !refreshingQuotas && (Date.now() - lastSlotResolveAt >= 30000)) {
      lastSlotResolveAt = Date.now();
      refreshQuotasFromPage();
    }
  } else if (msg.cmd === 'exportProgress') {
    if (busy) {
      const cnt = Number(msg.count) || 0;
      const pct = Math.min(62, 22 + Math.round(cnt * 0.4));
      await setProgress(pct, 'Загружаю историю чата (' + cnt + ' сообщ.)…');
    }
  } else if (msg.cmd === 'addCurrent') {
    if (!msg.email) {
      state.error = 'Не удалось определить email текущего аккаунта.';
    } else {
      saveAccountEntry(msg.email, Number.isInteger(msg.authUser) ? msg.authUser : state.activeAuthUser, '', true, {
        confirmedByWiz: true,
      });
      state.active = String(msg.email).trim();
      state.info = 'Аккаунт ' + state.active + ' добавлен.';
      state.error = '';
    }
    await pushState();
    refreshQuotasFromPage();
  } else if (msg.cmd === 'addGoogleAccount') {
    if (busy) {
      state.warn = 'Дождитесь завершения текущей операции переключения или экспорта.';
      await pushState();
      return;
    }
    const cleanEmail = msg.email ? String(msg.email).trim() : '';
    state.error = '';
    state.warn = '';
    state.info = 'Открываю вход в Google' + (cleanEmail ? ' (' + cleanEmail + ')' : '') + '…';
    await pushState();
    try {
      const nativeInfo = await fetchNativeAccountsInfo();
      if (nativeInfo && nativeInfo.nativeSignInActive) {
        const existingNative = cleanEmail
          ? (nativeInfo.accounts || []).find((a) => a && a.email && a.email.toLowerCase() === cleanEmail.toLowerCase())
          : null;
        if (existingNative && existingNative.id && !existingNative.isActive) {
          // Аккаунт уже авторизован в нативном argoLib — восстанавливаем его и переключаемся
          saveAccountEntry(existingNative.email, -1, '', true, {
            nativeId: existingNative.id,
            confirmedByWiz: true,
          });
          log('аккаунт уже сохранён в Gemini Desktop (' + existingNative.id + ') — переключаю:', existingNative.email);
          state.info = 'Аккаунт ' + existingNative.email + ' уже авторизован в Gemini Desktop — переключаю…';
          await pushState();
          await doSwitch({ email: existingNative.email, handoffMode: 'off' }, false);
          return;
        }

        // Запускаем официальный нативный OAuth-вход Gemini Desktop (поддерживает и consumer, и Workspace/Enterprise)
        pendingLogin = {
          email: cleanEmail,
          expectedSlot: -1,
          nativeMode: true,
          knownEmails: new Set(Object.keys(loadAccountsRaw().accounts)),
          knownNativeIds: new Set((nativeInfo.accounts || []).map((a) => a.id)),
          triedSlots: {},
          startedAt: Date.now(),
        };
        dismissedBootstrapSlots.clear();
        const ok = !!(await evaluate(
          'window.geminiNative && typeof window.geminiNative.addAccount === "function" ? window.geminiNative.addAccount() : false',
          10000
        ));
        log('нативный вход в Google-аккаунт (geminiNative.addAccount):', cleanEmail || '(новый)', '-> ok=' + ok);
        if (ok) {
          state.info = 'Окно входа Google открыто в браузере' +
            (cleanEmail ? ' — выберите или введите ' + cleanEmail : '') +
            '. После входа аккаунт подключится автоматически.';
        } else {
          pendingLogin = null;
          state.info = '';
          state.error = 'Gemini Desktop отклонил открытие входа Google (возможно, вкладка входа уже открыта в браузере — завершите или закройте её).';
        }
        await pushState();
        return;
      }

      // Классический режим multi-login (без Native Sign-In)
      const nextSlot = computeNextSlot();
      pendingLogin = {
        email: cleanEmail,
        expectedSlot: nextSlot,
        nativeMode: false,
        knownEmails: new Set(Object.keys(loadAccountsRaw().accounts)),
        triedSlots: {},
        startedAt: Date.now(),
      };
      dismissedBootstrapSlots.clear();
      const continueUrl = 'https://gemini.google.com/u/' + nextSlot + '/app';
      const hint = cleanEmail
        ? '&Email=' + encodeURIComponent(cleanEmail) + '&login_hint=' + encodeURIComponent(cleanEmail)
        : '';
      const loginUrl = 'https://accounts.google.com/AddSession?continue=' + encodeURIComponent(continueUrl) + hint;
      log('вход в Google-аккаунт:', cleanEmail || '(новый)', '-> continue', continueUrl);
      const navRes = await cdp.send('Page.navigate', { url: loginUrl });
      if (navRes && navRes.errorText) {
        pendingLogin = null;
        state.info = '';
        state.error = 'Не удалось открыть страницу входа Google: ' + navRes.errorText;
        await pushState();
        return;
      }
      // Проверяем через 2.5с, не перехватила ли оболочка Electron навигацию без перехода на accounts.google.com
      setTimeout(async () => {
        if (!pendingLogin || pendingLogin.nativeMode || !cdp || cdp.closed) return;
        try {
          const curHref = String((await evaluate('location.href', 2500)) || '');
          if (isSupportedGeminiUrl(curHref)) {
            state.info = '';
            state.warn = 'Gemini Desktop заблокировал переход на страницу входа — попробуйте добавить аккаунт через меню профиля в верхнем углу окна.';
            await pushState();
          }
        } catch (e) { /* страница ушла на accounts.google.com — всё ок */ }
      }, 2500);
    } catch (e) {
      pendingLogin = null;
      state.info = '';
      state.error = 'Не удалось открыть страницу входа Google: ' + formatHumanError(e);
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
  } else if (msg.cmd === 'exportChat' || msg.cmd === 'copyChatMd') {
    if (busy) {
      state.warn = 'Дождитесь завершения текущей операции переключения или экспорта.';
      await pushState();
      return;
    }
    const isCopy = msg.cmd === 'copyChatMd';
    busy = true;
    state.error = '';
    state.warn = '';
    state.info = '';
    try {
      const chatSource = msg.chatSource || 'current';
      const sourceUrl = chatSource === 'sidebar' ? (msg.chatUrl || '') : (msg.sourceUrl || '');
      let expectedChatId = normalizeChatId(msg.chatId || sourceUrl || '');
      if (!expectedChatId && chatSource === 'current') {
        const curId = await evaluate('window.__gemSwitcher && window.__gemSwitcher.getCurrentChatId ? window.__gemSwitcher.getCurrentChatId() : ""').catch(() => '');
        expectedChatId = normalizeChatId(curId || state.currentChatId || '');
      }
      await setProgress(18, isCopy ? 'Собираю чат для копирования…' : 'Собираю чат для скачивания…');
      const extracted = await extractChatFromPage(chatSource, msg.chatUrl, expectedChatId);
      const actualExtractedId = normalizeChatId((extracted && (extracted.chatId || extracted.id || extracted.url)) || '');
      if (
        (extracted && (extracted.reason === 'chat_changed' || extracted.aborted)) ||
        (expectedChatId && extracted && actualExtractedId !== expectedChatId)
      ) {
        log('выгрузка чата отменена из-за смены чата (expected:', expectedChatId || '-', 'actual:', (extracted && extracted.actualChatId) || actualExtractedId || '-', ')');
        state.warn = 'Выгрузка отменена: вы переключились на другой чат во время скролла.';
      } else if (!extracted || !extracted.messages || !extracted.messages.length) {
        state.warn = 'В выбранном чате нет сообщений для выгрузки.';
      } else {
        const md = formatChatAsMarkdown(state.active, extracted.title, extracted.url, extracted.messages);
        if (isCopy) {
          await setProgress(82, 'Копирую Markdown в буфер обмена…', '');
          let okClip = await copyTextToClipboard(md);
          if (!okClip) {
            // Браузерный fallback (navigator.clipboard / execCommand('copy')), если PowerShell ограничен политиками
            okClip = !!(await evaluate(
              'window.__gemSwitcher && window.__gemSwitcher.copyToClipboard ? window.__gemSwitcher.copyToClipboard(' +
              JSON.stringify(md) + ') : false',
              5000
            ).catch(() => false));
          }
          if (okClip) {
            state.info = 'Чат «' + (extracted.title || 'Чат') + '» (' + extracted.messages.length + ' сообщ.) скопирован в буфер обмена (Markdown).';
            log('чат скопирован в буфер обмена:', extracted.title || 'Чат', '(' + extracted.messages.length + ' сообщ.)');
          } else {
            const fallbackPath = saveChatFallbackToDownloads(sanitizeSlug(extracted.title || 'gemini_chat') + '.md', md);
            state.info = 'Не удалось скопировать в буфер — файл сохранён в: ' + fallbackPath;
          }
        } else {
          await setProgress(70, 'Выберите папку для сохранения файла…', '');
          const defaultName = sanitizeSlug(extracted.title || 'gemini_chat') + '.md';
          const pick = await pickSaveFilePath(defaultName);
          if (!pick.ok) {
            // Авто-fallback в Downloads\Gemini Chats\ при ошибке/таймауте диалога
            const fallbackPath = saveChatFallbackToDownloads(defaultName, md);
            state.info = 'Диалог не открылся — чат автоматически сохранён в: ' + fallbackPath;
            log('чат сохранён через авто-fallback:', fallbackPath);
          } else if (pick.path) {
            fs.writeFileSync(pick.path, md, 'utf8');
            state.info = 'Чат «' + (extracted.title || 'Чат') + '» сохранён: ' + path.basename(pick.path);
            log('чат сохранён в файл:', pick.path);
          }
        }
      }
    } catch (e) {
      state.error = 'Не удалось выгрузить чат: ' + formatHumanError(e);
      log('ошибка выгрузки чата:', e.message);
    } finally {
      state.handoffProgress = null;
      busy = false;
      await pushState();
    }
  } else if (msg.cmd === 'saveUiPrefs' && msg.prefs && typeof msg.prefs === 'object') {
    state.uiPrefs = store.saveGeminiUiPrefs(msg.prefs);
    if (msg.prefs.handoff && typeof msg.prefs.handoff === 'object') {
      const hp = {};
      if (Object.prototype.hasOwnProperty.call(msg.prefs.handoff, 'mode')) hp.handoffMode = state.uiPrefs.handoff.mode;
      if (Object.prototype.hasOwnProperty.call(msg.prefs.handoff, 'method')) hp.handoffMethod = state.uiPrefs.handoff.method;
      if (Object.prototype.hasOwnProperty.call(msg.prefs.handoff, 'autoSend')) hp.handoffAutoSend = !!state.uiPrefs.handoff.autoSend;
      if (Object.keys(hp).length) saveSettings(hp);
    }
  } else if (msg.cmd === 'workspacePromptSent') {
    const email = String(msg.email || state.active || '').trim();
    if (!email) return;
    const low = email.toLowerCase();
    const accData = loadAccountsRaw();
    const entry = accData.accounts[low];
    const isWs = isWorkspaceEmail(low) || !!(entry && entry.isWorkspace);
    if (!isWs) return;
    const ledger = loadGemWsLedger();
    const res = estimator.recordGeminiPrompt(ledger, {
      eventId: msg.eventId || '',
      ts: typeof msg.ts === 'number' ? msg.ts : Date.now(),
      email,
      model: msg.model || state.activeModel || '',
      promptText: msg.promptText || '',
      promptChars: msg.promptChars,
      responseChars: msg.responseChars,
      isService: !!msg.isService,
      source: msg.source || '',
    });
    if (res && !res.ignoredService && (res.recorded || res.duplicate)) {
      saveGemWsLedger();
      await pushState();
    }
  } else if (msg.cmd === 'workspacePromptResponse') {
    const email = String(msg.email || state.active || '').trim();
    if (!email) return;
    const low = email.toLowerCase();
    const accData = loadAccountsRaw();
    const entry = accData.accounts[low];
    const isWs = isWorkspaceEmail(low) || !!(entry && entry.isWorkspace);
    if (!isWs) return;
    const ledger = loadGemWsLedger();
    if (estimator.updateGeminiPromptResponse(ledger, {
      eventId: msg.eventId || '',
      email,
      responseChars: msg.responseChars,
    })) {
      saveGemWsLedger();
      await pushState();
    }
  } else if (msg.cmd === 'workspaceLimitHit') {
    const email = String(msg.email || state.active || '').trim();
    if (!email) return;
    const src = String(msg.source || 'dom');
    const sinceSwitch = lastSwitchAt ? (Date.now() - lastSwitchAt) : Infinity;
    if (src === 'dom' && sinceSwitch < 15000) return;
    if (src === 'network' && sinceSwitch < 3000) return;
    const low = email.toLowerCase();
    const accData = loadAccountsRaw();
    const entry = accData.accounts[low] || { email };
    const isWs = isWorkspaceEmail(low) || !!entry.isWorkspace;
    if (!isWs) return;
    const agCache = readJson(store.AG_CACHE_FILE, { accounts: {} });
    const isEnt = resolveAccountIsEnterprise(entry, low, (agCache && agCache.accounts) || {});
    const ledger = loadGemWsLedger();
    const hit = estimator.recordLimitHit(ledger, email, {
      reset: msg.reset || '',
      reason: msg.reason || 'HTTP 429',
      text: msg.text || msg.reason || '',
      isEnterprise: isEnt,
      baseUrl: entry.baseUrl || '',
    });
    if (hit) {
      saveGemWsLedger();
      log('лимит Workspace 429 для', email, '(' + (hit.exhaustedReason || '429') + ', source=' + src + ') до', hit.exhaustedUntil);
      await pushState();
      await maybeAutoSwitch();
    }
  } else if (msg.cmd === 'clearExhausted') {
    const targetEmail = String(msg.email || state.active || '').trim();
    if (!targetEmail) return;
    const ledger = loadGemWsLedger();
    if (estimator.resetLimit(ledger, targetEmail)) {
      saveGemWsLedger();
      if (autoSwitchDismissedFor && autoSwitchDismissedFor.toLowerCase() === targetEmail.toLowerCase()) {
        autoSwitchDismissedFor = '';
      }
      if (state.pendingSwitch && state.active && state.active.toLowerCase() === targetEmail.toLowerCase()) {
        state.pendingSwitch = null;
        state.warn = '';
      }
      log('статус лимита Workspace сброшен вручную для', targetEmail);
      await pushState();
    }
  } else if (msg.cmd === 'updateSettings' && msg.settings) {
    saveSettings(msg.settings);
    await pushState();
  } else if (msg.cmd === 'clearInfo') {
    state.info = '';
    state.warn = '';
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
    updateGeminiStatus('stopped', '', '');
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
        updateGeminiStatus('no_target', 'CDP открыт, ожидаю главное окно Gemini…', '');
        lastDiagKey = '';
      } else if (res && res.patchLocked) {
        updateGeminiStatus('nocdp', 'файлы Gemini заблокированы (' + (res.error || 'EBUSY') + ')', '');
        logDiag('patch_locked_restart', 'перезапуск/патч отложен: ' + (res.error || 'файлы заблокированы'));
      } else {
        updateGeminiStatus('nocdp', (res && res.timeout) ? ('таймаут открытия порта CDP ' + settings.cdpPort) : reason, '');
        logDiag('auto_restart_fail:' + proc.mainPid, 'после перезапуска порт CDP ' + settings.cdpPort + ' не открылся — воспользуйтесь кнопкой перезапуска в трее');
      }
    } catch (e) {
      updateGeminiStatus('nocdp', e.message || reason, '');
      logDiag('auto_restart_err:' + proc.mainPid, 'ошибка автоперезапуска Gemini:', e.message);
    } finally {
      cdpRestartInProgress = false;
    }
    return;
  }

  updateGeminiStatus('nocdp', reason, '');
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
  injectFailCount = 0;
  await destroyOverlayOnConnection(cdp, 800);
  closeCdp();
  log('перезапуск Gemini Desktop с CDP ' + settings.cdpPort + ' по запросу из трея');
  try {
    const res = await patcher.ensureGeminiWithCdp(settings.cdpPort, log, {
      restartIfNoCdp: true,
      launchIfStopped: true,
      forceRestart: true,
    });
    if (res && res.ok) {
      updateGeminiStatus('no_target', 'CDP открыт, ожидаю главное окно Gemini…', '');
      if (running && (await attachImpl())) {
        await injectPanel(true);
      }
      return true;
    }
    updateGeminiStatus('nocdp', (res && res.error) || 'не удалось открыть CDP порт ' + settings.cdpPort, '');
    log('перезапуск Gemini не открыл CDP:', (res && res.error) || (res && res.timeout ? 'timeout' : 'unknown'));
    return false;
  } catch (e) {
    updateGeminiStatus('nocdp', e.message, '');
    log('ошибка перезапуска Gemini:', e.message);
    return false;
  } finally {
    cdpRestartInProgress = false;
  }
}

/** Повторное подключение к главному окну Gemini или перезапуск с CDP, если окно/CDP недоступны. */
async function reconnectOrRestartGemini() {
  if (cdpRestartInProgress) return false;
  const targets = await findGeminiTargets();
  if (targets.alive && targets.primary) {
    log('повторное подключение и переинжект оверлея Gemini по запросу из трея');
    injectFailCount = 0;
    await destroyOverlayOnConnection(cdp, 800);
    closeCdp();
    if (await attachImpl()) {
      const ok = await injectPanel(true);
      if (ok) return true;
    }
  }
  return await restartGeminiWithCdp();
}

async function attach() {
  const targets = await findGeminiTargets();
  if (!targets.alive) {
    if (cdp) {
      await destroyOverlayOnConnection(cdp, 800);
      closeCdp();
    }
    await handleMissingCdp();
    return false;
  }

  // Приоритет — ТОЛЬКО главное окно Gemini; auth-таргет берём только в классическом режиме (не при Native Sign-In
  // и не во время активного переключения, чтобы не рвать связь с главным окном на временном loading.html)
  const page = targets.primary || ((!nativeSignInActive && !busy) ? targets.auth : null);
  if (!targets.primary) {
    const noTargetReason = targets.hasMiniOnly
      ? 'Открыто только окно /mini — главное окно чата Gemini не найдено'
      : (targets.auth
        ? 'Открыто окно входа Google — ожидаю главное окно Gemini'
        : 'Главное окно Gemini перезагружается…');
    updateGeminiStatus('no_target', noTargetReason, targets.auth ? String(targets.auth.url || '') : '');
    if (!page || !page.webSocketDebuggerUrl) {
      logDiag('cdp_waiting_target:' + noTargetReason, noTargetReason);
      return false;
    }
  }

  if (cdp && !cdp.closed && cdpUrl === page.webSocketDebuggerUrl) {
    return true;
  }

  // Перед сменой таргета обязательно уничтожаем старый оверлей на старом соединении (защита от «зомби-оверлея»)
  if (cdp && !cdp.closed) {
    await destroyOverlayOnConnection(cdp, 800);
  }
  closeCdp();

  cdp = await Cdp.connect(page.webSocketDebuggerUrl);
  cdpUrl = page.webSocketDebuggerUrl;
  attachedTargetId = String(page.id || page.webSocketDebuggerUrl);
  lastPageInfoSig = '';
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
    if (!(await attachImpl())) return;
    if (forceReinject) {
      await injectPanel(true);
      return;
    }
    const status = await evaluate(
      '(function(){' +
      'var u = String(location.href || "");' +
      'var p = document.body || document.documentElement;' +
      'if (!p || document.readyState === "loading") return { s: "loading", u: u };' +
      'var h = document.getElementById("gem-switcher-host");' +
      'var ok = !!(window.__gemSwitcher && window.__gemSwitcherInstalled && h && p.contains(h) && h.shadowRoot);' +
      'return { s: ok ? "ok" : "need", u: u };' +
      '})()'
    );
    if (!status) return;
    if (!isSupportedGeminiUrl(status.u)) {
      const reason = isExcludedGeminiPath((() => { try { return new URL(status.u).pathname; } catch (e) { return ''; } })())
        ? 'Открыто только окно /mini — главное окно чата Gemini не найдено'
        : 'Ожидаю главное окно Gemini';
      updateGeminiStatus('no_target', reason, status.u);
      return;
    }
    if (status.s === 'ok') {
      updateGeminiStatus('ok', '', status.u);
    } else if (status.s === 'need') {
      await injectPanel(false);
    } else if (status.s === 'loading') {
      scheduleInject(600, false);
    }
  } catch (e) {
    if (isTargetNavigatedError(e) || /timeout/i.test(String(e && e.message))) {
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
  lastPageInfoSig = '';
  injectFailCount = 0;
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
  updateGeminiStatus('stopped', '', '');
  if (tickTimer) { clearInterval(tickTimer); tickTimer = null; }
  if (quotaTimer) { clearInterval(quotaTimer); quotaTimer = null; }
  if (injectTimer) { clearTimeout(injectTimer); injectTimer = null; }
  await destroyOverlayOnConnection(cdp, 800);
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
    const q = loadQuotasRaw();
    if (q.accounts[key]) {
      delete q.accounts[key];
      writeJson(QUOTAS_FILE, q);
    }
    const ledger = loadGemWsLedger();
    if (ledger && ledger.accounts && ledger.accounts[key]) {
      delete ledger.accounts[key];
      saveGemWsLedger();
    }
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
  reconnectOrRestartGemini,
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
    isSupportedGeminiHost,
    isExcludedGeminiPath,
    isSupportedGeminiUrl,
    isPrimaryGeminiChatPath,
    isWorkspaceEmail,
    buildAccountTargetUrl,
    normalizeChatId,
    isTargetNavigatedError,
    formatHumanError,
    waitForLoadedAccountEmail,
    rescueHandoffContext,
    saveChatFallbackToDownloads,
    returnToSourceChat,
    extractChatFromPage,
    selectGeminiTargets,
    buildSaveFileDialogScript,
    buildContextPrompt,
    attachFileViaCdp,
    tryDeliverPendingHandoff,
    setCdpForTest: (mockCdp) => { cdp = mockCdp; },
    setAttachForTest: (fn) => { attachImpl = typeof fn === 'function' ? fn : attach; },
    setNativeSignInForTest: (v) => { nativeSignInActive = !!v; },
    setSettingsForTest: (patch) => { settings = Object.assign({}, settings, patch || {}); state.settings = Object.assign({}, settings); },
    setPendingHandoffForTest: (h) => { pendingHandoff = h; },
    getPendingHandoffForTest: () => pendingHandoff,
    isBusyForTest: () => busy,
    quotaScore,
    isExhaustedActive,
    isAutoCandidateEligible,
    normalizeConsumerWindow,
    loadGemWsLedger,
    saveGemWsLedger,
    handleCommand,
    resetTestTimers: () => {
      lastSwitchAt = 0;
      lastSlotResolveAt = 0;
      autoSwitchDismissedFor = '';
      sessionMissCounts.clear();
      gemWsLedger = null;
    },
  },
};
