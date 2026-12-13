/* Генерирует HTML-стенды для снятия скриншотов AG+G Switcher (только тестовые данные). */
'use strict';
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const agUi = fs.readFileSync(path.join(root, 'ag_ui.js'), 'utf8');
const gemUi = fs.readFileSync(path.join(root, 'gemini_ui.js'), 'utf8');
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

const AG_ACCOUNTS = [
  { email: 'alex.dev@example.com', fiveh: [0.92, 4.6], weekly: [0.88, 152], claude: { pct: 0.78, reset: iso(3.8) } },
  { email: 'studio.ai@example.com', fiveh: [0.64, 2.4], weekly: [0.51, 118], claude: { pct: 0.45, reset: iso(2.1) } },
  { email: 'work.team@example.com', fiveh: [0.35, 1.3], weekly: [0.74, 96], claude: { pct: 0.82, reset: iso(4.2) } },
  { email: 'backup.pro@example.com', fiveh: [0.09, 3.5], weekly: [0.42, 134], claude: { pct: 0.25, reset: iso(1.5) } },
  { email: 'gemini.only@example.com', needsAuth: true },
];

const agState = {
  active: AG_ACCOUNTS[0].email,
  accounts: AG_ACCOUNTS.map((a) => (a.needsAuth
    ? { email: a.email, needsAuth: true }
    : {
        email: a.email,
        fiveh: { pct: a.fiveh[0], reset: iso(a.fiveh[1]) },
        weekly: { pct: a.weekly[0], reset: iso(a.weekly[1]) },
        claude: a.claude,
      })),
  modules: { ag: true, gemini: true },
  switching: null,
  error: '',
  warn: '',
  update: null,
  updateBusy: false,
  updateProgress: 0,
  updateError: '',
};

const GEM_ACCOUNTS = [
  { email: 'alex.dev@example.com', authUser: 0, tier: 'ULTRA', fiveh: [0.89, 4.4], weekly: [0.84, 148] },
  { email: 'studio.ai@example.com', authUser: 1, tier: 'PRO', fiveh: [0.58, 2.7], weekly: [0.62, 112] },
  { email: 'gemini.only@example.com', authUser: 2, tier: 'PRO', fiveh: [0.41, 1.9], weekly: [0.77, 130] },
  { email: 'work.team@example.com', authUser: 3, tier: '', fiveh: [0.14, 0.8], weekly: [0.39, 90] },
  { email: 'backup.pro@example.com', needsLogin: true },
];

const gemState = {
  active: GEM_ACCOUNTS[0].email,
  accounts: GEM_ACCOUNTS.map((a) => (a.needsLogin
    ? { email: a.email, needsLogin: true }
    : {
        email: a.email,
        authUser: a.authUser,
        tier: a.tier,
        fiveh: { pct: a.fiveh[0], reset: iso(a.fiveh[1]) },
        weekly: { pct: a.weekly[0], reset: iso(a.weekly[1]) },
      })),
  modules: { ag: true, gemini: true },
  settings: {
    handoffMode: 'pick',
    handoffMethod: 'ai',
    handoffAutoSend: false,
    saveLocalChat: true,
    autoSwitch: true,
  },
  localChats: [
    { id: 'c1', title: 'Архитектура API и миграция v2', messages: 42, updatedAt: Date.now() - 600000 },
    { id: 'c2', title: 'Оптимизация SQL-запросов', messages: 19, updatedAt: Date.now() - 7200000 },
  ],
  switching: null,
  error: '',
  warn: '',
  info: '',
};

function agHtml(theme, collapsed) {
  const card = theme.light
    ? `color-mix(in srgb, #000 4%, ${theme.bg})`
    : `color-mix(in srgb, #fff 4.8%, ${theme.bg})`;
  const border = theme.light ? 'rgba(0,0,0,.12)' : 'rgba(255,255,255,.07)';
  const muted = `color-mix(in srgb, ${theme.fg} 55%, ${theme.bg})`;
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
  #ag-switcher-host{left:26px !important;top:24px !important;bottom:auto !important;}
</style></head>
<body>
<script>localStorage.setItem('agp2-hide','0');localStorage.setItem('agp2-sort','fiveh');localStorage.setItem('agp2-model','gemini');</script>
<script>window.__agSwitcherSend=function(){};</script>
<script>${agUi}</script>
<script>
  window.__agSwitcher.update(${JSON.stringify(agState)});
  (function(){
    var h = document.getElementById('ag-switcher-host');
    if (h) {
      h.style.left='26px'; h.style.top='24px'; h.style.bottom='auto';
      if (${collapsed ? 'false' : 'true'} && h.shadowRoot) {
        var pill = h.shadowRoot.querySelector('.pill');
        if (pill) pill.click();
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
  #gem-switcher-host{left:26px !important;top:24px !important;bottom:auto !important;}
</style></head>
<body>
<script>localStorage.setItem('gemp-hide','0');localStorage.setItem('gemp-sort','fiveh');</script>
<script>window.__gemSwitcherSend=function(){};</script>
<script>${gemUi}</script>
<script>
  window.__gemSwitcher.update(${JSON.stringify(gemState)});
  (function(){
    var h = document.getElementById('gem-switcher-host');
    if (h) {
      h.style.left='26px'; h.style.top='24px'; h.style.bottom='auto';
      if (${collapsed ? 'false' : 'true'} && h.shadowRoot) {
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
    }
  })();
</script>
</body></html>`;
}

for (const t of THEMES) {
  fs.writeFileSync(path.join(out, `ag_panel_${t.id}.html`), agHtml(t, false), 'utf8');
  fs.writeFileSync(path.join(out, `ag_pill_${t.id}.html`), agHtml(t, true), 'utf8');
}
fs.writeFileSync(path.join(out, 'gem_panel.html'), gemHtml(false, true), 'utf8');
fs.writeFileSync(path.join(out, 'gem_pill.html'), gemHtml(true, false), 'utf8');
console.log('Harness files written to', out);
