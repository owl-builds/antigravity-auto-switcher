/* Генерирует HTML-стенды и снимает скриншоты AG+G Switcher v2.1.4 через headless Edge (только вымышленные демо-данные). */
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const root = path.resolve(__dirname, '..');
const agUi = fs.readFileSync(path.join(root, 'src', 'ag_ui.js'), 'utf8');
const gemUi = fs.readFileSync(path.join(root, 'src', 'gemini_ui.js'), 'utf8');
const version = JSON.parse(fs.readFileSync(path.join(root, 'version.json'), 'utf8')).version || '2.1.4';
const iconB64 = fs.readFileSync(path.join(root, 'assets', 'icon.ico')).toString('base64');
const out = path.join(__dirname, 'shots');
fs.mkdirSync(out, { recursive: true });

const THEMES = [
  { id: 'dracula', label: 'Dracula', bg: '#282A36', fg: '#F8F8F2', primary: '#BD93F9', light: false },
  { id: 'default-dark', label: 'Default Dark', bg: '#101010', fg: '#CCCCCC', primary: '#007ACC', light: false },
  { id: 'catppuccin', label: 'Catppuccin', bg: '#24273A', fg: '#CAD3F5', primary: '#C6A0F6', light: false },
  { id: 'solarized-light', label: 'Solarized Light', bg: '#FAF4E5', fg: '#435155', primary: '#CB4B16', light: true },
];

function iso(hoursFromNow) {
  return new Date(Date.now() + hoursFromNow * 3600 * 1000).toISOString();
}

// Основной стенд Antigravity (главный коллаж, popover-тултип и темы): Team Premium + Enterprise + AI Ultra + AI Pro (0.5% нед)
const agStateMain = {
  version,
  active: 'alex@acme-team.io',
  accounts: [
    {
      email: 'alex@acme-team.io',
      accountKind: 'team',
      planName: 'Team Premium',
      planTierId: 'ws-gemini-teams-premium-tier',
      thirdPartyAllowed: false,
      overageEnabled: false,
      estimated: true,
      calibrationSource: 'calibrated_pro',
      fiveh: { pct: 0.84, reset: iso(3.2), estimated: true },
      weekly: { pct: 0.96, reset: iso(166), estimated: true },
      estMeta: {
        cap5h: 120,
        capWeek: 575,
        stats: {
          calls5h: 18, inTok5h: 820000, cacheTok5h: 14800000, outTok5h: 128000,
          callsWeek: 64, inTokWeek: 3600000, cacheTokWeek: 61300000, outTokWeek: 544000,
        },
      },
      usage: { count5h: 18, count24h: 42, lastAt: Date.now() - 120000 },
    },
    {
      email: 'dev@corp-cloud.io',
      accountKind: 'enterprise',
      planName: 'Enterprise',
      planTierId: 'ws-gemini-enterprise-tier',
      thirdPartyAllowed: true,
      overageEnabled: true,
      estimated: true,
      calibrationSource: 'default',
      fiveh: { pct: 0.92, reset: iso(4.1), estimated: true },
      weekly: { pct: 0.91, reset: iso(134), estimated: true },
      estMeta: {
        cap5h: 120,
        capWeek: 575,
        stats: {
          calls5h: 6, inTok5h: 210000, cacheTok5h: 3400000, outTok5h: 42000,
          callsWeek: 32, inTokWeek: 1450000, cacheTokWeek: 18900000, outTokWeek: 245000,
        },
      },
      usage: { count5h: 6, count24h: 19, lastAt: Date.now() - 600000 },
    },
    {
      email: 'alex.dev@gmail.com',
      accountKind: 'consumer',
      planName: 'AI Ultra',
      planTierId: 'g1-ultra-tier',
      thirdPartyAllowed: true,
      estimated: false,
      fiveh: { pct: 0.94, reset: iso(4.7) },
      weekly: { pct: 0.78, reset: iso(107) },
      claude: {
        fiveh: { pct: 0.92, reset: iso(4.2) },
        weekly: { pct: 0.68, reset: iso(84) },
      },
    },
    {
      email: 'kate.work@gmail.com',
      accountKind: 'consumer',
      planName: 'AI Pro',
      planTierId: 'g1-pro-tier',
      thirdPartyAllowed: true,
      estimated: false,
      fiveh: { pct: 0.28, reset: iso(1.25) },
      weekly: { pct: 0.005, reset: iso(54) },
      claude: {
        fiveh: { pct: 0.55, reset: iso(3.4) },
        weekly: { pct: 0.42, reset: iso(62) },
      },
    },
  ],
  modules: { ag: true, gemini: true },
  switching: null,
  error: '',
  warn: '',
  update: null,
  updateBusy: false,
  updateProgress: 0,
  updateError: '',
};

// Стенд оставшихся тарифов (Enterprise, PAYG, Team Std, AI Plus, Starter)
const agStateAllPlans = {
  version,
  active: 'dev@corp-cloud.io',
  accounts: [
    {
      email: 'dev@corp-cloud.io',
      accountKind: 'enterprise',
      planName: 'Enterprise',
      planTierId: 'ws-gemini-enterprise-tier',
      thirdPartyAllowed: true,
      overageEnabled: true,
      estimated: true,
      calibrationSource: 'calibrated_pro',
      fiveh: { pct: 0.88, reset: iso(3.5), estimated: true },
      weekly: { pct: 0.92, reset: iso(138), estimated: true },
      estMeta: {
        cap5h: 120,
        capWeek: 575,
        stats: {
          calls5h: 11, inTok5h: 390000, cacheTok5h: 6400000, outTok5h: 74000,
          callsWeek: 44, inTokWeek: 1920000, cacheTokWeek: 24500000, outTokWeek: 310000,
        },
      },
    },
    {
      email: 'billing@acme-team.io',
      accountKind: 'workspace_payg',
      planName: 'Workspace PAYG',
      planTierId: 'ws-payg-tier',
      thirdPartyAllowed: true,
      overageEnabled: true,
      estimated: true,
      calibrationSource: 'default',
      fiveh: { pct: 0.95, reset: iso(4.3), estimated: true },
      weekly: { pct: 0.88, reset: iso(108), estimated: true },
      estMeta: {
        cap5h: 120,
        capWeek: 575,
        stats: {
          calls5h: 4, inTok5h: 145000, cacheTok5h: 2100000, outTok5h: 29000,
          callsWeek: 28, inTokWeek: 1280000, cacheTokWeek: 15400000, outTokWeek: 198000,
        },
      },
    },
    {
      email: 'maria@acme-team.io',
      accountKind: 'team',
      planName: 'Team Standard',
      planTierId: 'ws-gemini-teams-standard-tier',
      thirdPartyAllowed: false,
      overageEnabled: false,
      estimated: true,
      calibrationSource: 'default',
      fiveh: { pct: 0.62, reset: iso(2.8), estimated: true },
      weekly: { pct: 0.79, reset: iso(146), estimated: true },
      estMeta: {
        cap5h: 24,
        capWeek: 115,
        stats: {
          calls5h: 9, inTok5h: 185000, cacheTok5h: 2720000, outTok5h: 34000,
          callsWeek: 24, inTokWeek: 520000, cacheTokWeek: 6400000, outTokWeek: 89000,
        },
      },
    },
    {
      email: 'demo.plus@gmail.com',
      accountKind: 'consumer',
      planName: 'AI Plus',
      planTierId: 'g1-plus-tier',
      thirdPartyAllowed: true,
      estimated: false,
      fiveh: { pct: 0.64, reset: iso(2.8) },
      weekly: { pct: 0.82, reset: iso(119) },
    },
    {
      email: 'starter.box@gmail.com',
      accountKind: 'consumer',
      planName: 'Starter',
      planTierId: 'g1-starter-tier',
      thirdPartyAllowed: false,
      estimated: false,
      fiveh: { pct: 0.40, reset: iso(1.9) },
      weekly: { pct: 0.55, reset: iso(91) },
    },
  ],
  modules: { ag: true, gemini: true },
  switching: null,
  error: '',
  warn: '',
  update: null,
  updateBusy: false,
  updateProgress: 0,
  updateError: '',
};

// Стенд особых статусов: активный Лимит 429, Сессия истекла, Синхронизирован из Gemini, рабочий Team Std
const agState429AndStatuses = {
  version,
  active: 'alex@acme-team.io',
  accounts: [
    {
      email: 'alex@acme-team.io',
      accountKind: 'team',
      planName: 'Team Premium',
      planTierId: 'ws-gemini-teams-premium-tier',
      thirdPartyAllowed: false,
      estimated: true,
      calibrationSource: 'calibrated_429',
      exhaustedUntil: iso(1.7),
      exhaustedReason: 'RESOURCE_EXHAUSTED',
      fiveh: { pct: 0, reset: iso(1.7), estimated: true },
      weekly: { pct: 0.64, reset: iso(98), estimated: true },
      estMeta: {
        cap5h: 112,
        capWeek: 575,
        stats: {
          calls5h: 34, inTok5h: 1450000, cacheTok5h: 22400000, outTok5h: 215000,
          callsWeek: 142, inTokWeek: 4900000, cacheTokWeek: 78500000, outTokWeek: 740000,
        },
      },
    },
    {
      email: 'maria@acme-team.io',
      accountKind: 'team',
      planName: 'Team Standard',
      planTierId: 'ws-gemini-teams-standard-tier',
      thirdPartyAllowed: false,
      estimated: true,
      calibrationSource: 'default',
      fiveh: { pct: 0.90, reset: iso(4.0), estimated: true },
      weekly: { pct: 0.85, reset: iso(150), estimated: true },
      estMeta: {
        cap5h: 24,
        capWeek: 115,
        stats: {
          calls5h: 3, inTok5h: 64000, cacheTok5h: 840000, outTok5h: 12000,
          callsWeek: 15, inTokWeek: 310000, cacheTokWeek: 4200000, outTokWeek: 56000,
        },
      },
    },
    {
      email: 'old.session@gmail.com',
      accountKind: 'consumer',
      planName: 'AI Pro',
      planTierId: 'g1-pro-tier',
      authExpired: true,
      authError: 'invalid_grant',
      estimated: false,
    },
    {
      email: 'kate.work@gmail.com',
      needsAuth: true,
      estimated: false,
    },
  ],
  modules: { ag: true, gemini: true },
  switching: null,
  error: '',
  warn: '',
  update: null,
  updateBusy: false,
  updateProgress: 0,
  updateError: '',
};

// Стенд вкладки Claude: AI Ultra, Workspace PAYG (доступен), Team Premium (без PAYG), AI Pro
const agStateClaude = {
  version,
  active: 'alex.dev@gmail.com',
  accounts: [
    {
      email: 'alex.dev@gmail.com',
      accountKind: 'consumer',
      planName: 'AI Ultra',
      planTierId: 'g1-ultra-tier',
      thirdPartyAllowed: true,
      estimated: false,
      fiveh: { pct: 0.94, reset: iso(4.7) },
      weekly: { pct: 0.78, reset: iso(107) },
      claude: {
        fiveh: { pct: 0.92, reset: iso(4.2) },
        weekly: { pct: 0.68, reset: iso(84) },
      },
    },
    {
      email: 'billing@acme-team.io',
      accountKind: 'workspace_payg',
      planName: 'Workspace PAYG',
      planTierId: 'ws-payg-tier',
      thirdPartyAllowed: true,
      overageEnabled: true,
      estimated: true,
      usage: { count5h: 12, count24h: 38, lastAt: Date.now() - 180000 },
    },
    {
      email: 'alex@acme-team.io',
      accountKind: 'team',
      planName: 'Team Premium',
      planTierId: 'ws-gemini-teams-premium-tier',
      thirdPartyAllowed: false,
      overageEnabled: false,
      estimated: true,
      usage: { count5h: 0, count24h: 0, lastAt: 0 },
    },
    {
      email: 'kate.work@gmail.com',
      accountKind: 'consumer',
      planName: 'AI Pro',
      planTierId: 'g1-pro-tier',
      thirdPartyAllowed: true,
      estimated: false,
      claude: {
        fiveh: { pct: 0.55, reset: iso(3.4) },
        weekly: { pct: 0.42, reset: iso(62) },
      },
    },
  ],
  modules: { ag: true, gemini: true },
  switching: null,
  error: '',
  warn: '',
  update: null,
  updateBusy: false,
  updateProgress: 0,
  updateError: '',
};

// Стенд для скрытых адресов + меню сортировки (показывает, что средние адреса не обрезаются)
const agStateHidden = {
  version,
  active: 'nina@cloud-studio88.io',
  accounts: [
    {
      email: 'nina@cloud-studio88.io',
      accountKind: 'team',
      planName: 'Team Premium',
      planTierId: 'ws-gemini-teams-premium-tier',
      thirdPartyAllowed: false,
      estimated: true,
      calibrationSource: 'calibrated_pro',
      fiveh: { pct: 0.86, reset: iso(3.5), estimated: true },
      weekly: { pct: 0.96, reset: iso(166), estimated: true },
      estMeta: {
        cap5h: 120,
        capWeek: 575,
        stats: {
          calls5h: 14, inTok5h: 640000, cacheTok5h: 9800000, outTok5h: 92000,
          callsWeek: 48, inTokWeek: 2200000, cacheTokWeek: 34500000, outTokWeek: 360000,
        },
      },
    },
    {
      email: 'maria@acme-team.io',
      accountKind: 'team',
      planName: 'Team Standard',
      planTierId: 'ws-gemini-teams-standard-tier',
      thirdPartyAllowed: false,
      estimated: true,
      calibrationSource: 'default',
      fiveh: { pct: 0.72, reset: iso(2.9), estimated: true },
      weekly: { pct: 0.84, reset: iso(141), estimated: true },
      estMeta: {
        cap5h: 24,
        capWeek: 115,
        stats: {
          calls5h: 7, inTok5h: 150000, cacheTok5h: 2100000, outTok5h: 28000,
          callsWeek: 20, inTokWeek: 440000, cacheTokWeek: 5800000, outTokWeek: 76000,
        },
      },
    },
    {
      email: 'alex.dev@gmail.com',
      accountKind: 'consumer',
      planName: 'AI Pro',
      planTierId: 'g1-pro-tier',
      thirdPartyAllowed: true,
      estimated: false,
      fiveh: { pct: 0.95, reset: iso(4.7) },
      weekly: { pct: 0.62, reset: iso(83) },
    },
  ],
  modules: { ag: true, gemini: true },
  switching: null,
  error: '',
  warn: '',
  update: null,
  updateBusy: false,
  updateProgress: 0,
  updateError: '',
};

// Стенд для consumer-плашки pill
const agStateConsumerActive = Object.assign({}, agStateMain, { active: 'alex.dev@gmail.com' });

// Основной стенд Gemini Desktop v2.1.4: Workspace (широкая полоса + чип за 5ч + поповер), Enterprise, ULTRA, PRO
const gemStateMain = {
  version,
  active: 'alex@acme-team.io',
  accounts: [
    {
      email: 'alex@acme-team.io',
      nativeId: 'user1',
      isWorkspace: true,
      isEnterprise: false,
      accountKind: 'workspace',
      planName: 'Workspace',
      estimated: true,
      calibrationSource: 'calibrated_429',
      fiveh: { pct: 0.88, reset: iso(3.4), estimated: true },
      weekly: { pct: 0.94, reset: iso(154), estimated: true },
      estMeta: {
        cap5h: 96,
        capWeek: 480,
        stats: {
          calls5h: 12, inTok5h: 3800, outTok5h: 11400,
          callsWeek: 48, inTokWeek: 16200, outTokWeek: 49800,
        },
      },
    },
    {
      email: 'dev@corp-cloud.io',
      nativeId: 'user2',
      isWorkspace: true,
      isEnterprise: true,
      accountKind: 'enterprise',
      planName: 'Enterprise',
      baseUrl: 'https://business.gemini.google',
      estimated: true,
      calibrationSource: 'default',
      fiveh: { pct: 0.96, reset: iso(4.2), estimated: true },
      weekly: { pct: 0.91, reset: iso(132), estimated: true },
      estMeta: {
        cap5h: 160,
        capWeek: 800,
        stats: {
          calls5h: 5, inTok5h: 1400, outTok5h: 4600,
          callsWeek: 26, inTokWeek: 8900, outTokWeek: 27400,
        },
      },
    },
    {
      email: 'alex.dev@gmail.com',
      nativeId: 'user3',
      tier: 'ULTRA',
      fiveh: { pct: 0.89, reset: iso(4.4) },
      weekly: { pct: 0.84, reset: iso(148) },
    },
    {
      email: 'kate.work@gmail.com',
      nativeId: 'user4',
      tier: 'PRO',
      fiveh: { pct: 0.58, reset: iso(2.7) },
      weekly: { pct: 0.62, reset: iso(112) },
    },
  ],
  modules: { ag: true, gemini: true },
  settings: {
    handoffMode: 'pick',
    handoffMethod: 'ai',
    handoffAutoSend: false,
    autoSwitch: true,
  },
  currentChatId: 'c0',
  currentChatTitle: 'Релиз панелей v2.1.4',
  sidebarChats: [
    { id: 'c1', title: 'Архитектура API и миграция v2', url: '/app/demo1' },
    { id: 'c2', title: 'Оптимизация SQL-запросов', url: '/app/demo2' },
  ],
  switching: null,
  error: '',
  warn: '',
  info: '',
};

// Стенд Gemini Desktop с открытыми настройками переноса чата и статусами аккаунтов
const gemStateSettings = Object.assign({}, gemStateMain, {
  active: 'alex.dev@gmail.com',
  accounts: [
    gemStateMain.accounts[2],
    gemStateMain.accounts[0],
    { email: 'studio.ai@example.com', authUser: 2, tier: 'PRO', needsActivation: true },
    { email: 'nina@acme-team.io', isWorkspace: true, accountKind: 'workspace', planName: 'Workspace', needsLogin: true },
  ],
});

const gemStateConsumerActive = Object.assign({}, gemStateMain, {
  active: 'alex.dev@gmail.com',
});

function agHtml(theme, opts) {
  const o = opts || {};
  const state = o.state || agStateMain;
  const collapsed = !!o.collapsed;
  const modelTab = o.modelTab || 'gemini';
  const hideEmails = !!o.hideEmails;
  const sortMode = o.sortMode || 'fiveh';
  const showTooltipIdx = typeof o.showTooltipIdx === 'number' ? o.showTooltipIdx : -1;
  const openMenu = o.openMenu || ''; // 'sort' | 'add' | ''
  const hostTop = o.hostTop || 28;
  const card = theme.light
    ? `color-mix(in srgb, #000 4%, ${theme.bg})`
    : `color-mix(in srgb, #fff 4.8%, ${theme.bg})`;
  const border = theme.light ? 'rgba(0,0,0,.12)' : 'rgba(255,255,255,.07)';
  const muted = `color-mix(in srgb, ${theme.fg} 55%, ${theme.bg})`;

  const initUi = {
    pos: null,
    locked: false,
    collapsed,
    sortMode,
    hideEmails,
    modelTab,
  };

  return `<!doctype html>
<html><head><meta charset="utf-8">
<style>
  html,body{margin:0;height:100%;}
  body{
    --background:${theme.bg}; --foreground:${theme.fg};
    --card:${card}; --border:${border};
    --muted-foreground:${muted}; --primary:${theme.primary};
    background:${theme.bg}; color:${theme.fg};
    font-family:"Segoe UI",system-ui,sans-serif;
    overflow:hidden;
  }
  #ag-switcher-host{left:28px !important;top:${hostTop}px !important;bottom:auto !important;}
</style></head>
<body>
<script>
  window.__agSwitcherInitUi=${JSON.stringify(initUi)};
  window.__agSwitcherSend=function(){};
</script>
<script>${agUi}</script>
<script>
  window.__agSwitcher.update(${JSON.stringify(state)});
  (function(){
    var h = document.getElementById('ag-switcher-host');
    if (!h || !h.shadowRoot) return;
    h.style.left='28px'; h.style.top='${hostTop}px'; h.style.bottom='auto';
    if ('${openMenu}' === 'sort') {
      var sb = h.shadowRoot.querySelector('#sortbtn');
      if (sb) sb.click();
    } else if ('${openMenu}' === 'add') {
      var ab = h.shadowRoot.querySelector('#add');
      if (ab) ab.click();
    }
    if (${showTooltipIdx} >= 0) {
      var st = document.createElement('style');
      st.textContent = '.tip{transition:none !important;} .meter[data-tip-idx="${showTooltipIdx}"]{background:color-mix(in srgb, var(--agp-fg) 6%, transparent) !important;}';
      h.shadowRoot.appendChild(st);
      var m = h.shadowRoot.querySelector('.meter[data-tip-idx="${showTooltipIdx}"]');
      var tip = h.shadowRoot.querySelector('.tip');
      if (m && tip) {
        var showNow = function() {
          m.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, composed: true }));
          setTimeout(function() {
            var anchorRect = m.getBoundingClientRect();
            var tw = tip.offsetWidth || 336;
            var th = tip.offsetHeight || 190;
            tip.style.left = Math.round(Math.max(14, Math.min(window.innerWidth - tw - 14, anchorRect.left + (anchorRect.width - tw) / 2))) + 'px';
            tip.style.top = Math.round(Math.min(window.innerHeight - th - 14, anchorRect.bottom + 8)) + 'px';
            tip.classList.add('show');
            tip.style.opacity = '1';
            tip.style.visibility = 'visible';
            tip.style.transform = 'none';
          }, 160);
        };
        showNow();
        setTimeout(showNow, 300);
      }
    }
  })();
</script>
</body></html>`;
}

function gemHtml(opts) {
  const o = opts || {};
  const state = o.state || gemStateMain;
  const collapsed = !!o.collapsed;
  const openHandoff = !!o.openHandoff;
  const showTooltipIdx = typeof o.showTooltipIdx === 'number' ? o.showTooltipIdx : -1;
  const hostTop = o.hostTop || 24;
  const gemUiSafe = gemUi.replace('!isSupportedGeminiHost(location.hostname)', 'false');
  const initUi = {
    pos: null,
    locked: false,
    collapsed,
    sortMode: 'fiveh',
    hideEmails: false,
    handoff: {
      drawerOpen: openHandoff,
      mode: (state.settings && state.settings.handoffMode) || 'pick',
      method: (state.settings && state.settings.handoffMethod) || 'ai',
      autoSend: false,
    },
  };
  return `<!doctype html>
<html><head><meta charset="utf-8">
<style>
  html,body{margin:0;height:100%;background:#131314;color:#e3e3e3;font-family:"Segoe UI",system-ui,sans-serif;overflow:hidden;}
  #gem-switcher-host{left:28px !important;top:${hostTop}px !important;bottom:auto !important;}
</style></head>
<body>
<script>
  window.__gemSwitcherInitUi=${JSON.stringify(initUi)};
  window.__gemSwitcherSend=function(){};
</script>
<script>${gemUiSafe}</script>
<script>
  window.__gemSwitcher.update(${JSON.stringify(state)});
  (function(){
    var h = document.getElementById('gem-switcher-host');
    if (!h || !h.shadowRoot) return;
    h.style.left='28px'; h.style.top='${hostTop}px'; h.style.bottom='auto';
    if (${showTooltipIdx} >= 0) {
      var st = document.createElement('style');
      st.textContent = '.tip{transition:none !important;} .meter[data-tip-idx="${showTooltipIdx}"]{background:color-mix(in srgb, var(--agp-fg) 6%, transparent) !important;}';
      h.shadowRoot.appendChild(st);
      var m = h.shadowRoot.querySelector('.meter[data-tip-idx="${showTooltipIdx}"]');
      var tip = h.shadowRoot.querySelector('.tip');
      if (m && tip) {
        var showNow = function() {
          m.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, composed: true }));
          setTimeout(function() {
            var anchorRect = m.getBoundingClientRect();
            var tw = tip.offsetWidth || 340;
            var th = tip.offsetHeight || 195;
            tip.style.left = Math.round(Math.max(14, Math.min(window.innerWidth - tw - 14, anchorRect.left + (anchorRect.width - tw) / 2))) + 'px';
            tip.style.top = Math.round(Math.min(window.innerHeight - th - 14, anchorRect.bottom + 8)) + 'px';
            tip.classList.add('show');
            tip.style.opacity = '1';
            tip.style.visibility = 'visible';
            tip.style.transform = 'none';
          }, 160);
        };
        showNow();
        setTimeout(showNow, 300);
      }
    }
  })();
</script>
</body></html>`;
}

/** Точный макет окна системного трея Windows 11 по build/launcher.cs (TrayPopupForm, v2.1.2). */
function trayHtml(bgHex, warnMode) {
  const bg = bgHex || '#121319';
  const isWarn = !!warnMode;
  const statusText = isWarn ? 'Перезапустите AG и Gemini' : 'Работает в фоне';
  const statusCls = isWarn ? ' warn' : '';
  const updText = isWarn ? 'Установить v2.1.4' : 'Актуально ✓';
  const updCls = isWarn ? ' accent' : '';
  const warnRows = isWarn ? `
  <div class="twarns">
    <div class="twarn">
      <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M13 8a5 5 0 1 1-1.5-3.6M11 2h3v3"/></svg>
      <span>Перезапустить Antigravity с панелью</span>
    </div>
    <div class="twarn">
      <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M13 8a5 5 0 1 1-1.5-3.6M11 2h3v3"/></svg>
      <span>Перезапустить Gemini с панелью</span>
    </div>
  </div>` : '';

  return `<!doctype html>
<html><head><meta charset="utf-8">
<style>
  *{box-sizing:border-box;font-family:"Segoe UI",system-ui,sans-serif;}
  html,body{margin:0;height:100%;background:${bg};overflow:hidden;}
  .tray{
    position:absolute;left:28px;top:24px;width:288px;
    background:#1a1b1e;border:1px solid #363942;border-radius:10px;
    box-shadow:0 18px 42px rgba(0,0,0,.6);overflow:hidden;color:#eceef2;
  }
  .thead{display:flex;align-items:center;gap:10px;padding:13px 14px 12px;border-bottom:1px solid #2c2f37;}
  .ticon{width:24px;height:24px;flex:0 0 auto;border-radius:5px;}
  .tmeta{flex:1;min-width:0;}
  .tname{font-size:13.5px;font-weight:600;line-height:1.25;color:#eceef2;}
  .tstat{display:flex;align-items:center;gap:6px;margin-top:3px;font-size:11.2px;color:#949aa6;white-space:nowrap;}
  .tstat.warn{color:#f1fa8c;}
  .tdot{width:6px;height:6px;border-radius:50%;background:#50fa7b;flex:0 0 auto;}
  .tstat.warn .tdot{background:#f1fa8c;}
  .tver{
    font-size:11px;font-weight:600;color:#a8c7fa;padding:3px 8px;border-radius:6px;
    background:rgba(168,199,250,.14);border:1px solid rgba(168,199,250,.35);flex:0 0 auto;
  }
  .tpills{display:grid;grid-template-columns:1fr 1fr;gap:8px;padding:10px 12px;}
  .tpills.end{border-bottom:1px solid #2c2f37;}
  .tpill{
    display:flex;align-items:center;gap:7px;height:32px;padding:0 11px;border-radius:7px;
    background:rgba(168,199,250,.14);border:1px solid rgba(168,199,250,.43);
    color:#a8c7fa;font-size:12.6px;font-weight:500;
  }
  .tpill .pdot{width:7px;height:7px;border-radius:50%;background:#50fa7b;flex:0 0 auto;}
  .tpill.warn .pdot{background:#f1fa8c;}
  .twarns{display:flex;flex-direction:column;gap:8px;padding:0 12px 10px;border-bottom:1px solid #2c2f37;}
  .twarn{
    display:flex;align-items:center;gap:8px;height:32px;padding:0 10px;border-radius:7px;
    background:rgba(241,250,140,.12);border:1px solid rgba(241,250,140,.45);
    color:#f1fa8c;font-size:11.2px;font-weight:500;white-space:nowrap;
  }
  .twarn svg{width:14px;height:14px;flex:0 0 auto;color:#f1fa8c;}
  .tsec{padding:6px 8px;border-bottom:1px solid #2c2f37;}
  .tsec:last-child{border-bottom:0;}
  .trow{
    display:flex;align-items:center;gap:10px;height:35px;padding:0 10px;border-radius:7px;
    font-size:12.6px;color:#eceef2;
  }
  .trow.hov{background:#2e313a;}
  .trow.danger{color:#ff7676;}
  .trow svg{width:15px;height:15px;flex:0 0 auto;color:#949aa6;}
  .trow.accent svg{color:#a8c7fa;}
  .trow.danger svg{color:#ff7676;}
  .trow .tr{margin-left:auto;font-size:11.2px;color:#949aa6;white-space:nowrap;}
  .trow.accent .tr{color:#a8c7fa;font-weight:600;}
  .toggle{
    margin-left:auto;width:32px;height:18px;border-radius:999px;background:#a8c7fa;
    position:relative;flex:0 0 auto;
  }
  .toggle::after{
    content:"";position:absolute;right:3px;top:3px;width:12px;height:12px;
    border-radius:50%;background:#14161a;
  }
</style></head>
<body>
<div class="tray">
  <div class="thead">
    <img class="ticon" src="data:image/x-icon;base64,${iconB64}" alt="">
    <div class="tmeta">
      <div class="tname">AG+G Switcher</div>
      <div class="tstat${statusCls}"><span class="tdot"></span>${statusText}</div>
    </div>
    <span class="tver">v${version}</span>
  </div>
  <div class="tpills${isWarn ? '' : ' end'}">
    <div class="tpill${statusCls}"><span class="pdot"></span>Antigravity</div>
    <div class="tpill${statusCls}"><span class="pdot"></span>Gemini</div>
  </div>${warnRows}
  <div class="tsec">
    <div class="trow${isWarn ? '' : ' hov'}">
      <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M9 1 3 9h5l-1 6 6-8H8l1-6Z"/></svg>
      <span>Автозапуск с Windows</span>
      <span class="toggle"></span>
    </div>
    <div class="trow${updCls}${isWarn ? ' hov' : ''}">
      <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M8 2v8M5 7l3 3 3-3M3 13h10"/></svg>
      <span>Обновления</span>
      <span class="tr">${updText}</span>
    </div>
    <div class="trow">
      <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="8" cy="8" r="6"/><path d="M2 8h12"/><ellipse cx="8" cy="8" rx="3" ry="6"/></svg>
      <span>Страница на GitHub</span>
      <span class="tr">↗</span>
    </div>
  </div>
  <div class="tsec">
    <div class="trow">
      <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M13 8a5 5 0 1 1-1.5-3.6M11 2h3v3"/></svg>
      <span>Перезапустить со сбросом кэша</span>
    </div>
    <div class="trow">
      <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M3 4h10M6 2h4M4 4l1 10h6l1-10"/></svg>
      <span>Удалить полностью…</span>
    </div>
    <div class="trow danger">
      <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M8 2v5M4.2 4.3a5.5 5.5 0 1 0 7.6 0"/></svg>
      <span>Выход</span>
    </div>
  </div>
</div>
</body></html>`;
}

// Записываем все HTML-стенды (высота окна >= 960px, чтобы 54vh не обрезал .list)
const shots = [];
for (const t of THEMES) {
  const fPanel = `ag_panel_${t.id}`;
  const fPill = `ag_pill_${t.id}`;
  fs.writeFileSync(path.join(out, `${fPanel}.html`), agHtml(t, { collapsed: false }), 'utf8');
  fs.writeFileSync(path.join(out, `${fPill}.html`), agHtml(t, { collapsed: true }), 'utf8');
  shots.push({ name: fPanel, w: 560, h: 960 });
  shots.push({ name: fPill, w: 560, h: 140 });
}

const dracula = THEMES[0];

// Стенды Antigravity v2.1.2: тултип, остальные тарифы, 429 + статусы, Claude, скрытие адресов + сортировка, меню добавления, consumer pill
fs.writeFileSync(path.join(out, 'ag_tooltip.html'), agHtml(dracula, { state: agStateMain, collapsed: false, showTooltipIdx: 0, hostTop: 28 }), 'utf8');
shots.push({ name: 'ag_tooltip', w: 560, h: 960 });

fs.writeFileSync(path.join(out, 'ag_plans_all.html'), agHtml(dracula, { state: agStateAllPlans, collapsed: false }), 'utf8');
shots.push({ name: 'ag_plans_all', w: 560, h: 1040 });

fs.writeFileSync(path.join(out, 'ag_429_statuses.html'), agHtml(dracula, { state: agState429AndStatuses, collapsed: false }), 'utf8');
shots.push({ name: 'ag_429_statuses', w: 560, h: 960 });

fs.writeFileSync(path.join(out, 'ag_claude_tab.html'), agHtml(dracula, { state: agStateClaude, collapsed: false, modelTab: 'claude' }), 'utf8');
shots.push({ name: 'ag_claude_tab', w: 560, h: 960 });

fs.writeFileSync(path.join(out, 'ag_hidden_sort.html'), agHtml(dracula, { state: agStateHidden, collapsed: false, hideEmails: true, openMenu: 'sort' }), 'utf8');
shots.push({ name: 'ag_hidden_sort', w: 560, h: 960 });

fs.writeFileSync(path.join(out, 'ag_pill_consumer.html'), agHtml(dracula, { state: agStateConsumerActive, collapsed: true }), 'utf8');
shots.push({ name: 'ag_pill_consumer', w: 560, h: 140 });

const agStateCompact = Object.assign({}, agStateMain, { accounts: agStateMain.accounts.slice(0, 2) });
fs.writeFileSync(path.join(out, 'ag_menu_sort.html'), agHtml(dracula, { state: agStateCompact, collapsed: false, openMenu: 'sort' }), 'utf8');
shots.push({ name: 'ag_menu_sort', w: 560, h: 960 });

fs.writeFileSync(path.join(out, 'ag_menu_add.html'), agHtml(dracula, { state: agStateCompact, collapsed: false, openMenu: 'add' }), 'utf8');
shots.push({ name: 'ag_menu_add', w: 560, h: 960 });

// Gemini Desktop v2.1.4 (панель с Workspace + открытым поповером, панель с настройками переноса, плашки Workspace и ULTRA)
fs.writeFileSync(path.join(out, 'gem_panel.html'), gemHtml({ state: gemStateSettings, collapsed: false, openHandoff: true }), 'utf8');
shots.push({ name: 'gem_panel', w: 560, h: 1080 });

fs.writeFileSync(path.join(out, 'gem_panel_compact.html'), gemHtml({ state: gemStateMain, collapsed: false, openHandoff: false, showTooltipIdx: 0, hostTop: 28 }), 'utf8');
shots.push({ name: 'gem_panel_compact', w: 560, h: 960 });

fs.writeFileSync(path.join(out, 'gem_pill.html'), gemHtml({ state: gemStateMain, collapsed: true }), 'utf8');
shots.push({ name: 'gem_pill', w: 560, h: 140 });

fs.writeFileSync(path.join(out, 'gem_pill_consumer.html'), gemHtml({ state: gemStateConsumerActive, collapsed: true }), 'utf8');
shots.push({ name: 'gem_pill_consumer', w: 560, h: 140 });

// Системный трей Windows 11 (обычный и с предупреждением / обновлением)
fs.writeFileSync(path.join(out, 'tray_menu.html'), trayHtml('#121319', false), 'utf8');
shots.push({ name: 'tray_menu', w: 380, h: 460 });

fs.writeFileSync(path.join(out, 'tray_menu_warn.html'), trayHtml('#121319', true), 'utf8');
shots.push({ name: 'tray_menu_warn', w: 380, h: 560 });

// Снимаем PNG через headless Edge (если передан --render)
if (process.argv.includes('--render')) {
  const edgeCandidates = [
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  ];
  const browser = edgeCandidates.find((p) => fs.existsSync(p));
  if (!browser) throw new Error('Edge/Chrome not found for headless rendering');

  for (const s of shots) {
    const htmlUrl = 'file:///' + path.join(out, `${s.name}.html`).replace(/\\/g, '/');
    const pngPath = path.join(out, `${s.name}.png`);
    execFileSync(browser, [
      '--headless=new',
      '--disable-gpu',
      '--hide-scrollbars',
      '--force-device-scale-factor=2',
      `--window-size=${s.w},${s.h}`,
      '--virtual-time-budget=3000',
      `--screenshot=${pngPath}`,
      htmlUrl,
    ], { stdio: 'ignore', timeout: 30000 });
  }
  console.log('Rendered', shots.length, 'PNG shots into', out);
} else {
  console.log('Harness files written to', out);
}
