// Ávila Analytics: coleta de eventos para navegador.
// <script src="https://.../tracker.js" data-client="ID" defer></script>
// Não usa cookies nem armazenamento local. Respeita Global Privacy Control.
(function () {
  'use strict';
  var script = document.currentScript;
  if (!script || window.avilaAnalytics && window.avilaAnalytics.ready) return;
  var client = script.getAttribute('data-client');
  var endpoint = new URL('/api/track', script.src).toString() + '?client=' + encodeURIComponent(client || '');
  var auto = script.getAttribute('data-auto-pageview') !== 'false';
  var blocked = navigator.globalPrivacyControl === true || !client;
  var profileId = null;
  var lastUrl = null;
  var referrer = document.referrer;

  function send(type, payload) {
    if (blocked) return Promise.resolve(null);
    // text/plain evita a requisição de preflight; o servidor valida a origem.
    return fetch(endpoint, { method: 'POST', body: JSON.stringify({ type: type, payload: payload }), keepalive: true,
      headers: { 'Content-Type': 'text/plain' }, credentials: 'omit', mode: 'cors' })
      .then(function (response) { return response.ok ? response.json() : null; })
      .catch(function () { return null; });
  }

  function context(extra) {
    var properties = { __url: location.href, __title: document.title, __language: navigator.language };
    for (var key in extra || {}) if (Object.prototype.hasOwnProperty.call(extra, key)) properties[key] = extra[key];
    return properties;
  }

  function track(name, properties) {
    var payload = { name: name, properties: context(properties) };
    if (profileId) payload.profileId = profileId;
    return send('track', payload);
  }

  function page(properties) {
    if (location.href === lastUrl) return Promise.resolve(null);
    var extra = properties || {};
    if (referrer) { extra.__referrer = referrer; referrer = ''; }
    lastUrl = location.href;
    return track('page_view', extra);
  }

  function identify(payload) {
    if (!payload || payload.profileId === undefined || payload.profileId === null) return Promise.resolve(null);
    profileId = String(payload.profileId);
    return send('identify', payload);
  }

  function clear() { profileId = null; }

  if (auto) {
    var push = history.pushState, replace = history.replaceState;
    var changed = function () { setTimeout(function () { page(); }, 0); };
    history.pushState = function () { var result = push.apply(this, arguments); changed(); return result; };
    history.replaceState = function () { var result = replace.apply(this, arguments); changed(); return result; };
    addEventListener('popstate', changed);
  }

  var queued = Array.isArray(window.avilaAnalytics) ? window.avilaAnalytics : [];
  window.avilaAnalytics = { ready: true, track: track, identify: identify, page: page, clear: clear };
  for (var i = 0; i < queued.length; i++) {
    var call = queued[i];
    if (call && typeof window.avilaAnalytics[call[0]] === 'function') window.avilaAnalytics[call[0]].apply(null, call.slice(1));
  }
  if (auto) page();
})();
