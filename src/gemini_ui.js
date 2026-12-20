/* Gemini Desktop account switcher panel (инжектируется в окно gemini.google.com).
 * - Визуально и функционально 1 в 1 с Antigravity Switcher:
 *   настоящие 5ч и недельные квоты (getUsageInfo из /u/N/usage), точные % и время до сброса
 * - Бесшовное переключение аккаунтов /u/0/, /u/1/, ...
 * - Отложенное автопереключение при активной генерации (promptBusy)
 * - Переключаемый перенос выбранного чата через контекст-промпт + локальный архив
 */
(function () {
  var mountParent = document.body || document.documentElement;
  if (!mountParent) return;

  function isSupportedGeminiHost(hostname) {
    var h = String(hostname || '').trim().toLowerCase();
    return h === 'gemini.google.com' || h === 'business.gemini.google' || /\.gemini\.google$/i.test(h);
  }
  function isExcludedGeminiPath(pathname) {
    var p = String(pathname || '/');
    return /^\/(?:u\/\d+\/|a\/[^/]+\/)?mini(?:\/|$)/i.test(p);
  }
  if (!isSupportedGeminiHost(location.hostname) || isExcludedGeminiPath(location.pathname)) return;

  var HOST_ID = 'gem-switcher-host';
  var TRIGGER_HOST_ID = 'gem-switcher-trigger-host';
  var existingHost = document.getElementById(HOST_ID);
  var existingTrigger = document.getElementById(TRIGGER_HOST_ID);
  if (
    window.__gemSwitcherInstalled &&
    window.__gemSwitcher &&
    existingHost &&
    mountParent.contains(existingHost) &&
    existingHost.shadowRoot &&
    existingTrigger &&
    existingTrigger.shadowRoot
  ) {
    return;
  }

  // Если предыдущий экземпляр остался в памяти после перестройки DOM — чисто снимаем его слушатели и таймеры
  if (window.__gemSwitcher && typeof window.__gemSwitcher.destroy === 'function') {
    try { window.__gemSwitcher.destroy(); } catch (e) { /* ignore */ }
  }
  var old = document.getElementById(HOST_ID);
  if (old) old.remove();
  var oldTrig = document.getElementById(TRIGGER_HOST_ID);
  if (oldTrig) oldTrig.remove();

  /* ---------- поддержка Trusted Types + чистый DOM-фоллбэк без innerHTML ---------- */
  var ttPolicy = window.__gemSwitcherTTPolicy || null;
  var ttPolicyIsDefault = !!window.__gemSwitcherTTIsDefault;
  var forceDomFallback = !!window.__gemSwitcherForceDom;
  if (!ttPolicy && !forceDomFallback && window.trustedTypes) {
    if (typeof window.trustedTypes.createPolicy === 'function') {
      try {
        ttPolicy = window.trustedTypes.createPolicy('gem-switcher-ui', {
          createHTML: function (s) { return String(s); },
        });
        ttPolicyIsDefault = false;
        window.__gemSwitcherTTPolicy = ttPolicy;
        window.__gemSwitcherTTIsDefault = false;
      } catch (e) { /* политика отклонена CSP allowlist */ }
    }
    if (!ttPolicy && window.trustedTypes.defaultPolicy && typeof window.trustedTypes.defaultPolicy.createHTML === 'function') {
      ttPolicy = window.trustedTypes.defaultPolicy;
      ttPolicyIsDefault = true;
      window.__gemSwitcherTTPolicy = ttPolicy;
      window.__gemSwitcherTTIsDefault = true;
    }
  }

  var SVG_NS = 'http://www.w3.org/2000/svg';
  var SVG_TAGS = {
    svg: 1, path: 1, circle: 1, rect: 1, line: 1, polyline: 1, polygon: 1, g: 1,
    ellipse: 1, defs: 1, lineargradient: 1, stop: 1, use: 1,
  };
  var VOID_TAGS = { input: 1, br: 1, hr: 1, img: 1 };

  function decodeEntities(str) {
    return String(str || '')
      .replace(/&#x([0-9a-fA-F]+);/g, function (_, h) { return String.fromCharCode(parseInt(h, 16)); })
      .replace(/&#(\d+);/g, function (_, d) { return String.fromCharCode(parseInt(d, 10)); })
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&amp;/g, '&');
  }

  function renderHtmlViaDom(el, html) {
    while (el.firstChild) el.removeChild(el.firstChild);
    if (!html) return;
    var stack = [el];
    var tagStack = [''];
    var inSvg = 0;
    var re = /<!--[\s\S]*?-->|<\/([a-zA-Z0-9_-]+)\s*>|<([a-zA-Z0-9_-]+)((?:\s+[a-zA-Z0-9_:-]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*(\/?)>|([^<]+)|</g;
    var m;
    while ((m = re.exec(html)) !== null) {
      var parent = stack[stack.length - 1] || el;
      if (m[5] !== undefined) {
        parent.appendChild(document.createTextNode(decodeEntities(m[5])));
      } else if (m[0] === '<') {
        parent.appendChild(document.createTextNode('<'));
      } else if (m[1]) {
        var closeTag = m[1].toLowerCase();
        // Ищем совпадающий открытый тег сверху стека, чтобы не сносить лишних родителей
        var popIdx = -1;
        for (var si = tagStack.length - 1; si >= 1; si--) {
          if (tagStack[si] === closeTag) { popIdx = si; break; }
        }
        if (popIdx >= 1) {
          while (stack.length > popIdx) {
            var poppedTag = tagStack.pop();
            stack.pop();
            if (poppedTag === 'svg' && inSvg > 0) inSvg--;
          }
        }
      } else if (m[2]) {
        var rawTag = m[2];
        var tag = rawTag.toLowerCase();
        var attrsRaw = m[3] || '';
        var isSvgElem = tag === 'svg' || (inSvg > 0 && !!SVG_TAGS[tag]);
        var selfClose = !!m[4] || (!isSvgElem && !!VOID_TAGS[tag]);
        var node = isSvgElem ? document.createElementNS(SVG_NS, tag === 'lineargradient' ? 'linearGradient' : tag) : document.createElement(tag);
        var attrRe = /([a-zA-Z0-9_:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
        var am;
        while ((am = attrRe.exec(attrsRaw)) !== null) {
          var aName = am[1];
          var aVal = am[2] !== undefined ? am[2] : (am[3] !== undefined ? am[3] : (am[4] !== undefined ? am[4] : ''));
          aVal = decodeEntities(aVal);
          var aLow = aName.toLowerCase();
          if (aLow === 'checked' && tag === 'input') {
            node.checked = true;
            node.setAttribute('checked', '');
          } else if (aLow === 'disabled') {
            node.disabled = true;
            node.setAttribute('disabled', '');
          } else {
            try { node.setAttribute(aName, aVal); } catch (e) { /* ignore */ }
          }
        }
        parent.appendChild(node);
        if (!selfClose) {
          if (tag === 'svg') inSvg++;
          stack.push(node);
          tagStack.push(tag);
        }
      }
    }
  }

  function setHtml(el, html) {
    if (!el) return;
    var s = String(html == null ? '' : html);
    if (forceDomFallback) {
      renderHtmlViaDom(el, s);
      return;
    }
    if (ttPolicy) {
      try {
        el.innerHTML = ttPolicy.createHTML(s);
        // Если использовалась чужая defaultPolicy — проверяем, не вырезала ли она теги/SVG
        if (ttPolicyIsDefault && s.indexOf('<') >= 0) {
          var expectSvg = s.indexOf('<svg') >= 0;
          if (!el.firstChild || (expectSvg && !el.querySelector('svg'))) {
            forceDomFallback = true;
            window.__gemSwitcherForceDom = true;
            renderHtmlViaDom(el, s);
          }
        }
        return;
      } catch (e) { /* fallback below */ }
    }
    try {
      el.innerHTML = s;
    } catch (e) {
      forceDomFallback = true;
      window.__gemSwitcherForceDom = true;
      renderHtmlViaDom(el, s);
    }
  }

  /* ---------- два Shadow host: top-level поповер + встроенный в композер триггер ---------- */
  var host = document.createElement('div');
  host.id = HOST_ID;
  host.style.cssText = 'position:fixed;left:0;top:0;width:0;height:0;z-index:2147483640;pointer-events:none;visibility:hidden;';
  mountParent.appendChild(host);
  var root = host.attachShadow({ mode: 'open' });

  var triggerHost = document.createElement('div');
  triggerHost.id = TRIGGER_HOST_ID;
  triggerHost.style.cssText = 'display:inline-flex;align-items:center;flex:0 0 auto;position:static;margin:0 4px 0 0;z-index:2;';
  var triggerRoot = triggerHost.attachShadow({ mode: 'open' });

  /* ---------- персистентность geminiUi в config.json ---------- */
  var LS_SORT = 'gemp-sort';
  var LS_HIDE = 'gemp-hide';

  var daemonInitUi = (window.__gemSwitcherInitUi && typeof window.__gemSwitcherInitUi === 'object')
    ? window.__gemSwitcherInitUi
    : null;
  var uiPrefsHydrated = !!daemonInitUi;
  var needsMigratePush = false;

  // Встроенное меню всегда стартует закрытым, как родное меню выбора моделей Gemini
  var menuOpen = false;
  var isDocked = false;
  var triggerTier = 'wide'; // 'wide' (>=620) | 'mid' (460..619) | 'narrow' (<460)
  var dockedComposerEl = null;

  var sortMode = (daemonInitUi && daemonInitUi.sortMode && /^(fiveh|weekly|reset5h|resetweek)$/.test(daemonInitUi.sortMode))
    ? daemonInitUi.sortMode
    : (localStorage.getItem(LS_SORT) || 'fiveh');
  if (!/^(fiveh|weekly|reset5h|resetweek)$/.test(sortMode)) sortMode = 'fiveh';
  var hideEmails = daemonInitUi ? !!daemonInitUi.hideEmails : (localStorage.getItem(LS_HIDE) === '1');
  var initHandoffDrawer = !!(daemonInitUi && daemonInitUi.handoff && daemonInitUi.handoff.drawerOpen);

  // Одноразовая автомиграция sortMode / hideEmails из localStorage, если geminiUi в config.json ещё дефолтный
  if (daemonInitUi && sortMode === 'fiveh' && !hideEmails && !initHandoffDrawer) {
    var lsSort = localStorage.getItem(LS_SORT) || '';
    var lsHide = localStorage.getItem(LS_HIDE) === '1';
    if ((lsSort && lsSort !== 'fiveh' && /^(fiveh|weekly|reset5h|resetweek)$/.test(lsSort)) || lsHide) {
      if (lsSort && /^(fiveh|weekly|reset5h|resetweek)$/.test(lsSort)) sortMode = lsSort;
      if (lsHide) hideEmails = true;
      needsMigratePush = true;
    }
  }

  /* ---------- адаптация под нативную тему Gemini (Material 3 Dark + Light) ---------- */
  var currentDarkTheme = true;

  function isDarkPage() {
    try {
      var body = document.body;
      var html = document.documentElement;
      if (body && body.classList) {
        if (body.classList.contains('dark-theme')) return true;
        if (body.classList.contains('light-theme')) return false;
      }
      if (html && html.classList) {
        if (html.classList.contains('dark-theme')) return true;
        if (html.classList.contains('light-theme')) return false;
      }
      var targetEl = body || html;
      if (!targetEl) return true;
      var bg = getComputedStyle(targetEl).backgroundColor || '';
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
    currentDarkTheme = dark;
    var font = '"Google Sans Flex", "Google Sans Text", "Google Sans", "Segoe UI", system-ui, -apple-system, Roboto, sans-serif';
    var vars = dark ? {
      '--agp-bg': '#18191a',
      '--agp-card': '#1e1f20',
      '--agp-elev': '#282a2c',
      '--agp-fg': '#e3e3e3',
      '--agp-fg-soft': '#c4c7c5',
      '--agp-muted': 'rgba(227,227,227,.60)',
      '--agp-border': 'rgba(255,255,255,.08)',
      '--agp-divider': '#333537',
      '--agp-primary': '#a8c7fa',
      '--agp-primary-bg': 'rgba(168,199,250,.14)',
      '--agp-primary-bd': 'rgba(168,199,250,.38)',
      '--agp-hover': '#282a2c',
      '--agp-soft': 'rgba(255,255,255,.07)',
      '--agp-track': 'rgba(255,255,255,.11)',
      '--agp-shadow': '0 8px 28px rgba(0,0,0,.48), 0 2px 8px rgba(0,0,0,.28)',
      '--agp-menu-shadow': '0 10px 28px rgba(0,0,0,.55)',
      '--agp-trig-hover': 'rgba(255,255,255,.08)',
      '--agp-trig-active': 'rgba(196,199,197,.14)',
      '--agp-trig-fg': '#e3e3e3',
      '--agp-trig-muted': 'rgba(255,255,255,.58)',
      '--agp-trig-chev': '#c4c7c5',
      '--agp-trig-fb-bg': '#1e1f20',
      '--agp-trig-fb-bd': 'rgba(255,255,255,.12)',
      '--agp-trig-fb-sh': '0 6px 20px rgba(0,0,0,.42)',
      '--agp-pro-fg': '#fcd34d',
      '--agp-pro-bg': 'rgba(245,158,11,.15)',
      '--agp-pro-bd': 'rgba(251,191,36,.34)',
      '--agp-ultra-fg': '#f1fa8c',
      '--agp-ultra-bg': 'rgba(241,250,140,.14)',
      '--agp-ultra-bd': 'rgba(241,250,140,.34)',
      '--agp-ws-fg': '#67e8f9',
      '--agp-ws-bg': 'rgba(6,182,212,.13)',
      '--agp-ws-bd': 'rgba(34,211,238,.30)',
      '--agp-ent-fg': '#a5b4fc',
      '--agp-ent-bg': 'linear-gradient(135deg,rgba(99,102,241,.20),rgba(56,189,248,.16))',
      '--agp-ent-bd': 'rgba(129,140,248,.38)',
      '--agp-lim-fg': '#fda4af',
      '--agp-lim-bg': 'rgba(244,63,94,.12)',
      '--agp-lim-bd': 'rgba(251,113,133,.32)',
      '--agp-warn-fg': '#facc15',
      '--agp-warn-bg': 'rgba(250,204,21,.12)',
      '--agp-warn-bd': 'rgba(250,204,21,.30)',
      '--agp-chk-bd': 'rgba(227,227,227,.38)',
      '--agp-chk-mark': '#0b192c',
      '--agp-font': font,
    } : {
      '--agp-bg': '#ffffff',
      '--agp-card': '#f0f4f9',
      '--agp-elev': '#ffffff',
      '--agp-fg': '#1f1f1f',
      '--agp-fg-soft': '#444746',
      '--agp-muted': 'rgba(31,31,31,.62)',
      '--agp-border': 'rgba(0,0,0,.10)',
      '--agp-divider': '#dde3ea',
      '--agp-primary': '#0b57d0',
      '--agp-primary-bg': 'rgba(11,87,208,.10)',
      '--agp-primary-bd': 'rgba(11,87,208,.32)',
      '--agp-hover': 'rgba(31,31,31,.06)',
      '--agp-soft': 'rgba(31,31,31,.06)',
      '--agp-track': 'rgba(31,31,31,.11)',
      '--agp-shadow': '0 8px 28px rgba(0,0,0,.16), 0 2px 8px rgba(0,0,0,.08)',
      '--agp-menu-shadow': '0 8px 24px rgba(0,0,0,.16)',
      '--agp-trig-hover': 'rgba(0,0,0,.06)',
      '--agp-trig-active': 'rgba(0,0,0,.10)',
      '--agp-trig-fg': '#1f1f1f',
      '--agp-trig-muted': 'rgba(31,31,31,.62)',
      '--agp-trig-chev': '#444746',
      '--agp-trig-fb-bg': '#f0f4f9',
      '--agp-trig-fb-bd': 'rgba(0,0,0,.12)',
      '--agp-trig-fb-sh': '0 4px 16px rgba(0,0,0,.14)',
      '--agp-pro-fg': '#92400e',
      '--agp-pro-bg': 'rgba(245,158,11,.15)',
      '--agp-pro-bd': 'rgba(217,119,6,.36)',
      '--agp-ultra-fg': '#6d28d9',
      '--agp-ultra-bg': 'rgba(139,92,246,.12)',
      '--agp-ultra-bd': 'rgba(124,58,237,.32)',
      '--agp-ws-fg': '#0e7490',
      '--agp-ws-bg': 'rgba(6,182,212,.12)',
      '--agp-ws-bd': 'rgba(8,145,178,.32)',
      '--agp-ent-fg': '#3730a3',
      '--agp-ent-bg': 'linear-gradient(135deg,rgba(99,102,241,.14),rgba(56,189,248,.12))',
      '--agp-ent-bd': 'rgba(79,70,229,.32)',
      '--agp-lim-fg': '#be123c',
      '--agp-lim-bg': 'rgba(244,63,94,.10)',
      '--agp-lim-bd': 'rgba(225,29,72,.30)',
      '--agp-warn-fg': '#a16207',
      '--agp-warn-bg': 'rgba(234,179,8,.14)',
      '--agp-warn-bd': 'rgba(202,138,4,.34)',
      '--agp-chk-bd': 'rgba(31,31,31,.36)',
      '--agp-chk-mark': '#ffffff',
      '--agp-font': font,
    };
    var keys = Object.keys(vars);
    for (var i = 0; i < keys.length; i++) {
      host.style.setProperty(keys[i], vars[keys[i]]);
      triggerHost.style.setProperty(keys[i], vars[keys[i]]);
    }
    host.setAttribute('data-theme', dark ? 'dark' : 'light');
    triggerHost.setAttribute('data-theme', dark ? 'dark' : 'light');
  }
  applyTheme();
  var themeObserver = null;
  try {
    themeObserver = new MutationObserver(applyTheme);
    if (document.documentElement) themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style'] });
    if (document.body) themeObserver.observe(document.body, { attributes: true, attributeFilter: ['class', 'style'] });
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
  var handoffDrawerOpen = initHandoffDrawer;
  var chatPickerTab = 'sidebar';
  var selectedChat = null;
  var prevActiveForSelection = '';
  var savePrefsTimer = null;
  var aiBriefInFlight = false;
  var historyLoadingInFlight = false;

  // Heartbeat / защита от «зомби-оверлея» с защитой от троттлинга свёрнутых окон
  var HEARTBEAT_INTERVAL_MS = 4000;
  var HEARTBEAT_TIMEOUT_MS = 12000;
  var HEARTBEAT_WAKE_GRACE_MS = 5000;
  var lastDaemonPongAt = Date.now();
  var lastHeartbeatTickAt = Date.now();
  var heartbeatGraceUntil = 0;
  var daemonAlive = true;

  // Кэш HTML для устранения ненужных перерисовок DOM каждые 5с
  var lastHpanelHtml = '';
  var lastListHtml = '';
  var lastNoteKey = '';
  var lastPillHtml = '';

  var EYE_ON =
    '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" ' +
    'stroke-linecap="round" stroke-linejoin="round"><path d="M1.5 8s2.4-4.2 6.5-4.2S14.5 8 14.5 8s-2.4 4.2-6.5 4.2S1.5 8 1.5 8Z"/>' +
    '<circle cx="8" cy="8" r="1.8"/></svg>';
  var EYE_OFF =
    '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.4" ' +
    'stroke-linecap="round" stroke-linejoin="round"><path d="M1.5 8s2.4-4.2 6.5-4.2S14.5 8 14.5 8s-2.4 4.2-6.5 4.2S1.5 8 1.5 8Z"/>' +
    '<circle cx="8" cy="8" r="1.8"/><path d="m2.6 13.4 10.8-10.8"/></svg>';
  var TRIG_CHEV =
    '<svg class="tchev" viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.6" ' +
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

  /* ---------- стили inline-триггера 1-в-1 с кнопкой выбора модели Gemini ---------- */
  var triggerStyle = document.createElement('style');
  triggerStyle.textContent = [
    ':host{all:initial;display:inline-flex;align-items:center;font-family:var(--agp-font);-webkit-font-smoothing:antialiased}',
    '*{box-sizing:border-box;font-family:var(--agp-font)}',
    '.trig{position:relative;display:inline-flex;align-items:center;gap:6px;height:40px;padding:0 10px 0 12px;',
    ' border:0;border-radius:9999px;background:transparent;color:var(--agp-trig-fg);',
    ' font-size:13.5px;font-weight:500;line-height:20px;letter-spacing:0;cursor:pointer;',
    ' user-select:none;white-space:nowrap;max-width:100%;',
    ' transition:background-color .15s cubic-bezier(.2,0,0,1),color .15s ease,box-shadow .15s ease}',
    '.trig:hover{background:var(--agp-trig-hover)}',
    '.trig.open,.trig:active{background:var(--agp-trig-active)}',
    '.trig:focus-visible{outline:2px solid var(--agp-primary);outline-offset:-2px}',
    '.trig.narrow{padding:0 8px 0 9px;gap:4px;font-size:13px}',
    '.trig.fallback{height:36px;padding:0 11px 0 12px;background:var(--agp-trig-fb-bg);',
    ' border:1px solid var(--agp-trig-fb-bd);box-shadow:var(--agp-trig-fb-sh)}',
    '.trig.fallback:hover{background:var(--agp-hover)}',
    '.trig.fallback.open{border-color:var(--agp-primary-bd)}',
    '.tdot{width:6px;height:6px;border-radius:50%;flex:0 0 auto;background:#9a9b9c;transition:background-color .2s ease}',
    '.tdot.ok{background:#34d399}',
    '.tdot.mid{background:#fbbf24}',
    '.tdot.lo{background:#fb7185;box-shadow:0 0 6px rgba(244,63,94,.45)}',
    '.tdot.warn{background:#fbbf24}',
    '.tmain{color:var(--agp-trig-fg);font-weight:500;max-width:98px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
    '.tsub{color:var(--agp-trig-muted);font-weight:400;font-variant-numeric:tabular-nums;white-space:nowrap}',
    '.tsep{color:var(--agp-trig-muted);opacity:.65;margin:0 1px}',
    '.tlim{color:var(--agp-lim-fg);font-weight:600;white-space:nowrap}',
    '.tbusy{color:var(--agp-primary);font-weight:500;font-variant-numeric:tabular-nums;white-space:nowrap}',
    '.twarn{color:var(--agp-warn-fg);font-weight:500;white-space:nowrap}',
    '.tchev{color:var(--agp-trig-chev);flex:0 0 auto;margin-left:-1px;transition:transform .16s cubic-bezier(.2,0,0,1)}',
    '.trig.open .tchev{transform:rotate(180deg)}',
  ].join('');

  var triggerBtn = document.createElement('button');
  triggerBtn.type = 'button';
  triggerBtn.className = 'trig';
  triggerBtn.setAttribute('aria-haspopup', 'menu');
  triggerBtn.setAttribute('aria-expanded', 'false');
  triggerRoot.appendChild(triggerStyle);
  triggerRoot.appendChild(triggerBtn);

  /* ---------- стили выпадающего меню-поповера в стиле Material 3 / Gemini ---------- */
  var style = document.createElement('style');
  style.textContent = [
    ':host{all:initial;font-family:var(--agp-font);-webkit-font-smoothing:antialiased}',
    '*{box-sizing:border-box;font-family:var(--agp-font)}',
    '.wrap{position:fixed;left:0;bottom:0;pointer-events:none;opacity:0;visibility:hidden;',
    ' transform:translateY(4px);transform-origin:bottom right;',
    ' transition:opacity 140ms cubic-bezier(.2,0,0,1),transform 140ms cubic-bezier(.2,0,0,1),visibility 140ms;',
    ' z-index:2147483640}',
    '.wrap.open{pointer-events:auto;opacity:1;visibility:visible;transform:translateY(0)}',
    '.wrap.below{transform-origin:top right;transform:translateY(-4px)}',
    '.wrap.below.open{transform:translateY(0)}',
    '.card{position:relative;width:min(468px,calc(100vw - 24px));background:var(--agp-card);',
    ' border:1px solid var(--agp-border);border-radius:16px;box-shadow:var(--agp-shadow);',
    ' overflow:hidden;color:var(--agp-fg)}',
    '.head{display:flex;align-items:center;gap:4px;height:40px;padding:0 10px 0 14px;',
    ' border-bottom:1px solid var(--agp-divider);user-select:none}',
    '.ic.on,.sortbtn.on{color:var(--agp-primary);background:var(--agp-primary-bg);border-color:var(--agp-primary-bd)}',
    '.title{font-size:11.5px;font-weight:600;letter-spacing:.02em;color:var(--agp-fg-soft)}',
    '.spacer{flex:1}',
    '.sortbtn{display:inline-flex;align-items:center;gap:3px;height:26px;padding:0 9px;border-radius:999px;',
    ' border:1px solid var(--agp-border);background:transparent;color:var(--agp-muted);font-size:11px;font-weight:500;',
    ' cursor:pointer;transition:background-color .14s ease,color .14s ease,border-color .14s ease}',
    '.sortbtn:hover{color:var(--agp-fg);background:var(--agp-hover)}',
    '.ic{width:28px;height:28px;border:0;border-radius:999px;background:transparent;color:var(--agp-muted);',
    ' font-size:13px;line-height:1;cursor:pointer;display:inline-flex;align-items:center;justify-content:center;',
    ' transition:background-color .14s ease,color .14s ease}',
    '.ic:hover{background:var(--agp-hover);color:var(--agp-fg)}',
    /* Панель настроек переноса и выбора чата */
    '.hpanel{display:none;padding:10px 14px;border-bottom:1px solid var(--agp-divider);',
    ' background:var(--agp-bg);font-size:11.5px;color:var(--agp-fg)}',
    '.hpanel.show{display:block}',
    '.hrow{display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:8px}',
    '.hrow:last-child{margin-bottom:0}',
    '.hlabel{font-size:10.5px;color:var(--agp-muted);min-width:58px}',
    '.seg{display:inline-flex;border:1px solid var(--agp-border);border-radius:8px;overflow:hidden;background:var(--agp-card)}',
    '.seg button{border:0;background:transparent;color:var(--agp-muted);font-size:10.5px;padding:4px 9px;cursor:pointer;transition:background-color .12s ease,color .12s ease}',
    '.seg button:hover{color:var(--agp-fg);background:var(--agp-hover)}',
    '.seg button.on{background:var(--agp-primary-bg);color:var(--agp-primary);font-weight:600}',
    '.seg button:disabled{opacity:.38;cursor:not-allowed;pointer-events:auto}',
    '.chk{display:inline-flex;align-items:center;gap:6px;font-size:10.5px;color:var(--agp-muted);cursor:pointer;user-select:none;transition:color .12s ease}',
    '.chk:hover{color:var(--agp-fg)}',
    '.chk input[type="checkbox"]{appearance:none;-webkit-appearance:none;margin:0;width:14px;height:14px;flex:0 0 auto;position:relative;',
    ' border:1.5px solid var(--agp-chk-bd);border-radius:4px;background:transparent;cursor:pointer;',
    ' transition:background-color .14s ease,border-color .14s ease,box-shadow .14s ease}',
    '.chk:hover input[type="checkbox"]{border-color:var(--agp-primary)}',
    '.chk input[type="checkbox"]:focus-visible{outline:2px solid var(--agp-primary);outline-offset:1px}',
    '.chk input[type="checkbox"]:checked{background:var(--agp-primary);border-color:var(--agp-primary)}',
    '.chk input[type="checkbox"]::after{content:"";position:absolute;left:3.5px;top:1px;width:4px;height:7.5px;',
    ' border:solid var(--agp-chk-mark);border-width:0 1.8px 1.8px 0;transform:rotate(45deg) scale(0);opacity:0;',
    ' transition:transform .12s ease,opacity .12s ease}',
    '.chk input[type="checkbox"]:checked::after{transform:rotate(45deg) scale(1);opacity:1}',
    '.picker{margin-top:7px;border:1px solid var(--agp-border);border-radius:10px;overflow:hidden;background:var(--agp-elev)}',
    '.ptabs{display:flex;align-items:center;gap:4px;padding:5px 8px;border-bottom:1px solid var(--agp-divider)}',
    '.ptab{border:0;background:transparent;color:var(--agp-muted);font-size:10.5px;padding:3px 7px;border-radius:6px;cursor:pointer}',
    '.ptab.on{background:var(--agp-primary-bg);color:var(--agp-primary);font-weight:600}',
    '.pbtn{margin-left:auto;border:1px solid var(--agp-border);background:transparent;color:var(--agp-muted);',
    ' font-size:10.5px;padding:3px 8px;border-radius:999px;cursor:pointer;transition:background-color .12s ease,color .12s ease}',
    '.pbtn:hover{color:var(--agp-fg);background:var(--agp-hover)}',
    '.plist{max-height:132px;overflow-y:auto}',
    '.plist::-webkit-scrollbar{width:6px}',
    '.plist::-webkit-scrollbar-thumb{background:var(--agp-soft);border-radius:3px}',
    '.pitem{display:flex;align-items:center;gap:6px;padding:6px 10px;border-top:1px solid var(--agp-divider);cursor:pointer;transition:background-color .12s ease}',
    '.pitem:first-child{border-top:0}',
    '.pitem:hover{background:var(--agp-hover)}',
    '.pitem.sel{background:var(--agp-primary-bg)}',
    '.pitem .ptit{flex:1;min-width:0;font-size:11.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    '.pitem .pmeta{font-size:10px;color:var(--agp-muted);flex:0 0 auto}',
    '.pitem .pdel{border:0;background:transparent;color:var(--agp-muted);font-size:11px;cursor:pointer;padding:0 4px;border-radius:4px}',
    '.pitem .pdel:hover{color:#ef4444;background:var(--agp-lim-bg)}',
    /* Список аккаунтов в стиле Material 3 */
    '.list{max-height:min(52vh,410px);overflow-y:auto;overflow-x:hidden}',
    '.list::-webkit-scrollbar{width:6px}',
    '.list::-webkit-scrollbar-thumb{background:var(--agp-soft);border-radius:3px}',
    '.row{display:flex;gap:10px;padding:10px 14px 11px;border-top:1px solid var(--agp-divider);transition:background-color .12s ease}',
    '.row:first-child{border-top:0}',
    '.row:hover{background:var(--agp-hover)}',
    '.row.active{background:color-mix(in srgb, var(--agp-primary) 7%, transparent)}',
    '.row.active:hover{background:color-mix(in srgb, var(--agp-primary) 10%, transparent)}',
    '.ava{width:28px;height:28px;border-radius:50%;flex:0 0 auto;display:flex;align-items:center;',
    ' justify-content:center;font-size:11.5px;font-weight:600;background:var(--agp-soft);color:var(--agp-muted);margin-top:1px}',
    '.row.active .ava{background:var(--agp-primary-bg);color:var(--agp-primary)}',
    '.body{flex:1;min-width:0}',
    '.l1{display:flex;align-items:center;gap:6px;min-height:22px}',
    '.email{font-size:13px;font-weight:500;color:var(--agp-fg);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    '.tier{display:inline-flex;align-items:center;gap:3px;font-size:9.5px;font-weight:600;letter-spacing:.02em;padding:2px 7px;border-radius:999px;flex:0 0 auto;line-height:1.25;white-space:nowrap;',
    ' color:var(--agp-muted);background:var(--agp-soft);border:1px solid var(--agp-border)}',
    '.tier .picon{flex:0 0 auto;margin-left:-1px;opacity:.95}',
    '.tier.pro{color:var(--agp-pro-fg);border-color:var(--agp-pro-bd);background:var(--agp-pro-bg)}',
    '.tier.ultra{color:var(--agp-ultra-fg);border-color:var(--agp-ultra-bd);background:var(--agp-ultra-bg)}',
    '.tier.ws{color:var(--agp-ws-fg);border-color:var(--agp-ws-bd);background:var(--agp-ws-bg)}',
    '.tier.ent{color:var(--agp-ent-fg);border-color:var(--agp-ent-bd);background:var(--agp-ent-bg)}',
    '.connbar{display:none;align-items:center;gap:8px;padding:8px 14px;border-bottom:1px solid var(--agp-warn-bd);',
    ' background:var(--agp-warn-bg);color:var(--agp-warn-fg);font-size:11px;line-height:1.35}',
    '.connbar.show{display:flex}',
    '.wrap.disconnected .list,.wrap.disconnected .hpanel,.wrap.disconnected #add,.wrap.disconnected #refresh,.wrap.disconnected #handoffbtn,.wrap.disconnected #sortbtn,.wrap.disconnected #modAg,.wrap.disconnected #modGem{pointer-events:none;opacity:.48;user-select:none}',
    '.pbtn-group{display:inline-flex;align-items:center;gap:4px;margin-left:auto}',
    '.chip,.sw{margin-left:auto;flex:0 0 auto;font-size:11px;font-weight:500;padding:4px 11px;border-radius:999px;line-height:1.2}',
    '.chip{color:var(--agp-primary);border:1px solid var(--agp-primary-bd);background:var(--agp-primary-bg)}',
    '.warnchip{flex:0 0 auto;margin-left:6px;font-size:10px;padding:3px 8px;border-radius:999px;line-height:1.2;',
    ' color:var(--agp-lim-fg);border:1px solid var(--agp-lim-bd);background:var(--agp-lim-bg)}',
    '.actchip{flex:0 0 auto;margin-left:6px;font-size:10px;padding:3px 8px;border-radius:999px;line-height:1.2;',
    ' color:var(--agp-warn-fg);border:1px solid var(--agp-warn-bd);background:var(--agp-warn-bg)}',
    '.row.expired .meters{opacity:.78}',
    '.sw{color:var(--agp-fg-soft);background:transparent;border:1px solid var(--agp-border);cursor:pointer;transition:all .14s ease}',
    '.sw:hover{color:var(--agp-primary);border-color:var(--agp-primary-bd);background:var(--agp-primary-bg)}',
    '.sw.reauth{color:var(--agp-lim-fg);border-color:var(--agp-lim-bd);background:var(--agp-lim-bg)}',
    '.sw.reauth:hover{filter:brightness(1.1)}',
    '.sw.activate{color:var(--agp-warn-fg);border-color:var(--agp-warn-bd);background:var(--agp-warn-bg)}',
    '.sw.activate:hover{filter:brightness(1.1)}',
    '.chip + .sw.reauth,.chip + .sw.activate{margin-left:6px}',
    '.sw:disabled{opacity:.6;cursor:default}',
    '.del{flex:0 0 auto;width:24px;height:24px;border:0;border-radius:999px;background:transparent;',
    ' color:var(--agp-muted);opacity:0;cursor:pointer;display:flex;align-items:center;justify-content:center;padding:0;transition:opacity .12s ease,background-color .12s ease}',
    '.row:hover .del,.del.confirm{opacity:1}',
    '.del:hover,.del.confirm{color:var(--agp-lim-fg);background:var(--agp-lim-bg)}',
    '.meters{display:grid;grid-template-columns:1fr 1fr;gap:8px 14px;margin-top:7px;align-items:start}',
    '.meter{display:flex;flex-direction:column;gap:4px;min-width:0;padding:3px 5px;margin:-3px -5px;',
    ' border-radius:8px;cursor:default;transition:background .14s ease}',
    '.meter:hover{background:var(--agp-soft)}',
    '.meter.wide{grid-column:1 / -1}',
    '.wsstat{grid-column:1 / -1;display:flex;align-items:center;gap:5px;width:100%;font-size:10.5px;line-height:1.3;',
    ' padding:5px 9px;border-radius:10px;color:var(--agp-muted);min-height:26px}',
    '.wssep{opacity:.55;flex:0 0 auto}',
    '.wsdot{width:6px;height:6px;border-radius:50%;flex:0 0 auto;background:var(--agp-muted)}',
    '.wsstat.lim{background:var(--agp-lim-bg);border:1px solid var(--agp-lim-bd)}',
    '.wsstat.lim .wsdot{background:#fb7185;box-shadow:0 0 6px rgba(244,63,94,.55)}',
    '.wsstat.lim .wslabel{color:var(--agp-lim-fg);font-weight:600}',
    '.wsmeta{color:var(--agp-muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    '.wsreset{margin-left:auto;flex:0 0 auto;border:1px solid var(--agp-lim-bd);background:var(--agp-lim-bg);',
    ' color:var(--agp-lim-fg);font-size:10px;font-weight:500;padding:2px 9px;border-radius:999px;cursor:pointer;',
    ' line-height:1.3;transition:all .15s ease}',
    '.wsreset:hover{filter:brightness(1.12)}',
    '.mhead{display:flex;align-items:center;justify-content:space-between;gap:6px;line-height:1.2;min-width:0}',
    '.mlbl{display:inline-flex;align-items:baseline;gap:4px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;',
    ' font-size:10.5px;color:var(--agp-muted)}',
    '.mlbl i{font-style:normal;font-weight:600;color:var(--agp-fg-soft)}',
    '.mlbl .msep{opacity:.65;flex:0 0 auto}',
    '.mlbl u{text-decoration:none;color:var(--agp-muted);font-weight:400}',
    '.mright{display:inline-flex;align-items:center;gap:6px;flex:0 0 auto;min-width:0}',
    '.m5h{font-size:9.5px;font-weight:500;line-height:1.25;color:var(--agp-muted);padding:1px 7px;',
    ' border-radius:999px;background:var(--agp-soft);border:1px solid var(--agp-border);',
    ' white-space:nowrap;font-variant-numeric:tabular-nums}',
    '.mpct{font-style:normal;font-size:11px;font-weight:600;font-variant-numeric:tabular-nums;',
    ' color:var(--agp-fg);flex:0 0 auto;white-space:nowrap}',
    '.meter.est .mpct{font-weight:500;color:var(--agp-fg-soft)}',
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
    /* Уведомления и футер */
    '.note{margin:6px 14px 10px;padding:7px 10px;border-radius:10px;font-size:11px;line-height:1.35;',
    ' display:none;align-items:flex-start;gap:8px}',
    '.note.show{display:flex}',
    '.note .ntext{flex:1;color:var(--agp-fg)}',
    '.note .nx{border:0;background:transparent;color:var(--agp-muted);font-size:15px;line-height:1;cursor:pointer;padding:0 2px}',
    '.note .nactions{display:flex;gap:6px;margin-top:6px}',
    '.note .nbtn{border:1px solid var(--agp-border);background:transparent;color:var(--agp-fg);font-size:10.5px;padding:3px 9px;border-radius:999px;cursor:pointer}',
    '.note .nbtn.pri{border-color:var(--agp-primary-bd);color:var(--agp-primary);background:var(--agp-primary-bg)}',
    '.note.info{background:var(--agp-primary-bg);border:1px solid var(--agp-primary-bd)}',
    '.note.warn{background:var(--agp-warn-bg);border:1px solid var(--agp-warn-bd)}',
    '.note.err{background:var(--agp-lim-bg);border:1px solid var(--agp-lim-bd)}',
    '.empty{padding:16px 14px;font-size:12px;color:var(--agp-muted)}',
    '.foot{display:flex;align-items:center;gap:6px;padding:7px 12px 8px;border-top:1px solid var(--agp-divider)}',
    '.modbtn{display:inline-flex;align-items:center;gap:5px;border:1px solid var(--agp-border);background:transparent;',
    ' color:var(--agp-muted);font-size:10.5px;font-weight:500;padding:3px 9px;border-radius:999px;cursor:pointer;line-height:1.2;transition:all .14s ease}',
    '.modbtn:hover{color:var(--agp-fg);background:var(--agp-hover)}',
    '.modbtn.on{color:var(--agp-primary);border-color:var(--agp-primary-bd);background:var(--agp-primary-bg)}',
    '.modbtn .mdot{width:5px;height:5px;border-radius:50%;background:currentColor}',
    '.fmeta{display:inline-flex;align-items:center;gap:5px;color:var(--agp-muted);font-size:10.5px;padding:2px 6px;',
    ' margin-left:auto;max-width:130px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    '.verwrap{display:inline-flex;align-items:center;gap:4px;font-size:10.5px;color:var(--agp-muted);flex:0 0 auto;white-space:nowrap}',
    '.verbtn{width:22px;height:22px;border:0;border-radius:999px;background:transparent;color:var(--agp-muted);',
    ' cursor:pointer;display:inline-flex;align-items:center;justify-content:center;padding:0;transition:background-color .14s ease,color .14s ease}',
    '.verbtn:hover{color:var(--agp-fg);background:var(--agp-hover)}',
    '.verbtn:disabled{opacity:.5;cursor:default}',
    '.mnote{grid-column:1 / -1;font-size:11px;line-height:1.35;color:var(--agp-muted);padding:6px 9px;border-radius:10px;background:var(--agp-soft)}',
    /* Подменю сортировки и добавления аккаунта */
    '.menu{position:absolute;top:42px;right:10px;min-width:184px;padding:6px;border-radius:12px;',
    ' background:var(--agp-elev);border:1px solid var(--agp-border);box-shadow:var(--agp-menu-shadow);display:none;z-index:10}',
    '.menu.addmenu{right:38px;min-width:224px}',
    '.menu.show{display:block}',
    '.menu button{display:flex;align-items:center;width:100%;border:0;background:transparent;',
    ' color:var(--agp-fg);font-size:12px;padding:7px 10px;border-radius:8px;cursor:pointer;text-align:left;transition:background-color .12s ease}',
    '.menu button:hover{background:var(--agp-hover)}',
    '.menu button .tick{margin-left:auto;color:var(--agp-primary);opacity:0;font-size:11px}',
    '.menu button.on .tick{opacity:1}',
    /* Баннер автообновления */
    '.update{display:none;align-items:center;gap:10px;padding:9px 14px;border-bottom:1px solid var(--agp-divider);',
    ' background:var(--agp-primary-bg)}',
    '.update.show{display:flex}',
    '.update .ut{flex:1;font-size:11.5px;line-height:1.35;color:var(--agp-fg)}',
    '.update .ut b{color:var(--agp-primary);font-weight:600}',
    '.update .ub{flex:0 0 auto;height:26px;padding:0 12px;border-radius:999px;font-size:11px;font-weight:500;cursor:pointer;',
    ' border:1px solid var(--agp-primary-bd);background:var(--agp-primary-bg);color:var(--agp-primary)}',
    '.update .ub:hover{filter:brightness(1.1)}',
    '.update .ub:disabled{opacity:.7;cursor:default}',
    '.update .ue{font-size:10px;color:var(--agp-lim-fg);margin-top:3px}',
    /* Прогресс-бар и блокировка во время переноса */
    '.pbar{display:none;padding:9px 14px;border-bottom:1px solid var(--agp-divider);background:var(--agp-primary-bg)}',
    '.pbar.show{display:block}',
    '.pbar-top{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:11px;color:var(--agp-fg);margin-bottom:5px}',
    '.pbar-pct{font-weight:600;color:var(--agp-primary);flex:0 0 auto}',
    '.pbar-track{height:5px;border-radius:999px;background:var(--agp-track);overflow:hidden}',
    '.pbar-fill{height:100%;border-radius:999px;background:var(--agp-primary);transition:width .35s ease}',
    '.pbar-hint{margin-top:4px;font-size:10px;line-height:1.25;color:var(--agp-muted)}',
    '.wrap.busy .list,.wrap.busy .hpanel,.wrap.busy #add,.wrap.busy #refresh,.wrap.busy #handoffbtn,.wrap.busy #sortbtn{pointer-events:none;opacity:.52;user-select:none}',
    /* Кастомный popover-тултип прогресс-баров */
    '.tip{position:fixed;left:0;top:0;z-index:2147483645;pointer-events:none;min-width:304px;max-width:368px;',
    ' padding:10px 12px;border-radius:12px;background:rgba(19,22,30,.95);',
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
    ' font-size:9.5px;line-height:1.38;color:#94a3b8}',
  ].join('');

  var wrap = document.createElement('div');
  wrap.className = 'wrap';
  wrap.setAttribute('role', 'menu');

  var card = document.createElement('div');
  card.className = 'card';

  var head = document.createElement('div');
  head.className = 'head';
  setHtml(head,
    '<span class="title">AG+G · Gemini</span>' +
    '<span class="spacer"></span>' +
    '<button class="sortbtn" id="handoffbtn" title="Настройки переноса чата при смене аккаунта">' +
      '<span id="handofflabel">Перенос: выбор</span>' +
    '</button>' +
    '<button class="sortbtn" id="sortbtn" title="Сортировка аккаунтов">' +
      '<span id="sortlabel">5ч</span>' +
      '<svg viewBox="0 0 16 16" width="10" height="10" fill="none" stroke="currentColor" stroke-width="1.7" ' +
      'stroke-linecap="round" stroke-linejoin="round"><path d="M4 6.2 8 10l4-3.8"/></svg>' +
    '</button>' +
    '<button class="ic" id="eye" title="Скрыть адреса почты"></button>' +
    '<button class="ic" id="add" title="Добавить аккаунт">' +
      '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M8 3.5v9M3.5 8h9"/></svg>' +
    '</button>' +
    '<button class="ic" id="refresh" title="Обновить квоты">' +
      '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">' +
      '<path d="M13.2 8a5.2 5.2 0 1 1-1.6-3.7"/><path d="M13.4 2.8v3.4h-3.4"/></svg>' +
    '</button>');

  var updateBar = document.createElement('div');
  updateBar.className = 'update';
  setHtml(updateBar, '<div class="ut" id="ut"></div><button class="ub" id="ub">Обновить</button>');

  var connBar = document.createElement('div');
  connBar.className = 'connbar';
  setHtml(connBar, '<span>⚠ Нет связи с демоном AG+G Switcher — действия временно отключены</span>');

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

  var tipEl = document.createElement('div');
  tipEl.className = 'tip';
  tipEl.setAttribute('role', 'tooltip');

  card.appendChild(head);
  card.appendChild(connBar);
  card.appendChild(updateBar);
  card.appendChild(pbar);
  card.appendChild(hpanel);
  card.appendChild(list);
  card.appendChild(note);
  card.appendChild(foot);
  wrap.appendChild(card);
  wrap.appendChild(menu);
  wrap.appendChild(addMenu);
  root.appendChild(style);
  root.appendChild(wrap);
  root.appendChild(tipEl);

  var eyeBtn = head.querySelector('#eye');
  setHtml(eyeBtn, hideEmails ? EYE_OFF : EYE_ON);
  eyeBtn.title = hideEmails ? 'Показать адреса почты' : 'Скрыть адреса почты';

  /* ---------- нативное встраивание триггера в композер Gemini + ResizeObserver + fallback ---------- */
  var dockRafId = 0;
  var posRafId = 0;
  var composerResizeObserver = null;
  var dockObserver = null;

  function setTriggerHostLayout(opts) {
    var s = triggerHost.style;
    if (opts.fallback) {
      s.position = 'fixed';
      s.right = '16px';
      s.bottom = '16px';
      s.zIndex = '2147483639';
      s.display = 'inline-flex';
      s.alignItems = 'center';
      s.alignSelf = '';
      s.flex = '0 0 auto';
      s.margin = '0';
      s.maxWidth = 'calc(100vw - 32px)';
      s.height = '';
    } else {
      s.position = 'static';
      s.right = '';
      s.bottom = '';
      s.zIndex = '2';
      s.display = 'inline-flex';
      s.alignItems = 'center';
      s.alignSelf = 'center';
      s.flex = '0 0 auto';
      s.margin = opts.inLeading ? '0 0 0 auto' : ('0 4px 0 ' + (opts.useMarginLeftAuto ? 'auto' : '0'));
      s.maxWidth = '100%';
      s.height = opts.inLeading ? '36px' : '';
    }
  }

  function findComposerDockTarget() {
    var inputArea = document.querySelector('input-area-v2') || document.querySelector('.input-area-container');
    var field = (inputArea && inputArea.querySelector('.text-input-field')) || document.querySelector('.text-input-field');
    var scope = field || inputArea || document;

    var leading = scope.querySelector('.leading-actions-wrapper');
    var trailing = scope.querySelector('.trailing-actions-wrapper');

    // В Grid-композере Gemini (.text-input-field) .leading-actions-wrapper занимает всю свободную левую/центральную зону
    // до .trailing-actions-wrapper. Монтирование в конец .leading-actions-wrapper с margin-left:auto ставит чип
    // вплотную слева от Neon High и НЕ сжимает соседние кнопки (Share screen остаётся с текстом).
    if (leading && trailing && leading.offsetParent !== null && trailing.offsetParent !== null) {
      var lcs = getComputedStyle(leading);
      if (lcs.display && lcs.display.indexOf('flex') >= 0 && lcs.flexDirection !== 'column') {
        return {
          parent: leading,
          beforeNode: null,
          composerEl: field || inputArea || leading.parentElement,
          inLeading: true,
          useMarginLeftAuto: true,
        };
      }
    }

    if (trailing && trailing.offsetParent !== null) {
      var modelPicker = trailing.querySelector('.model-picker-container, bard-mode-switcher');
      return {
        parent: trailing,
        beforeNode: modelPicker || trailing.firstElementChild || null,
        composerEl: field || inputArea || trailing.parentElement,
        inLeading: false,
        useMarginLeftAuto: false,
      };
    }

    var switcher = scope.querySelector('bard-mode-switcher') || document.querySelector('bard-mode-switcher');
    if (switcher && switcher.offsetParent !== null && switcher.parentElement) {
      var swParent = switcher.parentElement;
      var before = switcher;
      if (swParent.classList && swParent.classList.contains('model-picker-container') && swParent.parentElement) {
        before = swParent;
        swParent = swParent.parentElement;
      }
      var pcs = getComputedStyle(swParent);
      var isFlexRow = pcs.display && pcs.display.indexOf('flex') >= 0 && pcs.flexDirection !== 'column';
      return {
        parent: swParent,
        beforeNode: before,
        composerEl: field || inputArea || swParent,
        inLeading: false,
        useMarginLeftAuto: isFlexRow && !(swParent.classList && swParent.classList.contains('trailing-actions-wrapper')),
      };
    }

    if (leading && leading.offsetParent !== null) {
      return {
        parent: leading,
        beforeNode: null,
        composerEl: field || inputArea || leading.parentElement,
        inLeading: true,
        useMarginLeftAuto: true,
      };
    }

    return null;
  }

  function computeTriggerTier() {
    if (!isDocked || !dockedComposerEl || !dockedComposerEl.isConnected) {
      var vw = window.innerWidth || 1024;
      return vw >= 620 ? 'wide' : (vw >= 460 ? 'mid' : 'narrow');
    }
    var cr = dockedComposerEl.getBoundingClientRect();
    var w = cr ? cr.width : 0;
    if (!w) return 'wide';
    var tier = w >= 620 ? 'wide' : (w >= 460 ? 'mid' : 'narrow');

    // Защита от переполнения нижней строки композера, если в левой части появились доп. чипы инструментов
    try {
      var lead = dockedComposerEl.querySelector('.leading-actions-wrapper');
      var trail = dockedComposerEl.querySelector('.trailing-actions-wrapper');
      if (lead) {
        var leadKidsW = 0;
        var lKids = lead.children;
        for (var i = 0; i < lKids.length; i++) {
          if (lKids[i] === triggerHost) continue;
          var lr = lKids[i].getBoundingClientRect();
          if (lr.width > 0) leadKidsW += lr.width + 8;
        }
        var avail = 0;
        if (triggerHost.parentNode === lead) {
          var leadW = lead.getBoundingClientRect().width || 0;
          avail = leadW - leadKidsW - 8;
        } else if (trail) {
          var trailOtherW = 0;
          var tKids = trail.children;
          for (var j = 0; j < tKids.length; j++) {
            if (tKids[j] === triggerHost) continue;
            var tr = tKids[j].getBoundingClientRect();
            if (tr.width > 0) trailOtherW += tr.width + 4;
          }
          avail = w - 24 - leadKidsW - trailOtherW;
        }
        if (avail > 0) {
          if (tier === 'wide' && avail < 225) tier = 'mid';
          if (tier === 'mid' && avail < 135) tier = 'narrow';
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

    var left = anchorRect.right - pw;
    left = Math.max(margin, Math.min(vw - pw - margin, left));
    wrap.style.left = Math.round(left) + 'px';

    var spaceAbove = anchorRect.top - gap - margin;
    var spaceBelow = vh - anchorRect.bottom - gap - margin;
    var openBelow = spaceAbove < 210 && spaceBelow > spaceAbove;

    wrap.classList.toggle('below', openBelow);
    if (openBelow) {
      wrap.style.bottom = 'auto';
      wrap.style.top = Math.round(Math.min(vh - margin - Math.min(ph, spaceBelow), anchorRect.bottom + gap)) + 'px';
      list.style.maxHeight = Math.max(140, Math.min(410, Math.floor(spaceBelow - 130))) + 'px';
    } else {
      wrap.style.top = 'auto';
      var bottomPx = Math.max(margin, Math.round(vh - anchorRect.top + gap));
      wrap.style.bottom = bottomPx + 'px';
      list.style.maxHeight = Math.max(140, Math.min(410, Math.floor(spaceAbove - 130))) + 'px';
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
    // Убираем возможные случайные дубликаты
    var dups = document.querySelectorAll('#' + TRIGGER_HOST_ID);
    for (var i = 0; i < dups.length; i++) {
      if (dups[i] !== triggerHost) dups[i].remove();
    }

    var target = findComposerDockTarget();
    if (target && target.parent && target.parent.isConnected) {
      var needMove = triggerHost.parentNode !== target.parent ||
        (target.beforeNode && triggerHost.nextSibling !== target.beforeNode) ||
        (!target.beforeNode && triggerHost.parentNode === target.parent && target.parent.lastElementChild !== triggerHost);
      if (needMove) {
        if (target.beforeNode && target.beforeNode.parentNode === target.parent) {
          target.parent.insertBefore(triggerHost, target.beforeNode);
        } else {
          target.parent.appendChild(triggerHost);
        }
      }
      setTriggerHostLayout({
        fallback: false,
        inLeading: !!target.inLeading,
        useMarginLeftAuto: !!target.useMarginLeftAuto,
      });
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
      setTriggerHostLayout({ fallback: true });
      if (isDocked) {
        isDocked = false;
        triggerBtn.classList.add('fallback');
      } else {
        triggerBtn.classList.add('fallback');
      }
      observeComposerSize(null);
    }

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
      if (open) schedulePositionPopover();
      return;
    }
    menuOpen = open;
    wrap.classList.toggle('open', menuOpen);
    triggerBtn.classList.toggle('open', menuOpen);
    triggerBtn.setAttribute('aria-expanded', menuOpen ? 'true' : 'false');
    if (menuOpen) {
      closeMenus();
      reportPageInfo();
      render();
      positionPopover();
      requestAnimationFrame(positionPopover);
    } else {
      hideTooltip();
      closeMenus();
    }
  }

  /* ---------- связь с демоном ---------- */
  function send(payload) {
    try {
      if (!payload) return;
      var cmd = payload.cmd || '';
      if (!daemonAlive && cmd !== 'ping' && cmd !== 'hello') return;
      if (typeof window.__gemSwitcherSend === 'function') {
        window.__gemSwitcherSend(JSON.stringify(payload));
      } else if (daemonAlive) {
        daemonAlive = false;
        render();
      }
    } catch (e) { /* ignore */ }
  }

  function buildUiPrefsPayload() {
    var st = (current && current.settings) || {};
    return {
      pos: null,
      locked: false,
      collapsed: true,
      sortMode: sortMode,
      hideEmails: !!hideEmails,
      handoff: {
        drawerOpen: !!handoffDrawerOpen,
        mode: st.handoffMode || 'pick',
        method: st.handoffMethod || 'ai',
        autoSend: !!st.handoffAutoSend,
      },
    };
  }

  function persistUiPrefs(immediate) {
    var payload = buildUiPrefsPayload();
    try {
      localStorage.setItem(LS_SORT, payload.sortMode);
      localStorage.setItem(LS_HIDE, payload.hideEmails ? '1' : '0');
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
    if (p.handoff && typeof p.handoff === 'object') {
      handoffDrawerOpen = !!p.handoff.drawerOpen;
    }
    setHtml(eyeBtn, hideEmails ? EYE_OFF : EYE_ON);
    eyeBtn.title = hideEmails ? 'Показать адреса почты' : 'Скрыть адреса почты';
  }

  function formatVersionLabel(st) {
    if (!st || !st.version) return '';
    var base = 'v' + st.version;
    var bd = st.buildDate ? String(st.buildDate).trim() : '';
    return bd ? (base + ' · ' + bd) : base;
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

  function isCorporateAccount(a) {
    if (!a) return false;
    return !!(
      a.isWorkspace ||
      a.accountKind === 'workspace' ||
      a.accountKind === 'enterprise' ||
      (a.email && !/@(gmail|googlemail)\.com$/i.test(a.email))
    );
  }

  function isEnterpriseAccount(a) {
    if (!a) return false;
    return !!(
      a.isEnterprise ||
      a.accountKind === 'enterprise' ||
      /business\.gemini\.google/i.test(String(a.baseUrl || ''))
    );
  }

  function isExhausted(a) {
    if (!a || !a.exhaustedUntil) return false;
    var t = Date.parse(a.exhaustedUntil);
    return isFinite(t) && t > Date.now();
  }

  function fmtTok(n) {
    var x = Math.max(0, Number(n) || 0);
    if (x >= 1e9) return (x / 1e9).toFixed(1).replace(/\.0$/, '') + 'B';
    if (x >= 1e6) return (x / 1e6).toFixed(1).replace(/\.0$/, '') + 'M';
    if (x >= 1e3) return (x >= 1e5 ? Math.round(x / 1e3) : (x / 1e3).toFixed(1).replace(/\.0$/, '')) + 'K';
    return String(Math.round(x));
  }

  function fmtReqs(n) {
    var k = Math.max(0, Math.round(Number(n) || 0));
    return k + ' запр.';
  }

  function fmtVolStr(inTok, outTok) {
    return '~' + fmtTok(inTok || 0) + ' вх · ~' + fmtTok(outTok || 0) + ' вых';
  }

  function calSourceInfo(src) {
    if (src === 'calibrated_429') return { label: 'по 429', cls: 'c429' };
    if (src === 'calibrated_pro') return { label: 'автокалибровка', cls: 'auto' };
    return { label: 'оценка', cls: 'base' };
  }

  function tipIconLevel(v, isEst) {
    if (v == null || isNaN(v)) return 'none';
    if (v >= 0.5) return isEst ? 'hi' : 'off-hi';
    if (v >= 0.2) return 'mid';
    return 'lo';
  }

  /* ---------- кастомный popover-тултип прогресс-баров (100% через setHtml / renderHtmlViaDom) ---------- */
  var tipPayloads = [];
  var tipTimer = null;
  var tipAnchor = null;

  function buildEstimatedTooltipHtml(data) {
    var a = data.account;
    var q = data.q;
    var ex = !!(a && isExhausted(a));
    var v = q && q.pct != null ? q.pct : 1;
    var exactZero = ex && v != null && v <= 0.0001;
    var pctStr = fmtEstPct(v, exactZero);
    var cal = calSourceInfo(a && a.calibrationSource);
    var st = (a && a.estMeta && a.estMeta.stats) || {};
    var callsWeek = st.callsWeek || 0;
    var calls5h = st.calls5h || 0;
    var volWeekStr = fmtVolStr(st.inTokWeek || 0, st.outTokWeek || 0);
    var vol5hStr = fmtVolStr(st.inTok5h || 0, st.outTok5h || 0);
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
    return '<div class="tip-head">' +
        '<span class="tip-ico ' + tipIconLevel(v, true) + '">' + TIP_BOLT + '</span>' +
        '<span class="tip-title">Остаток недели: <b>' + escapeHtml(pctStr) + '</b></span>' +
        '<span class="tip-cal ' + cal.cls + '">' + escapeHtml(cal.label) + '</span>' +
      '</div>' +
      '<div class="tip-sep"></div>' +
      '<div class="tip-grid">' +
        '<div class="tip-cell">' +
          '<span class="tip-ci">' + TIP_CLOCK + '</span>' +
          '<div class="tip-cb"><span class="tip-k">За 7 дней</span><span class="tip-v' + (callsWeek > 0 ? '' : ' muted') + '">' + escapeHtml(fmtReqs(callsWeek)) + '</span></div>' +
        '</div>' +
        '<div class="tip-cell">' +
          '<span class="tip-ci">' + TIP_FLOW + '</span>' +
          '<div class="tip-cb"><span class="tip-k">Объём</span><span class="tip-v' + (callsWeek > 0 ? '' : ' muted') + '">' + escapeHtml(volWeekStr) + '</span></div>' +
        '</div>' +
        '<div class="tip-cell">' +
          '<span class="tip-ci">' + TIP_CLOCK + '</span>' +
          '<div class="tip-cb"><span class="tip-k">За 5 часов</span><span class="tip-v' + (calls5h > 0 ? '' : ' muted') + '">' + escapeHtml(fmtReqs(calls5h)) + '</span></div>' +
        '</div>' +
        '<div class="tip-cell">' +
          '<span class="tip-ci">' + TIP_FLOW + '</span>' +
          '<div class="tip-cb"><span class="tip-k">Объём за 5ч</span><span class="tip-v' + (calls5h > 0 ? '' : ' muted') + '">' + escapeHtml(vol5hStr) + '</span></div>' +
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
      '<div class="tip-foot">Google не отдаёт точные проценты Workspace в /usage — расчёт ведётся локально по запросам, лимит 429 отслеживается автоматически</div>';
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
    var tw = tipEl.offsetWidth || 312;
    var th = tipEl.offsetHeight || 120;
    var vw = window.innerWidth;
    var vh = window.innerHeight;

    var top = r.top - th - gap;
    if (top < margin) {
      var below = r.bottom + gap;
      if (below + th <= vh - margin) {
        top = below;
      } else {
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
      setHtml(tipEl, isEst ? buildEstimatedTooltipHtml(curData) : buildOfficialTooltipHtml(curData));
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
    var subTimeText = time || (isEst && o.winKey === 'weekly' ? 'расхода нет' : '');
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
        '<span class="mlbl"><i>' + escapeHtml(label) + '</i>' + (subTimeText ? '<span class="msep">·</span><u>' + escapeHtml(subTimeText) + '</u>' : '') + '</span>' +
        rightHtml +
      '</span>' +
      '<span class="mrow">' +
        '<b class="bar"><s class="' + barLevelClass(v, isEst) + '" style="width:' + w + '%"></s></b>' +
      '</span></span>';
  }

  function renderExhaustedLine(a) {
    var safeEmail = escapeHtml(a.email);
    var left = timeLeft(a.exhaustedUntil);
    var tip = a.exhaustedReason ? ('Причина: ' + a.exhaustedReason) : 'Лимит запросов временно исчерпан';
    return '<div class="wsstat lim" title="' + escapeHtml(tip) + '">' +
      '<span class="wsdot"></span>' +
      '<span class="wslabel">Лимит 429</span>' +
      '<span class="wssep">·</span>' +
      '<span class="wsmeta">сброс через ' + escapeHtml(left || '—') + '</span>' +
      '<button class="wsreset" data-clear-exhausted="' + safeEmail + '" title="Сбросить статус лимита вручную, если ограничения уже сняты">Сбросить</button>' +
      '</div>';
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
    var hostLow = String(location.hostname || '').toLowerCase();
    if (!isSupportedGeminiHost(hostLow)) {
      return {
        skippedHost: true,
        rows: [],
        needsBootstrap: [],
        osidRedirectSlots: [],
        fallbackSlots: [],
        checkedSlots: 0,
      };
    }
    // На business.gemini.google / *.gemini.google нет потребительской страницы /u/N/usage —
    // возвращаем пустой non-skipped результат, чтобы демон синхронизировал сессии через ListAccounts
    if (hostLow !== 'gemini.google.com') {
      return {
        skippedHost: false,
        isBusinessHost: true,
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
            var hasUsedNum = typeof pool.percentageUsed === 'number' && isFinite(pool.percentageUsed);
            var hasCreditsOrReset = !!(pool.remainingCredits || (pool.gxu && pool.gxu.windowRefreshesAt));
            if (!hasUsedNum && !hasCreditsOrReset) continue;
            var used = hasUsedNum ? pool.percentageUsed : 0;
            var rem = Math.max(0, Math.min(1, 1 - used));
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

  /* ---------- парсинг страницы Gemini (consumer + Workspace/Enterprise) ---------- */
  function detectAuthUserInfo() {
    var p = String(location.pathname || '');
    var m = p.match(/\/u\/(\d+)(?:\/|$)/);
    if (m) return { authUser: parseInt(m[1], 10), hasExplicitSlot: true, workspaceDomain: '' };
    var wsMatch = p.match(/^\/a\/([^/]+)(?:\/|$)/i);
    var wsDomain = wsMatch ? wsMatch[1] : '';
    try {
      var sp = new URLSearchParams(location.search || '');
      var au = sp.get('authuser');
      if (au != null && /^\d+$/.test(au.trim())) {
        return { authUser: parseInt(au.trim(), 10), hasExplicitSlot: true, workspaceDomain: wsDomain };
      }
    } catch (e) { /* ignore */ }
    var hostLow = String(location.hostname || '').toLowerCase();
    if (wsDomain || (hostLow && hostLow !== 'gemini.google.com')) {
      return { authUser: -1, hasExplicitSlot: false, workspaceDomain: wsDomain };
    }
    return { authUser: 0, hasExplicitSlot: false, workspaceDomain: '' };
  }

  function detectAuthUser() {
    return detectAuthUserInfo().authUser;
  }

  function detectEmailInfo() {
    try {
      if (window.WIZ_global_data && typeof window.WIZ_global_data.oPEP7c === 'string' && window.WIZ_global_data.oPEP7c.indexOf('@') > 0) {
        return { email: window.WIZ_global_data.oPEP7c.trim(), fromWiz: true };
      }
    } catch (e) { /* ignore */ }
    var emailRe = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
    // Сначала ищем элементы аккаунта в шапке/навигации (исключая тело сообщений чата и сам оверлей)
    var selList = [
      'a[href*="SignOutOptions"][aria-label*="@"]',
      'a[aria-label*="@"], button[aria-label*="@"], div[role="button"][aria-label*="@"]',
      '[data-email], [data-user-email], [data-account-email]',
      'header [title*="@"], [role="banner"] [title*="@"], header img[alt*="@"]',
    ];
    for (var s = 0; s < selList.length; s++) {
      var els = document.querySelectorAll(selList[s]);
      for (var i = 0; i < els.length; i++) {
        var el = els[i];
        if (el.closest && el.closest('#' + HOST_ID + ', #' + TRIGGER_HOST_ID + ', user-query, model-response, [data-message-author-role]')) continue;
        var val =
          el.getAttribute('data-email') ||
          el.getAttribute('data-user-email') ||
          el.getAttribute('data-account-email') ||
          el.getAttribute('aria-label') ||
          el.getAttribute('title') ||
          el.getAttribute('alt') || '';
        var m = val.match(emailRe);
        if (m) return { email: m[0], fromWiz: false };
      }
    }
    return { email: '', fromWiz: false };
  }

  function detectEmail() {
    return detectEmailInfo().email;
  }

  function detectWorkspacePlanHint() {
    var hostLow = String(location.hostname || '').toLowerCase();
    if (hostLow === 'business.gemini.google' || (hostLow !== 'gemini.google.com' && /\.gemini\.google$/i.test(hostLow))) {
      return 'enterprise';
    }
    try {
      if (/gemini\s+enterprise/i.test(String(document.title || ''))) return 'enterprise';
    } catch (e) { /* ignore */ }
    try {
      var logoEls = document.querySelectorAll('bard-logo, [data-test-id*="logo"], .logo-container');
      for (var i = 0; i < logoEls.length; i++) {
        var lt = (logoEls[i].innerText || logoEls[i].getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim();
        if (/\benterprise\b/i.test(lt)) return 'enterprise';
      }
    } catch (e) { /* ignore */ }
    try {
      var wiz = window.WIZ_global_data;
      if (wiz && typeof wiz === 'object') {
        var keys = Object.keys(wiz);
        for (var k = 0; k < keys.length; k++) {
          var v = wiz[keys[k]];
          if (typeof v === 'string' && v.length > 0 && v.length < 120 && /\b(?:gemini[_-\s]*enterprise|agentspace)\b/i.test(v)) {
            return 'enterprise';
          }
        }
      }
    } catch (e) { /* ignore */ }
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

  function normalizeChatId(raw) {
    var s = String(raw || '').trim();
    if (!s) return '';
    if (s.indexOf('/') >= 0) {
      var pathname = s;
      try {
        if (/^https?:\/\//i.test(s)) pathname = new URL(s).pathname || '';
      } catch (e) { /* fallback to raw */ }
      pathname = pathname.split(/[?#]/)[0];
      var m = pathname.match(/\/(?:app|chat|c)\/([A-Za-z0-9_-]+)/i);
      return m ? m[1] : '';
    }
    return /^[A-Za-z0-9_-]+$/.test(s) ? s : '';
  }

  function getCurrentChatId() {
    return normalizeChatId(location.pathname || location.href || '');
  }

  function detectCurrentChat() {
    var id = getCurrentChatId();
    var title = '';
    var h = document.querySelector('conversation-title, .conversation-title, [data-test-id="conversation-title"]');
    if (h && h.innerText) title = h.innerText.trim();
    if (!title && id) {
      var activeLink = document.querySelector('a[href*="/app/' + id + '"], a[href*="/chat/' + id + '"], a[href*="/c/' + id + '"]');
      if (activeLink && activeLink.innerText) title = activeLink.innerText.replace(/\s+/g, ' ').trim();
    }
    if (!title) {
      var dt = (document.title || '').replace(/\s*[-–—]\s*Gemini(?:\s+Enterprise)?\s*$/i, '').trim();
      if (dt && !/^gemini(?:\s+enterprise)?$/i.test(dt)) title = dt;
    }
    return { id: id, title: title };
  }

  function collectSidebarChats() {
    var links = document.querySelectorAll('a[href*="/app/"], a[href*="/chat/"], a[href*="/c/"]');
    var seen = {};
    var out = [];
    for (var i = 0; i < links.length; i++) {
      var a = links[i];
      var href = a.href || a.getAttribute('href') || '';
      var m = href.match(/\/(?:app|chat|c)\/([A-Za-z0-9_-]+)/);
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

  /* ---------- чистая конвертация DOM -> Markdown (ответы Gemini + запросы пользователя) ---------- */
  function isGarbageExportNode(node) {
    if (!node || node.nodeType !== 1) return false;
    var tag = (node.tagName || '').toLowerCase();
    if (tag === 'button' || tag === 'mat-icon' || tag === 'svg' || tag === 'script' || tag === 'style' || tag === 'noscript' || tag === 'gem-icon' || tag === 'gem-icon-button') {
      return true;
    }
    if (tag === 'message-actions' || tag === 'response-container-header' || tag === 'model-thoughts' || tag === 'user-query-file-carousel' || tag === 'user-query-file-preview') {
      return true;
    }
    if (node.getAttribute) {
      var cls = typeof node.className === 'string' ? node.className : '';
      if (/(?:^|\s)(?:cdk-visually-hidden|sr-only|visually-hidden|action-buttons|code-block-decoration|thoughts-container|file-preview-container|screen-reader-user-query-label)(?:\s|$)/.test(cls)) {
        return true;
      }
      // В Gemini короткие <p class="query-text-line"> имеют aria-hidden="true" (текст дублирован в screen-reader h5):
      // фильтруем по aria-hidden только нетекстовые/декоративные теги, никогда не отбрасывая контент
      if (node.getAttribute('aria-hidden') === 'true' && !/^(?:p|span|div|ul|ol|li|pre|code|strong|b|em|i|a|h[1-6]|blockquote|table|thead|tbody|tr|th|td)$/.test(tag)) {
        return true;
      }
    }
    return false;
  }

  function normalizeCodeLang(raw) {
    var s = String(raw || '').replace(/\s+/g, ' ').trim().toLowerCase();
    if (!s || s === 'plaintext' || s === 'plain text' || s === 'text' || s === 'code' || s === 'code snippet' || s === 'copy code') {
      return '';
    }
    // Убираем возможные хвосты вроде "javascript copy code"
    s = s.replace(/\s*(?:copy|download).*$/i, '').trim();
    var map = {
      'c++': 'cpp',
      'c#': 'csharp',
      'objective-c': 'objc',
      'shell': 'bash',
      'sh': 'bash',
      'zsh': 'bash',
      'powershell': 'powershell',
      'ps1': 'powershell',
      'js': 'javascript',
      'ts': 'typescript',
      'py': 'python',
      'yml': 'yaml',
      'md': 'markdown',
    };
    if (map[s]) return map[s];
    return /^[a-z0-9_+#.-]{1,24}$/.test(s) ? s : '';
  }

  function extractCodeBlockMarkdown(blockEl) {
    if (!blockEl) return '';
    var lang = '';
    var dec = blockEl.querySelector ? blockEl.querySelector('.code-block-decoration') : null;
    if (dec) {
      var sp = dec.querySelector('span');
      lang = normalizeCodeLang(sp ? sp.textContent : dec.textContent);
    }
    var pre = (blockEl.tagName && blockEl.tagName.toLowerCase() === 'pre')
      ? blockEl
      : (blockEl.querySelector ? blockEl.querySelector('pre') : null);
    var codeEl = pre ? (pre.querySelector('code') || pre) : (blockEl.querySelector ? blockEl.querySelector('code') : null);
    if (!lang && codeEl && typeof codeEl.className === 'string') {
      var mLang = codeEl.className.match(/(?:^|\s)language-([a-z0-9_+#.-]+)/i);
      if (mLang) lang = normalizeCodeLang(mLang[1]);
    }
    var rawCode = codeEl ? (codeEl.textContent || '') : (blockEl.textContent || '');
    rawCode = rawCode.replace(/\r\n/g, '\n').replace(/^\n+|\n+$/g, '');
    // Если внутри кода есть тройные бэктики, увеличиваем длину ограды, чтобы Markdown не ломался
    var fence = '```';
    while (rawCode.indexOf(fence) >= 0 && fence.length < 8) {
      fence += '`';
    }
    return '\n\n' + fence + lang + '\n' + rawCode + '\n' + fence + '\n\n';
  }

  function extractTableMarkdown(tableEl) {
    if (!tableEl || !tableEl.querySelectorAll) return '';
    var trs = Array.prototype.slice.call(tableEl.querySelectorAll('tr'));
    if (!trs.length) return '';
    var rows = [];
    for (var r = 0; r < trs.length; r++) {
      var cells = Array.prototype.slice.call(trs[r].children).filter(function (c) {
        var t = (c.tagName || '').toLowerCase();
        return t === 'th' || t === 'td';
      });
      if (!cells.length) continue;
      var rowVals = [];
      for (var c = 0; c < cells.length; c++) {
        var cellTxt = domToMarkdown(cells[c], { listDepth: 0, isUser: false, inTable: true })
          .replace(/\s*\n+\s*/g, '<br>')
          .replace(/\|/g, '\\|')
          .trim();
        rowVals.push(cellTxt);
      }
      rows.push(rowVals);
    }
    if (!rows.length) return '';
    var colCount = 0;
    for (var i = 0; i < rows.length; i++) {
      if (rows[i].length > colCount) colCount = rows[i].length;
    }
    if (!colCount) return '';
    function fmtRow(arr) {
      var padded = [];
      for (var k = 0; k < colCount; k++) padded.push(arr[k] || '');
      return '| ' + padded.join(' | ') + ' |';
    }
    var sep = [];
    for (var s = 0; s < colCount; s++) sep.push('---');
    var out = [fmtRow(rows[0]), '| ' + sep.join(' | ') + ' |'];
    for (var j = 1; j < rows.length; j++) out.push(fmtRow(rows[j]));
    return '\n\n' + out.join('\n') + '\n\n';
  }

  function renderChildrenMd(el, ctx) {
    var out = '';
    var kids = el.childNodes;
    for (var i = 0; i < kids.length; i++) {
      out += domToMarkdown(kids[i], ctx);
    }
    return out;
  }

  function domToMarkdown(node, ctx) {
    if (!node) return '';
    var stateCtx = ctx || { listDepth: 0, isUser: false, inTable: false };
    if (node.nodeType === 3) {
      return (node.nodeValue || '').replace(/\r\n/g, '\n');
    }
    if (node.nodeType !== 1) return '';
    if (isGarbageExportNode(node)) return '';

    var tag = (node.tagName || '').toLowerCase();

    // Код-блоки целиком (исключая шапку с "Plaintext" и кнопки копирования)
    if (tag === 'code-block' || (node.classList && node.classList.contains('code-block'))) {
      return extractCodeBlockMarkdown(node);
    }
    if (tag === 'pre') {
      return extractCodeBlockMarkdown(node);
    }
    if (tag === 'table') {
      return extractTableMarkdown(node);
    }
    if (tag === 'br') {
      return '\n';
    }
    if (tag === 'hr') {
      return '\n\n---\n\n';
    }
    if (tag === 'img') {
      var alt = (node.getAttribute('alt') || '').trim();
      if (/icon$/i.test(alt) || (node.getAttribute('data-test-id') || '') === 'luminous-file-icon') return '';
      if (alt && !/^uploaded image/i.test(alt) && alt.length < 80) return '[Изображение: ' + alt + ']';
      return '[Изображение]';
    }

    // В пользовательском тексте не оборачиваем инлайн-форматирование повторно, если его нет,
    // но бережно сохраняем DOM-структуру строк и списков
    if (!stateCtx.isUser) {
      if (tag === 'h1' || tag === 'h2' || tag === 'h3' || tag === 'h4' || tag === 'h5' || tag === 'h6') {
        var lvl = parseInt(tag.charAt(1), 10) || 3;
        var hTxt = renderChildrenMd(node, stateCtx).replace(/\s+/g, ' ').trim();
        if (!hTxt) return '';
        var hashes = '';
        for (var h = 0; h < lvl; h++) hashes += '#';
        return '\n\n' + hashes + ' ' + hTxt + '\n\n';
      }
      if (tag === 'strong' || tag === 'b') {
        var bTxt = renderChildrenMd(node, stateCtx);
        var bTrim = bTxt.trim();
        if (!bTrim) return bTxt;
        var leadB = bTxt.match(/^\s*/)[0];
        var tailB = bTxt.match(/\s*$/)[0];
        return leadB + '**' + bTrim + '**' + tailB;
      }
      if (tag === 'em' || tag === 'i') {
        var iTxt = renderChildrenMd(node, stateCtx);
        var iTrim = iTxt.trim();
        if (!iTrim) return iTxt;
        var leadI = iTxt.match(/^\s*/)[0];
        var tailI = iTxt.match(/\s*$/)[0];
        return leadI + '*' + iTrim + '*' + tailI;
      }
      if (tag === 'del' || tag === 's') {
        var dTxt = renderChildrenMd(node, stateCtx).trim();
        return dTxt ? '~~' + dTxt + '~~' : '';
      }
      if (tag === 'code') {
        var cTxt = (node.textContent || '').replace(/\r\n/g, '\n');
        if (!cTxt) return '';
        if (cTxt.indexOf('`') >= 0) return '`` ' + cTxt + ' ``';
        return '`' + cTxt + '`';
      }
      if (tag === 'a') {
        var href = node.getAttribute('href') || '';
        var aTxt = renderChildrenMd(node, stateCtx).trim();
        if (!aTxt) return href || '';
        if (href && /^https?:\/\//i.test(href) && aTxt !== href) {
          return '[' + aTxt + '](' + href + ')';
        }
        return aTxt;
      }
    }

    if (tag === 'blockquote') {
      var bq = renderChildrenMd(node, stateCtx).trim();
      if (!bq) return '';
      return '\n\n' + bq.split('\n').map(function (ln) { return '> ' + ln; }).join('\n') + '\n\n';
    }

    if (tag === 'ul' || tag === 'ol') {
      var isOrdered = tag === 'ol';
      var startNum = isOrdered ? (parseInt(node.getAttribute('start') || '1', 10) || 1) : 1;
      var itemsOut = [];
      var liNum = startNum;
      var listKids = node.children;
      for (var liIdx = 0; liIdx < listKids.length; liIdx++) {
        var child = listKids[liIdx];
        if (!child || (child.tagName || '').toLowerCase() !== 'li') {
          var extra = domToMarkdown(child, stateCtx).trim();
          if (extra) itemsOut.push(extra);
          continue;
        }
        var dataIndent = parseInt(child.getAttribute('data-indent') || '0', 10);
        if (!isFinite(dataIndent) || dataIndent < 0) dataIndent = 0;
        var effectiveDepth = Math.max(stateCtx.listDepth || 0, dataIndent);
        var indent = '';
        for (var sp = 0; sp < effectiveDepth; sp++) indent += '  ';
        var marker = isOrdered ? (liNum + '. ') : '- ';
        liNum++;
        var nextCtx = { listDepth: effectiveDepth + 1, isUser: stateCtx.isUser, inTable: stateCtx.inTable };
        var liBody = renderChildrenMd(child, nextCtx).replace(/^\n+|\n+$/g, '');
        if (!liBody.trim()) continue;
        // Разделяем первую строку и вложенные строки/подсписки
        var liLines = liBody.split('\n');
        var firstLine = liLines[0].replace(/^\s+/, '');
        // Если внутри пользовательского <li> текст уже начинается с маркера списка, не дублируем его
        var alreadyMarked = stateCtx.isUser && (/^[-*•]\s+/.test(firstLine) || /^\d+\.\s+/.test(firstLine));
        var line0 = alreadyMarked ? (indent + firstLine) : (indent + marker + firstLine);
        var restLines = [];
        for (var rl = 1; rl < liLines.length; rl++) {
          var curLn = liLines[rl];
          if (!curLn.trim()) {
            restLines.push('');
          } else if (/^\s*(?:[-*•]|\d+\.)\s+/.test(curLn)) {
            restLines.push(curLn);
          } else {
            restLines.push(indent + '  ' + curLn.trim());
          }
        }
        itemsOut.push(restLines.length ? (line0 + '\n' + restLines.join('\n')) : line0);
      }
      if (!itemsOut.length) return '';
      return (stateCtx.listDepth > 0 ? '\n' : '\n\n') + itemsOut.join('\n') + (stateCtx.listDepth > 0 ? '' : '\n\n');
    }

    if (tag === 'p') {
      var pTxt = renderChildrenMd(node, stateCtx);
      // В user-query пустые <p class="query-text-line"></p> обозначают пустую строку между абзацами
      if (stateCtx.isUser && node.classList && node.classList.contains('query-text-line')) {
        var cleanLine = pTxt.replace(/[ \t]+$/g, '');
        return cleanLine + '\n';
      }
      var pTrim = pTxt.trim();
      if (!pTrim) return '';
      return (stateCtx.listDepth > 0 ? '' : '\n\n') + pTrim + (stateCtx.listDepth > 0 ? '\n' : '\n\n');
    }

    if (tag === 'div' || tag === 'section' || tag === 'article' || tag === 'header' || tag === 'footer') {
      var dInner = renderChildrenMd(node, stateCtx);
      if (!dInner) return '';
      if (dInner.charAt(0) === '\n' || dInner.charAt(dInner.length - 1) === '\n') return dInner;
      return dInner + '\n';
    }

    return renderChildrenMd(node, stateCtx);
  }

  function extractNodeText(el, isUser) {
    if (!el) return '';
    var md = domToMarkdown(el, { listDepth: 0, isUser: !!isUser, inTable: false });
    return String(md || '')
      .replace(/^(?:You said|Вы сказали|Gemini said|Gemini сказал)\s*[:\n]?\s*/i, '')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  function extractAttachments(node, role) {
    if (!node || !node.querySelectorAll) return [];
    var markers = [];
    if (role === 'user') {
      var previews = node.querySelectorAll('user-query-file-preview');
      if (previews && previews.length) {
        for (var i = 0; i < previews.length; i++) {
          var pv = previews[i];
          var fileWrap = pv.querySelector('[data-test-id="uploaded-file"], .new-file-preview-container');
          if (fileWrap) {
            var fileBtn = fileWrap.querySelector('button[aria-label]');
            var lbl = fileWrap.querySelector('[data-test-id="filename-label"], .filename-label');
            var fname = ((fileBtn && fileBtn.getAttribute('aria-label')) || (lbl && lbl.textContent) || '').replace(/\s+/g, ' ').trim();
            markers.push(fname ? ('[Вложение: ' + fname + ']') : '[Вложение]');
            continue;
          }
          var upImg = pv.querySelector('img[data-test-id="uploaded-img"], .preview-image-button img, img.preview-image');
          if (upImg) {
            markers.push('[Изображение]');
            continue;
          }
          var anyLabel = (pv.textContent || '').replace(/\s+/g, ' ').trim();
          markers.push(anyLabel ? ('[Вложение: ' + anyLabel.slice(0, 80) + ']') : '[Вложение]');
        }
      } else {
        // Фоллбэк, если превью отрендерено без тега user-query-file-preview
        var imgs = node.querySelectorAll('img[data-test-id="uploaded-img"], .preview-image-button img');
        for (var im = 0; im < imgs.length; im++) markers.push('[Изображение]');
        var files = node.querySelectorAll('[data-test-id="uploaded-file"]');
        for (var fi = 0; fi < files.length; fi++) {
          var fb = files[fi].querySelector('button[aria-label]');
          var fn = ((fb && fb.getAttribute('aria-label')) || files[fi].textContent || '').replace(/\s+/g, ' ').trim();
          markers.push(fn ? ('[Вложение: ' + fn + ']') : '[Вложение]');
        }
      }
    } else {
      // Для model-response собираем сгенерированные/встроенные изображения, если они есть вне текста
      var mImgs = node.querySelectorAll('generated-image img, single-image img, .response-image img, .image-container img');
      for (var mi = 0; mi < mImgs.length; mi++) {
        var alt = (mImgs[mi].getAttribute('alt') || '').trim();
        markers.push(alt && alt.length < 80 ? ('[Изображение: ' + alt + ']') : '[Изображение]');
      }
    }
    return markers;
  }

  function findMessageNodes() {
    var primary = document.querySelectorAll('user-query, model-response');
    if (primary && primary.length) return primary;
    var byRole = document.querySelectorAll('[data-message-author-role]');
    if (byRole && byRole.length) return byRole;
    var fallback = document.querySelectorAll(
      '.conversation-container [data-test-id*="user-query"], .conversation-container [data-test-id*="model-response"], ' +
      '.user-query-container, .model-response-container, [class*="user-message"], [class*="model-message"], [class*="assistant-message"]'
    );
    return fallback;
  }

  function getMessageDomKey(node, role, txt) {
    var domId = (node.getAttribute && (node.getAttribute('data-message-id') || node.id)) || '';
    var turnEl = node.closest ? node.closest('.conversation-container[id], [data-turn-id]') : null;
    var turnId = turnEl ? (turnEl.id || (turnEl.getAttribute && turnEl.getAttribute('data-turn-id')) || '') : '';
    if (domId) return role + '#id:' + domId;
    if (turnId) return role + '#turn:' + turnId;
    var norm = String(txt || '').replace(/\s+/g, ' ').trim();
    return role + '|' + norm.length + '|' + norm.slice(0, 80) + '|' + norm.slice(-40);
  }

  function extractSingleMessage(node) {
    if (!node) return null;
    var tag = (node.tagName || '').toLowerCase();
    var dataRole = (node.getAttribute && node.getAttribute('data-message-author-role') || '').toLowerCase();
    var testId = (node.getAttribute && node.getAttribute('data-test-id') || '').toLowerCase();
    var cls = typeof node.className === 'string' ? node.className.toLowerCase() : '';
    var role = 'model';
    if (
      tag === 'user-query' ||
      dataRole === 'user' ||
      testId.indexOf('user') >= 0 ||
      cls.indexOf('user-query') >= 0 ||
      cls.indexOf('user-message') >= 0
    ) {
      role = 'user';
    }
    var attachments = extractAttachments(node, role);
    var txt = '';
    if (role === 'user') {
      var uEl = (node.querySelector && node.querySelector('.query-text, [data-test-id="query-text"], .user-query-bubble-with-background')) || null;
      if (uEl) {
        txt = extractNodeText(uEl, true);
      } else {
        // Если query-text отсутствует (например, сообщение только с вложением), проверяем fallback без file-preview
        txt = extractNodeText(node, true);
      }
    } else {
      var mEl = (node.querySelector && node.querySelector('.markdown, message-content, .model-response-text, [data-test-id="model-response-text"]')) || node;
      txt = extractNodeText(mEl, false);
    }
    if (attachments.length) {
      var attBlock = attachments.join(' ');
      if (!txt) {
        txt = attBlock;
      } else if (txt.indexOf(attBlock) < 0) {
        txt = attBlock + '\n\n' + txt;
      }
    }
    if (!txt) return null;
    var key = getMessageDomKey(node, role, txt);
    return { role: role, text: txt, key: key };
  }

  function collectVisibleMessages() {
    var nodes = findMessageNodes();
    var out = [];
    for (var i = 0; i < nodes.length; i++) {
      var m = extractSingleMessage(nodes[i]);
      if (m) out.push(m);
    }
    return out;
  }

  function findChatScroller() {
    var nodes = findMessageNodes();
    var msg = nodes && nodes.length ? nodes[0] : null;
    // 1. Самый надёжный способ: поднимаемся от первого сообщения чата к ближайшему скроллируемому предку
    // (исключает попадание в infinite-scroller боковой панели со списком чатов!)
    if (msg) {
      var cur = msg.parentElement;
      var bestFallback = null;
      while (cur && cur !== document.body && cur !== document.documentElement) {
        var tag = (cur.tagName || '').toLowerCase();
        var testId = (cur.getAttribute && cur.getAttribute('data-test-id')) || '';
        var st = getComputedStyle(cur);
        var isScrollableStyle = st.overflowY === 'auto' || st.overflowY === 'scroll';
        if (testId === 'chat-history-container' || (tag === 'infinite-scroller' && (isScrollableStyle || cur.scrollHeight >= cur.clientHeight))) {
          return cur;
        }
        if (isScrollableStyle && cur.scrollHeight > cur.clientHeight + 10) {
          return cur;
        }
        if (!bestFallback && isScrollableStyle) bestFallback = cur;
        cur = cur.parentElement;
      }
      if (bestFallback) return bestFallback;
    }
    // 2. Прямые селекторы именно контейнера истории чата (не общий infinite-scroller!)
    var direct = document.querySelector(
      'infinite-scroller[data-test-id="chat-history-container"], [data-test-id="chat-history-container"], infinite-scroller.chat-history, .chat-history-scroll-container infinite-scroller'
    );
    if (direct) return direct;
    return document.scrollingElement || document.documentElement;
  }

  function hasTopLoadingSpinner(scroller) {
    if (!scroller || !scroller.querySelector) return false;
    var sp = scroller.querySelector('mat-spinner, mat-progress-spinner, [role="progressbar"], .loading-spinner, .loading-indicator');
    return !!(sp && sp.offsetParent !== null);
  }

  /** Инкрементально собирает всю историю чата при прокрутке вверх (защита от виртуализации, медленной подгрузки и смены чата). */
  async function loadFullChatHistory(targetCount, expectedChatId) {
    var targetChatId = normalizeChatId(expectedChatId) || getCurrentChatId();
    function checkChatChanged() {
      if (!targetChatId) return null;
      var actualChatId = getCurrentChatId();
      if (actualChatId !== targetChatId) {
        return {
          ok: false,
          aborted: true,
          reason: 'chat_changed',
          expectedChatId: targetChatId,
          actualChatId: actualChatId,
        };
      }
      return null;
    }

    var startMismatch = checkChatChanged();
    if (startMismatch) return startMismatch;

    historyLoadingInFlight = true;
    var scroller = findChatScroller();
    var collected = [];
    var keyIndex = {};
    var abortedRes = null;

    function mergeBatch(batch, prependMode) {
      var added = 0;
      if (!prependMode || !collected.length) {
        for (var i = 0; i < batch.length; i++) {
          var item = batch[i];
          if (!keyIndex[item.key]) {
            keyIndex[item.key] = true;
            collected.push(item);
            added++;
          }
        }
        return added;
      }
      // Если текущий DOM содержит весь чат целиком (первый и последний уже известные ключи внутри batch),
      // доверяем точному хронологическому порядку DOM и аккуратно дополняем уникальные верхние узлы
      var firstOverlap = -1;
      for (var j = 0; j < batch.length; j++) {
        if (keyIndex[batch[j].key]) { firstOverlap = j; break; }
      }
      var prefix = [];
      var suffix = [];
      var splitAt = firstOverlap >= 0 ? firstOverlap : batch.length;
      for (var a = 0; a < splitAt; a++) {
        if (!keyIndex[batch[a].key]) {
          keyIndex[batch[a].key] = true;
          prefix.push(batch[a]);
          added++;
        }
      }
      for (var b = splitAt; b < batch.length; b++) {
        if (!keyIndex[batch[b].key]) {
          keyIndex[batch[b].key] = true;
          suffix.push(batch[b]);
          added++;
        }
      }
      if (prefix.length) collected = prefix.concat(collected);
      if (suffix.length) collected = collected.concat(suffix);
      return added;
    }

    var initialBatch = collectVisibleMessages();
    startMismatch = checkChatChanged();
    if (startMismatch) {
      historyLoadingInFlight = false;
      return startMismatch;
    }
    mergeBatch(initialBatch, false);
    if (!scroller) {
      historyLoadingInFlight = false;
      return { ok: true, aborted: false, chatId: targetChatId || getCurrentChatId(), messages: collected };
    }

    var origScrollTop = scroller.scrollTop;
    var wasNearBottom = (scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight) < 120;
    var startedAt = Date.now();
    var MAX_DURATION_MS = 45000;
    var MAX_STEPS = 60;
    var stableRounds = 0;

    try {
      for (var step = 0; step < MAX_STEPS; step++) {
        abortedRes = checkChatChanged();
        if (abortedRes) return abortedRes;
        if (targetCount > 0 && collected.length >= targetCount) break;
        if (Date.now() - startedAt > MAX_DURATION_MS) break;

        var beforeNodes = findMessageNodes();
        var beforeNodeCount = beforeNodes.length;
        var beforeFirstKey = beforeNodes.length
          ? getMessageDomKey(beforeNodes[0], (beforeNodes[0].tagName || '').toLowerCase() === 'user-query' ? 'user' : 'model', '')
          : '';
        var prevScrollHeight = scroller.scrollHeight;

        // Если уже упёрлись в 0 на прошлой попытке — слегка дёргаем скролл, чтобы гарантированно разбудить infinite-scroller
        if (scroller.scrollTop <= 2 && stableRounds > 0 && scroller.scrollHeight > scroller.clientHeight + 20) {
          scroller.scrollTop = Math.min(40, scroller.scrollHeight - scroller.clientHeight);
          scroller.dispatchEvent(new Event('scroll', { bubbles: true }));
          await new Promise(function (r) { setTimeout(r, 80); });
          abortedRes = checkChatChanged();
          if (abortedRes) return abortedRes;
        }
        scroller.scrollTop = 0;
        scroller.dispatchEvent(new Event('scroll', { bubbles: true }));

        // Адаптивное ожидание подгрузки верхнего батча: реагируем быстро на появление новых узлов,
        // но даём достаточно времени (до 1.4с) на медленный сетевой ответ или спиннер
        var changed = false;
        var waitLimit = stableRounds === 0 ? 1100 : 1400;
        var waited = 0;
        while (waited < waitLimit) {
          await new Promise(function (r) { setTimeout(r, 150); });
          waited += 150;
          abortedRes = checkChatChanged();
          if (abortedRes) return abortedRes;
          var curNodes = findMessageNodes();
          var curFirstKey = curNodes.length
            ? getMessageDomKey(curNodes[0], (curNodes[0].tagName || '').toLowerCase() === 'user-query' ? 'user' : 'model', '')
            : '';
          var hGrew = scroller.scrollHeight > prevScrollHeight + 20;
          var topChanged = curFirstKey !== beforeFirstKey || curNodes.length > beforeNodeCount;
          if (topChanged || hGrew) {
            changed = true;
            // Даём Angular короткую паузу дорендерить содержимое новых узлов и дождаться исчезновения спиннера
            await new Promise(function (r) { setTimeout(r, 160); });
            abortedRes = checkChatChanged();
            if (abortedRes) return abortedRes;
            break;
          }
          if (hasTopLoadingSpinner(scroller) && waited >= waitLimit - 150 && waitLimit < 3200) {
            waitLimit += 600;
          }
        }

        abortedRes = checkChatChanged();
        if (abortedRes) return abortedRes;
        var visibleBatch = collectVisibleMessages();
        abortedRes = checkChatChanged();
        if (abortedRes) return abortedRes;
        var added = mergeBatch(visibleBatch, true);
        var spinnerNow = hasTopLoadingSpinner(scroller);
        if (added > 0 || changed || spinnerNow) {
          stableRounds = 0;
          if (collected.length >= 10) {
            send({ cmd: 'exportProgress', count: collected.length, step: step + 1 });
          }
        } else {
          stableRounds++;
          if (stableRounds >= 3 && scroller.scrollTop <= 5 && !spinnerNow) {
            break;
          }
        }
      }
      // Финальный проход сбора, чтобы ничего не упустить после последней стабилизации
      abortedRes = checkChatChanged();
      if (abortedRes) return abortedRes;
      var finalBatch = collectVisibleMessages();
      abortedRes = checkChatChanged();
      if (abortedRes) return abortedRes;
      mergeBatch(finalBatch, true);
    } finally {
      historyLoadingInFlight = false;
      // Возвращаем скролл в исходную позицию только если пользователь остался в том же чате
      if (!abortedRes && !checkChatChanged()) {
        try {
          scroller.scrollTop = wasNearBottom ? scroller.scrollHeight : Math.min(origScrollTop, scroller.scrollHeight);
        } catch (e) { /* ignore */ }
      }
    }
    var endMismatch = checkChatChanged();
    if (endMismatch) return endMismatch;
    return {
      ok: true,
      aborted: false,
      chatId: targetChatId || getCurrentChatId(),
      messages: collected,
    };
  }

  async function extractCurrentChat(depth, expectedChatId) {
    var targetChatId = normalizeChatId(expectedChatId) || getCurrentChatId();
    if (targetChatId) {
      var preActual = getCurrentChatId();
      if (preActual !== targetChatId) {
        return {
          ok: false,
          aborted: true,
          reason: 'chat_changed',
          expectedChatId: targetChatId,
          actualChatId: preActual,
        };
      }
    }
    var needAll = !depth || depth <= 0;
    var historyRes = await loadFullChatHistory(needAll ? 0 : depth, targetChatId);
    if (!historyRes || historyRes.aborted || historyRes.ok === false) {
      return {
        ok: false,
        aborted: true,
        reason: (historyRes && historyRes.reason) || 'chat_changed',
        expectedChatId: (historyRes && historyRes.expectedChatId) || targetChatId,
        actualChatId: (historyRes && historyRes.actualChatId) || getCurrentChatId(),
      };
    }
    var actualAfter = getCurrentChatId();
    if (targetChatId && actualAfter !== targetChatId) {
      return {
        ok: false,
        aborted: true,
        reason: 'chat_changed',
        expectedChatId: targetChatId,
        actualChatId: actualAfter,
      };
    }
    var chat = detectCurrentChat();
    var validatedChatId = chat.id || actualAfter || '';
    if (targetChatId && validatedChatId !== targetChatId) {
      return {
        ok: false,
        aborted: true,
        reason: 'chat_changed',
        expectedChatId: targetChatId,
        actualChatId: validatedChatId,
      };
    }
    var collected = Array.isArray(historyRes.messages) ? historyRes.messages : [];
    var messages = collected.map(function (m) { return { role: m.role, text: m.text }; });
    if (depth && depth > 0 && messages.length > depth) {
      messages = messages.slice(-depth);
    }
    return {
      ok: true,
      aborted: false,
      id: validatedChatId,
      chatId: validatedChatId,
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

  function findSendButtonRaw() {
    var sels = [
      'button.send-button',
      'button[aria-label*="Send"]',
      'button[aria-label*="Отправить"]',
      'button[data-test-id="send-button"]',
    ];
    for (var i = 0; i < sels.length; i++) {
      var btn = document.querySelector(sels[i]);
      if (btn && btn.offsetParent !== null) return btn;
    }
    return null;
  }

  function findSendButton() {
    var btn = findSendButtonRaw();
    if (!btn) return null;
    if (btn.disabled || btn.getAttribute('aria-disabled') === 'true') return null;
    return btn;
  }

  function isSendDisabledNow() {
    var btn = findSendButtonRaw();
    if (!btn) return false;
    return !!(btn.disabled || btn.getAttribute('aria-disabled') === 'true');
  }

  function detectLimitAlertText() {
    var sels = '[role="alert"], .mat-mdc-snack-bar-container, .mdc-snackbar, [role="dialog"], mat-dialog-container, [data-test-id*="limit"], [class*="limit-banner"], [class*="quota-banner"]';
    var els = document.querySelectorAll(sels);
    var re = /(достигли лимита|превышен лимит|лимит исчерпан|достигнут лимит|reached your limit|usage limit|out of .*limit|upgrade to|повторите позже|try again later|limit reached|you've reached|quota exceeded|something went wrong)/i;
    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      if (!el || el.offsetParent === null) continue;
      if (el.id === HOST_ID || el.id === TRIGGER_HOST_ID || (el.closest && el.closest('#' + HOST_ID + ', #' + TRIGGER_HOST_ID))) continue;
      var t = (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
      if (t && t.length < 400 && re.test(t)) return t;
    }
    return '';
  }

  function applyHandoff(promptText, autoSend, hasAttachedFile, expectedChatId) {
    var guardChatId = normalizeChatId(expectedChatId);
    return new Promise(function (resolve) {
      var tries = 0;
      var timer = setInterval(function () {
        if (guardChatId && getCurrentChatId() !== guardChatId) {
          clearInterval(timer);
          resolve(false);
          return;
        }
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
        if (guardChatId && getCurrentChatId() !== guardChatId) {
          resolve(false);
          return;
        }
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
            var sendTries = 0;
            var maxSendTries = hasAttachedFile ? 8 : 5;
            var firstDelay = hasAttachedFile ? 1200 : 350;
            var tryClickSend = function () {
              if (guardChatId && getCurrentChatId() !== guardChatId) {
                resolve(false);
                return;
              }
              sendTries++;
              var btn = findSendButton();
              if (btn) {
                btn.click();
                resolve(true);
                return;
              }
              if (sendTries >= maxSendTries) {
                resolve(false);
                return;
              }
              setTimeout(tryClickSend, 350);
            };
            setTimeout(tryClickSend, firstDelay);
          } else {
            resolve(true);
          }
        } catch (e) {
          resolve(false);
        }
      }, 500);
    });
  }

  /* ---------- детектор активности (promptBusy) и статуса ответов ---------- */
  var lastBusy = false;

  function isElementVisible(el) {
    if (!el) return false;
    if (el.offsetParent !== null) return true;
    try {
      var r = el.getBoundingClientRect();
      return r && r.width > 0 && r.height > 0;
    } catch (e) {
      return false;
    }
  }

  function hasCompletedResponseMarker(mrNode) {
    if (!mrNode || !mrNode.querySelector) return false;
    if (mrNode.querySelector('.response-footer.complete')) return true;
    var act = mrNode.querySelector(
      'message-actions copy-button, message-actions thumb-up-button, message-actions thumb-down-button, ' +
      'message-actions [data-test-id="thumb-up-button"], message-actions [data-test-id="copy-button"], ' +
      'message-actions button'
    );
    return !!(act && isElementVisible(act));
  }

  function getChatMeta() {
    var chat = detectCurrentChat();
    var visibleMsgs = collectVisibleMessages();
    var userMsgCount = 0;
    for (var i = 0; i < visibleMsgs.length; i++) {
      if (visibleMsgs[i] && visibleMsgs[i].role === 'user') userMsgCount++;
    }
    var realMsgCount = visibleMsgs.length;
    // Пустой /app (или экран приветствия без реальных сообщений пользователя) не должен запускать перенос контекста
    var isEmptyChat = realMsgCount === 0 || userMsgCount === 0;
    var limitBanner = detectLimitAlertText();
    var composerBox = findComposer();
    var composerDisabled = !composerBox || (isSendDisabledNow() && !!(composerBox.innerText || composerBox.value || '').trim());
    return {
      id: chat.id,
      title: chat.title || 'Чат Gemini',
      url: location.href,
      msgCount: realMsgCount,
      userMsgCount: userMsgCount,
      isEmptyChat: isEmptyChat,
      limitBanner: !!limitBanner,
      limitText: limitBanner,
      composerDisabled: composerDisabled,
    };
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

  function findModelResponseNodes() {
    var primary = document.querySelectorAll('model-response');
    if (primary && primary.length) return primary;
    var byRole = document.querySelectorAll('[data-message-author-role="model"], [data-message-author-role="assistant"]');
    if (byRole && byRole.length) return byRole;
    return document.querySelectorAll('.conversation-container [data-test-id*="model-response"]');
  }

  function readModelResponseText(node) {
    if (!node) return '';
    var target = (node.querySelector && node.querySelector('.markdown, message-content, .model-response-text, [data-test-id="model-response-text"]')) || node;
    return extractNodeText(target, false);
  }

  /** Запрашивает у самого Gemini полный семантический AI-бриф всего чата и ждёт готовый ответ (языконезависимо, с защитой от смены чата). */
  async function generateAiBrief(promptText, expectedChatId) {
    aiBriefInFlight = true;
    var targetChatId = normalizeChatId(expectedChatId) || getCurrentChatId();
    function checkChatStillMatches() {
      if (!targetChatId) return null;
      var actualChatId = getCurrentChatId();
      if (actualChatId !== targetChatId) {
        return {
          ok: false,
          reason: 'chat_changed',
          expectedChatId: targetChatId,
          actualChatId: actualChatId,
        };
      }
      return null;
    }
    try {
      var mismatch = checkChatStillMatches();
      if (mismatch) return mismatch;

      var metaBefore = getChatMeta();
      if (metaBefore.isEmptyChat) return { ok: false, reason: 'empty_chat' };
      if (detectLimitAlertText()) return { ok: false, reason: 'limit_banner' };
      await trySwitchToFastModel();
      mismatch = checkChatStillMatches();
      if (mismatch) return mismatch;
      if (detectLimitAlertText()) return { ok: false, reason: 'limit_banner' };

      var prevNodes = findModelResponseNodes();
      var prevCount = prevNodes.length;
      var prevLastNode = prevCount > 0 ? prevNodes[prevCount - 1] : null;
      var sent = await applyHandoff(promptText, true, false, targetChatId);
      mismatch = checkChatStillMatches();
      if (mismatch) return mismatch;
      if (!sent) return { ok: false, reason: 'send_disabled_or_not_found' };

      // 1. Ждём старта генерации или появления нового model-response (до 12 сек), мгновенно реагируя на баннер лимита и смену чата
      var started = false;
      for (var w = 0; w < 24; w++) {
        await new Promise(function (r) { setTimeout(r, 500); });
        mismatch = checkChatStillMatches();
        if (mismatch) return mismatch;
        if (detectLimitAlertText()) return { ok: false, reason: 'limit_banner' };
        var wNodes = findModelResponseNodes();
        var wLast = wNodes.length > 0 ? wNodes[wNodes.length - 1] : null;
        if (isPromptBusyNow() || wNodes.length > prevCount || (wLast && wLast !== prevLastNode)) {
          started = true;
          break;
        }
      }
      if (!started) {
        mismatch = checkChatStillMatches();
        if (mismatch) return mismatch;
        return { ok: false, reason: 'no_response_started' };
      }

      // 2. Ждём окончания генерации и стабилизации текста (до 45 сек, шаг 500мс)
      // Определение завершения не зависит от языка интерфейса: опираемся на структурные признаки
      // (появление message-actions / .response-footer.complete), исчезновение кнопки остановки и стабильность текста
      var lastTxt = '';
      var stableTicks = 0;
      var shortStableTicks = 0;
      var errRe = /(достигли лимита|превышен лимит|лимит исчерпан|reached your limit|usage limit|quota exceeded|something went wrong|что-то пошло не так|повторите позже|try again later)/i;
      for (var s = 0; s < 90; s++) {
        await new Promise(function (r) { setTimeout(r, 500); });
        mismatch = checkChatStillMatches();
        if (mismatch) return mismatch;
        if (detectLimitAlertText()) return { ok: false, reason: 'limit_banner' };
        var curNodes = findModelResponseNodes();
        var candNode = curNodes.length > 0 ? curNodes[curNodes.length - 1] : null;
        var lastNode = (candNode && (curNodes.length > prevCount || candNode !== prevLastNode)) ? candNode : null;
        // Перед чтением текста из lastNode — повторная проверка принадлежности чату
        mismatch = checkChatStillMatches();
        if (mismatch) return mismatch;
        var curTxt = lastNode ? readModelResponseText(lastNode) : '';
        var busyNow = isPromptBusyNow();
        var completedNow = lastNode ? hasCompletedResponseMarker(lastNode) : false;

        if (curTxt.length >= 40) {
          shortStableTicks = 0;
          if (curTxt === lastTxt) {
            stableTicks++;
            // Готовность: (структурный маркер завершения + ~1.5с стабильности) ИЛИ (!busy + ~2.5с) ИЛИ (~5с неизменного текста >= 80 символов)
            var doneByMarker = completedNow && stableTicks >= 3;
            var doneByIdle = !busyNow && stableTicks >= 5;
            var doneByLongStable = curTxt.length >= 80 && stableTicks >= 10;
            if (doneByMarker || doneByIdle || doneByLongStable) {
              mismatch = checkChatStillMatches();
              if (mismatch) return mismatch;
              var finalTxt = lastNode ? readModelResponseText(lastNode) : curTxt;
              mismatch = checkChatStillMatches();
              if (mismatch) return mismatch;
              if (errRe.test(finalTxt) && finalTxt.length < 280) {
                return { ok: false, reason: 'limit_message' };
              }
              return { ok: true, briefText: finalTxt, chatId: targetChatId || getCurrentChatId() };
            }
          } else {
            stableTicks = 0;
            lastTxt = curTxt;
          }
        } else if ((completedNow || !busyNow) && curTxt.length > 0 && curTxt.length < 40) {
          // Короткий ответ/отказ (< 40 символов): быстро откатываемся на локальный CTX-1
          if (curTxt === lastTxt) {
            shortStableTicks++;
            if (shortStableTicks >= 4 || (shortStableTicks >= 2 && errRe.test(curTxt))) {
              return { ok: false, reason: 'short_error_response' };
            }
          } else {
            shortStableTicks = 1;
            lastTxt = curTxt;
          }
        } else {
          stableTicks = 0;
          shortStableTicks = 0;
          if (curTxt) lastTxt = curTxt;
        }
      }
      mismatch = checkChatStillMatches();
      if (mismatch) return mismatch;
      if (lastTxt.length >= 60) return { ok: true, briefText: lastTxt, chatId: targetChatId || getCurrentChatId() };
      return { ok: false, reason: 'timeout' };
    } catch (e) {
      return { ok: false, reason: String(e && e.message || e) };
    } finally {
      aiBriefInFlight = false;
    }
  }

  /** После автовозврата на исходный чат проверяет, догенерился ли уже отправленный AI-бриф в хвосте чата. */
  async function collectExistingAiBrief(expectedChatId, maxWaitMs) {
    var targetChatId = normalizeChatId(expectedChatId) || getCurrentChatId();
    function checkChat() {
      if (!targetChatId) return null;
      var actualChatId = getCurrentChatId();
      if (actualChatId !== targetChatId) {
        return {
          ok: false,
          reason: 'chat_changed',
          expectedChatId: targetChatId,
          actualChatId: actualChatId,
        };
      }
      return null;
    }

    var mismatch = checkChat();
    if (mismatch) return mismatch;

    var msgNodes = findMessageNodes();
    var foundServiceTail = false;
    for (var i = msgNodes.length - 1; i >= 0; i--) {
      var m = extractSingleMessage(msgNodes[i]);
      if (m && m.role === 'user') {
        foundServiceTail = isServicePromptText(m.text);
        break;
      }
    }
    if (!foundServiceTail) return { ok: false, reason: 'no_service_prompt_at_tail' };

    var errRe = /(достигли лимита|превышен лимит|лимит исчерпан|reached your limit|usage limit|quota exceeded|something went wrong|что-то пошло не так|повторите позже|try again later)/i;
    var deadline = Date.now() + (typeof maxWaitMs === 'number' && maxWaitMs > 0 ? maxWaitMs : 12000);
    var lastTxt = '';
    var stableTicks = 0;

    while (Date.now() <= deadline) {
      mismatch = checkChat();
      if (mismatch) return mismatch;
      if (detectLimitAlertText()) return { ok: false, reason: 'limit_banner' };

      var curMsgs = findMessageNodes();
      var tailModelNode = null;
      for (var k = curMsgs.length - 1; k >= 0; k--) {
        var tag = (curMsgs[k].tagName || '').toLowerCase();
        var dataRole = (curMsgs[k].getAttribute && curMsgs[k].getAttribute('data-message-author-role') || '').toLowerCase();
        var isUser = tag === 'user-query' || dataRole === 'user';
        if (isUser) {
          var uMsg = extractSingleMessage(curMsgs[k]);
          if (!uMsg || !isServicePromptText(uMsg.text)) {
            return { ok: false, reason: 'no_service_prompt_at_tail' };
          }
          break;
        }
        if (!tailModelNode) tailModelNode = curMsgs[k];
      }

      mismatch = checkChat();
      if (mismatch) return mismatch;

      var curTxt = tailModelNode ? readModelResponseText(tailModelNode) : '';
      var busyNow = isPromptBusyNow();
      var completedNow = tailModelNode ? hasCompletedResponseMarker(tailModelNode) : false;

      if (curTxt.length >= 40) {
        if (completedNow && !busyNow) {
          if (curTxt === lastTxt || stableTicks >= 1) {
            mismatch = checkChat();
            if (mismatch) return mismatch;
            var finalTxt = readModelResponseText(tailModelNode);
            mismatch = checkChat();
            if (mismatch) return mismatch;
            if (errRe.test(finalTxt) && finalTxt.length < 280) {
              return { ok: false, reason: 'limit_message' };
            }
            return { ok: true, briefText: finalTxt, chatId: targetChatId || getCurrentChatId() };
          }
          lastTxt = curTxt;
          stableTicks++;
        } else if (curTxt === lastTxt) {
          stableTicks++;
          if ((completedNow && stableTicks >= 2) || (!busyNow && stableTicks >= 4)) {
            mismatch = checkChat();
            if (mismatch) return mismatch;
            var finalTxt2 = readModelResponseText(tailModelNode);
            mismatch = checkChat();
            if (mismatch) return mismatch;
            if (errRe.test(finalTxt2) && finalTxt2.length < 280) {
              return { ok: false, reason: 'limit_message' };
            }
            return { ok: true, briefText: finalTxt2, chatId: targetChatId || getCurrentChatId() };
          }
        } else {
          lastTxt = curTxt;
          stableTicks = 0;
        }
      } else if (!busyNow && !tailModelNode) {
        stableTicks++;
        if (stableTicks >= 3) return { ok: false, reason: 'no_brief_response' };
      }

      await new Promise(function (r) { setTimeout(r, 400); });
    }

    mismatch = checkChat();
    if (mismatch) return mismatch;
    if (lastTxt.length >= 60 && !errRe.test(lastTxt)) {
      return { ok: true, briefText: lastTxt, chatId: targetChatId || getCurrentChatId() };
    }
    return { ok: false, reason: 'brief_not_ready' };
  }

  function isPromptBusyNow() {
    var stopBtn = document.querySelector(
      'button.stop-button, [data-test-id="stop-button"], button.send-button.stop, ' +
      'button[aria-label*="Stop" i], button[aria-label*="Остановить" i], button[aria-label*="Прервать" i]'
    );
    if (stopBtn && isElementVisible(stopBtn)) return true;
    // Структурная проверка иконки stop внутри кнопки композитора (не зависит от языка aria-label)
    var stopIcon = document.querySelector(
      'button.send-button mat-icon[fonticon="stop"], button.send-button mat-icon[data-mat-icon-name="stop"], ' +
      '.input-area-container mat-icon[fonticon="stop"], .input-area-container mat-icon[data-mat-icon-name="stop"]'
    );
    return !!(stopIcon && isElementVisible(stopIcon));
  }

  function reportPageInfo() {
    var chat = detectCurrentChat();
    var slotInfo = detectAuthUserInfo();
    var emailInfo = detectEmailInfo();
    send({
      cmd: 'pageInfo',
      url: location.href,
      authUser: slotInfo.authUser,
      hasExplicitSlot: slotInfo.hasExplicitSlot,
      workspaceDomain: slotInfo.workspaceDomain,
      workspacePlan: detectWorkspacePlanHint(),
      email: emailInfo.email,
      fromWiz: emailInfo.fromWiz,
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
      if (!b && window.__gemHookHandlers && typeof window.__gemHookHandlers.onPromptCompleted === 'function') {
        setTimeout(function () {
          if (window.__gemHookHandlers && !isPromptBusyNow()) {
            window.__gemHookHandlers.onPromptCompleted();
          }
        }, 900);
      }
    }
  }, 1500);

  var exhaustedTick = 0;
  var exhaustedUiTimer = setInterval(function () {
    exhaustedTick = (exhaustedTick + 1) % 30;
    if (exhaustedTick === 0 && (current.accounts || []).some(function (a) { return !!a.exhaustedUntil; })) {
      render();
    }
  }, 1000);

  var infoTimer = setInterval(reportPageInfo, 5000);
  setTimeout(reportPageInfo, 800);

  function sendHeartbeatPing() {
    var hasBinding = typeof window.__gemSwitcherSend === 'function';
    if (!hasBinding) {
      if (daemonAlive) {
        daemonAlive = false;
        render();
      }
      return false;
    }
    try {
      window.__gemSwitcherSend(JSON.stringify({ cmd: 'ping', ts: Date.now() }));
      return true;
    } catch (e) {
      if (daemonAlive) {
        daemonAlive = false;
        render();
      }
      return false;
    }
  }

  function onVisibilityOrFocus() {
    var now = Date.now();
    lastHeartbeatTickAt = now;
    if (document.hidden || document.visibilityState === 'hidden') return;
    // Grace-период после разворачивания/фокуса: троттлинг фонового setInterval не должен зажигать ложную плашку
    heartbeatGraceUntil = Math.max(heartbeatGraceUntil, now + HEARTBEAT_WAKE_GRACE_MS);
    sendHeartbeatPing();
  }
  document.addEventListener('visibilitychange', onVisibilityOrFocus);
  window.addEventListener('focus', onVisibilityOrFocus);

  var heartbeatTimer = setInterval(function () {
    var now = Date.now();
    var tickGap = now - lastHeartbeatTickAt;
    lastHeartbeatTickAt = now;

    // Пока окно свёрнуто/скрыто — паузим таймаут heartbeat (Chromium душит фоновые таймеры)
    if (document.hidden || document.visibilityState === 'hidden') return;

    // Если таймер проснулся после сильного троттлинга или сна ОС — даём grace-период и шлём мгновенный ping
    if (tickGap > HEARTBEAT_INTERVAL_MS * 2.5) {
      heartbeatGraceUntil = Math.max(heartbeatGraceUntil, now + HEARTBEAT_WAKE_GRACE_MS);
    }

    if (!sendHeartbeatPing()) return;

    if (now >= heartbeatGraceUntil && (now - lastDaemonPongAt > HEARTBEAT_TIMEOUT_MS)) {
      if (daemonAlive) {
        daemonAlive = false;
        render();
      }
    }
  }, HEARTBEAT_INTERVAL_MS);

  async function copyToClipboardInPage(text) {
    var s = String(text == null ? '' : text);
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(s);
        return true;
      }
    } catch (e) { /* fallback execCommand */ }
    try {
      var ta = document.createElement('textarea');
      ta.value = s;
      ta.setAttribute('readonly', '');
      ta.style.cssText = 'position:fixed;left:-9999px;top:-9999px;opacity:0;';
      (document.body || document.documentElement).appendChild(ta);
      ta.focus();
      ta.select();
      var ok = document.execCommand('copy');
      ta.remove();
      return !!ok;
    } catch (e) {
      return false;
    }
  }

  /* ---------- сортировка и рендер 1 в 1 с Antigravity ---------- */
  function pctOf(q) {
    return q && q.pct != null ? q.pct : -1;
  }

  function resetOf(q) {
    var t = q && q.reset ? Date.parse(q.reset) : NaN;
    return isNaN(t) ? Infinity : t;
  }

  function sortWeight(a, mode) {
    if (!a || a.sessionExpired || a.needsLogin || a.needsActivation) return -3;
    if (isExhausted(a)) return -0.5;
    if (isCorporateAccount(a) && a.estimated && pctOf(a.weekly) >= 0) {
      return pctOf(a.weekly);
    }
    var p = mode === 'weekly' ? pctOf(a.weekly) : pctOf(a.fiveh);
    if (p >= 0) return p;
    if (isCorporateAccount(a)) return 0.85;
    return -1;
  }

  function sortReset(a, mode) {
    if (!a || a.sessionExpired || a.needsLogin || a.needsActivation) return Infinity;
    if (isCorporateAccount(a) && a.estimated) {
      if (isExhausted(a)) {
        var cet = Date.parse(a.exhaustedUntil);
        if (isFinite(cet)) return cet;
      }
      var cwt = resetOf(a.weekly);
      return isFinite(cwt) ? cwt : Infinity;
    }
    var t = mode === 'resetweek' ? resetOf(a.weekly) : resetOf(a.fiveh);
    if (isFinite(t)) return t;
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
    if (isCorporateAccount(a) && isCorporateAccount(b)) {
      var sa = (a.estMeta && a.estMeta.stats) || {};
      var sb = (b.estMeta && b.estMeta.stats) || {};
      if ((sa.calls5h || 0) !== (sb.calls5h || 0)) return (sa.calls5h || 0) - (sb.calls5h || 0);
      if ((sa.callsWeek || 0) !== (sb.callsWeek || 0)) return (sa.callsWeek || 0) - (sb.callsWeek || 0);
    }
    return 0;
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
            '<span class="pbtn-group">' +
              '<button class="pbtn" id="copyChatMdBtn" title="Скопировать чат как Markdown в буфер обмена в 1 клик">Копировать MD</button>' +
              '<button class="pbtn" id="exportChatBtn" title="Сохранить выбранный чат в файл Markdown (.md)">Сохранить чат…</button>' +
            '</span>' +
          '</div>' +
          '<div class="plist">' + itemsHtml + '</div>' +
        '</div>' +
        '<div style="margin-top:5px;font-size:9.5px;color:var(--agp-muted)">Весь чат переносится временным файлом и сразу удаляется после отправки — история не сохраняется на диске.</div>';
    }

    var nextHpanelHtml =
      '<div class="hrow">' +
        '<span class="hlabel">Режим:</span>' +
        '<div class="seg">' +
          '<button data-hmode="off" class="' + (mode === 'off' ? 'on' : '') + '">Выкл</button>' +
          '<button data-hmode="current" class="' + (mode === 'current' ? 'on' : '') + '">Текущий</button>' +
          '<button data-hmode="pick" class="' + (mode === 'pick' ? 'on' : '') + '">Выбор чата</button>' +
        '</div>' +
        (mode !== 'pick'
          ? '<span class="pbtn-group">' +
              '<button class="pbtn" id="copyChatMdBtn" title="Скопировать текущий чат как Markdown в буфер обмена в 1 клик">Копировать MD</button>' +
              '<button class="pbtn" id="exportChatBtn" title="Сохранить текущий чат в файл Markdown (.md)">Сохранить чат…</button>' +
            '</span>'
          : '') +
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
      pickerHtml;

    if (nextHpanelHtml !== lastHpanelHtml) {
      var prevPlist = hpanel.querySelector('.plist');
      var prevPlistScroll = prevPlist ? prevPlist.scrollTop : 0;
      setHtml(hpanel, nextHpanelHtml);
      lastHpanelHtml = nextHpanelHtml;
      var newPlist = hpanel.querySelector('.plist');
      if (newPlist && prevPlistScroll > 0) newPlist.scrollTop = prevPlistScroll;
    }
  }

  function render() {
    // Сбрасываем выбранный чат при смене активного аккаунта
    var curActLow = String(current.active || '').toLowerCase();
    if (prevActiveForSelection && curActLow && prevActiveForSelection !== curActLow) {
      selectedChat = null;
    }
    if (curActLow) prevActiveForSelection = curActLow;

    wrap.classList.toggle('disconnected', !daemonAlive);
    connBar.classList.toggle('show', !daemonAlive);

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
      var hintText = prog.hint !== undefined
        ? prog.hint
        : ((prog.pct || 0) < 85 ? 'Не переключайте чат во время подготовки…' : '');
      setHtml(pbar,
        '<div class="pbar-top"><span>' + escapeHtml(prog.step || 'Выполняется перенос…') + '</span>' +
        '<span class="pbar-pct">' + (prog.pct || 0) + '%</span></div>' +
        '<div class="pbar-track"><div class="pbar-fill" style="width:' + Math.max(4, Math.min(100, prog.pct || 0)) + '%"></div></div>' +
        (hintText ? '<div class="pbar-hint">' + escapeHtml(hintText) + '</div>' : ''));
    } else {
      setHtml(pbar, '');
    }

    renderHandoffPanel();

    tipPayloads = [];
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
      var isWs = isCorporateAccount(a);
      var isEnterprise = isWs && isEnterpriseAccount(a);
      var ex = isExhausted(a);
      var hasConsumerOfficial = !a.estimated && (
        (a.fiveh && !a.fiveh.estimated && a.fiveh.pct != null) ||
        (a.weekly && !a.weekly.estimated && a.weekly.pct != null)
      );

      var slotTip = a.nativeId
        ? 'Нативный профиль Gemini (' + a.nativeId + ')'
        : 'Слот Google /u/' + (a.authUser >= 0 ? a.authUser : '?');
      var badgeText = a.tier || (isEnterprise ? 'Enterprise' : (isWs ? 'Workspace' : ''));
      var tierCls = a.tier === 'ULTRA'
        ? ' ultra'
        : (a.tier === 'PRO'
          ? ' pro'
          : (isEnterprise ? ' ent' : (isWs && !a.tier ? ' ws' : '')));
      var tierCrown = (!a.tier && isEnterprise) ? CROWN_ICON : '';
      var tierBadge = badgeText
        ? '<span class="tier' + tierCls + '" title="' + escapeHtml(slotTip) + '">' + tierCrown + escapeHtml(badgeText) + '</span>'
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
      } else if (isWs && !hasConsumerOfficial) {
        var wsWeekly = (a.weekly && a.weekly.pct != null)
          ? { pct: a.weekly.pct, reset: a.weekly.reset || '', estimated: true }
          : { pct: 1, reset: '', estimated: true };
        var wsAccRef = a.estimated ? a : Object.assign({}, a, { estimated: true, weekly: wsWeekly });
        var calls5h = (a.estMeta && a.estMeta.stats && a.estMeta.stats.calls5h) || 0;
        metersHtml = meter('нед', wsWeekly, {
          wide: true,
          account: wsAccRef,
          winKey: 'weekly',
          subBadge: 'за 5ч: ' + fmtReqs(calls5h),
        }) + (ex ? renderExhaustedLine(a) : '');
      } else {
        metersHtml = meter('5ч', a.fiveh, { account: a, winKey: 'fiveh' }) +
          meter('нед', a.weekly, { account: a, winKey: 'weekly' }) +
          (ex ? renderExhaustedLine(a) : '');
      }

      html +=
        '<div class="row' + (active ? ' active' : '') + (expired ? ' expired' : '') + '">' +
          '<div class="ava">' + escapeHtml(letter) + '</div>' +
          '<div class="body">' +
            '<div class="l1">' +
              '<span class="email" title="' + (hideEmails ? 'Адрес скрыт' : safeEmail + (a.nativeId ? ' (' + escapeHtml(a.nativeId) + ')' : ' (/u/' + (a.authUser >= 0 ? a.authUser : '?') + ')')) + '">' +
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
    if (html !== lastListHtml) {
      hideTooltip();
      var prevListScroll = list.scrollTop;
      setHtml(list, html);
      lastListHtml = html;
      if (prevListScroll > 0) list.scrollTop = prevListScroll;
    } else if (tipAnchor && tipAnchor.isConnected && tipEl.classList.contains('show')) {
      showTooltipFor(tipAnchor);
    }

    var nextNoteCls = 'note';
    var nextNoteHtml = '';
    if (current.error) {
      nextNoteCls = 'note show err';
      nextNoteHtml = '<div class="ntext">' + escapeHtml(current.error) + '</div><button class="nx" id="nx">×</button>';
    } else if (current.pendingSwitch) {
      nextNoteCls = 'note show warn';
      nextNoteHtml =
        '<div class="ntext">' + escapeHtml(current.warn || ('Переключение на ' + current.pendingSwitch.email + ' после завершения ответа.')) +
        '<div class="nactions">' +
          '<button class="nbtn pri" id="swNow">Переключить сейчас</button>' +
          '<button class="nbtn" id="swCancel">Отмена</button>' +
        '</div></div>';
    } else if (current.warn) {
      nextNoteCls = 'note show warn';
      nextNoteHtml = '<div class="ntext">' + escapeHtml(current.warn) + '</div><button class="nx" id="nx">×</button>';
    } else if (current.unbootstrappedSlot != null) {
      nextNoteCls = 'note show info';
      nextNoteHtml =
        '<div class="ntext">Обнаружен новый аккаунт Google (слот /u/' + escapeHtml(current.unbootstrappedSlot) + '), но сессия Gemini ещё не активирована.' +
        '<div class="nactions">' +
          '<button class="nbtn pri" id="actSlot">Активировать</button>' +
          '<button class="nbtn" id="actDismiss">Скрыть</button>' +
        '</div></div>';
    } else if (current.info) {
      nextNoteCls = 'note show info';
      nextNoteHtml = '<div class="ntext">' + escapeHtml(current.info) + '</div><button class="nx" id="nx">×</button>';
    }
    var noteKey = nextNoteCls + '|' + nextNoteHtml;
    if (noteKey !== lastNoteKey) {
      note.className = nextNoteCls;
      setHtml(note, nextNoteHtml);
      lastNoteKey = noteKey;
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
      var vStr = formatVersionLabel(current);
      if (current.updateChecking) vl.textContent = vStr + ' · проверяю…';
      else if (current.updateStatus) vl.textContent = vStr + ' · ' + current.updateStatus;
      else vl.textContent = vStr;
    }
    if (cu) cu.disabled = !!(current.updateChecking || current.updateBusy);

    renderTrigger(accounts, actLower);
    if (menuOpen) schedulePositionPopover();
  }

  function shortAccountLabel(email) {
    if (!email) return '';
    var at = email.indexOf('@');
    return at > 0 ? email.slice(0, at) : email;
  }

  function triggerDotClass(act, actEx, prog) {
    if (!daemonAlive) return 'warn';
    if (actEx) return 'lo';
    if (prog || current.switching || current.pendingSwitch || current.warn || (act && act.sessionExpired)) return 'warn';
    if (!act) return '';
    var actIsWs = isCorporateAccount(act);
    var actHasOfficialQ = !act.estimated && (
      (act.fiveh && !act.fiveh.estimated && act.fiveh.pct != null) ||
      (act.weekly && !act.weekly.estimated && act.weekly.pct != null)
    );
    var v = null;
    if (actIsWs && !actHasOfficialQ) {
      v = (act.weekly && act.weekly.pct != null) ? act.weekly.pct : 1;
    } else if (act.fiveh && act.fiveh.pct != null) {
      v = act.fiveh.pct;
    } else if (act.weekly && act.weekly.pct != null) {
      v = act.weekly.pct;
    }
    if (v == null || isNaN(v)) return '';
    if (v >= 0.5) return 'ok';
    if (v >= 0.2) return 'mid';
    return 'lo';
  }

  function renderTrigger(accountsArg, actLowerArg) {
    var accounts = accountsArg || sortedAccounts();
    var actLower = actLowerArg != null ? actLowerArg : String(current.active || '').toLowerCase();
    var act = accounts.filter(function (a) { return a.email.toLowerCase() === actLower; })[0];
    var actEx = !!(act && isExhausted(act));
    var prog = current.handoffProgress;
    var dotCls = triggerDotClass(act, actEx, prog);
    var tier = triggerTier;

    triggerBtn.classList.toggle('narrow', tier === 'narrow');
    triggerBtn.classList.toggle('open', menuOpen);

    var bodyHtml = '';
    var titleText = 'Переключатель аккаунтов Gemini';

    if (!daemonAlive) {
      bodyHtml = '<span class="twarn">' + (tier === 'narrow' ? 'Нет связи' : 'Нет связи с демоном') + '</span>';
      titleText = 'Нет связи с демоном AG+G Switcher';
    } else if (prog) {
      var pct = Math.max(0, Math.min(100, Number(prog.pct) || 0));
      var stepShort = String(prog.step || 'Перенос…').replace(/\s+/g, ' ').trim();
      if (tier === 'wide') {
        bodyHtml = '<span class="tbusy">' + escapeHtml(stepShort.slice(0, 18)) + '</span><span class="tsep">·</span><span class="tbusy">' + pct + '%</span>';
      } else if (tier === 'mid') {
        bodyHtml = '<span class="tbusy">Перенос ' + pct + '%</span>';
      } else {
        bodyHtml = '<span class="tbusy">' + pct + '%</span>';
      }
      titleText = stepShort + ' (' + pct + '%)';
    } else if (current.switching) {
      bodyHtml = '<span class="tbusy">' + (tier === 'narrow' ? '…' : 'Переключаю…') + '</span>';
      titleText = 'Переключаю на ' + (hideEmails ? 'аккаунт' : current.switching);
    } else if (act) {
      var actIsWs = isCorporateAccount(act);
      var actIsEnt = actIsWs && isEnterpriseAccount(act);
      var actHasOfficialQ = !act.estimated && (
        (act.fiveh && !act.fiveh.estimated && act.fiveh.pct != null) ||
        (act.weekly && !act.weekly.estimated && act.weekly.pct != null)
      );
      var shortName = hideEmails ? '' : shortAccountLabel(act.email);

      if (actEx) {
        var limLeft = act.exhaustedUntil ? (' · сброс через ' + (timeLeft(act.exhaustedUntil) || '—')) : '';
        titleText = (hideEmails ? 'Аккаунт' : act.email) + ' · Лимит 429' + limLeft;
        if (tier === 'wide') {
          var limPrefix = actIsWs && !actHasOfficialQ
            ? '<span class="tmain">' + (actIsEnt ? 'Enterprise' : 'Workspace') + '</span><span class="tsep">·</span>'
            : (shortName ? '<span class="tmain">' + escapeHtml(shortName) + '</span><span class="tsep">·</span>' : '');
          bodyHtml = limPrefix + '<span class="tlim">Лимит 429</span>';
        } else if (tier === 'mid') {
          bodyHtml = '<span class="tlim">Лимит 429</span>';
        } else {
          bodyHtml = '<span class="tlim">429</span>';
        }
      } else if (act.sessionExpired) {
        titleText = (hideEmails ? 'Аккаунт' : act.email) + ' · Сессия истекла — нужен вход';
        if (tier === 'wide' && shortName) {
          bodyHtml = '<span class="tmain">' + escapeHtml(shortName) + '</span><span class="tsep">·</span><span class="twarn">Нужен вход</span>';
        } else if (tier === 'narrow') {
          bodyHtml = '<span class="twarn">Вход</span>';
        } else {
          bodyHtml = '<span class="twarn">Нужен вход</span>';
        }
      } else if (current.pendingSwitch) {
        titleText = 'Ожидает автопереключение на ' + (hideEmails ? 'другой аккаунт' : current.pendingSwitch.email);
        if (tier === 'wide' && shortName) {
          bodyHtml = '<span class="tmain">' + escapeHtml(shortName) + '</span><span class="tsep">·</span><span class="twarn">Смена…</span>';
        } else {
          bodyHtml = '<span class="twarn">Смена…</span>';
        }
      } else if (actIsWs && !actHasOfficialQ) {
        var wsLbl = actIsEnt ? 'Enterprise' : 'Workspace';
        var wsShort = actIsEnt ? 'Ent' : 'WS';
        var estPct = (act.weekly && act.weekly.pct != null) ? act.weekly.pct : 1;
        var estStr = fmtEstPct(estPct, false);
        titleText = (hideEmails ? wsLbl : (act.email + ' (' + wsLbl + ')')) + ' · остаток недели ' + estStr;
        if (tier === 'wide') {
          bodyHtml = '<span class="tmain">' + escapeHtml(wsLbl) + '</span><span class="tsep">·</span><span class="tsub">' + escapeHtml(estStr) + '</span>';
        } else if (tier === 'mid') {
          bodyHtml = '<span class="tmain">' + escapeHtml(wsShort) + '</span><span class="tsep">·</span><span class="tsub">' + escapeHtml(estStr) + '</span>';
        } else {
          bodyHtml = '<span class="tsub">' + escapeHtml(estStr) + '</span>';
        }
      } else {
        var five = act.fiveh && act.fiveh.pct != null ? fmtPct(act.fiveh.pct) : '—';
        var week = act.weekly && act.weekly.pct != null ? fmtPct(act.weekly.pct) : '—';
        titleText = (hideEmails ? 'Аккаунт Gemini' : act.email) + ' · 5ч ' + five + ' · нед ' + week;
        if (tier === 'wide') {
          if (shortName) {
            bodyHtml =
              '<span class="tmain">' + escapeHtml(shortName) + '</span>' +
              '<span class="tsep">·</span>' +
              '<span class="tsub">5ч ' + escapeHtml(five) + ' · нед ' + escapeHtml(week) + '</span>';
          } else {
            bodyHtml = '<span class="tsub">5ч ' + escapeHtml(five) + ' · нед ' + escapeHtml(week) + '</span>';
          }
        } else if (tier === 'mid') {
          bodyHtml = '<span class="tsub">5ч ' + escapeHtml(five) + ' · ' + escapeHtml(week) + '</span>';
        } else {
          bodyHtml = '<span class="tsub">' + escapeHtml(five) + '</span>';
        }
      }
    } else {
      titleText = current.active ? (hideEmails ? 'Аккаунт Gemini' : current.active) : 'Аккаунты Gemini';
      bodyHtml = '<span class="tsub">' + (tier === 'narrow' ? '—' : 'Аккаунты') + '</span>';
    }

    var nextPillHtml = '<span class="tdot' + (dotCls ? ' ' + dotCls : '') + '"></span>' + bodyHtml + TRIG_CHEV;
    if (nextPillHtml !== lastPillHtml) {
      setHtml(triggerBtn, nextPillHtml);
      lastPillHtml = nextPillHtml;
    }
    triggerBtn.title = titleText;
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
    if (btn.id === 'eye') {
      hideEmails = !hideEmails;
      setHtml(eyeBtn, hideEmails ? EYE_OFF : EYE_ON);
      eyeBtn.title = hideEmails ? 'Показать адреса почты' : 'Скрыть адреса почты';
      persistUiPrefs(false);
      render();
    } else if (btn.id === 'sortbtn') {
      addMenu.classList.remove('show');
      menu.classList.toggle('show');
    } else if (btn.id === 'add') {
      menu.classList.remove('show');
      addMenu.classList.toggle('show');
    } else if (btn.id === 'handoffbtn') {
      closeMenus();
      handoffDrawerOpen = !handoffDrawerOpen;
      persistUiPrefs(false);
      if (handoffDrawerOpen) reportPageInfo();
      render();
      schedulePositionPopover();
    } else if (btn.id === 'refresh') {
      reportPageInfo();
      send({ cmd: 'refresh' });
    }
  });

  menu.addEventListener('click', function (e) {
    var b = e.target.closest('button[data-sort]');
    if (!b) return;
    sortMode = b.getAttribute('data-sort');
    closeMenus();
    persistUiPrefs(false);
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
    if (e.target.closest('#exportChatBtn') || e.target.closest('#copyChatMdBtn')) {
      var isCopy = !!e.target.closest('#copyChatMdBtn');
      var modeNow = (current.settings && current.settings.handoffMode) || 'pick';
      var expPayload = { cmd: isCopy ? 'copyChatMd' : 'exportChat', chatSource: 'current' };
      if (modeNow === 'pick' && selectedChat && selectedChat.source === 'sidebar' && selectedChat.url) {
        expPayload.chatSource = 'sidebar';
        expPayload.chatUrl = selectedChat.url;
        expPayload.chatId = selectedChat.id || normalizeChatId(selectedChat.url);
      } else {
        expPayload.chatId = getCurrentChatId();
        expPayload.sourceUrl = location.href;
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
    var clearExBtn = e.target.closest('button[data-clear-exhausted]');
    if (clearExBtn) {
      send({ cmd: 'clearExhausted', email: clearExBtn.getAttribute('data-clear-exhausted') });
      return;
    }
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
      e.stopPropagation();
      var loginEmail = loginGem.getAttribute('data-login-gem') || '';
      if (!loginGem.disabled) {
        var origText = loginGem.textContent;
        loginGem.disabled = true;
        loginGem.textContent = 'Открываю…';
        setTimeout(function () {
          if (loginGem && loginGem.isConnected) {
            loginGem.disabled = false;
            loginGem.textContent = origText;
          }
        }, 2500);
      }
      send({ cmd: 'addGoogleAccount', email: loginEmail });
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
        payload.chatId = selectedChat.id || normalizeChatId(selectedChat.url);
        payload.chatUrl = selectedChat.url;
        payload.chatTitle = selectedChat.title;
        if (selectedChat.source === 'current') {
          payload.chatId = payload.chatId || getCurrentChatId();
          payload.sourceUrl = location.href;
        }
      } else if (mode === 'current' || mode === 'pick') {
        payload.chatSource = 'current';
        payload.chatId = getCurrentChatId();
        payload.sourceUrl = location.href;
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
      if (path[i] === host || path[i] === triggerHost || path[i] === wrap || path[i] === triggerBtn) {
        return true;
      }
    }
    var t = e.target;
    return !!(t && (host.contains(t) || triggerHost.contains(t)));
  }

  function isBlockingOperationActive() {
    if (current && (current.handoffProgress || current.switching)) return true;
    try {
      var dlg = document.querySelector('mat-dialog-container, [role="dialog"][aria-modal="true"]');
      if (dlg && isElementVisible(dlg)) return true;
    } catch (e) { /* ignore */ }
    return false;
  }

  function onDocOutsideMouseDown(e) {
    if (!menuOpen) return;
    if (isEventInsideSwitcher(e)) return;
    if (isBlockingOperationActive()) return;
    setMenuOpen(false);
  }

  function onDocEscapeKeydown(e) {
    if (!e || e.key !== 'Escape' || !menuOpen) return;
    if (menu.classList.contains('show') || addMenu.classList.contains('show')) {
      closeMenus();
      e.stopPropagation();
      return;
    }
    if (isBlockingOperationActive()) return;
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

  function onWrapClickCloseSubmenus(e) {
    if (!e) return;
    var t = e.target;
    if (t && t.closest && (t.closest('#sortbtn') || t.closest('#add') || t.closest('.menu'))) return;
    closeMenus();
  }

  wrap.addEventListener('click', onWrapClickCloseSubmenus);
  document.addEventListener('mousedown', onDocOutsideMouseDown, true);
  document.addEventListener('keydown', onDocEscapeKeydown, true);
  window.addEventListener('resize', onWindowResizeOrScroll);
  window.addEventListener('scroll', schedulePositionPopover, true);

  // MutationObserver с rAF-дебаунсом: мгновенно перевстраивает триггер при перерисовках Angular / смене чата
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

  // Реактивная синхронизация при смене/добавлении аккаунтов через нативный OAuth Gemini Desktop
  var unsubNativeAccounts = null;
  try {
    if (window.geminiNative && typeof window.geminiNative.onAccountsChanged === 'function') {
      var maybeUnsub = window.geminiNative.onAccountsChanged(function () {
        send({ cmd: 'refresh' });
      });
      if (typeof maybeUnsub === 'function') unsubNativeAccounts = maybeUnsub;
    }
  } catch (e) { /* ignore */ }

  /* ---------- перехват реальных запросов и 429 на Workspace/Enterprise ---------- */
  var lastComposerDraft = { at: 0, text: '', chars: 0 };
  var lastPromptRecord = { id: '', at: 0, chars: 0 };
  var lastLimitReport = { key: '', at: 0 };
  var seenUserTurnKeys = {};
  var indexedChatPath = '';
  var mountedAt = Date.now();
  var wsDomScanTimer = 0;

  function isServicePromptText(txt) {
    if (!txt) return false;
    return /СЛУЖЕБНАЯ\s+ЗАДАЧА\s*\(перенос\s+контекста|СЛУЖЕБНАЯ\s+ЗАДАЧА|Проанализируй\s+АБСОЛЮТНО\s+ВЕСЬ\s+наш\s+текущий\s+диалог|generateAiBrief/i.test(String(txt));
  }

  function isActiveAccountCorporate() {
    var em = detectEmail() || (current && current.active) || '';
    if (!em) return false;
    if (!/@(gmail|googlemail)\.com$/i.test(em)) return true;
    var low = em.toLowerCase();
    var accs = (current && current.accounts) || [];
    for (var i = 0; i < accs.length; i++) {
      if (accs[i] && String(accs[i].email || '').toLowerCase() === low) {
        return isCorporateAccount(accs[i]);
      }
    }
    return false;
  }

  function captureComposerSnapshot() {
    try {
      var box = findComposer();
      if (!box) return;
      var txt = String(box.innerText || box.value || '').trim();
      if (!txt) return;
      lastComposerDraft = {
        at: Date.now(),
        text: txt.slice(0, 600),
        chars: txt.length,
      };
    } catch (e) { /* ignore */ }
  }

  function onDocKeydownCapture(e) {
    if (!e || e.key !== 'Enter' || e.shiftKey || e.altKey || e.isComposing) return;
    var t = e.target;
    if (!t || host.contains(t) || triggerHost.contains(t)) return;
    if (t.isContentEditable || t.tagName === 'TEXTAREA' || (t.closest && t.closest('rich-textarea, [role="textbox"]'))) {
      captureComposerSnapshot();
    }
  }

  function onDocClickCapture(e) {
    var t = e && e.target;
    if (!t || host.contains(t) || triggerHost.contains(t)) return;
    var btn = t.closest ? t.closest('button.send-button, button[data-test-id="send-button"], button[aria-label*="Send"], button[aria-label*="Отправить"]') : null;
    if (btn) captureComposerSnapshot();
  }

  document.addEventListener('keydown', onDocKeydownCapture, true);
  document.addEventListener('click', onDocClickCapture, true);

  function extractPromptSampleFromBody(rawBody) {
    if (!rawBody) return { text: '', chars: 0 };
    var s = '';
    try {
      if (typeof rawBody === 'string') {
        s = rawBody;
      } else if (typeof URLSearchParams !== 'undefined' && rawBody instanceof URLSearchParams) {
        s = rawBody.toString();
      }
    } catch (e) { s = ''; }
    if (!s) return { text: '', chars: 0 };
    var decoded = s;
    if (s.indexOf('f.req=') >= 0) {
      try {
        var sp = new URLSearchParams(s);
        decoded = sp.get('f.req') || s;
      } catch (e) {
        try { decoded = decodeURIComponent(s.replace(/\+/g, ' ')); } catch (e2) { decoded = s; }
      }
    }
    var m = decoded.match(/\[\[\["((?:\\.|[^"\\]){1,120000})"/);
    if (m && m[1]) {
      var unesc = m[1].replace(/\\n/g, '\n').replace(/\\"/g, '"').replace(/\\\\/g, '\\');
      return { text: unesc.slice(0, 600), chars: unesc.length };
    }
    return { text: decoded.slice(0, 600), chars: 0 };
  }

  function emitWorkspacePrompt(opts) {
    if (aiBriefInFlight || historyLoadingInFlight) return;
    if (!isActiveAccountCorporate()) return;
    var o = opts || {};
    var sample = String(o.promptText || '');
    if (isServicePromptText(sample) || isServicePromptText(lastComposerDraft.text)) return;

    var now = Date.now();
    var pChars = Math.max(0, Number(o.promptChars) || 0);
    if (!pChars && (now - lastComposerDraft.at) <= 4500) {
      pChars = lastComposerDraft.chars || 0;
      if (!sample) sample = lastComposerDraft.text || '';
    }
    if (isServicePromptText(sample)) return;

    var isMergeWithin3s = (now - lastPromptRecord.at) <= 3000;
    var eventId = o.eventId || (isMergeWithin3s ? lastPromptRecord.id : ('gem-' + now + '-' + Math.random().toString(36).slice(2, 7)));
    if (isMergeWithin3s && lastPromptRecord.id) {
      eventId = lastPromptRecord.id;
    }
    if (isMergeWithin3s && pChars <= lastPromptRecord.chars) {
      return;
    }
    lastPromptRecord = {
      id: eventId,
      at: isMergeWithin3s ? lastPromptRecord.at : now,
      chars: Math.max(lastPromptRecord.chars || 0, pChars),
    };

    send({
      cmd: 'workspacePromptSent',
      eventId: eventId,
      ts: lastPromptRecord.at,
      email: detectEmail() || (current && current.active) || '',
      model: detectActiveModel() || (current && current.activeModel) || '',
      promptChars: lastPromptRecord.chars,
      promptText: sample.slice(0, 260),
      source: o.source || 'fetch',
    });
  }

  function detectQuotaLimitBannerText() {
    var sels = '[role="alert"], [role="status"], .mat-mdc-snack-bar-container, .mdc-snackbar, [data-test-id*="limit"], [class*="limit-banner"], [class*="quota-banner"], .input-area-container [class*="banner"], .input-area-container [class*="notice"]';
    var els = document.querySelectorAll(sels);
    var strictRe = /(достигли лимита|превышен лимит|лимит исчерпан|достигнут лимит|исчерпали лимит|слишком много запросов|you(?:'ve| have) reached your (?:usage |chat |prompt )?limit|usage limit reached|quota exceeded|rate limit exceeded|too many requests|out of (?:prompts|messages|requests|ai credits))/i;
    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      if (!el || !isElementVisible(el)) continue;
      if (el.id === HOST_ID || el.id === TRIGGER_HOST_ID || (el.closest && el.closest('#' + HOST_ID + ', #' + TRIGGER_HOST_ID + ', user-query, model-response, pre, code'))) continue;
      var t = (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
      if (t && t.length < 420 && strictRe.test(t)) return t;
    }
    if (isSendDisabledNow()) {
      var area = document.querySelector('.input-area-container, rich-textarea');
      var areaParent = area && area.parentElement ? area.parentElement : area;
      if (areaParent) {
        var at = (areaParent.innerText || '').replace(/\s+/g, ' ').trim();
        if (at && at.length < 500 && strictRe.test(at)) return at;
      }
    }
    return '';
  }

  function emitWorkspaceLimitHit(text, reason, source) {
    if (!isActiveAccountCorporate()) return;
    var src = source || 'dom';
    var swAt = current && current.switchedAt ? Number(current.switchedAt) : 0;
    if (src === 'dom' && swAt > 0 && (Date.now() - swAt) < 15000) return;
    var cleanReason = String(reason || text || 'HTTP 429').replace(/\s+/g, ' ').trim().slice(0, 180);
    var key = src + '|' + cleanReason.slice(0, 80);
    var now = Date.now();
    if (key === lastLimitReport.key && (now - lastLimitReport.at) < 20000) return;
    lastLimitReport = { key: key, at: now };
    send({
      cmd: 'workspaceLimitHit',
      email: detectEmail() || (current && current.active) || '',
      reason: cleanReason,
      text: String(text || cleanReason).slice(0, 360),
      source: src,
    });
  }

  function indexExistingUserQueries() {
    var curPath = String(location.pathname || '');
    if (curPath !== indexedChatPath) {
      indexedChatPath = curPath;
      seenUserTurnKeys = {};
    }
    var uNodes = document.querySelectorAll('user-query, [data-message-author-role="user"]');
    for (var i = 0; i < uNodes.length; i++) {
      var msg = extractSingleMessage(uNodes[i]);
      if (msg && msg.key) seenUserTurnKeys[msg.key] = true;
    }
  }

  function scanWorkspaceDomChanges() {
    if (historyLoadingInFlight || aiBriefInFlight) return;
    var curPath = String(location.pathname || '');
    if (curPath !== indexedChatPath) {
      indexExistingUserQueries();
      return;
    }
    var uNodes = document.querySelectorAll('user-query, [data-message-author-role="user"]');
    for (var i = 0; i < uNodes.length; i++) {
      var msg = extractSingleMessage(uNodes[i]);
      if (!msg || !msg.key) continue;
      if (seenUserTurnKeys[msg.key]) continue;
      seenUserTurnKeys[msg.key] = true;
      if ((Date.now() - mountedAt) > 2000 && !isServicePromptText(msg.text)) {
        emitWorkspacePrompt({
          eventId: msg.key,
          promptChars: msg.text.length,
          promptText: msg.text.slice(0, 260),
          source: 'dom',
        });
      }
    }
    var limTxt = detectQuotaLimitBannerText();
    if (limTxt) {
      emitWorkspaceLimitHit(limTxt, limTxt, 'dom');
    }
  }

  indexExistingUserQueries();

  window.__gemHookHandlers = {
    isPromptEndpoint: function (url) {
      var u = String(url || '');
      if (/(?:StreamGenerate|StreamGenerateContent|BardFrontendService)/i.test(u)) return true;
      if (/\/batchexecute(?:$|[/?#])/i.test(u) && (Date.now() - lastComposerDraft.at) <= 3000) return true;
      return false;
    },
    onRequestStart: function (url, body) {
      if (!this.isPromptEndpoint(url)) return;
      var parsed = extractPromptSampleFromBody(body);
      emitWorkspacePrompt({
        promptChars: parsed.chars,
        promptText: parsed.text,
        source: 'fetch',
      });
    },
    onResponseCheck: function (url, status, bodyText) {
      if (!this.isPromptEndpoint(url)) return;
      var txt = String(bodyText || '');
      if (status === 429 || /(?:RESOURCE_EXHAUSTED|QUOTA_EXHAUSTED|RATE_LIMIT_EXCEEDED|"code"\s*:\s*429)/i.test(txt)) {
        emitWorkspaceLimitHit(txt, status === 429 ? 'HTTP 429' : 'RESOURCE_EXHAUSTED', 'network');
      }
    },
    onPromptCompleted: function () {
      if (!lastPromptRecord.id || (Date.now() - lastPromptRecord.at) > 180000) return;
      if (!isActiveAccountCorporate()) return;
      var mNodes = findModelResponseNodes();
      var lastNode = mNodes.length ? mNodes[mNodes.length - 1] : null;
      var rTxt = lastNode ? readModelResponseText(lastNode) : '';
      if (rTxt && rTxt.length > 0) {
        send({
          cmd: 'workspacePromptResponse',
          eventId: lastPromptRecord.id,
          email: detectEmail() || (current && current.active) || '',
          responseChars: rTxt.length,
        });
      }
    },
    scanDom: scanWorkspaceDomChanges,
  };

  if (!window.__gemQuotaHooksInstalled) {
    window.__gemQuotaHooksInstalled = true;
    var origGemFetch = window.__gemOrigFetch || window.fetch;
    if (origGemFetch) {
      window.__gemOrigFetch = origGemFetch;
      window.fetch = function () {
        var reqUrl = '';
        var reqBody = null;
        try {
          reqUrl = typeof arguments[0] === 'string' ? arguments[0] : ((arguments[0] && arguments[0].url) || '');
          reqBody = (arguments[1] && arguments[1].body) || null;
        } catch (e) { /* ignore */ }
        var isGen = !!(window.__gemHookHandlers && window.__gemHookHandlers.isPromptEndpoint(reqUrl));
        if (isGen && window.__gemHookHandlers) {
          try { window.__gemHookHandlers.onRequestStart(reqUrl, reqBody); } catch (e) { /* ignore */ }
        }
        var p = origGemFetch.apply(this, arguments);
        if (isGen) {
          p.then(function (res) {
            if (!res) return;
            if (res.status === 429) {
              try {
                res.clone().text().then(function (t) {
                  if (window.__gemHookHandlers) window.__gemHookHandlers.onResponseCheck(reqUrl, 429, t);
                }).catch(function () {
                  if (window.__gemHookHandlers) window.__gemHookHandlers.onResponseCheck(reqUrl, 429, '');
                });
              } catch (e429) {
                if (window.__gemHookHandlers) window.__gemHookHandlers.onResponseCheck(reqUrl, 429, '');
              }
            }
          }).catch(function () {});
        }
        return p;
      };
    }

    try {
      var XhrProto = window.XMLHttpRequest && window.XMLHttpRequest.prototype;
      if (XhrProto && !XhrProto.__gemPatched) {
        XhrProto.__gemPatched = true;
        var origOpen = XhrProto.open;
        var origSend = XhrProto.send;
        XhrProto.open = function (method, url) {
          this.__gemUrl = String(url || '');
          return origOpen.apply(this, arguments);
        };
        XhrProto.send = function (body) {
          var xUrl = this.__gemUrl || '';
          if (window.__gemHookHandlers && window.__gemHookHandlers.isPromptEndpoint(xUrl)) {
            try { window.__gemHookHandlers.onRequestStart(xUrl, body); } catch (e) { /* ignore */ }
            var self = this;
            this.addEventListener('readystatechange', function () {
              if (self.readyState === 4 && self.status === 429 && window.__gemHookHandlers) {
                var rt = '';
                try { rt = String(self.responseText || '').slice(0, 1200); } catch (e) { /* ignore */ }
                window.__gemHookHandlers.onResponseCheck(xUrl, 429, rt);
              }
            });
          }
          return origSend.apply(this, arguments);
        };
      }
    } catch (e) { /* ignore */ }
  }

  var wsDomObserver = null;
  try {
    wsDomObserver = new MutationObserver(function (mutations) {
      if (wsDomScanTimer) return;
      if (mutations && mutations.length) {
        var onlyHost = true;
        for (var i = 0; i < mutations.length; i++) {
          var tgt = mutations[i] && mutations[i].target;
          if (!tgt || (!host.contains(tgt) && !triggerHost.contains(tgt))) { onlyHost = false; break; }
        }
        if (onlyHost) return;
      }
      wsDomScanTimer = setTimeout(function () {
        wsDomScanTimer = 0;
        if (window.__gemHookHandlers) window.__gemHookHandlers.scanDom();
      }, 450);
    });
    if (document.body) {
      wsDomObserver.observe(document.body, { childList: true, subtree: true });
    }
  } catch (e) { /* ignore */ }

  /* ---------- публичный API для CDP-демона ---------- */
  window.__gemSwitcher = {
    update: function (nextState) {
      lastDaemonPongAt = Date.now();
      daemonAlive = true;
      current = nextState || current;
      if (!uiPrefsHydrated && current.uiPrefs && typeof current.uiPrefs === 'object') {
        uiPrefsHydrated = true;
        applyDaemonUiPrefs(current.uiPrefs);
      }
      render();
      if (menuOpen) schedulePositionPopover();
    },
    pong: function () {
      lastDaemonPongAt = Date.now();
      if (!daemonAlive) {
        daemonAlive = true;
        render();
      }
    },
    getDockState: function () {
      return {
        docked: !!isDocked,
        tier: triggerTier,
        menuOpen: !!menuOpen,
        theme: currentDarkTheme ? 'dark' : 'light',
      };
    },
    fetchAllAccountQuotas: fetchAllAccountQuotas,
    getCurrentChatId: getCurrentChatId,
    normalizeChatId: normalizeChatId,
    getChatMeta: getChatMeta,
    generateAiBrief: generateAiBrief,
    collectExistingAiBrief: collectExistingAiBrief,
    loadFullChatHistory: loadFullChatHistory,
    extractCurrentChat: extractCurrentChat,
    applyHandoff: applyHandoff,
    isPromptBusy: isPromptBusyNow,
    inspectLastModelStatus: function () {
      var nodes = findModelResponseNodes();
      var last = nodes.length ? nodes[nodes.length - 1] : null;
      return {
        modelCount: nodes.length,
        isPromptBusy: isPromptBusyNow(),
        hasCompletedMarker: hasCompletedResponseMarker(last),
        lastTextLen: last ? readModelResponseText(last).length : 0,
      };
    },
    detectEmail: detectEmail,
    copyToClipboard: copyToClipboardInPage,
    _renderHtmlViaDom: renderHtmlViaDom,
    destroy: function () {
      if (savePrefsTimer) {
        clearTimeout(savePrefsTimer);
        savePrefsTimer = null;
        send({ cmd: 'saveUiPrefs', prefs: buildUiPrefsPayload() });
      }
      if (wsDomScanTimer) { clearTimeout(wsDomScanTimer); wsDomScanTimer = null; }
      if (dockRafId) { cancelAnimationFrame(dockRafId); dockRafId = 0; }
      if (posRafId) { cancelAnimationFrame(posRafId); posRafId = 0; }
      clearInterval(monitorTimer);
      clearInterval(exhaustedUiTimer);
      clearInterval(infoTimer);
      clearInterval(heartbeatTimer);
      hideTooltip();
      clearPending();
      if (themeObserver) { try { themeObserver.disconnect(); } catch (e) { /* ignore */ } themeObserver = null; }
      if (wsDomObserver) { try { wsDomObserver.disconnect(); } catch (e) { /* ignore */ } wsDomObserver = null; }
      if (dockObserver) { try { dockObserver.disconnect(); } catch (e) { /* ignore */ } dockObserver = null; }
      if (composerResizeObserver) { try { composerResizeObserver.disconnect(); } catch (e) { /* ignore */ } composerResizeObserver = null; }
      if (unsubNativeAccounts) { try { unsubNativeAccounts(); } catch (e) { /* ignore */ } unsubNativeAccounts = null; }
      document.removeEventListener('keydown', onDocKeydownCapture, true);
      document.removeEventListener('click', onDocClickCapture, true);
      document.removeEventListener('mousedown', onDocOutsideMouseDown, true);
      document.removeEventListener('keydown', onDocEscapeKeydown, true);
      document.removeEventListener('visibilitychange', onVisibilityOrFocus);
      window.removeEventListener('focus', onVisibilityOrFocus);
      window.removeEventListener('resize', onWindowResizeOrScroll);
      window.removeEventListener('scroll', schedulePositionPopover, true);
      window.removeEventListener('resize', hideTooltip);
      window.removeEventListener('blur', hideTooltip);
      triggerHost.remove();
      host.remove();
      window.__gemSwitcherInstalled = false;
      window.__gemSwitcher = null;
    },
  };

  window.__gemSwitcherInstalled = true;
  ensureTriggerMounted();
  render();
  host.style.visibility = '';
  if (needsMigratePush) {
    persistUiPrefs(false);
  }
  send({ cmd: 'hello' });
})();
