/*!
 * Mallard Metrics tracker. No cookies, no storage writes, no fingerprinting.
 * Options and events: docs/src/tracking-script.md in
 * https://github.com/tomtom215/mallardmetrics
 */
(function (window, document) {
  'use strict';

  // `currentScript` is null for a dynamically injected tag (a tag manager);
  // the marker attribute keeps those deployments working.
  var script =
    document.currentScript || document.querySelector('script[data-domain]');
  if (!script) return;

  var domain = script.getAttribute('data-domain');
  var endpoint =
    script.getAttribute('data-api') ||
    new URL(script.src, document.baseURI).origin + '/api/event';

  // A second copy of the tag, or one re-run by a client-side body swap, would
  // wrap `history` again and count every page twice.
  var instance = domain + '|' + endpoint;
  var loaded = (window.mallardLoaded = window.mallardLoaded || {});
  if (loaded[instance]) return;
  loaded[instance] = true;

  var DEFAULT_DOWNLOAD_EXT =
    '7z,avi,csv,dmg,doc,docx,exe,gz,key,mid,midi,mkv,mp3,mp4,mpeg,mpg,msi,' +
    'ogg,pdf,pkg,pps,ppt,pptx,rar,rtf,tar,tgz,txt,wav,wma,wmv,xls,xlsx,xml,zip';

  function attr(name) {
    return script.getAttribute(name);
  }
  function flag(name) {
    return attr(name) === 'true';
  }

  var excludePatterns = (attr('data-exclude') || '')
    .split(',')
    .map(function (p) { return p.trim(); })
    .filter(Boolean);

  var downloadExtensions = (attr('data-download-ext') || DEFAULT_DOWNLOAD_EXT)
    .split(',')
    .map(function (e) { return e.trim().toLowerCase().replace(/^\./, ''); })
    .filter(Boolean);

  /* --- Opt-out and environment checks ------------------------------------ */

  function optedOut() {
    try {
      return window.localStorage.getItem('mallard_ignore') === 'true';
    } catch (e) {
      // Storage can throw in private mode or when site data is blocked.
      return false;
    }
  }

  function doNotTrack() {
    if (!flag('data-honor-dnt')) return false;
    var n = window.navigator;
    return (
      n.globalPrivacyControl === true ||
      n.doNotTrack === '1' ||
      n.doNotTrack === 'yes' ||
      window.doNotTrack === '1'
    );
  }

  var LOCAL_HOST_RE =
    /^(localhost|127(\.\d+){3}|\[?::1\]?|10(\.\d+){3}|192\.168(\.\d+){2}|172\.(1[6-9]|2\d|3[01])(\.\d+){2}|.*\.local)$/i;

  function isLocalEnvironment() {
    if (flag('data-include-local')) return false;
    return (
      window.location.protocol === 'file:' ||
      LOCAL_HOST_RE.test(window.location.hostname)
    );
  }

  // Simple '*' glob match, anchored at both ends.
  function matchesPattern(path, pattern) {
    var parts = pattern.split('*').map(function (p) {
      return p.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
    });
    return new RegExp('^' + parts.join('.*') + '$').test(path);
  }

  function isExcluded(path) {
    for (var i = 0; i < excludePatterns.length; i++) {
      if (matchesPattern(path, excludePatterns[i])) return true;
    }
    return false;
  }

  /* --- Referrer ----------------------------------------------------------- */

  // Same-origin referrers are internal navigation, not an acquisition source.
  // `document.referrer` is fixed at load time, so after an in-page navigation
  // it would keep naming the original source on every route.
  var navigated = false;

  function externalReferrer() {
    var ref = document.referrer;
    if (!ref || navigated) return null;
    try {
      if (new URL(ref).host === window.location.host) return null;
    } catch (e) {
      return null;
    }
    return ref;
  }

  /* --- Transport ---------------------------------------------------------- */

  // `text/plain` without credentials is a CORS "simple request": no preflight,
  // and the server's `Access-Control-Allow-Origin: *` is acceptable to it.
  // A beacon always carries credentials, so with a JSON body browsers block it.
  function send(body, callback) {
    var payload = JSON.stringify(body);
    var done = callback || function () {};

    // Without `keepalive` a fetch dies with the page; a plain-text beacon does not.
    if (!callback && navigator.sendBeacon && !('keepalive' in Request.prototype)) {
      navigator.sendBeacon(endpoint, payload);
      return;
    }
    fetch(endpoint, {
      method: 'POST',
      mode: 'cors',
      credentials: 'omit',
      keepalive: true,
      headers: { 'Content-Type': 'text/plain' },
      body: payload
    }).then(
      function (res) { done({ status: res.status }); },
      function () { done({ status: 0 }); }
    );
  }

  /* --- Event API ---------------------------------------------------------- */

  // Returns false when the event was deliberately not sent.
  function deliver(name, options) {
    if (!domain || prerendering() || optedOut() || doNotTrack() || isLocalEnvironment()) {
      return false;
    }

    var url = options.url || pageUrl();
    var path;
    try {
      path = new URL(url, document.baseURI).pathname;
    } catch (e) {
      path = window.location.pathname;
    }
    if (isExcluded(path)) return false;

    var body = {
      d: domain,
      n: name,
      u: url,
      r: options.referrer !== undefined ? options.referrer : externalReferrer(),
      w: window.innerWidth
    };
    if (options.props) body.p = JSON.stringify(options.props);
    if (options.revenue != null) body.ra = options.revenue;
    if (options.currency) body.rc = options.currency;

    send(body, options.callback);
    return true;
  }

  // Never throws into the host page, and always settles the callback: pages
  // navigate from it, so a visitor who opted out must not be left waiting.
  function track(name, options) {
    options = options || {};
    var sent = false;
    try {
      sent = deliver(name, options);
    } catch (e) {
      // circular props, a malformed data-api
    }
    if (!sent && options.callback) {
      setTimeout(function () { options.callback({ status: 0, ignored: true }); }, 0);
    }
  }

  function pageview() {
    track('pageview');
  }

  // With data-hash the route is the page, and the server drops fragments, so it
  // is sent as a path: `/app/#/pricing` → `/app/pricing`. `#section` is not a route.
  function pageUrl() {
    var l = window.location;
    var route = flag('data-hash') && /^#\//.test(l.hash) ? l.hash.slice(1) : null;
    if (route === null) return l.href;
    return (
      l.origin + l.pathname.replace(/\/$/, '') + route +
      (l.search && route.indexOf('?') < 0 ? l.search : '')
    );
  }

  // A prerendered page may never be seen, so it is not counted until activated.
  // Speculation Rules prerender sets `document.prerendering`; the older
  // "prerender" visibility state covers the rest.
  function prerendering() {
    return document.prerendering || document.visibilityState === 'prerender';
  }

  function pageviewWhenVisible() {
    if (!prerendering()) {
      pageview();
      return;
    }
    var onVisible = function () {
      if (prerendering()) return;
      document.removeEventListener('prerenderingchange', onVisible);
      document.removeEventListener('visibilitychange', onVisible);
      pageview();
    };
    document.addEventListener('prerenderingchange', onVisible);
    document.addEventListener('visibilitychange', onVisible);
  }

  /* --- Automatic pageviews ------------------------------------------------ */

  function pathKey() {
    var l = window.location;
    return l.pathname + (flag('data-hash') ? l.hash : '');
  }

  function pageKey() {
    return pathKey() + window.location.search;
  }

  var lastPath = pathKey();
  var lastPage = pageKey();

  // `replaced` is true for replaceState, which edits the current entry: routers
  // use it to strip `utm_*` or mirror a search box into the query. Only a new
  // path makes that a page view.
  function pageviewIfChanged(replaced) {
    var moved = replaced ? pathKey() !== lastPath : pageKey() !== lastPage;
    lastPath = pathKey();
    lastPage = pageKey();
    // While prerendering, activation sends the pageview for the final URL.
    if (!moved || prerendering()) return;
    navigated = true;
    pageview();
  }

  function onNavigate() {
    pageviewIfChanged(false);
  }

  function wrapHistory(method, replaced) {
    var original = window.history[method];
    if (typeof original !== 'function') return;
    window.history[method] = function () {
      var result = original.apply(this, arguments);
      pageviewIfChanged(replaced);
      return result;
    };
  }

  if (window.history && window.history.pushState) {
    wrapHistory('pushState', false);
    wrapHistory('replaceState', true);
    window.addEventListener('popstate', onNavigate);
  }

  if (flag('data-hash')) {
    window.addEventListener('hashchange', onNavigate);
  }

  // A page restored from the back/forward cache is not re-run.
  window.addEventListener('pageshow', function (e) {
    if (e.persisted) {
      navigated = true;
      pageview();
    }
  });

  /* --- Automatic outbound-link and download tracking ---------------------- */

  function fileExtension(pathname) {
    var match = /\.([a-z0-9]+)$/i.exec(pathname);
    return match ? match[1].toLowerCase() : null;
  }

  function handleClick(event) {
    // `auxclick` also fires for the right button, which opens a menu, not a link.
    if (event.button > 1) return;
    var link = event.target && event.target.closest && event.target.closest('a[href]');
    if (!link) return;

    var href = link.getAttribute('href');
    if (!href) return;

    var target;
    try {
      // `link.href` is an SVGAnimatedString on an SVG <a>.
      target = new URL(href, document.baseURI);
    } catch (e) {
      return;
    }
    if (target.protocol !== 'http:' && target.protocol !== 'https:') return;

    var isOutbound = target.host !== window.location.host;
    var ext = fileExtension(target.pathname);
    var isDownload = ext !== null && downloadExtensions.indexOf(ext) !== -1;

    // Queries and fragments can carry tokens or emails: opt in to send them.
    var dest = flag('data-link-query') ? target.href : target.origin + target.pathname;
    if (flag('data-outbound') && isOutbound) {
      track('Outbound Link: Click', { props: { url: dest } });
    }
    if (flag('data-downloads') && isDownload) {
      track('File Download', { props: { url: dest } });
    }
  }

  if (flag('data-outbound') || flag('data-downloads')) {
    document.addEventListener('click', handleClick, true);
    document.addEventListener('auxclick', handleClick, true);
  }

  /* --- Public API --------------------------------------------------------- */

  // Drain calls queued before load (the `mallard.q` snippet convention).
  var queued = window.mallard && window.mallard.q;
  window.mallard = track;
  if (queued) {
    for (var i = 0; i < queued.length; i++) {
      track.apply(null, queued[i]);
    }
  }

  pageviewWhenVisible();
})(window, document);
