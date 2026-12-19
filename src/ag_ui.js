/* Antigravity account switcher panel (injected into the AG window).
 * - shows 5h / weekly limits with the time until reset inside the bars
 * - active account is always on top, list can be sorted by remaining limit or reset time
 * - switching asks for a second click; auto-switch happens in the daemon
 * - colours come from the app's own theme variables
 */
(function () {
  if (window.__agSwitcherInstalled) return;
  window.__agSwitcherInstalled = true;

  var HOST_ID = 'ag-switcher-host';
  var old = document.getElementById(HOST_ID);
  if (old) old.remove();

  var host = document.createElement('div');
  host.id = HOST_ID;
  host.style.cssText = 'position:fixed;left:303px;bottom:12px;z-index:4000;visibility:hidden;';
  document.body.appendChild(host);

  /* ---------- dock, drag positioning & daemon-backed ui prefs ---------- */
  var DOCK_INSET = 6;
  var LS_POS = 'agp2-pos';
  var LS_LOCK = 'agp2-locked';
  var LS_COLLAPSED = 'agp2-collapsed';
  var LS_SORT = 'agp2-sort';
  var LS_HIDE = 'agp2-hide';
  var LS_MODEL = 'agp2-model';
  var paneEl = null;

  function sanitizePos(p) {
    if (p && typeof p.left === 'number' && typeof p.bottom === 'number' && isFinite(p.left) && isFinite(p.bottom)) {
      return { left: Math.round(p.left), bottom: Math.round(p.bottom) };
    }
    return null;
  }

  function loadPosFromLs() {
    try {
      var raw = localStorage.getItem(LS_POS);
      if (!raw) return null;
      return sanitizePos(JSON.parse(raw));
    } catch (e) { /* ignore */ }
    return null;
  }

  var daemonInitUi = (window.__agSwitcherInitUi && typeof window.__agSwitcherInitUi === 'object')
    ? window.__agSwitcherInitUi
    : null;
  var uiPrefsHydrated = !!daemonInitUi;
  var needsMigratePush = false;

  var customPos = daemonInitUi ? sanitizePos(daemonInitUi.pos) : loadPosFromLs();
  var locked = daemonInitUi ? !!daemonInitUi.locked : (localStorage.getItem(LS_LOCK) === '1');
  var collapsed = daemonInitUi ? (daemonInitUi.collapsed !== false) : true;
  var sortMode = (daemonInitUi && daemonInitUi.sortMode) || localStorage.getItem(LS_SORT) || 'fiveh';
  var hideEmails = daemonInitUi ? !!daemonInitUi.hideEmails : (localStorage.getItem(LS_HIDE) === '1');
  var modelTab = (daemonInitUi && daemonInitUi.modelTab === 'claude')
    ? 'claude'
    : ((!daemonInitUi && localStorage.getItem(LS_MODEL) === 'claude') ? 'claude' : 'gemini');

  // Одноразовая миграция из localStorage текущего порта, если в config.json демона ещё дефолтное состояние
  if (daemonInitUi && !customPos && !locked && sortMode === 'fiveh' && !hideEmails && modelTab === 'gemini') {
    var lsPos = loadPosFromLs();
    var lsLock = localStorage.getItem(LS_LOCK) === '1';
    var lsSort = localStorage.getItem(LS_SORT) || '';
    var lsHide = localStorage.getItem(LS_HIDE) === '1';
    var lsModel = localStorage.getItem(LS_MODEL) === 'claude' ? 'claude' : '';
    if (lsPos || lsLock || (lsSort && lsSort !== 'fiveh') || lsHide || lsModel) {
      if (lsPos) customPos = lsPos;
      if (lsLock) locked = true;
      if (lsSort && /^(fiveh|weekly|reset5h|resetweek)$/.test(lsSort)) sortMode = lsSort;
      if (lsHide) hideEmails = true;
      if (lsModel) modelTab = 'claude';
      needsMigratePush = true;
    }
  }

  function clampPos(left, bottom) {
    var r = host.getBoundingClientRect();
    var w = r.width || (collapsed ? 220 : 476);
    var h = r.height || (collapsed ? 34 : 260);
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

  function findPane() {
    var best = null;
    var bestArea = 0;
    var all = document.body.querySelectorAll('div');
    var max = Math.min(all.length, 5000);
    for (var i = 0; i < max; i++) {
      var el = all[i];
      var cs = getComputedStyle(el);
      var r = parseFloat(cs.borderTopLeftRadius) || 0;
      if (r < 8 || r > 28) continue;
      var b = el.getBoundingClientRect();
      if (b.width < window.innerWidth * 0.35) continue;
      if (b.height < window.innerHeight * 0.35) continue;
      if (b.top < -2 || b.bottom > window.innerHeight + 2) continue;
      if (b.left < -2 || b.right > window.innerWidth + 2) continue;
      if (b.bottom < window.innerHeight * 0.5) continue;
      var area = b.width * b.height;
      if (area > bestArea) { bestArea = area; best = el; }
    }
    return best;
  }

  function dock() {
    if (customPos) {
      applyPos(customPos.left, customPos.bottom);
      return;
    }
    if (!paneEl || !paneEl.isConnected) paneEl = findPane();
    var b = paneEl ? paneEl.getBoundingClientRect() : null;
    if (!b || !b.width) {
      applyPos(303, 12);
      return;
    }
    // keep the same 6px gap from the pane's corner: concentric rounding
    applyPos(b.left + DOCK_INSET, window.innerHeight - b.bottom + DOCK_INSET);
  }

  window.addEventListener('resize', dock);
  var dockTimer = setInterval(dock, 2000);
  var root = host.attachShadow({ mode: 'open' });

  /* ---------- theme ---------- */
  function pick(name, fallback) {
    var v = getComputedStyle(document.body).getPropertyValue(name);
    if (!v) v = getComputedStyle(document.documentElement).getPropertyValue(name);
    v = (v || '').trim();
    return v || fallback;
  }

  function applyTheme() {
    var bg = pick('--background', '#282A36');
    var fg = pick('--foreground', '#F8F8F2');
    var card = pick('--card', 'color-mix(in srgb, #ffffff 5%, #282A36)');
    var border = pick('--border', 'rgba(255,255,255,.06)');
    var muted = pick('--muted-foreground', 'rgba(248,248,242,.55)');
    var primary = pick('--primary', '#BD93F9');
    var font = getComputedStyle(document.body).fontFamily || 'system-ui, sans-serif';
    host.style.setProperty('--agp-card', card);
    host.style.setProperty('--agp-bg', bg);
    host.style.setProperty('--agp-fg', fg);
    host.style.setProperty('--agp-border', border);
    host.style.setProperty('--agp-muted', muted);
    host.style.setProperty('--agp-primary', primary);
    host.style.setProperty('--agp-font', font);
    host.style.setProperty('--agp-track', 'color-mix(in srgb, ' + fg + ' 10%, transparent)');
    host.style.setProperty('--agp-soft', 'color-mix(in srgb, ' + fg + ' 7%, transparent)');
    host.style.setProperty('--agp-hover', 'color-mix(in srgb, ' + fg + ' 6%, transparent)');
  }
  applyTheme();
  var themeObserver = null;
  try {
    themeObserver = new MutationObserver(applyTheme);
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style'] });
    themeObserver.observe(document.body, { attributes: true, attributeFilter: ['class', 'style'] });
  } catch (e) { /* ignore */ }

  /* ---------- sort modes & ui state ---------- */
  var SORTS = [
    { id: 'fiveh', label: 'Остаток за 5ч', short: '5ч' },
    { id: 'weekly', label: 'Остаток за неделю', short: 'нед' },
    { id: 'reset5h', label: 'Сброс окна 5ч', short: '5ч ↻' },
    { id: 'resetweek', label: 'Сброс недели', short: 'нед ↻' },
  ];

  var current = { active: '', accounts: [], switching: null, error: '', warn: '', autoSwitching: '' };
  var pendingEmail = '';
  var pendingRemoveEmail = '';
  var pendingTimer = null;
  var noteOverride = '';
  var noteTimer = null;
  var expandedForUpdate = '';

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

  var CROWN_ICON =
    '<svg class="picon" viewBox="0 0 16 16" width="10" height="10" fill="currentColor" aria-hidden="true">' +
    '<path d="M2.2 11.8 1.2 4.8l3.6 2.5L8 3l3.2 4.3 3.6-2.5-1 7H2.2Zm.2 1.4h11.2a.6.6 0 0 1 0 1.2H2.4a.6.6 0 0 1 0-1.2Z"/></svg>';
  var TIP_BOLT =
    '<svg viewBox="0 0 16 16" width="13" height="13" fill="currentColor" aria-hidden="true">' +
    '<path d="M9.1 1.6 3.4 9h4.1l-.7 5.4L12.6 7H8.5l.6-5.4Z"/></svg>';
  var TIP_CHECK =
    '<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.7" ' +
    'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<circle cx="8" cy="8" r="6"/><path d="m5.5 8.1 1.7 1.7 3.4-3.6"/></svg>';
  var TIP_CLOCK =
    '<svg viewBox="0 0 16 16" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.5" ' +
    'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<circle cx="8" cy="8" r="6"/><path d="M8 4.6V8l2.3 1.4"/></svg>';
  var TIP_FLOW =
    '<svg viewBox="0 0 16 16" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.5" ' +
    'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M2.5 5.3h11M10.5 2.7l3 2.6-3 2.6M13.5 10.7h-11M5.5 8.1l-3 2.6 3 2.6"/></svg>';
  var TIP_SHIELD =
    '<svg viewBox="0 0 16 16" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.5" ' +
    'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M8 1.8 13.2 4v3.9c0 3.2-2.2 5.4-5.2 6.3-3-.9-5.2-3.1-5.2-6.3V4L8 1.8Z"/></svg>';
  var TIP_RESET =
    '<svg viewBox="0 0 16 16" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.5" ' +
    'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M13 8a5 5 0 1 1-1.5-3.6"/><path d="M13.2 2.9v3.2H10"/></svg>';

  var style = document.createElement('style');
  style.textContent = [
    ':host{all:initial}',
    '*{box-sizing:border-box;font-family:var(--agp-font)}',
    '.wrap{position:relative;display:flex;flex-direction:column;align-items:flex-start}',
    '.card{width:476px;background:color-mix(in srgb, var(--agp-card) 96%, #0b1020);',
    ' border:1px solid color-mix(in srgb, var(--agp-fg) 11%, transparent);border-radius:14px;',
    ' border-bottom-left-radius:8px;',
    ' box-shadow:0 20px 48px rgba(0,0,0,.55),0 2px 10px rgba(0,0,0,.3),inset 0 1px 0 rgba(255,255,255,.05);',
    ' overflow:hidden}',
    '.head{display:flex;align-items:center;gap:5px;height:38px;padding:0 9px 0 13px;',
    ' background:color-mix(in srgb, var(--agp-fg) 2.2%, transparent);',
    ' border-bottom:1px solid color-mix(in srgb, var(--agp-fg) 8%, transparent);user-select:none}',
    '.wrap:not(.locked) .head{cursor:grab}',
    '.wrap.dragging .head,.wrap.dragging .pill{cursor:grabbing !important}',
    '.ic.on{color:#38bdf8;background:rgba(56,189,248,.14)}',
    '.title{display:inline-flex;align-items:center;gap:7px;font-size:10px;font-weight:700;',
    ' letter-spacing:.09em;color:color-mix(in srgb, var(--agp-fg) 68%, transparent);text-transform:uppercase}',
    '.sdot{width:7px;height:7px;border-radius:50%;flex:0 0 auto;background:#34d399;',
    ' box-shadow:0 0 8px rgba(52,211,153,.65)}',
    '.sdot.warn{background:#fbbf24;box-shadow:0 0 8px rgba(251,191,36,.65)}',
    '.sdot.err{background:#f87171;box-shadow:0 0 8px rgba(248,113,113,.65)}',
    '.spacer{flex:1}',
    '.update{display:none;align-items:center;gap:10px;padding:8px 12px;',
    ' border-bottom:1px solid color-mix(in srgb, var(--agp-fg) 8%, transparent);',
    ' background:rgba(56,189,248,.09)}',
    '.update.show{display:flex}',
    '.update .ut{flex:1;font-size:11px;line-height:1.35;color:var(--agp-fg)}',
    '.update .ut b{color:#7dd3fc;font-weight:600}',
    '.update .ub{flex:0 0 auto;height:24px;padding:0 11px;border-radius:999px;font-size:11px;font-weight:500;cursor:pointer;',
    ' border:1px solid rgba(56,189,248,.45);background:rgba(56,189,248,.15);color:#7dd3fc;transition:all .15s ease}',
    '.update .ub:hover{background:rgba(56,189,248,.25);border-color:rgba(56,189,248,.65)}',
    '.update .ub:disabled{opacity:.65;cursor:default}',
    '.update .ue{font-size:10px;color:#fda4af;margin-top:3px}',
    '.qbar{display:none;align-items:center;gap:8px;padding:8px 12px;',
    ' border-bottom:1px solid color-mix(in srgb, var(--agp-fg) 8%, transparent);',
    ' background:rgba(245,158,11,.10);font-size:11px;line-height:1.35;color:var(--agp-fg)}',
    '.qbar.show{display:flex}',
    '.qbar b{color:var(--agp-fg);font-weight:600}',
    '.qbar .qi{flex:0 0 auto;font-size:13px;line-height:1;opacity:.9;color:#fbbf24}',
    '.qbar .qt{flex:1;min-width:0}',
    '.qbar .qx{flex:0 0 auto;border:0;background:transparent;color:var(--agp-muted);font-size:13px;',
    ' line-height:1;cursor:pointer;padding:3px 6px;border-radius:6px;transition:all .15s ease}',
    '.qbar .qx:hover{color:var(--agp-fg);background:var(--agp-hover)}',
    '.qbar.ok{background:rgba(52,211,153,.11);border-bottom-color:rgba(52,211,153,.28)}',
    '.qbar.ok .qi{color:#34d399}',
    '.qbar.ok .qt{color:color-mix(in srgb, #6ee7b7 82%, var(--agp-fg))}',
    '.qbar.ok .qx{color:#34d399;font-size:14px}',
    '.qbar.ok .qx:hover{color:#6ee7b7;background:rgba(52,211,153,.16)}',
    '.sortbtn{display:flex;align-items:center;gap:4px;height:23px;padding:0 8px;border-radius:7px;',
    ' border:1px solid color-mix(in srgb, var(--agp-fg) 10%, transparent);',
    ' background:color-mix(in srgb, var(--agp-fg) 3.5%, transparent);',
    ' color:color-mix(in srgb, var(--agp-fg) 76%, transparent);font-size:10.5px;font-weight:500;',
    ' cursor:pointer;transition:all .15s ease}',
    '.sortbtn:hover{color:var(--agp-fg);background:color-mix(in srgb, var(--agp-fg) 8%, transparent);',
    ' border-color:color-mix(in srgb, var(--agp-fg) 16%, transparent)}',
    '.sortbtn.model-gemini{color:#7dd3fc;border-color:rgba(56,189,248,.30);background:rgba(56,189,248,.10)}',
    '.sortbtn.model-gemini:hover{background:rgba(56,189,248,.18);border-color:rgba(56,189,248,.48)}',
    '.sortbtn.model-claude{color:#fcd34d;border-color:rgba(245,158,11,.34);background:rgba(245,158,11,.12)}',
    '.sortbtn.model-claude:hover{background:rgba(245,158,11,.20);border-color:rgba(245,158,11,.52)}',
    '.sortbtn svg{opacity:.75}',
    '.ic{width:24px;height:24px;border:0;border-radius:7px;background:transparent;color:var(--agp-muted);',
    ' font-size:13px;line-height:1;cursor:pointer;display:flex;align-items:center;justify-content:center;',
    ' transition:all .15s ease}',
    '.ic:hover{background:var(--agp-hover);color:var(--agp-fg)}',
    '.list{max-height:min(54vh,440px);overflow-y:auto;overflow-x:hidden;',
    ' display:flex;flex-direction:column;gap:7px;padding:8px}',
    '.list::-webkit-scrollbar{width:6px}',
    '.list::-webkit-scrollbar-thumb{background:color-mix(in srgb, var(--agp-fg) 14%, transparent);border-radius:999px}',
    '.list::-webkit-scrollbar-thumb:hover{background:color-mix(in srgb, var(--agp-fg) 24%, transparent)}',
    '.row{position:relative;display:flex;gap:9px;padding:10px 9px 10px 11px;border-radius:10px;',
    ' background:color-mix(in srgb, var(--agp-fg) 3.2%, transparent);',
    ' border:1px solid color-mix(in srgb, var(--agp-fg) 8%, transparent);',
    ' overflow:hidden;transition:background .15s ease,border-color .15s ease}',
    '.row:hover{background:color-mix(in srgb, var(--agp-fg) 5.2%, transparent);',
    ' border-color:color-mix(in srgb, var(--agp-fg) 13%, transparent)}',
    '.row.active{background:linear-gradient(135deg,rgba(56,189,248,.11) 0%,rgba(45,212,191,.045) 55%,color-mix(in srgb, var(--agp-fg) 3.2%, transparent) 100%);',
    ' border-color:rgba(56,189,248,.30);box-shadow:inset 0 1px 0 rgba(56,189,248,.08)}',
    '.row.active:hover{border-color:rgba(56,189,248,.42)}',
    '.row.active::before{content:"";position:absolute;left:0;top:0;bottom:0;width:3px;',
    ' background:linear-gradient(180deg,#38bdf8 0%,#2dd4bf 100%)}',
    '.ava{width:26px;height:26px;border-radius:50%;flex:0 0 auto;display:flex;align-items:center;',
    ' justify-content:center;font-size:11px;font-weight:600;',
    ' background:color-mix(in srgb, var(--agp-fg) 8%, transparent);',
    ' border:1px solid color-mix(in srgb, var(--agp-fg) 10%, transparent);',
    ' color:var(--agp-muted);margin-top:0;transition:all .15s ease}',
    '.row.active .ava{background:rgba(56,189,248,.16);color:#7dd3fc;',
    ' border:1.5px solid rgba(56,189,248,.62);box-shadow:0 0 0 2px rgba(56,189,248,.12)}',
    '.body{flex:1;min-width:0}',
    '.l1{display:flex;align-items:center;gap:5px;min-height:24px;min-width:0}',
    '.email{flex:0 1 auto;min-width:0;font-size:12px;font-weight:600;color:var(--agp-fg);',
    ' white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    '.planbadge{display:inline-flex;align-items:center;gap:3px;flex:0 0 auto;flex-shrink:0;',
    ' font-size:9.5px;font-weight:600;letter-spacing:.02em;padding:2px 6.5px;border-radius:999px;',
    ' line-height:1.25;white-space:nowrap}',
    '.planbadge .picon{flex:0 0 auto;margin-left:-1px;opacity:.95}',
    '.planbadge.prem{color:#a5b4fc;border:1px solid rgba(129,140,248,.38);',
    ' background:linear-gradient(135deg,rgba(99,102,241,.20),rgba(56,189,248,.16))}',
    '.planbadge.teamstd{color:#67e8f9;border:1px solid rgba(34,211,238,.30);',
    ' background:rgba(6,182,212,.13)}',
    '.planbadge.pro{color:#fcd34d;border:1px solid rgba(251,191,36,.34);',
    ' background:rgba(245,158,11,.15)}',
    '.planbadge.base{color:color-mix(in srgb, var(--agp-fg) 70%, transparent);',
    ' border:1px solid color-mix(in srgb, var(--agp-fg) 14%, transparent);',
    ' background:color-mix(in srgb, var(--agp-fg) 7%, transparent)}',
    '.chip,.sw{margin-left:auto;flex:0 0 auto;flex-shrink:0;font-size:10.5px;font-weight:600;',
    ' padding:3px 8.5px;border-radius:999px;line-height:1.25;letter-spacing:.01em}',
    '.chip{color:#5eead4;border:1px solid rgba(56,189,248,.36);',
    ' background:linear-gradient(135deg,rgba(56,189,248,.16),rgba(45,212,191,.16))}',
    '.warnchip{flex:0 0 auto;flex-shrink:0;font-size:9.5px;font-weight:600;padding:2px 7.5px;',
    ' border-radius:999px;line-height:1.25;color:#fda4af;',
    ' border:1px solid rgba(251,113,133,.36);background:rgba(244,63,94,.13)}',
    '.row.broken .meters,.row.auth-expired .meters{opacity:.78}',
    '.mnote{grid-column:1 / -1;font-size:10.5px;line-height:1.35;color:var(--agp-muted);',
    ' padding:5px 8px;border-radius:8px;background:color-mix(in srgb, var(--agp-fg) 3.5%, transparent)}',
    '.sw{color:color-mix(in srgb, var(--agp-fg) 78%, transparent);font-weight:500;',
    ' background:color-mix(in srgb, var(--agp-fg) 4%, transparent);',
    ' border:1px solid color-mix(in srgb, var(--agp-fg) 12%, transparent);',
    ' cursor:pointer;transition:all .15s ease}',
    '.sw:hover{color:#7dd3fc;border-color:rgba(56,189,248,.45);background:rgba(56,189,248,.13)}',
    '.sw.reauth{color:#fda4af;border-color:rgba(251,113,133,.42);background:rgba(244,63,94,.13)}',
    '.sw.reauth:hover{color:#fecdd3;border-color:rgba(251,113,133,.68);background:rgba(244,63,94,.22)}',
    '.chip + .sw.reauth{margin-left:4px}',
    '.sw:disabled{opacity:.55;cursor:default}',
    '.del{flex:0 0 auto;flex-shrink:0;width:20px;height:20px;border:0;border-radius:6px;background:transparent;',
    ' color:var(--agp-muted);opacity:0;cursor:pointer;display:flex;align-items:center;justify-content:center;',
    ' padding:0;transition:all .15s ease}',
    '.row:hover .del,.del:focus-visible,.del.confirm{opacity:1}',
    '.del:hover,.del.confirm{color:#fda4af;background:rgba(244,63,94,.16)}',
    '.meters{display:grid;grid-template-columns:1fr 1fr;gap:8px 14px;margin-top:7px;align-items:start}',
    '.meter{display:flex;flex-direction:column;gap:4px;min-width:0;padding:3px 5px;margin:-3px -5px;',
    ' border-radius:7px;cursor:default;transition:background .14s ease}',
    '.meter:hover{background:color-mix(in srgb, var(--agp-fg) 4.5%, transparent)}',
    '.meter.wide{grid-column:1 / -1}',
    '.wsstat{grid-column:1 / -1;display:flex;align-items:center;gap:5px;width:100%;font-size:10.5px;line-height:1.3;',
    ' padding:5px 8px;border-radius:8px;color:var(--agp-muted);min-height:24px}',
    '.wssep{opacity:.55;flex:0 0 auto}',
    '.wsdot{width:6px;height:6px;border-radius:50%;flex:0 0 auto;background:var(--agp-muted)}',
    '.wsstat.ok{background:rgba(52,211,153,.08);border:1px solid rgba(52,211,153,.20)}',
    '.wsstat.ok .wsdot{background:#34d399;box-shadow:0 0 6px rgba(52,211,153,.55)}',
    '.wsstat.ok .wslabel{color:#6ee7b7;font-weight:600}',
    '.wsstat.lim{background:rgba(244,63,94,.10);border:1px solid rgba(251,113,133,.28)}',
    '.wsstat.lim .wsdot{background:#fb7185;box-shadow:0 0 6px rgba(244,63,94,.55)}',
    '.wsstat.lim .wslabel{color:#fda4af;font-weight:600}',
    '.wsmeta{color:color-mix(in srgb, var(--agp-fg) 62%, transparent);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    '.wsreset{margin-left:auto;flex:0 0 auto;border:1px solid rgba(251,113,133,.36);background:rgba(244,63,94,.12);',
    ' color:#fecdd3;font-size:9.5px;font-weight:500;padding:2px 9px;border-radius:999px;cursor:pointer;',
    ' line-height:1.3;transition:all .15s ease}',
    '.wsreset:hover{color:#fff;border-color:rgba(251,113,133,.65);background:rgba(244,63,94,.24)}',
    '.mhead{display:flex;align-items:center;justify-content:space-between;gap:6px;line-height:1.2;min-width:0}',
    '.mlbl{display:inline-flex;align-items:baseline;gap:4px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;',
    ' font-size:10px;color:var(--agp-muted)}',
    '.mlbl i{font-style:normal;font-weight:600;color:color-mix(in srgb, var(--agp-fg) 76%, transparent)}',
    '.mlbl .msep{opacity:.65;flex:0 0 auto}',
    '.mlbl u{text-decoration:none;color:var(--agp-muted);font-weight:400}',
    '.mright{display:inline-flex;align-items:center;gap:6px;flex:0 0 auto;min-width:0}',
    '.m5h{font-size:9.5px;font-weight:500;line-height:1.25;color:var(--agp-muted);padding:1px 6.5px;',
    ' border-radius:999px;background:color-mix(in srgb, var(--agp-fg) 5.5%, transparent);',
    ' border:1px solid color-mix(in srgb, var(--agp-fg) 10%, transparent);',
    ' white-space:nowrap;font-variant-numeric:tabular-nums}',
    '.mpct{font-style:normal;font-size:10.5px;font-weight:600;font-variant-numeric:tabular-nums;',
    ' color:color-mix(in srgb, var(--agp-fg) 90%, transparent);flex:0 0 auto;white-space:nowrap}',
    '.meter.est .mpct{font-weight:500;color:color-mix(in srgb, var(--agp-fg) 80%, transparent)}',
    '.mpct .tilde{opacity:.52;margin-right:.5px;font-weight:400}',
    '.mrow{display:flex;align-items:center}',
    '.bar{position:relative;width:100%;height:6px;border-radius:999px;',
    ' background:color-mix(in srgb, var(--agp-fg) 10%, transparent);overflow:hidden}',
    '.bar s{position:absolute;left:0;top:0;bottom:0;border-radius:999px;display:block;',
    ' transition:width .35s cubic-bezier(.2,.8,.2,1)}',
    '.meter.est .bar s{opacity:.92}',
    '.bar s.lvl-none{background:transparent}',
    '.bar s.off-hi{background:#22c55e}',
    '.bar s.off-mid{background:#f59e0b}',
    '.bar s.off-lo{background:#ef4444}',
    '.bar s.est-hi{background:linear-gradient(90deg,#38bdf8 0%,#34d399 100%)}',
    '.bar s.est-mid{background:linear-gradient(90deg,#f59e0b 0%,#fcd34d 100%)}',
    '.bar s.est-lo{background:linear-gradient(90deg,#f43f5e 0%,#fb7185 100%)}',
    '.note{margin:0 8px 8px;padding:7px 10px;border-radius:9px;font-size:10.5px;line-height:1.35;',
    ' display:none;align-items:flex-start;gap:8px}',
    '.note.show{display:flex}',
    '.note .ntext{flex:1;color:var(--agp-fg)}',
    '.note .nx{border:0;background:transparent;color:var(--agp-muted);font-size:14px;line-height:1;',
    ' cursor:pointer;padding:0 3px;border-radius:5px;flex:0 0 auto}',
    '.note .nx:hover{color:var(--agp-fg);background:var(--agp-hover)}',
    '.note .nactions{display:flex;gap:6px;margin-top:6px}',
    '.note .nbtn{border:1px solid color-mix(in srgb, var(--agp-fg) 14%, transparent);',
    ' background:color-mix(in srgb, var(--agp-fg) 4%, transparent);color:var(--agp-fg);',
    ' font-size:10px;font-weight:500;padding:3px 9px;border-radius:999px;cursor:pointer;transition:all .15s ease}',
    '.note .nbtn:hover{background:var(--agp-hover)}',
    '.note .nbtn.pri{border-color:rgba(56,189,248,.48);background:rgba(56,189,248,.14);color:#7dd3fc}',
    '.note .nbtn.pri:hover{background:rgba(56,189,248,.22)}',
    '.note.info{background:rgba(56,189,248,.09);border:1px solid rgba(56,189,248,.26)}',
    '.note.warn{background:rgba(245,158,11,.10);border:1px solid rgba(251,191,36,.28)}',
    '.note.err{background:rgba(244,63,94,.10);border:1px solid rgba(251,113,133,.30)}',
    '.empty{padding:16px 12px;font-size:11.5px;color:var(--agp-muted);text-align:center}',
    '.foot{display:flex;align-items:center;gap:6px;padding:6px 11px;',
    ' background:color-mix(in srgb, var(--agp-fg) 1.6%, transparent);',
    ' border-top:1px solid color-mix(in srgb, var(--agp-fg) 8%, transparent)}',
    '.modbtn{display:inline-flex;align-items:center;gap:5px;border:1px solid color-mix(in srgb, var(--agp-fg) 11%, transparent);',
    ' background:color-mix(in srgb, var(--agp-fg) 3%, transparent);',
    ' color:var(--agp-muted);font-size:10px;font-weight:500;padding:3px 9px;border-radius:999px;',
    ' cursor:pointer;line-height:1.25;transition:all .15s ease}',
    '.modbtn:hover{color:var(--agp-fg);background:color-mix(in srgb, var(--agp-fg) 7%, transparent)}',
    '.modbtn.on{color:#7dd3fc;border-color:rgba(56,189,248,.36);background:rgba(56,189,248,.12)}',
    '.modbtn.on:hover{background:rgba(56,189,248,.19);border-color:rgba(56,189,248,.52)}',
    '.modbtn .mdot{width:5.5px;height:5.5px;border-radius:50%;background:currentColor;opacity:.65}',
    '.modbtn.on .mdot{background:#34d399;opacity:1;box-shadow:0 0 6px rgba(52,211,153,.6)}',
    '.ghbtn,.quitbtn{display:inline-flex;align-items:center;gap:5px;border:0;background:transparent;',
    ' color:var(--agp-muted);font-size:10px;padding:2px 6px;border-radius:6px;cursor:pointer;line-height:1.2}',
    '.ghbtn:hover{color:var(--agp-fg);background:var(--agp-hover)}',
    '.quitbtn:hover{color:#fda4af;background:rgba(244,63,94,.14)}',
    '.verwrap{margin-left:auto;display:inline-flex;align-items:center;gap:4px;font-size:10px;color:var(--agp-muted);white-space:nowrap}',
    '.verbtn{width:20px;height:20px;border:0;border-radius:6px;background:transparent;color:var(--agp-muted);',
    ' cursor:pointer;display:inline-flex;align-items:center;justify-content:center;padding:0;transition:all .15s ease}',
    '.verbtn:hover{color:var(--agp-fg);background:var(--agp-hover)}',
    '.verbtn:disabled{opacity:.5;cursor:default}',
    '.menu{position:absolute;top:40px;right:9px;min-width:172px;padding:4px;border-radius:10px;',
    ' background:color-mix(in srgb, var(--agp-card) 96%, #0b1020);',
    ' border:1px solid color-mix(in srgb, var(--agp-fg) 13%, transparent);',
    ' box-shadow:0 16px 38px rgba(0,0,0,.55);display:none;z-index:10}',
    '.menu.addmenu{right:60px;min-width:228px}',
    '.menu.show{display:block}',
    '.menu button{display:flex;align-items:center;width:100%;border:0;background:transparent;',
    ' color:var(--agp-fg);font-size:11px;padding:6px 9px;border-radius:7px;cursor:pointer;text-align:left;transition:background .12s ease}',
    '.menu button:hover{background:var(--agp-hover)}',
    '.menu button .tick{margin-left:auto;color:#38bdf8;opacity:0;font-size:10px}',
    '.menu button.on .tick{opacity:1}',
    '.pill{display:none;align-items:center;gap:7px;height:32px;padding:0 12px;border-radius:999px;',
    ' background:color-mix(in srgb, var(--agp-card) 94%, #0b1020);',
    ' border:1px solid color-mix(in srgb, var(--agp-fg) 12%, transparent);color:var(--agp-fg);',
    ' font-size:11px;cursor:pointer;max-width:520px;',
    ' box-shadow:0 12px 30px rgba(0,0,0,.48),inset 0 1px 0 rgba(255,255,255,.05);',
    ' transition:border-color .15s ease,box-shadow .15s ease}',
    '.pill:hover{border-color:rgba(56,189,248,.42)}',
    '.pill .pdot{width:7px;height:7px;border-radius:50%;background:#34d399;',
    ' box-shadow:0 0 7px rgba(52,211,153,.55);flex:0 0 auto}',
    '.pill.warn{border-color:rgba(251,191,36,.42)}',
    '.pill.warn .pdot{background:#fbbf24;box-shadow:0 0 7px rgba(251,191,36,.6)}',
    '.pill b{font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:210px}',
    '.pill .pv{color:var(--agp-muted);white-space:nowrap;font-variant-numeric:tabular-nums}',
    '.pill .pchev{color:var(--agp-muted);margin-left:2px;display:flex;flex:0 0 auto}',
    '.wrap.collapsed .pill{display:flex}',
    '.wrap.collapsed .card{display:none}',
    '.tip{position:fixed;left:0;top:0;z-index:9999;pointer-events:none;min-width:304px;max-width:368px;',
    ' padding:10px 12px;border-radius:10px;background:rgba(15,19,30,.92);',
    ' backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);',
    ' border:1px solid rgba(148,163,184,.22);color:#f1f5f9;',
    ' box-shadow:0 16px 38px rgba(0,0,0,.58),0 2px 10px rgba(0,0,0,.35),inset 0 1px 0 rgba(255,255,255,.06);',
    ' opacity:0;visibility:hidden;transform:translateY(4px) scale(.985);',
    ' transition:opacity .15s ease,transform .15s cubic-bezier(.2,.8,.2,1),visibility .15s ease}',
    '.tip.compact{min-width:208px;max-width:264px}',
    '.tip.show{opacity:1;visibility:visible;transform:translateY(0) scale(1)}',
    '.tip-head{display:flex;align-items:center;gap:6px;line-height:1.25}',
    '.tip-ico{display:inline-flex;align-items:center;justify-content:center;flex:0 0 auto}',
    '.tip-ico.hi{color:#38bdf8}',
    '.tip-ico.off-hi{color:#34d399}',
    '.tip-ico.mid{color:#fbbf24}',
    '.tip-ico.lo{color:#fb7185}',
    '.tip-ico.none{color:#94a3b8}',
    '.tip-title{font-size:11.5px;font-weight:500;color:#cbd5e1;white-space:nowrap}',
    '.tip-title b{font-weight:700;color:#f8fafc;font-variant-numeric:tabular-nums}',
    '.tip-cal{margin-left:auto;flex:0 0 auto;font-size:9.5px;font-weight:600;padding:1.5px 7px;',
    ' border-radius:999px;line-height:1.3;white-space:nowrap}',
    '.tip-cal.base{color:#cbd5e1;background:rgba(148,163,184,.16);border:1px solid rgba(148,163,184,.26)}',
    '.tip-cal.auto{color:#7dd3fc;background:rgba(56,189,248,.16);border:1px solid rgba(56,189,248,.34)}',
    '.tip-cal.c429{color:#fcd34d;background:rgba(245,158,11,.16);border:1px solid rgba(251,191,36,.34)}',
    '.tip-cal.exact{color:#6ee7b7;background:rgba(52,211,153,.15);border:1px solid rgba(52,211,153,.32)}',
    '.tip-sep{height:1px;background:rgba(148,163,184,.16);margin:8px 0}',
    '.tip-grid{display:grid;grid-template-columns:minmax(104px,.76fr) minmax(170px,1.24fr);gap:8px 12px}',
    '.tip-grid.compact{grid-template-columns:1fr 1fr;gap:6px 12px}',
    '.tip-cell{display:flex;align-items:flex-start;gap:6px;min-width:0}',
    '.tip-ci{flex:0 0 auto;color:#64748b;margin-top:2px;display:inline-flex}',
    '.tip-cb{display:flex;flex-direction:column;gap:1.5px;min-width:0}',
    '.tip-k{font-size:9.5px;line-height:1.2;color:#94a3b8;white-space:nowrap}',
    '.tip-v{font-size:11px;line-height:1.25;font-weight:500;color:#f1f5f9;font-variant-numeric:tabular-nums}',
    '.tip-v.ok{color:#6ee7b7}',
    '.tip-v.lim{color:#fda4af}',
    '.tip-v.muted{color:#94a3b8;font-weight:400}',
    '.tip-foot{margin-top:8px;padding-top:7px;border-top:1px solid rgba(148,163,184,.14);',
    ' font-size:9.5px;line-height:1.38;color:#94a3b8}'
  ].join('');

  var wrap = document.createElement('div');
  wrap.className = 'wrap' + (collapsed ? ' collapsed' : '') + (locked ? ' locked' : '');

  var pill = document.createElement('button');
  pill.className = 'pill';

  var card = document.createElement('div');
  card.className = 'card';

  var head = document.createElement('div');
  head.className = 'head';
  head.innerHTML =
    '<span class="title" title="Перетащите, чтобы переместить · двойной клик сбросит позицию">' +
      '<span class="sdot" id="sdot"></span><span>AG+G · Antigravity</span>' +
    '</span>' +
    '<span class="spacer"></span>' +
    '<button class="sortbtn ' + (modelTab === 'claude' ? 'model-claude' : 'model-gemini') + '" id="modelbtn" title="Переключить вкладку моделей: Gemini / Claude">' +
      '<span id="modellabel">' + (modelTab === 'claude' ? 'Claude' : 'Gemini') + '</span>' +
    '</button>' +
    '<button class="sortbtn" id="sortbtn" title="Сортировка аккаунтов">' +
      '<span id="sortlabel">5ч</span>' +
      '<svg viewBox="0 0 16 16" width="10" height="10" fill="none" stroke="currentColor" stroke-width="1.7" ' +
      'stroke-linecap="round" stroke-linejoin="round"><path d="M4 6.2 8 10l4-3.8"/></svg>' +
    '</button>' +
    '<button class="ic" id="lock"></button>' +
    '<button class="ic" id="eye" title="Скрыть адреса почты"></button>' +
    '<button class="ic" id="add" title="Добавить аккаунт">' +
      '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" ' +
      'stroke-linecap="round"><path d="M8 3.5v9M3.5 8h9"/></svg>' +
    '</button>' +
    '<button class="ic" id="refresh" title="Обновить квоты">' +
      '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" ' +
      'stroke-linecap="round" stroke-linejoin="round"><path d="M13.2 8a5.2 5.2 0 1 1-1.6-3.7"/>' +
      '<path d="M13.4 2.8v3.4h-3.4"/></svg>' +
    '</button>' +
    '<button class="ic" id="collapse" title="Свернуть панель">' +
      '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" ' +
      'stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 6.2 8 10.4l4.5-4.2"/></svg>' +
    '</button>';

  var eyeBtn = head.querySelector('#eye');
  eyeBtn.innerHTML = hideEmails ? EYE_OFF : EYE_ON;
  eyeBtn.title = hideEmails ? 'Показать адреса почты' : 'Скрыть адреса почты';
  var lockBtn = head.querySelector('#lock');
  function syncLockUi() {
    wrap.classList.toggle('locked', locked);
    lockBtn.classList.toggle('on', locked);
    lockBtn.innerHTML = locked ? LOCK_CLOSED : LOCK_OPEN;
    lockBtn.title = locked ? 'Открепить панель' : 'Закрепить панель';
  }
  syncLockUi();

  var updateBar = document.createElement('div');
  updateBar.className = 'update';
  updateBar.innerHTML = '<div class="ut" id="ut"></div><button class="ub" id="ub">Обновить</button>';

  var quotaBar = document.createElement('div');
  quotaBar.className = 'qbar';
  quotaBar.innerHTML =
    '<svg class="qi" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" ' +
    'stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round">' +
    '<rect x="1.5" y="2.5" width="13" height="11" rx="2"/>' +
    '<circle cx="5.4" cy="6.2" r="1.1"/>' +
    '<path d="M2.6 11.6l3.4-3.1 2.5 2.2 2.3-1.9 2.6 2.4"/></svg>' +
    '<span class="qt" id="qt"></span>' +
    '<button class="qx" id="qc" title="Скрыть">✕</button>';

  var list = document.createElement('div');
  list.className = 'list';

  var note = document.createElement('div');
  note.className = 'note';

  var foot = document.createElement('div');
  foot.className = 'foot';
  foot.innerHTML =
    '<button class="modbtn on" id="modAg" title="Отключить панель Antigravity — Gemini продолжит работать"><span class="mdot"></span>AG</button>' +
    '<button class="modbtn on" id="modGem" title="Включить или отключить панель Gemini Desktop"><span class="mdot"></span>Gemini</button>' +
    '<span class="verwrap">' +
      '<span id="verlabel"></span>' +
      '<button class="verbtn" id="chkUpd" title="Проверить обновления">' +
        '<svg viewBox="0 0 16 16" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">' +
        '<path d="M8 2.5v7.2M5.2 7.2 8 10l2.8-2.8M3 12.8h10"/></svg>' +
      '</button>' +
    '</span>';

  var menu = document.createElement('div');
  menu.className = 'menu';
  menu.innerHTML = SORTS.map(function (s) {
    return '<button data-sort="' + s.id + '">' + s.label + '<span class="tick">✓</span></button>';
  }).join('');

  var addMenu = document.createElement('div');
  addMenu.className = 'menu addmenu';
  addMenu.innerHTML =
    '<button data-add="oauth">Войти через браузер</button>' +
    '<button data-add="current">Сохранить текущий из Antigravity</button>';

  var tipEl = document.createElement('div');
  tipEl.className = 'tip';
  tipEl.setAttribute('role', 'tooltip');

  card.appendChild(head);
  card.appendChild(updateBar);
  card.appendChild(quotaBar);
  card.appendChild(list);
  card.appendChild(note);
  card.appendChild(foot);
  wrap.appendChild(card);
  wrap.appendChild(menu);
  wrap.appendChild(addMenu);
  wrap.appendChild(pill);
  root.appendChild(style);
  root.appendChild(wrap);
  root.appendChild(tipEl);

  function send(payload) {
    try {
      if (typeof window.__agSwitcherSend === 'function') window.__agSwitcherSend(JSON.stringify(payload));
    } catch (e) { /* noop */ }
  }

  var savePrefsTimer = null;

  function buildUiPrefsPayload() {
    return {
      pos: customPos ? { left: customPos.left, bottom: customPos.bottom } : null,
      locked: !!locked,
      collapsed: !!collapsed,
      sortMode: sortMode,
      hideEmails: !!hideEmails,
      modelTab: modelTab,
    };
  }

  function persistUiPrefs(immediate) {
    var payload = buildUiPrefsPayload();
    try {
      if (payload.pos) localStorage.setItem(LS_POS, JSON.stringify(payload.pos));
      else localStorage.removeItem(LS_POS);
      localStorage.setItem(LS_LOCK, payload.locked ? '1' : '0');
      localStorage.setItem(LS_COLLAPSED, payload.collapsed ? '1' : '0');
      localStorage.setItem(LS_SORT, payload.sortMode);
      localStorage.setItem(LS_HIDE, payload.hideEmails ? '1' : '0');
      localStorage.setItem(LS_MODEL, payload.modelTab);
    } catch (e) { /* ignore */ }
    if (savePrefsTimer) { clearTimeout(savePrefsTimer); savePrefsTimer = null; }
    if (immediate) {
      send({ cmd: 'saveUiPrefs', prefs: payload });
    } else {
      savePrefsTimer = setTimeout(function () {
        savePrefsTimer = null;
        send({ cmd: 'saveUiPrefs', prefs: buildUiPrefsPayload() });
      }, 150);
    }
  }

  function applyDaemonUiPrefs(p) {
    if (!p || typeof p !== 'object') return;
    customPos = sanitizePos(p.pos);
    locked = !!p.locked;
    collapsed = p.collapsed !== false;
    if (p.sortMode && /^(fiveh|weekly|reset5h|resetweek)$/.test(p.sortMode)) sortMode = p.sortMode;
    hideEmails = !!p.hideEmails;
    modelTab = p.modelTab === 'claude' ? 'claude' : 'gemini';
    wrap.classList.toggle('collapsed', collapsed);
    syncLockUi();
    eyeBtn.innerHTML = hideEmails ? EYE_OFF : EYE_ON;
    eyeBtn.title = hideEmails ? 'Показать адреса почты' : 'Скрыть адреса почты';
    dock();
  }

  function fmtPct(v) {
    if (v == null || isNaN(v)) return '—';
    var p = v * 100;
    return (p >= 10 ? Math.round(p) : Math.round(p * 10) / 10) + '%';
  }

  function barLevelClass(v, isEst) {
    if (v == null || isNaN(v)) return 'lvl-none';
    var p = isEst ? 'est-' : 'off-';
    if (v >= 0.5) return p + 'hi';
    if (v >= 0.2) return p + 'mid';
    return p + 'lo';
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

  function isCorporate(a) {
    return !!(a && (a.accountKind === 'team' || a.accountKind === 'workspace_payg' || a.accountKind === 'enterprise'));
  }

  function isExhausted(a) {
    if (!a || !a.exhaustedUntil) return false;
    var t = Date.parse(a.exhaustedUntil);
    return isFinite(t) && t > Date.now();
  }

  function planBadgeInfo(a) {
    if (!a) return null;
    var name = String(a.planName || '').trim();
    var kind = String(a.accountKind || '');
    if (!name && !isCorporate(a)) return null;
    if (kind === 'team') {
      if (/standard|std/i.test(name)) return { text: 'Team Std', cls: 'teamstd', crown: false, full: 'Gemini Team Standard' };
      if (/premium/i.test(name)) return { text: 'Team Premium', cls: 'prem', crown: true, full: 'Gemini Team Premium' };
      return { text: name || 'Team', cls: 'teamstd', crown: false, full: name || 'Google Workspace' };
    }
    if (kind === 'workspace_payg') {
      return { text: 'PAYG', cls: 'teamstd', crown: false, full: name || 'Workspace PAYG' };
    }
    if (kind === 'enterprise') {
      return { text: name || 'Enterprise', cls: 'prem', crown: true, full: name || 'Gemini Enterprise' };
    }
    if (name) {
      if (/team\s*premium|enterprise/i.test(name)) return { text: name, cls: 'prem', crown: true, full: name };
      if (/team\s*(std|standard)|payg/i.test(name)) return { text: name, cls: 'teamstd', crown: false, full: name };
      if (/\b(pro|ultra)\b/i.test(name)) return { text: name, cls: 'pro', crown: false, full: 'Google ' + name };
      return { text: name, cls: 'base', crown: false, full: 'Google ' + name };
    }
    return null;
  }

  function pctOf(q) {
    return q && q.pct != null ? q.pct : -1;
  }

  function resetOf(q) {
    var t = q && q.reset ? Date.parse(q.reset) : NaN;
    return isNaN(t) ? Infinity : t;
  }

  function hasTwoWindows(q) {
    return !!(q && ((q.fiveh && q.fiveh.pct != null) || (q.weekly && q.weekly.pct != null)));
  }

  function quotaOf(a) {
    if (!a) return { fiveh: null, weekly: null, quota: null };
    if (modelTab === 'claude') {
      var c = a.claude || {};
      return { fiveh: c.fiveh || null, weekly: c.weekly || null, quota: c.quota || null };
    }
    return { fiveh: a.fiveh || null, weekly: a.weekly || null, quota: a.quota || null };
  }

  function sortWeight(a, mode) {
    if (!a || a.authExpired || a.needsAuth || a.broken) return -3;
    var q = quotaOf(a);
    if (modelTab === 'claude') {
      var cp = mode === 'weekly' ? pctOf(q.weekly) : pctOf(q.fiveh);
      if (cp >= 0) return cp;
      if (q.quota && q.quota.pct != null) return q.quota.pct;
      if (isCorporate(a)) {
        if (a.thirdPartyAllowed === false) return -2;
        return isExhausted(a) ? -0.5 : 0.75;
      }
      return -1;
    }
    // Для корпоративных планов основной лимит — недельный; сортируем по weekly.pct, не занижая приоритет за 5ч нагрузку
    if (isCorporate(a) && a.estimated && pctOf(q.weekly) >= 0) {
      return isExhausted(a) ? -0.5 : pctOf(q.weekly);
    }
    var p = mode === 'weekly' ? pctOf(q.weekly) : pctOf(q.fiveh);
    if (p >= 0) return isExhausted(a) ? -0.5 : p;
    if (q.quota && q.quota.pct != null) return isExhausted(a) ? -0.5 : q.quota.pct;
    if (isCorporate(a)) {
      if (isExhausted(a)) return -0.5;
      var u = a.usage || { count5h: 0, count24h: 0 };
      // Живой Team/Enterprise-аккаунт ранжируется наравне с доступными; наименее нагруженный — выше
      return 0.85 - Math.min(0.35, (u.count5h || 0) * 0.02 + (u.count24h || 0) * 0.002);
    }
    return -1;
  }

  function sortReset(a, mode) {
    var q = quotaOf(a);
    if (modelTab !== 'claude' && isCorporate(a) && a.estimated) {
      if (isExhausted(a)) {
        var cet = Date.parse(a.exhaustedUntil);
        if (isFinite(cet)) return cet;
      }
      var cwt = resetOf(q.weekly);
      if (isFinite(cwt)) return cwt;
      return Infinity;
    }
    var t = mode === 'resetweek' ? resetOf(q.weekly) : resetOf(q.fiveh);
    if (isFinite(t)) return t;
    if (q.quota && q.quota.reset) {
      var qt = resetOf(q.quota);
      if (isFinite(qt)) return qt;
    }
    if (isExhausted(a)) {
      var et = Date.parse(a.exhaustedUntil);
      if (isFinite(et)) return et;
    }
    return Infinity;
  }

  function compare(a, b) {
    if (sortMode === 'reset5h' || sortMode === 'resetweek') {
      return sortReset(a, sortMode) - sortReset(b, sortMode);
    }
    var wa = sortWeight(a, sortMode);
    var wb = sortWeight(b, sortMode);
    if (wb !== wa) return wb - wa;
    if (isCorporate(a) && isCorporate(b)) {
      var ua = a.usage || { count5h: 0, count24h: 0, lastAt: 0 };
      var ub = b.usage || { count5h: 0, count24h: 0, lastAt: 0 };
      if ((ua.count5h || 0) !== (ub.count5h || 0)) return (ua.count5h || 0) - (ub.count5h || 0);
      if ((ua.count24h || 0) !== (ub.count24h || 0)) return (ua.count24h || 0) - (ub.count24h || 0);
      return (ua.lastAt || 0) - (ub.lastAt || 0);
    }
    return 0;
  }

  function sortedAccounts() {
    var accounts = (current.accounts || []).slice();
    var active = accounts.filter(function (a) { return a.email === current.active; });
    var rest = accounts.filter(function (a) { return a.email !== current.active; });
    rest.sort(compare);
    return active.concat(rest);
  }

  function maskEmail(email) {
    if (!hideEmails || !email) return email;
    var at = email.indexOf('@');
    if (at < 0) return '•••';
    return email.charAt(0) + '•••' + email.slice(at);
  }

  function fmtTok(n) {
    var x = Number(n) || 0;
    if (x >= 1e9) return (x / 1e9).toFixed(1).replace(/\.0$/, '') + 'B';
    if (x >= 1e6) return (x / 1e6).toFixed(1).replace(/\.0$/, '') + 'M';
    if (x >= 1e3) return (x >= 1e5 ? Math.round(x / 1e3) : (x / 1e3).toFixed(1).replace(/\.0$/, '')) + 'K';
    return String(Math.round(x));
  }

  function fmtSteps(n) {
    var k = Math.abs(Math.round(Number(n) || 0));
    var mod100 = k % 100;
    var mod10 = k % 10;
    if (mod100 >= 11 && mod100 <= 14) return k + ' шагов';
    if (mod10 === 1) return k + ' шаг';
    if (mod10 >= 2 && mod10 <= 4) return k + ' шага';
    return k + ' шагов';
  }

  function fmtEstPct(v, exactZero) {
    if (v == null || isNaN(v)) return '—';
    if (exactZero && v <= 0.0001) return '0%';
    return '~' + fmtPct(v);
  }

  function fmtPctHtml(v, isEst, exactZero) {
    if (v == null || isNaN(v)) return '—';
    if (isEst && !(exactZero && v <= 0.0001)) {
      return '<span class="tilde">~</span>' + fmtPct(v);
    }
    return fmtPct(v);
  }

  function calSourceInfo(src) {
    if (src === 'calibrated_pro') return { label: 'автокалибровка', cls: 'auto' };
    if (src === 'calibrated_429') return { label: 'по 429', cls: 'c429' };
    return { label: 'оценка', cls: 'base' };
  }

  function tipIconLevel(v, isEst) {
    if (v == null || isNaN(v)) return 'none';
    if (v >= 0.5) return isEst ? 'hi' : 'off-hi';
    if (v >= 0.2) return 'mid';
    return 'lo';
  }

  /* ---------- кастомный popover-тултип прогресс-баров ---------- */
  var tipPayloads = [];
  var tipTimer = null;
  var tipAnchor = null;

  function buildEstimatedTooltipHtml(data) {
    var a = data.account;
    var q = data.q;
    var ex = !!(a && isExhausted(a));
    var v = q && q.pct != null ? q.pct : null;
    var exactZero = ex && v != null && v <= 0.0001;
    var pctStr = fmtEstPct(v, exactZero);
    var cal = calSourceInfo(a && a.calibrationSource);
    var st = (a && a.estMeta && a.estMeta.stats) || {};
    var callsWeek = st.callsWeek || 0;
    var calls5h = st.calls5h || 0;
    var tokWeekStr = fmtTok(st.inTokWeek || 0) + ' вх · ' + fmtTok(st.cacheTokWeek || 0) + ' кэш · ' + fmtTok(st.outTokWeek || 0) + ' вых';
    var tok5hStr = fmtTok(st.inTok5h || 0) + ' вх · ' + fmtTok(st.cacheTok5h || 0) + ' кэш · ' + fmtTok(st.outTok5h || 0) + ' вых';
    var err429Val = ex
      ? (a.exhaustedUntil ? ('сброс через ' + (timeLeft(a.exhaustedUntil) || '0м')) : 'активен')
      : 'не было';
    var err429Cls = ex ? 'lim' : 'ok';
    var resetVal = '';
    var resetCls = '';
    if (q && q.reset) {
      resetVal = 'через ' + (timeLeft(q.reset) || '0м');
      if (exactZero) resetCls = 'lim';
    } else {
      resetVal = 'расхода ещё нет';
      resetCls = 'muted';
    }
    var headTitle = data.winKey === 'weekly' ? 'Остаток недели: ' : 'Оценка остатка: ';
    return '<div class="tip-head">' +
        '<span class="tip-ico ' + tipIconLevel(v, true) + '">' + TIP_BOLT + '</span>' +
        '<span class="tip-title">' + headTitle + '<b>' + escapeHtml(pctStr) + '</b></span>' +
        '<span class="tip-cal ' + cal.cls + '">' + escapeHtml(cal.label) + '</span>' +
      '</div>' +
      '<div class="tip-sep"></div>' +
      '<div class="tip-grid">' +
        '<div class="tip-cell">' +
          '<span class="tip-ci">' + TIP_CLOCK + '</span>' +
          '<div class="tip-cb"><span class="tip-k">За 7 дней</span><span class="tip-v' + (callsWeek > 0 ? '' : ' muted') + '">' + escapeHtml(fmtSteps(callsWeek)) + '</span></div>' +
        '</div>' +
        '<div class="tip-cell">' +
          '<span class="tip-ci">' + TIP_FLOW + '</span>' +
          '<div class="tip-cb"><span class="tip-k">Токены</span><span class="tip-v' + (callsWeek > 0 ? '' : ' muted') + '">' + escapeHtml(tokWeekStr) + '</span></div>' +
        '</div>' +
        '<div class="tip-cell">' +
          '<span class="tip-ci">' + TIP_CLOCK + '</span>' +
          '<div class="tip-cb"><span class="tip-k">За 5 часов</span><span class="tip-v' + (calls5h > 0 ? '' : ' muted') + '">' + escapeHtml(fmtSteps(calls5h)) + '</span></div>' +
        '</div>' +
        '<div class="tip-cell">' +
          '<span class="tip-ci">' + TIP_FLOW + '</span>' +
          '<div class="tip-cb"><span class="tip-k">Токены за 5ч</span><span class="tip-v' + (calls5h > 0 ? '' : ' muted') + '">' + escapeHtml(tok5hStr) + '</span></div>' +
        '</div>' +
        '<div class="tip-cell">' +
          '<span class="tip-ci">' + TIP_SHIELD + '</span>' +
          '<div class="tip-cb"><span class="tip-k">Лимит 429</span><span class="tip-v ' + err429Cls + '">' + escapeHtml(err429Val) + '</span></div>' +
        '</div>' +
        '<div class="tip-cell">' +
          '<span class="tip-ci">' + TIP_RESET + '</span>' +
          '<div class="tip-cb"><span class="tip-k">Возврат квоты</span><span class="tip-v' + (resetCls ? ' ' + resetCls : '') + '">' + escapeHtml(resetVal) + '</span></div>' +
        '</div>' +
      '</div>' +
      '<div class="tip-foot">Основной лимит — недельный; жёсткого 5ч сброса нет, лимит 429 отслеживается отдельно</div>';
  }

  function buildOfficialTooltipHtml(data) {
    var q = data.q;
    var v = q && q.pct != null ? q.pct : null;
    var pctStr = fmtPct(v);
    var hasVal = v != null && !isNaN(v);
    var winName = data.winKey === 'weekly' ? 'Неделя'
      : (data.winKey === 'fiveh' ? '5 часов' : (data.label || 'Квота'));
    var left = q && q.reset ? timeLeft(q.reset) : '';
    var resetVal = left ? ('через ' + left) : 'нет данных';
    return '<div class="tip-head">' +
        '<span class="tip-ico ' + tipIconLevel(v, false) + '">' + TIP_CHECK + '</span>' +
        '<span class="tip-title">Остаток: <b>' + escapeHtml(pctStr) + '</b></span>' +
        '<span class="tip-cal ' + (hasVal ? 'exact">точный' : 'base">нет данных') + '</span>' +
      '</div>' +
      '<div class="tip-sep"></div>' +
      '<div class="tip-grid compact">' +
        '<div class="tip-cell">' +
          '<span class="tip-ci">' + TIP_CLOCK + '</span>' +
          '<div class="tip-cb"><span class="tip-k">Окно</span><span class="tip-v">' + escapeHtml(winName) + '</span></div>' +
        '</div>' +
        '<div class="tip-cell">' +
          '<span class="tip-ci">' + TIP_RESET + '</span>' +
          '<div class="tip-cb"><span class="tip-k">Сброс</span><span class="tip-v' + (left ? '' : ' muted') + '">' + escapeHtml(resetVal) + '</span></div>' +
        '</div>' +
      '</div>';
  }

  function positionTooltip(anchor) {
    if (!anchor || !anchor.isConnected) return;
    var margin = 10;
    var gap = 8;
    var r = anchor.getBoundingClientRect();
    var tw = tipEl.offsetWidth || 280;
    var th = tipEl.offsetHeight || 110;
    var vw = window.innerWidth;
    var vh = window.innerHeight;

    // По умолчанию размещаем над баром; если не помещается сверху — под баром
    var top = r.top - th - gap;
    if (top < margin) {
      var below = r.bottom + gap;
      if (below + th <= vh - margin) {
        top = below;
      } else {
        // Выбираем сторону с большим запасом, чтобы не перекрывать бар и не выходить за viewport
        top = (r.top > vh - r.bottom)
          ? Math.max(margin, r.top - th - gap)
          : Math.min(vh - th - margin, below);
      }
    }
    var left = r.left + (r.width - tw) / 2;
    left = Math.max(margin, Math.min(vw - tw - margin, left));

    tipEl.style.left = Math.round(left) + 'px';
    tipEl.style.top = Math.round(top) + 'px';
  }

  function hideTooltip() {
    if (tipTimer) { clearTimeout(tipTimer); tipTimer = null; }
    tipAnchor = null;
    tipEl.classList.remove('show');
  }

  function showTooltipFor(anchor) {
    if (!anchor || collapsed || dragState) { hideTooltip(); return; }
    var idx = parseInt(anchor.getAttribute('data-tip-idx'), 10);
    var data = isFinite(idx) ? tipPayloads[idx] : null;
    if (!data) { hideTooltip(); return; }

    var alreadyVisible = tipEl.classList.contains('show');
    if (tipTimer) { clearTimeout(tipTimer); tipTimer = null; }
    tipAnchor = anchor;

    function reveal() {
      tipTimer = null;
      if (!tipAnchor || !tipAnchor.isConnected || collapsed || dragState) return;
      var curIdx = parseInt(tipAnchor.getAttribute('data-tip-idx'), 10);
      var curData = isFinite(curIdx) ? tipPayloads[curIdx] : null;
      if (!curData) return;
      var isEst = !!(curData.isEst && curData.account);
      tipEl.classList.toggle('compact', !isEst);
      tipEl.innerHTML = isEst ? buildEstimatedTooltipHtml(curData) : buildOfficialTooltipHtml(curData);
      positionTooltip(tipAnchor);
      tipEl.classList.add('show');
    }

    if (alreadyVisible) reveal();
    else tipTimer = setTimeout(reveal, 120);
  }

  function meter(label, q, opts) {
    var o = (typeof opts === 'boolean') ? { wide: opts } : (opts || {});
    var v = q && q.pct != null ? q.pct : null;
    var isEst = !!(q && q.estimated);
    var ex = !!(o.account && isExhausted(o.account));
    var w = v == null ? 0 : (v <= 0 && ex ? 0 : Math.max(2, Math.min(100, v * 100)));
    var time = q && q.reset ? timeLeft(q.reset) : '';
    var tipIdx = tipPayloads.length;
    tipPayloads.push({
      isEst: isEst,
      account: o.account || null,
      winKey: o.winKey || '',
      label: label,
      q: q || null,
    });
    var rightHtml = o.subBadge
      ? '<span class="mright"><span class="m5h">' + escapeHtml(o.subBadge) + '</span><em class="mpct">' + fmtPctHtml(v, isEst, ex) + '</em></span>'
      : '<em class="mpct">' + fmtPctHtml(v, isEst, ex) + '</em>';
    return '<span class="meter' + (o.wide ? ' wide' : '') + (isEst ? ' est' : '') + '" data-tip-idx="' + tipIdx + '">' +
      '<span class="mhead">' +
        '<span class="mlbl"><i>' + escapeHtml(label) + '</i>' + (time ? '<span class="msep">·</span><u>' + escapeHtml(time) + '</u>' : '') + '</span>' +
        rightHtml +
      '</span>' +
      '<span class="mrow">' +
        '<b class="bar"><s class="' + barLevelClass(v, isEst) + '" style="width:' + w + '%"></s></b>' +
      '</span></span>';
  }

  function renderExhaustedLine(a) {
    var safeEmail = escapeHtml(a.email);
    var left = timeLeft(a.exhaustedUntil);
    var tip = a.exhaustedReason ? ('Причина: ' + a.exhaustedReason) : 'Лимит модели исчерпан';
    return '<div class="wsstat lim" title="' + escapeHtml(tip) + '">' +
      '<span class="wsdot"></span>' +
      '<span class="wslabel">Лимит 429</span>' +
      '<span class="wssep">·</span>' +
      '<span class="wsmeta">сброс через ' + escapeHtml(left || '—') + '</span>' +
      '<button class="wsreset" data-clear-exhausted="' + safeEmail + '" title="Сбросить статус лимита вручную, если ограничения уже сняты">Сбросить</button>' +
      '</div>';
  }

  function renderWorkspaceStatus(a) {
    if (isExhausted(a)) return renderExhaustedLine(a);
    var u = a.usage || { count5h: 0, count24h: 0 };
    var c5 = u.count5h || 0;
    var c24 = u.count24h || 0;
    var paygTag = a.overageEnabled ? ' · PAYG' : '';
    var tip = 'Запросы с этого устройства: ' + c5 + ' за 5ч, ' + c24 + ' за 24ч';
    return '<div class="wsstat ok" title="' + escapeHtml(tip) + '">' +
      '<span class="wsdot"></span>' +
      '<span class="wslabel">Доступен</span>' +
      '<span class="wssep">·</span>' +
      '<span class="wsmeta">за 5ч: ' + c5 + ' · за 24ч: ' + c24 + paygTag + '</span>' +
      '</div>';
  }

  function formatVersionLabel(st) {
    if (!st || !st.version) return '';
    var base = 'v' + st.version;
    var bd = st.buildDate ? String(st.buildDate).trim() : '';
    return bd ? (base + ' · ' + bd) : base;
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function paintNote(text, kind, actionsHtml) {
    note.className = 'note' + (text ? ' show ' + (kind || 'info') : '');
    if (!text) {
      note.innerHTML = '';
      return;
    }
    var close = (!actionsHtml || kind === 'err') ? '<button class="nx" title="Закрыть">×</button>' : '';
    note.innerHTML = '<div class="ntext">' + escapeHtml(text) + (actionsHtml || '') + '</div>' + close;
  }

  function clearPending() {
    pendingEmail = '';
    pendingRemoveEmail = '';
    if (pendingTimer) { clearTimeout(pendingTimer); pendingTimer = null; }
  }

  function render() {
    hideTooltip();
    tipPayloads = [];
    root.getElementById('modellabel').textContent = modelTab === 'claude' ? 'Claude' : 'Gemini';
    var modelBtn = root.getElementById('modelbtn');
    if (modelBtn) {
      modelBtn.classList.toggle('model-claude', modelTab === 'claude');
      modelBtn.classList.toggle('model-gemini', modelTab !== 'claude');
    }
    var sdot = root.getElementById('sdot');
    if (sdot) {
      sdot.classList.toggle('err', !!current.error);
      sdot.classList.toggle('warn', !current.error && !!(current.warn || current.pendingSwitch));
    }
    root.getElementById('sortlabel').textContent =
      (SORTS.filter(function (s) { return s.id === sortMode; })[0] || SORTS[0]).short;

    menu.querySelectorAll('button').forEach(function (b) {
      b.classList.toggle('on', b.getAttribute('data-sort') === sortMode);
    });

    var accounts = sortedAccounts();
    var html = '';
    if (!accounts.length) {
      html = '<div class="empty">Нет сохранённых аккаунтов. Войдите в Antigravity и нажмите «+».</div>';
    }
    accounts.forEach(function (a) {
      var active = a.email === current.active;
      var switching = current.switching === a.email;
      var confirmed = pendingEmail === a.email;
      var confirmDel = pendingRemoveEmail === a.email;
      var letter = (a.email || '?').charAt(0).toUpperCase();
      var safeEmail = escapeHtml(a.email);
      var authExpired = !!a.authExpired;
      var actionHtml = '';
      if (active) {
        actionHtml = '<span class="chip">Активен</span>' +
          (authExpired ? '<button class="sw reauth" data-auth-ag="' + safeEmail + '">Войти</button>' : '');
      } else if (authExpired) {
        actionHtml = '<button class="sw reauth" data-auth-ag="' + safeEmail + '">Войти</button>';
      } else if (a.needsAuth) {
        actionHtml = '<button class="sw" data-auth-ag="' + safeEmail + '">Войти</button>';
      } else {
        actionHtml = '<button class="sw" data-switch="' + safeEmail + '"' + (current.switching ? ' disabled' : '') + '>' +
          (switching ? 'Переключаю…' : (confirmed ? 'Точно?' : 'Переключить')) + '</button>';
      }
      var metersHtml = '';
      if (authExpired) {
        metersHtml = '<div class="mnote">Сессия истекла — нажмите «Войти» для повторной авторизации</div>';
      } else if (a.needsAuth) {
        metersHtml = '<div class="mnote">Синхронизирован из Gemini — нажмите «Войти», чтобы видеть квоты и переключаться</div>';
      } else if (a.broken) {
        metersHtml = '<div class="mnote">Antigravity не выдаёт квоты для этого аккаунта — требуется лицензия</div>';
      } else {
        var q = quotaOf(a);
        var corp = isCorporate(a);
        var ex = isExhausted(a);
        if (modelTab === 'claude') {
          if (hasTwoWindows(q)) {
            metersHtml = meter('5ч', q.fiveh, { account: a, winKey: 'fiveh' }) + meter('нед', q.weekly, { account: a, winKey: 'weekly' });
          } else if (q.quota && q.quota.pct != null) {
            metersHtml = meter(q.quota.label || 'Квота', q.quota, { wide: true, account: a });
          } else if (corp && a.thirdPartyAllowed === false) {
            metersHtml = '<div class="mnote">Модели Claude не входят в базовый тариф — требуется PAYG</div>';
          } else if (corp) {
            metersHtml = renderWorkspaceStatus(a);
          } else {
            metersHtml = meter('5ч', q.fiveh, { account: a, winKey: 'fiveh' }) + meter('нед', q.weekly, { account: a, winKey: 'weekly' });
          }
        } else {
          if (corp && a.estimated && q.weekly && q.weekly.pct != null) {
            var c5h = (a.estMeta && a.estMeta.stats && a.estMeta.stats.calls5h) || 0;
            metersHtml = meter('нед', q.weekly, {
              wide: true,
              account: a,
              winKey: 'weekly',
              subBadge: 'за 5ч: ' + fmtSteps(c5h),
            }) + (ex ? renderExhaustedLine(a) : '');
          } else if (hasTwoWindows(q)) {
            metersHtml = meter('5ч', q.fiveh, { account: a, winKey: 'fiveh' }) +
              meter('нед', q.weekly, { account: a, winKey: 'weekly' }) +
              (ex ? renderExhaustedLine(a) : '');
          } else if (q.quota && q.quota.pct != null) {
            metersHtml = meter(q.quota.label || 'Квота', q.quota, { wide: true, account: a }) + (ex ? renderExhaustedLine(a) : '');
          } else if (corp) {
            metersHtml = renderWorkspaceStatus(a);
          } else {
            metersHtml = meter('5ч', q.fiveh, { account: a, winKey: 'fiveh' }) +
              meter('нед', q.weekly, { account: a, winKey: 'weekly' }) +
              (ex ? renderExhaustedLine(a) : '');
          }
        }
      }
      var pBadge = planBadgeInfo(a);
      var pBadgeHtml = pBadge
        ? '<span class="planbadge ' + pBadge.cls + '" title="' + escapeHtml(pBadge.full) + '">' +
            (pBadge.crown ? CROWN_ICON : '') + escapeHtml(pBadge.text) + '</span>'
        : '';
      html += '<div class="row' + (active ? ' active' : '') + (a.broken ? ' broken' : '') + (authExpired ? ' auth-expired' : '') + '">' +
        '<div class="ava">' + escapeHtml(letter) + '</div>' +
        '<div class="body">' +
          '<div class="l1">' +
            '<span class="email" title="' + (hideEmails ? 'Адрес скрыт' : safeEmail) + '">' +
              escapeHtml(maskEmail(a.email)) + '</span>' +
            pBadgeHtml +
            (authExpired
              ? '<span class="warnchip" title="Сессия аккаунта истекла — аккаунт исключён из автопереключения">нужен вход</span>'
              : (a.broken
                ? '<span class="warnchip" title="Antigravity не выдаёт квоту: у аккаунта нет активной лицензии">нет лицензии</span>'
                : '')) +
            actionHtml +
            '<button class="del' + (confirmDel ? ' confirm' : '') + '" data-remove="' + safeEmail + '"' +
              (current.switching ? ' disabled' : '') +
              ' title="' + (confirmDel ? 'Нажмите ещё раз, чтобы удалить' : 'Удалить аккаунт из Antigravity и Gemini') + '">' +
              '<svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round">' +
              '<path d="M2.8 4.4h10.4M6 4.4V3a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v1.4M4.5 4.4l.6 8.2a1 1 0 0 0 1 .9h3.8a1 1 0 0 0 1-.9l.6-8.2"/></svg>' +
            '</button>' +
          '</div>' +
          '<div class="meters">' + metersHtml + '</div>' +
        '</div>' +
      '</div>';
    });
    list.innerHTML = html;

    // collapsed pill: only the active account
    var act = (current.accounts || []).filter(function (a) { return a.email === current.active; })[0];
    var actEx = act && isExhausted(act);
    pill.classList.toggle('warn', !!(current.pendingSwitch || current.warn || current.error || (act && (act.authExpired || actEx))));
    if (act) {
      var aq = quotaOf(act);
      var mTag = modelTab === 'claude' ? 'Claude · ' : '';
      var warnTag = act.authExpired ? ' · нужен вход' : (current.pendingSwitch ? ' · ⏳ смена' : '');
      var pvText = '';
      if (isCorporate(act) && modelTab === 'claude' && !hasTwoWindows(aq) && act.thirdPartyAllowed === false) {
        pvText = 'Claude · нужен PAYG';
      } else if (isCorporate(act) && act.estimated && modelTab !== 'claude' && aq.weekly && aq.weekly.pct != null) {
        var bInfoEst = planBadgeInfo(act);
        var pLblEst = bInfoEst ? bInfoEst.text : 'Workspace';
        if (actEx) {
          var exLeftEst = timeLeft(act.exhaustedUntil);
          pvText = mTag + pLblEst + ' · лимит' + (exLeftEst ? ' ' + exLeftEst : '');
        } else {
          pvText = mTag + pLblEst + ' · ' + fmtEstPct(aq.weekly.pct, false);
        }
      } else if (isCorporate(act) && !hasTwoWindows(aq)) {
        var bInfo = planBadgeInfo(act);
        var pLbl = bInfo ? bInfo.text : 'Workspace';
        if (aq.quota && aq.quota.pct != null) {
          pvText = mTag + pLbl + ' · ' + fmtPct(aq.quota.pct);
        } else if (actEx) {
          var exLeft = timeLeft(act.exhaustedUntil);
          pvText = mTag + pLbl + ' · лимит' + (exLeft ? ' ' + exLeft : '');
        } else {
          pvText = mTag + pLbl + ' · доступен';
        }
      } else {
        var five = aq.fiveh && aq.fiveh.pct != null ? fmtPct(aq.fiveh.pct) : '—';
        var week = aq.weekly && aq.weekly.pct != null ? fmtPct(aq.weekly.pct) : '—';
        pvText = mTag + '5ч ' + five + ' · нед ' + week;
      }
      pill.innerHTML = '<span class="pdot"></span><b>' + escapeHtml(maskEmail(act.email)) + '</b>' +
        '<span class="pv">' + escapeHtml(pvText + warnTag) + '</span>' +
        '<svg class="pchev" viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" ' +
        'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 10 8 5.8l4.5 4.2"/></svg>';
    } else {
      pill.innerHTML = '<span class="pdot"></span><b>Нет активного аккаунта</b>' +
        '<svg class="pchev" viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" ' +
        'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M3.5 10 8 5.8l4.5 4.2"/></svg>';
    }

    // note area: error > warn > oauth > confirmation
    var text = '';
    var kind = 'info';
    var actionsHtml = '';
    if (current.error) { text = current.error; kind = 'err'; }
    else if (current.warn) {
      text = current.warn;
      kind = 'warn';
      if (current.pendingSwitch) {
        actionsHtml = '<div class="nactions">' +
          '<button class="nbtn pri" data-note-act="switchNow">Переключить сейчас</button>' +
          '<button class="nbtn" data-note-act="cancelAuto">Отмена</button>' +
          '</div>';
      }
    }
    else if (current.oauthPending) { text = 'Завершите вход в аккаунт Google в открывшемся браузере…'; kind = 'info'; }
    else if (noteOverride) { text = noteOverride; kind = 'info'; }
    paintNote(text, kind, actionsHtml);

    var ut = root.getElementById('ut');
    var ub = root.getElementById('ub');
    if (current.update) {
      updateBar.classList.add('show');
      if (current.updateBusy) {
        ut.innerHTML = 'Скачиваю обновление <b>v' + escapeHtml(current.update.version) + '</b>… ' +
          (current.updateProgress || 0) + '%';
        ub.disabled = true;
        ub.textContent = 'Обновляю…';
      } else {
        ut.innerHTML = 'Доступно обновление <b>v' + escapeHtml(current.update.version) + '</b>';
        ub.disabled = false;
        ub.textContent = 'Обновить';
      }
      if (current.updateError) {
        ut.innerHTML += '<div class="ue">' + escapeHtml(current.updateError) + '</div>';
      }
    } else {
      updateBar.classList.remove('show');
    }

    var mods = current.modules || { ag: true, gemini: true };
    var mAg = root.getElementById('modAg');
    var mGem = root.getElementById('modGem');
    if (mAg) mAg.classList.toggle('on', mods.ag !== false);
    if (mGem) mGem.classList.toggle('on', mods.gemini !== false);

    var vl = root.getElementById('verlabel');
    var cu = root.getElementById('chkUpd');
    if (vl) {
      var vStr = formatVersionLabel(current);
      if (current.updateChecking) vl.textContent = vStr + ' · проверяю…';
      else if (current.updateStatus) vl.textContent = vStr + ' · ' + current.updateStatus;
      else vl.textContent = vStr;
    }
    if (cu) cu.disabled = !!(current.updateChecking || current.updateBusy);

    renderQuotaBar();
  }

  var quotaMode = 'active';
  var quotaLastText = '';

  function renderQuotaBar() {
    var iq = current.imageQuota;
    var qt = root.getElementById('qt');
    var qc = root.getElementById('qc');
    var t = iq && iq.reset ? Date.parse(iq.reset) : NaN;
    if (!iq || !isFinite(t)) {
      quotaBar.classList.remove('show', 'ok');
      quotaLastText = '';
      return;
    }
    var leftMs = t - Date.now();
    var text;
    if (leftMs > 0) {
      if (quotaMode !== 'active') { quotaMode = 'active'; quotaBar.classList.remove('ok'); }
      var leftMin = Math.max(0, Math.round(leftMs / 60000));
      var leftTxt;
      if (leftMin >= 1) {
        var hh = Math.floor(leftMin / 60);
        var mm = leftMin % 60;
        leftTxt = hh > 0 ? hh + 'ч' + (mm ? ' ' + mm + 'м' : '') : mm + 'м';
      } else {
        leftTxt = Math.max(1, Math.round(leftMs / 1000)) + 'с';
      }
      var d = new Date(t);
      var clock = ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2);
      text = 'Изображения: лимит исчерпан · сброс через <b>' + leftTxt + '</b> (' + clock + ')';
      qc.textContent = '✕';
      qc.title = 'Скрыть';
    } else {
      if (quotaMode !== 'ok') { quotaMode = 'ok'; quotaBar.classList.add('ok'); }
      text = '<b>Квота на изображения восстановлена</b>';
      qc.textContent = '✓';
      qc.title = 'Убрать';
    }
    quotaBar.classList.add('show');
    if (text !== quotaLastText) {
      quotaLastText = text;
      qt.innerHTML = text;
    }
  }

  root.getElementById('qc').addEventListener('click', function () {
    var iq = current.imageQuota;
    if (!iq || !iq.reset) return;
    send({ cmd: quotaMode === 'ok' ? 'quotaClear' : 'quotaDismiss', reset: iq.reset });
    current.imageQuota = null;
    var mods = current.modules || { ag: true, gemini: true };
    var mAg = root.getElementById('modAg');
    var mGem = root.getElementById('modGem');
    if (mAg) mAg.classList.toggle('on', mods.ag !== false);
    if (mGem) mGem.classList.toggle('on', mods.gemini !== false);

    var vl = root.getElementById('verlabel');
    var cu = root.getElementById('chkUpd');
    if (vl) {
      var vStr = formatVersionLabel(current);
      if (current.updateChecking) vl.textContent = vStr + ' · проверяю…';
      else if (current.updateStatus) vl.textContent = vStr + ' · ' + current.updateStatus;
      else vl.textContent = vStr;
    }
    if (cu) cu.disabled = !!(current.updateChecking || current.updateBusy);

    renderQuotaBar();
  });

  var quotaTickCount = 0;
  var quotaTimer = setInterval(function () {
    if (current.imageQuota) renderQuotaBar();
    quotaTickCount = (quotaTickCount + 1) % 30;
    if (quotaTickCount === 0 && (current.accounts || []).some(function (a) { return !!a.exhaustedUntil; })) {
      render();
    }
  }, 1000);

  function update(next) {
    current = next || current;
    if (!uiPrefsHydrated && current.uiPrefs && typeof current.uiPrefs === 'object') {
      uiPrefsHydrated = true;
      applyDaemonUiPrefs(current.uiPrefs);
    }
    if (current.update && current.update.version !== expandedForUpdate) {
      expandedForUpdate = current.update.version;
      collapsed = false;
      wrap.classList.remove('collapsed');
      requestAnimationFrame(dock);
    }
    render();
    if (customPos && !dragState) {
      applyPos(customPos.left, customPos.bottom);
    }
  }

  list.addEventListener('click', function (e) {
    var delBtn = e.target.closest('[data-remove]');
    if (delBtn && !delBtn.disabled) {
      var remEmail = delBtn.getAttribute('data-remove');
      if (pendingRemoveEmail === remEmail) {
        clearPending();
        noteOverride = '';
        send({ cmd: 'remove', email: remEmail });
        render();
        return;
      }
      clearPending();
      pendingRemoveEmail = remEmail;
      noteOverride = 'Нажмите на значок корзины ещё раз, чтобы удалить ' + maskEmail(remEmail) + ' из списка.';
      pendingTimer = setTimeout(function () {
        pendingRemoveEmail = '';
        noteOverride = '';
        render();
      }, 10000);
      render();
      return;
    }
    var clearExBtn = e.target.closest('[data-clear-exhausted]');
    if (clearExBtn) {
      send({ cmd: 'clearExhausted', email: clearExBtn.getAttribute('data-clear-exhausted') });
      return;
    }
    var authBtn = e.target.closest('[data-auth-ag]');
    if (authBtn) {
      send({ cmd: 'addOAuth', email: authBtn.getAttribute('data-auth-ag') });
      return;
    }
    var b = e.target.closest('[data-switch]');
    if (!b || b.disabled) return;
    var email = b.getAttribute('data-switch');
    if (pendingEmail === email) {
      clearPending();
      noteOverride = '';
      send({ cmd: 'switch', email: email });
      render();
      return;
    }
    clearPending();
    pendingEmail = email;
    noteOverride = 'Нажмите «Точно?» ещё раз, чтобы переключить аккаунт.';
    if (pendingTimer) clearTimeout(pendingTimer);
    pendingTimer = setTimeout(function () {
      pendingEmail = '';
      noteOverride = '';
      render();
    }, 15000);
    render();
  });

  note.addEventListener('click', function (e) {
    var actBtn = e.target.closest('[data-note-act]');
    if (actBtn) {
      var act = actBtn.getAttribute('data-note-act');
      if (act === 'switchNow') send({ cmd: 'switchNow' });
      else if (act === 'cancelAuto') send({ cmd: 'cancelAutoSwitch' });
      return;
    }
    if (!e.target.closest('.nx')) return;
    if (current.oauthPending) {
      current.oauthPending = false;
      send({ cmd: 'cancelOAuth' });
    }
    if (current.error || (current.warn && !current.pendingSwitch)) {
      current.error = '';
      if (!current.pendingSwitch) current.warn = '';
      send({ cmd: 'clearNotice' });
    }
    clearPending();
    noteOverride = '';
    render();
  });

  head.querySelector('#refresh').addEventListener('click', function () { send({ cmd: 'refresh' }); });
  root.getElementById('ub').addEventListener('click', function () { send({ cmd: 'update' }); });
  head.querySelector('#add').addEventListener('click', function (e) {
    e.stopPropagation();
    menu.classList.remove('show');
    addMenu.classList.toggle('show');
  });
  addMenu.addEventListener('click', function (e) {
    var b = e.target.closest('[data-add]');
    if (!b) return;
    var mode = b.getAttribute('data-add');
    addMenu.classList.remove('show');
    send({ cmd: mode === 'oauth' ? 'addOAuth' : 'add' });
  });
  foot.querySelector('#modAg').addEventListener('click', function () {
    send({ cmd: 'toggleModule', module: 'ag', enabled: false });
  });
  foot.querySelector('#modGem').addEventListener('click', function () {
    var curOn = !current.modules || current.modules.gemini !== false;
    send({ cmd: 'toggleModule', module: 'gemini', enabled: !curOn });
  });
  foot.querySelector('#chkUpd').addEventListener('click', function () {
    send({ cmd: 'checkUpdate' });
  });
  list.addEventListener('mouseover', function (e) {
    var m = e.target.closest('.meter[data-tip-idx]');
    if (!m) {
      if (tipAnchor) hideTooltip();
      return;
    }
    if (m === tipAnchor) return;
    showTooltipFor(m);
  });
  list.addEventListener('mouseout', function (e) {
    var m = e.target.closest('.meter[data-tip-idx]');
    if (!m) return;
    var to = e.relatedTarget && e.relatedTarget.closest ? e.relatedTarget.closest('.meter[data-tip-idx]') : null;
    if (to !== m) hideTooltip();
  });
  list.addEventListener('mouseleave', hideTooltip);
  list.addEventListener('scroll', hideTooltip, { passive: true });
  window.addEventListener('blur', hideTooltip);
  window.addEventListener('resize', hideTooltip);

  head.querySelector('#collapse').addEventListener('click', function () {
    hideTooltip();
    collapsed = true;
    wrap.classList.add('collapsed');
    persistUiPrefs(true);
    requestAnimationFrame(dock);
  });

  var suppressPillClick = false;
  pill.addEventListener('click', function () {
    if (suppressPillClick) { suppressPillClick = false; return; }
    collapsed = false;
    wrap.classList.remove('collapsed');
    persistUiPrefs(true);
    requestAnimationFrame(dock);
  });

  lockBtn.addEventListener('click', function () {
    locked = !locked;
    if (locked && !customPos) {
      var r = host.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        customPos = clampPos(r.left, window.innerHeight - r.bottom);
      }
    }
    syncLockUi();
    persistUiPrefs(true);
  });

  head.querySelector('.title').addEventListener('dblclick', function () {
    if (locked) return;
    customPos = null;
    dock();
    persistUiPrefs(true);
  });

  /* ---------- drag handling (head & collapsed pill) ---------- */
  var dragState = null;

  function startDrag(e) {
    if (locked || e.button !== 0) return;
    if (e.currentTarget === head && e.target.closest('button')) return;
    hideTooltip();
    var r = host.getBoundingClientRect();
    dragState = {
      startX: e.clientX,
      startY: e.clientY,
      startLeft: r.left,
      startBottom: window.innerHeight - r.bottom,
      moved: false,
      fromPill: e.currentTarget === pill,
    };
  }

  function onDragMove(e) {
    if (!dragState) return;
    var dx = e.clientX - dragState.startX;
    var dy = e.clientY - dragState.startY;
    if (!dragState.moved) {
      if (Math.abs(dx) <= 4 && Math.abs(dy) <= 4) return;
      dragState.moved = true;
      wrap.classList.add('dragging');
      menu.classList.remove('show');
    }
    var p = applyPos(dragState.startLeft + dx, dragState.startBottom - dy);
    dragState.lastPos = p;
  }

  function onDragEnd() {
    if (!dragState) return;
    var wasMoved = dragState.moved;
    var fromPill = dragState.fromPill;
    var lastPos = dragState.lastPos;
    dragState = null;
    wrap.classList.remove('dragging');
    if (wasMoved && lastPos) {
      customPos = lastPos;
      persistUiPrefs(false);
      if (fromPill) {
        suppressPillClick = true;
        setTimeout(function () { suppressPillClick = false; }, 120);
      }
    }
  }

  head.addEventListener('pointerdown', startDrag);
  pill.addEventListener('pointerdown', startDrag);
  window.addEventListener('pointermove', onDragMove);
  window.addEventListener('pointerup', onDragEnd);
  window.addEventListener('pointercancel', onDragEnd);
  head.querySelector('#eye').addEventListener('click', function () {
    hideEmails = !hideEmails;
    this.innerHTML = hideEmails ? EYE_OFF : EYE_ON;
    this.title = hideEmails ? 'Показать адреса почты' : 'Скрыть адреса почты';
    persistUiPrefs(true);
    render();
  });
  head.querySelector('#modelbtn').addEventListener('click', function () {
    modelTab = modelTab === 'claude' ? 'gemini' : 'claude';
    persistUiPrefs(true);
    render();
  });
  head.querySelector('#sortbtn').addEventListener('click', function (e) {
    e.stopPropagation();
    addMenu.classList.remove('show');
    menu.classList.toggle('show');
  });
  menu.addEventListener('click', function (e) {
    var b = e.target.closest('[data-sort]');
    if (!b) return;
    sortMode = b.getAttribute('data-sort');
    menu.classList.remove('show');
    persistUiPrefs(true);
    render();
  });
  wrap.addEventListener('click', function (e) {
    hideTooltip();
    if (!e.target.closest('#sortbtn') && !e.target.closest('.menu')) menu.classList.remove('show');
    if (!e.target.closest('#add') && !e.target.closest('.addmenu')) addMenu.classList.remove('show');
  });

  var activePromptFetches = 0;

  function hasStopButtonInDom() {
    try {
      var btns = document.body.querySelectorAll('button');
      for (var i = 0; i < btns.length; i++) {
        var b = btns[i];
        if (host.contains(b)) continue;
        if (b.disabled || b.offsetParent === null) continue;
        var label = ((b.getAttribute('aria-label') || '') + ' ' + (b.getAttribute('title') || '') + ' ' + (b.innerText || '')).trim();
        if (/^(stop|cancel|abort|остановить|стоп)(\s+(generat|respons|agent|cascade)\w*)?$/i.test(label)) {
          return true;
        }
      }
    } catch (e) { /* ignore */ }
    return false;
  }

  function isPromptBusyNow() {
    return activePromptFetches > 0 || hasStopButtonInDom();
  }

  var lastPromptBusy = false;
  var promptIdleTimer = null;

  function reportPromptState() {
    var busyNow = isPromptBusyNow();
    if (busyNow) {
      if (promptIdleTimer) { clearTimeout(promptIdleTimer); promptIdleTimer = null; }
      if (!lastPromptBusy) {
        lastPromptBusy = true;
        send({ cmd: 'promptBusy', busy: true });
      }
    } else if (lastPromptBusy && !promptIdleTimer) {
      promptIdleTimer = setTimeout(function () {
        promptIdleTimer = null;
        if (!isPromptBusyNow() && lastPromptBusy) {
          lastPromptBusy = false;
          send({ cmd: 'promptBusy', busy: false });
        }
      }, 1500);
    }
  }

  var promptCheckTimer = setInterval(reportPromptState, 1000);

  window.__agSwitcher = {
    update: update,
    isPromptBusy: isPromptBusyNow,
    destroy: function () {
      if (savePrefsTimer) {
        clearTimeout(savePrefsTimer);
        savePrefsTimer = null;
        send({ cmd: 'saveUiPrefs', prefs: buildUiPrefsPayload() });
      }
      clearInterval(dockTimer);
      clearInterval(quotaTimer);
      clearInterval(promptCheckTimer);
      if (promptIdleTimer) clearTimeout(promptIdleTimer);
      hideTooltip();
      clearPending();
      window.removeEventListener('resize', dock);
      window.removeEventListener('resize', hideTooltip);
      window.removeEventListener('blur', hideTooltip);
      window.removeEventListener('pointermove', onDragMove);
      window.removeEventListener('pointerup', onDragEnd);
      window.removeEventListener('pointercancel', onDragEnd);
      if (themeObserver) { try { themeObserver.disconnect(); } catch (e) { /* ignore */ } }
      window.__agSwitcherInstalled = false;
      window.__agSwitcher = null;
      host.remove();
    }
  };

  render();
  // Применяем сохранённую позицию (из config.json демона) синхронно после расчёта размеров и ДО первого показа
  dock();
  host.style.visibility = '';
  if (needsMigratePush) {
    persistUiPrefs(true);
  }
  window.__agSwitcherQuotaHit = function (model, reset) {
    send({ cmd: 'imageQuota', model: model, reset: reset });
  };
  window.__agSwitcherAuthErr = function () {
    send({ cmd: 'authErrorDetected' });
  };
  window.__agSwitcherPromptSent = function () {
    send({ cmd: 'promptSent' });
  };
  window.__agSwitcherModelExhausted = function (model, reset, reason, source) {
    send({ cmd: 'modelQuotaExhausted', model: model || '', reset: reset || '', reason: reason || '', source: source || 'dom' });
  };
  window.__agSwitcherSwitchedRecently = function () {
    var t = current && current.switchedAt;
    return !!(t && Date.now() - t < 180000);
  };
  window.__agSwitcherOnPromptFetch = function (delta) {
    activePromptFetches = Math.max(0, activePromptFetches + delta);
    reportPromptState();
  };

  (function () {
    var lastHitKey = '';
    var lastModelExKey = '';
    var lastModelExAt = 0;
    var lastAuthErrAt = 0;
    var lastPromptSentAt = 0;

    function switchedRecently() {
      try {
        return !!(typeof window.__agSwitcherSwitchedRecently === 'function' && window.__agSwitcherSwitchedRecently());
      } catch (e) { return false; }
    }

    function reportAuthError() {
      var now = Date.now();
      if (now - lastAuthErrAt < 15000) return;
      lastAuthErrAt = now;
      try { if (typeof window.__agSwitcherAuthErr === 'function') window.__agSwitcherAuthErr(); } catch (e) { /* ignore */ }
    }

    function reportPromptSent() {
      var now = Date.now();
      if (now - lastPromptSentAt < 2500) return;
      lastPromptSentAt = now;
      try { if (typeof window.__agSwitcherPromptSent === 'function') window.__agSwitcherPromptSent(); } catch (e) { /* ignore */ }
    }

    function hasAuthExpiredText(txt) {
      if (!txt) return false;
      return /Error\s+Unauthenticated|Authentication\s+expired|Please\s+log\s+back\s+in/i.test(txt);
    }

    function isImageContext(seg) {
      return /image|imagen|banana|картин|изображен/i.test(String(seg || ''));
    }

    /** Тексты меню выбора модели, тарифа и PAYG-подсказок, которые никогда не являются 429-исчерпанием квоты. */
    function isNonQuotaUiText(txt) {
      if (!txt) return false;
      return /paygo[-_\s]*disabled|not\s+included\s+in\s+base\s+quota|request\s+upgrade|thinking\s+effort|model\s+selection|select\s+model|available\s+models/i.test(String(txt));
    }

    /** Эндпоинты конфигурации/списка моделей и настроек LanguageServerService — их нельзя считать 429 или клонировать. */
    function isIgnoredLsEndpoint(url) {
      return /(?:FetchAvailableModels|ListModels|GetModelConfig|SetModelConfig|GetCascadeModelConfig|SetCascadeModelConfig|UpdateCascadeConfig|UpdateUserSettings|GetUserSettings|GetUserStatus|GetAuthStatus|GetWorkspace|SaveAntigravityState|LoadCodeAssist|RetrieveUserQuota|GetAdminControls|StreamAgentStateUpdates|StreamCascadeReactiveUpdates)/i.test(String(url || ''));
    }

    /** Эндпоинты фактической отправки/генерации промпта, где возможен реальный 429 лимит модели. */
    function isPromptGenerationEndpoint(url) {
      return /(?:SendUserCascadeMessage|StartCascade|HandleCascadeUserInteraction|StreamGenerateContent|GenerateContent)(?:$|[/?#])/i.test(String(url || ''));
    }

    function reportHit(model, reset) {
      var t = Date.parse(reset);
      if (!isFinite(t) || t <= Date.now()) return;
      var iso = new Date(t).toISOString();
      var key = model + '|' + iso;
      if (key === lastHitKey) return;
      lastHitKey = key;
      try { if (typeof window.__agSwitcherQuotaHit === 'function') window.__agSwitcherQuotaHit(model, iso); } catch (e) { /* ignore */ }
    }

    function reportModelExhausted(model, reset, reason, source) {
      var src = source || 'dom';
      if ((src === 'dom' || src === 'stream') && switchedRecently()) return;
      var iso = '';
      if (reset) {
        var t = Date.parse(reset);
        if (isFinite(t) && t > Date.now()) iso = new Date(t).toISOString();
      }
      var now = Date.now();
      var key = (model || '') + '|' + (iso || '') + '|' + (reason || '');
      if (key === lastModelExKey && (now - lastModelExAt) < 15000) return;
      lastModelExKey = key;
      lastModelExAt = now;
      try {
        if (typeof window.__agSwitcherModelExhausted === 'function') {
          window.__agSwitcherModelExhausted(model || '', iso, reason || '', src);
        }
      } catch (e) { /* ignore */ }
    }

    function clockToIso(hh, mm, tzOffsetHours) {
      var d = new Date();
      d.setUTCHours(parseInt(hh, 10) - (tzOffsetHours || 0), parseInt(mm, 10), 0, 0);
      // reset crossed midnight UTC (e.g. now 23:50, reset 00:10)
      if (d.getTime() - Date.now() < -12 * 3600 * 1000) d.setUTCDate(d.getUTCDate() + 1);
      return d.getTime() > Date.now() ? d.toISOString() : '';
    }

    function durationToIso(dur) {
      if (!dur) return '';
      var s = String(dur).trim();
      var totalMs = 0;
      var m;
      var re = /(\d+(?:\.\d+)?)\s*(d|days?|h|hrs?|hours?|m|mins?|minutes?|s|secs?|seconds?|ms|ч\.?|час\w*|м\.?|мин\w*|с\.?|сек\w*)/gi;
      while ((m = re.exec(s))) {
        var val = parseFloat(m[1]);
        var u = m[2].toLowerCase();
        if (!isFinite(val) || val < 0) continue;
        if (u === 'ms') totalMs += val;
        else if (u.charAt(0) === 'd') totalMs += val * 86400000;
        else if (u.charAt(0) === 'h' || u.charAt(0) === 'ч') totalMs += val * 3600000;
        else if (u.charAt(0) === 'm' || u.charAt(0) === 'м') totalMs += val * 60000;
        else if (u.charAt(0) === 's' || u.charAt(0) === 'с') totalMs += val * 1000;
      }
      if (totalMs >= 5000 && totalMs <= 30 * 86400000) {
        return new Date(Date.now() + Math.round(totalMs)).toISOString();
      }
      return '';
    }

    function resetFromText(txt) {
      if (!txt) return '';
      var m = txt.match(/(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))/);
      if (m) {
        var t = Date.parse(m[1]);
        if (isFinite(t) && t > Date.now()) return new Date(t).toISOString();
      }
      m = txt.match(/(\d{1,2}):(\d{2})(?::\d{2})?\s*(?:UTC|GMT)/i);
      if (m) return clockToIso(m[1], m[2], 0);
      m = txt.match(/(\d{1,2}):(\d{2})(?::\d{2})?\s*по\s*(?:МСК|MSK)/i);
      if (m) return clockToIso(m[1], m[2], 3);
      m = txt.match(/(?:reset\s+after|resets?\s+in|retry\s+(?:after|in)|через|in|after)\s+((?:\d+(?:\.\d+)?\s*(?:d|days?|h|hrs?|hours?|m|mins?|minutes?|s|secs?|seconds?|ч\.?|час\w*|м\.?|мин\w*)\s*)+)/i);
      if (m && m[1]) {
        var iso = durationToIso(m[1]);
        if (iso) return iso;
      }
      return '';
    }

    /** Message the model wrote into chat after the image API said "quota exhausted". */
    function parseQuotaText(txt) {
      if (!txt) return null;
      var re = /resource[_\s-]*exhausted|ошибка\s*429|error\s*(?:code\s*)?429|исчерпан\w*\s+(?:лимит|квот)|exhausted (?:your )?capacity|quota will reset|превышен\w*\s+(?:лимит|квот)/ig;
      var m;
      var guard = 0;
      while ((m = re.exec(txt)) && guard++ < 40) {
        var i = m.index;
        var seg = txt.slice(Math.max(0, i - 600), i + 1600);
        if (!isImageContext(seg)) continue;
        var model = (seg.match(/gemini-[a-z0-9.\-]*image[a-z0-9.\-]*/i) || [])[0] || 'image';
        var reset = resetFromText(seg);
        if (reset) return { model: model, reset: reset };
      }
      return null;
    }

    /** Парсит системные сообщения Antigravity об исчерпании лимита основных (не image) моделей в DOM. */
    function parseModelLimitDomText(txt) {
      if (!txt || isNonQuotaUiText(txt)) return null;
      var re = /You have exhausted your (?:capacity|quota) on this model|Out of prepaid AI credits|Spending limit reached|Quota exceeded for quota metric/ig;
      var m;
      var guard = 0;
      while ((m = re.exec(txt)) && guard++ < 20) {
        var i = m.index;
        var seg = txt.slice(Math.max(0, i - 250), i + 500);
        if (isImageContext(seg) || isNonQuotaUiText(seg)) continue;
        var reset = resetFromText(seg);
        return { model: '', reset: reset, reason: m[0] };
      }
      return null;
    }

    function scanJson(txt, source) {
      if (!txt || isNonQuotaUiText(txt)) return;
      var foundTs = false;
      var re = /"quotaResetTimeStamp"\s*:\s*"([^"]+)"/g;
      var m;
      while ((m = re.exec(txt))) {
        var around = txt.slice(Math.max(0, m.index - 800), m.index + 250);
        if (isNonQuotaUiText(around)) continue;
        var model = (around.match(/"model"\s*:\s*"([^"]+)"/) || [])[1] ||
          (around.match(/gemini-[a-z0-9.\-]+/i) || [])[0] || '';
        if (isImageContext(model || around)) {
          foundTs = true;
          reportHit(model || 'image', m[1]);
        } else if (/(?:QUOTA_EXHAUSTED|RESOURCE_EXHAUSTED|RATE_LIMIT_EXCEEDED|exhausted\s+your\s+(?:capacity|quota)|"code"\s*:\s*429)/i.test(around)) {
          // Считаем quotaResetTimeStamp исчерпанием модели только при наличии явного маркера ошибки 429/EXHAUSTED рядом,
          // а не в метаданных списка/конфига моделей.
          foundTs = true;
          var reason = (around.match(/"reason"\s*:\s*"([^"]+)"/) || [])[1] || 'QUOTA_EXHAUSTED';
          reportModelExhausted(model, m[1], reason, source);
        }
      }
      if (!foundTs) {
        var reErr = /"(?:reason|status)"\s*:\s*"(QUOTA_EXHAUSTED|RATE_LIMIT_EXCEEDED|RESOURCE_EXHAUSTED)"/g;
        while ((m = reErr.exec(txt))) {
          var seg = txt.slice(Math.max(0, m.index - 500), m.index + 600);
          if (isNonQuotaUiText(seg)) continue;
          var emodel = (seg.match(/"model"\s*:\s*"([^"]+)"/) || [])[1] || '';
          if (isImageContext(emodel)) continue;
          var delayM = seg.match(/"(?:retryDelay|quotaResetDelay)"\s*:\s*"([^"]+)"/);
          var reset = delayM ? durationToIso(delayM[1]) : resetFromText(seg);
          if (source === 'network' || reset) {
            reportModelExhausted(emodel, reset, m[1], source);
          }
        }
        var reMsg = /"(?:message|errorMessage|userErrorMessage)"\s*:\s*"([^"]*(?:Out of prepaid AI credits|Spending limit reached|exhausted your capacity|exhausted your quota|rate limit exceeded)[^"]*)"/ig;
        while ((m = reMsg.exec(txt))) {
          var msgText = m[1];
          if (isImageContext(msgText) || isNonQuotaUiText(msgText)) continue;
          var mReset = resetFromText(msgText);
          if (source === 'network' || mReset) {
            reportModelExhausted('', mReset, msgText.slice(0, 90), source);
          }
        }
      }
    }

    function scan(txt, source) {
      if (!txt) return;
      var src = source || 'stream';
      if (!isNonQuotaUiText(txt) && (
        txt.indexOf('quotaResetTimeStamp') !== -1 ||
        txt.indexOf('QUOTA_EXHAUSTED') !== -1 ||
        txt.indexOf('RESOURCE_EXHAUSTED') !== -1 ||
        txt.indexOf('RATE_LIMIT_EXCEEDED') !== -1 ||
        /prepaid AI credits|Spending limit reached|exhausted your (?:capacity|quota)|rate limit exceeded/i.test(txt)
      )) {
        scanJson(txt, src);
      }
      if (/exhaust|429|исчерпан/i.test(txt)) {
        var q = parseQuotaText(txt);
        if (q) reportHit(q.model, q.reset);
      }
      if (src === 'network' && hasAuthExpiredText(txt)) {
        reportAuthError();
      }
    }

    var DOM_EXCLUDE_SELECTOR = [
      'pre', 'code', 'textarea', 'input', 'select',
      '[contenteditable]', '[role="textbox"]',
      '[role="menu"]', '[role="menuitem"]', '[role="menubar"]',
      '[role="listbox"]', '[role="option"]', '[role="combobox"]',
      '[role="dialog"]', '[role="alertdialog"]',
      '[data-radix-popper-content-wrapper]', '[data-radix-menu-content]',
      '[data-message-id]', 'article',
      '[class*="markdown" i]', '[class*="prose" i]', '[class*="message" i]', '[class*="chat" i]',
      '[class*="model" i]', '[class*="picker" i]', '[class*="dropdown" i]', '[class*="popover" i]'
    ].join(', ');

    /** Извлекает текст только из системных алертов/тостов/баннеров, исключая меню моделей, диалоги, поля ввода и историю чата. */
    function getSafePageTextForModelErrors() {
      try {
        if (!document.body) return '';
        var alerts = document.body.querySelectorAll('[role="alert"], [role="status"], [class*="error" i], [class*="toast" i], [class*="banner" i], [class*="notice" i]');
        var chunks = [];
        for (var i = 0; i < alerts.length && i < 60; i++) {
          var el = alerts[i];
          if (!el || host.contains(el)) continue;
          if (el.closest(DOM_EXCLUDE_SELECTOR)) continue;
          if (el.offsetParent === null) continue;
          var t = (el.innerText || '').trim();
          if (!t || t.length > 800 || isNonQuotaUiText(t)) continue;
          chunks.push(t);
        }
        return chunks.join('\n');
      } catch (e) {
        return '';
      }
    }

    function scanPageText() {
      try {
        var safeTxt = getSafePageTextForModelErrors();
        if (!switchedRecently()) {
          if (safeTxt) {
            var q = parseQuotaText(safeTxt);
            if (q) reportHit(q.model, q.reset);
            var mq = parseModelLimitDomText(safeTxt);
            if (mq) reportModelExhausted(mq.model, mq.reset, mq.reason, 'dom');
          }
        }
        if (safeTxt && hasAuthExpiredText(safeTxt)) {
          reportAuthError();
        }
      } catch (e) { /* ignore */ }
    }

    window.__agParseQuotaText = parseQuotaText;
    window.__agHookHandlers = {
      onPromptStart: function (isUserPrompt) {
        if (isUserPrompt) reportPromptSent();
        try { if (typeof window.__agSwitcherOnPromptFetch === 'function') window.__agSwitcherOnPromptFetch(1); } catch (e) { /* ignore */ }
      },
      onPromptEnd: function () {
        try { if (typeof window.__agSwitcherOnPromptFetch === 'function') window.__agSwitcherOnPromptFetch(-1); } catch (e) { /* ignore */ }
      },
      onHttp429: function (url, bodyText) {
        if (isIgnoredLsEndpoint(url) || !isPromptGenerationEndpoint(url)) return;
        var txt = String(bodyText || '');
        if (isNonQuotaUiText(txt) || isImageContext(txt)) return;
        if (txt) scanJson(txt, 'network');
        var reset = resetFromText(txt);
        var reason = /prepaid/i.test(txt) ? 'Out of prepaid AI credits'
          : (/spending limit/i.test(txt) ? 'Spending limit reached' : 'HTTP 429');
        reportModelExhausted('', reset, reason, 'network');
      },
      scan: scan,
      scanPageText: scanPageText,
      switchedRecently: switchedRecently,
      isIgnoredLsEndpoint: isIgnoredLsEndpoint,
      isPromptGenerationEndpoint: isPromptGenerationEndpoint,
    };

    if (window.__agQuotaHooksVersion >= 3) return;
    window.__agQuotaHooksVersion = 3;
    window.__agQuotaHooks = true;

    var origFetch = window.__agOrigFetch || window.fetch;
    if (origFetch) {
      window.__agOrigFetch = origFetch;
      window.fetch = function () {
        var reqUrl = '';
        try {
          reqUrl = typeof arguments[0] === 'string' ? arguments[0] : (arguments[0] && arguments[0].url) || '';
        } catch (e) { /* ignore */ }
        var isLsCall = reqUrl.indexOf('LanguageServerService') !== -1;
        var isIgnored = isLsCall && window.__agHookHandlers && window.__agHookHandlers.isIgnoredLsEndpoint(reqUrl);
        var isUserPrompt = isLsCall && !isIgnored && /(?:SendUserCascadeMessage|StartCascade)(?:$|[/?#])/i.test(reqUrl);
        var isPromptCall = isUserPrompt || (isLsCall && !isIgnored && /HandleCascadeUserInteraction(?:$|[/?#])/i.test(reqUrl));
        if (isPromptCall && window.__agHookHandlers) {
          window.__agHookHandlers.onPromptStart(isUserPrompt);
        }
        var p = origFetch.apply(this, arguments);
        if (isPromptCall) {
          var endPrompt = function () {
            if (window.__agHookHandlers) window.__agHookHandlers.onPromptEnd();
          };
          p.then(endPrompt, endPrompt);
        }
        if (isLsCall && !isIgnored) {
          try {
            p.then(function (res) {
              try {
                if (!res || res.bodyUsed || res.type === 'opaque') return;
                var url = String(res.url || reqUrl || '');
                if (url.indexOf('LanguageServerService') === -1) return;
                if (window.__agHookHandlers && window.__agHookHandlers.isIgnoredLsEndpoint(url)) return;
                var isGen = !!(window.__agHookHandlers && window.__agHookHandlers.isPromptGenerationEndpoint(url));
                if (res.status === 429) {
                  if (!isGen) return;
                  try {
                    res.clone().text().then(function (t) {
                      if (window.__agHookHandlers) window.__agHookHandlers.onHttp429(url, t);
                    }).catch(function () {
                      if (window.__agHookHandlers) window.__agHookHandlers.onHttp429(url, '');
                    });
                  } catch (e429) {
                    if (window.__agHookHandlers) window.__agHookHandlers.onHttp429(url, '');
                  }
                  return;
                }
                if (!isGen) return;
                // Не клонируем бинарные protobuf/gRPC-потоки при 200 OK — читаем только текстовые/JSON/SSE или ошибочные ответы.
                var ct = '';
                try { ct = String((res.headers && res.headers.get('content-type')) || '').toLowerCase(); } catch (eCt) { /* ignore */ }
                var isTextLike = /json|text|event-stream|connect\+json/i.test(ct);
                if (res.ok && !isTextLike) return;
                if (!res.body) return;
                var streamSource = /(?:SendUserCascadeMessage|StartCascade)(?:$|[/?#])/i.test(url) ? 'network' : 'stream';
                var clone = res.clone();
                if (!clone.body) return;
                var reader = clone.body.getReader();
                var dec = new TextDecoder();
                var buf = '';
                var total = 0;
                (function pump() {
                  reader.read().then(function (r) {
                    if (r.done) return;
                    total += r.value.length;
                    if (total > 2 * 1024 * 1024) {
                      try { reader.cancel(); } catch (e) { /* ignore */ }
                      return;
                    }
                    buf += dec.decode(r.value, { stream: true });
                    if (window.__agHookHandlers) window.__agHookHandlers.scan(buf, streamSource);
                    if (buf.length > 120000) buf = buf.slice(-60000);
                    pump();
                  }).catch(function () {});
                })();
              } catch (e) { /* ignore */ }
            }).catch(function () {});
          } catch (e) { /* ignore */ }
        }
        return p;
      };
    }

    var OrigWS = window.__agOrigWS || window.WebSocket;
    if (OrigWS) {
      window.__agOrigWS = OrigWS;
      function PatchedWS(url, protocols) {
        var ws = arguments.length >= 2 ? new OrigWS(url, protocols) : new OrigWS(url);
        try {
          ws.addEventListener('message', function (ev) {
            if (typeof ev.data === 'string' && ev.data.length < 200000 && window.__agHookHandlers) {
              window.__agHookHandlers.scan(ev.data, 'stream');
            }
          });
        } catch (e) { /* ignore */ }
        return ws;
      }
      PatchedWS.prototype = OrigWS.prototype;
      ['CONNECTING', 'OPEN', 'CLOSING', 'CLOSED'].forEach(function (k) {
        try { PatchedWS[k] = OrigWS[k]; } catch (e) { /* ignore */ }
      });
      window.WebSocket = PatchedWS;
    }

    var domTimer = 0;
    function queuePageScan(mutations) {
      if (domTimer) return;
      if (mutations && mutations.length) {
        var onlyHost = true;
        for (var i = 0; i < mutations.length; i++) {
          var tgt = mutations[i] && mutations[i].target;
          if (!tgt || !host.contains(tgt)) { onlyHost = false; break; }
        }
        if (onlyHost) return;
      }
      domTimer = setTimeout(function () {
        domTimer = 0;
        if (window.__agHookHandlers) window.__agHookHandlers.scanPageText();
      }, 1000);
    }
    try {
      if (window.__agQuotaDomObserver) {
        try { window.__agQuotaDomObserver.disconnect(); } catch (eObs) { /* ignore */ }
      }
      window.__agQuotaDomObserver = new MutationObserver(queuePageScan);
      window.__agQuotaDomObserver.observe(document.body, {
        childList: true, subtree: true, characterData: true
      });
    } catch (e) { /* ignore */ }
    setTimeout(function () {
      if (window.__agHookHandlers && !window.__agHookHandlers.switchedRecently()) {
        window.__agHookHandlers.scanPageText();
      }
    }, 2000);
    setTimeout(function () {
      if (window.__agHookHandlers && !window.__agHookHandlers.switchedRecently()) {
        window.__agHookHandlers.scanPageText();
      }
    }, 7000);
  })();

  send({ cmd: 'hello' });
})();
