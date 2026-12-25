(function () {
  'use strict';

  if (window.__SITEINTEL_TRACKER_INITIALIZED__) return;

  // ─── Script tag resolution ─────────────────────────────────────────────────
  var scriptTag =
    document.currentScript ||
    document.querySelector('script[data-site][data-key], script[data-tracker-server]') ||
    document.getElementById('customTracker');

  if (!scriptTag) return;

  var compact = scriptTag.getAttribute('data-site') != null;
  var serverUrl = (compact ? new URL('../../', scriptTag.src).href : scriptTag.getAttribute('data-tracker-server') || '')
    .replace(/\/v1\/analytics\/?$/i, '')
    .replace(/\/$/, '');
  var domainId = scriptTag.getAttribute(compact ? 'data-site' : 'data-tracker-domain-id');
  var trackingKey = scriptTag.getAttribute(compact ? 'data-key' : 'data-tracker-key');
  var consentMode = compact ? 'required' : scriptTag.getAttribute('data-tracker-consent') || 'granted';
  var visitorStorageKey = 'analytics_vid_' + domainId;
  var optOutStorageKey = 'analytics_opt_out_' + domainId;
  var sessionAttributionStorageKey = 'analytics_attribution_' + domainId;

  if (!serverUrl || !domainId || !trackingKey) {
    console.error('[SiteIntel] Missing server, site ID or tracking key');
    return;
  }

  var setup = /^#siteintel-setup=([a-f0-9]{64})$/.exec(window.location?.hash || '');
  if (setup) {
    history.replaceState(history.state, '', location.pathname + location.search);
    fetch(serverUrl + '/v1/analytics/setup/' + domainId, {
      method: 'POST', credentials: 'omit', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ trackingKey: trackingKey, nonce: setup[1] })
    }).then(function (response) {
      if (!response.ok) {
        console.warn('[SiteIntel] Analytics setup rejected', response.status);
        return;
      }
      console.info('[SiteIntel] Analytics setup confirmed. Open a regular page to test tracking.');
    }).catch(function () {
      console.warn('[SiteIntel] Analytics setup failed. Check the collector URL and network permissions.');
    });
    return;
  }
  window.__SITEINTEL_TRACKER_INITIALIZED__ = true;

  function disableTrackApi() {
    window.SiteIntel = window.SiteIntel || {};
    window.SiteIntel.track = function () {
      return false;
    };
    window.SiteIntel.q = [];
  }

  if (localStorage.getItem(optOutStorageKey) === '1') {
    disableTrackApi();
    return;
  }
  var consentKey = 'analytics_consent_' + domainId;
  if (
    consentMode === 'required' &&
    localStorage.getItem(consentKey) !== 'granted'
  ) {
    disableTrackApi();
    var panel;
    function chooseConsent(granted) {
      if (panel) panel.remove();
      localStorage.setItem(consentKey, granted ? 'granted' : 'denied');
      if (granted) window.location.reload();
    }
    window.SiteIntel.grantConsent = function () { chooseConsent(true); };
    window.SiteIntel.denyConsent = function () { chooseConsent(false); };
    if (compact && scriptTag.getAttribute('data-consent-ui') !== 'external' &&
        localStorage.getItem(consentKey) !== 'denied') {
      function showConsent() {
        if (localStorage.getItem(consentKey) || localStorage.getItem(optOutStorageKey) === '1') return;
        panel = document.createElement('aside');
        panel.setAttribute('aria-label', 'Website analytics preferences');
        panel.style.cssText = 'position:fixed;bottom:16px;left:16px;z-index:2147483647;' +
          'box-sizing:border-box;width:min(360px,calc(100% - 32px));padding:16px;border-radius:8px;' +
          'background:#fff;color:#152440;font:14px/1.5 system-ui,sans-serif;box-shadow:0 4px 28px #10204330';
        var message = document.createElement('div');
        message.textContent = 'Allow SiteIntel analytics? This site uses browser storage to measure visits, traffic sources and interactions. Allowing reloads this page.';
        panel.appendChild(message);
        ['Decline', 'Allow analytics'].forEach(function (label, index) {
          var button = document.createElement('button');
          button.type = 'button';
          button.textContent = label;
          button.style.cssText = 'font:inherit;color:#254ba0;background:#eef3ff;border:0;' +
            'border-radius:4px;padding:8px 12px;margin:12px 8px 0 0;cursor:pointer';
          button.addEventListener('click', index ? window.SiteIntel.grantConsent : window.SiteIntel.denyConsent);
          panel.appendChild(button);
        });
        document.body.appendChild(panel);
      }
      if (document.body) showConsent();
      else document.addEventListener('DOMContentLoaded', showConsent, { once:true });
    }
    return;
  }
  window.SiteIntel = window.SiteIntel || {};
  window.SiteIntel.optOut = function () {
    localStorage.setItem(optOutStorageKey, '1');
  };

  // ─── Identity ──────────────────────────────────────────────────────────────
  var visitorId = localStorage.getItem(visitorStorageKey);
  if (!visitorId) {
    visitorId = crypto.randomUUID();
    localStorage.setItem(visitorStorageKey, visitorId);
  }

  var SESSION_TIMEOUT_MS = 30 * 60 * 1000;
  var ACTIVITY_WRITE_MS = 5000;
  var sessionIdKey = 'analytics_sid_' + domainId;
  var sessionActivityKey = 'analytics_sla_' + domainId;

  function readStore(key) {
    try {
      return localStorage.getItem(key);
    } catch (_) {
      return null;
    }
  }

  function writeStore(key, value) {
    try {
      localStorage.setItem(key, value);
    } catch (_) {}
  }

  if (!readStore(sessionIdKey) && sessionStorage.getItem('analytics_sid')) {
    writeStore(sessionIdKey, sessionStorage.getItem('analytics_sid'));
    writeStore(sessionActivityKey, sessionStorage.getItem('analytics_sla') || '0');
  }

  var sessionId = null;

  function touchSession(now) {
    var current = readStore(sessionIdKey);
    var lastActivity = Number(readStore(sessionActivityKey) || 0);
    var expired = !current || !lastActivity || now - lastActivity >= SESSION_TIMEOUT_MS;
    sessionId = expired ? crypto.randomUUID() : current;
    if (expired) writeStore(sessionIdKey, sessionId);
    writeStore(sessionActivityKey, String(now));
    return expired;
  }

  var startedNewSession = touchSession(Date.now());

  // ─── Device helpers ────────────────────────────────────────────────────────
  function getBrowserName() {
    var ua = navigator.userAgent;
    if (/Edg\//.test(ua)) return 'Edge';
    if (/OPR\/|Opera/.test(ua)) return 'Opera';
    if (/Firefox\//.test(ua)) return 'Firefox';
    if (/Safari\//.test(ua) && !/Chrome\//.test(ua)) return 'Safari';
    if (/Chrome\//.test(ua)) return 'Chrome';
    return 'Other';
  }

  function getDeviceType() {
    var ua = navigator.userAgent;
    if (/ipad/i.test(ua)) return 'Tablet';
    if (/Macintosh/i.test(ua) && navigator.maxTouchPoints > 1) return 'Tablet';
    if (/android/i.test(ua) && !/mobile/i.test(ua)) return 'Tablet';
    if (/tablet/i.test(ua)) return 'Tablet';
    if (/mobile|android|iphone|ipod|blackberry|iemobile/i.test(ua)) return 'Mobile';
    return 'Desktop';
  }

  function getSystemInfo() {
    var ua = navigator.userAgent;
    if (/Windows/.test(ua)) return 'Windows';
    if (/Android/.test(ua)) return 'Android';
    if (/iPhone|iPad|iPod/.test(ua)) return 'iOS';
    if (/Macintosh|Mac OS X/.test(ua)) return 'macOS';
    if (/Linux/.test(ua)) return 'Linux';
    return 'Unknown';
  }

  function getUtmParams() {
    var params = new URLSearchParams(window.location.search);
    return {
      utm_source: params.get('utm_source'),
      utm_medium: params.get('utm_medium'),
      utm_campaign: params.get('utm_campaign'),
      utm_term: params.get('utm_term'),
      utm_content: params.get('utm_content'),
      utm_id: params.get('utm_id'),
    };
  }

  function hasUtmParams(utm) {
    return Boolean(
      utm &&
      (utm.utm_id ||
        utm.utm_source ||
        utm.utm_medium ||
        utm.utm_campaign ||
        utm.utm_term ||
        utm.utm_content)
    );
  }

  function getSessionAttribution(forSessionId, startedMidPage) {
    var currentUtm = getUtmParams();
    var stored = null;
    try {
      stored = JSON.parse(readStore(sessionAttributionStorageKey) || 'null');
    } catch (_) {}

    if (!stored || stored.sessionId !== forSessionId) {
      stored = {
        sessionId: forSessionId,
        utm: startedMidPage ? {} : currentUtm,
        referrer: startedMidPage ? null : document.referrer || null,
        landingUrl: window.location.href,
      };
      writeStore(sessionAttributionStorageKey, JSON.stringify(stored));
    } else if (!startedMidPage && !hasUtmParams(stored.utm) && hasUtmParams(currentUtm)) {
      stored.utm = currentUtm;
      stored.landingUrl = window.location.href;
      writeStore(sessionAttributionStorageKey, JSON.stringify(stored));
    }

    return stored;
  }

  function cleanText(value, maxLength) {
    return String(value || '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, maxLength || 160);
  }

  function getElementLabel(element) {
    var label = element.getAttribute('aria-label') || element.getAttribute('title');
    if (label) return label;
    if (element.tagName === 'INPUT') return element.value;
    var parts = [];
    var walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    while (walker.nextNode() && parts.length < 20) {
      var parent = walker.currentNode.parentElement;
      if (!parent || /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/.test(parent.tagName)) continue;
      if (parent.checkVisibility && !parent.checkVisibility()) continue;
      var text = String(walker.currentNode.nodeValue || '').trim();
      if (text) parts.push(text);
    }
    return parts.join(' ');
  }

  function sendClickEvent(element, event) {
    noteActivity(true);
    var clickable =
      element && element.closest
        ? element.closest('a,button,[role="button"],input[type="submit"],input[type="button"]')
        : null;
    if (!clickable) return;

    var href = clickable.getAttribute('href') || '';
    if (href) {
      try {
        href = new URL(href, window.location.href).href;
      } catch (_) {}
    }

    var payload = {
      eventId: crypto.randomUUID(),
      trackingKey: trackingKey,
      eventType: 'custom',
      eventName: 'cta_click',
      visitorId: visitorId,
      sessionId: state.sessionId,
      pageLocation: window.location.href,
      pageReferrer: document.referrer || null,
      pagePath: window.location.pathname,
      pageTitle: cleanText(document.title, 500) || null,
      elementId: cleanText(clickable.id, 120) || null,
      elementText: cleanText(getElementLabel(clickable), 160) || null,
      elementType: String(clickable.tagName || '').toLowerCase() || null,
      href: href || null,
      target: cleanText(clickable.id || clickable.getAttribute('data-analytics-id'), 120) || null,
      x: typeof event.clientX === 'number' ? Math.round(event.clientX) : null,
      y: typeof event.clientY === 'number' ? Math.round(event.clientY) : null,
      timestamp: new Date().toISOString(),
      deviceType: getDeviceType(),
      browser: getBrowserName(),
      screenWidth: window.screen.width,
      screenHeight: window.screen.height,
      system: getSystemInfo(),
      language: navigator.language || 'en',
    };

    sendEventPayload(payload);
  }

  // Cross-origin collectors accept wildcard CORS without cookies.
  function postAnalytics(url, body) {
    if (localStorage.getItem(optOutStorageKey) === '1') return;
    fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'omit',
      keepalive: true,
      body: body,
    }).then(function (response) {
      if (!response.ok) console.warn('[SiteIntel] Collection rejected', response.status);
    }).catch(function () {
      console.warn('[SiteIntel] Collection failed. Check the analytics server and network permissions.');
    });
  }

  function sendEventPayload(payload) {
    var url = serverUrl + '/v1/analytics/event/events/' + domainId;
    var body = JSON.stringify(payload);
    postAnalytics(url, body);
  }

  var EVENT_NAME_PATTERN = /^[a-z][a-z0-9_]{0,39}$/;
  var PARAM_KEY_PATTERN = /^[a-z][a-z0-9_]{0,39}$/;
  var MAX_EVENT_PARAMS = 25;

  function cleanEventParams(params) {
    if (!params || typeof params !== 'object' || Array.isArray(params)) return undefined;
    var clean = {};
    var count = 0;
    Object.keys(params).forEach(function (rawKey) {
      if (count >= MAX_EVENT_PARAMS) return;
      var key = String(rawKey).trim().toLowerCase();
      var value = params[rawKey];
      if (!PARAM_KEY_PATTERN.test(key)) return;
      if (typeof value === 'string') value = value.slice(0, 500);
      else if (typeof value === 'number' && !isFinite(value)) return;
      else if (typeof value !== 'number' && typeof value !== 'boolean') return;
      clean[key] = value;
      count += 1;
    });
    return count ? clean : undefined;
  }

  function trackCustomEvent(name, params) {
    var eventName = String(name || '')
      .trim()
      .toLowerCase()
      .replace(/[\s-]+/g, '_');
    if (!EVENT_NAME_PATTERN.test(eventName)) {
      console.warn(
        '[tracker] Event name must be 1-40 letters, numbers or underscores, starting with a letter:',
        name
      );
      return false;
    }
    noteActivity(true);
    sendEventPayload({
      eventId: crypto.randomUUID(),
      trackingKey: trackingKey,
      eventType: 'custom',
      eventName: eventName,
      visitorId: visitorId,
      sessionId: state.sessionId,
      pageLocation: window.location.href,
      pageReferrer: document.referrer || null,
      pagePath: window.location.pathname,
      pageTitle: cleanText(document.title, 500) || null,
      params: cleanEventParams(params),
      timestamp: new Date().toISOString(),
      deviceType: getDeviceType(),
      browser: getBrowserName(),
      screenWidth: window.screen.width,
      screenHeight: window.screen.height,
      system: getSystemInfo(),
      language: navigator.language || 'en',
    });
    return true;
  }

  // ─── Page-level state (reset on SPA navigation) ────────────────────────────
  var state = {
    pageViewId: crypto.randomUUID(),
    pageUrl: window.location.href,
    pageTitle: document.title,
    referrer: document.referrer || null,
    entryTime: Date.now(),
    visibleMs: 0,
    visibleSince: document.visibilityState === 'visible' ? Date.now() : null,
    maxScroll: 0,
    clicks: 0,
    interacted: false,
    isFirstVisit: !localStorage.getItem('analytics_fv'),
    sessionId: sessionId,
    isNewSession: startedNewSession,
    sessionStartedMidPage: false,
    finalFlushed: false,
  };

  localStorage.setItem('analytics_fv', '1');

  function startPageView(now, referrer, isNewSession, startedMidPage) {
    state.pageUrl = window.location.href;
    lastPath = window.location.pathname;
    state.pageTitle = document.title;
    state.referrer = referrer;
    state.pageViewId = crypto.randomUUID();
    state.entryTime = now;
    state.visibleMs = 0;
    state.visibleSince = document.visibilityState === 'visible' ? now : null;
    state.maxScroll = 0;
    state.clicks = 0;
    state.interacted = false;
    state.isFirstVisit = false;
    state.sessionId = sessionId;
    state.isNewSession = isNewSession;
    state.sessionStartedMidPage = startedMidPage;
    state.finalFlushed = false;
    lastFlushTime = 0;
  }

  var lastActivityWrite = 0;
  function noteActivity(force) {
    var now = Date.now();
    if (!force && now - lastActivityWrite < ACTIVITY_WRITE_MS) return;
    lastActivityWrite = now;
    var startedNew = touchSession(now);
    if (sessionId === state.sessionId) return;
    flush(false, true);
    startPageView(now, null, startedNew, true);
  }

  function foregroundSeconds(now) {
    var visible = state.visibleMs + (state.visibleSince ? now - state.visibleSince : 0);
    return Math.round(visible / 1000);
  }

  if (window.MutationObserver) {
    new MutationObserver(function () {
      if (document.title) state.pageTitle = document.title;
    }).observe(document.head || document.documentElement, {
      subtree: true,
      childList: true,
      characterData: true,
    });
  }

  // ─── Passive listeners (update state ONLY, no API calls) ──────────────────
  window.addEventListener(
    'scroll',
    function () {
      var scrolled = window.scrollY;
      var total = Math.max(document.documentElement.scrollHeight - window.innerHeight, 1);
      var pct = Math.round((scrolled / total) * 100);
      if (pct > state.maxScroll) state.maxScroll = pct;
      state.interacted = true;
      noteActivity(false);
    },
    { passive: true }
  );

  document.addEventListener(
    'click',
    function (event) {
      state.clicks++;
      state.interacted = true;
      sendClickEvent(event.target, event);
    },
    { passive: true }
  );

  ['keydown', 'mousemove', 'touchstart'].forEach(function (ev) {
    document.addEventListener(
      ev,
      function () {
        state.interacted = true;
        if (ev !== 'mousemove') noteActivity(false);
      },
      { passive: true }
    );
  });

  // ─── Flush — the ONLY function that sends data ─────────────────────────────
  var lastFlushTime = 0;
  function flush(isSpaNavigation, isFinal) {
    var now = Date.now();
    var sessionAttribution = getSessionAttribution(state.sessionId, state.sessionStartedMidPage);

    if (state.finalFlushed && !isSpaNavigation) return;
    if (!isSpaNavigation && now - lastFlushTime < 1000) return;
    lastFlushTime = now;
    if (isFinal) state.finalFlushed = true;

    var payload = {
      pageViewId: state.pageViewId,
      visitorId: visitorId,
      sessionId: state.sessionId,
      pageUrl: state.pageUrl,
      pageTitle: state.pageTitle || document.title,
      referrer: state.referrer,
      attributionReferrer: sessionAttribution.referrer,
      attributionLandingUrl: sessionAttribution.landingUrl,
      entryTime: state.entryTime,
      exitTime: now,
      timeOnPage: foregroundSeconds(now),
      maxScroll: state.maxScroll,
      clicks: state.clicks,
      interacted: state.interacted,
      isFirstVisit: state.isFirstVisit,
      isNewSession: state.isNewSession,
      device: getDeviceType(),
      browser: getBrowserName(),
      os: getSystemInfo(),
      language: navigator.language || 'en',
      screenW: window.screen.width,
      screenH: window.screen.height,
      utm: sessionAttribution.utm,
      trackingKey: trackingKey,
    };

    var url = serverUrl + '/v1/analytics/ingest/' + domainId;
    var body = JSON.stringify(payload);

    postAnalytics(url, body);

    if (isSpaNavigation) {
      var startedNew = touchSession(now);
      startPageView(now, state.pageUrl, startedNew, startedNew);
    }
  }

  // ─── Live presence ("Users right now") ─────────────────────────────────────

  var PRESENCE_INTERVAL_MS = 30 * 1000;
  var tabId = crypto.randomUUID();
  var presenceTimer = null;

  function sendPresence(presenceState) {
    var url = serverUrl + '/v1/analytics/presence/' + domainId;
    var body = JSON.stringify({
      visitorId: visitorId,
      tabId: tabId,
      state: presenceState,
      trackingKey: trackingKey,
    });
    postAnalytics(url, body);
  }

  function presenceOn() {
    if (presenceTimer) return;
    sendPresence('active');
    presenceTimer = setInterval(function () {
      sendPresence('active');
    }, PRESENCE_INTERVAL_MS);
  }

  function presenceOff() {
    if (!presenceTimer) return;
    clearInterval(presenceTimer);
    presenceTimer = null;
    sendPresence('leave');
  }

  if (document.visibilityState === 'visible') presenceOn();

  var queuedCalls = Array.isArray(window.SiteIntel.q) ? window.SiteIntel.q : [];
  window.SiteIntel.track = function (name, params) {
    try {
      return trackCustomEvent(name, params);
    } catch (_) {
      return false;
    }
  };
  window.SiteIntel.q = [];
  queuedCalls.forEach(function (args) {
    window.SiteIntel.track(args && args[0], args && args[1]);
  });

  // ─── Lifecycle hooks ───────────────────────────────────────────────────────

  // SPA route change detection
  ['pushState', 'replaceState'].forEach(function (method) {
    var original = history[method];
    history[method] = function () {
      var previousUrl = window.location.href;
      var previousPath = window.location.pathname;
      var result = original.apply(this, arguments);
      if (window.location.href === previousUrl) return result;
      if (window.location.pathname === previousPath) state.pageUrl = window.location.href;
      else flush(true, true);
      return result;
    };
  });

  var lastPath = window.location.pathname;
  window.addEventListener('popstate', function () {
    if (window.location.pathname === lastPath) {
      state.pageUrl = window.location.href;
      return;
    }
    flush(true, true);
  });

  window.addEventListener('visibilitychange', function () {
    var now = Date.now();
    if (document.visibilityState === 'hidden') {
      if (state.visibleSince) state.visibleMs += now - state.visibleSince;
      state.visibleSince = null;
      presenceOff();
      flush(false, false);
    } else {
      if (!state.visibleSince) state.visibleSince = now;
      noteActivity(true);
      presenceOn();
    }
  });

  window.addEventListener(
    'pagehide',
    function () {
      presenceOff();
      flush(false, true);
    },
    { capture: true }
  );

  // Page restored from the back/forward cache: it is open again.
  window.addEventListener('pageshow', function (event) {
    if (event.persisted && document.visibilityState === 'visible') presenceOn();
  });

  window.addEventListener('beforeunload', function () {
    flush(false, true);
  });
})();
