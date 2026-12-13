/* Общее хранилище и шина событий для AG+G Switcher.
 * - Единая папка данных %APPDATA%\AG+G Switcher
 * - Автоматический импорт существующих аккаунтов из AntigravitySwitcher и GeminiDesktopSwitcher
 * - Двусторонняя синхронизация списка email между AG и Gemini в реальном времени
 * - Независимое включение/отключение модулей (modules.ag, modules.gemini)
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');

const APPDATA = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
const SW_DATA = path.join(APPDATA, 'AG+G Switcher');
const CONFIG_FILE = path.join(SW_DATA, 'config.json');
const REGISTRY_FILE = path.join(SW_DATA, 'registry.json');
const LOG_FILE = path.join(SW_DATA, 'panel.log');
const LOCK_FILE = path.join(SW_DATA, 'panel.pid');

// Подпапки и файлы модулей
const AG_ACCOUNTS_FILE = path.join(SW_DATA, 'ag_accounts.json');
const AG_CACHE_FILE = path.join(SW_DATA, 'ag_cache.json');
const AG_IMAGE_QUOTA_FILE = path.join(SW_DATA, 'ag_image_quota.json');
const GEM_ACCOUNTS_FILE = path.join(SW_DATA, 'gemini_accounts.json');
const GEM_QUOTAS_FILE = path.join(SW_DATA, 'gemini_quotas.json');
const GEM_CHATS_DIR = path.join(SW_DATA, 'gemini_chats');
const GEM_CHATS_INDEX_FILE = path.join(GEM_CHATS_DIR, 'index.json');
const HANDOFF_TMP_DIR = path.join(SW_DATA, '.handoff_tmp');

// Старые пути для одноразового импорта
const LEGACY_AG_ACCOUNTS = path.join(APPDATA, 'AntigravitySwitcher', 'accounts.json');
const LEGACY_AG_CACHE = path.join(APPDATA, 'AntigravitySwitcher', 'panel_cache.json');
const LEGACY_GEM_ACCOUNTS = path.join(APPDATA, 'GeminiDesktopSwitcher', 'accounts.json');
const LEGACY_GEM_QUOTAS = path.join(APPDATA, 'GeminiDesktopSwitcher', 'quotas.json');

const DEFAULT_CONFIG = {
  modules: {
    ag: true,
    gemini: true,
  },
  gemini: {
    cdpPort: 9229,
    handoffMode: 'pick',      // 'off' | 'current' | 'pick'
    handoffMethod: 'ai',      // 'ai' (AI-бриф через Fast) | 'local' (локальный CTX-1)
    handoffAutoSend: false,
    saveLocalChat: true,
    autoSwitch: true,
  },
};

const bus = new EventEmitter();
bus.setMaxListeners(20);

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    return fallback;
  }
}

function writeJson(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(obj, null, 2), 'utf8');
}

function rotateLog() {
  try {
    const st = fs.statSync(LOG_FILE);
    if (st.size > 512 * 1024) {
      const buf = fs.readFileSync(LOG_FILE);
      fs.writeFileSync(LOG_FILE, buf.slice(-128 * 1024));
    }
  } catch (e) { /* ignore */ }
}

function log(scope, ...args) {
  const line = new Date().toISOString() + ' [' + scope + '] ' + args.map(String).join(' ');
  try { fs.appendFileSync(LOG_FILE, line + '\n'); } catch (e) { /* ignore */ }
  if (process.stdout && process.stdout.isTTY) {
    try { console.log(line); } catch (e) { /* ignore */ }
  }
}

function initStorage() {
  fs.mkdirSync(SW_DATA, { recursive: true });
  fs.mkdirSync(GEM_CHATS_DIR, { recursive: true });

  // Одноразовый бережный импорт старых аккаунтов (исходники не трогаем)
  if (!fs.existsSync(AG_ACCOUNTS_FILE) && fs.existsSync(LEGACY_AG_ACCOUNTS)) {
    try { fs.copyFileSync(LEGACY_AG_ACCOUNTS, AG_ACCOUNTS_FILE); } catch (e) { /* ignore */ }
  }
  if (!fs.existsSync(AG_CACHE_FILE) && fs.existsSync(LEGACY_AG_CACHE)) {
    try { fs.copyFileSync(LEGACY_AG_CACHE, AG_CACHE_FILE); } catch (e) { /* ignore */ }
  }
  if (!fs.existsSync(GEM_ACCOUNTS_FILE) && fs.existsSync(LEGACY_GEM_ACCOUNTS)) {
    try { fs.copyFileSync(LEGACY_GEM_ACCOUNTS, GEM_ACCOUNTS_FILE); } catch (e) { /* ignore */ }
  }
  if (!fs.existsSync(GEM_QUOTAS_FILE) && fs.existsSync(LEGACY_GEM_QUOTAS)) {
    try { fs.copyFileSync(LEGACY_GEM_QUOTAS, GEM_QUOTAS_FILE); } catch (e) { /* ignore */ }
  }

  // Наполняем общий реестр email из обоих файлов при первом запуске
  const reg = loadRegistry();
  let dirty = false;
  const agRaw = readJson(AG_ACCOUNTS_FILE, { accounts: {} });
  for (const em of Object.keys(agRaw.accounts || {})) {
    if (addEmailToRegistryObj(reg, em, false)) dirty = true;
  }
  const gemRaw = readJson(GEM_ACCOUNTS_FILE, { accounts: {} });
  for (const k of Object.keys(gemRaw.accounts || {})) {
    const em = (gemRaw.accounts[k] && gemRaw.accounts[k].email) || k;
    if (addEmailToRegistryObj(reg, em, false)) dirty = true;
  }
  if (dirty || !fs.existsSync(REGISTRY_FILE)) {
    writeJson(REGISTRY_FILE, reg);
  }
}

function loadConfig() {
  const raw = readJson(CONFIG_FILE, {});
  return {
    modules: Object.assign({}, DEFAULT_CONFIG.modules, (raw && raw.modules) || {}),
    gemini: Object.assign({}, DEFAULT_CONFIG.gemini, (raw && raw.gemini) || {}),
  };
}

function saveConfig(next) {
  const cur = loadConfig();
  const merged = {
    modules: Object.assign({}, cur.modules, (next && next.modules) || {}),
    gemini: Object.assign({}, cur.gemini, (next && next.gemini) || {}),
  };
  writeJson(CONFIG_FILE, merged);
  return merged;
}

function getModules() {
  return loadConfig().modules;
}

function setModuleEnabled(name, enabled) {
  if (name !== 'ag' && name !== 'gemini') return getModules();
  const cfg = saveConfig({ modules: { [name]: !!enabled } });
  log('core', 'модуль', name, '->', cfg.modules[name] ? 'ВКЛ' : 'ВЫКЛ');
  bus.emit('modulesChanged', cfg.modules);
  return cfg.modules;
}

function loadRegistry() {
  const r = readJson(REGISTRY_FILE, { emails: [], hidden: [] });
  if (!Array.isArray(r.emails)) r.emails = [];
  if (!Array.isArray(r.hidden)) r.hidden = [];
  return r;
}

function addEmailToRegistryObj(reg, email, unhide) {
  const clean = String(email || '').trim();
  if (!clean || clean.indexOf('@') < 1) return false;
  const low = clean.toLowerCase();
  if (reg.hidden.includes(low)) {
    if (!unhide) return false;
    reg.hidden = reg.hidden.filter((x) => x !== low);
  }
  const exists = reg.emails.some((e) => e.toLowerCase() === low);
  if (!exists) {
    reg.emails.push(clean);
    return true;
  }
  return unhide;
}

/** Регистрирует email в общем реестре и уведомляет оба свитчера. */
function registerEmail(email, unhide, source) {
  const reg = loadRegistry();
  const changed = addEmailToRegistryObj(reg, email, !!unhide);
  if (changed) {
    writeJson(REGISTRY_FILE, reg);
    log('sync', 'добавлен аккаунт', email, '(из ' + (source || 'unknown') + ')');
    bus.emit('accountsChanged', { action: 'add', email: String(email).trim(), source });
  }
  return changed;
}

/** Пакетная регистрация email (например, после авто-скана /u/0..N). */
function registerEmailsBatch(emails, source) {
  if (!Array.isArray(emails) || !emails.length) return false;
  const reg = loadRegistry();
  let changed = false;
  for (const em of emails) {
    if (addEmailToRegistryObj(reg, em, false)) changed = true;
  }
  if (changed) {
    writeJson(REGISTRY_FILE, reg);
    log('sync', 'синхронизированы аккаунты (' + reg.emails.length + ') из ' + (source || 'unknown'));
    bus.emit('accountsChanged', { action: 'batch', source });
  }
  return changed;
}

/** Удаляет email из общего реестра (и скрывает от авто-скана) в обоих свитчерах. */
function removeEmail(email, source) {
  const clean = String(email || '').trim();
  if (!clean) return;
  const low = clean.toLowerCase();
  const reg = loadRegistry();
  reg.emails = reg.emails.filter((e) => e.toLowerCase() !== low);
  if (!reg.hidden.includes(low)) reg.hidden.push(low);
  writeJson(REGISTRY_FILE, reg);
  log('sync', 'удалён аккаунт', clean, '(из ' + (source || 'unknown') + ')');
  bus.emit('accountsChanged', { action: 'remove', email: clean, source });
}

function isEmailHidden(email) {
  const low = String(email || '').trim().toLowerCase();
  return loadRegistry().hidden.includes(low);
}

function getSyncedEmails() {
  return loadRegistry().emails.slice();
}

module.exports = {
  APPDATA,
  SW_DATA,
  CONFIG_FILE,
  REGISTRY_FILE,
  LOG_FILE,
  LOCK_FILE,
  AG_ACCOUNTS_FILE,
  AG_CACHE_FILE,
  AG_IMAGE_QUOTA_FILE,
  GEM_ACCOUNTS_FILE,
  GEM_QUOTAS_FILE,
  GEM_CHATS_DIR,
  GEM_CHATS_INDEX_FILE,
  HANDOFF_TMP_DIR,
  DEFAULT_CONFIG,
  bus,
  readJson,
  writeJson,
  rotateLog,
  log,
  initStorage,
  loadConfig,
  saveConfig,
  getModules,
  setModuleEnabled,
  registerEmail,
  registerEmailsBatch,
  removeEmail,
  isEmailHidden,
  getSyncedEmails,
};
