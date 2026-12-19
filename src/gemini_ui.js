/* Gemini Desktop account switcher panel (инжектируется в окно gemini.google.com).
 * - Визуально и функционально 1 в 1 с Antigravity Switcher:
 *   настоящие 5ч и недельные квоты (getUsageInfo из /u/N/usage), точные % и время до сброса
 * - Бесшовное переключение аккаунтов /u/0/, /u/1/, ...
 * - Отложенное автопереключение при активной генерации (promptBusy)
 * - Переключаемый перенос выбранного чата через контекст-промпт + локальный архив
 */
(function () {
  if (!document.body) return;
  var HOST_ID = 'gem-switcher-host';
  var existingHost = document.getElementById(HOST_ID);
  if (
    window.__gemSwitcherInstalled &&
    window.__gemSwitcher &&
    existingHost &&
    document.body.contains(existingHost) &&
    existingHost.shadowRoot
  ) {
    return;
  }

  // Если предыдущий экземпляр остался в памяти после перестройки DOM — чисто снимаем его слушатели и таймеры
  if (window.__gemSwitcher && typeof window.__gemSwitcher.destroy === 'function') {
    try { window.__gemSwitcher.destroy(); } catch (e) { /* ignore */ }
  }
  var old = document.getElementById(HOST_ID);
  if (old) old.remove();

  /* ---------- поддержка Trusted Types (обязательно на gemini.google.com) ---------- */
  var ttPolicy = window.__gemSwitcherTTPolicy || null;
  if (!ttPolicy && window.trustedTypes && typeof window.trustedTypes.createPolicy === 'function') {
    try {
      ttPolicy = window.trustedTypes.createPolicy('gem-switcher-ui', {
        createHTML: function (s) { return String(s); },
      });
      window.__gemSwitcherTTPolicy = ttPolicy;
    } catch (e) { /* ignore */ }
  }
  function setHtml(el, html) {
    if (!el) return;
    var s = String(html == null ? '' : html);
    el.innerHTML = ttPolicy ? ttPolicy.createHTML(s) : s;
  }

  var host = document.createElement('div');
  host.id = HOST_ID;
  host.style.cssText = 'position:fixed;left:16px;bottom:14px;z-index:2147483640;';
  document.body.appendChild(host);

  /* ---------- позиция, перетаскивание и закрепление ---------- */
  var DOCK_INSET = 8;
  var LS_POS = 'gemp-pos';
  var LS_LOCK = 'gemp-locked';
  var LS_COLLAPSED = 'gemp-collapsed';
  var LS_SORT = 'gemp-sort';
  var LS_HIDE = 'gemp-hide';

  function loadPos() {
    try {
      var raw = localStorage.getItem(LS_POS);
      if (!raw) return null;
      var p = JSON.parse(raw);
      if (p && typeof p.left === 'number' && typeof p.bottom === 'number' && isFinite(p.left) && isFinite(p.bottom)) {
        return { left: p.left, bottom: p.bottom };
      }
    } catch (e) { /* ignore */ }
    return null;
  }

  var customPos = loadPos();
  var locked = localStorage.getItem(LS_LOCK) === '1';
  var collapsed = true; // Всегда запускаем оверлей свёрнутым
  var sortMode = localStorage.getItem(LS_SORT) || 'fiveh';
  var hideEmails = localStorage.getItem(LS_HIDE) === '1';

  function clampPos(left, bottom) {
    var r = host.getBoundingClientRect();
    var w = r.width || 220;
    var h = r.height || 34;
    var maxL = Math.max(DOCK_INSET, window.innerWidth - w - DOCK_INSET);
    var maxB = Math.max(DOCK_INSET, window.innerHeight - h - DOCK_INSET);
    return {
      left: Math.round(Math.max(DOCK_INSET, Math.min(maxL, left))),
      bottom: Math.round(Math.max(DOCK_INSET, Math.min(maxB, bottom))),
    };
  }

  function applyPos(left, bottom) {
    var p = clampPos(left, bottom);
    host.style.left = p.left + 'px';
    host.style.bottom = p.bottom + 'px';
    return p;
  }

  function dock() {
    if (customPos) {
      applyPos(customPos.left, customPos.bottom);
      return;
    }
    applyPos(16, 14);
  }

  dock();
  window.addEventListener('resize', dock);
  var dockTimer = setInterval(dock, 2500);
  var root = host.attachShadow({ mode: 'open' });

  /* ---------- адаптация под тему gemini.google.com ---------- */
  function isDarkPage() {
    try {
      var bg = getComputedStyle(document.body).backgroundColor || '';
      var m = bg.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
      if (m) {
        var lum = (0.299 * +m[1] + 0.587 * +m[2] + 0.114 * +m[3]) / 255;
        return lum < 0.5;
      }
    } catch (e) { /* ignore */ }
    return true;
  }

  function applyTheme() {
    var dark = isDarkPage();
    var bg = dark ? '#1E1F20' : '#FFFFFF';
    var card = dark ? '#252628' : '#F8F9FA';
    var fg = dark ? '#E3E3E3' : '#1F1F1F';
    var border = dark ? 'rgba(255,255,255,.09)' : 'rgba(0,0,0,.10)';
    var muted = dark ? 'rgba(227,227,227,.58)' : 'rgba(31,31,31,.58)';
    var primary = dark ? '#A8C7FA' : '#1A73E8';
    var font = '"Google Sans Text", "Google Sans", "Segoe UI", system-ui, -apple-system, Roboto, sans-serif';
    host.style.setProperty('--agp-card', card);
    host.style.setProperty('--agp-bg', bg);
    host.style.setProperty('--agp-fg', fg);
    host.style.setProperty('--agp-border', border);
    host.style.setProperty('--agp-muted', muted);
    host.style.setProperty('--agp-primary', primary);
    host.style.setProperty('--agp-font', font);
    host.style.setProperty('--agp-track', 'color-mix(in srgb, ' + fg + ' 11%, transparent)');
    host.style.setProperty('--agp-soft', 'color-mix(in srgb, ' + fg + ' 8%, transparent)');
    host.style.setProperty('--agp-hover', 'color-mix(in srgb, ' + fg + ' 7%, transparent)');
  }
  applyTheme();
  var themeObserver = null;
  try {
    themeObserver = new MutationObserver(applyTheme);
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style'] });
    themeObserver.observe(document.body, { attributes: true, attributeFilter: ['class', 'style'] });
  } catch (e) { /* ignore */ }

  /* ---------- состояние UI ---------- */
  var SORTS = [
    { id: 'fiveh', label: 'Остаток за 5ч', short: '5ч' },
    { id: 'weekly', label: 'Остаток за неделю', short: 'нед' },
    { id: 'reset5h', label: 'Сброс окна 5ч', short: '5ч ↻' },
    { id: 'resetweek', label: 'Сброс недели', short: 'нед ↻' },
  ];

  var current = {
    active: '',
    activeAuthUser: 0,
    activeModel: '',
    currentChatId: '',
    currentChatTitle: '',
    sidebarChats: [],
    localChats: [],
    accounts: [],
    switching: null,
    autoSwitching: '',
    pendingSwitch: null,
    error: '',
    warn: '',
    info: '',
    settings: {
      handoffMode: 'pick',
      handoffDepth: 8,
      handoffAutoSend: false,
      saveLocalChat: true,
      autoSwitch: true,
    },
  };

  var pendingEmail = '';
  var pendingRemoveEmail = '';
  var pendingTimer = null;
  var handoffDrawerOpen = false;
  var chatPickerTab = 'sidebar';
  var selectedChat = null;

  var EYE_ON =
    '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" ' +
    'stroke-linecap="round" stroke-linejoin="round"><path d="M1.5 8s2.4-4.2 6.5-4.2S14.5 8 14.5 8s-2.4 4.2-6.5 4.2S1.5 8 1.5 8Z"/>' +
    '<circle cx="8" cy="8" r="1.8"/></svg>';
  var EYE_OFF =
    '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" ' +
    'stroke-linecap="round" stroke-linejoin="round"><path d="M1.5 8s2.4-4.2 6.5-4.2S14.5 8 14.5 8s-2.4 4.2-6.5 4.2S1.5 8 1.5 8Z"/>' +
    '<circle cx="8" cy="8" r="1.8"/><path d="m2.6 13.4 10.8-10.8"/></svg>';
  var LOCK_OPEN =
    '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" ' +
    'stroke-linecap="round" stroke-linejoin="round"><rect x="3.2" y="7.2" width="9.6" height="6.6" rx="1.6"/>' +
    '<path d="M5.4 7.2V5.1a2.6 2.6 0 0 1 5-1"/></svg>';
  var LOCK_CLOSED =
    '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" ' +
    'stroke-linecap="round" stroke-linejoin="round"><rect x="3.2" y="7.2" width="9.6" height="6.6" rx="1.6"/>' +
    '<path d="M5.4 7.2V5.1a2.6 2.6 0 0 1 5.2 0v2.1"/></svg>';

  /* ---------- стили 1 в 1 с Antigravity Switcher ---------- */
  var style = document.createElement('style');
  style.textContent = [
    ':host{all:initial;font-family:var(--agp-font);-webkit-font-smoothing:antialiased}',
    '*{box-sizing:border-box;font-family:var(--agp-font)}',
    '.wrap{position:relative;display:flex;flex-direction:column;align-items:flex-start}',
    '.card{width:460px;background:var(--agp-card);border:1px solid var(--agp-border);border-radius:12px;',
    ' border-bottom-left-radius:6px;box-shadow:0 18px 44px rgba(0,0,0,.5);overflow:hidden}',
    '.head{display:flex;align-items:center;gap:5px;height:34px;padding:0 8px 0 12px;',
    ' border-bottom:1px solid var(--agp-border);user-select:none}',
    '.wrap:not(.locked) .head{cursor:grab}',
    '.wrap.dragging .head,.wrap.dragging .pill{cursor:grabbing !important}',
    '.ic.on,.sortbtn.on{color:var(--agp-primary);background:color-mix(in srgb, var(--agp-primary) 14%, transparent);',
    ' border-color:color-mix(in srgb, var(--agp-primary) 42%, transparent)}',
    '.title{font-size:10px;font-weight:700;letter-spacing:.09em;color:var(--agp-muted);text-transform:uppercase}',
    '.spacer{flex:1}',
    '.sortbtn{display:flex;align-items:center;gap:3px;height:21px;padding:0 6px;border-radius:6px;',
    ' border:1px solid var(--agp-border);background:transparent;color:var(--agp-muted);font-size:10px;cursor:pointer}',
    '.sortbtn:hover{color:var(--agp-fg);background:var(--agp-hover)}',
    '.ic{width:24px;height:24px;border:0;border-radius:7px;background:transparent;color:var(--agp-muted);',
    ' font-size:13px;line-height:1;cursor:pointer;display:flex;align-items:center;justify-content:center}',
    '.ic:hover{background:var(--agp-hover);color:var(--agp-fg)}',
    /* Панель настроек переноса и выбора чата */
    '.hpanel{display:none;padding:9px 12px;border-bottom:1px solid var(--agp-border);',
    ' background:color-mix(in srgb, var(--agp-bg) 60%, var(--agp-card));font-size:11px;color:var(--agp-fg)}',
    '.hpanel.show{display:block}',
    '.hrow{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:7px}',
    '.hrow:last-child{margin-bottom:0}',
    '.hlabel{font-size:10px;color:var(--agp-muted);min-width:56px}',
    '.seg{display:inline-flex;border:1px solid var(--agp-border);border-radius:6px;overflow:hidden}',
    '.seg button{border:0;background:transparent;color:var(--agp-muted);font-size:10px;padding:3px 8px;cursor:pointer}',
    '.seg button:hover{color:var(--agp-fg);background:var(--agp-hover)}',
    '.seg button.on{background:color-mix(in srgb, var(--agp-primary) 18%, transparent);color:var(--agp-primary);font-weight:600}',
    '.seg button:disabled{opacity:.38;cursor:not-allowed;pointer-events:auto}',
    '.chk{display:inline-flex;align-items:center;gap:4px;font-size:10px;color:var(--agp-muted);cursor:pointer;user-select:none}',
    '.chk input{margin:0;accent-color:var(--agp-primary)}',
    '.picker{margin-top:6px;border:1px solid var(--agp-border);border-radius:8px;overflow:hidden;background:var(--agp-card)}',
    '.ptabs{display:flex;align-items:center;gap:4px;padding:4px 6px;border-bottom:1px solid var(--agp-border)}',
    '.ptab{border:0;background:transparent;color:var(--agp-muted);font-size:10px;padding:3px 7px;border-radius:5px;cursor:pointer}',
    '.ptab.on{background:color-mix(in srgb, var(--agp-primary) 16%, transparent);color:var(--agp-primary);font-weight:600}',
    '.pbtn{margin-left:auto;border:1px solid var(--agp-border);background:transparent;color:var(--agp-muted);',
    ' font-size:10px;padding:2px 7px;border-radius:5px;cursor:pointer}',
    '.pbtn:hover{color:var(--agp-fg);background:var(--agp-hover)}',
    '.plist{max-height:132px;overflow-y:auto}',
    '.plist::-webkit-scrollbar{width:6px}',
    '.plist::-webkit-scrollbar-thumb{background:var(--agp-soft);border-radius:3px}',
    '.pitem{display:flex;align-items:center;gap:6px;padding:5px 8px;border-top:1px solid var(--agp-border);cursor:pointer}',
    '.pitem:first-child{border-top:0}',
    '.pitem:hover{background:var(--agp-hover)}',
    '.pitem.sel{background:color-mix(in srgb, var(--agp-primary) 12%, transparent)}',
    '.pitem .ptit{flex:1;min-width:0;font-size:11px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    '.pitem .pmeta{font-size:9.5px;color:var(--agp-muted);flex:0 0 auto}',
    '.pitem .pdel{border:0;background:transparent;color:var(--agp-muted);font-size:11px;cursor:pointer;padding:0 4px;border-radius:4px}',
    '.pitem .pdel:hover{color:#FF6E6E;background:color-mix(in srgb, #FF5555 15%, transparent)}',
    /* Список аккаунтов 1 в 1 с Antigravity */
    '.list{max-height:min(52vh,430px);overflow-y:auto;overflow-x:hidden}',
    '.list::-webkit-scrollbar{width:8px}',
    '.list::-webkit-scrollbar-thumb{background:var(--agp-soft);border-radius:4px}',
    '.row{display:flex;gap:10px;padding:9px 12px 10px;border-top:1px solid var(--agp-border)}',
    '.row:first-child{border-top:0}',
    '.row.active{background:color-mix(in srgb, var(--agp-primary) 5%, transparent)}',
    '.ava{width:26px;height:26px;border-radius:50%;flex:0 0 auto;display:flex;align-items:center;',
    ' justify-content:center;font-size:11px;font-weight:600;background:var(--agp-soft);color:var(--agp-muted);margin-top:1px}',
    '.row.active .ava{background:color-mix(in srgb, var(--agp-primary) 20%, transparent);color:var(--agp-primary)}',
    '.body{flex:1;min-width:0}',
    '.l1{display:flex;align-items:center;gap:6px;min-height:20px}',
    '.email{font-size:12.5px;font-weight:500;color:var(--agp-fg);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    '.tier{font-size:9px;font-weight:700;letter-spacing:.04em;padding:1px 5px;border-radius:4px;flex:0 0 auto;',
    ' color:var(--agp-muted);background:var(--agp-soft)}',
    '.tier.pro{color:var(--agp-primary);background:color-mix(in srgb, var(--agp-primary) 15%, transparent)}',
    '.tier.ultra{color:#F1FA8C;background:color-mix(in srgb, #F1FA8C 15%, transparent)}',
    '.chip,.sw{margin-left:auto;flex:0 0 auto;font-size:11px;padding:3px 10px;border-radius:7px;line-height:1.2}',
    '.chip{color:var(--agp-primary);border:1px solid color-mix(in srgb, var(--agp-primary) 45%, transparent);',
    ' background:color-mix(in srgb, var(--agp-primary) 10%, transparent)}',
    '.warnchip{flex:0 0 auto;margin-left:6px;font-size:10px;padding:3px 8px;border-radius:7px;line-height:1.2;',
    ' color:#FF8A8A;border:1px solid color-mix(in srgb, #FF5555 40%, transparent);',
    ' background:color-mix(in srgb, #FF5555 10%, transparent)}',
    '.actchip{flex:0 0 auto;margin-left:6px;font-size:10px;padding:3px 8px;border-radius:7px;line-height:1.2;',
    ' color:#F1FA8C;border:1px solid color-mix(in srgb, #F1FA8C 40%, transparent);',
    ' background:color-mix(in srgb, #F1FA8C 10%, transparent)}',
    '.row.expired .meters{opacity:.78}',
    '.sw{color:color-mix(in srgb, var(--agp-fg) 75%, transparent);background:transparent;',
    ' border:1px solid var(--agp-border);cursor:pointer}',
    '.sw:hover{color:var(--agp-primary);border-color:color-mix(in srgb, var(--agp-primary) 45%, transparent);',
    ' background:color-mix(in srgb, var(--agp-primary) 10%, transparent)}',
    '.sw.reauth{color:#FF8A8A;border-color:color-mix(in srgb, #FF5555 48%, transparent);',
    ' background:color-mix(in srgb, #FF5555 12%, transparent)}',
    '.sw.reauth:hover{color:#FFB4B4;border-color:color-mix(in srgb, #FF5555 75%, transparent);',
    ' background:color-mix(in srgb, #FF5555 22%, transparent)}',
    '.sw.activate{color:#F1FA8C;border-color:color-mix(in srgb, #F1FA8C 45%, transparent);',
    ' background:color-mix(in srgb, #F1FA8C 10%, transparent)}',
    '.sw.activate:hover{color:#FFF;border-color:color-mix(in srgb, #F1FA8C 75%, transparent);',
    ' background:color-mix(in srgb, #F1FA8C 20%, transparent)}',
    '.chip + .sw.reauth,.chip + .sw.activate{margin-left:6px}',
    '.sw:disabled{opacity:.6;cursor:default}',
    '.del{flex:0 0 auto;width:22px;height:22px;border:0;border-radius:6px;background:transparent;',
    ' color:var(--agp-muted);opacity:0;cursor:pointer;display:flex;align-items:center;justify-content:center;padding:0}',
    '.row:hover .del,.del.confirm{opacity:1}',
    '.del:hover,.del.confirm{color:#FF6E6E;background:color-mix(in srgb, #FF5555 14%, transparent)}',
    '.meters{display:flex;gap:14px;margin-top:5px}',
    '.meter{display:flex;flex-direction:column;gap:3px;width:188px}',
    '.mhead{display:flex;align-items:baseline;gap:4px;font-size:9.5px;color:var(--agp-muted);line-height:1.2}',
    '.mhead i{font-style:normal;flex:0 0 auto}',
    '.mhead .msep{opacity:.65;flex:0 0 auto}',
    '.mhead u{text-decoration:none;color:var(--agp-muted);white-space:nowrap}',
    '.mrow{display:flex;align-items:center;gap:4px}',
    '.bar{position:relative;flex:1;height:8px;border-radius:4px;background:var(--agp-track);overflow:hidden}',
    '.bar s{position:absolute;left:0;top:0;bottom:0;border-radius:4px;display:block;transition:width .35s ease}',
    '.mrow em{font-style:normal;font-size:10px;color:var(--agp-muted);width:32px;text-align:left;flex:0 0 auto}',
    /* Уведомления и футер */
    '.note{margin:6px 12px 9px;padding:6px 8px;border-radius:7px;font-size:10.5px;line-height:1.35;',
    ' display:none;align-items:flex-start;gap:8px}',
    '.note.show{display:flex}',
    '.note .ntext{flex:1;color:var(--agp-fg)}',
    '.note .nx{border:0;background:transparent;color:var(--agp-muted);font-size:14px;line-height:1;cursor:pointer;padding:0 2px}',
    '.note .nactions{display:flex;gap:6px;margin-top:5px}',
    '.note .nbtn{border:1px solid var(--agp-border);background:transparent;color:var(--agp-fg);font-size:10px;padding:2px 7px;border-radius:5px;cursor:pointer}',
    '.note .nbtn.pri{border-color:color-mix(in srgb, var(--agp-primary) 50%, transparent);color:var(--agp-primary)}',
    '.note.info{background:color-mix(in srgb, var(--agp-primary) 9%, transparent);border:1px solid color-mix(in srgb, var(--agp-primary) 26%, transparent)}',
    '.note.warn{background:color-mix(in srgb, #F1FA8C 9%, transparent);border:1px solid color-mix(in srgb, #F1FA8C 26%, transparent)}',
    '.note.err{background:color-mix(in srgb, #FF5555 9%, transparent);border:1px solid color-mix(in srgb, #FF5555 28%, transparent)}',
    '.empty{padding:12px;font-size:11px;color:var(--agp-muted)}',
    '.foot{display:flex;align-items:center;gap:6px;padding:4px 10px 5px;border-top:1px solid var(--agp-border)}',
    '.modbtn{display:inline-flex;align-items:center;gap:4px;border:1px solid var(--agp-border);background:transparent;',
    ' color:var(--agp-muted);font-size:10px;padding:2px 7px;border-radius:5px;cursor:pointer;line-height:1.2}',
    '.modbtn:hover{color:var(--agp-fg);background:var(--agp-hover)}',
    '.modbtn.on{color:var(--agp-primary);border-color:color-mix(in srgb, var(--agp-primary) 42%, transparent);',
    ' background:color-mix(in srgb, var(--agp-primary) 10%, transparent)}',
    '.modbtn .mdot{width:5px;height:5px;border-radius:50%;background:currentColor}',
    '.quitbtn,.fmeta{display:inline-flex;align-items:center;gap:5px;border:0;background:transparent;',
    ' color:var(--agp-muted);font-size:10px;padding:2px 6px;border-radius:5px;line-height:1.2}',
    '.fmeta{margin-left:auto;max-width:140px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    '.verwrap{display:inline-flex;align-items:center;gap:4px;font-size:10px;color:var(--agp-muted);flex:0 0 auto}',
    '.verbtn{width:20px;height:20px;border:0;border-radius:5px;background:transparent;color:var(--agp-muted);',
    ' cursor:pointer;display:inline-flex;align-items:center;justify-content:center;padding:0}',
    '.verbtn:hover{color:var(--agp-fg);background:var(--agp-hover)}',
    '.verbtn:disabled{opacity:.5;cursor:default}',
    '.mnote{font-size:10.5px;line-height:1.3;color:var(--agp-muted);padding:2px 0 1px}',
    '.menu{position:absolute;top:36px;right:8px;min-width:172px;padding:4px;border-radius:8px;',
    ' background:var(--agp-card);border:1px solid var(--agp-border);box-shadow:0 14px 34px rgba(0,0,0,.55);display:none;z-index:5}',
    '.menu.addmenu{right:58px;min-width:210px}',
    '.menu.show{display:block}',
    '.menu button{display:flex;align-items:center;width:100%;border:0;background:transparent;',
    ' color:var(--agp-fg);font-size:11px;padding:6px 8px;border-radius:6px;cursor:pointer;text-align:left}',
    '.menu button:hover{background:var(--agp-hover)}',
    '.menu button .tick{margin-left:auto;color:var(--agp-primary);opacity:0;font-size:10px}',
    '.menu button.on .tick{opacity:1}',
    /* Свёрнутая пилюля 1 в 1 */
    '.pill{display:none;align-items:center;gap:7px;height:30px;padding:0 11px;border-radius:999px;',
    ' background:var(--agp-card);border:1px solid var(--agp-border);color:var(--agp-fg);',
    ' font-size:11px;cursor:pointer;box-shadow:0 10px 26px rgba(0,0,0,.45);max-width:540px}',
    '.pill:hover{border-color:color-mix(in srgb, var(--agp-primary) 35%, var(--agp-border))}',
    '.pill .pdot{width:6px;height:6px;border-radius:50%;background:var(--agp-primary);flex:0 0 auto}',
    '.pill.warn{border-color:color-mix(in srgb, #F1FA8C 45%, var(--agp-border))}',
    '.pill.warn .pdot{background:#F1FA8C}',
    '.pill b{font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:210px}',
    '.pill .pv{color:var(--agp-muted);white-space:nowrap}',
    '.pill .pchev{color:var(--agp-muted);margin-left:2px;display:flex;flex:0 0 auto}',
    '.wrap.collapsed .pill{display:flex}',
    '.wrap.collapsed .card{display:none}',
    /* Баннер автообновления 1 в 1 с Antigravity Switcher */
    '.update{display:none;align-items:center;gap:10px;padding:8px 12px;border-bottom:1px solid var(--agp-border);',
    ' background:color-mix(in srgb, var(--agp-primary) 10%, transparent)}',
    '.update.show{display:flex}',
    '.update .ut{flex:1;font-size:11px;line-height:1.35;color:var(--agp-fg)}',
    '.update .ut b{color:var(--agp-primary);font-weight:600}',
    '.update .ub{flex:0 0 auto;height:24px;padding:0 10px;border-radius:7px;font-size:11px;cursor:pointer;',
    ' border:1px solid color-mix(in srgb, var(--agp-primary) 50%, transparent);',
    ' background:color-mix(in srgb, var(--agp-primary) 16%, transparent);color:var(--agp-primary)}',
    '.update .ub:hover{background:color-mix(in srgb, var(--agp-primary) 26%, transparent)}',
    '.update .ub:disabled{opacity:.7;cursor:default}',
    '.update .ue{font-size:10px;color:#FF6E6E;margin-top:3px}',
    /* Прогресс-бар и блокировка во время переноса */
    '.pbar{display:none;padding:8px 12px;border-bottom:1px solid var(--agp-border);',
    ' background:color-mix(in srgb, var(--agp-primary) 10%, transparent)}',
    '.pbar.show{display:block}',
    '.pbar-top{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:10.5px;color:var(--agp-fg);margin-bottom:5px}',
    '.pbar-pct{font-weight:600;color:var(--agp-primary);flex:0 0 auto}',
    '.pbar-track{height:5px;border-radius:3px;background:var(--agp-track);overflow:hidden}',
    '.pbar-fill{height:100%;border-radius:3px;background:var(--agp-primary);transition:width .35s ease}',
    '.wrap.busy .list,.wrap.busy .hpanel,.wrap.busy #add,.wrap.busy #refresh,.wrap.busy #handoffbtn,.wrap.busy #sortbtn{pointer-events:none;opacity:.52;user-select:none}',
  ].join('');

  var wrap = document.createElement('div');
  wrap.className = 'wrap' + (collapsed ? ' collapsed' : '') + (locked ? ' locked' : '');

  var pill = document.createElement('button');
  pill.className = 'pill';

  var card = document.createElement('div');
  card.className = 'card';

  var head = document.createElement('div');
  head.className = 'head';
  setHtml(head,
    '<span class="title" title="Перетащите, чтобы переместить · двойной клик сбросит позицию">AG+G · Gemini</span>' +
    '<span class="spacer"></span>' +
    '<button class="sortbtn" id="handoffbtn" title="Настройки переноса чата при смене аккаунта">' +
      '<span id="handofflabel">Перенос: выбор</span>' +
    '</button>' +
    '<button class="sortbtn" id="sortbtn" title="Сортировка аккаунтов">' +
      '<span id="sortlabel">5ч</span>' +
      '<svg viewBox="0 0 16 16" width="10" height="10" fill="none" stroke="currentColor" stroke-width="1.7" ' +
      'stroke-linecap="round" stroke-linejoin="round"><path d="M4 6.2 8 10l4-3.8"/></svg>' +
    '</button>' +
    '<button class="ic" id="lock"></button>' +
    '<button class="ic" id="eye" title="Скрыть адреса почты"></button>' +
    '<button class="ic" id="add" title="Добавить аккаунт">' +
      '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M8 3.5v9M3.5 8h9"/></svg>' +
    '</button>' +
    '<button class="ic" id="refresh" title="Обновить квоты">' +
      '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">' +
      '<path d="M13.2 8a5.2 5.2 0 1 1-1.6-3.7"/><path d="M13.4 2.8v3.4h-3.4"/></svg>' +
    '</button>' +
    '<button class="ic" id="collapse" title="Свернуть панель">' +
      '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 6.2 8 10.4l4.5-4.2"/></svg>' +
    '</button>');

  var updateBar = document.createElement('div');
  updateBar.className = 'update';
  setHtml(updateBar, '<div class="ut" id="ut"></div><button class="ub" id="ub">Обновить</button>');

  var hpanel = document.createElement('div');
  hpanel.className = 'hpanel';

  var pbar = document.createElement('div');
  pbar.className = 'pbar';

  var list = document.createElement('div');
  list.className = 'list';

  var note = document.createElement('div');
  note.className = 'note';

  var foot = document.createElement('div');
  foot.className = 'foot';
  setHtml(foot,
    '<button class="modbtn on" id="modAg" title="Включить или отключить панель Antigravity"><span class="mdot"></span>AG</button>' +
    '<button class="modbtn on" id="modGem" title="Отключить панель Gemini — Antigravity продолжит работать"><span class="mdot"></span>Gemini</button>' +
    '<span class="fmeta" id="fmeta"></span>' +
    '<span class="verwrap">' +
      '<span id="verlabel"></span>' +
      '<button class="verbtn" id="chkUpd" title="Проверить обновления">' +
        '<svg viewBox="0 0 16 16" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">' +
        '<path d="M8 2.5v7.2M5.2 7.2 8 10l2.8-2.8M3 12.8h10"/></svg>' +
      '</button>' +
    '</span>');

  var menu = document.createElement('div');
  menu.className = 'menu';
  setHtml(menu, SORTS.map(function (s) {
    return '<button data-sort="' + s.id + '">' + s.label + '<span class="tick">✓</span></button>';
  }).join(''));

  var addMenu = document.createElement('div');
  addMenu.className = 'menu addmenu';
  setHtml(addMenu,
    '<button data-add="google">Войти в ещё один аккаунт Google</button>' +
    '<button data-add="current">Сохранить текущий аккаунт</button>');

  card.appendChild(head);
  card.appendChild(updateBar);
  card.appendChild(pbar);
  card.appendChild(hpanel);
  card.appendChild(list);
  card.appendChild(note);
  card.appendChild(foot);
  wrap.appendChild(card);
  wrap.appendChild(menu);
  wrap.appendChild(addMenu);
  wrap.appendChild(pill);
  root.appendChild(style);
  root.appendChild(wrap);

  var eyeBtn = head.querySelector('#eye');
  var lockBtn = head.querySelector('#lock');
  setHtml(eyeBtn, hideEmails ? EYE_OFF : EYE_ON);
  eyeBtn.title = hideEmails ? 'Показать адреса почты' : 'Скрыть адреса почты';
  function syncLockUi() {
    wrap.classList.toggle('locked', locked);
    lockBtn.classList.toggle('on', locked);
    setHtml(lockBtn, locked ? LOCK_CLOSED : LOCK_OPEN);
    lockBtn.title = locked ? 'Открепить панель' : 'Закрепить панель';
  }
  syncLockUi();

  /* ---------- связь с демоном ---------- */
  function send(payload) {
    try {
      if (typeof window.__gemSwitcherSend === 'function') {
        window.__gemSwitcherSend(JSON.stringify(payload));
      }
    } catch (e) { /* ignore */ }
  }

  function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function maskEmail(email) {
    if (!hideEmails || !email) return email;
    var at = email.indexOf('@');
    if (at < 0) return '•••';
    return email.charAt(0) + '•••' + email.slice(at);
  }

  function fmtPct(v) {
    if (v == null || isNaN(v)) return '—';
    var p = v * 100;
    return (p >= 10 ? Math.round(p) : Math.round(p * 10) / 10) + '%';
  }

  function barColor(v) {
    if (v == null) return 'var(--agp-track)';
    if (v >= 0.5) return '#50FA7B';
    if (v >= 0.2) return '#F1FA8C';
    return '#FF5555';
  }

  function timeLeft(iso) {
    if (!iso) return '';
    var t = Date.parse(iso);
    if (isNaN(t)) return '';
    var m = Math.round((t - Date.now()) / 60000);
    if (m <= 0) return '0м';
    if (m < 60) return m + 'м';
    var h = Math.floor(m / 60);
    if (h < 24) return h + 'ч ' + (m % 60) + 'м';
    var d = Math.floor(h / 24);
    return d + 'д ' + (h % 24) + 'ч';
  }

  function meter(label, q) {
    var v = q && q.pct != null ? q.pct : null;
    var w = v == null ? 0 : Math.max(2, Math.min(100, v * 100));
    var time = q && q.reset ? timeLeft(q.reset) : '';
    var tip = q && q.reset ? 'Сброс через ' + timeLeft(q.reset) : 'Нет данных';
    return '<span class="meter" title="' + escapeHtml(tip) + '">' +
      '<span class="mhead"><i>' + label + '</i>' + (time ? '<span class="msep">·</span><u>' + time + '</u>' : '') + '</span>' +
      '<span class="mrow">' +
        '<b class="bar"><s style="width:' + w + '%;background:' + barColor(v) + '"></s></b>' +
        '<em>' + fmtPct(v) + '</em>' +
      '</span></span>';
  }

  /* ---------- фоновый опрос реальных квот (/u/0..N/usage -> getUsageInfo) ---------- */
  function extractUsageJson(html) {
    if (!html) return null;
    var unesc = html.replace(/\\"/g, '"').replace(/\\\//g, '/');
    var key = '"getUsageInfo":{';
    var pos = 0;
    while ((pos = unesc.indexOf(key, pos)) >= 0) {
      var start = pos + key.length - 1;
      var depth = 0, inStr = false, esc = false, end = -1;
      var lim = Math.min(unesc.length, start + 4500);
      for (var j = start; j < lim; j++) {
        var ch = unesc[j];
        if (inStr) {
          if (esc) esc = false;
          else if (ch === '\\') esc = true;
          else if (ch === '"') inStr = false;
        } else {
          if (ch === '"') inStr = true;
          else if (ch === '{') depth++;
          else if (ch === '}') {
            depth--;
            if (depth === 0) { end = j + 1; break; }
          }
        }
      }
      if (end > start) {
        try {
          var obj = JSON.parse(unesc.slice(start, end));
          if (obj && Array.isArray(obj.pools)) return obj;
        } catch (e) { /* ignore */ }
      }
      pos += key.length;
    }
    return null;
  }

  async function fetchAllAccountQuotas(maxSlots, knownSlots) {
    if (location.hostname !== 'gemini.google.com') {
      return {
        skippedHost: true,
        rows: [],
        needsBootstrap: [],
        osidRedirectSlots: [],
        fallbackSlots: [],
        checkedSlots: 0,
      };
    }
    var maxKnown = -1;
    if (Array.isArray(knownSlots)) {
      for (var k = 0; k < knownSlots.length; k++) {
        var s = parseInt(knownSlots[k], 10);
        if (isFinite(s) && s > maxKnown) maxKnown = s;
      }
    }
    var limit = Math.min(12, Math.max(1, Number(maxSlots) || 10, maxKnown + 2));
    var out = [];
    var needsBootstrap = [];
    var osidRedirectSlots = [];
    var fallbackSlots = [];
    var seenEmails = {};
    var consecutiveErrors = 0;
    var consecutiveEmpty = 0;
    var checkedSlots = 0;

    for (var i = 0; i < limit; i++) {
      checkedSlots = i + 1;
      try {
        // fetch с redirect:'follow' никогда не навигирует основное окно, но корректно проходит same-origin редиректы
        // (например /u/i/usage -> /u/i/usage?pli=1), позволяя по r.url отличить fallback на /u/0 от живого слота
        var r = await fetch('/u/' + i + '/usage', { credentials: 'include', redirect: 'follow' });
        if (r.type === 'opaqueredirect' || r.status === 0) {
          osidRedirectSlots.push({ authUser: i, reason: 'opaqueredirect' });
          consecutiveErrors++;
          if (i > maxKnown && consecutiveErrors >= 3) break;
          continue;
        }
        if (!r.ok) {
          if (r.status === 401 || r.status === 403) {
            osidRedirectSlots.push({ authUser: i, reason: 'http_' + r.status });
            needsBootstrap.push(i);
            consecutiveErrors++;
            if (i > maxKnown && consecutiveErrors >= 3) break;
            continue;
          }
          if (i > maxKnown) break;
          continue;
        }
        consecutiveErrors = 0;

        var finalUrl = String(r.url || '');
        var mFinalSlot = finalUrl.match(/\/u\/(\d+)(?:\/|$)/);
        var finalSlot = mFinalSlot ? parseInt(mFinalSlot[1], 10) : -1;

        var html = await r.text();
        var looksLikeLogin = /accounts\.google\.com\/(?:ServiceLogin|v3\/signin|InteractiveLogin)/i.test(html) &&
          !/"oPEP7c":"[^"]+@[^"]+"/.test(html);
        var mEmail = html.match(/"oPEP7c":"([^"]+)"/);
        var email = mEmail ? mEmail[1].trim() : '';

        if (!email || looksLikeLogin) {
          osidRedirectSlots.push({ authUser: i, reason: looksLikeLogin ? 'login_page' : 'no_session' });
          consecutiveEmpty++;
          if (i > maxKnown && consecutiveEmpty >= 2) break;
          continue;
        }
        consecutiveEmpty = 0;
        var low = email.toLowerCase();

        // Same-origin 302 /u/i/usage -> /u/0/usage (или дубль уже найденного email):
        // слота /u/i в текущей Google-сессии нет (это НЕ unbootstrapped OSID-слот!).
        if ((i > 0 && r.redirected && finalSlot === 0) || seenEmails[low]) {
          fallbackSlots.push({ authUser: i, fallbackEmail: email });
          if (i > maxKnown) break;
          continue;
        }
        seenEmails[low] = true;

        var usage = extractUsageJson(html);
        var fiveh = null;
        var weekly = null;
        var tier = '';
        if (usage) {
          tier = usage.subscriptionTier || '';
          var pools = usage.pools || [];
          for (var p = 0; p < pools.length; p++) {
            var pool = pools[p];
            if (!pool) continue;
            var used = typeof pool.percentageUsed === 'number' ? pool.percentageUsed : null;
            var rem = used != null ? Math.max(0, Math.min(1, 1 - used)) : null;
            var reset = (pool.gxu && pool.gxu.windowRefreshesAt) || '';
            var item = { pct: rem, reset: reset, credits: pool.remainingCredits || '' };
            if (pool.poolType === 'GXU_FIVE_HOURLY') fiveh = item;
            else if (pool.poolType === 'GXU_WEEKLY') weekly = item;
          }
        }
        out.push({ authUser: i, email: email, tier: tier, fiveh: fiveh, weekly: weekly });
      } catch (e) {
        // Кросс-доменный 302 на accounts.google.com/ServiceLogin?osid=1&authuser=i вызывает CORS TypeError:
        // слот существует в Google, но OSID-кука для gemini.google.com ещё не выдана (или истекла Google-сессия — уточнит демон).
        osidRedirectSlots.push({ authUser: i, reason: 'osid_redirect' });
        needsBootstrap.push(i);
        consecutiveErrors++;
        if (i > maxKnown && consecutiveErrors >= 3) break;
      }
    }
    return {
      rows: out,
      needsBootstrap: needsBootstrap,
      osidRedirectSlots: osidRedirectSlots,
      fallbackSlots: fallbackSlots,
      checkedSlots: checkedSlots,
    };
  }

  /* ---------- парсинг страницы gemini.google.com ---------- */
  function detectAuthUser() {
    var m = location.pathname.match(/\/u\/(\d+)(?:\/|$)/);
    return m ? parseInt(m[1], 10) : 0;
  }

  function detectEmail() {
    try {
      if (window.WIZ_global_data && typeof window.WIZ_global_data.oPEP7c === 'string' && window.WIZ_global_data.oPEP7c.indexOf('@') > 0) {
        return window.WIZ_global_data.oPEP7c.trim();
      }
    } catch (e) { /* ignore */ }
    var els = document.querySelectorAll('a[aria-label*="@"], button[aria-label*="@"], [data-email]');
    for (var i = 0; i < els.length; i++) {
      var val = els[i].getAttribute('data-email') || els[i].getAttribute('aria-label') || '';
      var m = val.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);
      if (m) return m[0];
    }
    return '';
  }

  function detectActiveModel() {
    var selectors = [
      '[data-test-id="bard-mode-menu-button"]',
      'button.logo-pill-btn',
      '.mode-picker button',
      'header button',
    ];
    for (var i = 0; i < selectors.length; i++) {
      var el = document.querySelector(selectors[i]);
      if (el && el.innerText) {
        var t = el.innerText.replace(/\s+/g, ' ').trim();
        if (t && t.length < 40 && /(pro|flash|think|ultra|gemini|2\.|3\.|4\.)/i.test(t)) return t;
      }
    }
    return '';
  }

  function detectCurrentChat() {
    var m = location.pathname.match(/\/app\/([A-Za-z0-9_-]+)/);
    var id = m ? m[1] : '';
    var title = '';
    var h = document.querySelector('conversation-title, .conversation-title, [data-test-id="conversation-title"]');
    if (h && h.innerText) title = h.innerText.trim();
    if (!title && id) {
      var activeLink = document.querySelector('a[href*="/app/' + id + '"]');
      if (activeLink && activeLink.innerText) title = activeLink.innerText.replace(/\s+/g, ' ').trim();
    }
    if (!title) {
      var dt = (document.title || '').replace(/\s*[-–—]\s*Gemini\s*$/i, '').trim();
      if (dt && !/^gemini$/i.test(dt)) title = dt;
    }
    return { id: id, title: title };
  }

  function collectSidebarChats() {
    var links = document.querySelectorAll('a[href*="/app/"]');
    var seen = {};
    var out = [];
    for (var i = 0; i < links.length; i++) {
      var a = links[i];
      var href = a.href || a.getAttribute('href') || '';
      var m = href.match(/\/app\/([A-Za-z0-9_-]+)/);
      if (!m) continue;
      var id = m[1];
      if (seen[id]) continue;
      var title = (a.innerText || a.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim();
      if (!title) title = 'Чат ' + id.slice(0, 8);
      seen[id] = true;
      out.push({ id: id, title: title.slice(0, 90), url: href });
      if (out.length >= 40) break;
    }
    return out;
  }

  function extractNodeText(el) {
    if (!el) return '';
    var clone = el.cloneNode(true);
    var trash = clone.querySelectorAll(
      'button, mat-icon, .action-buttons, message-actions, .cdk-visually-hidden, .sr-only, .visually-hidden, [aria-hidden="true"]'
    );
    for (var j = 0; j < trash.length; j++) trash[j].remove();
    var pres = clone.querySelectorAll('pre');
    for (var i = 0; i < pres.length; i++) {
      var codeText = pres[i].textContent || '';
      var wrapNode = document.createTextNode('\n```\n' + codeText.trim() + '\n```\n');
      pres[i].parentNode.replaceChild(wrapNode, pres[i]);
    }
    // В неприсоединённом клоне innerText работает как textContent и склеивает <li>/<p>:
    // вставляем явные переносы строк и маркеры списков
    var brs = clone.querySelectorAll('br');
    for (var b = 0; b < brs.length; b++) {
      brs[b].parentNode.replaceChild(document.createTextNode('\n'), brs[b]);
    }
    var lis = clone.querySelectorAll('li');
    for (var l = 0; l < lis.length; l++) {
      lis[l].insertBefore(document.createTextNode('\n- '), lis[l].firstChild);
    }
    var blocks = clone.querySelectorAll('p, div, h1, h2, h3, h4, blockquote, tr');
    for (var k = 0; k < blocks.length; k++) {
      blocks[k].appendChild(document.createTextNode('\n'));
    }
    return (clone.textContent || '')
      .replace(/^(?:You said|Вы сказали)\s*[:\n]?\s*/i, '')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  function findChatScroller() {
    var direct = document.querySelector('infinite-scroller, [data-test-id="chat-history-container"], .chat-history');
    if (direct && direct.scrollHeight > direct.clientHeight) return direct;
    var msg = document.querySelector('user-query, model-response');
    var cur = msg ? msg.parentElement : null;
    while (cur && cur !== document.body) {
      var st = getComputedStyle(cur);
      if ((st.overflowY === 'auto' || st.overflowY === 'scroll') && cur.scrollHeight > cur.clientHeight + 20) {
        return cur;
      }
      cur = cur.parentElement;
    }
    return document.scrollingElement || document.documentElement;
  }

  /** Прокручивает чат до самого верха, чтобы Gemini подгрузил всю ленивую историю. */
  async function loadFullChatHistory(targetCount) {
    var scroller = findChatScroller();
    if (!scroller) return;
    var prevCount = document.querySelectorAll('user-query, model-response').length;
    var stableRounds = 0;
    for (var step = 0; step < 25; step++) {
      if (targetCount > 0 && prevCount >= targetCount) break;
      scroller.scrollTop = 0;
      scroller.dispatchEvent(new Event('scroll', { bubbles: true }));
      await new Promise(function (r) { setTimeout(r, 450); });
      var nowCount = document.querySelectorAll('user-query, model-response').length;
      if (nowCount > prevCount) {
        prevCount = nowCount;
        stableRounds = 0;
      } else {
        stableRounds++;
        // Две проверки подряд без новых сообщений на scrollTop===0 -> дошли до начала чата
        if (stableRounds >= 2 && scroller.scrollTop <= 5) break;
      }
    }
  }

  async function extractCurrentChat(depth) {
    var needAll = !depth || depth <= 0;
    await loadFullChatHistory(needAll ? 0 : depth);

    var chat = detectCurrentChat();
    var nodes = document.querySelectorAll('user-query, model-response');
    var messages = [];
    for (var i = 0; i < nodes.length; i++) {
      var tag = nodes[i].tagName.toLowerCase();
      var role = tag === 'user-query' ? 'user' : 'model';
      var txt = '';
      if (role === 'user') {
        var lines = nodes[i].querySelectorAll('.query-text-line');
        if (lines && lines.length) {
          var parts = [];
          for (var k = 0; k < lines.length; k++) {
            var lt = (lines[k].innerText || lines[k].textContent || '').trim();
            if (lt) parts.push(lt);
          }
          txt = parts.join('\n').trim();
        }
        if (!txt) {
          var uEl = nodes[i].querySelector('.query-text, .user-query-bubble-with-background') || nodes[i];
          txt = extractNodeText(uEl);
        }
      } else {
        var mEl = nodes[i].querySelector('.markdown, message-content, .model-response-text') || nodes[i];
        txt = extractNodeText(mEl);
      }
      if (txt) messages.push({ role: role, text: txt });
    }
    if (depth && depth > 0 && messages.length > depth) {
      messages = messages.slice(-depth);
    }
    return {
      id: chat.id,
      title: chat.title || 'Чат Gemini',
      url: location.href,
      messages: messages,
    };
  }

  /* ---------- вставка контекст-промпта после переключения ---------- */
  function findComposer() {
    var sels = [
      'rich-textarea .ql-editor[contenteditable="true"]',
      '.ql-editor[contenteditable="true"]',
      'div[role="textbox"][contenteditable="true"]',
      'textarea',
    ];
    for (var i = 0; i < sels.length; i++) {
      var el = document.querySelector(sels[i]);
      if (el && el.offsetParent !== null) return el;
    }
    return null;
  }

  function findSendButton() {
    var sels = [
      'button.send-button',
      'button[aria-label*="Send"]',
      'button[aria-label*="Отправить"]',
      'button[data-test-id="send-button"]',
    ];
    for (var i = 0; i < sels.length; i++) {
      var btn = document.querySelector(sels[i]);
      if (btn && btn.offsetParent !== null && !btn.disabled) return btn;
    }
    return null;
  }

  function applyHandoff(promptText, autoSend, hasAttachedFile) {
    return new Promise(function (resolve) {
      var tries = 0;
      var timer = setInterval(function () {
        tries++;
        var box = findComposer();
        if (!box) {
          if (tries >= 24) {
            clearInterval(timer);
            resolve(false);
          }
          return;
        }
        clearInterval(timer);
        try {
          box.focus();
          if (box.tagName === 'TEXTAREA') {
            box.value = promptText;
            box.dispatchEvent(new Event('input', { bubbles: true }));
          } else {
            // Устанавливаем выделение внутрь редактора для надёжного execCommand в Quill
            try {
              var sel = window.getSelection();
              var rng = document.createRange();
              rng.selectNodeContents(box);
              sel.removeAllRanges();
              sel.addRange(rng);
            } catch (e) { /* ignore */ }
            var inserted = false;
            try { inserted = document.execCommand('insertText', false, promptText); } catch (e) { inserted = false; }
            if (!inserted || !(box.innerText || '').trim()) {
              // Фоллбэк без innerHTML (совместимо с Trusted Types)
              while (box.firstChild) box.removeChild(box.firstChild);
              var lines = String(promptText || '').split('\n');
              for (var li = 0; li < lines.length; li++) {
                var p = document.createElement('p');
                p.textContent = lines[li] || '\u00A0';
                box.appendChild(p);
              }
              box.classList.remove('ql-blank');
              box.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: promptText }));
            }
          }
          if (autoSend) {
            setTimeout(function () {
              var btn = findSendButton();
              if (btn) btn.click();
              resolve(true);
            }, hasAttachedFile ? 1400 : 400);
          } else {
            resolve(true);
          }
        } catch (e) {
          resolve(false);
        }
      }, 500);
    });
  }

  /* ---------- детектор активности (promptBusy) ---------- */
  var lastBusy = false;
  function getChatMeta() {
    var chat = detectCurrentChat();
    var msgCount = document.querySelectorAll('user-query, model-response').length;
    return { id: chat.id, title: chat.title || 'Чат Gemini', url: location.href, msgCount: msgCount };
  }

  /** Пробует переключить модель на быструю (Fast/Flash), чтобы не тратить Pro-квоту на выжимку. */
  async function trySwitchToFastModel() {
    try {
      var btn = document.querySelector('[data-test-id="bard-mode-menu-button"], button.logo-pill-btn, .mode-picker button');
      if (!btn || btn.offsetParent === null) return false;
      var curTxt = (btn.innerText || '').toLowerCase();
      if (/\b(fast|flash|быстр)/i.test(curTxt) && !/pro|think|ultra|neon/i.test(curTxt)) return true;
      btn.click();
      await new Promise(function (r) { setTimeout(r, 380); });
      var items = document.querySelectorAll('[role="menuitem"], [role="option"], button.mat-mdc-menu-item, .mat-mdc-menu-content button');
      for (var i = 0; i < items.length; i++) {
        var it = items[i];
        var t = (it.innerText || '').trim();
        if (/\b(fast|flash|быстр)/i.test(t) && !/pro|think|ultra|neon/i.test(t)) {
          it.click();
          await new Promise(function (r) { setTimeout(r, 320); });
          return true;
        }
      }
      // Закрываем меню, если не нашли Fast
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    } catch (e) { /* ignore */ }
    return false;
  }

  /** Запрашивает у самого Gemini полный семантический AI-бриф всего чата и ждёт готовый ответ. */
  async function generateAiBrief(promptText) {
    try {
      await trySwitchToFastModel();
      var prevNodes = document.querySelectorAll('model-response');
      var prevCount = prevNodes.length;
      var sent = await applyHandoff(promptText, true, false);
      if (!sent) return { ok: false, reason: 'composer_not_found' };

      // 1. Ждём старта генерации или появления нового model-response (до 12 сек)
      var started = false;
      for (var w = 0; w < 24; w++) {
        await new Promise(function (r) { setTimeout(r, 500); });
        if (isPromptBusyNow() || document.querySelectorAll('model-response').length > prevCount) {
          started = true;
          break;
        }
      }
      if (!started) return { ok: false, reason: 'no_response_started' };

      // 2. Ждём окончания генерации и стабилизации текста (до 55 сек)
      var lastTxt = '';
      var stable = 0;
      for (var s = 0; s < 90; s++) {
        await new Promise(function (r) { setTimeout(r, 600); });
        var curNodes = document.querySelectorAll('model-response');
        var lastNode = curNodes.length > prevCount ? curNodes[curNodes.length - 1] : null;
        var curTxt = lastNode
          ? extractNodeText(lastNode.querySelector('.markdown, message-content, .model-response-text') || lastNode)
          : '';
        var busyNow = isPromptBusyNow();
        if (!busyNow && curTxt.length >= 60) {
          if (curTxt === lastTxt) {
            stable++;
            if (stable >= 2) {
              // Проверяем, не пришёл ли вместо брифа текст ошибки лимита
              if (/(достигли лимита|превышен лимит|reached your limit|usage limit|something went wrong)/i.test(curTxt) && curTxt.length < 260) {
                return { ok: false, reason: 'limit_message' };
              }
              return { ok: true, briefText: curTxt };
            }
          } else {
            stable = 0;
            lastTxt = curTxt;
          }
        } else {
          stable = 0;
          if (curTxt) lastTxt = curTxt;
        }
      }
      if (lastTxt.length >= 80) return { ok: true, briefText: lastTxt };
      return { ok: false, reason: 'timeout' };
    } catch (e) {
      return { ok: false, reason: String(e && e.message || e) };
    }
  }

  function isPromptBusyNow() {
    var stopBtn = document.querySelector(
      'button[aria-label*="Stop"], button[aria-label*="Остановить"], button.stop-button, [data-test-id="stop-button"]'
    );
    return !!(stopBtn && stopBtn.offsetParent !== null);
  }

  function reportPageInfo() {
    var chat = detectCurrentChat();
    send({
      cmd: 'pageInfo',
      url: location.href,
      authUser: detectAuthUser(),
      hasExplicitSlot: /\/u\/\d+(?:\/|$)/.test(location.pathname),
      email: detectEmail(),
      activeModel: detectActiveModel(),
      currentChatId: chat.id,
      currentChatTitle: chat.title,
      sidebarChats: collectSidebarChats(),
    });
  }

  var monitorTimer = setInterval(function () {
    var b = isPromptBusyNow();
    if (b !== lastBusy) {
      lastBusy = b;
      send({ cmd: 'promptBusy', busy: b });
    }
  }, 1500);

  var infoTimer = setInterval(reportPageInfo, 5000);
  setTimeout(reportPageInfo, 800);

  /* ---------- сортировка и рендер 1 в 1 с Antigravity ---------- */
  function pctOf(q) {
    return q && q.pct != null ? q.pct : -1;
  }

  function resetOf(q) {
    var t = q && q.reset ? Date.parse(q.reset) : NaN;
    return isNaN(t) ? Infinity : t;
  }

  function compare(a, b) {
    if (sortMode === 'weekly') return pctOf(b.weekly) - pctOf(a.weekly);
    if (sortMode === 'reset5h') return resetOf(a.fiveh) - resetOf(b.fiveh);
    if (sortMode === 'resetweek') return resetOf(a.weekly) - resetOf(b.weekly);
    return pctOf(b.fiveh) - pctOf(a.fiveh);
  }

  function sortedAccounts() {
    var accounts = (current.accounts || []).slice();
    var actLower = String(current.active || '').toLowerCase();
    var active = accounts.filter(function (a) { return a.email.toLowerCase() === actLower; });
    var rest = accounts.filter(function (a) { return a.email.toLowerCase() !== actLower; });
    rest.sort(compare);
    return active.concat(rest);
  }

  function modeShortLabel(m) {
    if (m === 'off') return 'Перенос: выкл';
    if (m === 'current') return 'Перенос: тек.';
    return 'Перенос: выбор';
  }

  function renderHandoffPanel() {
    var st = current.settings || {};
    var mode = st.handoffMode || 'pick';
    var method = st.handoffMethod || 'ai';

    var hBtn = head.querySelector('#handoffbtn');
    var hLbl = head.querySelector('#handofflabel');
    if (hLbl) hLbl.textContent = modeShortLabel(mode);
    if (hBtn) hBtn.classList.toggle('on', handoffDrawerOpen || mode !== 'off');

    hpanel.classList.toggle('show', handoffDrawerOpen);
    if (!handoffDrawerOpen) return;

    var pickerHtml = '';
    if (mode === 'pick') {
      var itemsHtml = '';
      var curTitle = current.currentChatTitle || 'Текущий чат';
      var curSel = !selectedChat || selectedChat.source === 'current';
      itemsHtml +=
        '<div class="pitem' + (curSel ? ' sel' : '') + '" data-pick-source="current" data-pick-id="' + escapeHtml(current.currentChatId || '') + '" data-pick-title="' + escapeHtml(curTitle) + '">' +
          '<span class="ptit">● ' + escapeHtml(curTitle) + '</span>' +
          '<span class="pmeta">текущий</span>' +
        '</div>';
      (current.sidebarChats || []).forEach(function (c) {
        if (c.id && c.id === current.currentChatId) return;
        var isSel = selectedChat && selectedChat.source === 'sidebar' && selectedChat.id === c.id;
        itemsHtml +=
          '<div class="pitem' + (isSel ? ' sel' : '') + '" data-pick-source="sidebar" data-pick-id="' + escapeHtml(c.id) + '" data-pick-url="' + escapeHtml(c.url) + '" data-pick-title="' + escapeHtml(c.title) + '">' +
            '<span class="ptit">' + escapeHtml(c.title) + '</span>' +
            '<span class="pmeta">чат</span>' +
          '</div>';
      });

      pickerHtml =
        '<div class="picker">' +
          '<div class="ptabs">' +
            '<span class="ptab on" style="cursor:default">Чаты из боковой панели</span>' +
            '<button class="pbtn" id="exportChatBtn" title="Сохранить выбранный чат в файл Markdown (.md)">Сохранить чат…</button>' +
          '</div>' +
          '<div class="plist">' + itemsHtml + '</div>' +
        '</div>' +
        '<div style="margin-top:5px;font-size:9.5px;color:var(--agp-muted)">Весь чат переносится временным файлом и сразу удаляется после отправки — история не сохраняется на диске.</div>';
    }

    setHtml(hpanel,
      '<div class="hrow">' +
        '<span class="hlabel">Режим:</span>' +
        '<div class="seg">' +
          '<button data-hmode="off" class="' + (mode === 'off' ? 'on' : '') + '">Выкл</button>' +
          '<button data-hmode="current" class="' + (mode === 'current' ? 'on' : '') + '">Текущий</button>' +
          '<button data-hmode="pick" class="' + (mode === 'pick' ? 'on' : '') + '">Выбор чата</button>' +
        '</div>' +
        (mode !== 'pick' ? '<button class="pbtn" id="exportChatBtn" style="margin-left:auto" title="Сохранить текущий чат в файл Markdown (.md)">Сохранить чат…</button>' : '') +
      '</div>' +
      '<div class="hrow">' +
        '<span class="hlabel">Выжимка:</span>' +
        '<div class="seg">' +
          '<button data-hmethod="ai" class="' + (method === 'ai' ? 'on' : '') + '" title="Gemini Fast формирует краткую сводку всего чата с учётом скриншотов и файлов; при нулевом остатке автоматически включается локальный режим">AI-выжимка (Fast)</button>' +
          '<button data-hmethod="local" class="' + (method === 'local' ? 'on' : '') + '" title="Локальный экспорт истории чата в файл без отправки запроса в текущий чат">Локально</button>' +
        '</div>' +
      '</div>' +
      '<div class="hrow">' +
        '<label class="chk"><input type="checkbox" id="chkAutoSend"' + (st.handoffAutoSend ? ' checked' : '') + '> Автоотправка</label>' +
        '<label class="chk"><input type="checkbox" id="chkAutoSwitch"' + (st.autoSwitch ? ' checked' : '') + '> Автосмена при лимите</label>' +
      '</div>' +
      pickerHtml);
  }

  function render() {
    root.getElementById('sortlabel').textContent =
      (SORTS.filter(function (s) { return s.id === sortMode; })[0] || SORTS[0]).short;
    menu.querySelectorAll('button').forEach(function (b) {
      b.classList.toggle('on', b.getAttribute('data-sort') === sortMode);
    });

    // Баннер обновления
    var ut = root.getElementById('ut');
    var ub = root.getElementById('ub');
    if (current.update && ut && ub) {
      updateBar.classList.add('show');
      var uHtml = current.updateBusy
        ? 'Скачиваю обновление <b>v' + escapeHtml(current.update.version) + '</b>… ' + (current.updateProgress || 0) + '%'
        : 'Доступно обновление <b>v' + escapeHtml(current.update.version) + '</b>';
      if (current.updateError) uHtml += '<div class="ue">' + escapeHtml(current.updateError) + '</div>';
      setHtml(ut, uHtml);
      ub.disabled = !!current.updateBusy;
      ub.textContent = current.updateBusy ? 'Обновляю…' : 'Обновить';
    } else {
      updateBar.classList.remove('show');
    }

    // Прогресс-бар и блокировка оверлея во время переноса/переключения
    var prog = current.handoffProgress;
    var isBusy = !!(prog || current.switching);
    wrap.classList.toggle('busy', isBusy);
    pbar.classList.toggle('show', !!prog);
    if (prog) {
      setHtml(pbar,
        '<div class="pbar-top"><span>' + escapeHtml(prog.step || 'Выполняется перенос…') + '</span>' +
        '<span class="pbar-pct">' + (prog.pct || 0) + '%</span></div>' +
        '<div class="pbar-track"><div class="pbar-fill" style="width:' + Math.max(4, Math.min(100, prog.pct || 0)) + '%"></div></div>');
    } else {
      setHtml(pbar, '');
    }

    renderHandoffPanel();

    var accounts = sortedAccounts();
    var actLower = String(current.active || '').toLowerCase();
    var html = '';

    if (!accounts.length) {
      html = '<div class="empty">Загрузка аккаунтов и квот Gemini…</div>';
    }

    accounts.forEach(function (a) {
      var active = a.email.toLowerCase() === actLower;
      var switching = current.switching && current.switching.toLowerCase() === a.email.toLowerCase();
      var confirmed = pendingEmail === a.email;
      var confirmDel = pendingRemoveEmail === a.email;
      var safeEmail = escapeHtml(a.email);
      var letter = (a.email || '?').charAt(0).toUpperCase();
      var expired = !!a.sessionExpired;
      var needsAct = !expired && !!a.needsActivation;
      var tierCls = a.tier === 'ULTRA' ? ' ultra' : (a.tier === 'PRO' ? ' pro' : '');
      var tierBadge = a.tier
        ? '<span class="tier' + tierCls + '" title="Слот Google /u/' + (a.authUser >= 0 ? a.authUser : '?') + '">' + escapeHtml(a.tier) + '</span>'
        : '';
      var statusChip = expired
        ? '<span class="warnchip" title="Сессия Google истекла — аккаунт исключён из автопереключения">сессия истекла</span>'
        : (needsAct
          ? '<span class="actchip" title="Слот Google /u/' + (a.authUser >= 0 ? a.authUser : '?') + ' активен, но сессия Gemini ещё не открыта">не активирован</span>'
          : '');
      var actionHtml = '';
      if (active) {
        actionHtml = '<span class="chip">Активен</span>' +
          (expired
            ? '<button class="sw reauth" data-login-gem="' + safeEmail + '">Войти</button>'
            : (needsAct && a.authUser >= 0
              ? '<button class="sw activate" data-activate-slot="' + a.authUser + '">Активировать</button>'
              : ''));
      } else if (expired) {
        actionHtml = '<button class="sw reauth" data-login-gem="' + safeEmail + '">Войти</button>';
      } else if (needsAct && a.authUser >= 0) {
        actionHtml = '<button class="sw activate" data-activate-slot="' + a.authUser + '">Активировать</button>';
      } else if (a.needsLogin) {
        actionHtml = '<button class="sw" data-login-gem="' + safeEmail + '">Войти</button>';
      } else {
        actionHtml = '<button class="sw" data-switch="' + safeEmail + '"' + (current.switching ? ' disabled' : '') + '>' +
          (switching ? 'Переключаю…' : (confirmed ? 'Точно?' : 'Переключить')) + '</button>';
      }
      var metersHtml = '';
      if (expired) {
        metersHtml = '<div class="mnote">Сессия истекла — нажмите «Войти» для повторной авторизации</div>';
      } else if (needsAct) {
        metersHtml = '<div class="mnote">Сессия не активирована — нажмите «Активировать», пароль вводить не нужно</div>';
      } else if (a.needsLogin) {
        metersHtml = '<div class="mnote">Синхронизирован из Antigravity — нажмите «Войти», чтобы открыть доступ в Gemini</div>';
      } else {
        metersHtml = meter('5ч', a.fiveh) + meter('нед', a.weekly);
      }

      html +=
        '<div class="row' + (active ? ' active' : '') + (expired ? ' expired' : '') + '">' +
          '<div class="ava">' + escapeHtml(letter) + '</div>' +
          '<div class="body">' +
            '<div class="l1">' +
              '<span class="email" title="' + (hideEmails ? 'Адрес скрыт' : safeEmail + ' (/u/' + (a.authUser >= 0 ? a.authUser : '?') + ')') + '">' +
                escapeHtml(maskEmail(a.email)) + '</span>' +
              tierBadge +
              statusChip +
              actionHtml +
              '<button class="del' + (confirmDel ? ' confirm' : '') + '" data-remove="' + safeEmail + '"' +
                ' title="' + (confirmDel ? 'Нажмите ещё раз, чтобы удалить' : 'Удалить аккаунт из Antigravity и Gemini') + '">' +
                '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round">' +
                '<path d="M2.8 4.4h10.4M6 4.4V3a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v1.4M4.5 4.4l.6 8.2a1 1 0 0 0 1 .9h3.8a1 1 0 0 0 1-.9l.6-8.2"/></svg>' +
              '</button>' +
            '</div>' +
            '<div class="meters">' + metersHtml + '</div>' +
          '</div>' +
        '</div>';
    });
    setHtml(list, html);

    if (current.error) {
      note.className = 'note show err';
      setHtml(note, '<div class="ntext">' + escapeHtml(current.error) + '</div><button class="nx" id="nx">×</button>');
    } else if (current.pendingSwitch) {
      note.className = 'note show warn';
      setHtml(note,
        '<div class="ntext">' + escapeHtml(current.warn || ('Переключение на ' + current.pendingSwitch.email + ' после завершения ответа.')) +
        '<div class="nactions">' +
          '<button class="nbtn pri" id="swNow">Переключить сейчас</button>' +
          '<button class="nbtn" id="swCancel">Отмена</button>' +
        '</div></div>');
    } else if (current.warn) {
      note.className = 'note show warn';
      setHtml(note, '<div class="ntext">' + escapeHtml(current.warn) + '</div><button class="nx" id="nx">×</button>');
    } else if (current.unbootstrappedSlot != null) {
      note.className = 'note show info';
      setHtml(note,
        '<div class="ntext">Обнаружен новый аккаунт Google (слот /u/' + escapeHtml(current.unbootstrappedSlot) + '), но сессия Gemini ещё не активирована.' +
        '<div class="nactions">' +
          '<button class="nbtn pri" id="actSlot">Активировать</button>' +
          '<button class="nbtn" id="actDismiss">Скрыть</button>' +
        '</div></div>');
    } else if (current.info) {
      note.className = 'note show info';
      setHtml(note, '<div class="ntext">' + escapeHtml(current.info) + '</div><button class="nx" id="nx">×</button>');
    } else {
      note.className = 'note';
      setHtml(note, '');
    }

    var fm = root.getElementById('fmeta');
    if (fm) {
      var selTag = (current.settings && current.settings.handoffMode === 'pick' && selectedChat)
        ? 'Чат: ' + selectedChat.title.slice(0, 22)
        : '';
      fm.textContent = selTag;
    }

    var mods = current.modules || { ag: true, gemini: true };
    var mAg = root.getElementById('modAg');
    var mGem = root.getElementById('modGem');
    if (mAg) mAg.classList.toggle('on', mods.ag !== false);
    if (mGem) mGem.classList.toggle('on', mods.gemini !== false);

    var vl = root.getElementById('verlabel');
    var cu = root.getElementById('chkUpd');
    if (vl) {
      var vStr = current.version ? ('v' + current.version) : '';
      if (current.updateChecking) vl.textContent = vStr + ' · проверяю…';
      else if (current.updateStatus) vl.textContent = vStr + ' · ' + current.updateStatus;
      else vl.textContent = vStr;
    }
    if (cu) cu.disabled = !!(current.updateChecking || current.updateBusy);

    // Свёрнутая пилюля 1 в 1 с Antigravity Switcher
    var act = accounts.filter(function (a) { return a.email.toLowerCase() === actLower; })[0];
    pill.classList.toggle('warn', !!(current.pendingSwitch || current.warn || prog || (act && act.sessionExpired)));
    if (prog) {
      setHtml(pill,
        '<span class="pdot"></span><b>⏳ ' + (prog.pct || 0) + '%</b>' +
        '<span class="pv">' + escapeHtml((prog.step || 'Перенос…').slice(0, 34)) + '</span>' +
        '<svg class="pchev" viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 10 8 5.8l4.5 4.2"/></svg>');
    } else if (act) {
      var five = act.fiveh && act.fiveh.pct != null ? fmtPct(act.fiveh.pct) : '—';
      var week = act.weekly && act.weekly.pct != null ? fmtPct(act.weekly.pct) : '—';
      var pendPart = act.sessionExpired ? ' · нужен вход' : (current.pendingSwitch ? ' · ⏳ смена' : '');
      setHtml(pill,
        '<span class="pdot"></span><b>' + escapeHtml(maskEmail(act.email)) + '</b>' +
        '<span class="pv">5ч ' + five + ' · нед ' + week + pendPart + '</span>' +
        '<svg class="pchev" viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 10 8 5.8l4.5 4.2"/></svg>');
    } else {
      setHtml(pill,
        '<span class="pdot"></span><b>' + escapeHtml(current.active ? maskEmail(current.active) : 'Нет активного аккаунта') + '</b>' +
        '<span class="pv">5ч — · нед —</span>' +
        '<svg class="pchev" viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 10 8 5.8l4.5 4.2"/></svg>');
    }
  }

  /* ---------- обработчики событий ---------- */
  function clearPending() {
    pendingEmail = '';
    pendingRemoveEmail = '';
    if (pendingTimer) { clearTimeout(pendingTimer); pendingTimer = null; }
  }

  function closeMenus() {
    menu.classList.remove('show');
    addMenu.classList.remove('show');
  }

  head.addEventListener('click', function (e) {
    var btn = e.target.closest('button');
    if (!btn) return;
    e.stopPropagation();
    if (btn.id === 'collapse') {
      collapsed = true;
      localStorage.setItem(LS_COLLAPSED, '1');
      wrap.classList.add('collapsed');
      closeMenus();
    } else if (btn.id === 'eye') {
      hideEmails = !hideEmails;
      localStorage.setItem(LS_HIDE, hideEmails ? '1' : '0');
      setHtml(eyeBtn, hideEmails ? EYE_OFF : EYE_ON);
      eyeBtn.title = hideEmails ? 'Показать адреса почты' : 'Скрыть адреса почты';
      render();
    } else if (btn.id === 'lock') {
      locked = !locked;
      localStorage.setItem(LS_LOCK, locked ? '1' : '0');
      syncLockUi();
    } else if (btn.id === 'sortbtn') {
      addMenu.classList.remove('show');
      menu.classList.toggle('show');
    } else if (btn.id === 'add') {
      menu.classList.remove('show');
      addMenu.classList.toggle('show');
    } else if (btn.id === 'handoffbtn') {
      closeMenus();
      handoffDrawerOpen = !handoffDrawerOpen;
      if (handoffDrawerOpen) reportPageInfo();
      render();
    } else if (btn.id === 'refresh') {
      reportPageInfo();
      send({ cmd: 'refresh' });
    }
  });

  head.querySelector('.title').addEventListener('dblclick', function () {
    customPos = null;
    localStorage.removeItem(LS_POS);
    dock();
  });

  menu.addEventListener('click', function (e) {
    var b = e.target.closest('button[data-sort]');
    if (!b) return;
    sortMode = b.getAttribute('data-sort');
    localStorage.setItem(LS_SORT, sortMode);
    closeMenus();
    render();
  });

  addMenu.addEventListener('click', function (e) {
    var b = e.target.closest('button[data-add]');
    if (!b) return;
    closeMenus();
    if (b.getAttribute('data-add') === 'google') {
      send({ cmd: 'addGoogleAccount' });
    } else {
      send({ cmd: 'addCurrent', email: detectEmail(), authUser: detectAuthUser() });
    }
  });

  hpanel.addEventListener('click', function (e) {
    var hm = e.target.closest('button[data-hmode]');
    if (hm) {
      send({ cmd: 'updateSettings', settings: { handoffMode: hm.getAttribute('data-hmode') } });
      return;
    }
    var hmet = e.target.closest('button[data-hmethod]');
    if (hmet) {
      send({ cmd: 'updateSettings', settings: { handoffMethod: hmet.getAttribute('data-hmethod') } });
      return;
    }
    if (e.target.closest('#exportChatBtn')) {
      var expPayload = { cmd: 'exportChat', chatSource: 'current' };
      if (selectedChat && selectedChat.source === 'sidebar' && selectedChat.url) {
        expPayload.chatSource = 'sidebar';
        expPayload.chatUrl = selectedChat.url;
      }
      send(expPayload);
      return;
    }
    var pi = e.target.closest('.pitem');
    if (pi) {
      selectedChat = {
        source: pi.getAttribute('data-pick-source') || 'current',
        id: pi.getAttribute('data-pick-id') || '',
        url: pi.getAttribute('data-pick-url') || '',
        title: pi.getAttribute('data-pick-title') || 'Чат',
      };
      render();
    }
  });

  hpanel.addEventListener('change', function (e) {
    var t = e.target;
    if (!t || t.type !== 'checkbox') return;
    if (t.id === 'chkAutoSend') send({ cmd: 'updateSettings', settings: { handoffAutoSend: t.checked } });
    if (t.id === 'chkAutoSwitch') send({ cmd: 'updateSettings', settings: { autoSwitch: t.checked } });
  });

  list.addEventListener('click', function (e) {
    var actBtn = e.target.closest('button[data-activate-slot]');
    if (actBtn) {
      var slotNum = parseInt(actBtn.getAttribute('data-activate-slot'), 10);
      if (isFinite(slotNum) && slotNum >= 0) {
        send({ cmd: 'activateSlot', authUser: slotNum });
      }
      return;
    }
    var loginGem = e.target.closest('button[data-login-gem]');
    if (loginGem) {
      send({ cmd: 'addGoogleAccount', email: loginGem.getAttribute('data-login-gem') });
      return;
    }
    var sw = e.target.closest('button[data-switch]');
    if (sw) {
      var email = sw.getAttribute('data-switch');
      if (pendingEmail !== email) {
        clearPending();
        pendingEmail = email;
        pendingTimer = setTimeout(function () { clearPending(); render(); }, 6000);
        render();
        return;
      }
      clearPending();
      var st = current.settings || {};
      var mode = st.handoffMode || 'off';
      var payload = {
        cmd: 'switch',
        email: email,
        handoffMode: mode,
        handoffMethod: st.handoffMethod || 'ai',
        saveLocal: st.saveLocalChat,
        autoSend: st.handoffAutoSend,
      };
      if (mode === 'pick' && selectedChat) {
        payload.chatSource = selectedChat.source;
        payload.chatId = selectedChat.id;
        payload.chatUrl = selectedChat.url;
        payload.chatTitle = selectedChat.title;
      } else if (mode === 'current' || mode === 'pick') {
        payload.chatSource = 'current';
      }
      send(payload);
      return;
    }
    var del = e.target.closest('button[data-remove]');
    if (del) {
      var re = del.getAttribute('data-remove');
      if (pendingRemoveEmail !== re) {
        clearPending();
        pendingRemoveEmail = re;
        pendingTimer = setTimeout(function () { clearPending(); render(); }, 8000);
        render();
        return;
      }
      clearPending();
      send({ cmd: 'remove', email: re });
    }
  });

  note.addEventListener('click', function (e) {
    if (e.target.closest('#nx')) send({ cmd: 'clearInfo' });
    if (e.target.closest('#swNow')) send({ cmd: 'switchNow' });
    if (e.target.closest('#swCancel')) send({ cmd: 'cancelAutoSwitch' });
    if (e.target.closest('#actSlot') && current.unbootstrappedSlot != null) {
      send({ cmd: 'activateSlot', authUser: current.unbootstrappedSlot });
    }
    if (e.target.closest('#actDismiss')) send({ cmd: 'dismissSlot' });
  });

  root.getElementById('ub').addEventListener('click', function () {
    send({ cmd: 'update' });
  });

  foot.querySelector('#modAg').addEventListener('click', function () {
    var curOn = !current.modules || current.modules.ag !== false;
    send({ cmd: 'toggleModule', module: 'ag', enabled: !curOn });
  });
  foot.querySelector('#modGem').addEventListener('click', function () {
    send({ cmd: 'toggleModule', module: 'gemini', enabled: false });
  });
  foot.querySelector('#chkUpd').addEventListener('click', function () {
    send({ cmd: 'checkUpdate' });
  });

  /* ---------- drag & drop для .head и .pill ---------- */
  var drag = null;
  function startDrag(e, fromPill) {
    if (locked || e.button !== 0) return;
    if (!fromPill && e.target.closest('button')) return;
    var r = host.getBoundingClientRect();
    drag = {
      fromPill: fromPill,
      sx: e.clientX,
      sy: e.clientY,
      left: r.left,
      bottom: window.innerHeight - r.bottom,
      moved: false,
    };
  }
  function onMove(e) {
    if (!drag) return;
    var dx = e.clientX - drag.sx;
    var dy = e.clientY - drag.sy;
    if (!drag.moved && Math.hypot(dx, dy) > 4) {
      drag.moved = true;
      wrap.classList.add('dragging');
    }
    if (drag.moved) {
      customPos = applyPos(drag.left + dx, drag.bottom - dy);
    }
  }
  function onUp() {
    if (!drag) return;
    var wasMoved = drag.moved;
    var wasPill = drag.fromPill;
    drag = null;
    wrap.classList.remove('dragging');
    if (wasMoved && customPos) {
      try { localStorage.setItem(LS_POS, JSON.stringify(customPos)); } catch (e) { /* ignore */ }
    } else if (wasPill) {
      collapsed = false;
      localStorage.setItem(LS_COLLAPSED, '0');
      wrap.classList.remove('collapsed');
      reportPageInfo();
      render();
    }
  }
  head.addEventListener('mousedown', function (e) { startDrag(e, false); });
  pill.addEventListener('mousedown', function (e) { startDrag(e, true); });
  pill.addEventListener('click', function () {
    if (locked) {
      collapsed = false;
      localStorage.setItem(LS_COLLAPSED, '0');
      wrap.classList.remove('collapsed');
      reportPageInfo();
      render();
    }
  });
  window.addEventListener('mousemove', onMove);
  window.addEventListener('mouseup', onUp);
  window.addEventListener('click', closeMenus);

  /* ---------- публичный API для CDP-демона ---------- */
  window.__gemSwitcher = {
    update: function (nextState) {
      current = nextState || current;
      render();
    },
    fetchAllAccountQuotas: fetchAllAccountQuotas,
    getChatMeta: getChatMeta,
    generateAiBrief: generateAiBrief,
    extractCurrentChat: extractCurrentChat,
    applyHandoff: applyHandoff,
    isPromptBusy: isPromptBusyNow,
    destroy: function () {
      clearInterval(dockTimer);
      clearInterval(monitorTimer);
      clearInterval(infoTimer);
      if (themeObserver) themeObserver.disconnect();
      window.removeEventListener('resize', dock);
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      window.removeEventListener('click', closeMenus);
      host.remove();
      window.__gemSwitcherInstalled = false;
      window.__gemSwitcher = null;
    },
  };

  window.__gemSwitcherInstalled = true;
  render();
  send({ cmd: 'hello' });
})();
