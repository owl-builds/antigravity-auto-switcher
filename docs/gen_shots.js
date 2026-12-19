/* Генерирует HTML-стенды и снимает скриншоты AG+G Switcher v2.1.1 через headless Edge (только демо-данные). */
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const root = path.resolve(__dirname, '..');
const agUi = fs.readFileSync(path.join(root, 'src', 'ag_ui.js'), 'utf8');
const gemUi = fs.readFileSync(path.join(root, 'src', 'gemini_ui.js'), 'utf8');
const version = JSON.parse(fs.readFileSync(path.join(root, 'version.json'), 'utf8')).version || '2.1.1';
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
      fiveh: { pct: 0.82, reset: iso(2.3), estimated: true },
      weekly: { pct: 0.68, reset: iso(134), estimated: true },
      estMeta: {
        cap5h: 120,
        capWeek: 575,
        stats: {
          calls5h: 18, inTok5h: 420000, cacheTok5h: 1840000, outTok5h: 64200,
          callsWeek: 94, inTokWeek: 2450000, cacheTokWeek: 11200000, outTokWeek: 382000,
        },
      },
      usage: { count5h: 18, count24h: 42, lastAt: Date.now() - 120000 },
    },
    {
      email: 'maria@acme-team.io',
      accountKind: 'team',
      planName: 'Team Premium',
      planTierId: 'ws-gemini-teams-premium-tier',
      thirdPartyAllowed: false,
      overageEnabled: false,
      estimated: true,
      calibrationSource: 'calibrated_pro',
      fiveh: { pct: 0.76, reset: iso(3.4), estimated: true },
      weekly: { pct: 0.91, reset: iso(164), estimated: true },
      estMeta: {
        cap5h: 120,
        capWeek: 575,
        stats: {
          calls5h: 18, inTok5h: 420000, cacheTok5h: 1840000, outTok5h: 64200,
          callsWeek: 94, inTokWeek: 2450000, cacheTokWeek: 11200000, outTokWeek: 382000,
        },
      },
      usage: { count5h: 18, count24h: 42, lastAt: Date.now() - 120000 },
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
      claude: {
        fiveh: { pct: 1.0, reset: iso(4.9) },
        weekly: { pct: 0.54, reset: iso(41) },
      },
    },
    {
      email: 'dev.backup@gmail.com',
      accountKind: 'consumer',
      planName: 'AI Pro',
      planTierId: 'g1-pro-tier',
      thirdPartyAllowed: true,
      estimated: false,
      fiveh: { pct: 0.14, reset: iso(1.25) },
      weekly: { pct: 0.38, reset: iso(56) },
      claude: {
        fiveh: { pct: 0.72, reset: iso(3.4) },
        weekly: { pct: 0.81, reset: iso(110) },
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

const agStateBadgesAnd429 = {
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
      weekly: { pct: 0.41, reset: iso(98), estimated: true },
      estMeta: {
        cap5h: 112,
        capWeek: 575,
        stats: {
          calls5h: 54, inTok5h: 1450000, cacheTok5h: 6200000, outTok5h: 215000,
          callsWeek: 186, inTokWeek: 4900000, cacheTokWeek: 21500000, outTokWeek: 740000,
        },
      },
    },
    {
      email: 'ops@acme-team.io',
      accountKind: 'team',
      planName: 'Team Standard',
      planTierId: 'ws-gemini-teams-standard-tier',
      thirdPartyAllowed: false,
      estimated: true,
      calibrationSource: 'default',
      fiveh: { pct: 0.44, reset: iso(3.1), estimated: true },
      weekly: { pct: 0.77, reset: iso(142), estimated: true },
      estMeta: {
        cap5h: 24,
        capWeek: 115,
        stats: {
          calls5h: 9, inTok5h: 185000, cacheTok5h: 720000, outTok5h: 28000,
          callsWeek: 21, inTokWeek: 410000, cacheTokWeek: 1600000, outTokWeek: 63000,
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
      fiveh: { pct: 0.88, reset: iso(4.4) },
      weekly: { pct: 0.56, reset: iso(72) },
      claude: {
        fiveh: { pct: 0.92, reset: iso(4.2) },
        weekly: { pct: 0.50, reset: iso(35) },
      },
    },
    {
      email: 'sandbox.user@gmail.com',
      accountKind: 'consumer',
      planName: 'AI Plus',
      planTierId: 'g1-plus-tier',
      thirdPartyAllowed: true,
      estimated: false,
      fiveh: { pct: 0.64, reset: iso(2.8) },
      weekly: { pct: 0.82, reset: iso(119) },
      claude: {
        fiveh: { pct: 0.60, reset: iso(2.8) },
        weekly: { pct: 0.75, reset: iso(119) },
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

const gemState = {
  version,
  active: 'alex.dev@gmail.com',
  accounts: [
    { email: 'alex.dev@gmail.com', authUser: 0, tier: 'ULTRA', fiveh: { pct: 0.89, reset: iso(4.4) }, weekly: { pct: 0.84, reset: iso(148) } },
    { email: 'dev.backup@gmail.com', authUser: 1, tier: 'PRO', fiveh: { pct: 0.58, reset: iso(2.7) }, weekly: { pct: 0.62, reset: iso(112) } },
    { email: 'studio.ai@example.com', authUser: 2, tier: 'PRO', fiveh: { pct: 0.41, reset: iso(1.9) }, weekly: { pct: 0.77, reset: iso(130) } },
    { email: 'alex@acme-team.io', needsLogin: true },
  ],
  modules: { ag: true, gemini: true },
  settings: {
    handoffMode: 'pick',
    handoffMethod: 'ai',
    handoffAutoSend: false,
    autoSwitch: true,
  },
  currentChatId: 'c0',
  currentChatTitle: 'Редизайн оверлея v2.1.1',
  sidebarChats: [
    { id: 'c1', title: 'Архитектура API и миграция v2', url: '/app/demo1' },
    { id: 'c2', title: 'Оптимизация SQL-запросов', url: '/app/demo2' },
  ],
  switching: null,
  error: '',
  warn: '',
  info: '',
};

function agHtml(theme, opts) {
  const o = opts || {};
  const state = o.state || agStateMain;
  const collapsed = !!o.collapsed;
  const modelTab = o.modelTab || 'gemini';
  const showTooltipIdx = typeof o.showTooltipIdx === 'number' ? o.showTooltipIdx : -1;
  const openMenu = o.openMenu || ''; // 'sort' | 'add' | ''
  const hostTop = o.hostTop || 28;
  const card = theme.light
    ? `color-mix(in srgb, #000 4%, ${theme.bg})`
    : `color-mix(in srgb, #fff 4.8%, ${theme.bg})`;
  const border = theme.light ? 'rgba(0,0,0,.12)' : 'rgba(255,255,255,.07)';
  const muted = `color-mix(in srgb, ${theme.fg} 55%, ${theme.bg})`;

  if (collapsed) {
    // оставляем свёрнутым
  }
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
  localStorage.setItem('agp2-hide','0');
  localStorage.setItem('agp2-sort','fiveh');
  localStorage.setItem('agp2-model','${modelTab}');
  window.__agSwitcherSend=function(){};
</script>
<script>${agUi}</script>
<script>
  window.__agSwitcher.update(${JSON.stringify(state)});
  (function(){
    var h = document.getElementById('ag-switcher-host');
    if (!h || !h.shadowRoot) return;
    h.style.left='28px'; h.style.top='${hostTop}px'; h.style.bottom='auto';
    if (${collapsed ? 'false' : 'true'}) {
      var pill = h.shadowRoot.querySelector('.pill');
      if (pill) pill.click();
    }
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
        // Оборачиваем в setTimeout(10), чтобы выполниться после внутренних кликов;
        // если вдруг сработает blur, снова возвращаем класс show
        var showNow = function() {
          tip.classList.add('show');
          m.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, composed: true }));
          var anchorRect = m.getBoundingClientRect();
          var tw = tip.offsetWidth || 300;
          var th = tip.offsetHeight || 110;
          tip.style.left = Math.round(Math.max(10, Math.min(window.innerWidth - tw - 10, anchorRect.left + (anchorRect.width - tw) / 2))) + 'px';
          tip.style.top = Math.round(Math.min(window.innerHeight - th - 10, anchorRect.bottom + 8)) + 'px';
          tip.style.opacity = '1';
          tip.style.visibility = 'visible';
          tip.style.transform = 'none';
        };
        showNow();
        setTimeout(showNow, 200);
      }
    }
  })();
</script>
</body></html>`;
}

function gemHtml(collapsed, openHandoff) {
  return `<!doctype html>
<html><head><meta charset="utf-8">
<style>
  html,body{margin:0;height:100%;background:#131314;color:#e3e3e3;font-family:"Segoe UI",system-ui,sans-serif;overflow:hidden;}
  #gem-switcher-host{left:28px !important;top:24px !important;bottom:auto !important;}
</style></head>
<body>
<script>
  localStorage.setItem('gemp-hide','0');
  localStorage.setItem('gemp-sort','fiveh');
  window.__gemSwitcherSend=function(){};
</script>
<script>${gemUi}</script>
<script>
  window.__gemSwitcher.update(${JSON.stringify(gemState)});
  (function(){
    var h = document.getElementById('gem-switcher-host');
    if (!h || !h.shadowRoot) return;
    h.style.left='28px'; h.style.top='24px'; h.style.bottom='auto';
    if (${collapsed ? 'false' : 'true'}) {
      var pill = h.shadowRoot.querySelector('.pill');
      if (pill) {
        pill.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, clientX: 40, clientY: 40 }));
        window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0, clientX: 40, clientY: 40 }));
      }
      if (${openHandoff ? 'true' : 'false'}) {
        var hb = h.shadowRoot.querySelector('#handoffbtn');
        if (hb) hb.click();
      }
    }
  })();
</script>
</body></html>`;
}

/** Точный макет окна системного трея Windows 11 по build/launcher.cs (TrayPopupForm). */
function trayHtml(bgHex) {
  const bg = bgHex || '#121319';
  return `<!doctype html>
<html><head><meta charset="utf-8">
<style>
  *{box-sizing:border-box;font-family:"Segoe UI",system-ui,sans-serif;}
  html,body{margin:0;height:100%;background:${bg};overflow:hidden;}
  .tray{
    position:absolute;left:28px;top:28px;width:286px;
    background:#1a1b1e;border:1px solid #363942;border-radius:10px;
    box-shadow:0 18px 42px rgba(0,0,0,.6);overflow:hidden;color:#eceef2;
  }
  .thead{display:flex;align-items:center;gap:10px;padding:13px 14px 12px;border-bottom:1px solid #2c2f37;}
  .ticon{width:24px;height:24px;flex:0 0 auto;border-radius:5px;}
  .tmeta{flex:1;min-width:0;}
  .tname{font-size:13.5px;font-weight:600;line-height:1.25;color:#eceef2;}
  .tstat{display:flex;align-items:center;gap:6px;margin-top:3px;font-size:11.2px;color:#949aa6;}
  .tdot{width:6px;height:6px;border-radius:50%;background:#50fa7b;flex:0 0 auto;}
  .tver{
    font-size:11px;font-weight:600;color:#a8c7fa;padding:3px 8px;border-radius:6px;
    background:rgba(168,199,250,.14);border:1px solid rgba(168,199,250,.35);flex:0 0 auto;
  }
  .tpills{display:grid;grid-template-columns:1fr 1fr;gap:8px;padding:10px 12px;border-bottom:1px solid #2c2f37;}
  .tpill{
    display:flex;align-items:center;gap:7px;height:32px;padding:0 11px;border-radius:7px;
    background:rgba(168,199,250,.14);border:1px solid rgba(168,199,250,.43);
    color:#a8c7fa;font-size:12.6px;font-weight:500;
  }
  .tpill .pdot{width:7px;height:7px;border-radius:50%;background:#50fa7b;flex:0 0 auto;}
  .tsec{padding:6px 8px;border-bottom:1px solid #2c2f37;}
  .tsec:last-child{border-bottom:0;}
  .trow{
    display:flex;align-items:center;gap:10px;height:35px;padding:0 10px;border-radius:7px;
    font-size:12.6px;color:#eceef2;
  }
  .trow.hov{background:#2e313a;}
  .trow.danger{color:#ff7676;}
  .trow svg{width:15px;height:15px;flex:0 0 auto;color:#949aa6;}
  .trow.danger svg{color:#ff7676;}
  .trow .tr{margin-left:auto;font-size:11.2px;color:#949aa6;}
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
      <div class="tstat"><span class="tdot"></span>Работает в фоне</div>
    </div>
    <span class="tver">v${version}</span>
  </div>
  <div class="tpills">
    <div class="tpill"><span class="pdot"></span>Antigravity</div>
    <div class="tpill"><span class="pdot"></span>Gemini</div>
  </div>
  <div class="tsec">
    <div class="trow hov">
      <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M9 1 3 9h5l-1 6 6-8H8l1-6Z"/></svg>
      <span>Автозапуск с Windows</span>
      <span class="toggle"></span>
    </div>
    <div class="trow">
      <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M8 2v8M5 7l3 3 3-3M3 13h10"/></svg>
      <span>Обновления</span>
      <span class="tr">Актуальная</span>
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
      <span>Перезапустить (сброс кэша)</span>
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

// Записываем все HTML-стенды (высота окна >= 920px, как в реальном окне приложения, чтобы 54vh не обрезал .list)
const shots = [];
for (const t of THEMES) {
  const fPanel = `ag_panel_${t.id}`;
  const fPill = `ag_pill_${t.id}`;
  fs.writeFileSync(path.join(out, `${fPanel}.html`), agHtml(t, { collapsed: false }), 'utf8');
  fs.writeFileSync(path.join(out, `${fPill}.html`), agHtml(t, { collapsed: true }), 'utf8');
  shots.push({ name: fPanel, w: 540, h: 920 });
  shots.push({ name: fPill, w: 540, h: 140 });
}

// Детальные стенды Antigravity v2.1.1 (popover-тултип, 429 + все бейджи, вкладка Claude, меню сортировки/добавления)
const dracula = THEMES[0];
const agStateTooltip = JSON.parse(JSON.stringify(agStateMain));
fs.writeFileSync(path.join(out, 'ag_tooltip.html'), agHtml(dracula, { state: agStateTooltip, collapsed: false, showTooltipIdx: 0, hostTop: 28 }), 'utf8');
shots.push({ name: 'ag_tooltip', w: 540, h: 920 });

fs.writeFileSync(path.join(out, 'ag_429_badges.html'), agHtml(dracula, { state: agStateBadgesAnd429, collapsed: false }), 'utf8');
shots.push({ name: 'ag_429_badges', w: 540, h: 920 });

fs.writeFileSync(path.join(out, 'ag_claude_tab.html'), agHtml(dracula, { state: agStateBadgesAnd429, collapsed: false, modelTab: 'claude' }), 'utf8');
shots.push({ name: 'ag_claude_tab', w: 540, h: 920 });

const agStateCompact = Object.assign({}, agStateMain, { accounts: agStateMain.accounts.slice(0, 2) });
fs.writeFileSync(path.join(out, 'ag_menu_sort.html'), agHtml(dracula, { state: agStateCompact, collapsed: false, openMenu: 'sort' }), 'utf8');
shots.push({ name: 'ag_menu_sort', w: 540, h: 920 });

fs.writeFileSync(path.join(out, 'ag_menu_add.html'), agHtml(dracula, { state: agStateCompact, collapsed: false, openMenu: 'add' }), 'utf8');
shots.push({ name: 'ag_menu_add', w: 540, h: 920 });

// Gemini Desktop v2.1.1
fs.writeFileSync(path.join(out, 'gem_panel.html'), gemHtml(false, true), 'utf8');
shots.push({ name: 'gem_panel', w: 540, h: 960 });

fs.writeFileSync(path.join(out, 'gem_panel_compact.html'), gemHtml(false, false), 'utf8');
shots.push({ name: 'gem_panel_compact', w: 540, h: 920 });

fs.writeFileSync(path.join(out, 'gem_pill.html'), gemHtml(true, false), 'utf8');
shots.push({ name: 'gem_pill', w: 540, h: 140 });

// Системный трей Windows 11
fs.writeFileSync(path.join(out, 'tray_menu.html'), trayHtml('#121319'), 'utf8');
shots.push({ name: 'tray_menu', w: 380, h: 460 });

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
      '--virtual-time-budget=2000',
      `--screenshot=${pngPath}`,
      htmlUrl,
    ], { stdio: 'ignore', timeout: 30000 });
  }
  console.log('Rendered', shots.length, 'PNG shots into', out);
} else {
  console.log('Harness files written to', out);
}
