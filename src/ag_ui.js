/* Antigravity account switcher panel (injected into the AG window).
 * - shows 5h / weekly limits with the time until reset inside the bars
 * - active account is always on top, list can be sorted by remaining limit or reset time
 * - switching asks for a second click; auto-switch happens in the daemon
 * - colours come from the app's own theme variables
 */
(function () {
  var HOST_ID = 'ag-switcher-host';
  var TRIGGER_HOST_ID = 'ag-switcher-trigger-host';
  var UI_REV = '2.1.6-trial-1';
  var existingHost = document.getElementById(HOST_ID);
  var existingTrigger = document.getElementById(TRIGGER_HOST_ID);
  if (
    window.__agSwitcherInstalled &&
    window.__agSwitcherUiRev === UI_REV &&
    window.__agSwitcher &&
    existingHost &&
    document.body &&
    document.body.contains(existingHost) &&
    existingHost.shadowRoot &&
    existingTrigger &&
    existingTrigger.shadowRoot
  ) {
    return;
  }
  if (window.__agSwitcher && typeof window.__agSwitcher.destroy === 'function') {
    try { window.__agSwitcher.destroy(); } catch (e) { /* ignore */ }
  }
  window.__agSwitcherInstalled = true;
  window.__agSwitcherUiRev = UI_REV;

  var old = document.getElementById(HOST_ID);
  if (old) old.remove();
  var oldTrig = document.getElementById(TRIGGER_HOST_ID);
  if (oldTrig) oldTrig.remove();

  /* ---------- два Shadow host: top-level поповер + inline-триггер в композере ---------- */
  var host = document.createElement('div');
  host.id = HOST_ID;
  host.style.cssText = 'position:fixed;left:0;top:0;width:0;height:0;z-index:6500;pointer-events:none;visibility:hidden;';
  document.body.appendChild(host);
  var root = host.attachShadow({ mode: 'open' });

  var triggerHost = document.createElement('div');
  triggerHost.id = TRIGGER_HOST_ID;
  var triggerRoot = triggerHost.attachShadow({ mode: 'open' });

  /* ---------- персистентность agUi в config.json ---------- */
  var LS_SORT = 'agp2-sort';
  var LS_HIDE = 'agp2-hide';
  var LS_MODEL = 'agp2-model';

  var daemonInitUi = (window.__agSwitcherInitUi && typeof window.__agSwitcherInitUi === 'object')
    ? window.__agSwitcherInitUi
    : null;
  var uiPrefsHydrated = !!daemonInitUi;
  var needsMigratePush = false;

  // Встроенное меню всегда стартует закрытым, как родное меню Model
  var menuOpen = false;
  var isDocked = false;
  var triggerTier = 'wide'; // 'wide' (>=680) | 'mid' (500..679) | 'narrow' (<500)
  var dockedComposerEl = null;

  var sortMode = (daemonInitUi && daemonInitUi.sortMode && /^(fiveh|weekly|reset5h|resetweek)$/.test(daemonInitUi.sortMode))
    ? daemonInitUi.sortMode
    : (localStorage.getItem(LS_SORT) || 'fiveh');
  if (!/^(fiveh|weekly|reset5h|resetweek)$/.test(sortMode)) sortMode = 'fiveh';
  var hideEmails = daemonInitUi ? !!daemonInitUi.hideEmails : (localStorage.getItem(LS_HIDE) === '1');
  var modelTab = (daemonInitUi && daemonInitUi.modelTab === 'claude')
    ? 'claude'
    : ((!daemonInitUi && localStorage.getItem(LS_MODEL) === 'claude') ? 'claude' : 'gemini');

  // Одноразовая миграция из localStorage текущего порта, если в config.json демона ещё дефолтное состояние
  if (daemonInitUi && sortMode === 'fiveh' && !hideEmails && modelTab === 'gemini') {
    var lsSort = localStorage.getItem(LS_SORT) || '';
    var lsHide = localStorage.getItem(LS_HIDE) === '1';
    var lsModel = localStorage.getItem(LS_MODEL) === 'claude' ? 'claude' : '';
    if ((lsSort && lsSort !== 'fiveh' && /^(fiveh|weekly|reset5h|resetweek)$/.test(lsSort)) || lsHide || lsModel) {
      if (lsSort && /^(fiveh|weekly|reset5h|resetweek)$/.test(lsSort)) sortMode = lsSort;
      if (lsHide) hideEmails = true;
      if (lsModel) modelTab = 'claude';
      needsMigratePush = true;
    }
  }

  /* ---------- живая адаптивная темизация под любую тему Antigravity (Dark / Dracula / Catppuccin / Solarized Light / custom) ---------- */
  var currentThemeLight = false;
  var lastThemeSig = '';

  function pickVar(name, fallback) {
    var v = '';
    try {
      if (document.body) v = getComputedStyle(document.body).getPropertyValue(name);
      if (!v && document.documentElement) v = getComputedStyle(document.documentElement).getPropertyValue(name);
    } catch (e) { /* ignore */ }
    v = (v || '').trim();
    return v || fallback;
  }

  function parseRgbLuminance(colorStr) {
    if (!colorStr) return null;
    var s = String(colorStr).trim();
    // rgb(r, g, b) / rgba(r, g, b, a) / rgb(r g b / a)
    var m = s.match(/^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/i);
    if (m) {
      if (m[4] !== undefined) {
        var alpha = m[4].indexOf('%') >= 0 ? parseFloat(m[4]) / 100 : parseFloat(m[4]);
        if (isFinite(alpha) && alpha < 0.08) return null;
      }
      var r = Math.max(0, Math.min(255, parseFloat(m[1])));
      var g = Math.max(0, Math.min(255, parseFloat(m[2])));
      var b = Math.max(0, Math.min(255, parseFloat(m[3])));
      return (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    }
    // #rgb / #rrggbb
    var hm = s.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
    if (hm) {
      var hex = hm[1];
      if (hex.length === 3) hex = hex[0] + hex[0] + hex[1] + hex[1] + hex[2] + hex[2];
      var hr = parseInt(hex.slice(0, 2), 16);
      var hg = parseInt(hex.slice(2, 4), 16);
      var hb = parseInt(hex.slice(4, 6), 16);
      return (0.299 * hr + 0.587 * hg + 0.114 * hb) / 255;
    }
    return null;
  }

  function detectLightTheme(cardColorStr, bgColorStr) {
    try {
      var body = document.body;
      var html = document.documentElement;
      var dt = ((body && body.getAttribute('data-theme')) || '') + ' ' + ((html && html.getAttribute('data-theme')) || '');
      if (/\blight\b/i.test(dt)) return true;
      if (/\bdark\b/i.test(dt)) return false;

      // 1. Сначала смотрим реальную вычисленную яркость переменных темы и поверхности композера/body
      var vLum = parseRgbLuminance(cardColorStr);
      if (vLum == null) vLum = parseRgbLuminance(bgColorStr);
      if (vLum != null) return vLum >= 0.52;

      var composerCard = document.querySelector('.surface-composer-card');
      if (composerCard) {
        var cLum = parseRgbLuminance(getComputedStyle(composerCard).backgroundColor);
        if (cLum != null) return cLum >= 0.52;
      }
      var bLum = body ? parseRgbLuminance(getComputedStyle(body).backgroundColor) : null;
      if (bLum != null) return bLum >= 0.52;

      // 2. Fallback по классам и color-scheme темы Antigravity
      var cls = ((body && body.className) || '') + ' ' + ((html && html.className) || '');
      var cs = html ? (getComputedStyle(html).colorScheme || '') : '';
      if (/\b(light|light-theme|theme-light)\b/i.test(cls) || cs === 'light') {
        if (!/\b(dark|dark-theme|theme-dark)\b/i.test(cls) || cs === 'light') return true;
      }
    } catch (e) { /* ignore */ }
    return false;
  }

  function applyTheme() {
    var bodyCs = document.body ? getComputedStyle(document.body) : null;
    var htmlEl = document.documentElement;
    var htmlCs = htmlEl ? getComputedStyle(htmlEl) : null;
    var bg = pickVar('--background', (bodyCs && bodyCs.backgroundColor) || '#131316');
    var fg = pickVar('--foreground', (bodyCs && bodyCs.color) || '#EAEBF1');
    var card = pickVar('--popover', pickVar('--card', 'color-mix(in srgb, ' + fg + ' 5%, ' + bg + ')'));
    var border = pickVar('--border', 'color-mix(in srgb, ' + fg + ' 11%, transparent)');
    var cardBorder = pickVar('--card-border', 'color-mix(in srgb, ' + fg + ' 14%, transparent)');
    var muted = pickVar('--muted-foreground', 'color-mix(in srgb, ' + fg + ' 58%, transparent)');
    var primary = pickVar('--primary', '#2F71E3');
    var secondary = pickVar('--secondary', 'color-mix(in srgb, ' + fg + ' 10%, transparent)');
    var secFg = pickVar('--secondary-foreground', fg);
    var font = (bodyCs && bodyCs.fontFamily) || '"Google Sans Flex", "Google Sans", system-ui, -apple-system, sans-serif';

    var light = detectLightTheme(card, bg);
    currentThemeLight = light;

    var dtSig = ((document.body && document.body.getAttribute('data-theme')) || '') + '/' + ((htmlEl && htmlEl.getAttribute('data-theme')) || '');
    var csSig = htmlCs ? (htmlCs.colorScheme || '') : '';
    var sig = [bg, fg, card, border, cardBorder, muted, primary, secondary, secFg, font, dtSig, csSig, light ? 'L' : 'D'].join('|');
    if (sig === lastThemeSig) return;
    lastThemeSig = sig;

    var surface = 'color-mix(in srgb, ' + card + ' 96%, ' + bg + ')';
    var tipBg = 'color-mix(in srgb, ' + card + ' 95%, ' + bg + ')';
    var vars = {
      '--agp-bg': bg,
      '--agp-card': card,
      '--agp-surface': surface,
      '--agp-tip-bg': tipBg,
      '--agp-fg': fg,
      '--agp-sec-fg': secFg,
      '--agp-border': border,
      '--agp-card-border': cardBorder,
      '--agp-muted': muted,
      '--agp-primary': primary,
      '--agp-secondary': secondary,
      '--agp-font': font,
      '--agp-track': 'color-mix(in srgb, ' + fg + ' ' + (light ? '12%' : '10%') + ', transparent)',
      '--agp-soft': 'color-mix(in srgb, ' + fg + ' ' + (light ? '6%' : '7%') + ', transparent)',
      '--agp-hover': 'color-mix(in srgb, ' + fg + ' ' + (light ? '7%' : '6%') + ', transparent)',
      '--agp-row-bg': 'color-mix(in srgb, ' + fg + ' ' + (light ? '3.5%' : '3.2%') + ', transparent)',
      '--agp-row-hover': 'color-mix(in srgb, ' + fg + ' ' + (light ? '6%' : '5.2%') + ', transparent)',
      '--agp-head-bg': 'color-mix(in srgb, ' + fg + ' ' + (light ? '2.8%' : '2.2%') + ', transparent)',
      '--agp-shadow': light
        ? '0 12px 32px rgba(0,0,0,.14), 0 2px 8px rgba(0,0,0,.08)'
        : '0 16px 40px rgba(0,0,0,.48), 0 2px 10px rgba(0,0,0,.28)',
      '--agp-menu-shadow': light
        ? '0 10px 26px rgba(0,0,0,.15), 0 2px 6px rgba(0,0,0,.08)'
        : '0 14px 34px rgba(0,0,0,.52)',
      '--agp-tip-shadow': light
        ? '0 10px 28px rgba(0,0,0,.16), 0 2px 8px rgba(0,0,0,.08)'
        : '0 16px 38px rgba(0,0,0,.56), 0 2px 10px rgba(0,0,0,.32)',
      '--agp-trig-fb-sh': light
        ? '0 4px 16px rgba(0,0,0,.14)'
        : '0 8px 24px rgba(0,0,0,.42)',
      // Семантические акценты с гарантированным контрастом на тёмных И светлых темах (вкл. Solarized Light)
      '--agp-accent': light ? '#0369a1' : '#7dd3fc',
      '--agp-accent-bg': light ? 'rgba(2,132,199,.11)' : 'rgba(56,189,248,.13)',
      '--agp-accent-bd': light ? 'rgba(2,132,199,.34)' : 'rgba(56,189,248,.36)',
      '--agp-chip-fg': light ? '#0f766e' : '#5eead4',
      '--agp-chip-bg': light
        ? 'linear-gradient(135deg,rgba(2,132,199,.11),rgba(13,148,136,.12))'
        : 'linear-gradient(135deg,rgba(56,189,248,.16),rgba(45,212,191,.16))',
      '--agp-chip-bd': light ? 'rgba(13,148,136,.34)' : 'rgba(56,189,248,.36)',
      '--agp-active-bg': light
        ? 'linear-gradient(135deg,rgba(2,132,199,.09) 0%,rgba(13,148,136,.04) 55%,color-mix(in srgb, ' + fg + ' 2.5%, transparent) 100%)'
        : 'linear-gradient(135deg,rgba(56,189,248,.11) 0%,rgba(45,212,191,.045) 55%,color-mix(in srgb, ' + fg + ' 3.2%, transparent) 100%)',
      '--agp-active-bd': light ? 'rgba(2,132,199,.34)' : 'rgba(56,189,248,.30)',
      '--agp-active-bar': light ? 'linear-gradient(180deg,#0284c7 0%,#0d9488 100%)' : 'linear-gradient(180deg,#38bdf8 0%,#2dd4bf 100%)',
      '--agp-ok-fg': light ? '#047857' : '#6ee7b7',
      '--agp-ok-dot': light ? '#10b981' : '#34d399',
      '--agp-ok-bg': light ? 'rgba(16,185,129,.10)' : 'rgba(52,211,153,.09)',
      '--agp-ok-bd': light ? 'rgba(16,185,129,.30)' : 'rgba(52,211,153,.24)',
      '--agp-warn-fg': light ? '#b45309' : '#fcd34d',
      '--agp-warn-dot': light ? '#d97706' : '#fbbf24',
      '--agp-warn-bg': light ? 'rgba(217,119,6,.11)' : 'rgba(245,158,11,.11)',
      '--agp-warn-bd': light ? 'rgba(217,119,6,.32)' : 'rgba(251,191,36,.32)',
      '--agp-lim-fg': light ? '#be123c' : '#fda4af',
      '--agp-lim-dot': light ? '#e11d48' : '#fb7185',
      '--agp-lim-bg': light ? 'rgba(225,29,72,.10)' : 'rgba(244,63,94,.11)',
      '--agp-lim-bd': light ? 'rgba(225,29,72,.30)' : 'rgba(251,113,133,.32)',
      '--agp-prem-fg': light ? '#4338ca' : '#a5b4fc',
      '--agp-prem-bg': light
        ? 'linear-gradient(135deg,rgba(79,70,229,.12),rgba(2,132,199,.10))'
        : 'linear-gradient(135deg,rgba(99,102,241,.20),rgba(56,189,248,.16))',
      '--agp-prem-bd': light ? 'rgba(79,70,229,.32)' : 'rgba(129,140,248,.38)',
      '--agp-team-fg': light ? '#0e7490' : '#67e8f9',
      '--agp-team-bg': light ? 'rgba(8,145,178,.11)' : 'rgba(6,182,212,.13)',
      '--agp-team-bd': light ? 'rgba(8,145,178,.32)' : 'rgba(34,211,238,.30)',
      '--agp-pro-fg': light ? '#b45309' : '#fcd34d',
      '--agp-pro-bg': light ? 'rgba(217,119,6,.12)' : 'rgba(245,158,11,.15)',
      '--agp-pro-bd': light ? 'rgba(217,119,6,.34)' : 'rgba(251,191,36,.34)',
      '--agp-claude-fg': light ? '#b45309' : '#fcd34d',
      '--agp-claude-bg': light ? 'rgba(217,119,6,.11)' : 'rgba(245,158,11,.12)',
      '--agp-claude-bd': light ? 'rgba(217,119,6,.34)' : 'rgba(245,158,11,.34)',
      '--agp-tip-hi': light ? '#0284c7' : '#38bdf8',
      '--agp-tip-off-hi': light ? '#059669' : '#34d399',
      '--agp-tip-mid': light ? '#d97706' : '#fbbf24',
      '--agp-tip-lo': light ? '#e11d48' : '#fb7185',
    };
    var keys = Object.keys(vars);
    for (var i = 0; i < keys.length; i++) {
      host.style.setProperty(keys[i], vars[keys[i]]);
      triggerHost.style.setProperty(keys[i], vars[keys[i]]);
    }
    host.setAttribute('data-theme-mode', light ? 'light' : 'dark');
    triggerHost.setAttribute('data-theme-mode', light ? 'light' : 'dark');
  }
  applyTheme();
  var themeObserver = null;
  var themeRafId = 0;
  function scheduleApplyTheme() {
    if (themeRafId) return;
    themeRafId = requestAnimationFrame(function () {
      themeRafId = 0;
      applyTheme();
    });
  }
  try {
    themeObserver = new MutationObserver(scheduleApplyTheme);
    if (document.documentElement) {
      themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style', 'data-theme'] });
    }
    if (document.body) {
      themeObserver.observe(document.body, { attributes: true, attributeFilter: ['class', 'style', 'data-theme'] });
    }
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
  var TRIG_CHEV =
    '<svg class="tchev" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" ' +
    'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4.5 6.2 8 9.8l3.5-3.6"/></svg>';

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

  /* ---------- стили inline-триггера 1-в-1 в пару к кнопке Model ---------- */
  var triggerStyle = document.createElement('style');
  triggerStyle.textContent = [
    ':host{all:initial;display:inline-flex;align-items:center;font-family:var(--agp-font);-webkit-font-smoothing:antialiased}',
    '*{box-sizing:border-box;font-family:var(--agp-font)}',
    '.trig{position:relative;display:inline-flex;align-items:center;gap:5px;height:28px;padding:0 6px 0 8px;',
    ' border:1px solid transparent;border-radius:9999px;background:transparent;color:var(--agp-sec-fg);',
    ' font-size:12px;font-weight:400;line-height:16px;cursor:pointer;user-select:none;white-space:nowrap;max-width:100%;overflow:hidden;',
    ' transition:background-color .15s ease,border-color .15s ease,color .15s ease,box-shadow .15s ease}',
    '.trig:hover{background:var(--agp-secondary)}',
    '.trig.open,.trig:active{background:var(--agp-secondary);border-color:var(--agp-border)}',
    '.trig:focus-visible{outline:2px solid var(--agp-primary);outline-offset:-1px}',
    '.trig.narrow{padding:0 5px 0 7px;gap:4px}',
    '.trig.fallback{height:32px;padding:0 9px 0 10px;background:var(--agp-surface);',
    ' border:1px solid var(--agp-card-border);box-shadow:var(--agp-trig-fb-sh);',
    ' backdrop-filter:blur(16px) saturate(1.5);-webkit-backdrop-filter:blur(16px) saturate(1.5)}',
    '.trig.fallback:hover{background:var(--agp-card);border-color:var(--agp-accent-bd)}',
    '.trig.fallback.open{border-color:var(--agp-accent-bd)}',
    '.tdot{width:6px;height:6px;border-radius:50%;flex:0 0 auto;background:var(--agp-muted);transition:background-color .2s ease}',
    '.tdot.ok{background:var(--agp-ok-dot)}',
    '.tdot.mid{background:var(--agp-warn-dot)}',
    '.tdot.lo{background:var(--agp-lim-dot);box-shadow:0 0 6px color-mix(in srgb, var(--agp-lim-dot) 55%, transparent)}',
    '.tdot.warn{background:var(--agp-warn-dot)}',
    '.tmain{color:var(--agp-sec-fg);font-weight:500;max-width:140px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
    '.tsub{color:var(--agp-muted);font-weight:400;font-variant-numeric:tabular-nums;white-space:nowrap}',
    '.tsep{color:var(--agp-muted);opacity:.6;margin:0 1px}',
    '.tlim{color:var(--agp-lim-fg);font-weight:600;white-space:nowrap}',
    '.tbusy{color:var(--agp-accent);font-weight:500;white-space:nowrap}',
    '.twarn{color:var(--agp-warn-fg);font-weight:500;white-space:nowrap}',
    '.tupd{display:inline-flex;align-items:center;padding:0 5px;height:16px;border-radius:999px;font-size:10px;font-weight:600;',
    ' color:var(--agp-accent);background:var(--agp-accent-bg);border:1px solid var(--agp-accent-bd);line-height:1}',
    '.tchev{color:var(--agp-muted);flex:0 0 auto;margin-left:-1px;transition:transform .14s cubic-bezier(.2,0,0,1)}',
    '.trig.open .tchev{transform:rotate(180deg)}',
  ].join('');

  var triggerBtn = document.createElement('button');
  triggerBtn.type = 'button';
  triggerBtn.className = 'trig';
  triggerBtn.setAttribute('aria-haspopup', 'menu');
  triggerBtn.setAttribute('aria-expanded', 'false');
  triggerRoot.appendChild(triggerStyle);
  triggerRoot.appendChild(triggerBtn);

  /* ---------- стили выпадающего меню-поповера в языке нативного меню Model ---------- */
  var style = document.createElement('style');
  style.textContent = [
    ':host{all:initial;font-family:var(--agp-font);-webkit-font-smoothing:antialiased}',
    '*{box-sizing:border-box;font-family:var(--agp-font)}',
    '.wrap{position:fixed;left:0;bottom:0;pointer-events:none;opacity:0;visibility:hidden;',
    ' transform:translateY(4px);transform-origin:bottom left;',
    ' transition:opacity 140ms cubic-bezier(.2,0,0,1),transform 140ms cubic-bezier(.2,0,0,1),visibility 140ms;',
    ' z-index:6500}',
    '.wrap.open{pointer-events:auto;opacity:1;visibility:visible;transform:translateY(0)}',
    '.wrap.below{transform-origin:top left;transform:translateY(-4px)}',
    '.wrap.below.open{transform:translateY(0)}',
    '.card{position:relative;width:min(468px,calc(100vw - 24px));background:var(--agp-surface);',
    ' backdrop-filter:blur(20px) saturate(1.6);-webkit-backdrop-filter:blur(20px) saturate(1.6);',
    ' border:1px solid var(--agp-card-border);border-radius:12px;',
    ' box-shadow:var(--agp-shadow);overflow:hidden;color:var(--agp-fg)}',
    '.head{display:flex;align-items:center;gap:5px;height:38px;padding:0 10px 0 13px;',
    ' background:var(--agp-head-bg);border-bottom:1px solid var(--agp-border);user-select:none}',
    '.ic.on{color:var(--agp-accent);background:var(--agp-accent-bg)}',
    '.title{display:inline-flex;align-items:center;gap:7px;font-size:11px;font-weight:600;',
    ' letter-spacing:.03em;color:color-mix(in srgb, var(--agp-fg) 78%, transparent)}',
    '.sdot{width:7px;height:7px;border-radius:50%;flex:0 0 auto;background:var(--agp-ok-dot);',
    ' box-shadow:0 0 7px color-mix(in srgb, var(--agp-ok-dot) 55%, transparent)}',
    '.sdot.warn{background:var(--agp-warn-dot);box-shadow:0 0 7px color-mix(in srgb, var(--agp-warn-dot) 55%, transparent)}',
    '.sdot.err{background:var(--agp-lim-dot);box-shadow:0 0 7px color-mix(in srgb, var(--agp-lim-dot) 55%, transparent)}',
    '.spacer{flex:1}',
    '.update{display:none;align-items:center;gap:10px;padding:8px 12px;',
    ' border-bottom:1px solid var(--agp-border);background:var(--agp-accent-bg)}',
    '.update.show{display:flex}',
    '.update .ut{flex:1;font-size:11px;line-height:1.35;color:var(--agp-fg)}',
    '.update .ut b{color:var(--agp-accent);font-weight:600}',
    '.update .ub{flex:0 0 auto;height:24px;padding:0 11px;border-radius:999px;font-size:11px;font-weight:500;cursor:pointer;',
    ' border:1px solid var(--agp-accent-bd);background:var(--agp-accent-bg);color:var(--agp-accent);transition:all .15s ease}',
    '.update .ub:hover{filter:brightness(1.08)}',
    '.update .ub:disabled{opacity:.65;cursor:default}',
    '.update .ue{font-size:10px;color:var(--agp-lim-fg);margin-top:3px}',
    '.qbar{display:none;align-items:center;gap:8px;padding:8px 12px;',
    ' border-bottom:1px solid var(--agp-border);background:var(--agp-warn-bg);font-size:11px;line-height:1.35;color:var(--agp-fg)}',
    '.qbar.show{display:flex}',
    '.qbar b{color:var(--agp-fg);font-weight:600}',
    '.qbar .qi{flex:0 0 auto;font-size:13px;line-height:1;opacity:.92;color:var(--agp-warn-fg)}',
    '.qbar .qt{flex:1;min-width:0}',
    '.qbar .qx{flex:0 0 auto;border:0;background:transparent;color:var(--agp-muted);font-size:13px;',
    ' line-height:1;cursor:pointer;padding:3px 6px;border-radius:6px;transition:all .15s ease}',
    '.qbar .qx:hover{color:var(--agp-fg);background:var(--agp-hover)}',
    '.qbar.ok{background:var(--agp-ok-bg);border-bottom-color:var(--agp-ok-bd)}',
    '.qbar.ok .qi{color:var(--agp-ok-fg)}',
    '.qbar.ok .qt{color:var(--agp-ok-fg)}',
    '.qbar.ok .qx{color:var(--agp-ok-fg);font-size:14px}',
    '.qbar.ok .qx:hover{background:var(--agp-ok-bg)}',
    '.sortbtn{display:inline-flex;align-items:center;gap:4px;height:24px;padding:0 9px;border-radius:999px;',
    ' border:1px solid var(--agp-border);background:var(--agp-row-bg);',
    ' color:color-mix(in srgb, var(--agp-fg) 80%, transparent);font-size:10.5px;font-weight:500;',
    ' cursor:pointer;transition:all .15s ease}',
    '.sortbtn:hover{color:var(--agp-fg);background:var(--agp-hover);border-color:var(--agp-card-border)}',
    '.sortbtn.model-gemini{color:var(--agp-accent);border-color:var(--agp-accent-bd);background:var(--agp-accent-bg)}',
    '.sortbtn.model-gemini:hover{filter:brightness(1.06)}',
    '.sortbtn.model-claude{color:var(--agp-claude-fg);border-color:var(--agp-claude-bd);background:var(--agp-claude-bg)}',
    '.sortbtn.model-claude:hover{filter:brightness(1.06)}',
    '.sortbtn svg{opacity:.78}',
    '.ic{width:26px;height:26px;border:0;border-radius:999px;background:transparent;color:var(--agp-muted);',
    ' font-size:13px;line-height:1;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;',
    ' transition:all .15s ease}',
    '.ic:hover{background:var(--agp-secondary);color:var(--agp-fg)}',
    '.list{max-height:min(54vh,430px);overflow-y:auto;overflow-x:hidden;',
    ' display:flex;flex-direction:column;gap:6px;padding:8px}',
    '.list::-webkit-scrollbar{width:6px}',
    '.list::-webkit-scrollbar-thumb{background:color-mix(in srgb, var(--agp-fg) 16%, transparent);border-radius:999px}',
    '.list::-webkit-scrollbar-thumb:hover{background:color-mix(in srgb, var(--agp-fg) 26%, transparent)}',
    '.row{position:relative;display:flex;gap:9px;padding:9px 9px 9px 11px;border-radius:10px;',
    ' background:var(--agp-row-bg);border:1px solid var(--agp-border);',
    ' overflow:hidden;transition:background .15s ease,border-color .15s ease}',
    '.row:hover{background:var(--agp-row-hover);border-color:var(--agp-card-border)}',
    '.row.active{background:var(--agp-active-bg);border-color:var(--agp-active-bd)}',
    '.row.active:hover{border-color:var(--agp-accent-bd)}',
    '.row.active::before{content:"";position:absolute;left:0;top:0;bottom:0;width:3px;background:var(--agp-active-bar)}',
    '.ava{width:26px;height:26px;border-radius:50%;flex:0 0 auto;display:flex;align-items:center;',
    ' justify-content:center;font-size:11px;font-weight:600;',
    ' background:var(--agp-soft);border:1px solid var(--agp-border);',
    ' color:var(--agp-muted);margin-top:0;transition:all .15s ease}',
    '.row.active .ava{background:var(--agp-accent-bg);color:var(--agp-accent);border:1.5px solid var(--agp-accent-bd)}',
    '.body{flex:1;min-width:0}',
    '.l1{display:flex;align-items:center;gap:5px;min-height:24px;min-width:0}',
    '.email{flex:0 1 auto;min-width:0;font-size:12px;font-weight:600;color:var(--agp-fg);',
    ' white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    '.planbadge{display:inline-flex;align-items:center;gap:3px;flex:0 0 auto;flex-shrink:0;',
    ' font-size:9.5px;font-weight:600;letter-spacing:.02em;padding:2px 6.5px;border-radius:999px;',
    ' line-height:1.25;white-space:nowrap}',
    '.planbadge .picon{flex:0 0 auto;margin-left:-1px;opacity:.95}',
    '.planbadge.prem{color:var(--agp-prem-fg);border:1px solid var(--agp-prem-bd);background:var(--agp-prem-bg)}',
    '.planbadge.teamstd{color:var(--agp-team-fg);border:1px solid var(--agp-team-bd);background:var(--agp-team-bg)}',
    '.planbadge.pro{color:var(--agp-pro-fg);border:1px solid var(--agp-pro-bd);background:var(--agp-pro-bg)}',
    '.planbadge.trial{color:var(--agp-lim-fg);border:1px solid var(--agp-lim-bd);background:var(--agp-lim-bg)}',
    '.planbadge.base{color:color-mix(in srgb, var(--agp-fg) 72%, transparent);',
    ' border:1px solid var(--agp-border);background:var(--agp-soft)}',
    '.chip,.sw{margin-left:auto;flex:0 0 auto;flex-shrink:0;font-size:10.5px;font-weight:600;',
    ' padding:3px 9px;border-radius:999px;line-height:1.25;letter-spacing:.01em}',
    '.chip{color:var(--agp-chip-fg);border:1px solid var(--agp-chip-bd);background:var(--agp-chip-bg)}',
    '.warnchip{flex:0 0 auto;flex-shrink:0;font-size:9.5px;font-weight:600;padding:2px 7.5px;',
    ' border-radius:999px;line-height:1.25;color:var(--agp-lim-fg);',
    ' border:1px solid var(--agp-lim-bd);background:var(--agp-lim-bg)}',
    '.row.broken .meters,.row.auth-expired .meters{opacity:.78}',
    '.mnote{grid-column:1 / -1;font-size:10.5px;line-height:1.35;color:var(--agp-muted);',
    ' padding:5px 8px;border-radius:8px;background:var(--agp-soft)}',
    '.sw{color:color-mix(in srgb, var(--agp-fg) 82%, transparent);font-weight:500;',
    ' background:var(--agp-row-bg);border:1px solid var(--agp-border);',
    ' cursor:pointer;transition:all .15s ease}',
    '.sw:hover{color:var(--agp-accent);border-color:var(--agp-accent-bd);background:var(--agp-accent-bg)}',
    '.sw.reauth{color:var(--agp-lim-fg);border-color:var(--agp-lim-bd);background:var(--agp-lim-bg)}',
    '.sw.reauth:hover{filter:brightness(1.08)}',
    '.chip + .sw.reauth{margin-left:4px}',
    '.sw:disabled{opacity:.55;cursor:default}',
    '.del{flex:0 0 auto;flex-shrink:0;width:22px;height:22px;border:0;border-radius:999px;background:transparent;',
    ' color:var(--agp-muted);opacity:0;cursor:pointer;display:flex;align-items:center;justify-content:center;',
    ' padding:0;transition:all .15s ease}',
    '.row:hover .del,.del:focus-visible,.del.confirm{opacity:1}',
    '.del:hover,.del.confirm{color:var(--agp-lim-fg);background:var(--agp-lim-bg)}',
    '.meters{display:grid;grid-template-columns:1fr 1fr;gap:8px 14px;margin-top:7px;align-items:start}',
    '.meter{display:flex;flex-direction:column;gap:4px;min-width:0;padding:3px 5px;margin:-3px -5px;',
    ' border-radius:7px;cursor:default;transition:background .14s ease}',
    '.meter:hover{background:var(--agp-hover)}',
    '.meter.wide{grid-column:1 / -1}',
    '.wsstat{grid-column:1 / -1;display:flex;align-items:center;gap:5px;width:100%;font-size:10.5px;line-height:1.3;',
    ' padding:5px 8px;border-radius:8px;color:var(--agp-muted);min-height:24px}',
    '.wssep{opacity:.55;flex:0 0 auto}',
    '.wsdot{width:6px;height:6px;border-radius:50%;flex:0 0 auto;background:var(--agp-muted)}',
    '.wsstat.ok{background:var(--agp-ok-bg);border:1px solid var(--agp-ok-bd)}',
    '.wsstat.ok .wsdot{background:var(--agp-ok-dot)}',
    '.wsstat.ok .wslabel{color:var(--agp-ok-fg);font-weight:600}',
    '.wsstat.lim{background:var(--agp-lim-bg);border:1px solid var(--agp-lim-bd)}',
    '.wsstat.lim .wsdot{background:var(--agp-lim-dot);box-shadow:0 0 6px color-mix(in srgb, var(--agp-lim-dot) 55%, transparent)}',
    '.wsstat.lim .wslabel{color:var(--agp-lim-fg);font-weight:600}',
    '.dropalert{grid-column:1 / -1;display:flex;align-items:center;gap:6px;width:100%;font-size:10px;line-height:1.3;',
    ' padding:5px 8px;border-radius:8px;color:var(--agp-lim-fg);background:var(--agp-lim-bg);',
    ' border:1px solid var(--agp-lim-bd);min-height:24px}',
    '.dropalert .dtext{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis}',
    '.dropalert .dtext b{font-weight:600}',
    '.dropalert .dx{flex:0 0 auto;border:0;background:transparent;color:var(--agp-lim-fg);opacity:.72;',
    ' cursor:pointer;font-size:13px;line-height:1;padding:0 3px;border-radius:4px}',
    '.dropalert .dx:hover{opacity:1;background:color-mix(in srgb, var(--agp-lim-fg) 14%, transparent)}',
    '.wsmeta{color:var(--agp-muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    '.wsreset{margin-left:auto;flex:0 0 auto;border:1px solid var(--agp-lim-bd);background:var(--agp-lim-bg);',
    ' color:var(--agp-lim-fg);font-size:9.5px;font-weight:500;padding:2px 9px;border-radius:999px;cursor:pointer;',
    ' line-height:1.3;transition:all .15s ease}',
    '.wsreset:hover{filter:brightness(1.1)}',
    '.mhead{display:flex;align-items:center;justify-content:space-between;gap:6px;line-height:1.2;min-width:0}',
    '.mlbl{display:inline-flex;align-items:baseline;gap:4px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;',
    ' font-size:10px;color:var(--agp-muted)}',
    '.mlbl i{font-style:normal;font-weight:600;color:color-mix(in srgb, var(--agp-fg) 80%, transparent)}',
    '.mlbl .msep{opacity:.65;flex:0 0 auto}',
    '.mlbl u{text-decoration:none;color:var(--agp-muted);font-weight:400}',
    '.mright{display:inline-flex;align-items:center;gap:6px;flex:0 0 auto;min-width:0}',
    '.m5h{font-size:9.5px;font-weight:500;line-height:1.25;color:var(--agp-muted);padding:1px 6.5px;',
    ' border-radius:999px;background:var(--agp-soft);border:1px solid var(--agp-border);',
    ' white-space:nowrap;font-variant-numeric:tabular-nums}',
    '.mpct{font-style:normal;font-size:10.5px;font-weight:600;font-variant-numeric:tabular-nums;',
    ' color:color-mix(in srgb, var(--agp-fg) 92%, transparent);flex:0 0 auto;white-space:nowrap}',
    '.meter.est .mpct{font-weight:500;color:color-mix(in srgb, var(--agp-fg) 82%, transparent)}',
    '.mpct .tilde{opacity:.52;margin-right:.5px;font-weight:400}',
    '.mrow{display:flex;align-items:center}',
    '.bar{position:relative;width:100%;height:6px;border-radius:999px;background:var(--agp-track);overflow:hidden}',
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
    '.note .nbtn{border:1px solid var(--agp-border);background:var(--agp-row-bg);color:var(--agp-fg);',
    ' font-size:10px;font-weight:500;padding:3px 9px;border-radius:999px;cursor:pointer;transition:all .15s ease}',
    '.note .nbtn:hover{background:var(--agp-hover)}',
    '.note .nbtn.pri{border-color:var(--agp-accent-bd);background:var(--agp-accent-bg);color:var(--agp-accent)}',
    '.note .nbtn.pri:hover{filter:brightness(1.08)}',
    '.note.info{background:var(--agp-accent-bg);border:1px solid var(--agp-accent-bd)}',
    '.note.warn{background:var(--agp-warn-bg);border:1px solid var(--agp-warn-bd)}',
    '.note.err{background:var(--agp-lim-bg);border:1px solid var(--agp-lim-bd)}',
    '.empty{padding:16px 12px;font-size:11.5px;color:var(--agp-muted);text-align:center}',
    '.foot{display:flex;align-items:center;gap:6px;padding:6px 11px;',
    ' background:var(--agp-head-bg);border-top:1px solid var(--agp-border)}',
    '.modbtn{display:inline-flex;align-items:center;gap:5px;border:1px solid var(--agp-border);',
    ' background:var(--agp-row-bg);color:var(--agp-muted);font-size:10px;font-weight:500;padding:3px 9px;border-radius:999px;',
    ' cursor:pointer;line-height:1.25;transition:all .15s ease}',
    '.modbtn:hover{color:var(--agp-fg);background:var(--agp-hover)}',
    '.modbtn.on{color:var(--agp-accent);border-color:var(--agp-accent-bd);background:var(--agp-accent-bg)}',
    '.modbtn.on:hover{filter:brightness(1.06)}',
    '.modbtn .mdot{width:5.5px;height:5.5px;border-radius:50%;background:currentColor;opacity:.65}',
    '.modbtn.on .mdot{background:var(--agp-ok-dot);opacity:1}',
    '.verwrap{margin-left:auto;display:inline-flex;align-items:center;gap:4px;font-size:10px;color:var(--agp-muted);white-space:nowrap}',
    '.verbtn{width:20px;height:20px;border:0;border-radius:999px;background:transparent;color:var(--agp-muted);',
    ' cursor:pointer;display:inline-flex;align-items:center;justify-content:center;padding:0;transition:all .15s ease}',
    '.verbtn:hover{color:var(--agp-fg);background:var(--agp-secondary)}',
    '.verbtn:disabled{opacity:.5;cursor:default}',
    '.menu{position:absolute;top:40px;right:10px;min-width:176px;padding:4px;border-radius:10px;',
    ' background:var(--agp-surface);backdrop-filter:blur(20px) saturate(1.6);-webkit-backdrop-filter:blur(20px) saturate(1.6);',
    ' border:1px solid var(--agp-card-border);box-shadow:var(--agp-menu-shadow);display:none;z-index:20}',
    '.menu.addmenu{right:38px;min-width:228px}',
    '.menu.show{display:block}',
    '.menu button{display:flex;align-items:center;width:100%;border:0;background:transparent;',
    ' color:var(--agp-fg);font-size:11.5px;padding:6px 9px;border-radius:7px;cursor:pointer;text-align:left;transition:background .12s ease}',
    '.menu button:hover{background:var(--agp-secondary)}',
    '.menu button .tick{margin-left:auto;color:var(--agp-accent);opacity:0;font-size:10px}',
    '.menu button.on .tick{opacity:1}',
    /* Адаптивный hover-тултип прогресс-баров (поверх меню, из текущей темы Antigravity) */
    '.tip{position:fixed;left:0;top:0;z-index:7000;pointer-events:none;min-width:304px;max-width:368px;',
    ' padding:10px 12px;border-radius:11px;background:var(--agp-tip-bg);',
    ' backdrop-filter:blur(16px) saturate(1.5);-webkit-backdrop-filter:blur(16px) saturate(1.5);',
    ' border:1px solid var(--agp-card-border);color:var(--agp-fg);',
    ' box-shadow:var(--agp-tip-shadow);',
    ' opacity:0;visibility:hidden;transform:translateY(4px) scale(.985);',
    ' transition:opacity .15s ease,transform .15s cubic-bezier(.2,.8,.2,1),visibility .15s ease}',
    '.tip.compact{min-width:208px;max-width:264px}',
    '.tip.show{opacity:1;visibility:visible;transform:translateY(0) scale(1)}',
    '.tip-head{display:flex;align-items:center;gap:6px;line-height:1.25}',
    '.tip-ico{display:inline-flex;align-items:center;justify-content:center;flex:0 0 auto}',
    '.tip-ico.hi{color:var(--agp-tip-hi)}',
    '.tip-ico.off-hi{color:var(--agp-tip-off-hi)}',
    '.tip-ico.mid{color:var(--agp-tip-mid)}',
    '.tip-ico.lo{color:var(--agp-tip-lo)}',
    '.tip-ico.none{color:var(--agp-muted)}',
    '.tip-title{font-size:11.5px;font-weight:500;color:var(--agp-muted);white-space:nowrap}',
    '.tip-title b{font-weight:700;color:var(--agp-fg);font-variant-numeric:tabular-nums}',
    '.tip-cal{margin-left:auto;flex:0 0 auto;font-size:9.5px;font-weight:600;padding:1.5px 7px;',
    ' border-radius:999px;line-height:1.3;white-space:nowrap}',
    '.tip-cal.base{color:var(--agp-muted);background:var(--agp-soft);border:1px solid var(--agp-border)}',
    '.tip-cal.auto{color:var(--agp-accent);background:var(--agp-accent-bg);border:1px solid var(--agp-accent-bd)}',
    '.tip-cal.c429{color:var(--agp-warn-fg);background:var(--agp-warn-bg);border:1px solid var(--agp-warn-bd)}',
    '.tip-cal.exact{color:var(--agp-ok-fg);background:var(--agp-ok-bg);border:1px solid var(--agp-ok-bd)}',
    '.tip-sep{height:1px;background:var(--agp-border);margin:8px 0}',
    '.tip-grid{display:grid;grid-template-columns:minmax(104px,.76fr) minmax(170px,1.24fr);gap:8px 12px}',
    '.tip-grid.compact{grid-template-columns:1fr 1fr;gap:6px 12px}',
    '.tip-cell{display:flex;align-items:flex-start;gap:6px;min-width:0}',
    '.tip-ci{flex:0 0 auto;color:var(--agp-muted);opacity:.78;margin-top:2px;display:inline-flex}',
    '.tip-cb{display:flex;flex-direction:column;gap:1.5px;min-width:0}',
    '.tip-k{font-size:9.5px;line-height:1.2;color:var(--agp-muted);white-space:nowrap}',
    '.tip-v{font-size:11px;line-height:1.25;font-weight:500;color:var(--agp-fg);font-variant-numeric:tabular-nums}',
    '.tip-v.ok{color:var(--agp-ok-fg)}',
    '.tip-v.lim{color:var(--agp-lim-fg)}',
    '.tip-v.muted{color:var(--agp-muted);font-weight:400}',
    '.tip-foot{margin-top:8px;padding-top:7px;border-top:1px solid var(--agp-border);',
    ' font-size:9.5px;line-height:1.38;color:var(--agp-muted)}'
  ].join('');

  var wrap = document.createElement('div');
  wrap.className = 'wrap';
  wrap.setAttribute('role', 'menu');

  var card = document.createElement('div');
  card.className = 'card';

  var head = document.createElement('div');
  head.className = 'head';
  head.innerHTML =
    '<span class="title">' +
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
    '<button class="ic" id="eye" title="Скрыть адреса почты"></button>' +
    '<button class="ic" id="add" title="Добавить аккаунт">' +
      '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" ' +
      'stroke-linecap="round"><path d="M8 3.5v9M3.5 8h9"/></svg>' +
    '</button>' +
    '<button class="ic" id="refresh" title="Обновить квоты">' +
      '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" ' +
      'stroke-linecap="round" stroke-linejoin="round"><path d="M13.2 8a5.2 5.2 0 1 1-1.6-3.7"/>' +
      '<path d="M13.4 2.8v3.4h-3.4"/></svg>' +
    '</button>';

  var eyeBtn = head.querySelector('#eye');
  eyeBtn.innerHTML = hideEmails ? EYE_OFF : EYE_ON;
  eyeBtn.title = hideEmails ? 'Показать адреса почты' : 'Скрыть адреса почты';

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
  root.appendChild(style);
  root.appendChild(wrap);
  root.appendChild(tipEl);

  /* ---------- безопасное встраивание триггера в композер Antigravity + ResizeObserver + fallback ---------- */
  var dockRafId = 0;
  var posRafId = 0;
  var composerResizeObserver = null;
  var dockObserver = null;
  var lastTriggerHtml = '';

  function setTriggerHostLayout(isFallback) {
    var s = triggerHost.style;
    if (isFallback) {
      s.position = 'fixed';
      s.right = '16px';
      s.bottom = '16px';
      s.zIndex = '6400';
      s.display = 'inline-flex';
      s.alignItems = 'center';
      s.flex = '0 0 auto';
      s.margin = '0';
      s.maxWidth = 'calc(100vw - 32px)';
      s.minWidth = '';
    } else {
      s.position = 'static';
      s.right = '';
      s.bottom = '';
      s.zIndex = '2';
      s.display = 'inline-flex';
      s.alignItems = 'center';
      s.flex = '0 1 auto';
      s.margin = '0 0 0 4px';
      s.maxWidth = '100%';
      s.minWidth = '0';
    }
  }

  function findComposerDockTarget() {
    var footer = document.querySelector('.agy-composer-footer, [data-agent-composer-root]');
    var modelBtn = (footer && footer.querySelector('[data-testid="model-selector-trigger"]')) ||
      document.querySelector('[data-testid="model-selector-trigger"]');

    // Структурный поиск левого flex-контейнера футера (содержащего + и обёртку кнопки модели)
    if (modelBtn && modelBtn.offsetParent !== null) {
      if (!footer) {
        footer = modelBtn.closest('.agy-composer-footer, [data-agent-composer-root]');
      }
      var composerEl = (footer && footer.closest('.surface-composer-card, [data-testid="agent-input-box"]')) ||
        modelBtn.closest('.surface-composer-card, [data-testid="agent-input-box"]') || footer;

      if (footer && footer.offsetParent !== null) {
        // Находим прямой дочерний контейнер футера, в котором сидит кнопка модели (div.flex.min-w-0.flex-1)
        var leftBlock = modelBtn;
        while (leftBlock && leftBlock.parentElement && leftBlock.parentElement !== footer) {
          leftBlock = leftBlock.parentElement;
        }
        if (leftBlock && leftBlock.parentElement === footer) {
          var lcs = getComputedStyle(leftBlock);
          if (lcs.display && lcs.display.indexOf('flex') >= 0 && lcs.flexDirection !== 'column') {
            return {
              parent: leftBlock,
              composerEl: composerEl || footer,
              footerEl: footer,
              modelBtn: modelBtn,
            };
          }
        }
      }
    }

    // Резервный структурный поиск без привязки к data-testid кнопки модели
    if (footer && footer.offsetParent !== null) {
      var firstChild = footer.firstElementChild;
      if (firstChild && firstChild !== triggerHost) {
        var fcs = getComputedStyle(firstChild);
        if (fcs.display && fcs.display.indexOf('flex') >= 0 && fcs.flexDirection !== 'column') {
          var cEl = footer.closest('.surface-composer-card, [data-testid="agent-input-box"]') || footer;
          return {
            parent: firstChild,
            composerEl: cEl,
            footerEl: footer,
            modelBtn: null,
          };
        }
      }
    }

    return null;
  }

  function computeTriggerTier() {
    if (!isDocked || !dockedComposerEl || !dockedComposerEl.isConnected) {
      var vw = window.innerWidth || 1024;
      return vw >= 680 ? 'wide' : (vw >= 500 ? 'mid' : 'narrow');
    }
    var cr = dockedComposerEl.getBoundingClientRect();
    var w = cr ? cr.width : 0;
    if (!w) return 'wide';
    var tier = w >= 680 ? 'wide' : (w >= 500 ? 'mid' : 'narrow');

    // Защита от переполнения левого блока футера: никогда не сжимаем кнопку модели и не налезаем на Turbo/микрофон
    try {
      var parentEl = triggerHost.parentNode;
      if (parentEl && parentEl.getBoundingClientRect) {
        var parentW = parentEl.getBoundingClientRect().width || 0;
        var otherW = 0;
        var kids = parentEl.children;
        for (var i = 0; i < kids.length; i++) {
          if (kids[i] === triggerHost) continue;
          var kr = kids[i].getBoundingClientRect();
          if (kr.width > 0) otherW += kr.width;
        }
        var avail = parentW - otherW - 10;
        if (parentW > 0) {
          if (tier === 'wide' && avail < 250) tier = 'mid';
          if (tier === 'mid' && avail < 145) tier = 'narrow';
        }
      }
    } catch (e) { /* ignore */ }
    return tier;
  }

  function observeComposerSize(el) {
    if (dockedComposerEl === el && composerResizeObserver) return;
    if (composerResizeObserver) {
      try { composerResizeObserver.disconnect(); } catch (e) { /* ignore */ }
      composerResizeObserver = null;
    }
    dockedComposerEl = el || null;
    if (dockedComposerEl && typeof ResizeObserver === 'function') {
      try {
        composerResizeObserver = new ResizeObserver(function () {
          var nextTier = computeTriggerTier();
          if (nextTier !== triggerTier) {
            triggerTier = nextTier;
            renderTrigger();
          }
          if (menuOpen) schedulePositionPopover();
        });
        composerResizeObserver.observe(dockedComposerEl);
      } catch (e) { /* ignore */ }
    }
  }

  function positionPopover() {
    if (!menuOpen) return;
    var anchorRect = triggerBtn.getBoundingClientRect();
    if (!anchorRect || (anchorRect.width === 0 && anchorRect.height === 0)) {
      anchorRect = triggerHost.getBoundingClientRect();
    }
    if (!anchorRect || (anchorRect.width === 0 && anchorRect.height === 0)) return;

    var margin = 12;
    var gap = 8;
    var vw = window.innerWidth || 1024;
    var vh = window.innerHeight || 768;
    var pw = card.offsetWidth || Math.min(468, vw - margin * 2);
    var ph = card.offsetHeight || 280;

    // В docked-режиме выравниваем по левому краю триггера (как родное меню Model),
    // в fallback (правый нижний угол) — по правому краю с clamp внутри viewport
    var left = isDocked ? anchorRect.left : (anchorRect.right - pw);
    left = Math.max(margin, Math.min(vw - pw - margin, left));
    wrap.style.left = Math.round(left) + 'px';

    var spaceAbove = anchorRect.top - gap - margin;
    var spaceBelow = vh - anchorRect.bottom - gap - margin;
    var openBelow = spaceAbove < 210 && spaceBelow > spaceAbove;

    wrap.classList.toggle('below', openBelow);
    if (openBelow) {
      wrap.style.bottom = 'auto';
      wrap.style.top = Math.round(Math.min(vh - margin - Math.min(ph, spaceBelow), anchorRect.bottom + gap)) + 'px';
      list.style.maxHeight = Math.max(140, Math.min(430, Math.floor(spaceBelow - 120))) + 'px';
    } else {
      wrap.style.top = 'auto';
      var bottomPx = Math.max(margin, Math.round(vh - anchorRect.top + gap));
      wrap.style.bottom = bottomPx + 'px';
      list.style.maxHeight = Math.max(140, Math.min(430, Math.floor(spaceAbove - 120))) + 'px';
    }
  }

  function schedulePositionPopover() {
    if (!menuOpen || posRafId) return;
    posRafId = requestAnimationFrame(function () {
      posRafId = 0;
      positionPopover();
    });
  }

  function ensureTriggerMounted() {
    // Убираем случайные дубликаты
    var dups = document.querySelectorAll('#' + TRIGGER_HOST_ID);
    for (var i = 0; i < dups.length; i++) {
      if (dups[i] !== triggerHost) dups[i].remove();
    }

    var target = findComposerDockTarget();
    if (target && target.parent && target.parent.isConnected) {
      // Строго appendChild в конец левого flex-контейнера: React не ломается на removeChild при обновлении соседей
      if (triggerHost.parentNode !== target.parent || target.parent.lastElementChild !== triggerHost) {
        target.parent.appendChild(triggerHost);
      }
      setTriggerHostLayout(false);
      if (!isDocked) {
        isDocked = true;
        triggerBtn.classList.remove('fallback');
      }
      observeComposerSize(target.composerEl);
    } else {
      var fbParent = document.body || document.documentElement;
      if (fbParent && triggerHost.parentNode !== fbParent) {
        fbParent.appendChild(triggerHost);
      }
      setTriggerHostLayout(true);
      isDocked = false;
      triggerBtn.classList.add('fallback');
      observeComposerSize(null);
    }

    applyTheme();
    var nextTier = computeTriggerTier();
    if (nextTier !== triggerTier) {
      triggerTier = nextTier;
      renderTrigger();
    }
    if (menuOpen) schedulePositionPopover();
  }

  function scheduleEnsureTriggerMounted() {
    if (dockRafId) return;
    dockRafId = requestAnimationFrame(function () {
      dockRafId = 0;
      ensureTriggerMounted();
    });
  }

  function setMenuOpen(next) {
    var open = !!next;
    if (menuOpen === open) {
      if (open) {
        applyTheme();
        schedulePositionPopover();
      }
      return;
    }
    menuOpen = open;
    wrap.classList.toggle('open', menuOpen);
    triggerBtn.classList.toggle('open', menuOpen);
    triggerBtn.setAttribute('aria-expanded', menuOpen ? 'true' : 'false');
    if (menuOpen) {
      applyTheme();
      menu.classList.remove('show');
      addMenu.classList.remove('show');
      render();
      positionPopover();
      requestAnimationFrame(positionPopover);
    } else {
      hideTooltip();
      menu.classList.remove('show');
      addMenu.classList.remove('show');
    }
  }

  function send(payload) {
    try {
      if (typeof window.__agSwitcherSend === 'function') window.__agSwitcherSend(JSON.stringify(payload));
    } catch (e) { /* noop */ }
  }

  var savePrefsTimer = null;

  function buildUiPrefsPayload() {
    return {
      pos: null,
      locked: false,
      collapsed: true,
      sortMode: sortMode,
      hideEmails: !!hideEmails,
      modelTab: modelTab,
    };
  }

  function persistUiPrefs(immediate) {
    var payload = buildUiPrefsPayload();
    try {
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
    if (p.sortMode && /^(fiveh|weekly|reset5h|resetweek)$/.test(p.sortMode)) sortMode = p.sortMode;
    hideEmails = !!p.hideEmails;
    modelTab = p.modelTab === 'claude' ? 'claude' : 'gemini';
    eyeBtn.innerHTML = hideEmails ? EYE_OFF : EYE_ON;
    eyeBtn.title = hideEmails ? 'Показать адреса почты' : 'Скрыть адреса почты';
  }

  function fmtPct(v) {
    if (v == null || isNaN(v)) return '—';
    var p = Math.max(0, Math.min(100, v * 100));
    if (p >= 99.95) return '100%';
    if (p <= 0.05) return '0%';
    var r = Math.min(99.9, Math.round(p * 10) / 10);
    return (Math.abs(r - Math.round(r)) < 1e-6 ? Math.round(r) : r.toFixed(1)) + '%';
  }

  function fmtPctDetail(v) {
    if (v == null || isNaN(v)) return '—';
    var p = Math.max(0, Math.min(100, v * 100));
    if (p >= 99.995) return '100%';
    if (p <= 0.005) return '0%';
    var r = Math.min(99.99, Math.round(p * 100) / 100);
    return (Math.abs(r - Math.round(r)) < 1e-6 ? Math.round(r) : r.toFixed(2).replace(/0$/, '')) + '%';
  }

  function fmtDeltaPct(d) {
    if (d == null || isNaN(d)) return '';
    var p = Math.abs(d * 100);
    var r = Math.round(p * 10) / 10;
    return '−' + (Math.abs(r - Math.round(r)) < 1e-6 ? Math.round(r) : r.toFixed(1)) + '%';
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
    var isTrial = !!a.isTrial;
    if (!name && !isCorporate(a) && !isTrial) return null;
    if (kind === 'team') {
      if (/standard|std/i.test(name)) return { text: isTrial ? 'Team Std · Trial' : 'Team Std', cls: isTrial ? 'trial' : 'teamstd', crown: false, full: isTrial ? 'Gemini Team Standard (Trial)' : 'Gemini Team Standard' };
      if (/premium/i.test(name)) return { text: isTrial ? 'Team Prem · Trial' : 'Team Premium', cls: isTrial ? 'trial' : 'prem', crown: !isTrial, full: isTrial ? 'Gemini Team Premium (Trial)' : 'Gemini Team Premium' };
      return { text: (name || 'Team') + (isTrial ? ' · Trial' : ''), cls: isTrial ? 'trial' : 'teamstd', crown: false, full: (name || 'Google Workspace') + (isTrial ? ' (Trial)' : '') };
    }
    if (kind === 'workspace_payg') {
      return { text: 'PAYG', cls: 'teamstd', crown: false, full: name || 'Workspace PAYG' };
    }
    if (kind === 'enterprise') {
      return { text: name || 'Enterprise', cls: 'prem', crown: true, full: name || 'Gemini Enterprise' };
    }
    if (isTrial) {
      var base = name || 'AI Pro';
      var restrictions = [];
      if (a.frontierAllowed === false) restrictions.push('без Neon/Carbon');
      if (a.thirdPartyAllowed === false) restrictions.push('без Claude');
      var fullDesc = 'Google ' + base + ' · Trial (пробный тариф)' + (restrictions.length ? ' — ' + restrictions.join(', ') : '');
      return { text: base + ' · Trial', cls: 'trial', crown: false, full: fullDesc };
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
    var a = data.account;
    var q = data.q;
    var v = q && q.pct != null ? q.pct : null;
    var pctStr = fmtPctDetail(v);
    var hasVal = v != null && !isNaN(v);
    var winName = data.winKey === 'weekly' ? 'Неделя'
      : (data.winKey === 'fiveh' ? '5 часов' : (data.label || 'Квота'));
    var left = q && q.reset ? timeLeft(q.reset) : '';
    var resetVal = left ? ('через ' + left) : 'нет данных';
    var footParts = [];
    if (a && a.isTrial) {
      footParts.push('Пробный тариф (Trial)');
    }
    var ld = a && a.limitDrop && !a.limitDrop.dismissedAt ? a.limitDrop : null;
    if (ld) {
      var dVal = data.winKey === 'weekly' ? ld.weeklyDelta : (data.winKey === 'fiveh' ? ld.fivehDelta : null);
      if (dVal != null && dVal < -0.0005) {
        footParts.push('Зафиксировано снижение: ' + fmtDeltaPct(dVal));
      }
    }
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
      '</div>' +
      (footParts.length ? ('<div class="tip-foot">' + escapeHtml(footParts.join(' · ')) + '</div>') : '');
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
    if (!anchor || !menuOpen) { hideTooltip(); return; }
    var idx = parseInt(anchor.getAttribute('data-tip-idx'), 10);
    var data = isFinite(idx) ? tipPayloads[idx] : null;
    if (!data) { hideTooltip(); return; }

    var alreadyVisible = tipEl.classList.contains('show');
    if (tipTimer) { clearTimeout(tipTimer); tipTimer = null; }
    tipAnchor = anchor;

    function reveal() {
      tipTimer = null;
      if (!tipAnchor || !tipAnchor.isConnected || !menuOpen) return;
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

  function renderLimitDropLine(a) {
    var ld = a && a.limitDrop;
    if (!ld || ld.dismissedAt) return '';
    var safeEmail = escapeHtml(a.email);
    var deltas = [];
    var tipLines = [];
    if (ld.fivehDelta != null && ld.fivehDelta < -0.0005) {
      deltas.push('5ч ' + fmtDeltaPct(ld.fivehDelta));
      tipLines.push('5ч: ' + fmtPctDetail(ld.fivehFrom) + ' → ' + fmtPctDetail(ld.fivehTo) + ' (' + fmtDeltaPct(ld.fivehDelta) + ')');
    }
    if (ld.weeklyDelta != null && ld.weeklyDelta < -0.0005) {
      deltas.push('нед ' + fmtDeltaPct(ld.weeklyDelta));
      tipLines.push('нед: ' + fmtPctDetail(ld.weeklyFrom) + ' → ' + fmtPctDetail(ld.weeklyTo) + ' (' + fmtDeltaPct(ld.weeklyDelta) + ')');
    }
    var lost = [];
    if (ld.lostFrontier) lost.push('нет Neon/Carbon');
    if (ld.lostThirdParty) lost.push('нет Claude');
    if (ld.lostFiveh) lost.push('нет 5ч окна');
    var head = ld.becameTrial
      ? ((deltas.length || lost.length) ? 'Trial · лимиты снижены' : 'Тариф Trial')
      : 'Лимиты снижены';
    var details = deltas.concat(lost);
    if (!details.length && ld.becameTrial) {
      details.push('модели активны, падения квоты нет');
    }
    var tip = tipLines.length ? tipLines.join(' | ') : (head + (details.length ? ': ' + details.join(', ') : ''));
    return '<div class="dropalert" title="' + escapeHtml(tip) + '">' +
      '<span class="wsdot" style="background:var(--agp-lim-dot)"></span>' +
      '<span class="dtext"><b>' + escapeHtml(head) + '</b>' +
        (details.length ? (' · ' + escapeHtml(details.join(', '))) : '') +
      '</span>' +
      '<button class="dx" data-dismiss-drop="' + safeEmail + '" title="Скрыть уведомление">×</button>' +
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
              (ex ? renderExhaustedLine(a) : '') +
              renderLimitDropLine(a);
          } else if (q.quota && q.quota.pct != null) {
            metersHtml = meter(q.quota.label || 'Квота', q.quota, { wide: true, account: a }) +
              (ex ? renderExhaustedLine(a) : '') +
              renderLimitDropLine(a);
          } else if (corp) {
            metersHtml = renderWorkspaceStatus(a) + renderLimitDropLine(a);
          } else {
            metersHtml = meter('5ч', q.fiveh, { account: a, winKey: 'fiveh' }) +
              meter('нед', q.weekly, { account: a, winKey: 'weekly' }) +
              (ex ? renderExhaustedLine(a) : '') +
              renderLimitDropLine(a);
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

    renderTrigger();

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
    if (menuOpen) schedulePositionPopover();
  }

  function shortAccountLabel(email) {
    if (!email) return '';
    var at = email.indexOf('@');
    return at > 0 ? email.slice(0, at) : email;
  }

  function triggerDotClass(act, actEx) {
    if (current.error || actEx) return 'lo';
    if (current.switching || current.pendingSwitch || current.warn || current.update || (act && act.authExpired)) return 'warn';
    if (!act) return '';
    var aq = quotaOf(act);
    var v = null;
    if (isCorporate(act) && act.estimated && modelTab !== 'claude' && aq.weekly && aq.weekly.pct != null) {
      v = aq.weekly.pct;
    } else if (hasTwoWindows(aq)) {
      v = (aq.fiveh && aq.fiveh.pct != null) ? aq.fiveh.pct : (aq.weekly && aq.weekly.pct != null ? aq.weekly.pct : null);
    } else if (aq.quota && aq.quota.pct != null) {
      v = aq.quota.pct;
    } else if (isCorporate(act)) {
      return 'ok';
    }
    if (v == null || isNaN(v)) return '';
    if (v >= 0.5) return 'ok';
    if (v >= 0.2) return 'mid';
    return 'lo';
  }

  function renderTrigger() {
    var act = (current.accounts || []).filter(function (a) { return a.email === current.active; })[0];
    var actEx = !!(act && isExhausted(act));
    var dotCls = triggerDotClass(act, actEx);
    var tier = triggerTier;
    var hasUpd = !!(current.update && current.update.version);

    triggerBtn.classList.toggle('narrow', tier === 'narrow');
    triggerBtn.classList.toggle('open', menuOpen);

    var bodyHtml = '';
    var titleText = 'Переключатель аккаунтов Antigravity';
    var updTag = hasUpd && tier !== 'narrow'
      ? '<span class="tupd" title="Доступно обновление v' + escapeHtml(current.update.version) + '">↑</span>'
      : '';

    if (current.switching) {
      bodyHtml = '<span class="tbusy">' + (tier === 'narrow' ? '…' : 'Переключаю…') + '</span>';
      titleText = 'Переключаю на ' + (hideEmails ? 'аккаунт' : current.switching);
    } else if (current.error && !act) {
      bodyHtml = '<span class="tlim">Ошибка</span>';
      titleText = current.error;
    } else if (act) {
      var aq = quotaOf(act);
      var corp = isCorporate(act);
      var bInfo = planBadgeInfo(act);
      var planLbl = bInfo ? bInfo.text : 'Workspace';
      var mPrefix = modelTab === 'claude' ? 'Claude · ' : '';

      if (actEx) {
        var exLeft = timeLeft(act.exhaustedUntil);
        titleText = (hideEmails ? 'Аккаунт' : act.email) + ' · Лимит 429' + (exLeft ? ' · сброс через ' + exLeft : '');
        if (tier === 'wide') {
          var exWho = hideEmails ? '' : (corp ? act.email : shortAccountLabel(act.email));
          bodyHtml = (exWho ? '<span class="tmain">' + escapeHtml(exWho) + '</span><span class="tsep">·</span>' : '') +
            '<span class="tlim">Лимит 429</span>';
        } else if (tier === 'mid') {
          bodyHtml = '<span class="tlim">Лимит 429</span>';
        } else {
          bodyHtml = '<span class="tlim">429</span>';
        }
      } else if (act.authExpired) {
        titleText = (hideEmails ? 'Аккаунт' : act.email) + ' · Нужен повторный вход';
        var aeWho = hideEmails ? '' : shortAccountLabel(act.email);
        if (tier === 'wide' && aeWho) {
          bodyHtml = '<span class="tmain">' + escapeHtml(aeWho) + '</span><span class="tsep">·</span><span class="twarn">Нужен вход</span>';
        } else if (tier === 'narrow') {
          bodyHtml = '<span class="twarn">Вход</span>';
        } else {
          bodyHtml = '<span class="twarn">Нужен вход</span>';
        }
      } else if (current.pendingSwitch) {
        titleText = 'Ожидает автопереключение на ' + (hideEmails ? 'другой аккаунт' : current.pendingSwitch);
        bodyHtml = '<span class="twarn">' + (tier === 'narrow' ? '⏳' : '⏳ Смена') + '</span>';
      } else if (current.error) {
        titleText = current.error;
        bodyHtml = '<span class="tlim">' + (tier === 'narrow' ? '!' : 'Ошибка') + '</span>';
      } else if (corp && modelTab === 'claude' && !hasTwoWindows(aq) && act.thirdPartyAllowed === false) {
        titleText = (hideEmails ? planLbl : act.email) + ' · Claude требует PAYG';
        if (tier === 'wide') {
          bodyHtml = '<span class="tmain">' + escapeHtml(planLbl) + '</span><span class="tsep">·</span><span class="tsub">Claude PAYG</span>';
        } else if (tier === 'mid') {
          bodyHtml = '<span class="tsub">Claude PAYG</span>';
        } else {
          bodyHtml = '<span class="tsub">PAYG</span>';
        }
      } else if (corp && act.estimated && modelTab !== 'claude' && aq.weekly && aq.weekly.pct != null) {
        var estStr = fmtEstPct(aq.weekly.pct, false);
        titleText = (hideEmails ? planLbl : (act.email + ' (' + planLbl + ')')) + ' · остаток недели ' + estStr;
        if (tier === 'wide') {
          bodyHtml = (!hideEmails ? '<span class="tmain">' + escapeHtml(act.email) + '</span><span class="tsep">·</span>' : '') +
            '<span class="tsub">' + escapeHtml(planLbl + ' · ' + estStr) + '</span>';
        } else if (tier === 'mid') {
          bodyHtml = '<span class="tmain">' + escapeHtml(planLbl) + '</span><span class="tsep">·</span><span class="tsub">' + escapeHtml(estStr) + '</span>';
        } else {
          bodyHtml = '<span class="tsub">' + escapeHtml(estStr) + '</span>';
        }
      } else if (corp && !hasTwoWindows(aq)) {
        var corpVal = (aq.quota && aq.quota.pct != null) ? fmtPct(aq.quota.pct) : 'доступен';
        titleText = (hideEmails ? planLbl : (act.email + ' (' + planLbl + ')')) + ' · ' + mPrefix + corpVal;
        if (tier === 'wide') {
          bodyHtml = (!hideEmails ? '<span class="tmain">' + escapeHtml(act.email) + '</span><span class="tsep">·</span>' : '') +
            '<span class="tsub">' + escapeHtml(mPrefix + planLbl + ' · ' + corpVal) + '</span>';
        } else if (tier === 'mid') {
          bodyHtml = '<span class="tmain">' + escapeHtml(planLbl) + '</span><span class="tsep">·</span><span class="tsub">' + escapeHtml(corpVal) + '</span>';
        } else {
          bodyHtml = '<span class="tsub">' + escapeHtml(aq.quota && aq.quota.pct != null ? corpVal : 'OK') + '</span>';
        }
      } else {
        var five = aq.fiveh && aq.fiveh.pct != null ? fmtPct(aq.fiveh.pct) : '—';
        var week = aq.weekly && aq.weekly.pct != null ? fmtPct(aq.weekly.pct) : '—';
        var sName = hideEmails ? '' : shortAccountLabel(act.email);
        titleText = (hideEmails ? 'Аккаунт Antigravity' : act.email) + ' · ' + mPrefix + '5ч ' + five + ' · нед ' + week;
        if (tier === 'wide') {
          bodyHtml = (sName ? '<span class="tmain">' + escapeHtml(sName) + '</span><span class="tsep">·</span>' : '') +
            '<span class="tsub">' + escapeHtml(mPrefix + '5ч ' + five + ' · нед ' + week) + '</span>';
        } else if (tier === 'mid') {
          bodyHtml = '<span class="tsub">' + escapeHtml(mPrefix + '5ч ' + five + ' · ' + week) + '</span>';
        } else {
          bodyHtml = '<span class="tsub">' + escapeHtml(five) + '</span>';
        }
      }
    } else {
      titleText = 'Нет активного аккаунта Antigravity';
      bodyHtml = '<span class="tsub">' + (tier === 'narrow' ? '—' : 'Аккаунты') + '</span>';
    }

    var nextHtml = '<span class="tdot' + (dotCls ? ' ' + dotCls : '') + '"></span>' + bodyHtml + updTag + TRIG_CHEV;
    if (nextHtml !== lastTriggerHtml) {
      triggerBtn.innerHTML = nextHtml;
      lastTriggerHtml = nextHtml;
    }
    triggerBtn.title = hasUpd ? (titleText + ' · Доступно обновление v' + current.update.version) : titleText;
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
    renderQuotaBar();
    if (menuOpen) schedulePositionPopover();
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
    }
    render();
    if (menuOpen) schedulePositionPopover();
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
    var dismissDropBtn = e.target.closest('[data-dismiss-drop]');
    if (dismissDropBtn) {
      send({ cmd: 'dismissLimitDrop', email: dismissDropBtn.getAttribute('data-dismiss-drop') });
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

  /* ---------- поведение открытия/закрытия нативного меню-поповера ---------- */
  triggerBtn.addEventListener('click', function (e) {
    e.preventDefault();
    e.stopPropagation();
    setMenuOpen(!menuOpen);
  });

  function isEventInsideSwitcher(e) {
    if (!e) return false;
    var path = typeof e.composedPath === 'function' ? e.composedPath() : [];
    for (var i = 0; i < path.length; i++) {
      if (path[i] === host || path[i] === triggerHost || path[i] === wrap || path[i] === triggerBtn || path[i] === tipEl) {
        return true;
      }
    }
    var t = e.target;
    return !!(t && (host.contains(t) || triggerHost.contains(t)));
  }

  function onDocOutsideMouseDown(e) {
    if (!menuOpen) return;
    if (isEventInsideSwitcher(e)) return;
    if (current && current.switching) return;
    setMenuOpen(false);
  }

  function onDocEscapeKeydown(e) {
    if (!e || e.key !== 'Escape' || !menuOpen) return;
    if (menu.classList.contains('show') || addMenu.classList.contains('show')) {
      menu.classList.remove('show');
      addMenu.classList.remove('show');
      e.stopPropagation();
      return;
    }
    if (current && current.switching) return;
    setMenuOpen(false);
  }

  function onWindowResizeOrScroll() {
    if (menuOpen) schedulePositionPopover();
    var nextTier = computeTriggerTier();
    if (nextTier !== triggerTier) {
      triggerTier = nextTier;
      renderTrigger();
    }
  }

  document.addEventListener('mousedown', onDocOutsideMouseDown, true);
  document.addEventListener('keydown', onDocEscapeKeydown, true);
  window.addEventListener('resize', onWindowResizeOrScroll);
  window.addEventListener('scroll', schedulePositionPopover, true);

  // MutationObserver с rAF-дебаунсом: возвращает триггер при смене чата / New Conversation / переключении вкладок
  try {
    dockObserver = new MutationObserver(function (mutations) {
      if (mutations && mutations.length) {
        var onlyOurs = true;
        for (var i = 0; i < mutations.length; i++) {
          var tgt = mutations[i] && mutations[i].target;
          if (!tgt || (!host.contains(tgt) && !triggerHost.contains(tgt))) {
            onlyOurs = false;
            break;
          }
        }
        if (onlyOurs) return;
      }
      scheduleEnsureTriggerMounted();
    });
    if (document.body) {
      dockObserver.observe(document.body, { childList: true, subtree: true });
    }
  } catch (e) { /* ignore */ }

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
    if (!e.target.closest('.meter[data-tip-idx]')) hideTooltip();
    if (!e.target.closest('#sortbtn') && !e.target.closest('.menu')) menu.classList.remove('show');
    if (!e.target.closest('#add') && !e.target.closest('.addmenu')) addMenu.classList.remove('show');
  });

  var activePromptFetches = 0;

  function hasStopButtonInDom() {
    try {
      var btns = document.body.querySelectorAll('button');
      for (var i = 0; i < btns.length; i++) {
        var b = btns[i];
        if (host.contains(b) || triggerHost.contains(b)) continue;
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
    refreshTheme: applyTheme,
    getDockState: function () {
      return {
        docked: !!isDocked,
        tier: triggerTier,
        menuOpen: !!menuOpen,
        themeMode: currentThemeLight ? 'light' : 'dark',
      };
    },
    destroy: function () {
      if (savePrefsTimer) {
        clearTimeout(savePrefsTimer);
        savePrefsTimer = null;
        send({ cmd: 'saveUiPrefs', prefs: buildUiPrefsPayload() });
      }
      if (dockRafId) { cancelAnimationFrame(dockRafId); dockRafId = 0; }
      if (posRafId) { cancelAnimationFrame(posRafId); posRafId = 0; }
      if (themeRafId) { cancelAnimationFrame(themeRafId); themeRafId = 0; }
      clearInterval(quotaTimer);
      clearInterval(promptCheckTimer);
      if (promptIdleTimer) clearTimeout(promptIdleTimer);
      hideTooltip();
      clearPending();
      document.removeEventListener('mousedown', onDocOutsideMouseDown, true);
      document.removeEventListener('keydown', onDocEscapeKeydown, true);
      window.removeEventListener('resize', onWindowResizeOrScroll);
      window.removeEventListener('scroll', schedulePositionPopover, true);
      window.removeEventListener('resize', hideTooltip);
      window.removeEventListener('blur', hideTooltip);
      if (themeObserver) { try { themeObserver.disconnect(); } catch (e) { /* ignore */ } themeObserver = null; }
      if (dockObserver) { try { dockObserver.disconnect(); } catch (e) { /* ignore */ } dockObserver = null; }
      if (composerResizeObserver) { try { composerResizeObserver.disconnect(); } catch (e) { /* ignore */ } composerResizeObserver = null; }
      window.__agSwitcherInstalled = false;
      window.__agSwitcher = null;
      triggerHost.remove();
      host.remove();
    }
  };

  ensureTriggerMounted();
  render();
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
  window.__agSwitcherTrialDetected = function (text) {
    send({ cmd: 'trialDetected', text: text || '' });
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
    var lastTrialDomAt = 0;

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
      '#' + HOST_ID, '#' + TRIGGER_HOST_ID,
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
          if (!el || host.contains(el) || triggerHost.contains(el)) continue;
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

    /** Перехватывает уведомление Antigravity о смене тарифа на Google AI Pro · Trial. */
    function scanTrialNotification() {
      try {
        if (!document.body) return;
        var now = Date.now();
        if (now - lastTrialDomAt < 60000) return;
        var nodes = document.body.querySelectorAll('[role="dialog"], [role="alertdialog"], [role="alert"], [role="status"], [class*="toast" i], [class*="banner" i], [class*="notice" i]');
        for (var i = 0; i < nodes.length && i < 40; i++) {
          var el = nodes[i];
          if (!el || host.contains(el) || triggerHost.contains(el)) continue;
          if (el.offsetParent === null) continue;
          var t = (el.innerText || '').trim();
          if (!t || t.length > 600) continue;
          var hasTrialPlan = /(?:google\s+ai\s+pro|ai\s+pro)\s*[·•\-–—]?\s*trial/i.test(t);
          var hasPlanContext = /(?:тариф|модели и квота|new plan|reflect your new plan|you are now on)/i.test(t);
          if (hasTrialPlan && hasPlanContext) {
            lastTrialDomAt = now;
            if (typeof window.__agSwitcherTrialDetected === 'function') {
              window.__agSwitcherTrialDetected(t.slice(0, 200));
            }
            return;
          }
        }
      } catch (e) { /* ignore */ }
    }

    function scanPageText() {
      try {
        scanTrialNotification();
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
          if (!tgt) { onlyHost = false; break; }
          var isOurHost = (tgt.id === HOST_ID || tgt.id === TRIGGER_HOST_ID || (tgt.closest && tgt.closest('#' + HOST_ID + ', #' + TRIGGER_HOST_ID)));
          if (!isOurHost) { onlyHost = false; break; }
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
