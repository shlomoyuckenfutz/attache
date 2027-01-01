/* Owner-only Control Room nav link. Safe to load on any page: it asks the gate
   whether this session is the owner, and only then adds the tab. No observers. */
(function () {
  'use strict';
  if (window.__attacheCRNav) return;
  window.__attacheCRNav = true;

  var GW = 'https://attache-gate.shlomoyuckenfutz.workers.dev';

  function session() {
    try {
      var g = JSON.parse(localStorage.getItem('attache.g') || 'null');
      return g && typeof g.t === 'string' ? g.t : null;
    } catch (e) {
      return null;
    }
  }

  function isOwner(j) {
    return !!(j && (j.owner === true || j.control_room === true));
  }

  function roomHref() {
    var mark = document.querySelector('#ub .ub-w');
    var home = mark && mark.getAttribute('href');
    if (home && home.indexOf('command/') >= 0) return home.replace(/command\/?$/, 'control-room/');
    var path = location.pathname.replace(/\/+$/, '');
    if (/\/control-room$/.test(path) || /\/control-room\/index\.html$/.test(path)) return './';
    if (/\/[^/]+\/[^/]+$/.test(path) || /\/(command|live-trades|terminal|overnight|daily|weekly|study|exposure|darkpool|gammamap|indicators|fatui|hub|plan|project-b)$/.test(path)) {
      return '../control-room/';
    }
    return 'control-room/';
  }

  function inject() {
    var nav = document.querySelector('#ub nav');
    if (!nav || nav.querySelector('[data-cr-nav]')) return;
    var a = document.createElement('a');
    a.href = roomHref();
    a.setAttribute('data-cr-nav', '1');
    a.textContent = 'CONTROL ROOM';
    if (/\/control-room\/?$/.test(location.pathname) || /\/control-room\/index\.html$/.test(location.pathname)) {
      a.className = 'on';
    }
    nav.appendChild(a);
  }

  function ask() {
    var t = session();
    if (!t) return;
    fetch(GW + '/me/caps', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ t: t }),
      credentials: 'omit',
      cache: 'no-store'
    }).then(function (r) {
      return r.ok ? r.json() : null;
    }).then(function (j) {
      if (isOwner(j)) inject();
    }).catch(function () {});
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', ask);
  else ask();
})();
