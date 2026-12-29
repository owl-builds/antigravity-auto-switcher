/* Antigravity account-switcher panel daemon.
 * - injects a small panel into the Antigravity window via CDP
 * - shows Gemini limits for every saved account
 * - switches accounts in place (credential swap + language-server sync), no app restart
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const https = require('https');
const http = require('http');
const { execFile, execFileSync, spawn } = require('child_process');

const store = require('./shared_store');
const updater = require('./updater');
const estimator = require('./quota_estimator');

const APPDATA = store.APPDATA;
const AG_DATA = path.join(APPDATA, 'Antigravity');
const SW_DATA = store.SW_DATA;
const ACCOUNTS_FILE = store.AG_ACCOUNTS_FILE;
const CACHE_FILE = store.AG_CACHE_FILE;
const IMAGE_QUOTA_FILE = store.AG_IMAGE_QUOTA_FILE;
const USAGE_LEDGER_FILE = store.AG_USAGE_LEDGER_FILE;
const LOG_FILE = store.LOG_FILE;
const LOCK_FILE = store.LOCK_FILE;
const UI_FILE = path.join(__dirname, 'ag_ui.js');
const CRED_PS1 = path.join(__dirname, 'cred.ps1');
const AG_NOCDP_FLAG = path.join(SW_DATA, 'ag.nocdp');
const PS_EXE = path.join(process.env.WINDIR || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');

const REPO = 'owl-builds/antigravity-auto-switcher';
const UPDATE_API = process.env.AG_UPDATE_API || 'https://api.github.com/repos/' + REPO + '/releases/latest';
const UPDATE_CHECK_MS = 6 * 60 * 60 * 1000;
const VERSION = (readJson(path.join(__dirname, 'version.json'), { version: '0.0.0' }).version) || '0.0.0';

const CLIENT_ID = '1071006060591-tmhssin2h21lcre235vtolojh4g403ep.apps.googleusercontent.com';
const CLIENT_SECRET = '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';
const CLIENT_ID_UNIFIED = '884354919052-36trc1jjb3tguiac32ov6cod268c5blh.apps.googleusercontent.com';
const CLIENT_SECRET_UNIFIED = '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';
const QUOTA_URL = 'https://daily-cloudcode-pa.googleapis.com/v1internal:retrieveUserQuotaSummary';
const FETCH_MODELS_URL = 'https://daily-cloudcode-pa.googleapis.com/v1internal:fetchAvailableModels';
const LOAD_CODE_ASSIST_URL = 'https://daily-cloudcode-pa.googleapis.com/v1internal:loadCodeAssist';
const LOAD_CODE_ASSIST_FALLBACK_URL = 'https://cloudcode-pa.googleapis.com/v1internal:loadCodeAssist';
const DEFAULT_AG_LS_VERSION = '2.42.0';
const AG_USER_AGENT = 'antigravity/hub/' + DEFAULT_AG_LS_VERSION + ' (windows/amd64)';
const DIAG_LOG_COOLDOWN_MS = 10 * 60 * 1000;
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const OAUTH_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const OAUTH_SCOPES = [
  'openid',
  'email',
  'profile',
  'https://www.googleapis.com/auth/cloud-platform',
  'https://www.googleapis.com/auth/userinfo.email',
  'https://www.googleapis.com/auth/userinfo.profile',
  'https://www.googleapis.com/auth/cclog',
  'https://www.googleapis.com/auth/experimentsandconfigs',
  'https://www.googleapis.com/auth/aicode',
].join(' ');
const POLL_MS = 2500;
const SWITCH_TIMEOUT_MS = 95 * 1000;
const LS_RESTART_TIMEOUT_MS = 15 * 1000;             // таймаут ожидания нового hub_*.json после перезапуска language_server
const LS_PAGE_RELOAD_WAIT_MS = 6 * 1000;             // ожидание автоперехода окна Electron Hub на новый порт LS
const REFRESH_MS = 30 * 1000;
const PLAN_REFRESH_MS = 6 * 60 * 60 * 1000;          // кэш метаданных плана / projectId из loadCodeAssist (6 часов)
const DEFAULT_EXHAUSTED_COOLDOWN_MS = 60 * 60 * 1000; // cooldown по умолчанию при 429 без точного времени сброса (60 мин)
const USAGE_5H_MS = 5 * 60 * 60 * 1000;              // скользящее окно активности 5 часов
const USAGE_24H_MS = 24 * 60 * 60 * 1000;            // скользящее окно активности 24 часа
const PROMPT_DEDUP_MS = 2500;                        // антидубль пары StartCascade + SendUserCascadeMessage
const MAX_PROMPT_LOG = 2000;
const QUOTA_MIN_TTL_MS = 5 * 60 * 1000;          // порог обновления токена для фонового опроса неактивных квот
const SWITCH_MIN_TTL_MS = 15 * 60 * 1000;        // перед переключением аккаунта токен должен жить >= 15 минут
const KEEPALIVE_THRESHOLD_MS = 12 * 60 * 1000;   // фоновый pre-refresh активного аккаунта при остатке < 12 минут
const AUTH_RECOVER_COOLDOWN_MS = 20 * 1000;      // анти-спам для авто-восстановления при Error Unauthenticated в DOM
const AUTO_THRESHOLD_5H = 0.10;    // switch away when the 5h limit drops to 10%
const AUTO_THRESHOLD_WEEK = 0.01;  // switch away when the weekly limit drops to 1% (regardless of 5h)
const AUTO_CANDIDATE_MIN = 0.15;   // candidate must have at least 15% on both windows
const AUTO_COOLDOWN_MS = 120 * 1000;
const AUTO_DRY_RUN = false;        // set true to only log the chosen target

const state = {
  active: '',
  switching: null,
  error: '',
  warn: '',
  autoSwitching: '',
  accounts: [],
  update: null,
  updateBusy: false,
  updateProgress: 0,
  updateError: '',
  imageQuota: null,
  switchedAt: 0,
  oauthPending: false,
  pendingSwitch: null,
  promptBusy: false,
  modules: { ag: true, gemini: true },
  uiPrefs: null,
};

let running = false;
let tickTimer = null;
let refreshTimer = null;
let updateTimeout = null;
let updateTimer = null;

let cdp = null;
let cdpUrl = null;
let injecting = false;
let busy = false;
let refreshing = false;
let keepAliveBusy = false;
let lastSwitchAt = 0;
let lastAuthRecoverAt = 0;
let quotaCache = null;
let usageLedger = null;
let prevActiveEmail = '';
let accountsMem = null; // расшифрованный кэш ag_accounts.json в RAM (на диске хранится в DPAPI1)
let oauthServer = null;
let oauthTimer = null;
let autoSwitchDismissedFor = '';
let manualLowQuotaGuardFor = '';
let imageQuotas = {};   // email -> { model, reset, at, dismissedAt }
let legacyQuota = null; // old single-account image_quota.json, bound to the active account later
let tmpSeq = 0;

// ---------------------------------------------------------------------------
// logging
// ---------------------------------------------------------------------------
function rotateLog() {
  try {
    const st = fs.statSync(LOG_FILE);
    if (st.size > 512 * 1024) {
      const buf = fs.readFileSync(LOG_FILE);
      fs.writeFileSync(LOG_FILE, buf.slice(-128 * 1024));
    }
  } catch (e) { /* ignore */ }
}

function log(...args) {
  store.log('ag', ...args);
}

const diagLogAt = new Map();

/** Логирует диагностические предупреждения опроса API с анти-спамом по ключу. */
function logDiag(key, ...args) {
  const now = Date.now();
  const prev = diagLogAt.get(key) || 0;
  if (now - prev < DIAG_LOG_COOLDOWN_MS) return;
  diagLogAt.set(key, now);
  log(...args);
}

// ---------------------------------------------------------------------------
// storage helpers
// ---------------------------------------------------------------------------
function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch (e) {
    return fallback;
  }
}

function writeJson(file, obj) {
  fs.writeFileSync(file, JSON.stringify(obj, null, 2), 'utf8');
}

function loadCache() {
  if (!quotaCache) {
    quotaCache = readJson(CACHE_FILE, { accounts: {} });
    if (!quotaCache.accounts) quotaCache.accounts = {};
  }
  return quotaCache;
}

function loadImageQuotas() {
  const raw = readJson(IMAGE_QUOTA_FILE, null);
  const out = {};
  if (raw && raw.accounts && typeof raw.accounts === 'object') {
    for (const email of Object.keys(raw.accounts)) {
      const q = raw.accounts[email];
      if (q && q.reset) out[email] = q;
    }
  } else if (raw && raw.reset) {
    legacyQuota = raw; // account unknown: bind to the active one on first use
  }
  return out;
}

function saveImageQuotas() {
  try {
    const accounts = {};
    for (const email of Object.keys(imageQuotas)) accounts[email] = imageQuotas[email];
    if (Object.keys(accounts).length) writeJson(IMAGE_QUOTA_FILE, { accounts: accounts });
    else if (fs.existsSync(IMAGE_QUOTA_FILE)) fs.unlinkSync(IMAGE_QUOTA_FILE);
  } catch (e) { /* ignore */ }
}

/** Drop entries whose window ended long ago, so an old one never nags on start. */
function pruneImageQuotas() {
  const cutoff = Date.now() - 10 * 60 * 1000;
  let changed = false;
  for (const email of Object.keys(imageQuotas)) {
    if (Date.parse(imageQuotas[email].reset) < cutoff) {
      delete imageQuotas[email];
      changed = true;
    }
  }
  if (changed) saveImageQuotas();
}

/** Quota entry for the account Antigravity is currently signed into. */
function activeQuota() {
  const email = state.active;
  if (!email) return null;
  if (!imageQuotas[email] && legacyQuota) {
    imageQuotas[email] = legacyQuota;
    legacyQuota = null;
    saveImageQuotas();
  }
  const q = imageQuotas[email];
  if (!q || !q.reset || q.dismissedAt) return null;
  return { model: q.model || '', reset: q.reset };
}

function saveCache(c) {
  writeJson(CACHE_FILE, c);
}

function loadUsageLedger() {
  if (!usageLedger) {
    usageLedger = estimator.loadLedger(USAGE_LEDGER_FILE);
  }
  return usageLedger;
}

function saveUsageLedger() {
  if (usageLedger) {
    estimator.saveLedger(USAGE_LEDGER_FILE, usageLedger);
  }
}

/** Инкрементально синхронизирует локальные transcript.jsonl и сохраняет ag_usage_ledger.json при изменениях. */
function syncUsageLedger(knownEmails) {
  try {
    const ledger = loadUsageLedger();
    const res = estimator.syncTranscripts(ledger, {
      activeEmail: state.active,
      prevActiveEmail,
      lastSwitchAt,
      knownEmails: Array.isArray(knownEmails) ? knownEmails : state.accounts.map((a) => a.email),
      logFile: LOG_FILE,
    });
    if (res && res.dirty) saveUsageLedger();
    return res;
  } catch (e) {
    log('ошибка синхронизации transcript.jsonl:', e.message);
    return { dirty: false, newEvents: 0 };
  }
}

/** Заполняет расчётные окна 5ч / нед для корпоративных аккаунтов без официальных процентов от API. */
function applyEstimatedQuotaToRow(row) {
  if (!row) return;
  const hasOfficial =
    (row.fiveh && !row.fiveh.estimated && row.fiveh.pct != null) ||
    (row.weekly && !row.weekly.estimated && row.weekly.pct != null) ||
    (row.quota && !row.quota.estimated && row.quota.pct != null);
  if (isCorporateKind(row.accountKind) && !hasOfficial && !row.needsAuth && !row.broken) {
    const est = estimator.estimateAccountQuota(loadUsageLedger(), row.email, row);
    row.fiveh = est.fiveh;
    row.weekly = est.weekly;
    row.estimated = true;
    row.calibrationSource = est.calibrationSource;
    row.estMeta = {
      cap5h: est.cap5h,
      capWeek: est.capWeek,
      stats: est.stats,
    };
  } else {
    row.estimated = false;
    row.calibrationSource = '';
    row.estMeta = null;
  }
}

/** Обновляет автокалибровку по официальным % consumer-аккаунта (AI Pro / AI Ultra). */
function calibrateFromConsumerRow(row) {
  if (!row || isCorporateKind(row.accountKind) || row.estimated) return false;
  if (!(row.fiveh && !row.fiveh.estimated) && !(row.weekly && !row.weekly.estimated)) return false;
  return estimator.observeConsumerQuota(loadUsageLedger(), row.email, row);
}

function readAccountsEncryptedSync() {
  if (accountsMem) return accountsMem;
  try {
    if (!fs.existsSync(ACCOUNTS_FILE)) {
      accountsMem = { accounts: {} };
      return accountsMem;
    }
    const raw = fs.readFileSync(ACCOUNTS_FILE, 'utf8').trim();
    if (raw.startsWith('DPAPI1:')) {
      const out = execFileSync(
        PS_EXE,
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', CRED_PS1, 'unprotect', ACCOUNTS_FILE],
        { windowsHide: true, timeout: 15000, encoding: 'utf8' }
      );
      accountsMem = JSON.parse(String(out).replace(/^\uFEFF/, '').trim());
      if (!accountsMem || !accountsMem.accounts) accountsMem = { accounts: {} };
      return accountsMem;
    }
    // Автоматическая миграция старого открытого JSON -> DPAPI1
    const parsed = JSON.parse(raw);
    accountsMem = (parsed && parsed.accounts) ? parsed : { accounts: {} };
    writeAccountsEncryptedSync(accountsMem);
    log('ag_accounts.json перешифрован через Windows DPAPI');
    return accountsMem;
  } catch (e) {
    log('ошибка чтения ag_accounts:', e.message);
    accountsMem = { accounts: {} };
    return accountsMem;
  }
}

function writeAccountsEncryptedSync(data) {
  accountsMem = (data && data.accounts) ? data : { accounts: {} };
  const tmp = path.join(SW_DATA, '.ag_acc_' + process.pid + '.tmp');
  try {
    fs.mkdirSync(SW_DATA, { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify(accountsMem, null, 2), 'utf8');
    execFileSync(
      PS_EXE,
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', CRED_PS1, 'protect', tmp, ACCOUNTS_FILE],
      { windowsHide: true, timeout: 15000, encoding: 'utf8' }
    );
  } catch (e) {
    log('ошибка DPAPI-шифрования ag_accounts:', e.message);
  } finally {
    try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch (e2) { /* ignore */ }
  }
}

function parseExpiryMs(val) {
  if (!val) return 0;
  if (typeof val === 'number') return isFinite(val) ? val : 0;
  const t = Date.parse(String(val));
  return isFinite(t) ? t : 0;
}

function normalizeExpiryIso(val) {
  const ms = parseExpiryMs(val);
  if (!ms) return '';
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

function normalizeOAuthClient(clientOrUnified) {
  if (clientOrUnified === 'unified' || clientOrUnified === 'legacy') return clientOrUnified;
  if (typeof clientOrUnified === 'boolean') return clientOrUnified ? 'unified' : 'legacy';
  return '';
}

const STANDARD_CRED_KEYS = new Set([
  'token',
  'auth_method',
  'unified',
  'id_token_email',
  'writer_id',
  'oauth_client',
  'auth_expired',
  'auth_error',
  'extra_meta',
]);

/** Извлекает нестандартные служебные поля Credential Manager (например, enterprise/workspace метаданные). */
function extractExtraCredMeta(cred) {
  if (!cred || typeof cred !== 'object') return null;
  const out = {};
  let hasAny = false;
  for (const k of Object.keys(cred)) {
    if (STANDARD_CRED_KEYS.has(k)) continue;
    if (cred[k] !== undefined) {
      out[k] = cred[k];
      hasAny = true;
    }
  }
  return hasAny ? out : null;
}

function loadAccounts() {
  const data = readAccountsEncryptedSync();
  const out = [];
  for (const email of Object.keys(data.accounts || {})) {
    const a = data.accounts[email];
    const cb = (a && a.cred_blob) || {};
    const tok = cb.token || {};
    if (!tok.refresh_token) continue;
    const oauthClient = normalizeOAuthClient(cb.oauth_client);
    out.push({
      email,
      label: a.label || email,
      refresh_token: tok.refresh_token,
      access_token: tok.access_token || '',
      expiry: tok.expiry || '',
      auth_method: cb.auth_method || 'consumer',
      unified: oauthClient ? (oauthClient === 'unified') : !!cb.unified,
      oauth_client: oauthClient,
      auth_expired: !!cb.auth_expired,
      auth_error: cb.auth_error || '',
      extra_meta: (cb.extra_meta && typeof cb.extra_meta === 'object') ? cb.extra_meta : null,
    });
  }
  return { data, list: out };
}

function saveAccountTokens(email, access_token, expiryMs, clientOrUnified, rotatedRefreshToken, forceOverwrite) {
  const data = readAccountsEncryptedSync();
  const a = data.accounts && data.accounts[email];
  if (!a) return;
  a.cred_blob = a.cred_blob || {};
  a.cred_blob.token = a.cred_blob.token || {};
  const existingExp = parseExpiryMs(a.cred_blob.token.expiry);
  const newExp = parseExpiryMs(expiryMs);
  if (forceOverwrite || !a.cred_blob.token.access_token || !existingExp || (newExp && newExp >= existingExp)) {
    a.cred_blob.token.access_token = access_token;
    if (newExp) a.cred_blob.token.expiry = normalizeExpiryIso(newExp);
  }
  if (rotatedRefreshToken && typeof rotatedRefreshToken === 'string') {
    a.cred_blob.token.refresh_token = rotatedRefreshToken;
  }
  a.cred_blob.token.token_type = 'Bearer';
  a.cred_blob.id_token_email = email;
  const client = normalizeOAuthClient(clientOrUnified);
  if (client) {
    a.cred_blob.oauth_client = client;
    a.cred_blob.unified = (client === 'unified');
  }
  a.cred_blob.auth_expired = false;
  a.cred_blob.auth_error = '';
  writeAccountsEncryptedSync(data);
}

/** Помечает аккаунт как требующий повторного входа (например, после invalid_grant). */
function markAccountAuthExpired(email, expired, reason) {
  const data = readAccountsEncryptedSync();
  const a = data.accounts && data.accounts[email];
  if (a) {
    a.cred_blob = a.cred_blob || {};
    const nextVal = !!expired;
    const nextReason = nextVal ? String(reason || 'invalid_grant') : '';
    if (!!a.cred_blob.auth_expired !== nextVal || (a.cred_blob.auth_error || '') !== nextReason) {
      a.cred_blob.auth_expired = nextVal;
      a.cred_blob.auth_error = nextReason;
      writeAccountsEncryptedSync(data);
    }
  }
  const row = state.accounts.find((x) => x.email === email);
  if (row) {
    row.authExpired = !!expired;
    row.authError = expired ? String(reason || 'invalid_grant') : '';
  }
}

/** Сохраняет свежий токен из Windows Credential Manager без затирания более нового токена и без порчи oauth_client. */
function saveLiveToken(cred) {
  if (!cred || !cred.id_token_email || !cred.token) return false;
  const data = readAccountsEncryptedSync();
  const email = Object.keys(data.accounts || {}).find(
    (k) => k.toLowerCase() === String(cred.id_token_email).toLowerCase()
  );
  if (!email) return false;
  const a = data.accounts[email];
  a.cred_blob = a.cred_blob || {};
  a.cred_blob.token = a.cred_blob.token || {};

  let dirty = false;
  const curTok = a.cred_blob.token;
  const liveTok = cred.token;
  const curExp = parseExpiryMs(curTok.expiry);
  const liveExp = parseExpiryMs(liveTok.expiry);

  // Если Antigravity ротировал refresh_token — сохраняем новый и сбрасываем статус истёкшей сессии
  if (liveTok.refresh_token && liveTok.refresh_token !== curTok.refresh_token) {
    curTok.refresh_token = liveTok.refresh_token;
    a.cred_blob.auth_expired = false;
    a.cred_blob.auth_error = '';
    if (typeof cred.unified === 'boolean') {
      a.cred_blob.unified = cred.unified;
      a.cred_blob.oauth_client = cred.unified ? 'unified' : 'legacy';
    }
    dirty = true;
  }

  // Сохраняем access_token/expiry из Credential Manager, только если он действительно свежее (или локальный пуст)
  if (liveTok.access_token && (!curTok.access_token || !curExp || (liveExp && liveExp > curExp))) {
    curTok.access_token = liveTok.access_token;
    if (liveExp) curTok.expiry = normalizeExpiryIso(liveExp);
    curTok.token_type = liveTok.token_type || 'Bearer';
    dirty = true;
  }

  // Сохраняем auth_method и доп. метаданные Credential Manager, если они обновились для этого аккаунта
  if (cred.auth_method && typeof cred.auth_method === 'string' && cred.auth_method !== a.cred_blob.auth_method) {
    a.cred_blob.auth_method = cred.auth_method;
    dirty = true;
  }
  const extraMeta = extractExtraCredMeta(cred);
  if (extraMeta) {
    const prevMeta = (a.cred_blob.extra_meta && typeof a.cred_blob.extra_meta === 'object') ? a.cred_blob.extra_meta : {};
    const mergedMeta = Object.assign({}, prevMeta, extraMeta);
    if (JSON.stringify(mergedMeta) !== JSON.stringify(prevMeta)) {
      a.cred_blob.extra_meta = mergedMeta;
      dirty = true;
    }
  }

  // Не затираем уже известный unified или зафиксированный oauth_client чужим флагом из Credential Manager
  if (!a.cred_blob.oauth_client && typeof a.cred_blob.unified !== 'boolean' && typeof cred.unified === 'boolean') {
    a.cred_blob.unified = cred.unified;
    dirty = true;
  }

  if (dirty) {
    a.cred_blob.id_token_email = email;
    writeAccountsEncryptedSync(data);
  }
  return dirty;
}

// ---------------------------------------------------------------------------
// HTTP helpers
// ---------------------------------------------------------------------------

// Antigravity 2.36 routes its own Google traffic through a local DNS shim
// (`ag_dns` on 127.65.71.x), which makes plain DNS lookups for Google hosts
// point at a socket only the app itself can talk to. Resolve those names over
// DNS-over-HTTPS and connect to the real address instead.
const dnsCache = new Map();

function isLocalHost(host) {
  return host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]';
}

function needsDoh(host) {
  return /(^|\.)googleapis\.com$/i.test(host) || /(^|\.)google\.com$/i.test(host);
}

async function dohLookup(host) {
  const hit = dnsCache.get(host);
  if (hit && Date.now() - hit.at < 10 * 60 * 1000) return hit.ip;
  try {
    const url = 'https://dns.google/resolve?name=' + encodeURIComponent(host) + '&type=A';
    const res = await requestJson(url, { doh: false, timeout: 5000 });
    const answers = (res.json && res.json.Answer) || [];
    const a = answers.find((x) => x.type === 1 && x.data);
    if (a) {
      dnsCache.set(host, { ip: a.data, at: Date.now() });
      return a.data;
    }
  } catch (e) { /* fall back to the system resolver */ }
  return '';
}

async function requestJson(url, opts = {}) {
  const u = new URL(url);
  let lookup = opts.lookup;
  if (!lookup && opts.doh !== false && u.protocol === 'https:' && !isLocalHost(u.hostname) && needsDoh(u.hostname)) {
    const ip = await dohLookup(u.hostname);
    if (ip) {
      lookup = function (hostname, o, cb) {
        if (o && o.all) return cb(null, [{ address: ip, family: 4 }]);
        return cb(null, ip, 4);
      };
    }
  }
  return new Promise((resolve, reject) => {
    const body = opts.body != null ? Buffer.from(opts.body) : null;
    const mod = u.protocol === 'http:' ? http : https;
    const reqOpts = {
      hostname: u.hostname,
      port: u.port || (u.protocol === 'http:' ? 80 : 443),
      path: u.pathname + u.search,
      method: opts.method || 'GET',
      headers: Object.assign(
        { 'Content-Type': 'application/json' },
        opts.headers || {},
        body ? { 'Content-Length': body.length } : {}
      ),
      rejectUnauthorized: opts.insecure ? false : true,
      timeout: opts.timeout || 12000,
    };
    if (lookup) reqOpts.lookup = lookup;
    const req = mod.request(reqOpts, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch (e) { /* not json */ }
        resolve({ status: res.statusCode, text, json });
      });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

// ---------------------------------------------------------------------------
// antigravity language server
// ---------------------------------------------------------------------------
const AG_DAEMON_DIR = path.join(os.homedir(), '.gemini', 'antigravity', 'daemon');

function devtoolsPort() {
  try {
    const txt = fs.readFileSync(path.join(AG_DATA, 'DevToolsActivePort'), 'utf8');
    return parseInt(txt.split(/\r?\n/)[0], 10) || 0;
  } catch (e) {
    return 0;
  }
}

/** Быстрая проверка живости процесса по PID без вызова внешних утилит. */
function isProcessAlive(pid) {
  const n = parseInt(pid, 10);
  if (!n || n <= 0) return false;
  try {
    process.kill(n, 0);
    return true;
  } catch (e) {
    return !!(e && e.code === 'EPERM');
  }
}

/** Читает активные порты Antigravity Hub из %USERPROFILE%\.gemini\antigravity\daemon\hub_*.json. */
function readActiveHubPorts(daemonDir) {
  const dir = daemonDir || AG_DAEMON_DIR;
  const entries = [];
  try {
    if (!fs.existsSync(dir)) return { livePorts: new Set(), recentPorts: new Set(), entries };
    const files = fs.readdirSync(dir);
    for (let i = 0; i < files.length; i++) {
      const f = files[i];
      if (!/^hub_\d+\.json$/i.test(f)) continue;
      const full = path.join(dir, f);
      let st;
      try { st = fs.statSync(full); } catch (e) { continue; }
      const j = readJson(full, null);
      if (!j || typeof j !== 'object') continue;
      // В AG 2.42+ есть subclientType: отбрасываем не-hub клиенты, если поле задано
      if (j.subclientType && String(j.subclientType).toLowerCase() !== 'hub') continue;
      const ports = [];
      const hp = parseInt(j.httpPort, 10);
      const hsp = parseInt(j.httpsPort, 10);
      if (hp > 0) ports.push(hp);
      if (hsp > 0) ports.push(hsp);
      if (!ports.length) continue;
      const alive = isProcessAlive(j.pid);
      const httpPort = hp > 0 ? hp : 0;
      const httpsPort = hsp > 0 ? hsp : 0;
      entries.push({
        pid: parseInt(j.pid, 10) || 0,
        httpPort,
        httpsPort,
        origin: httpPort > 0 ? ('http://127.0.0.1:' + httpPort) : ('https://127.0.0.1:' + httpsPort),
        ports,
        alive,
        isHub: String(j.subclientType || '').toLowerCase() === 'hub',
        lsVersion: String(j.lsVersion || '').trim(),
        mtimeMs: st.mtimeMs || 0,
        csrfToken: String(j.csrfToken || ''),
        file: f,
      });
    }
  } catch (e) { /* ignore */ }

  entries.sort((a, b) => {
    if (a.alive !== b.alive) return a.alive ? -1 : 1;
    if (a.isHub !== b.isHub) return a.isHub ? -1 : 1;
    return b.mtimeMs - a.mtimeMs;
  });

  const livePorts = new Set();
  const recentPorts = new Set();
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    if (e.alive) {
      for (const p of e.ports) livePorts.add(p);
    }
    if (i < 3) {
      for (const p of e.ports) recentPorts.add(p);
    }
  }
  return { livePorts, recentPorts, entries };
}

let cachedLsVersion = '';
let cachedLsVersionAt = 0;

/** Берёт актуальную версию lsVersion из свежего hub_*.json (с fallback на DEFAULT_AG_LS_VERSION). */
function resolveAgLsVersion(force, daemonDir) {
  const now = Date.now();
  if (!force && !daemonDir && cachedLsVersion && (now - cachedLsVersionAt) < 30 * 1000) {
    return cachedLsVersion;
  }
  try {
    const info = readActiveHubPorts(daemonDir);
    const hit = (info.entries || []).find((e) => e.lsVersion && /^\d+\.\d+(?:\.\d+)*$/.test(e.lsVersion));
    if (hit) {
      if (!daemonDir) {
        cachedLsVersion = hit.lsVersion;
        cachedLsVersionAt = now;
      }
      return hit.lsVersion;
    }
  } catch (e) { /* ignore */ }
  return DEFAULT_AG_LS_VERSION;
}

/** Собирает User-Agent Antigravity Hub с динамической версией language_server. */
function getAgUserAgent(force, daemonDir) {
  return 'antigravity/hub/' + resolveAgLsVersion(force, daemonDir) + ' (windows/amd64)';
}

/** Проверяет, отвечает ли локальный origin как Antigravity Language Server / Hub. */
async function probeAntigravityOrigin(origin) {
  try {
    const res = await requestJson(origin + '/', { insecure: true, timeout: 1500 });
    const txt = String((res && res.text) || '');
    if (/agy_session_csrf_token|LanguageServerService|"csrfToken"\s*:|Antigravity/i.test(txt)) {
      return true;
    }
  } catch (e) { /* ignore */ }
  try {
    const rpc = await requestJson(origin + '/exa.language_server_pb.LanguageServerService/GetAuthStatus', {
      method: 'POST',
      insecure: true,
      timeout: 1500,
      headers: { 'x-host-client': 'antigravity' },
      body: '{}',
    });
    // LS отвечает 200 или 401/403 (без CSRF), тогда как чужие localhost-приложения отдают 404/405
    if (rpc && (rpc.status === 200 || rpc.status === 401 || rpc.status === 403)) return true;
  } catch (e) { /* ignore */ }
  return false;
}

/** Выбирает окно Antigravity Hub из списка страниц /json/list по строгому приоритету. */
function selectAgPage(list, hubInfo) {
  const localPages = [];
  for (let i = 0; i < (list || []).length; i++) {
    const t = list[i];
    if (!t || t.type !== 'page') continue;
    const rawUrl = String(t.url || '');
    if (!/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/i.test(rawUrl)) continue;
    let u;
    try { u = new URL(rawUrl); } catch (e) { continue; }
    const portNum = parseInt(u.port || (u.protocol === 'https:' ? '443' : '80'), 10) || 0;
    localPages.push({
      target: t,
      url: u,
      port: portNum,
      pathname: u.pathname || '/',
      title: String(t.title || ''),
    });
  }
  if (!localPages.length) return { page: null, candidates: [] };

  const livePorts = (hubInfo && hubInfo.livePorts) || new Set();
  const recentPorts = (hubInfo && hubInfo.recentPorts) || new Set();
  const isHubPath = (p) => p === '/' || /^\/(?:c\/|onboarding)/i.test(p);
  const isAgTitle = (title) => /\bAntigravity\b/i.test(title);
  const endsWithAgTitle = (title) => /Antigravity\s*$/i.test(title);
  const isStrongAgPath = (p) => /^\/(?:c\/[0-9a-f-]{8,}|onboarding)(?:\/|$)/i.test(p);

  // Приоритет 1a: совпадение порта с живым hub_*.json + признак Antigravity в title или пути
  const p1Live = localPages.filter((x) => livePorts.has(x.port) && (isAgTitle(x.title) || isHubPath(x.pathname)));
  if (p1Live.length) {
    p1Live.sort((a, b) => (isAgTitle(b.title) - isAgTitle(a.title)) || (isStrongAgPath(b.pathname) - isStrongAgPath(a.pathname)));
    return { page: p1Live[0].target, candidates: localPages };
  }
  // Приоритет 1b: если PID-проверка не нашла живой, проверяем самые свежие hub_*.json по mtimeMs с подтверждением по title/path
  const p1Recent = localPages.filter((x) => recentPorts.has(x.port) && (isAgTitle(x.title) || isStrongAgPath(x.pathname)));
  if (p1Recent.length) {
    p1Recent.sort((a, b) => (isAgTitle(b.title) - isAgTitle(a.title)) || (isStrongAgPath(b.pathname) - isStrongAgPath(a.pathname)));
    return { page: p1Recent[0].target, candidates: localPages };
  }

  // Приоритет 2: любая localhost/127.0.0.1 страница с Antigravity в title
  const p2 = localPages.filter((x) => isAgTitle(x.title));
  if (p2.length) {
    p2.sort((a, b) => (endsWithAgTitle(b.title) - endsWithAgTitle(a.title)) || (isStrongAgPath(b.pathname) - isStrongAgPath(a.pathname)));
    return { page: p2[0].target, candidates: localPages };
  }

  // Приоритет 3: URL с характерным путём Antigravity (/c/<uuid> или /onboarding)
  const p3 = localPages.filter((x) => isStrongAgPath(x.pathname));
  if (p3.length) {
    return { page: p3[0].target, candidates: localPages };
  }

  return { page: null, candidates: localPages };
}

async function findPage() {
  const port = devtoolsPort();
  if (!port) return null;
  try {
    const res = await requestJson('http://127.0.0.1:' + port + '/json/list', { timeout: 3000 });
    const list = Array.isArray(res.json) ? res.json : [];
    const hubInfo = readActiveHubPorts();
    const sel = selectAgPage(list, hubInfo);
    if (sel.page) return sel.page;

    // Приоритет 4 (fallback): проверяем, отвечает ли origin как Antigravity LS/Hub (игнорируем чужие localhost-приложения)
    const checkedOrigins = new Set();
    for (let i = 0; i < sel.candidates.length; i++) {
      const cand = sel.candidates[i];
      const origin = cand.url.origin;
      if (checkedOrigins.has(origin)) continue;
      checkedOrigins.add(origin);
      if (await probeAntigravityOrigin(origin)) {
        return cand.target;
      }
    }
    return null;
  } catch (e) {
    return null;
  }
}

let lsOrigin = '';
let lsCsrf = '';
let lastSwitchLsInfo = null;

/** Проверяет через tasklist, что PID действительно принадлежит процессу language_server (защита от переиспользования PID ОС). */
function isLanguageServerProcess(pid) {
  const n = parseInt(pid, 10);
  if (!n || n <= 0) return false;
  try {
    const out = execFileSync('tasklist', ['/FI', 'PID eq ' + n, '/FO', 'CSV', '/NH'], {
      windowsHide: true,
      timeout: 5000,
      encoding: 'utf8',
    });
    return /language_server/i.test(String(out));
  } catch (e) {
    return false;
  }
}

/** Принудительно завершает конкретный PID процесса language_server с fallback на process.kill. */
async function killPidForce(pid) {
  const n = parseInt(pid, 10);
  if (!n || n <= 0) return false;
  try {
    execFileSync('taskkill', ['/PID', String(n), '/F'], {
      windowsHide: true,
      timeout: 6000,
      stdio: 'ignore',
    });
  } catch (e) {
    try { process.kill(n, 'SIGKILL'); } catch (e2) { /* ignore */ }
  }
  const deadline = Date.now() + 2500;
  while (Date.now() < deadline) {
    if (!isProcessAlive(n)) return true;
    await sleep(100);
  }
  return !isProcessAlive(n);
}

/** Возвращает живые записи Hub language_server из daemon/hub_*.json (строго подтверждённые по имени процесса). */
function findLiveHubEntries(daemonDir) {
  const info = readActiveHubPorts(daemonDir);
  const live = info.entries.filter((e) => e.alive && e.pid > 0 && isLanguageServerProcess(e.pid));
  const explicitHub = live.filter((e) => e.isHub);
  const chosen = explicitHub.length ? explicitHub : live;
  const seen = new Set();
  const dedup = [];
  for (const e of chosen) {
    if (seen.has(e.pid)) continue;
    seen.add(e.pid);
    dedup.push(e);
  }
  return dedup;
}

/** Сбрасывает локальный кэш LS (origin и CSRF-токен). */
function resetLsCache() {
  lsOrigin = '';
  lsCsrf = '';
}

/**
 * Чистый перезапуск Hub language_server при смене аккаунта:
 * завершает старый PID из hub_*.json, сбрасывает кэш LS и ждёт подъёма нового language_server от Antigravity.
 */
async function restartHubLanguageServer(timeoutMs) {
  const waitMs = typeof timeoutMs === 'number' && timeoutMs > 0 ? timeoutMs : LS_RESTART_TIMEOUT_MS;
  const liveEntries = findLiveHubEntries();
  if (!liveEntries.length) {
    log('language_server Hub не найден среди живых процессов — пропускаю рестарт LS');
    return { restarted: false, reason: 'not_found', pid: 0, port: 0, origin: '', csrfToken: '' };
  }

  const oldPids = new Set();
  const startedAt = Date.now();
  for (const e of liveEntries) {
    const port = e.httpPort || e.httpsPort || 0;
    oldPids.add(e.pid);
    log('restarting language_server pid=' + e.pid + (port ? ' port=' + port : ''));
    await killPidForce(e.pid);
  }

  resetLsCache();

  const deadline = Date.now() + waitMs;
  while (Date.now() < deadline) {
    await sleep(350);
    const info = readActiveHubPorts();
    const candidates = info.entries.filter((e) =>
      e.alive &&
      e.pid > 0 &&
      !oldPids.has(e.pid) &&
      e.mtimeMs >= startedAt - 2000 &&
      (e.httpPort > 0 || e.httpsPort > 0) &&
      isLanguageServerProcess(e.pid)
    );
    const next = candidates.find((e) => e.isHub) || candidates[0];
    if (!next) continue;

    const port = next.httpPort || next.httpsPort;
    const origin = next.origin;
    const ready = await probeAntigravityOrigin(origin);
    if (!ready) continue;

    lsOrigin = origin;
    lsCsrf = next.csrfToken || '';
    log('new language_server ready pid=' + next.pid + ' port=' + port);
    return {
      restarted: true,
      reason: 'ok',
      pid: next.pid,
      port,
      origin,
      csrfToken: next.csrfToken || '',
    };
  }

  log('new language_server wait timeout (' + waitMs + 'ms) — продолжаю без подтверждённого нового hub_*.json');
  return { restarted: false, reason: 'timeout', pid: 0, port: 0, origin: '', csrfToken: '' };
}

/** AG 2.36 keeps the CSRF token in the page's localStorage, not in __APP_CONFIG__. */
async function lsSessionToken() {
  try {
    const v = await evaluate("(function(){try{return localStorage.getItem('agy_session_csrf_token')||''}catch(e){return ''}})()");
    return typeof v === 'string' ? v : '';
  } catch (e) {
    return '';
  }
}

async function lsEnsureAuth() {
  if (!lsOrigin) {
    const page = await findPage();
    if (page) {
      lsOrigin = new URL(page.url).origin;
    } else {
      const live = findLiveHubEntries();
      if (live.length && live[0].origin) {
        lsOrigin = live[0].origin;
        if (!lsCsrf && live[0].csrfToken) lsCsrf = live[0].csrfToken;
      }
    }
    if (!lsOrigin) return false;
  }
  if (!lsCsrf) {
    try {
      const port = parseInt(new URL(lsOrigin).port, 10) || 0;
      if (port > 0) {
        const hit = readActiveHubPorts().entries.find((e) => e.alive && e.ports.includes(port) && e.csrfToken);
        if (hit) lsCsrf = hit.csrfToken;
      }
    } catch (e) { /* ignore */ }
  }
  if (!lsCsrf) {
    lsCsrf = await lsSessionToken();
    if (!lsCsrf) {
      try {
        const res = await requestJson(lsOrigin + '/', { insecure: true, timeout: 4000 });
        const m = /"csrfToken":"([^"]+)"/.exec(res.text || '');
        if (m) lsCsrf = m[1];
      } catch (e) { /* ignore */ }
    }
  }
  return !!(lsOrigin && lsCsrf);
}

async function lsRpc(method, body, timeout) {
  if (!(await lsEnsureAuth())) throw new Error('LS is not running');
  const call = () => requestJson(
    lsOrigin + '/exa.language_server_pb.LanguageServerService/' + method,
    {
      method: 'POST',
      insecure: true,
      timeout: timeout || 12000,
      headers: { 'x-codeium-csrf-token': lsCsrf, 'x-host-client': 'antigravity' },
      body: JSON.stringify(body || {}),
    }
  );
  let res = await call();
  if (res.status === 403 || res.status === 401) {
    // token rotated (page reload / new session): re-read and retry once
    lsCsrf = '';
    if (!(await lsEnsureAuth())) throw new Error('LS auth rejected');
    res = await call();
  }
  if (res.status === 403 || res.status === 401) {
    lsCsrf = '';
    throw new Error('LS auth rejected');
  }
  if (res.status !== 200) throw new Error('LS ' + method + ' HTTP ' + res.status);
  return res.json || {};
}

// ---------------------------------------------------------------------------
// классификация планов (consumer / Workspace / Team / Enterprise) и трекинг активности
// ---------------------------------------------------------------------------
function isCorporateKind(kind) {
  return kind === 'team' || kind === 'workspace_payg' || kind === 'enterprise';
}

function cleanPlanName(raw, fallback) {
  const s = String(raw || '').trim();
  if (!s || /^antigravity$/i.test(s)) return fallback || '';
  if (/gemini\s+teams?\s+premium/i.test(s)) return 'Team Premium';
  if (/gemini\s+teams?\s+standard/i.test(s)) return 'Team Standard';
  if (/google\s+ai\s+ultra\s+lite/i.test(s)) return 'AI Ultra Lite';
  if (/google\s+ai\s+ultra/i.test(s)) return 'AI Ultra';
  if (/google\s+ai\s+pro/i.test(s)) return 'AI Pro';
  if (/google\s+ai\s+plus/i.test(s)) return 'AI Plus';
  if (/gemini\s+enterprise/i.test(s)) return 'Enterprise';
  if (/workspace.*payg|payg.*workspace/i.test(s)) return 'Workspace PAYG';
  return s.slice(0, 32);
}

/** Классифицирует тариф аккаунта по tierId / tierName / флагам Workspace, GCP и Trial. */
function classifyPlan(info) {
  const p = info || {};
  const id = String(p.tierId || '').trim().toLowerCase();
  const rawName = String(p.tierName || '').trim();
  const rawDesc = String(p.tierDescription || '').trim();
  const isWs = !!p.isWorkspaceUser;
  const isGcp = !!p.gcpManaged;
  const isBiz = !!p.fromBusinessAiCode;
  const isTrial = !!(p.isTrial || /\btrial\b/i.test(id) || /\btrial\b/i.test(rawName) || /\btrial\b/i.test(rawDesc));

  if (id === 'ws-gemini-teams-premium-tier' || /gemini\s+teams?\s+premium/i.test(rawName)) {
    return { accountKind: 'team', planName: 'Team Premium', planTierId: id || 'ws-gemini-teams-premium-tier', isTrial };
  }
  if (id === 'ws-gemini-teams-standard-tier' || /gemini\s+teams?\s+standard/i.test(rawName)) {
    return { accountKind: 'team', planName: 'Team Standard', planTierId: id || 'ws-gemini-teams-standard-tier', isTrial };
  }
  if (id === 'ws-paygo-starter-tier' || id === 'ws-paygo-standard-tier' || /^ws-.*payg/i.test(id) || /workspace.*payg|pay-as-you-go/i.test(rawName)) {
    return { accountKind: 'workspace_payg', planName: 'Workspace PAYG', planTierId: id, isTrial };
  }
  if (/enterprise/i.test(id) || /enterprise/i.test(rawName) || isGcp || isBiz) {
    return { accountKind: 'enterprise', planName: cleanPlanName(rawName, 'Enterprise'), planTierId: id, isTrial };
  }
  if (/^ws-/i.test(id) || isWs) {
    return { accountKind: 'team', planName: cleanPlanName(rawName, 'Workspace'), planTierId: id, isTrial };
  }
  if (id === 'g1-ultra-tier' || /\bai\s+ultra\b/i.test(rawName)) {
    return { accountKind: 'consumer', planName: 'AI Ultra', planTierId: id || 'g1-ultra-tier', isTrial };
  }
  if (id === 'g1-ultra-lite-tier' || /\bai\s+ultra\s+lite\b/i.test(rawName)) {
    return { accountKind: 'consumer', planName: 'AI Ultra Lite', planTierId: id || 'g1-ultra-lite-tier', isTrial };
  }
  if (id === 'g1-pro-tier' || /g1-pro-.*trial/i.test(id) || /\bai\s+pro\b/i.test(rawName)) {
    return { accountKind: 'consumer', planName: 'AI Pro', planTierId: id || 'g1-pro-tier', isTrial };
  }
  if (id === 'g1-plus-tier' || /\bai\s+plus\b/i.test(rawName)) {
    return { accountKind: 'consumer', planName: 'AI Plus', planTierId: id || 'g1-plus-tier', isTrial };
  }
  if (id === 'free-tier' || /\bstarter\b/i.test(rawName)) {
    return { accountKind: 'starter', planName: 'Starter', planTierId: id || 'free-tier', isTrial };
  }
  if (rawName && !/^antigravity$/i.test(rawName)) {
    return { accountKind: 'consumer', planName: cleanPlanName(rawName, ''), planTierId: id, isTrial };
  }
  return { accountKind: '', planName: '', planTierId: id, isTrial };
}

function prunePromptLog(arr, now) {
  const t = now || Date.now();
  const minTs = t - USAGE_24H_MS;
  const maxTs = t + 60 * 1000;
  if (!Array.isArray(arr) || !arr.length) return [];
  const clean = [];
  for (let i = 0; i < arr.length; i++) {
    const v = Number(arr[i]);
    if (isFinite(v) && v >= minTs && v <= maxTs) clean.push(v);
  }
  if (clean.length > MAX_PROMPT_LOG) return clean.slice(-MAX_PROMPT_LOG);
  return clean;
}

function computeUsageStats(arr, now) {
  const t = now || Date.now();
  const list = prunePromptLog(arr, t);
  const cutoff5h = t - USAGE_5H_MS;
  let count5h = 0;
  let lastAt = 0;
  for (let i = 0; i < list.length; i++) {
    const ts = list[i];
    if (ts >= cutoff5h) count5h++;
    if (ts > lastAt) lastAt = ts;
  }
  return { count5h, count24h: list.length, lastAt };
}

function isExhaustedActive(entry, now) {
  if (!entry || !entry.exhaustedUntil) return false;
  const t = Date.parse(entry.exhaustedUntil);
  return isFinite(t) && t > (now || Date.now());
}

/** Извлекает email, план, доступность 3P-моделей и per-model квоты из локального GetUserStatus. */
async function lsUserStatus() {
  try {
    const r = await lsRpc('GetUserStatus', {});
    const us = (r && r.userStatus) || {};
    const email = us.email || '';
    const ut = us.userTier || {};
    const plan = classifyPlan({
      tierId: ut.id || '',
      tierName: ut.name || ut.description || '',
      tierDescription: ut.description || '',
      isTrial: !!(ut.isTrial || us.isTrial),
      email,
    });
    const configs = (us.cascadeModelConfigData && Array.isArray(us.cascadeModelConfigData.clientModelConfigs))
      ? us.cascadeModelConfigData.clientModelConfigs
      : [];
    let thirdPartyAllowed = null;
    let frontierAllowed = null;
    let modelsQuota = null;
    if (configs.length > 0) {
      let has3p = false;
      let hasFrontier = false;
      for (const m of configs) {
        const rawModelId = String((m && (m.modelId || (m.modelOrAlias && m.modelOrAlias.model))) || '');
        const mid = rawModelId || String((m && m.label) || '');
        if (/claude|anthropic|gpt|openai/i.test(mid) && !/paygo-disabled/i.test(mid)) {
          has3p = true;
        }
        if (/neon|carbon/i.test(mid) && !/paygo-disabled/i.test(mid)) {
          hasFrontier = true;
        }
        const qi = m && m.quotaInfo;
        const isTabModel = /^tab_/i.test(rawModelId) || /^tab_/i.test(mid) || /autocomplete/i.test(mid);
        if (!modelsQuota && /gemini/i.test(mid) && !isTabModel && qi && typeof qi === 'object') {
          if (typeof qi.remainingFraction === 'number') {
            modelsQuota = { pct: qi.remainingFraction, reset: qi.resetTime || '' };
          } else if (qi.resetTime) {
            modelsQuota = { pct: 0, reset: qi.resetTime };
          }
        }
      }
      thirdPartyAllowed = has3p;
      frontierAllowed = hasFrontier;
    }
    return {
      ok: !!email,
      email,
      accountKind: plan.accountKind,
      planName: plan.planName,
      planTierId: plan.planTierId,
      isTrial: !!plan.isTrial,
      thirdPartyAllowed,
      frontierAllowed,
      modelsQuota,
    };
  } catch (e) {
    return { ok: false, email: '', accountKind: '', planName: '', planTierId: '', isTrial: false, thirdPartyAllowed: null, frontierAllowed: null, modelsQuota: null };
  }
}

async function lsEmail() {
  const st = await lsUserStatus();
  return st.email || '';
}

function parseQuota(obj) {
  const groups = (obj && (obj.groups || (obj.response && obj.response.groups))) || [];
  const overageEnabled = !!(obj && obj.overageInfo && obj.overageInfo.enabled);
  const fromBusinessAiCode = !!(obj && obj.fromBusinessAiCode);
  const out = {
    fiveh: null,
    weekly: null,
    quota: null,
    hasGemini: false,
    claude: null,
    overageEnabled,
    fromBusinessAiCode,
    thirdPartyAllowed: overageEnabled ? true : null,
    hasGroups: groups.length > 0,
    allModelsFallback: false,
  };
  for (const g of groups) {
    const gName = String((g && g.displayName) || '');
    const gDesc = String((g && g.description) || '');
    const isGeminiGroup = /gemini/i.test(gName);
    const isAllModelsGroup = !isGeminiGroup && /^all\s+models$/i.test(gName.trim());
    const isThirdPartyGroup = !isGeminiGroup && !isAllModelsGroup && (/third[- ]?party|claude|gpt|anthropic|openai/i.test(gName) || groups.length > 1);
    if (isAllModelsGroup) {
      // Старый сводный формат "All Models" (per-model бакеты без раздельных окон 5ч/нед):
      // никогда не кладём Gemini-бакеты в слот claude и не считаем их полноценным split-ответом
      out.allModelsFallback = true;
      let gemMin = null;
      let tpMin = null;
      for (const b of g.buckets || []) {
        const bid = String(b.bucketId || '').toLowerCase();
        const bName = String(b.displayName || '');
        if (/^tab_/i.test(bid) || /autocomplete/i.test(bid)) continue;
        const hasFrac = typeof b.remainingFraction === 'number';
        if (!hasFrac && !b.resetTime) continue;
        const pct = hasFrac ? b.remainingFraction : 0;
        const item = {
          pct,
          reset: b.resetTime || '',
          label: 'Квота',
          window: 'model',
          isFallback: true,
        };
        if (/gemini/i.test(bid) || /gemini/i.test(bName)) {
          if (!/image|banana/i.test(bid) && (!gemMin || item.pct < gemMin.pct)) gemMin = item;
        } else if (/claude|gpt|anthropic|openai/i.test(bid) || /claude|gpt|anthropic|openai/i.test(bName)) {
          if (!/paygo-disabled/i.test(bid)) {
            if (!tpMin || item.pct < tpMin.pct) tpMin = item;
          }
        }
      }
      if (gemMin && !out.quota) {
        out.quota = gemMin;
        out.hasGemini = true;
      }
      if (tpMin) {
        if (!out.claude) out.claude = { fiveh: null, weekly: null, quota: tpMin };
        out.thirdPartyAllowed = true;
      }
      continue;
    }
    let fiveh = null;
    let weekly = null;
    let generic = null;
    for (const b of g.buckets || []) {
      const win = String(b.window || '').toLowerCase();
      const bid = String(b.bucketId || '').toLowerCase();
      if (/^tab_/i.test(bid) || /autocomplete/i.test(bid)) continue;
      const is5h = win === '5h' || /(?:^|-)5h$/.test(bid);
      const isWeekly = win === 'weekly' || /(?:^|-)weekly$/.test(bid);
      const hasFrac = typeof b.remainingFraction === 'number';
      if (!hasFrac && !b.resetTime) continue;
      const q = {
        pct: hasFrac ? b.remainingFraction : null,
        reset: b.resetTime || '',
      };
      if (is5h && !fiveh) fiveh = q;
      else if (isWeekly && !weekly) weekly = q;
      else if (hasFrac && !is5h && !isWeekly && !generic) {
        // Не пропускаем случайно попавшие Gemini-модели в сторонний (Claude) слот
        if (!isGeminiGroup && (/^gemini/i.test(bid) || /^gemini\b/i.test(String(b.displayName || '')))) continue;
        generic = {
          pct: q.pct,
          reset: q.reset,
          label: String(b.displayName || b.window || 'Квота').slice(0, 24),
          window: win || bid,
        };
      }
    }
    if (isGeminiGroup) {
      if (fiveh && !out.fiveh) out.fiveh = fiveh;
      if (weekly && !out.weekly) out.weekly = weekly;
      if (generic && !out.quota) out.quota = generic;
      if (fiveh || weekly || generic) out.hasGemini = true;
    } else if (isThirdPartyGroup && (fiveh || weekly || generic)) {
      if (!out.claude) out.claude = { fiveh, weekly, quota: generic };
      out.thirdPartyAllowed = true;
    } else if (isThirdPartyGroup && !overageEnabled) {
      if (/not included|pay-as-you-go|contact your administrator/i.test(gDesc) && out.thirdPartyAllowed === null) {
        out.thirdPartyAllowed = false;
      }
    }
  }
  return out;
}

async function lsQuota(attempt) {
  const r = await lsRpc('RetrieveUserQuotaSummary', {});
  return parseQuota(r);
}

// ---------------------------------------------------------------------------
// google direct (works only when the network can reach Google, e.g. VPN on)
// ---------------------------------------------------------------------------
function makeOAuthError(message, code, status, oauthError) {
  const err = new Error(message);
  err.code = code || 'OAUTH_ERROR';
  err.httpStatus = status || 0;
  err.oauthError = oauthError || '';
  return err;
}

async function refreshAccessToken(acc, opts) {
  const options = opts || {};
  const minTtlMs = typeof options.minTtlMs === 'number' ? options.minTtlMs : QUOTA_MIN_TTL_MS;
  const force = !!options.force;
  const exp = parseExpiryMs(acc.expiry);
  if (!force && acc.access_token && exp > 0 && (exp - Date.now()) > minTtlMs) {
    return acc.access_token;
  }

  const unifiedPair = { id: CLIENT_ID_UNIFIED, secret: CLIENT_SECRET_UNIFIED, unified: true, client: 'unified' };
  const legacyPair = { id: CLIENT_ID, secret: CLIENT_SECRET, unified: false, client: 'legacy' };

  // Строгая изоляция unified vs legacy: если рабочий клиент уже зафиксирован — бьём только в него.
  // Вторая пара разрешена только для миграции старых записей без oauth_client, либо при явном unauthorized_client/invalid_client.
  const lockedClient = normalizeOAuthClient(acc.oauth_client);
  let pairs;
  if (lockedClient === 'unified') pairs = [unifiedPair];
  else if (lockedClient === 'legacy') pairs = [legacyPair];
  else pairs = acc.unified ? [unifiedPair, legacyPair] : [legacyPair, unifiedPair];

  let lastStatus = 0;
  let lastOAuthErr = '';
  let lastOAuthDesc = '';
  let sawInvalidGrant = false;
  let triedFallbackAfterMismatch = false;

  for (let i = 0; i < pairs.length; i++) {
    const pair = pairs[i];
    const body = new URLSearchParams({
      client_id: pair.id,
      client_secret: pair.secret,
      refresh_token: acc.refresh_token,
      grant_type: 'refresh_token',
    }).toString();
    const res = await requestJson(TOKEN_URL, {
      method: 'POST',
      timeout: 12000,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
    });
    if (res.status === 200 && res.json && res.json.access_token) {
      acc.access_token = res.json.access_token;
      acc.unified = pair.unified;
      acc.oauth_client = pair.client;
      acc.auth_expired = false;
      acc.auth_error = '';
      const rotatedRt = (res.json.refresh_token && typeof res.json.refresh_token === 'string')
        ? res.json.refresh_token
        : '';
      if (rotatedRt) acc.refresh_token = rotatedRt;
      const expMs = Date.now() + (res.json.expires_in || 3600) * 1000;
      acc.expiry = normalizeExpiryIso(expMs);
      saveAccountTokens(acc.email, acc.access_token, expMs, pair.client, rotatedRt, force);
      return acc.access_token;
    }

    lastStatus = res.status;
    lastOAuthErr = String((res.json && res.json.error) || '').toLowerCase();
    lastOAuthDesc = String((res.json && res.json.error_description) || '');

    if (lastOAuthErr === 'invalid_grant') {
      sawInvalidGrant = true;
      // Если клиент уже зафиксирован и сервер ответил invalid_grant — refresh_token реально отозван, не долбим второй клиент
      if (lockedClient) break;
      continue;
    }

    const isClientMismatch =
      lastOAuthErr === 'unauthorized_client' ||
      lastOAuthErr === 'invalid_client' ||
      res.status === 401;

    if (isClientMismatch) {
      if (lockedClient && !triedFallbackAfterMismatch) {
        triedFallbackAfterMismatch = true;
        pairs.push(lockedClient === 'unified' ? legacyPair : unifiedPair);
      }
      continue;
    }

    // При сетевых/5xx/rate-limit ошибках не перебираем клиент и не помечаем токен отозванным
    break;
  }

  if (sawInvalidGrant) {
    acc.auth_expired = true;
    acc.auth_error = 'invalid_grant';
    markAccountAuthExpired(acc.email, true, 'invalid_grant');
    log('refresh_token отозван (invalid_grant) для', acc.email, lastOAuthDesc ? ('— ' + lastOAuthDesc.slice(0, 120)) : '');
    throw makeOAuthError('token refresh invalid_grant (HTTP ' + lastStatus + ')', 'INVALID_GRANT', lastStatus, 'invalid_grant');
  }

  throw makeOAuthError(
    'token refresh HTTP ' + lastStatus + (lastOAuthErr ? ' (' + lastOAuthErr + ')' : ''),
    'REFRESH_FAILED',
    lastStatus,
    lastOAuthErr
  );
}

/** Сбрасывает бакет квоты, если его окно сброса уже истекло. */
function dropExpired(b) {
  if (!b) return null;
  if (b.reset) {
    const t = Date.parse(b.reset);
    if (isFinite(t) && t <= Date.now()) return null;
  }
  return b;
}

/**
 * Безопасно раскладывает fallback-квоту из fetchAvailableModels / GetUserStatus (где API отдаёт
 * только единый эффективный минимум модели, а не раздельные бакеты 5ч и нед).
 * Никогда не кладёт недельный лимит (reset > 5ч или совпадающий с weekly.reset) в слот 5ч
 * и не оставляет протухший завышенный кэш weekly поверх более низкого реального остатка.
 */
function applyModelQuotaFallback(out, modelQuota, prevCache, now) {
  if (!out || !modelQuota || typeof modelQuota.pct !== 'number') return;
  const t = now || Date.now();
  const prev = prevCache || {};
  const old5h = prev.hasGemini ? dropExpired(prev.fiveh) : null;
  const oldW = prev.hasGemini ? dropExpired(prev.weekly) : null;
  const resetMs = modelQuota.reset ? Date.parse(modelQuota.reset) : NaN;
  const FIVE_H_TOLERANCE_MS = 5 * 60 * 60 * 1000 + 2 * 60 * 1000;

  const sameReset = (a, b) => {
    if (!a || !b) return false;
    const ta = Date.parse(a);
    const tb = Date.parse(b);
    if (!isFinite(ta) || !isFinite(tb)) return a === b;
    return Math.abs(ta - tb) <= 2 * 60 * 1000;
  };

  const matchesWeeklyReset = !!(oldW && oldW.reset && modelQuota.reset && sameReset(oldW.reset, modelQuota.reset));
  const matchesFivehReset = !!(old5h && old5h.reset && modelQuota.reset && sameReset(old5h.reset, modelQuota.reset));
  const exceeds5h = isFinite(resetMs) && (resetMs - t) > FIVE_H_TOLERANCE_MS;
  const lowerThanCachedWeekly = !!(oldW && typeof oldW.pct === 'number' && modelQuota.pct < oldW.pct - 0.005);

  if (exceeds5h || (matchesWeeklyReset && !matchesFivehReset)) {
    // Таймер явно принадлежит недельному окну — обновляем weekly, сохраняя валидный 5ч из кэша (если не истёк)
    out.weekly = { pct: modelQuota.pct, reset: modelQuota.reset || '' };
    if (old5h && (!old5h.reset || !modelQuota.reset || !sameReset(old5h.reset, modelQuota.reset))) {
      out.fiveh = old5h;
    }
    out.hasGemini = true;
    return;
  }

  if (matchesFivehReset) {
    out.fiveh = { pct: modelQuota.pct, reset: modelQuota.reset || '' };
    if (oldW) {
      // Недельный остаток физически не может быть ниже, чем уже доступно, но если эффективный минимум
      // упал ниже старого кэша weekly — поджимаем weekly, чтобы не показывать фантомный завышенный %
      out.weekly = lowerThanCachedWeekly
        ? { pct: modelQuota.pct, reset: oldW.reset || modelQuota.reset || '' }
        : oldW;
    }
    out.hasGemini = true;
    return;
  }

  if (lowerThanCachedWeekly) {
    // Эффективный минимум ниже закэшированного weekly и таймер не совпал с 5ч — вероятнее всего сработал weekly
    out.weekly = { pct: modelQuota.pct, reset: modelQuota.reset || (oldW && oldW.reset) || '' };
    if (old5h) out.fiveh = old5h;
    out.hasGemini = true;
    return;
  }

  // Если пришёл безтаймерный fallback ~100%, но в кэше уже лежат валидные неистёкшие 5ч/нед — сохраняем split-кэш
  if (!modelQuota.reset && modelQuota.pct >= 0.995 && (old5h || oldW)) {
    if (old5h) out.fiveh = old5h;
    if (oldW) out.weekly = oldW;
    out.hasGemini = true;
    return;
  }

  // Нет раздельных окон и нет сопоставимого кэша: показываем как единую квоту (без обмана слота 5ч)
  out.quota = {
    pct: modelQuota.pct,
    reset: modelQuota.reset || '',
    label: 'Квота',
    window: 'model',
    isFallback: true,
  };
  out.hasGemini = true;
}

/** Извлекает живую эффективную квоту Gemini из ответа fetchAvailableModels (исключая tab-autocomplete). */
function parseModelsQuota(obj) {
  const models = obj && obj.models;
  if (!models || typeof models !== 'object') return null;
  const preferred = [
    'gemini-4-neon-high',
    'gemini-4-neon-medium',
    'gemini-4-carbon-high',
    'gemini-4-carbon-medium',
    'gemini-helium-high',
    'gemini-4-hydrogen-high',
    'gemini-4-hydrogen-medium',
    'gemini-4-hydrogen-sonar',
    'gemini-3.8-flash-tiered',
    'gemini-3-flash',
    'gemini-3.5-flash-lite',
    'gemini-3.1-flash-lite',
    'gemini-2.5-pro',
    'gemini-2.5-flash',
  ];
  const extractQuota = (m) => {
    const q = m && m.quotaInfo;
    if (!q || typeof q !== 'object') return null;
    if (typeof q.remainingFraction === 'number') {
      return { pct: q.remainingFraction, reset: q.resetTime || '' };
    }
    // Когда лимит модели исчерпан (0%), Google API иногда опускает remainingFraction и отдаёт только resetTime
    if (q.resetTime) {
      return { pct: 0, reset: q.resetTime };
    }
    return null;
  };
  for (const k of preferred) {
    const res = extractQuota(models[k]);
    if (res) return res;
  }
  let imageFallback = null;
  for (const k of Object.keys(models)) {
    if (/^tab_/i.test(k) || /autocomplete/i.test(k) || !/gemini/i.test(k)) continue;
    const res = extractQuota(models[k]);
    if (!res) continue;
    if (/image|banana/i.test(k)) {
      if (!imageFallback) imageFallback = res;
      continue;
    }
    return res;
  }
  return imageFallback;
}

/** Определяет доступность сторонних (Claude/GPT) моделей из ответа fetchAvailableModels. */
function parseModelsThirdParty(obj) {
  const models = obj && obj.models;
  if (!models || typeof models !== 'object') return null;
  let hasActive3p = false;
  let hasDisabled3p = false;
  for (const k of Object.keys(models)) {
    if (!/claude|gpt|anthropic|openai/i.test(k)) continue;
    if (/paygo-disabled/i.test(k)) hasDisabled3p = true;
    else hasActive3p = true;
  }
  if (hasActive3p) return true;
  if (hasDisabled3p) return false;
  return null;
}

/** Определяет доступность флагманских Gemini-моделей (Neon/Carbon) из ответа fetchAvailableModels. */
function parseModelsFrontier(obj) {
  const models = obj && obj.models;
  if (!models || typeof models !== 'object') return null;
  const keys = Object.keys(models);
  if (!keys.length) return null;
  for (const k of keys) {
    if (/neon|carbon/i.test(k) && !/paygo-disabled/i.test(k)) return true;
  }
  return false;
}

/** Определяет заголовок X-Aicode-Account-Track для запросов к Cloud Code API (критично для unified OAuth-клиента). */
function resolveAccountTrack(acc) {
  const m = String((acc && acc.auth_method) || '').trim().toLowerCase();
  if (m === 'business' || m === 'enterprise' || m === 'gcp') return 'business';
  return 'consumer';
}

/** Запрашивает метаданные тарифа и cloudaicompanionProject через loadCodeAssist (кэшируется на 6ч). */
async function fetchLoadCodeAssist(headers, email) {
  const body = JSON.stringify({
    metadata: { ideType: 'IDE_UNSPECIFIED', platform: 'PLATFORM_UNSPECIFIED', pluginType: 'GEMINI' },
  });
  let res = await requestJson(LOAD_CODE_ASSIST_URL, { method: 'POST', timeout: 9000, headers, body }).catch((e) => ({ err: e }));
  if (!res || res.err || res.status !== 200 || !res.json) {
    const primaryErr = (res && res.err && res.err.message) || (res && res.status ? ('HTTP ' + res.status) : 'empty');
    res = await requestJson(LOAD_CODE_ASSIST_FALLBACK_URL, { method: 'POST', timeout: 9000, headers, body }).catch((e) => ({ err: e }));
    if (!res || res.err || res.status !== 200 || !res.json) {
      const fbErr = (res && res.err && res.err.message) || (res && res.status ? ('HTTP ' + res.status) : 'empty');
      logDiag('lca-err:' + email, 'loadCodeAssist сбой для', email + ':', 'daily=' + primaryErr + ', prod=' + fbErr);
      return null;
    }
  }
  const j = res.json;
  const rawProj = j.cloudaicompanionProject;
  const projectId = typeof rawProj === 'string'
    ? rawProj.trim()
    : (rawProj && typeof rawProj.id === 'string' ? rawProj.id.trim() : '');
  const tierObj = (j.paidTier && (j.paidTier.id || j.paidTier.name)) ? j.paidTier : (j.currentTier || {});
  const plan = classifyPlan({
    tierId: tierObj.id || '',
    tierName: tierObj.name || tierObj.description || '',
    tierDescription: tierObj.description || '',
    isTrial: !!(tierObj.isTrial || j.isTrial),
    isWorkspaceUser: !!j.isWorkspaceUser,
    gcpManaged: !!j.gcpManaged,
    email,
  });
  const ineligibleCodes = Array.isArray(j.ineligibleTiers)
    ? j.ineligibleTiers.map((x) => x && x.reasonCode).filter(Boolean)
    : [];
  const hasTierData = !!(plan.accountKind || plan.planName || plan.planTierId || projectId);
  if (!hasTierData) {
    if (ineligibleCodes.length) {
      logDiag('lca-inelig:' + email, 'loadCodeAssist без тарифа для', email + ':', 'ineligible=' + ineligibleCodes.join(','));
    } else {
      logDiag('lca-empty:' + email, 'loadCodeAssist вернул пустые метаданные тарифа для', email);
    }
    return null;
  }
  return {
    projectId,
    accountKind: plan.accountKind,
    planName: plan.planName,
    planTierId: plan.planTierId,
    isTrial: !!plan.isTrial,
    isWorkspaceUser: !!j.isWorkspaceUser,
    gcpManaged: !!j.gcpManaged,
    planUpdated: Date.now(),
  };
}

async function directQuota(acc, existingCache, forcePlanRefresh) {
  const token = await refreshAccessToken(acc);
  const track = resolveAccountTrack(acc);
  const headers = {
    Authorization: 'Bearer ' + token,
    'User-Agent': getAgUserAgent(),
    'X-Aicode-Account-Track': track,
  };
  const prev = existingCache || {};
  const needPlan = !!forcePlanRefresh ||
    !prev.projectId ||
    !prev.accountKind ||
    !prev.planName ||
    (Date.now() - (prev.planUpdated || 0) > PLAN_REFRESH_MS);

  let planInfo = null;
  if (needPlan) {
    planInfo = await fetchLoadCodeAssist(headers, acc.email).catch(() => null);
    // Если аккаунт с auth_method=business не получил тир на business-треке — пробуем consumer-трек
    if (!planInfo && track !== 'consumer') {
      const consumerHeaders = Object.assign({}, headers, { 'X-Aicode-Account-Track': 'consumer' });
      const retryPlan = await fetchLoadCodeAssist(consumerHeaders, acc.email).catch(() => null);
      if (retryPlan) {
        planInfo = retryPlan;
        headers['X-Aicode-Account-Track'] = 'consumer';
      }
    }
  }
  const projectId = (planInfo && planInfo.projectId) || prev.projectId || '';
  const reqBody = projectId ? JSON.stringify({ project: projectId }) : '{}';

  const [sumRes, modRes] = await Promise.all([
    requestJson(QUOTA_URL, { method: 'POST', timeout: 9000, headers, body: reqBody }).catch((e) => ({ err: e })),
    requestJson(FETCH_MODELS_URL, { method: 'POST', timeout: 9000, headers, body: reqBody }).catch((e) => ({ err: e })),
  ]);

  const sumOk = sumRes && !sumRes.err && sumRes.status === 200;
  const modOk = modRes && !modRes.err && modRes.status === 200;

  if (!sumOk && !modOk) {
    const st = (sumRes && sumRes.status) || (modRes && modRes.status);
    if (st) throw new Error('quota HTTP ' + st);
    throw (sumRes && sumRes.err) || (modRes && modRes.err) || new Error('quota failed');
  }

  if (!sumOk) {
    const sumErr = (sumRes && sumRes.err && sumRes.err.message) || (sumRes && sumRes.status ? ('HTTP ' + sumRes.status) : 'failed');
    logDiag('sum-err:' + acc.email, 'retrieveUserQuotaSummary сбой для', acc.email + ':', sumErr, '(использую fallback fetchAvailableModels)');
  }

  const out = sumOk
    ? parseQuota(sumRes.json || {})
    : { fiveh: null, weekly: null, quota: null, hasGemini: false, claude: null, overageEnabled: false, fromBusinessAiCode: false, thirdPartyAllowed: null, hasGroups: false, allModelsFallback: false };
  if (out.allModelsFallback) {
    logDiag('sum-allmodels:' + acc.email, 'retrieveUserQuotaSummary вернул сводную группу All Models для', acc.email, '(client=' + (acc.oauth_client || (acc.unified ? 'unified' : 'legacy')) + ', track=' + headers['X-Aicode-Account-Track'] + ')');
  }
  if (modOk) {
    const gemModel = parseModelsQuota(modRes.json || {});
    if (gemModel && !out.hasGemini) {
      applyModelQuotaFallback(out, gemModel, prev);
    }
    const mod3p = parseModelsThirdParty(modRes.json || {});
    if (mod3p !== null && (out.thirdPartyAllowed === null || mod3p === true)) {
      out.thirdPartyAllowed = mod3p;
    }
    const modFrontier = parseModelsFrontier(modRes.json || {});
    if (modFrontier !== null) {
      out.frontierAllowed = modFrontier;
    }
  }
  if (planInfo) {
    out.accountKind = planInfo.accountKind || prev.accountKind || '';
    out.planName = planInfo.planName || prev.planName || '';
    out.planTierId = planInfo.planTierId || prev.planTierId || '';
    out.isTrial = !!(planInfo.isTrial || (prev.isTrial && prev.trialSource === 'dom'));
    out.projectId = projectId;
    out.planUpdated = planInfo.planUpdated;
  } else {
    out.accountKind = prev.accountKind || '';
    out.planName = prev.planName || '';
    out.planTierId = prev.planTierId || '';
    out.isTrial = !!prev.isTrial;
    out.projectId = projectId;
    out.planUpdated = prev.planUpdated || 0;
  }
  // Если loadCodeAssist не вернул план, но summary показал fromBusinessAiCode — помечаем как enterprise
  if (!out.accountKind && out.fromBusinessAiCode) {
    out.accountKind = 'enterprise';
    out.planName = out.planName || 'Enterprise';
  }
  return out;
}

// ---------------------------------------------------------------------------
// credential swap
// ---------------------------------------------------------------------------
function runCred(args, timeout) {
  return new Promise((resolve, reject) => {
    const full = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', CRED_PS1].concat(args);
    execFile(PS_EXE, full, { windowsHide: true, timeout: timeout || 30000 }, (err, stdout, stderr) => {
      if (err) return reject(new Error((stderr || err.message || '').trim().slice(0, 300)));
      const text = String(stdout).replace(/^\uFEFF/, '').trim();
      try {
        resolve(JSON.parse(text));
      } catch (e) {
        reject(new Error('bad credential helper output: ' + text.slice(0, 200)));
      }
    });
  });
}

async function readCredential() {
  const r = await runCred(['read']);
  if (r && r.ok === false) throw new Error(r.error || 'cred read failed');
  return r;
}

async function readCredentialMeta() {
  const r = await runCred(['read-meta']);
  if (!r || r.ok === false || !r.cred) throw new Error((r && r.error) || 'cred read-meta failed');
  return { target: r.target || '', cred: r.cred };
}

function makeTmpFile(prefix) {
  tmpSeq = (tmpSeq + 1) % 1000000;
  return path.join(SW_DATA, '.' + prefix + '_' + process.pid + '_' + Date.now() + '_' + tmpSeq + '.tmp');
}

async function writeCredentialBlob(blob, target) {
  const tmp = makeTmpFile('ag_blob');
  try {
    fs.mkdirSync(SW_DATA, { recursive: true });
    writeJson(tmp, blob);
    const args = target ? ['write', tmp, target] : ['write', tmp];
    const w = await runCred(args, 30000);
    if (w && w.ok === false) throw new Error(w.error || 'cred write failed');
    return w;
  } finally {
    try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch (e) { /* ignore */ }
  }
}

/** Атомарный read-modify-write токена активного аккаунта в Windows Credential Manager. */
async function patchCredentialToken(patch) {
  const tmp = makeTmpFile('ag_patch');
  try {
    fs.mkdirSync(SW_DATA, { recursive: true });
    writeJson(tmp, patch);
    const r = await runCred(['patch-token', tmp], 30000);
    if (!r || r.ok === false) throw new Error((r && r.error) || 'cred patch-token failed');
    return r;
  } finally {
    try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch (e) { /* ignore */ }
  }
}

/**
 * Проактивный Keep-Alive токена текущего активного аккаунта.
 * - Сначала сверяется с актуальным Credential Manager, чтобы не затереть токен, обновлённый самим Antigravity.
 * - Продлевает access_token за 12 минут до истечения (или принудительно при Error Unauthenticated в DOM).
 * - Выполняет атомарный read-modify-write в Credential Manager без перезагрузки окна и без сбоя promptBusy.
 */
async function keepAliveActiveToken(opts) {
  const options = opts || {};
  const force = !!options.force;
  const fromDomError = !!options.fromDomError;
  if (busy || keepAliveBusy || !state.active) return { status: 'idle' };

  keepAliveBusy = true;
  try {
    const { list } = loadAccounts();
    const acc = list.find((a) => a.email.toLowerCase() === state.active.toLowerCase());
    if (!acc) return { status: 'not_saved' };
    if (acc.auth_expired && !force) return { status: 'auth_expired' };

    let meta;
    try {
      meta = await readCredentialMeta();
    } catch (e) {
      return { status: 'cred_unreadable', error: e.message };
    }

    const cur = meta.cred;
    const curEmail = String((cur && cur.id_token_email) || '').trim();
    if (!curEmail || curEmail.toLowerCase() !== acc.email.toLowerCase()) {
      return { status: 'email_mismatch', currentEmail: curEmail };
    }

    // Если сам Antigravity уже обновил токен свежее нашего — сохраняем его себе
    if (saveLiveToken(cur)) {
      const reloaded = loadAccounts().list.find((a) => a.email.toLowerCase() === acc.email.toLowerCase());
      if (reloaded) Object.assign(acc, reloaded);
    }

    const liveExp = parseExpiryMs(cur.token && cur.token.expiry);
    const ttlMs = liveExp ? (liveExp - Date.now()) : 0;
    const expectedUnified = acc.oauth_client ? (acc.oauth_client === 'unified') : !!acc.unified;
    const hasCurUnified = typeof cur.unified === 'boolean';
    let unifiedMismatch = hasCurUnified ? (cur.unified !== expectedUnified) : true;
    const needsTokenRefresh = force || !liveExp || ttlMs <= KEEPALIVE_THRESHOLD_MS;

    // Если токен в Credential Manager свежий (> 12 минут) и флаг unified согласован — ничего не пишем
    if (!needsTokenRefresh && !unifiedMismatch) {
      return { status: 'fresh', ttlMs };
    }

    // Если обнаружено расхождение unified, но oauth_client ещё не был подтверждён Google (миграция со старой версии) —
    // верифицируем реальный клиент одним refresh, чтобы точно знать правильный unified
    const needClientVerify = unifiedMismatch && !acc.oauth_client;

    const accExp = parseExpiryMs(acc.expiry);
    const accTtlMs = accExp ? (accExp - Date.now()) : 0;
    if (force || needClientVerify || (needsTokenRefresh && (!acc.access_token || accTtlMs <= SWITCH_MIN_TTL_MS))) {
      await refreshAccessToken(acc, { minTtlMs: SWITCH_MIN_TTL_MS, force: true });
    }

    const verifiedUnified = acc.oauth_client ? (acc.oauth_client === 'unified') : !!acc.unified;
    unifiedMismatch = hasCurUnified ? (cur.unified !== verifiedUnified) : true;

    // Если после верификации выяснилось, что флаг на самом деле совпадает и токен свежий — выходим без записи
    if (!needsTokenRefresh && !unifiedMismatch) {
      return { status: 'fresh', ttlMs };
    }

    const patchPayload = {
      expected_email: acc.email,
      access_token: acc.access_token,
      expiry: normalizeExpiryIso(acc.expiry),
      refresh_token: acc.refresh_token,
      unified: verifiedUnified,
      target: meta.target || undefined,
      force: force,
    };

    const res = await patchCredentialToken(patchPayload);
    if (res.skipped) {
      if (res.reason === 'cred_is_fresher' && res.cred) {
        saveLiveToken(res.cred);
      }
      return { status: 'skipped', reason: res.reason };
    }

    if (res.unified_fixed && !res.token_updated) {
      log(
        'keep-alive: исправлен флаг unified в Credential Manager для',
        acc.email,
        '(' + String(cur.unified) + ' -> ' + String(verifiedUnified) + ')'
      );
    } else {
      log(
        (fromDomError ? 'auth-recover' : 'keep-alive') + ': обновлён access_token для',
        acc.email,
        '(client=' + (acc.oauth_client || (verifiedUnified ? 'unified' : 'legacy')) +
        (res.unified_fixed ? ', unified исправлен -> ' + verifiedUnified : '') +
        ', до ' + patchPayload.expiry + ')'
      );
    }

    // Мягко уведомляем LS без Page.reload (чтобы не сбросить чат). При активном промпте не дёргаем LS без крайней необходимости.
    const promptActive = await checkPromptBusy();
    if (!promptActive || fromDomError) {
      lsRpc('GetAuthStatus', {}, 10000).catch(() => {});
    }

    return { status: 'updated', expiry: patchPayload.expiry, unifiedFixed: !!res.unified_fixed };
  } catch (e) {
    if (e && e.code === 'INVALID_GRANT') {
      return { status: 'invalid_grant', error: e.message };
    }
    log('keep-alive ошибка для', state.active + ':', (e && e.message) || e);
    return { status: 'error', error: (e && e.message) || String(e) };
  } finally {
    keepAliveBusy = false;
  }
}

async function switchAccount(email) {
  const { list } = loadAccounts();
  const acc = list.find((a) => a.email === email);
  if (!acc) throw new Error('аккаунт не сохранён');
  if (acc.auth_expired) {
    throw makeOAuthError('Сессия аккаунта истекла — требуется повторный вход', 'INVALID_GRANT', 400, 'invalid_grant');
  }

  // Перед переключением гарантируем запас жизни access_token >= 15 минут (и фиксируем рабочий OAuth-клиент)
  await refreshAccessToken(acc, { minTtlMs: SWITCH_MIN_TTL_MS });

  const meta = await readCredentialMeta();
  const cur = meta.cred;
  saveLiveToken(cur); // бережно сохраняем свежий токен уходящего аккаунта (без перезатирания более нового)
  const writer = cur.writer_id || '';
  const expiryIso = normalizeExpiryIso(acc.expiry);
  const accUnified = acc.oauth_client ? (acc.oauth_client === 'unified') : !!acc.unified;

  // Собираем блоб строго из метаданных целевого аккаунта + системного writer_id (без утечки чужих полей уходящего аккаунта)
  const blob = Object.assign({}, acc.extra_meta || {}, {
    token: {
      access_token: acc.access_token,
      token_type: 'Bearer',
      refresh_token: acc.refresh_token,
      expiry: expiryIso,
    },
    auth_method: acc.auth_method || 'consumer',
    unified: accUnified,
    id_token_email: email,
    writer_id: writer,
  });

  await writeCredentialBlob(blob, meta.target || '');

  // Перезапускаем Hub language_server сразу после записи нового токена в Credential Manager,
  // чтобы Antigravity поднял чистый LS без кэша прошлого аккаунта (admin_controls / tier / model configs).
  const lsRestart = await restartHubLanguageServer();
  lastSwitchLsInfo = lsRestart;

  // Подталкиваем LS прочитать/проверить авторизацию (для нового LS это мгновенный прогрев, для fallback — триггер перечитывания)
  lsRpc('GetAuthStatus', {}, 25000).catch(() => {});

  const deadline = Date.now() + SWITCH_TIMEOUT_MS;
  const pollStep = lsRestart.restarted ? 1000 : POLL_MS;
  let firstPoll = true;
  while (Date.now() < deadline) {
    await sleep(firstPoll && lsRestart.restarted ? 400 : pollStep);
    firstPoll = false;
    const now = await lsEmail();
    if (now && now.toLowerCase() === email.toLowerCase()) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// state building
// ---------------------------------------------------------------------------
/** Вычисляет снижение лимитов / переход в Trial между предыдущим и новым снимком кэша. */
function computeLimitDrop(prev, next, now) {
  const prevDrop = (prev && prev.limitDrop && typeof prev.limitDrop === 'object') ? prev.limitDrop : null;
  if (!prev || (!prev.updated && !prev.planName && !prev.isTrial)) return prevDrop;

  const p5 = (prev.fiveh && typeof prev.fiveh.pct === 'number' && isFinite(prev.fiveh.pct)) ? prev.fiveh.pct : null;
  const n5 = (next.fiveh && typeof next.fiveh.pct === 'number' && isFinite(next.fiveh.pct)) ? next.fiveh.pct : null;
  const pW = (prev.weekly && typeof prev.weekly.pct === 'number' && isFinite(prev.weekly.pct)) ? prev.weekly.pct : null;
  const nW = (next.weekly && typeof next.weekly.pct === 'number' && isFinite(next.weekly.pct)) ? next.weekly.pct : null;

  const d5 = (p5 !== null && n5 !== null) ? (n5 - p5) : null;
  const dW = (pW !== null && nW !== null) ? (nW - pW) : null;

  const becameTrial = !prev.isTrial && !!next.isTrial;
  const lostFrontier = prev.frontierAllowed === true && next.frontierAllowed === false;
  const lostThirdParty = prev.thirdPartyAllowed === true && next.thirdPartyAllowed === false;
  const lostFiveh = p5 !== null && n5 === null && !isCorporateKind(next.accountKind) && !!next.hasGemini;
  const elapsedMs = prev.updated ? (now - prev.updated) : Infinity;
  const sharpFivehDrop = d5 !== null && d5 <= -0.15 && elapsedMs <= 15 * 60 * 1000;
  const sharpWeeklyDrop = dW !== null && dW <= -0.10 && elapsedMs <= 15 * 60 * 1000;

  if (becameTrial || lostFrontier || lostThirdParty || lostFiveh || sharpFivehDrop || sharpWeeklyDrop) {
    const drop = {
      at: now,
      fivehFrom: p5,
      fivehTo: n5,
      fivehDelta: (d5 !== null && d5 < -0.0005) ? d5 : null,
      weeklyFrom: pW,
      weeklyTo: nW,
      weeklyDelta: (dW !== null && dW < -0.0005) ? dW : null,
      becameTrial: becameTrial || (!!prevDrop && !prevDrop.dismissedAt && !!prevDrop.becameTrial),
      lostFrontier: lostFrontier || (next.frontierAllowed === false && !!next.isTrial),
      lostThirdParty: lostThirdParty || (next.thirdPartyAllowed === false && !!next.isTrial),
      lostFiveh,
      dismissedAt: 0,
    };
    return drop;
  }

  // Если недавно зафиксирован переход в Trial без дельты, а на следующем опросе (в течение 5 мин) пришла реальная просадка — дописываем дельту
  if (prevDrop && !prevDrop.dismissedAt && prevDrop.becameTrial && (now - (prevDrop.at || 0)) <= 5 * 60 * 1000) {
    const upd5 = (prevDrop.fivehFrom != null && n5 !== null && (n5 - prevDrop.fivehFrom) < -0.005)
      ? (n5 - prevDrop.fivehFrom) : prevDrop.fivehDelta;
    const updW = (prevDrop.weeklyFrom != null && nW !== null && (nW - prevDrop.weeklyFrom) < -0.005)
      ? (nW - prevDrop.weeklyFrom) : prevDrop.weeklyDelta;
    if (upd5 !== prevDrop.fivehDelta || updW !== prevDrop.weeklyDelta) {
      return Object.assign({}, prevDrop, {
        fivehTo: n5,
        fivehDelta: upd5,
        weeklyTo: nW,
        weeklyDelta: updW,
      });
    }
  }
  return prevDrop;
}

function cacheQuota(email, q, deferSave) {
  const c = loadCache();
  const prev = c.accounts[email] || {};
  const now = Date.now();
  const promptLog = prunePromptLog(prev.promptLog, now);
  const exhaustedActive = isExhaustedActive(prev, now);
  const nextPlanName = q.planName || prev.planName || '';
  const nextAccountKind = q.accountKind || prev.accountKind || '';
  const nextThirdParty = typeof q.thirdPartyAllowed === 'boolean'
    ? q.thirdPartyAllowed
    : (typeof prev.thirdPartyAllowed === 'boolean' ? prev.thirdPartyAllowed : null);
  const nextFrontier = typeof q.frontierAllowed === 'boolean'
    ? q.frontierAllowed
    : (typeof prev.frontierAllowed === 'boolean' ? prev.frontierAllowed : null);
  const restrictedPro = nextAccountKind === 'consumer' && /^ai\s+pro$/i.test(nextPlanName) &&
    (nextFrontier === false || nextThirdParty === false);
  const nextIsTrial = !!(q.isTrial || prev.isTrial || restrictedPro);
  const nextTrialSource = q.trialSource
    || (q.isTrial ? 'api' : (prev.trialSource || (restrictedPro ? 'models' : '')));
  const next = {
    fiveh: q.fiveh !== undefined ? q.fiveh : (prev.fiveh || null),
    weekly: q.weekly !== undefined ? q.weekly : (prev.weekly || null),
    quota: q.quota !== undefined ? q.quota : (prev.quota || null),
    hasGemini: q.hasGemini !== undefined ? !!q.hasGemini : !!prev.hasGemini,
    claude: q.claude !== undefined ? (q.claude || null) : (prev.claude || null),
    updated: now,
    broken: false,
    accountKind: nextAccountKind,
    planName: nextPlanName,
    planTierId: q.planTierId || prev.planTierId || '',
    isTrial: nextIsTrial,
    trialSource: nextIsTrial ? nextTrialSource : '',
    projectId: q.projectId || prev.projectId || '',
    planUpdated: q.planUpdated || prev.planUpdated || 0,
    thirdPartyAllowed: nextThirdParty,
    frontierAllowed: nextFrontier,
    overageEnabled: typeof q.overageEnabled === 'boolean'
      ? q.overageEnabled
      : !!prev.overageEnabled,
    exhaustedUntil: exhaustedActive ? prev.exhaustedUntil : '',
    exhaustedReason: exhaustedActive ? (prev.exhaustedReason || '') : '',
    exhaustedAt: exhaustedActive ? (prev.exhaustedAt || 0) : 0,
    promptLog,
    limitDrop: null,
  };
  next.limitDrop = computeLimitDrop(prev, next, now);
  c.accounts[email] = next;
  if (!deferSave) saveCache(c);
  return next;
}

/** Регистрирует отправленный промпт для аккаунта в скользящем логе 5ч/24ч (с антидублем). */
function recordPromptForAccount(email, ts) {
  if (!email) return false;
  const now = typeof ts === 'number' && isFinite(ts) ? ts : Date.now();
  const c = loadCache();
  const prev = c.accounts[email] || {};
  const list = prunePromptLog(prev.promptLog, now);
  if (list.length > 0 && (now - list[list.length - 1]) < PROMPT_DEDUP_MS) {
    return false;
  }
  list.push(now);
  prev.promptLog = list;
  c.accounts[email] = prev;
  saveCache(c);
  const usage = computeUsageStats(list, now);
  const row = state.accounts.find((x) => x.email === email);
  if (row) row.usage = usage;
  return true;
}

/** Помечает аккаунт как исчерпавший лимит модели (реактивный 429 / RESOURCE_EXHAUSTED). */
function setAccountExhausted(email, resetIso, reason) {
  if (!email) return null;
  const now = Date.now();
  let t = resetIso ? Date.parse(String(resetIso)) : NaN;
  if (!isFinite(t) || t <= now) {
    t = now + DEFAULT_EXHAUSTED_COOLDOWN_MS;
  }
  const iso = new Date(t).toISOString();
  const cleanReason = String(reason || '').trim().slice(0, 140);
  const c = loadCache();
  const prev = c.accounts[email] || {};
  prev.exhaustedUntil = iso;
  prev.exhaustedReason = cleanReason;
  prev.exhaustedAt = now;
  c.accounts[email] = prev;
  saveCache(c);
  const row = state.accounts.find((x) => x.email === email);
  if (row) {
    row.availability = 'exhausted';
    row.exhaustedUntil = iso;
    row.exhaustedReason = cleanReason;
  }
  return { exhaustedUntil: iso, exhaustedReason: cleanReason };
}

/** Сбрасывает статус исчерпания квоты аккаунта вручную или по истечении окна. */
function clearAccountExhausted(email) {
  if (!email) return false;
  const c = loadCache();
  const prev = c.accounts[email];
  let changed = false;
  if (prev && (prev.exhaustedUntil || prev.exhaustedReason || prev.exhaustedAt)) {
    prev.exhaustedUntil = '';
    prev.exhaustedReason = '';
    prev.exhaustedAt = 0;
    saveCache(c);
    changed = true;
  }
  const row = state.accounts.find((x) => x.email === email);
  if (row) {
    if (row.exhaustedUntil || row.availability === 'exhausted') changed = true;
    row.availability = 'ready';
    row.exhaustedUntil = '';
    row.exhaustedReason = '';
  }
  return changed;
}

/** A saved account can lose its Antigravity licence (HTTP 403): remember that. */
function markAccountBroken(email, broken, deferSave) {
  const c = loadCache();
  if (!c.accounts[email]) c.accounts[email] = {};
  c.accounts[email].broken = !!broken;
  if (!deferSave) saveCache(c);
}

function fromCache(email) {
  const c = loadCache();
  const v = c.accounts[email];
  const now = Date.now();
  if (!v) {
    return {
      fiveh: null,
      weekly: null,
      quota: null,
      hasGemini: false,
      claude: null,
      updated: 0,
      broken: false,
      accountKind: '',
      planName: '',
      planTierId: '',
      isTrial: false,
      trialSource: '',
      projectId: '',
      planUpdated: 0,
      thirdPartyAllowed: null,
      frontierAllowed: null,
      overageEnabled: false,
      limitDrop: null,
      availability: 'ready',
      exhaustedUntil: '',
      exhaustedReason: '',
      usage: { count5h: 0, count24h: 0, lastAt: 0 },
      source: 'none',
    };
  }
  const exActive = isExhaustedActive(v, now);
  if (!exActive && (v.exhaustedUntil || v.exhaustedReason)) {
    v.exhaustedUntil = '';
    v.exhaustedReason = '';
    v.exhaustedAt = 0;
  }
  return {
    fiveh: v.hasGemini ? dropExpired(v.fiveh) : null,
    weekly: v.hasGemini ? dropExpired(v.weekly) : null,
    quota: v.hasGemini ? dropExpired(v.quota) : null,
    hasGemini: !!v.hasGemini,
    claude: v.claude || null,
    updated: v.updated || 0,
    broken: !!v.broken,
    accountKind: v.accountKind || '',
    planName: v.planName || '',
    planTierId: v.planTierId || '',
    isTrial: !!v.isTrial,
    trialSource: v.trialSource || '',
    projectId: v.projectId || '',
    planUpdated: v.planUpdated || 0,
    thirdPartyAllowed: typeof v.thirdPartyAllowed === 'boolean' ? v.thirdPartyAllowed : null,
    frontierAllowed: typeof v.frontierAllowed === 'boolean' ? v.frontierAllowed : null,
    overageEnabled: !!v.overageEnabled,
    limitDrop: (v.limitDrop && typeof v.limitDrop === 'object') ? v.limitDrop : null,
    availability: exActive ? 'exhausted' : 'ready',
    exhaustedUntil: exActive ? v.exhaustedUntil : '',
    exhaustedReason: exActive ? (v.exhaustedReason || '') : '',
    usage: computeUsageStats(v.promptLog, now),
    source: 'cache',
  };
}

async function buildStateBase() {
  const { list } = loadAccounts();
  const lsStatus = await lsUserStatus();
  let active = lsStatus.email || '';
  if (!active) {
    // language server unreachable: the credential blob still names the signed-in account
    try {
      const cred = await readCredential();
      active = (cred && cred.id_token_email) || '';
    } catch (e) { /* ignore */ }
  }
  if (!active) active = state.active || '';
  const activeLower = active.toLowerCase();
  const matchedActive = list.find((a) => a.email.toLowerCase() === activeLower);
  const nextActive = matchedActive ? matchedActive.email : active;
  if (state.active && nextActive && state.active.toLowerCase() !== nextActive.toLowerCase()) {
    // Если аккаунт сменился извне (без doSwitch), дочитываем хвост transcript.jsonl на старый аккаунт до смены
    syncUsageLedger(list.map((a) => a.email));
    prevActiveEmail = state.active;
  }
  state.active = nextActive;
  syncUsageLedger(list.map((a) => a.email));
  let lsOk = false;
  let ledgerCalibDirty = false;
  const out = [];
  for (const acc of list) {
    let q = null;
    if (activeLower && acc.email.toLowerCase() === activeLower) {
      try {
        const sum = await lsQuota();
        const prevCached = loadCache().accounts[acc.email];
        // Подхватываем план, 3P-флаг и per-model квоту из GetUserStatus для активного аккаунта
        if (!sum.hasGemini && lsStatus.modelsQuota) {
          applyModelQuotaFallback(sum, lsStatus.modelsQuota, prevCached);
        }
        if (lsStatus.accountKind) sum.accountKind = lsStatus.accountKind;
        if (lsStatus.planName) sum.planName = lsStatus.planName;
        if (lsStatus.planTierId) sum.planTierId = lsStatus.planTierId;
        if (lsStatus.isTrial) sum.isTrial = true;
        if (sum.thirdPartyAllowed === null && lsStatus.thirdPartyAllowed !== null) {
          sum.thirdPartyAllowed = lsStatus.thirdPartyAllowed;
        }
        if (lsStatus.frontierAllowed !== null) {
          sum.frontierAllowed = lsStatus.frontierAllowed;
        }
        if (!sum.accountKind && sum.fromBusinessAiCode) {
          sum.accountKind = 'enterprise';
          sum.planName = sum.planName || 'Enterprise';
        }
        if (sum.accountKind || sum.planName) sum.planUpdated = Date.now();
        if (!sum.hasGemini && prevCached && prevCached.hasGemini && !isCorporateKind(sum.accountKind || prevCached.accountKind)) {
          const keep5h = dropExpired(prevCached.fiveh);
          const keepW = dropExpired(prevCached.weekly);
          const keepQ = dropExpired(prevCached.quota);
          if (keep5h || keepW || keepQ) {
            sum.fiveh = keep5h;
            sum.weekly = keepW;
            sum.quota = keepQ;
            sum.hasGemini = true;
          }
        }
        cacheQuota(acc.email, sum);
        q = fromCache(acc.email);
        lsOk = true;
      } catch (e) {
        q = null;
      }
    }
    if (!q) {
      q = fromCache(acc.email);
    }
    const row = {
      email: acc.email,
      fiveh: q.fiveh,
      weekly: q.weekly,
      quota: q.quota || null,
      claude: q.claude || null,
      updated: q.updated || 0,
      broken: !!q.broken,
      needsAuth: false,
      authExpired: !!acc.auth_expired,
      authError: acc.auth_error || '',
      oauthClient: acc.oauth_client || (acc.unified ? 'unified' : 'legacy'),
      accountKind: q.accountKind || '',
      planName: q.planName || '',
      planTierId: q.planTierId || '',
      isTrial: !!q.isTrial,
      trialSource: q.trialSource || '',
      projectId: q.projectId || '',
      thirdPartyAllowed: q.thirdPartyAllowed,
      frontierAllowed: q.frontierAllowed,
      overageEnabled: !!q.overageEnabled,
      limitDrop: q.limitDrop || null,
      availability: q.availability || 'ready',
      exhaustedUntil: q.exhaustedUntil || '',
      exhaustedReason: q.exhaustedReason || '',
      usage: q.usage || { count5h: 0, count24h: 0, lastAt: 0 },
      estimated: false,
      calibrationSource: '',
      estMeta: null,
    };
    if (calibrateFromConsumerRow(row)) ledgerCalibDirty = true;
    out.push(row);
  }
  if (ledgerCalibDirty) saveUsageLedger();
  for (const row of out) {
    applyEstimatedQuotaToRow(row);
  }
  // Добавляем синхронизированные из Gemini аккаунты, у которых ещё нет OAuth-токена AG
  const synced = store.getSyncedEmails();
  for (const em of synced) {
    const low = em.toLowerCase();
    if (out.some((x) => x.email.toLowerCase() === low)) continue;
    out.push({
      email: em,
      fiveh: null,
      weekly: null,
      quota: null,
      claude: null,
      updated: 0,
      broken: false,
      needsAuth: true,
      authExpired: false,
      authError: '',
      oauthClient: '',
      accountKind: '',
      planName: '',
      planTierId: '',
      isTrial: false,
      trialSource: '',
      projectId: '',
      thirdPartyAllowed: null,
      frontierAllowed: null,
      overageEnabled: false,
      limitDrop: null,
      availability: 'ready',
      exhaustedUntil: '',
      exhaustedReason: '',
      usage: { count5h: 0, count24h: 0, lastAt: 0 },
      estimated: false,
      calibrationSource: '',
      estMeta: null,
    });
  }
  state.accounts = out;
  state.modules = store.getModules();
  return lsOk;
}

/** Live Google requests for non-active accounts (and active only if LS failed). Needs working network / VPN. */
async function tryOnlineQuotas(skipEmail, forcePlanRefresh) {
  const { list } = loadAccounts();
  let activeFresh = false;
  let cacheDirty = false;
  let ledgerDirty = false;
  const skipLower = skipEmail ? skipEmail.toLowerCase() : '';
  await Promise.all(
    list.map(async (acc) => {
      if (skipLower && acc.email.toLowerCase() === skipLower) return;
      // Не долбим Google API каждые 30 секунд для аккаунтов с отозванным refresh_token (invalid_grant)
      if (acc.auth_expired) return;
      try {
        const existing = loadCache().accounts[acc.email] || {};
        const q = await directQuota(acc, existing, forcePlanRefresh);
        const freshFiveh = q.hasGemini ? dropExpired(q.fiveh) : null;
        const freshWeekly = q.hasGemini ? dropExpired(q.weekly) : null;
        const freshQuota = q.hasGemini ? dropExpired(q.quota) : null;
        const hasFreshSplit = !!(freshFiveh || freshWeekly);
        const oldFiveh = existing.hasGemini ? dropExpired(existing.fiveh) : null;
        const oldWeekly = existing.hasGemini ? dropExpired(existing.weekly) : null;
        const oldQuota = existing.hasGemini ? dropExpired(existing.quota) : null;
        const hasValidOldSplit = !!(oldFiveh || oldWeekly);
        const isWeakFallbackQuota = !!(
          freshQuota &&
          (freshQuota.window === 'model' || freshQuota.isFallback || q.allModelsFallback) &&
          !freshQuota.reset &&
          typeof freshQuota.pct === 'number' &&
          freshQuota.pct >= 0.995
        );
        // Защищаем валидный split-кэш (fiveh/weekly) от затирания слабым fallback-ответом "Квота — 100%" без таймера сброса;
        // если же пришёл полноценный split — сбрасываем старый fallback-слот quota.
        const preserveOldSplit = !hasFreshSplit && hasValidOldSplit && (!freshQuota || isWeakFallbackQuota);
        const cleanExistingClaude = (
          existing.claude &&
          !(existing.claude.quota && !existing.claude.fiveh && !existing.claude.weekly &&
            /gemini/i.test(String(existing.claude.quota.window || existing.claude.quota.label || '')))
        ) ? existing.claude : null;
        const nextThirdParty = typeof q.thirdPartyAllowed === 'boolean'
          ? q.thirdPartyAllowed
          : (typeof existing.thirdPartyAllowed === 'boolean' ? existing.thirdPartyAllowed : null);
        const merged = {
          fiveh: hasFreshSplit ? (freshFiveh || oldFiveh) : (preserveOldSplit ? oldFiveh : null),
          weekly: hasFreshSplit ? (freshWeekly || oldWeekly) : (preserveOldSplit ? oldWeekly : null),
          quota: (hasFreshSplit || preserveOldSplit) ? null : (freshQuota || oldQuota),
          hasGemini: !!(q.hasGemini || existing.hasGemini),
          claude: nextThirdParty === false ? null : (q.claude || cleanExistingClaude || null),
          accountKind: q.accountKind || existing.accountKind || '',
          planName: q.planName || existing.planName || '',
          planTierId: q.planTierId || existing.planTierId || '',
          isTrial: !!(q.isTrial || existing.isTrial),
          trialSource: q.isTrial ? 'api' : (existing.trialSource || ''),
          projectId: q.projectId || existing.projectId || '',
          planUpdated: q.planUpdated || existing.planUpdated || 0,
          thirdPartyAllowed: nextThirdParty,
          frontierAllowed: typeof q.frontierAllowed === 'boolean'
            ? q.frontierAllowed
            : (typeof existing.frontierAllowed === 'boolean' ? existing.frontierAllowed : null),
          overageEnabled: typeof q.overageEnabled === 'boolean' ? q.overageEnabled : !!existing.overageEnabled,
        };
        cacheQuota(acc.email, merged, true);
        cacheDirty = true;
        const snap = fromCache(acc.email);
        const row = state.accounts.find((x) => x.email === acc.email);
        if (row) {
          row.fiveh = snap.fiveh;
          row.weekly = snap.weekly;
          row.quota = snap.quota;
          row.claude = snap.claude;
          row.updated = snap.updated;
          row.broken = false;
          row.authExpired = false;
          row.authError = '';
          row.accountKind = snap.accountKind;
          row.planName = snap.planName;
          row.planTierId = snap.planTierId;
          row.isTrial = snap.isTrial;
          row.trialSource = snap.trialSource;
          row.projectId = snap.projectId;
          row.thirdPartyAllowed = snap.thirdPartyAllowed;
          row.frontierAllowed = snap.frontierAllowed;
          row.overageEnabled = snap.overageEnabled;
          row.limitDrop = snap.limitDrop;
          row.availability = snap.availability;
          row.exhaustedUntil = snap.exhaustedUntil;
          row.exhaustedReason = snap.exhaustedReason;
          row.usage = snap.usage;
          row.estimated = false;
          if (calibrateFromConsumerRow(row)) ledgerDirty = true;
        }
        if (acc.email === state.active) activeFresh = true;
      } catch (e) {
        const msg = String((e && e.message) || e);
        const row = state.accounts.find((x) => x.email === acc.email);
        if (e && e.code === 'INVALID_GRANT') {
          if (row) {
            row.authExpired = true;
            row.authError = 'invalid_grant';
          }
        } else if (row && /403/.test(msg)) {
          row.broken = true;
          markAccountBroken(acc.email, true, true);
          cacheDirty = true;
        }
        log('quota ' + acc.email + ': ' + msg.slice(0, 120));
      }
    })
  );
  if (cacheDirty) saveCache(loadCache());
  if (ledgerDirty) saveUsageLedger();
  // Пересчитываем расчётные полоски для всех корпоративных аккаунтов (после обновления планов и калибровки)
  for (const row of state.accounts) {
    applyEstimatedQuotaToRow(row);
  }
  return activeFresh;
}

// ---------------------------------------------------------------------------
// updates (GitHub releases)
// ---------------------------------------------------------------------------
function cmpVersion(a, b) {
  const pa = String(a).replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b).replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] || 0;
    const y = pb[i] || 0;
    if (x !== y) return x > y ? 1 : -1;
  }
  return 0;
}

async function checkUpdates() {
  try {
    const res = await requestJson(UPDATE_API, {
      timeout: 12000,
      headers: { 'User-Agent': 'AG+G-Switcher', Accept: 'application/vnd.github+json' },
    });
    if (res.status !== 200 || !res.json) {
      log('update check: HTTP', res.status);
      return;
    }
    const remote = String(res.json.tag_name || res.json.name || '').replace(/^v/i, '');
    if (!remote || cmpVersion(remote, VERSION) <= 0) {
      if (state.update) {
        state.update = null;
        await pushState();
      }
      return;
    }
    const assets = res.json.assets || [];
    const asset = assets.find((a) => /\.zip$/i.test(String(a.name))) || assets[0];
    if (!asset) return;
    state.update = {
      version: remote,
      url: asset.browser_download_url,
      size: asset.size || 0,
    };
    log('update available:', remote, 'current', VERSION);
    await pushState();
  } catch (e) {
    log('update check failed:', e.message);
  }
}

function downloadFile(url, dest, onProgress) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const mod = u.protocol === 'http:' ? http : https;
    const req = mod.get(
      {
        hostname: u.hostname,
        port: u.port || (u.protocol === 'http:' ? 80 : 443),
        path: u.pathname + u.search,
        headers: { 'User-Agent': 'AG+G-Switcher' },
        rejectUnauthorized: false,
        timeout: 120000,
      },
      (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          downloadFile(res.headers.location, dest, onProgress).then(resolve, reject);
          return;
        }
        if (res.statusCode !== 200) {
          res.resume();
          reject(new Error('HTTP ' + res.statusCode));
          return;
        }
        const total = parseInt(res.headers['content-length'] || '0', 10);
        let got = 0;
        const out = fs.createWriteStream(dest);
        res.on('data', (chunk) => {
          got += chunk.length;
          if (total && onProgress) onProgress(Math.min(100, Math.round((got / total) * 100)));
        });
        res.pipe(out);
        out.on('finish', () => out.close(() => resolve(dest)));
        out.on('error', reject);
      }
    );
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
  });
}

function extractZip(zip, dest) {
  return new Promise((resolve, reject) => {
    const cmd =
      "Expand-Archive -LiteralPath '" + String(zip).replace(/'/g, "''") + "' -DestinationPath '" +
      String(dest).replace(/'/g, "''") + "' -Force";
    execFile(
      PS_EXE,
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', cmd],
      { windowsHide: true, timeout: 180000 },
      (err, stdout, stderr) => {
        if (err) reject(new Error((stderr || err.message || '').trim().slice(0, 300)));
        else resolve();
      }
    );
  });
}

function psQuote(s) {
  return "'" + String(s).replace(/'/g, "''") + "'";
}

function buildApplyScript(waitPid, target, stage, exe) {
  return [
    "$ErrorActionPreference = 'SilentlyContinue'",
    '$WaitPid = ' + waitPid,
    '$Target = ' + psQuote(target),
    '$Stage = ' + psQuote(stage),
    '$Exe = ' + psQuote(exe),
    'try { Wait-Process -Id $WaitPid -Timeout 120 } catch { }',
    'Start-Sleep -Milliseconds 900',
    'robocopy $Stage $Target /E /COPY:DAT /R:5 /W:1 /NFL /NDL /NJH /NJS | Out-Null',
    'Start-Sleep -Milliseconds 400',
    'Start-Process -FilePath $Exe -WorkingDirectory $Target',
  ].join('\r\n');
}

/** Starts a fully detached process (survives the daemon exit) via the WMI process service. */
function startDetached(commandLine) {
  return new Promise((resolve, reject) => {
    const psCmd =
      'Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{CommandLine=' +
      psQuote(commandLine) + '} | Out-Null';
    execFile(
      PS_EXE,
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', psCmd],
      { windowsHide: true, timeout: 20000 },
      (err, stdout, stderr) => {
        if (err) reject(new Error((stderr || err.message || '').trim().slice(0, 300)));
        else resolve();
      }
    );
  });
}

async function doUpdate() {
  if (busy || !state.update) return;
  busy = true;
  state.updateBusy = true;
  state.updateProgress = 0;
  state.updateError = '';
  await pushState();
  try {
    const dir = path.join(SW_DATA, 'update');
    fs.mkdirSync(dir, { recursive: true });
    const zip = path.join(dir, 'update.zip');
    const stage = path.join(dir, 'new');
    if (fs.existsSync(stage)) fs.rmSync(stage, { recursive: true, force: true });
    log('downloading update', state.update.version, state.update.url);
    let lastPushed = -10;
    await downloadFile(state.update.url, zip, (p) => {
      state.updateProgress = p;
      if (p - lastPushed >= 5 || p === 100) {
        lastPushed = p;
        pushState();
      }
    });
    log('extracting update');
    await extractZip(zip, stage);
    let root = stage;
    const entries = fs.readdirSync(stage);
    if (entries.length === 1 && fs.statSync(path.join(stage, entries[0])).isDirectory()) {
      root = path.join(stage, entries[0]);
    }
    const target = path.resolve(__dirname, '..');
    const exe = path.join(target, 'AG+G Switcher.exe');
    const script = path.join(dir, 'apply_update.ps1');
    // PowerShell 5.1 reads BOM-less .ps1 as ANSI and breaks Cyrillic paths, so keep the BOM
    fs.writeFileSync(script, '\uFEFF' + buildApplyScript(process.pid, target, root, exe), 'utf8');
    fs.writeFileSync(path.join(SW_DATA, 'updated.flag'), state.update.version, 'utf8');
    log('spawning detached updater, target', target);
    await startDetached(
      'powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File "' + script + '"'
    );
    state.updateProgress = 100;
    await pushState();
    await sleep(800);
    process.exit(0);
  } catch (e) {
    state.updateError = 'Не удалось обновить: ' + e.message;
    state.updateBusy = false;
    state.updateProgress = 0;
    busy = false;
    log('update error:', e.message);
    await pushState();
  }
}

// ---------------------------------------------------------------------------
// CDP
// ---------------------------------------------------------------------------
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
      ws.onopen = () => {
        clearTimeout(timer);
        resolve(c);
      };
      ws.onerror = (e) => {
        clearTimeout(timer);
        reject(new Error('cdp connect error'));
      };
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

  on(method, fn) {
    this.handlers[method] = fn;
  }

  send(method, params) {
    if (this.closed) return Promise.reject(new Error('cdp closed'));
    return new Promise((resolve, reject) => {
      const id = ++this.id;
      const timer = setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          reject(new Error('cdp timeout ' + method));
        }
      }, 60000);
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
  return r.result ? r.result.value : null;
}

let uiSource = '';

async function injectPanel() {
  if (injecting || !cdp || cdp.closed) return;
  injecting = true;
  try {
    if (!uiSource) uiSource = fs.readFileSync(UI_FILE, 'utf8');
    state.uiPrefs = store.getAgUiPrefs();
    await evaluate('window.__agSwitcherInitUi=' + JSON.stringify(state.uiPrefs) + ';\n' + uiSource);
    await pushState();
    log('panel injected');
  } catch (e) {
    log('inject failed:', e.message);
  } finally {
    injecting = false;
  }
}

/** The app shows a one-time "Security Notice & Data Use" dialog after an account change. */
async function ensureConsent() {
  for (let i = 0; i < 10; i++) {
    try {
      const clicked = await evaluate(
        "(()=>{const b=[...document.querySelectorAll('button')].find(e=>(e.innerText||'').trim()==='Accept and continue');" +
        "if(b){b.click();return true}return false})()"
      );
      if (clicked) {
        log('accepted security notice');
        return;
      }
    } catch (e) { /* ignore */ }
    await sleep(1500);
  }
}

async function pushState() {
  if (!cdp || cdp.closed) return;
  state.imageQuota = activeQuota();
  state.modules = store.getModules();
  state.uiPrefs = store.getAgUiPrefs();
  Object.assign(state, updater.getState());
  try {
    await evaluate('window.__agSwitcher && window.__agSwitcher.update(' + JSON.stringify(state) + ')');
  } catch (e) { /* ignore */ }
}

function saveAddedAccount(email, tokenObj, authMethod, clientOrUnified, extraMeta) {
  const data = readAccountsEncryptedSync();
  data.accounts = data.accounts || {};
  const existingKey = Object.keys(data.accounts).find((k) => k.toLowerCase() === String(email).toLowerCase());
  const targetKey = existingKey || email;
  const prev = data.accounts[targetKey] || {};
  const prevBlob = prev.cred_blob || {};
  const client = normalizeOAuthClient(clientOrUnified);
  const blob = {
    token: Object.assign({}, tokenObj, {
      token_type: (tokenObj && tokenObj.token_type) || 'Bearer',
      expiry: normalizeExpiryIso(tokenObj && tokenObj.expiry) || (tokenObj && tokenObj.expiry) || '',
    }),
    auth_method: authMethod || prevBlob.auth_method || 'consumer',
    id_token_email: targetKey,
    auth_expired: false,
    auth_error: '',
  };
  if (extraMeta && typeof extraMeta === 'object' && Object.keys(extraMeta).length) {
    blob.extra_meta = Object.assign({}, prevBlob.extra_meta || {}, extraMeta);
  } else if (prevBlob.extra_meta && typeof prevBlob.extra_meta === 'object') {
    blob.extra_meta = prevBlob.extra_meta;
  }
  if (client) {
    blob.oauth_client = client;
    blob.unified = (client === 'unified');
  }
  data.accounts[targetKey] = Object.assign({}, prev, {
    email: targetKey,
    label: prev.label || targetKey,
    added_at: prev.added_at || new Date().toISOString().slice(0, 16).replace('T', ' '),
    cred_blob: blob,
  });
  writeAccountsEncryptedSync(data);
  markAccountBroken(targetKey, false);
  store.registerEmail(targetKey, true, 'ag');
  return targetKey;
}

async function addCurrentAccount() {
  const meta = await readCredentialMeta();
  const cred = meta.cred;
  if (!cred || !cred.id_token_email || !cred.token || !cred.token.refresh_token) {
    throw new Error('не удалось прочитать текущий токен из хранилища');
  }
  const email = cred.id_token_email;
  const client = typeof cred.unified === 'boolean'
    ? (cred.unified ? 'unified' : 'legacy')
    : (meta.target === 'gemini:antigravity-unified' ? 'unified' : 'legacy');
  saveAddedAccount(email, cred.token, cred.auth_method || 'consumer', client, extractExtraCredMeta(cred));
  return email;
}

function decodeJwtEmail(idToken) {
  try {
    const parts = String(idToken || '').split('.');
    if (parts.length < 2) return '';
    const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    return payload.email || '';
  } catch (e) {
    return '';
  }
}

function openExternalUrl(url) {
  log('opening external url:', String(url).slice(0, 80));
  execFile('explorer.exe', [String(url)], (err) => {
    // explorer.exe часто возвращает код 1 после передачи URL браузеру, это нормально
    if (err && err.code !== 1) log('openExternalUrl error:', err.message);
  });
}

function oauthHtml(title, body, ok) {
  const color = ok ? '#50FA7B' : '#FF5555';
  return '<!doctype html><html><head><meta charset="utf-8"><title>' + title + '</title>' +
    '<style>body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;' +
    'background:#1e1f29;color:#f8f8f2;font-family:system-ui,sans-serif}' +
    '.box{background:#282a36;border:1px solid rgba(255,255,255,.1);border-radius:14px;padding:28px 34px;' +
    'max-width:440px;text-align:center;box-shadow:0 18px 44px rgba(0,0,0,.45)}' +
    'h2{margin:0 0 10px;font-size:18px;color:' + color + '}p{margin:0;font-size:14px;opacity:.85;line-height:1.5}</style>' +
    '</head><body><div class="box"><h2>' + title + '</h2><p>' + body + '</p></div></body></html>';
}

function stopOAuthServer() {
  if (oauthTimer) { clearTimeout(oauthTimer); oauthTimer = null; }
  if (oauthServer) { try { oauthServer.close(); } catch (e) {} oauthServer = null; }
  if (state.oauthPending) {
    state.oauthPending = false;
  }
}

async function startOAuthAdd(hintEmail) {
  stopOAuthServer();
  state.error = '';
  state.oauthPending = true;
  await pushState();

  const server = http.createServer(async (req, res) => {
    try {
      const u = new URL(req.url || '/', 'http://127.0.0.1');
      if (u.pathname === '/start') {
        const port = server.address().port;
        const redirectUri = 'http://127.0.0.1:' + port + '/callback';
        const qObj = {
          client_id: CLIENT_ID,
          redirect_uri: redirectUri,
          response_type: 'code',
          scope: OAUTH_SCOPES,
          access_type: 'offline',
          prompt: 'consent select_account',
        };
        if (hintEmail) qObj.login_hint = String(hintEmail).trim();
        const params = new URLSearchParams(qObj);
        res.writeHead(302, { Location: OAUTH_AUTH_URL + '?' + params.toString() });
        res.end();
        return;
      }
      if (u.pathname !== '/callback') {
        res.writeHead(404); res.end('Not found'); return;
      }
      const errParam = u.searchParams.get('error');
      const code = u.searchParams.get('code');
      if (errParam || !code) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(oauthHtml('Вход отменён', 'Авторизация не завершена (' + (errParam || 'нет кода') + '). Можете закрыть вкладку.', false));
        stopOAuthServer();
        state.error = 'Авторизация отменена: ' + (errParam || 'нет кода');
        await pushState();
        return;
      }

      const port = server.address().port;
      const redirectUri = 'http://127.0.0.1:' + port + '/callback';
      const body = new URLSearchParams({
        code,
        client_id: CLIENT_ID,
        client_secret: CLIENT_SECRET,
        redirect_uri: redirectUri,
        grant_type: 'authorization_code',
      }).toString();

      const tokRes = await requestJson(TOKEN_URL, {
        method: 'POST',
        timeout: 15000,
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body,
      });

      if (tokRes.status !== 200 || !tokRes.json || !tokRes.json.refresh_token) {
        const errMsg = (tokRes.json && (tokRes.json.error_description || tokRes.json.error)) || ('HTTP ' + tokRes.status);
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(oauthHtml('Ошибка входа', 'Не удалось получить refresh_token: ' + errMsg, false));
        stopOAuthServer();
        state.error = 'Ошибка OAuth: ' + errMsg;
        await pushState();
        return;
      }

      const j = tokRes.json;
      let email = decodeJwtEmail(j.id_token);
      if (!email && j.access_token) {
        try {
          const ui = await requestJson('https://www.googleapis.com/oauth2/v2/userinfo', {
            timeout: 8000,
            headers: { Authorization: 'Bearer ' + j.access_token },
          });
          if (ui.status === 200 && ui.json && ui.json.email) email = ui.json.email;
        } catch (e) { /* ignore */ }
      }
      if (!email) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(oauthHtml('Ошибка входа', 'Не удалось определить email аккаунта.', false));
        stopOAuthServer();
        state.error = 'Не удалось определить email нового аккаунта.';
        await pushState();
        return;
      }

      const expiresIn = j.expires_in || 3600;
      const tokenObj = {
        access_token: j.access_token || '',
        token_type: j.token_type || 'Bearer',
        refresh_token: j.refresh_token,
        expiry: new Date(Date.now() + expiresIn * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z'),
      };
      // startOAuthAdd использует CLIENT_ID (legacy) — строго фиксируем oauth_client: 'legacy',
      // но не затираем ранее сохранённый auth_method (например для Workspace/Enterprise)
      const savedEmail = saveAddedAccount(email, tokenObj, '', 'legacy');
      log('added/reauthed account via OAuth (legacy):', savedEmail);

      // Если переавторизовали текущий активный аккаунт — сразу пробрасываем свежий токен в Credential Manager без перезагрузки окна
      if (state.active && state.active.toLowerCase() === savedEmail.toLowerCase()) {
        try {
          await patchCredentialToken({
            expected_email: savedEmail,
            access_token: tokenObj.access_token,
            refresh_token: tokenObj.refresh_token,
            expiry: tokenObj.expiry,
            unified: false,
            force: true,
          });
          lsRpc('GetAuthStatus', {}, 10000).catch(() => {});
          state.error = '';
          state.warn = 'Сессия ' + savedEmail + ' обновлена — можно продолжать работу в чате.';
        } catch (pe) {
          log('ошибка синхронизации нового OAuth-токена в Credential Manager:', pe.message);
        }
      }

      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(oauthHtml('Аккаунт добавлен', 'Аккаунт <b>' + savedEmail + '</b> сохранён в AG+G Switcher.<br>Эту вкладку можно закрыть.', true));
      stopOAuthServer();
      await refreshAll();
    } catch (e) {
      try {
        res.writeHead(500, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(oauthHtml('Ошибка', String(e.message || e), false));
      } catch (e2) { /* ignore */ }
      stopOAuthServer();
      state.error = 'Ошибка OAuth: ' + (e.message || e);
      await pushState();
    }
  });

  oauthServer = server;
  server.listen(0, '127.0.0.1', () => {
    const port = server.address().port;
    const startUrl = 'http://127.0.0.1:' + port + '/start';
    log('opening OAuth browser flow on port', port);
    openExternalUrl(startUrl);
  });

  oauthTimer = setTimeout(async () => {
    if (!oauthServer) return;
    stopOAuthServer();
    await pushState();
  }, 3 * 60 * 1000);
}

async function handleCommand(raw) {
  let msg;
  try { msg = JSON.parse(raw); } catch (e) { return; }
  if (msg.cmd === 'hello') {
    await pushState();
    if (!busy) refreshAll();
  } else if (msg.cmd === 'add') {
    if (busy) return;
    try {
      const email = await addCurrentAccount();
      log('added account', email);
      await refreshAll();
    } catch (e) {
      state.error = 'Не удалось добавить аккаунт: ' + e.message;
      await pushState();
    }
  } else if (msg.cmd === 'addOAuth') {
    if (busy) return;
    await startOAuthAdd(msg.email || '');
  } else if (msg.cmd === 'cancelOAuth') {
    stopOAuthServer();
    await pushState();
  } else if (msg.cmd === 'remove' && msg.email) {
    if (busy) return;
    const email = String(msg.email);
    const data = readAccountsEncryptedSync();
    if (data.accounts && data.accounts[email]) {
      delete data.accounts[email];
      writeAccountsEncryptedSync(data);
    }
    const c = loadCache();
    if (c.accounts && c.accounts[email]) {
      delete c.accounts[email];
      saveCache(c);
    }
    if (imageQuotas[email]) {
      delete imageQuotas[email];
      saveImageQuotas();
    }
    const ledger = loadUsageLedger();
    let ledgerChanged = false;
    if (ledger.accounts && ledger.accounts[email]) { delete ledger.accounts[email]; ledgerChanged = true; }
    if (ledger.consumerSnapshots && ledger.consumerSnapshots[email]) { delete ledger.consumerSnapshots[email]; ledgerChanged = true; }
    if (ledgerChanged) saveUsageLedger();
    if (state.pendingSwitch && state.pendingSwitch.email === email) {
      state.pendingSwitch = null;
      state.warn = '';
    }
    store.removeEmail(email, 'ag');
    log('removed account', email);
    await refreshAll();
  } else if (msg.cmd === 'toggleModule' && msg.module) {
    store.setModuleEnabled(String(msg.module), !!msg.enabled);
  } else if (msg.cmd === 'saveUiPrefs' && msg.prefs && typeof msg.prefs === 'object') {
    state.uiPrefs = store.saveAgUiPrefs(msg.prefs);
  } else if (msg.cmd === 'quitAll') {
    log('полный выход AG+G Switcher по запросу из AG UI');
    store.bus.emit('quitAll');
  } else if (msg.cmd === 'openUrl') {
    const u = String(msg.url || '');
    if (/^https:\/\/github\.com\/xRAYNERx\/antigravity-auto-switcher/i.test(u)) {
      openExternalUrl(u);
    }
  } else if (msg.cmd === 'quit') {
    // Отключаем только модуль Antigravity, оставляя Gemini работать (если он включён)
    log('отключение модуля AG из UI');
    store.setModuleEnabled('ag', false);
  } else if (msg.cmd === 'promptBusy') {
    state.promptBusy = !!msg.busy;
    if (!state.promptBusy && state.pendingSwitch && !busy && Date.now() - lastSwitchAt >= AUTO_COOLDOWN_MS) {
      const targetEmail = state.pendingSwitch.email;
      const reason = state.pendingSwitch.reason || '';
      if (!(await checkPromptBusy())) {
        log('deferred auto switch executing now (' + reason + '): target', targetEmail);
        await doSwitch(targetEmail, true);
      }
    }
  } else if (msg.cmd === 'switchNow') {
    if (busy || !state.pendingSwitch) return;
    await doSwitch(state.pendingSwitch.email, true);
  } else if (msg.cmd === 'cancelAutoSwitch') {
    autoSwitchDismissedFor = state.active || '';
    state.pendingSwitch = null;
    state.warn = 'Автопереключение отменено для текущего аккаунта.';
    await pushState();
  } else if (msg.cmd === 'trialDetected') {
    const email = state.active;
    if (!email) return;
    const c = loadCache();
    const prev = c.accounts[email] || {};
    const now = Date.now();
    const wasTrial = !!prev.isTrial;
    prev.isTrial = true;
    prev.trialSource = prev.trialSource || 'dom';
    if (!wasTrial || !prev.limitDrop || prev.limitDrop.dismissedAt) {
      const p5 = (prev.fiveh && typeof prev.fiveh.pct === 'number' && isFinite(prev.fiveh.pct)) ? prev.fiveh.pct : null;
      const pW = (prev.weekly && typeof prev.weekly.pct === 'number' && isFinite(prev.weekly.pct)) ? prev.weekly.pct : null;
      prev.limitDrop = {
        at: now,
        fivehFrom: p5,
        fivehTo: p5,
        fivehDelta: null,
        weeklyFrom: pW,
        weeklyTo: pW,
        weeklyDelta: null,
        becameTrial: true,
        lostFrontier: prev.frontierAllowed === false,
        lostThirdParty: prev.thirdPartyAllowed === false,
        lostFiveh: false,
        dismissedAt: 0,
      };
    }
    c.accounts[email] = prev;
    saveCache(c);
    const row = state.accounts.find((x) => x.email === email);
    if (row) {
      row.isTrial = true;
      row.trialSource = prev.trialSource;
      row.limitDrop = prev.limitDrop;
    }
    log('обнаружен статус Trial (UI) для', email);
    await pushState();
    if (!busy) {
      refreshAll(true).catch(() => {});
    }
  } else if (msg.cmd === 'dismissLimitDrop') {
    const targetEmail = String(msg.email || state.active || '');
    if (!targetEmail) return;
    const c = loadCache();
    if (c.accounts[targetEmail] && c.accounts[targetEmail].limitDrop) {
      c.accounts[targetEmail].limitDrop.dismissedAt = Date.now();
      saveCache(c);
    }
    const row = state.accounts.find((x) => x.email === targetEmail);
    if (row && row.limitDrop) {
      row.limitDrop = Object.assign({}, row.limitDrop, { dismissedAt: Date.now() });
    }
    await pushState();
  } else if (msg.cmd === 'clearNotice') {
    state.error = '';
    if (!state.pendingSwitch) state.warn = '';
    await pushState();
  } else if (msg.cmd === 'refresh') {
    if (busy) return;
    await refreshAll(true);
  } else if (msg.cmd === 'promptSent') {
    const email = state.active;
    if (!email) return;
    if (recordPromptForAccount(email)) {
      await pushState();
    }
  } else if (msg.cmd === 'modelQuotaExhausted') {
    const email = state.active;
    if (!email) return;
    const source = String(msg.source || 'dom');
    const sinceSwitch = state.switchedAt ? (Date.now() - state.switchedAt) : Infinity;
    // Защита от старых сообщений об ошибке в чате сразу после переключения аккаунта (180с для DOM/истории стрима)
    if ((source === 'dom' || source === 'stream') && sinceSwitch < 180000) return;
    if (source === 'network' && sinceSwitch < 4000) return;
    const resetRaw = String(msg.reset || '');
    const resetMs = resetRaw ? Date.parse(resetRaw) : NaN;
    const validResetIso = isFinite(resetMs) && resetMs > Date.now() ? new Date(resetMs).toISOString() : '';
    // Никогда не переносим один и тот же resetTimestamp на другой аккаунт после смены
    if (validResetIso) {
      const c = loadCache();
      for (const other of Object.keys(c.accounts || {})) {
        if (other !== email && c.accounts[other] && c.accounts[other].exhaustedUntil === validResetIso) return;
      }
    }
    const reason = String(msg.reason || msg.model || 'лимит модели');
    if (/paygo[-_\s]*disabled|not\s+included\s+in\s+base\s+quota|request\s+upgrade|thinking\s+effort|model\s+selection/i.test(reason)) {
      log('игнорирую не-квотный сигнал modelQuotaExhausted:', reason.slice(0, 80));
      return;
    }
    syncUsageLedger();
    const info = setAccountExhausted(email, validResetIso, reason);
    if (info) {
      const row = state.accounts.find((x) => x.email === email);
      if (row && isCorporateKind(row.accountKind)) {
        if (estimator.observeTeamLimitHit(loadUsageLedger(), email, Object.assign({}, row, { exhaustedUntil: info.exhaustedUntil }))) {
          saveUsageLedger();
        }
        for (const accRow of state.accounts) applyEstimatedQuotaToRow(accRow);
      }
      log('лимит модели исчерпан для', email, '(' + reason + ', source=' + source + ') до', info.exhaustedUntil);
      await pushState();
      await maybeAutoSwitch(true);
    }
  } else if (msg.cmd === 'clearExhausted') {
    const targetEmail = String(msg.email || state.active || '');
    if (!targetEmail) return;
    if (clearAccountExhausted(targetEmail)) {
      const row = state.accounts.find((x) => x.email === targetEmail);
      if (row) applyEstimatedQuotaToRow(row);
      if (autoSwitchDismissedFor === targetEmail) autoSwitchDismissedFor = '';
      if (state.pendingSwitch && state.active === targetEmail) {
        state.pendingSwitch = null;
        state.warn = '';
      }
      log('статус лимита сброшен вручную для', targetEmail);
      await pushState();
    }
  } else if (msg.cmd === 'authErrorDetected' || msg.cmd === 'recoverAuth') {
    if (busy || !state.active) return;
    const now = Date.now();
    if (msg.cmd === 'authErrorDetected' && (now - lastAuthRecoverAt) < AUTH_RECOVER_COOLDOWN_MS) return;
    lastAuthRecoverAt = now;
    log('получен сигнал', msg.cmd, 'для', state.active, '— пробую обновить токен в Credential Manager без перезагрузки чата');
    const r = await keepAliveActiveToken({ force: true, fromDomError: true });
    if (r.status === 'updated') {
      state.error = '';
      state.warn = 'Обнаружен сбой сессии — токен обновлён в хранилище. Можно повторить запрос без потери чата.';
      await pushState();
    } else if (r.status === 'invalid_grant') {
      state.error = 'Сессия ' + state.active + ' истекла — нажмите «Войти» для повторной авторизации.';
      await pushState();
    } else if (msg.cmd === 'recoverAuth' && r.status !== 'fresh') {
      state.warn = 'Не удалось обновить токен (' + (r.error || r.reason || r.status) + '). Нажмите «Войти» рядом с аккаунтом.';
      await pushState();
    }
  } else if (msg.cmd === 'switch') {
    if (busy || !msg.email) return;
    await doSwitch(msg.email, false);
  } else if (msg.cmd === 'update') {
    await updater.doUpdate();
  } else if (msg.cmd === 'checkUpdate') {
    await updater.checkUpdates(true);
  } else if (msg.cmd === 'imageQuota') {
    const reset = String(msg.reset || '');
    if (!reset || Date.parse(reset) <= Date.now()) return;
    const email = state.active;
    if (!email) return;
    // the same chat message is still on screen after an account switch:
    // never credit it to the account that was just signed in
    for (const other of Object.keys(imageQuotas)) {
      if (other !== email && imageQuotas[other].reset === reset) return;
    }
    const prev = imageQuotas[email];
    const same = prev && prev.reset === reset;
    imageQuotas[email] = {
      model: String(msg.model || ''),
      reset: reset,
      at: Date.now(),
      dismissedAt: same ? (prev.dismissedAt || 0) : 0,
    };
    saveImageQuotas();
    log('image quota exhausted for', imageQuotas[email].model, 'account', email, 'until', reset);
    await pushState();
  } else if (msg.cmd === 'quotaDismiss' || msg.cmd === 'quotaClear') {
    const email = state.active;
    if (!email) return;
    const q = imageQuotas[email];
    if (msg.cmd === 'quotaClear') {
      if (q && (!msg.reset || String(msg.reset) === q.reset)) {
        delete imageQuotas[email];
        saveImageQuotas();
        log('image quota notice cleared', email);
      }
    } else if (q && (!msg.reset || String(msg.reset) === q.reset)) {
      q.dismissedAt = Date.now();
      saveImageQuotas();
      log('image quota notice dismissed', email);
    }
    await pushState();
  }
}

function hasOfficialBuckets(a) {
  return !!(a && a.fiveh && !a.fiveh.estimated && a.fiveh.pct != null && a.weekly && !a.weekly.estimated && a.weekly.pct != null);
}

function hasOfficialSingleQuota(a) {
  return !!(a && !hasOfficialBuckets(a) && a.quota && !a.quota.estimated && a.quota.pct != null);
}

function hasEstimatedBuckets(a) {
  return !!(a && a.estimated && a.fiveh && a.fiveh.pct != null && a.weekly && a.weekly.pct != null);
}

function hasEstimatedWeekly(a) {
  return !!(a && a.estimated && a.weekly && a.weekly.pct != null);
}

function quotaScore(a) {
  if (hasOfficialBuckets(a)) {
    return Math.min(a.fiveh.pct, a.weekly.pct);
  }
  if (hasOfficialSingleQuota(a)) {
    return a.quota.pct;
  }
  // Для корпоративных планов (Team / Enterprise / PAYG) базовый лимит — недельный;
  // локальная активность за 5ч не должна занижать приоритет аккаунта со свободным недельным запасом.
  if (isCorporateKind(a && a.accountKind) && hasEstimatedWeekly(a)) {
    return isExhaustedActive(a) ? 0 : a.weekly.pct;
  }
  if (hasEstimatedBuckets(a)) {
    return isExhaustedActive(a) ? 0 : Math.min(a.fiveh.pct, a.weekly.pct);
  }
  if (isCorporateKind(a && a.accountKind) && !isExhaustedActive(a)) {
    const u = (a && a.usage) || { count5h: 0, count24h: 0 };
    return Math.max(0.25, 0.85 - Math.min(0.60, (u.count5h || 0) * 0.02 + (u.count24h || 0) * 0.003));
  }
  return 0;
}

function isCandidateEligible(a) {
  if (!a || a.email === state.active) return false;
  if (a.broken || a.needsAuth || a.authExpired) return false;
  if (isExhaustedActive(a)) return false;
  if (hasOfficialBuckets(a)) {
    return a.fiveh.pct > AUTO_CANDIDATE_MIN && a.weekly.pct > AUTO_CANDIDATE_MIN;
  }
  if (hasOfficialSingleQuota(a)) {
    return a.quota.pct > AUTO_CANDIDATE_MIN;
  }
  // Живой корпоративный аккаунт (не в exhaustedUntil) валиден как кандидат при любом расчётном %
  if (isCorporateKind(a.accountKind)) {
    return !!(a.updated > 0 || a.planName);
  }
  return false;
}

function compareCandidates(a, b) {
  const diff = quotaScore(b) - quotaScore(a);
  if (Math.abs(diff) > 0.0001) return diff;
  if (isCorporateKind(a.accountKind) && isCorporateKind(b.accountKind)) {
    const ua = a.usage || { count5h: 0, count24h: 0, lastAt: 0 };
    const ub = b.usage || { count5h: 0, count24h: 0, lastAt: 0 };
    if ((ua.count5h || 0) !== (ub.count5h || 0)) return (ua.count5h || 0) - (ub.count5h || 0);
    if ((ua.count24h || 0) !== (ub.count24h || 0)) return (ua.count24h || 0) - (ub.count24h || 0);
    return (ua.lastAt || 0) - (ub.lastAt || 0);
  }
  return 0;
}

async function checkPromptBusy() {
  // Fail-safe: если CDP недоступен, считаем окно занятым, чтобы не прервать работу агента вслепую
  if (!cdp || cdp.closed) return true;
  try {
    const res = await evaluate('!!(window.__agSwitcher && window.__agSwitcher.isPromptBusy && window.__agSwitcher.isPromptBusy())');
    state.promptBusy = !!res;
  } catch (e) {
    return true;
  }
  return state.promptBusy;
}

/** Switch away before the active account hits zero (5h <= 10%, weekly <= 1% official, or reactive 429), deferring if prompt is running. */
async function maybeAutoSwitch(activeDataOk) {
  if (busy || !state.active || !activeDataOk) return;
  if (Date.now() - lastSwitchAt < AUTO_COOLDOWN_MS) return;
  const active = state.accounts.find((a) => a.email === state.active);
  if (!active) return;
  // Важно: расчётные % (estimated: true) НЕ должны преждевременно триггерить уход с Team-аккаунта —
  // только официальная квота от API или реальный 429 (exhaustedUntil).
  const fivehLow = active.fiveh && !active.fiveh.estimated && active.fiveh.pct != null && active.fiveh.pct <= AUTO_THRESHOLD_5H;
  const weekLow = active.weekly && !active.weekly.estimated && active.weekly.pct != null && active.weekly.pct <= AUTO_THRESHOLD_WEEK;
  const quotaLow = hasOfficialSingleQuota(active) && active.quota.pct <= AUTO_THRESHOLD_5H;
  const activeExhausted = isExhaustedActive(active);
  if (!fivehLow && !weekLow && !quotaLow && !activeExhausted) {
    if (manualLowQuotaGuardFor && manualLowQuotaGuardFor === state.active) {
      manualLowQuotaGuardFor = '';
    }
    if (state.pendingSwitch) {
      state.warn = '';
      state.pendingSwitch = null;
      await pushState();
    }
    return;
  }
  // Если пользователь вручную переключился на аккаунт, который УЖЕ имел низкую официальную квоту (например 0.5% недели),
  // не выкидываем его обратно через 2 минуты (AUTO_COOLDOWN_MS), пока не придёт реальный 429 (activeExhausted).
  if (!activeExhausted && manualLowQuotaGuardFor && manualLowQuotaGuardFor === state.active) {
    return;
  }
  const candidates = state.accounts.filter(isCandidateEligible);
  if (!candidates.length) {
    state.pendingSwitch = null;
    if (!state.warn) {
      state.warn = 'Лимит на исходе, но подходящего запасного аккаунта сейчас нет.';
      await pushState();
    }
    return;
  }
  if (autoSwitchDismissedFor && autoSwitchDismissedFor === state.active) {
    state.pendingSwitch = null;
    return;
  }
  candidates.sort(compareCandidates);
  const target = candidates[0];
  if (AUTO_DRY_RUN) {
    log('auto switch (dry run): target', target.email, 'score', quotaScore(target).toFixed(3));
    return;
  }
  const reason = activeExhausted
    ? ('лимит модели' + (active.exhaustedReason ? ' · ' + active.exhaustedReason.slice(0, 40) : ''))
    : (weekLow
      ? 'неделя ' + ((active.weekly.pct || 0) * 100).toFixed(1) + '%'
      : (fivehLow
        ? '5ч ' + ((active.fiveh.pct || 0) * 100).toFixed(1) + '%'
        : 'квота ' + ((active.quota.pct || 0) * 100).toFixed(1) + '%'));

  if (state.promptBusy || (await checkPromptBusy())) {
    const changed = !state.pendingSwitch || state.pendingSwitch.email !== target.email;
    state.pendingSwitch = { email: target.email, reason };
    state.warn = 'Лимит на исходе (' + reason + ') — переключу на ' + target.email + ' после завершения ответа.';
    if (changed) log('auto switch deferred (prompt busy): target', target.email, reason);
    await pushState();
    return;
  }

  log('auto switch (' + reason + '): target', target.email, 'score', quotaScore(target).toFixed(3));
  await doSwitch(target.email, true);
}

async function doSwitch(email, auto) {
  if (busy) return;
  // Жёсткая защита: никогда не меняем активный аккаунт и не перезагружаем окно, пока promptBusy === true
  if (state.promptBusy || (await checkPromptBusy())) {
    state.pendingSwitch = { email, reason: auto ? 'лимит на исходе' : 'ручной выбор' };
    state.warn = 'Агент сейчас выполняет задачу — переключу на ' + email + ' сразу после завершения ответа.';
    log((auto ? 'auto ' : '') + 'switch отложен (promptBusy === true):', email);
    await pushState();
    return;
  }
  busy = true;
  state.switching = email;
  state.autoSwitching = auto ? email : '';
  state.pendingSwitch = null;
  state.error = '';
  state.warn = '';
  autoSwitchDismissedFor = '';
  if (!auto) {
    const targetRow = state.accounts.find((a) => a.email === email);
    const targetFivehLow = !!(targetRow && targetRow.fiveh && !targetRow.fiveh.estimated && targetRow.fiveh.pct != null && targetRow.fiveh.pct <= AUTO_THRESHOLD_5H);
    const targetWeekLow = !!(targetRow && targetRow.weekly && !targetRow.weekly.estimated && targetRow.weekly.pct != null && targetRow.weekly.pct <= AUTO_THRESHOLD_WEEK);
    const targetQuotaLow = !!(targetRow && hasOfficialSingleQuota(targetRow) && targetRow.quota.pct <= AUTO_THRESHOLD_5H);
    manualLowQuotaGuardFor = (targetFivehLow || targetWeekLow || targetQuotaLow) ? email : '';
    if (manualLowQuotaGuardFor) {
      log('ручной выбор аккаунта с уже низким остатком (' + email + ') — автооткат по порогу % отключён до восстановления квоты или 429');
    }
  } else {
    manualLowQuotaGuardFor = '';
  }
  await pushState();
  log(auto ? 'auto switch ->' : 'switch ->', email);
  try {
    const ok = await switchAccount(email);
    if (!ok) {
      state.error = 'Antigravity не подхватил аккаунт за 95 секунд. Попробуйте ещё раз или перезапустите Antigravity.';
      log('switch timeout');
    } else {
      // Сначала дочитываем последние записи transcript.jsonl на уходящий аккаунт
      syncUsageLedger();
      prevActiveEmail = state.active || prevActiveEmail;
      state.active = email;
      state.switchedAt = Date.now();
      lastSwitchAt = Date.now();
      log('switched to', email);
      const lsInfo = lastSwitchLsInfo;
      lastSwitchLsInfo = null;
      let windowAlreadyReloaded = false;

      if (lsInfo && lsInfo.restarted && lsInfo.origin) {
        // Ждём, пока Electron сам переведёт окно Hub на новый порт перезапущенного language_server ([Auto-Restart] Port changed)
        const waitPageDeadline = Date.now() + LS_PAGE_RELOAD_WAIT_MS;
        while (Date.now() < waitPageDeadline) {
          const p = await findPage();
          if (p && p.url) {
            try {
              if (new URL(p.url).origin === lsInfo.origin) {
                windowAlreadyReloaded = true;
                break;
              }
            } catch (e) { /* ignore */ }
          }
          await sleep(350);
        }
        await attach();
      }

      await buildStateBase();
      await pushState();

      if (windowAlreadyReloaded) {
        log('окно Hub уже перешло на новый порт ' + lsInfo.port + ' — лишний Page.reload не требуется');
        // Дожидаемся готовности DOM на новом origin, восстанавливаем binding и при необходимости инжектим панель
        const readyDeadline = Date.now() + 3000;
        while (Date.now() < readyDeadline) {
          try {
            const domReady = await evaluate("document.readyState === 'complete' && !!document.body");
            if (domReady) break;
          } catch (e) { /* ignore */ }
          await sleep(250);
        }
        try {
          if (cdp && !cdp.closed) {
            await cdp.send('Runtime.addBinding', { name: '__agSwitcherSend' });
          }
          const hasPanel = await evaluate('!!(window.__agSwitcher && window.__agSwitcherInstalled)');
          if (!hasPanel) await injectPanel();
          else await pushState();
        } catch (e) { /* ignore */ }
        ensureConsent().catch(() => {});
        return;
      }

      await sleep(700);
      // Никогда не перезагружаем окно, если в этот момент внезапно стартовал промпт
      if (!state.promptBusy && !(await checkPromptBusy())) {
        log('выполняю Page.reload после смены аккаунта ->', email);
        try { await cdp.send('Page.reload', { ignoreCache: true }); } catch (e) { /* ignore */ }
      } else {
        log('пропускаю Page.reload после смены аккаунта: обнаружен активный промпт');
      }
      return;
    }
  } catch (e) {
    let msg = e.message || 'неизвестная ошибка';
    if ((e && e.code === 'INVALID_GRANT') || /invalid_grant|token refresh HTTP 400/.test(msg)) {
      msg = 'сессия аккаунта ' + email + ' истекла. Нажмите «Войти» рядом с аккаунтом.';
    }
    state.error = 'Ошибка: ' + msg;
    log('switch error:', e.message);
  } finally {
    const leftoverLs = lastSwitchLsInfo;
    lastSwitchLsInfo = null;
    if (leftoverLs && leftoverLs.restarted) {
      await attach().catch(() => {});
    }
    state.switching = null;
    state.autoSwitching = '';
    busy = false;
    await pushState();
  }
}

async function refreshAll(forcePlanRefresh) {
  if (busy || refreshing) return;
  refreshing = true;
  try {
    if (state.imageQuota && Date.parse(state.imageQuota.reset) <= Date.now()) {
      pruneImageQuotas();
      await pushState();
    }
    const lsOk = await buildStateBase();
    await pushState();
    // Проактивный Keep-Alive для активного аккаунта (read-modify-write с Credential Manager)
    await keepAliveActiveToken({ force: false });
    const onlineOk = await tryOnlineQuotas(lsOk ? state.active : '', !!forcePlanRefresh);
    await pushState();
    await maybeAutoSwitch(lsOk || onlineOk);
  } catch (e) {
    log('refresh error:', e.message);
  } finally {
    refreshing = false;
  }
}

let agNoCdpState = false;
let lastNoCdpCheckAt = 0;

function updateNoCdpFlag(noCdp) {
  const next = !!noCdp;
  if (next === agNoCdpState) return;
  agNoCdpState = next;
  try {
    if (next) {
      fs.mkdirSync(SW_DATA, { recursive: true });
      fs.writeFileSync(AG_NOCDP_FLAG, '1', 'utf8');
      log('Antigravity запущен без --remote-debugging-port=0 (DevToolsActivePort отсутствует) — перезапустите АГ через ярлык или из трея');
    } else if (fs.existsSync(AG_NOCDP_FLAG)) {
      fs.unlinkSync(AG_NOCDP_FLAG);
    }
  } catch (e) { /* ignore */ }
}

function isAgProcessRunning() {
  try {
    const out = execFileSync('tasklist', ['/FI', 'IMAGENAME eq Antigravity.exe', '/FO', 'CSV', '/NH'], {
      windowsHide: true,
      timeout: 5000,
      encoding: 'utf8',
    });
    return /Antigravity\.exe/i.test(String(out));
  } catch (e) {
    return false;
  }
}

function findAgExePath() {
  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const candidates = [
    path.join(localAppData, 'Programs', 'antigravity', 'Antigravity.exe'),
    path.join(localAppData, 'Programs', 'Antigravity', 'Antigravity.exe'),
    path.join(process.env.ProgramFiles || 'C:\\Program Files', 'Antigravity', 'Antigravity.exe'),
  ];
  for (const p of candidates) {
    if (fs.existsSync(p)) return p;
  }
  try {
    const out = execFileSync(
      PS_EXE,
      [
        '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command',
        '(Get-CimInstance Win32_Process -Filter "Name=\'Antigravity.exe\'" | Select-Object -First 1 -ExpandProperty ExecutablePath)',
      ],
      { windowsHide: true, timeout: 6000, encoding: 'utf8' }
    );
    const p = String(out || '').trim();
    if (p && fs.existsSync(p)) return p;
  } catch (e) { /* ignore */ }
  return '';
}

/** Добавляет --remote-debugging-port=0 в существующие ярлыки Antigravity (Desktop / Start Menu / TaskBar). */
function ensureAgShortcuts() {
  const ps = [
    '$ErrorActionPreference = "SilentlyContinue"',
    '$roots = @(',
    '  [Environment]::GetFolderPath("Desktop"),',
    '  [Environment]::GetFolderPath("CommonDesktopDirectory"),',
    '  (Join-Path $env:APPDATA "Microsoft\\Windows\\Start Menu\\Programs"),',
    '  (Join-Path $env:APPDATA "Microsoft\\Internet Explorer\\Quick Launch\\User Pinned\\TaskBar")',
    ') | Where-Object { $_ -and (Test-Path $_) }',
    '$sh = New-Object -ComObject WScript.Shell',
    '$updated = 0',
    'foreach ($root in $roots) {',
    '  Get-ChildItem -Path $root -Recurse -Filter "*Antigravity*.lnk" | ForEach-Object {',
    '    try {',
    '      $sc = $sh.CreateShortcut($_.FullName)',
    '      if ($sc.TargetPath -match "Antigravity\\.exe$") {',
    '        $args = [string]$sc.Arguments',
    '        if ($args -notmatch "--remote-debugging-port") {',
    '          $sc.Arguments = ($args.Trim() + " --remote-debugging-port=0").Trim()',
    '          $sc.Save()',
    '          $updated++',
    '        }',
    '      }',
    '    } catch {}',
    '  }',
    '}',
    'Write-Output $updated',
  ].join('\n');
  execFile(
    PS_EXE,
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', ps],
    { windowsHide: true, timeout: 12000, encoding: 'utf8' },
    (err, stdout) => {
      if (!err) {
        const n = parseInt(String(stdout || '').trim(), 10) || 0;
        if (n > 0) log('обновлено ярлыков Antigravity (+ --remote-debugging-port=0):', n);
      }
    }
  );
}

/** Перезапускает Antigravity.exe с --remote-debugging-port=0 по явному запросу пользователя из трея. */
async function restartAntigravityWithCdp() {
  const exePath = findAgExePath();
  if (!exePath) {
    log('не найден Antigravity.exe для перезапуска');
    return false;
  }
  log('перезапускаю Antigravity.exe с --remote-debugging-port=0:', exePath);
  if (isAgProcessRunning()) {
    try {
      execFileSync('taskkill', ['/IM', 'Antigravity.exe'], { windowsHide: true, timeout: 6000, stdio: 'ignore' });
    } catch (e) { /* ignore */ }
    for (let i = 0; i < 8; i++) {
      await sleep(500);
      if (!isAgProcessRunning()) break;
    }
    if (isAgProcessRunning()) {
      try {
        execFileSync('taskkill', ['/F', '/IM', 'Antigravity.exe'], { windowsHide: true, timeout: 6000, stdio: 'ignore' });
      } catch (e) { /* ignore */ }
      await sleep(1000);
    }
  }
  try {
    const portFile = path.join(AG_DATA, 'DevToolsActivePort');
    if (fs.existsSync(portFile)) fs.unlinkSync(portFile);
  } catch (e) { /* ignore */ }

  const child = spawn(exePath, ['--remote-debugging-port=0'], {
    cwd: path.dirname(exePath),
    detached: true,
    stdio: 'ignore',
    windowsHide: false,
  });
  child.unref();
  updateNoCdpFlag(false);
  return true;
}

// ---------------------------------------------------------------------------
// main loop: attach, inject, survive reloads
// ---------------------------------------------------------------------------
async function attach() {
  const page = await findPage();
  if (!page) {
    const now = Date.now();
    if (now - lastNoCdpCheckAt >= 10000) {
      lastNoCdpCheckAt = now;
      updateNoCdpFlag(isAgProcessRunning());
    }
    return false;
  }
  updateNoCdpFlag(false);
  const origin = new URL(page.url).origin;
  const originChanged = origin !== lsOrigin;
  if (originChanged) {
    lsOrigin = origin;
    lsCsrf = '';
  }
  if (cdp && !cdp.closed && cdpUrl === page.webSocketDebuggerUrl) return true;

  const wasConnected = !!(cdp && !cdp.closed);
  const oldCdp = cdp;
  if (oldCdp && !oldCdp.closed) {
    // Аккуратно убираем наш оверлей со старой (возможно, чужой) вкладки перед переподключением
    try { await evaluate('window.__agSwitcher && window.__agSwitcher.destroy && window.__agSwitcher.destroy()'); } catch (e) { /* ignore */ }
  }
  cdp = null;
  cdpUrl = null;
  if (oldCdp) {
    oldCdp.onclose = null;
    oldCdp.close();
  }

  const nextCdp = await Cdp.connect(page.webSocketDebuggerUrl);
  cdp = nextCdp;
  cdpUrl = page.webSocketDebuggerUrl;
  nextCdp.onclose = () => {
    if (cdp === nextCdp) {
      log('cdp closed');
      cdp = null;
      cdpUrl = null;
    }
  };
  nextCdp.on('Runtime.bindingCalled', (p) => {
    if (p.name === '__agSwitcherSend') handleCommand(p.payload);
  });
  nextCdp.on('Page.loadEventFired', () => {
    setTimeout(async () => {
      if (!cdp || cdp.closed || cdp !== nextCdp) return;
      try {
        await cdp.send('Runtime.addBinding', { name: '__agSwitcherSend' });
      } catch (e) { /* ignore */ }
      await injectPanel();
      ensureConsent();
    }, 1200);
  });
  await nextCdp.send('Page.enable');
  await nextCdp.send('Runtime.enable');
  await nextCdp.send('Runtime.addBinding', { name: '__agSwitcherSend' });
  log((wasConnected ? 'reattached to' : 'attached to'), page.url.slice(0, 60));

  // Сносим зависшую предыдущую версию панели (если она осталась на целевой странице) и сразу инжектим свежий UI
  try { await evaluate('window.__agSwitcher && window.__agSwitcher.destroy && window.__agSwitcher.destroy()'); } catch (e) { /* ignore */ }
  await injectPanel();
  if (wasConnected || originChanged) {
    refreshAll().catch(() => {});
  }
  return true;
}

async function tick() {
  if (busy) return;
  try {
    if (!(await attach())) return;
    const ok = await evaluate('!!(window.__agSwitcher && window.__agSwitcherInstalled)');
    if (!ok) await injectPanel();
  } catch (e) {
    log('tick error:', e.message);
  }
}

/** True when the given pid is a live node.exe process (used to validate the pid file). */
function isNodeProcess(pid) {
  try {
    const out = execFileSync('tasklist', ['/FI', 'PID eq ' + pid, '/FO', 'CSV', '/NH'], {
      windowsHide: true,
      timeout: 5000,
      encoding: 'utf8',
    });
    return /node\.exe/i.test(String(out));
  } catch (e) {
    return false;
  }
}

async function start() {
  if (running) return;
  running = true;
  log('старт модуля Antigravity');
  ensureAgShortcuts();
  imageQuotas = loadImageQuotas();
  pruneImageQuotas();
  await attach();
  refreshAll();

  tickTimer = setInterval(() => { if (running) tick(); }, 5000);
  refreshTimer = setInterval(() => { if (running && !busy) refreshAll(); }, REFRESH_MS);
}

async function stop() {
  if (!running) return;
  running = false;
  log('остановка модуля Antigravity');
  updateNoCdpFlag(false);
  if (tickTimer) { clearInterval(tickTimer); tickTimer = null; }
  if (refreshTimer) { clearInterval(refreshTimer); refreshTimer = null; }
  if (updateTimeout) { clearTimeout(updateTimeout); updateTimeout = null; }
  if (updateTimer) { clearInterval(updateTimer); updateTimer = null; }
  stopOAuthServer();
  try { await evaluate('window.__agSwitcher && window.__agSwitcher.destroy()'); } catch (e) { /* ignore */ }
  if (cdp) { cdp.close(); cdp = null; cdpUrl = null; }
}

function isRunning() {
  return running;
}

store.bus.on('accountsChanged', () => {
  if (running && !busy) {
    buildStateBase().then(() => pushState()).catch(() => {});
  }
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
  refreshAll,
  restartAntigravityWithCdp,
  _internals: {
    SWITCH_MIN_TTL_MS,
    KEEPALIVE_THRESHOLD_MS,
    QUOTA_MIN_TTL_MS,
    state,
    parseExpiryMs,
    normalizeExpiryIso,
    normalizeOAuthClient,
    loadAccounts,
    saveAccountTokens,
    saveLiveToken,
    saveAddedAccount,
    markAccountAuthExpired,
    refreshAccessToken,
    keepAliveActiveToken,
    switchAccount,
    maybeAutoSwitch,
    doSwitch,
    tryOnlineQuotas,
    checkPromptBusy,
    patchCredentialToken,
    readCredentialMeta,
    writeCredentialBlob,
    runCred,
    classifyPlan,
    isCorporateKind,
    parseQuota,
    parseModelsQuota,
    parseModelsThirdParty,
    parseModelsFrontier,
    computeLimitDrop,
    applyModelQuotaFallback,
    resolveAccountTrack,
    resolveAgLsVersion,
    getAgUserAgent,
    fetchLoadCodeAssist,
    directQuota,
    lsUserStatus,
    recordPromptForAccount,
    setAccountExhausted,
    clearAccountExhausted,
    isExhaustedActive,
    isCandidateEligible,
    compareCandidates,
    quotaScore,
    fromCache,
    cacheQuota,
    extractExtraCredMeta,
    loadUsageLedger,
    syncUsageLedger,
    applyEstimatedQuotaToRow,
    calibrateFromConsumerRow,
    estimator,
    readActiveHubPorts,
    findLiveHubEntries,
    isLanguageServerProcess,
    restartHubLanguageServer,
    resetLsCache,
    selectAgPage,
    findPage,
  },
};

