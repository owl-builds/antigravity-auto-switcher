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
const AG_USAGE_LEDGER_FILE = path.join(SW_DATA, 'ag_usage_ledger.json');
const GEM_ACCOUNTS_FILE = path.join(SW_DATA, 'gemini_accounts.json');
const GEM_QUOTAS_FILE = path.join(SW_DATA, 'gemini_quotas.json');
const GEM_WORKSPACE_QUOTA_FILE = path.join(SW_DATA, 'gemini_workspace_quota.json');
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
  agUi: {
    pos: null,          // { left: number, bottom: number } | null
    locked: false,
    collapsed: true,
    sortMode: 'fiveh',  // 'fiveh' | 'weekly' | 'reset5h' | 'resetweek'
    hideEmails: false,
    modelTab: 'gemini', // 'gemini' | 'claude'
  },
  geminiUi: {
    pos: null,          // { left: number, bottom: number } | null
    locked: false,
    collapsed: true,
    sortMode: 'fiveh',  // 'fiveh' | 'weekly' | 'reset5h' | 'resetweek'
    hideEmails: false,
    handoff: {
      drawerOpen: false,
      mode: 'pick',     // 'off' | 'current' | 'pick'
      method: 'ai',     // 'ai' | 'local'
      autoSend: false,
    },
  },
  gemini: {
    cdpPort: 9229,
    handoffMode: 'pick',      // 'off' | 'current' | 'pick'
    handoffMethod: 'ai',      // 'ai' (AI-бриф через Fast) | 'local' (локальный CTX-1)
    handoffAutoSend: false,
    autoSwitch: true,
  },
};

const VALID_AG_SORTS = new Set(['fiveh', 'weekly', 'reset5h', 'resetweek']);
const VALID_GEM_SORTS = new Set(['fiveh', 'weekly', 'reset5h', 'resetweek']);
const VALID_HANDOFF_MODES = new Set(['off', 'current', 'pick']);
const VALID_HANDOFF_METHODS = new Set(['ai', 'local']);

function normalizePosPref(src, basePos) {
  let pos = (basePos && typeof basePos.left === 'number' && typeof basePos.bottom === 'number')
    ? { left: Math.round(basePos.left), bottom: Math.round(basePos.bottom) }
    : null;
  if (Object.prototype.hasOwnProperty.call(src, 'pos')) {
    if (
      src.pos &&
      typeof src.pos === 'object' &&
      typeof src.pos.left === 'number' &&
      typeof src.pos.bottom === 'number' &&
      isFinite(src.pos.left) &&
      isFinite(src.pos.bottom)
    ) {
      pos = { left: Math.round(src.pos.left), bottom: Math.round(src.pos.bottom) };
    } else if (src.pos === null) {
      pos = null;
    }
  }
  return pos;
}

function normalizeAgUiPrefs(raw, fallback) {
  const base = fallback || DEFAULT_CONFIG.agUi;
  const src = (raw && typeof raw === 'object') ? raw : {};
  const pos = normalizePosPref(src, base.pos);
  const locked = Object.prototype.hasOwnProperty.call(src, 'locked') ? !!src.locked : !!base.locked;
  const collapsed = Object.prototype.hasOwnProperty.call(src, 'collapsed') ? !!src.collapsed : !!base.collapsed;
  const rawSort = Object.prototype.hasOwnProperty.call(src, 'sortMode') ? String(src.sortMode || '') : String(base.sortMode || 'fiveh');
  const sortMode = VALID_AG_SORTS.has(rawSort) ? rawSort : (VALID_AG_SORTS.has(base.sortMode) ? base.sortMode : 'fiveh');
  const hideEmails = Object.prototype.hasOwnProperty.call(src, 'hideEmails') ? !!src.hideEmails : !!base.hideEmails;
  const rawModel = Object.prototype.hasOwnProperty.call(src, 'modelTab') ? String(src.modelTab || '') : String(base.modelTab || 'gemini');
  const modelTab = rawModel === 'claude' ? 'claude' : 'gemini';
  return { pos, locked, collapsed, sortMode, hideEmails, modelTab };
}

function normalizeGeminiHandoffPrefs(rawHandoff, fallbackHandoff) {
  const base = (fallbackHandoff && typeof fallbackHandoff === 'object')
    ? fallbackHandoff
    : DEFAULT_CONFIG.geminiUi.handoff;
  if (typeof rawHandoff === 'boolean') {
    return {
      drawerOpen: rawHandoff,
      mode: VALID_HANDOFF_MODES.has(base.mode) ? base.mode : 'pick',
      method: VALID_HANDOFF_METHODS.has(base.method) ? base.method : 'ai',
      autoSend: !!base.autoSend,
    };
  }
  if (typeof rawHandoff === 'string' && VALID_HANDOFF_MODES.has(rawHandoff)) {
    return {
      drawerOpen: !!base.drawerOpen,
      mode: rawHandoff,
      method: VALID_HANDOFF_METHODS.has(base.method) ? base.method : 'ai',
      autoSend: !!base.autoSend,
    };
  }
  const src = (rawHandoff && typeof rawHandoff === 'object') ? rawHandoff : {};
  const drawerOpen = Object.prototype.hasOwnProperty.call(src, 'drawerOpen') ? !!src.drawerOpen : !!base.drawerOpen;
  const rawMode = Object.prototype.hasOwnProperty.call(src, 'mode') ? String(src.mode || '') : String(base.mode || 'pick');
  const mode = VALID_HANDOFF_MODES.has(rawMode) ? rawMode : (VALID_HANDOFF_MODES.has(base.mode) ? base.mode : 'pick');
  const rawMethod = Object.prototype.hasOwnProperty.call(src, 'method') ? String(src.method || '') : String(base.method || 'ai');
  const method = VALID_HANDOFF_METHODS.has(rawMethod) ? rawMethod : (VALID_HANDOFF_METHODS.has(base.method) ? base.method : 'ai');
  const autoSend = Object.prototype.hasOwnProperty.call(src, 'autoSend') ? !!src.autoSend : !!base.autoSend;
  return { drawerOpen, mode, method, autoSend };
}

function normalizeGeminiUiPrefs(raw, fallback) {
  const base = fallback || DEFAULT_CONFIG.geminiUi;
  const src = (raw && typeof raw === 'object') ? raw : {};
  const pos = normalizePosPref(src, base.pos);
  const locked = Object.prototype.hasOwnProperty.call(src, 'locked') ? !!src.locked : !!base.locked;
  const collapsed = Object.prototype.hasOwnProperty.call(src, 'collapsed') ? !!src.collapsed : !!base.collapsed;
  const rawSort = Object.prototype.hasOwnProperty.call(src, 'sortMode') ? String(src.sortMode || '') : String(base.sortMode || 'fiveh');
  const sortMode = VALID_GEM_SORTS.has(rawSort) ? rawSort : (VALID_GEM_SORTS.has(base.sortMode) ? base.sortMode : 'fiveh');
  const hideEmails = Object.prototype.hasOwnProperty.call(src, 'hideEmails') ? !!src.hideEmails : !!base.hideEmails;
  const handoff = Object.prototype.hasOwnProperty.call(src, 'handoff')
    ? normalizeGeminiHandoffPrefs(src.handoff, base.handoff)
    : normalizeGeminiHandoffPrefs(null, base.handoff);
  return { pos, locked, collapsed, sortMode, hideEmails, handoff };
}

const bus = new EventEmitter();
bus.setMaxListeners(20);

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
  const rawObj = readJson(CONFIG_FILE, {});
  const raw = (rawObj && typeof rawObj === 'object' && !Array.isArray(rawObj)) ? rawObj : {};
  const geminiCfg = Object.assign({}, DEFAULT_CONFIG.gemini, (raw.gemini && typeof raw.gemini === 'object') ? raw.gemini : {});
  const defaultGemUiWithLegacy = {
    pos: DEFAULT_CONFIG.geminiUi.pos,
    locked: DEFAULT_CONFIG.geminiUi.locked,
    collapsed: DEFAULT_CONFIG.geminiUi.collapsed,
    sortMode: DEFAULT_CONFIG.geminiUi.sortMode,
    hideEmails: DEFAULT_CONFIG.geminiUi.hideEmails,
    handoff: {
      drawerOpen: false,
      mode: VALID_HANDOFF_MODES.has(geminiCfg.handoffMode) ? geminiCfg.handoffMode : DEFAULT_CONFIG.geminiUi.handoff.mode,
      method: VALID_HANDOFF_METHODS.has(geminiCfg.handoffMethod) ? geminiCfg.handoffMethod : DEFAULT_CONFIG.geminiUi.handoff.method,
      autoSend: !!geminiCfg.handoffAutoSend,
    },
  };
  return Object.assign({}, raw, {
    modules: Object.assign({}, DEFAULT_CONFIG.modules, (raw.modules && typeof raw.modules === 'object') ? raw.modules : {}),
    agUi: normalizeAgUiPrefs(raw.agUi, DEFAULT_CONFIG.agUi),
    geminiUi: normalizeGeminiUiPrefs(raw.geminiUi, defaultGemUiWithLegacy),
    gemini: geminiCfg,
  });
}

function saveConfig(next) {
  const cur = loadConfig();
  const patch = (next && typeof next === 'object' && !Array.isArray(next)) ? next : {};
  const merged = Object.assign({}, cur, patch, {
    modules: Object.assign({}, cur.modules, (patch.modules && typeof patch.modules === 'object') ? patch.modules : {}),
    agUi: patch.agUi ? normalizeAgUiPrefs(patch.agUi, cur.agUi) : cur.agUi,
    geminiUi: patch.geminiUi ? normalizeGeminiUiPrefs(patch.geminiUi, cur.geminiUi) : cur.geminiUi,
    gemini: Object.assign({}, cur.gemini, (patch.gemini && typeof patch.gemini === 'object') ? patch.gemini : {}),
  });
  writeJson(CONFIG_FILE, merged);
  return merged;
}

function getAgUiPrefs() {
  return loadConfig().agUi;
}

function saveAgUiPrefs(patch) {
  const cur = loadConfig();
  const nextUi = normalizeAgUiPrefs(patch, cur.agUi);
  if (JSON.stringify(nextUi) === JSON.stringify(cur.agUi)) {
    return cur.agUi;
  }
  const saved = saveConfig({ agUi: nextUi });
  return saved.agUi;
}

function getGeminiUiPrefs() {
  return loadConfig().geminiUi;
}

function saveGeminiUiPrefs(patch) {
  const cur = loadConfig();
  const nextUi = normalizeGeminiUiPrefs(patch, cur.geminiUi);
  if (JSON.stringify(nextUi) === JSON.stringify(cur.geminiUi)) {
    return cur.geminiUi;
  }
  const saved = saveConfig({ geminiUi: nextUi });
  return saved.geminiUi;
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
  AG_USAGE_LEDGER_FILE,
  GEM_ACCOUNTS_FILE,
  GEM_QUOTAS_FILE,
  GEM_WORKSPACE_QUOTA_FILE,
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
  normalizeAgUiPrefs,
  normalizeGeminiUiPrefs,
  getAgUiPrefs,
  saveAgUiPrefs,
  getGeminiUiPrefs,
  saveGeminiUiPrefs,
  getModules,
  setModuleEnabled,
  registerEmail,
  registerEmailsBatch,
  removeEmail,
  isEmailHidden,
  getSyncedEmails,
};
