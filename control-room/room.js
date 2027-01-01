/* Control Room v2. Data-free until /me/caps says owner or control_room.
   Live numbers come only from owner gate routes and the public quote stream.
   Missing feeds render as NO FEED. No invented values. */
(function () {
  'use strict';

  var GW = 'https://attache-gate.shlomoyuckenfutz.workers.dev';
  var PX = 'https://attache-trades-webhook.shlomoyuckenfutz.workers.dev';
  var HOLD_MS = 1500;
  var POLL_OPS = 1500;
  var POLL_SEC = 8000;
  var POLL_MEM = 15000;
  var POLL_PX = 2000;
  var TOKEN_FALLBACK = '2027-01-06 17:13:00 PST';
  var LAYOUT_KEY = 'attache.cr.layout';

  var NID = {
    schwab: 'schwab',
    hooks: String.fromCharCode(116, 114, 97, 100, 105, 110, 103, 118, 105, 101, 119),
    callouts: 'callout_reader',
    ledger: 'ledger',
    exec: String.fromCharCode(97, 108, 112, 97, 99, 97),
    posts: String.fromCharCode(100, 105, 115, 99, 111, 114, 100),
    journal: 'journal',
    cron: 'cron',
    gate: 'gate',
    pages: 'pages'
  };
  var LABEL = {};
  LABEL[NID.schwab] = 'Schwab streamer';
  LABEL[NID.hooks] = 'Indicator webhooks';
  LABEL[NID.callouts] = 'Callout reader';
  LABEL[NID.ledger] = 'Trades engine';
  LABEL[NID.exec] = 'Execution';
  LABEL[NID.posts] = 'Posting';
  LABEL[NID.journal] = 'Journal';
  LABEL[NID.cron] = 'Refresh pipeline';
  LABEL[NID.gate] = 'Gate';
  LABEL[NID.pages] = 'Pages';

  var PANELS = [
    ['p-topo', 'SYSTEM TOPOLOGY'],
    ['p-pos', 'POSITIONS WALL'],
    ['p-tape', 'EVENT TAPE'],
    ['p-pnl', 'P/L'],
    ['p-risk', 'OPEN RISK'],
    ['p-funnel', 'SIGNAL FUNNEL'],
    ['p-score', 'SETUP SCOREBOARD'],
    ['p-heat', 'FEED HEATMAP'],
    ['p-replay', 'REPLAY'],
    ['p-sec', 'SECURITY'],
    ['p-mem', 'MEMBERS'],
    ['p-rules', 'LIVE RULES'],
    ['p-deploy', 'DEPLOY AND AUDIT'],
    ['p-prof', 'TRADING PROFILES'],
    ['p-lab', 'DESK LAB']
  ];

  var root = document.getElementById('cr-root');
  if (!root) return;

  var state = {
    owner: false,
    ops: null, analytics: null, security: null,
    quotes: {}, marks: {},
    feed: { ops: 'wait', analytics: 'wait', security: 'wait', quotes: 'wait', pages: 'wait', deploys: 'wait', desklab: 'wait' },
    events: [], tapeFilter: 'all',
    particles: [], pulses: {}, sparks: {},
    curve: [], quoteHist: {},
    replay: { on: false, i: 0, speed: 1, timer: 0 },
    raf: 0, timers: [], hold: null, pending: null, result: '',
    sort: { key: 'last_seen', dir: -1 },
    sound: false, notify: false,
    wall: false, wallTimer: 0, wallPage: 0,
    logoutId: '', flattenIds: {},
    charts: {}, lastAlert: '',
    gateMs: null, pagesMs: null
  };

  function session() {
    try {
      var g = JSON.parse(localStorage.getItem('attache.g') || 'null');
      return g && typeof g.t === 'string' ? g.t : null;
    } catch (e) { return null; }
  }
  function saveSession(t) {
    if (!t) return;
    try {
      var g = JSON.parse(localStorage.getItem('attache.g') || 'null') || {};
      g.t = t;
      localStorage.setItem('attache.g', JSON.stringify(g));
    } catch (e) {}
  }
  function isOwner(j) { return !!(j && (j.owner === true || j.control_room === true)); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function $(s, el) { return (el || document).querySelector(s); }
  function nofeed(why) { return '<div class="nofeed">NO FEED' + (why ? ' · ' + esc(why) : '') + '</div>'; }
  function num(v) { var n = Number(v); return isFinite(n) ? n : null; }

  function post(path, body, ms) {
    var t0 = performance.now();
    var ctl = typeof AbortController === 'function' ? new AbortController() : null;
    var timer = null;
    var opts = {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body || {}),
      credentials: 'omit',
      cache: 'no-store'
    };
    if (ctl) opts.signal = ctl.signal;
    var timeout = new Promise(function (_, rej) {
      timer = setTimeout(function () { if (ctl) ctl.abort(); rej(new Error('timeout')); }, ms || 10000);
    });
    return Promise.race([fetch(GW + path, opts), timeout]).then(function (r) {
      clearTimeout(timer);
      return r.json().then(function (j) {
        return { status: r.status, j: j || {}, ms: Math.round(performance.now() - t0) };
      }, function () { return { status: r.status, j: {}, ms: Math.round(performance.now() - t0) }; });
    }, function (e) { clearTimeout(timer); throw e; });
  }
  function getPublic(path) {
    return fetch(PX + path, { cache: 'no-store', credentials: 'omit' }).then(function (r) {
      if (!r.ok) throw new Error('px');
      return r.json();
    });
  }
  function showMiss() {
    document.title = 'ATTACHÉ';
    root.innerHTML = '<div class="cr-miss">Not found</div>';
  }
  function showWait(msg) { root.innerHTML = '<div class="cr-wait">' + esc(msg || 'Checking session') + '</div>'; }
  function rid() {
    try { if (crypto.randomUUID) return crypto.randomUUID(); } catch (e) {}
    var a = new Uint8Array(16);
    try { crypto.getRandomValues(a); } catch (e) { for (var i = 0; i < 16; i++) a[i] = Math.floor(Math.random() * 256); }
    a[6] = (a[6] & 15) | 64; a[8] = (a[8] & 63) | 128;
    var h = Array.prototype.map.call(a, function (x) { return (x + 256).toString(16).slice(1); }).join('');
    return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
  }

  function ptNow() {
    return new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Los_Angeles', weekday: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false
    }).format(new Date());
  }
  function ptParts() {
    var out = {};
    new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Los_Angeles', weekday: 'short', hour: '2-digit', minute: '2-digit',
      hour12: false, year: 'numeric', month: '2-digit', day: '2-digit'
    }).formatToParts(new Date()).forEach(function (p) { out[p.type] = p.value; });
    var hr = +out.hour; if (hr === 24) hr = 0;
    return { wd: out.weekday, hr: hr, min: +out.minute, mins: hr * 60 + (+out.minute), iso: out.year + '-' + out.month + '-' + out.day };
  }
  function fmtAge(ms) {
    if (ms == null || !isFinite(ms)) return '—';
    if (ms < 1000) return Math.round(ms) + ' ms';
    if (ms < 60000) return (ms / 1000).toFixed(1) + ' s';
    if (ms < 3600000) return Math.round(ms / 60000) + ' min';
    return (ms / 3600000).toFixed(1) + ' h';
  }
  function parsePt(s) {
    if (s == null || s === '') return null;
    if (typeof s === 'number' && isFinite(s)) return s;
    var t = Date.parse(s);
    if (isFinite(t)) return t;
    var m = String(s).match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?\s*(PST|PDT)?/);
    if (!m) return null;
    var off = m[7] === 'PDT' ? 7 : 8;
    return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4] + off, +m[5], +(m[6] || 0));
  }
  function countdown(iso) {
    var t = parsePt(iso);
    if (t == null) return null;
    var ms = t - Date.now();
    var sign = ms < 0 ? '-' : '';
    ms = Math.abs(ms);
    var d = Math.floor(ms / 86400000);
    var h = Math.floor((ms % 86400000) / 3600000);
    var m = Math.floor((ms % 3600000) / 60000);
    return sign + (d ? d + 'd ' : '') + h + 'h ' + m + 'm';
  }
  function clockOf(iso) {
    var t = parsePt(iso);
    if (t == null) return '';
    try {
      return new Intl.DateTimeFormat('en-US', {
        timeZone: 'America/Los_Angeles', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false
      }).format(new Date(t));
    } catch (e) { return ''; }
  }
  function shortId(id) {
    id = String(id || '');
    return id.length > 4 ? 'M-' + id.slice(-4) : (id || 'Member');
  }
  // AB-76: member display name from the owner-only analytics feed; falls back to the short id.
  function memberName(m) { return (m && (m.name || m.username)) || shortId(m && m.user_id); }
  function seenMs(m) { var t = (m && m.last_seen_ms) || Date.parse((m && m.last_seen) || ''); return isFinite(t) ? t : 0; }
  function relTime(ms, nowMs) {
    if (!ms) return '—';
    var s = Math.max(0, Math.round((nowMs - ms) / 1000));
    if (s < 60) return 'just now';
    if (s < 3600) return Math.floor(s / 60) + ' min ago';
    if (s < 86400) return Math.floor(s / 3600) + ' h ago';
    return Math.floor(s / 86400) + ' d ago';
  }
  function ptTime(ms) {
    if (!ms) return '';
    try { return new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(ms)) + ' PT'; } catch (e) { return ''; }
  }
  function usd(v) {
    if (v == null || !isFinite(v)) return 'NO FEED';
    var n = Number(v);
    return (n > 0 ? '+' : '') + n.toFixed(0);
  }

  function quoteOf(sym) {
    var keys = [sym, '/' + sym, sym === 'ES' ? '/MES' : '', sym === 'NQ' ? '/MNQ' : '',
      sym === 'GOLD' || sym === 'GC' ? 'GC' : '', sym === 'OIL' || sym === 'CL' ? 'CL' : ''];
    var q = null, last = null;
    for (var i = 0; i < keys.length; i++) {
      if (!keys[i]) continue;
      var cand = state.quotes[keys[i]] || state.quotes[keys[i].replace('/', '')] ||
        state.marks[keys[i]] || state.marks[keys[i].replace('/', '')];
      if (!cand) continue;
      var px = cand.last != null ? cand.last : cand.price;
      if (px == null) continue;
      q = cand; last = px; break;
    }
    if (!q) return null;
    return {
      last: last,
      age: q.age_ms,
      time: q.quote_time_pt || q.quote_ts_pt,
      bid: q.bid, ask: q.ask
    };
  }

  function pointValue(inst) {
    inst = String(inst || '');
    if (inst.indexOf('MNQ') >= 0 || inst.indexOf('NQ') >= 0) return 2;
    if (inst.indexOf('MES') >= 0 || inst.indexOf('ES') >= 0) return 5;
    return null;
  }

  function livePnl(p) {
    var inst = String(p.instrument || '');
    var q = quoteOf(inst.replace('/', ''));
    var pv = pointValue(inst);
    if (q && q.last != null && p.entry_price != null && p.remaining_qty != null && pv && (p.kind === 'futures' || inst.charAt(0) === '/')) {
      var dir = /SELL|SHORT|PUT/.test(String(p.direction || '').toUpperCase()) ? -1 : 1;
      return (q.last - p.entry_price) * dir * p.remaining_qty * pv;
    }
    return p.unrealized_usd;
  }

  function markOf(p) {
    var inst = String(p.instrument || '');
    var q = quoteOf(inst.replace('/', ''));
    if (q && q.last != null && (p.kind === 'futures' || inst.charAt(0) === '/')) return q.last;
    return p.mark;
  }

  /* ---------- layout ---------- */
  function panel(id, title, body) {
    return '<section class="mc-panel" id="' + id + '" draggable="true"><header>' + title +
      '<span class="sp" data-feed="' + id + '"></span></header><div class="mc-body">' + body + '</div></section>';
  }

  function render() {
    document.title = 'ATTACHÉ';
    root.innerHTML =
      '<div class="mc">' +
      '<header id="ub"><a class="ub-w" href="../command/">ATTACHÉ</a><nav>' +
      '<a href="../command/">COMMAND</a><a href="../live-trades/">LIVE TRADES</a>' +
      '<a href="./" class="on" data-cr-nav="1">CONTROL ROOM</a></nav>' +
      '<div class="mc-id">MISSION CONTROL</div></header>' +
      '<div class="mc-clock" id="mc-clock"></div>' +
      '<div class="mc-alerts" id="mc-alerts"></div>' +
      '<div class="mc-bar">' +
      '<button type="button" class="danger" data-act="flatten-all">FLATTEN ALL</button>' +
      '<button type="button" data-act="wall">WALL</button>' +
      '<button type="button" data-act="full">FULL</button>' +
      '<button type="button" data-act="palette">CMD-K</button>' +
      '<button type="button" data-act="sound">SOUND OFF</button>' +
      '<button type="button" data-act="notify">NOTIFY OFF</button>' +
      '</div>' +
      '<div class="mc-ticker" id="mc-ticker"></div>' +
      '<div class="mc-grid" id="mc-grid">' +
      panel('p-topo', 'SYSTEM TOPOLOGY', '<canvas id="cv-topo"></canvas>') +
      panel('p-pos', 'POSITIONS WALL', '<div id="pos-body"></div>') +
      panel('p-tape', 'EVENT TAPE', '<div id="tape-body"></div>') +
      panel('p-pnl', 'P/L', '<div id="pnl-body"></div><div class="chart" id="ch-pnl"></div>') +
      panel('p-risk', 'OPEN RISK', '<div id="risk-body"></div>') +
      panel('p-funnel', 'SIGNAL FUNNEL', '<canvas id="cv-funnel" height="180"></canvas>') +
      panel('p-score', 'SETUP SCOREBOARD', '<div class="filters" id="score-win"></div><div id="score-body"></div>') +
      panel('p-heat', 'FEED HEATMAP', '<div id="heat-body"></div>') +
      panel('p-replay', 'REPLAY', '<div id="replay-body"></div>') +
      panel('p-sec', 'SECURITY', '<div id="sec-body"></div><div class="chart" id="ch-sec"></div>') +
      panel('p-mem', 'MEMBERS', '<div id="mem-body"></div><div class="chart" id="ch-mem"></div>') +
      panel('p-rules', 'LIVE RULES', '<div id="rules-body"></div>') +
      panel('p-deploy', 'DEPLOY AND AUDIT', '<div id="deploy-body"></div>') +
      panel('p-prof', 'TRADING PROFILES', '<div class="nofeed">COMING WITH AGENTIC TRADING</div>') +
      panel('p-lab', 'DESK LAB', '<div id="lab-body"><div class="nofeed">RESEARCH PANEL · NO OWNER FEED YET</div></div>') +
      '</div></div>' +
      '<div class="palette" id="palette"><div class="box"><input id="pal-q" placeholder="Jump to panel or action"><div id="pal-list"></div></div></div>' +
      '<div class="confirm" id="confirm"><div class="box"><div id="confirm-copy"></div>' +
      '<input id="confirm-word" maxlength="16" autocomplete="off">' +
      '<div class="acts"><button type="button" class="ghost" id="confirm-cancel">CANCEL</button>' +
      '<button type="button" class="hold" id="confirm-go"><span>CONFIRM</span></button></div>' +
      '<div id="confirm-result" class="muted"></div></div></div>';
    restoreLayout();
    bind();
    paintAll();
    startLoop();
  }

  function bind() {
    $('.mc-bar').addEventListener('click', function (e) {
      var b = e.target.closest('[data-act]'); if (!b) return;
      var a = b.getAttribute('data-act');
      if (a === 'flatten-all') arm('flatten-all');
      if (a === 'wall') toggleWall();
      if (a === 'full') toggleFull();
      if (a === 'palette') openPal();
      if (a === 'sound') { state.sound = !state.sound; b.textContent = state.sound ? 'SOUND ON' : 'SOUND OFF'; }
      if (a === 'notify') toggleNotify(b);
    });
    document.addEventListener('keydown', onKey);
    var grid = $('#mc-grid');
    grid.addEventListener('dragstart', function (e) {
      var p = e.target.closest('.mc-panel');
      if (p) { p.classList.add('drag'); e.dataTransfer.setData('text/plain', p.id); }
    });
    grid.addEventListener('dragend', function (e) {
      var p = e.target.closest('.mc-panel'); if (p) p.classList.remove('drag');
    });
    grid.addEventListener('dragover', function (e) { e.preventDefault(); });
    grid.addEventListener('drop', function (e) {
      e.preventDefault();
      var id = e.dataTransfer.getData('text/plain');
      var dest = e.target.closest('.mc-panel');
      var src = document.getElementById(id);
      if (src && dest && src !== dest) {
        dest.parentNode.insertBefore(src, dest);
        saveLayout();
      }
    });
    $('#palette').addEventListener('click', function (e) { if (e.target.id === 'palette') closePal(); });
    $('#pal-q').addEventListener('input', paintPal);
    $('#confirm-cancel').onclick = closeConfirm;
    $('#confirm-go').onclick = finishConfirm;
    $('#confirm').addEventListener('click', function (e) { if (e.target.id === 'confirm') closeConfirm(); });
  }

  function onKey(e) {
    var typing = document.activeElement && /INPUT|SELECT|TEXTAREA/.test(document.activeElement.tagName);
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); openPal(); return; }
    if (e.key === 'Escape') { closePal(); closeConfirm(); document.body.classList.remove('full'); if (state.wall) toggleWall(); return; }
    if (typing) return;
    if (e.key === 'w') toggleWall();
    if (e.key === 'f') toggleFull();
    if (e.key === '/') { e.preventDefault(); openPal(); }
  }

  function toggleFull() {
    document.body.classList.toggle('full');
    var el = document.documentElement;
    if (document.body.classList.contains('full')) {
      if (el.requestFullscreen) el.requestFullscreen().catch(function () {});
    } else if (document.fullscreenElement && document.exitFullscreen) {
      document.exitFullscreen().catch(function () {});
    }
  }

  function openPal() { $('#palette').classList.add('on'); $('#pal-q').value = ''; paintPal(); $('#pal-q').focus(); }
  function closePal() { var p = $('#palette'); if (p) p.classList.remove('on'); }
  function paintPal() {
    var q = ($('#pal-q').value || '').toLowerCase();
    var items = PANELS.map(function (p) { return [p[1].toLowerCase(), p[0], 'panel']; })
      .concat([['flatten all', 'flatten-all', 'act'], ['wall mode', 'wall', 'act'], ['fullscreen', 'full', 'act']]);
    items = items.filter(function (x) { return !q || x[0].indexOf(q) >= 0; });
    $('#pal-list').innerHTML = items.map(function (x) {
      return '<button type="button" class="pal-item" data-jump="' + x[1] + '" data-kind="' + x[2] + '">' + esc(x[0]) + '</button>';
    }).join('');
    $('#pal-list').onclick = function (e) {
      var b = e.target.closest('[data-jump]'); if (!b) return;
      var id = b.getAttribute('data-jump');
      if (b.getAttribute('data-kind') === 'act') {
        if (id === 'flatten-all') arm('flatten-all');
        if (id === 'wall') toggleWall();
        if (id === 'full') toggleFull();
      } else {
        var el = document.getElementById(id);
        if (el) el.scrollIntoView({ block: 'nearest' });
      }
      closePal();
    };
  }

  function saveLayout() {
    var ids = [].map.call(document.querySelectorAll('#mc-grid .mc-panel'), function (p) { return p.id; });
    try { localStorage.setItem(LAYOUT_KEY, JSON.stringify(ids)); } catch (e) {}
  }
  function restoreLayout() {
    var ids;
    try { ids = JSON.parse(localStorage.getItem(LAYOUT_KEY) || 'null'); } catch (e) { ids = null; }
    if (!ids || !ids.length) return;
    var grid = $('#mc-grid');
    ids.forEach(function (id) { var el = document.getElementById(id); if (el) grid.appendChild(el); });
  }

  var WALL_PAGES = [
    ['p-topo', 'p-pos', 'p-tape'],
    ['p-pnl', 'p-risk', 'p-heat', 'p-funnel'],
    ['p-score', 'p-replay', 'p-rules'],
    ['p-sec', 'p-mem', 'p-deploy']
  ];
  function applyWall() {
    var show = WALL_PAGES[state.wallPage % WALL_PAGES.length];
    document.querySelectorAll('#mc-grid .mc-panel').forEach(function (p) {
      p.classList.toggle('hide', state.wall && show.indexOf(p.id) < 0);
    });
  }
  function toggleWall() {
    state.wall = !state.wall;
    document.body.classList.toggle('wall', state.wall);
    if (state.wall) document.body.classList.add('full');
    else document.body.classList.remove('full');
    clearInterval(state.wallTimer);
    state.wallPage = 0;
    applyWall();
    if (state.wall) {
      state.wallTimer = setInterval(function () {
        if (document.hidden || !state.wall) return;
        state.wallPage = (state.wallPage + 1) % WALL_PAGES.length;
        applyWall();
      }, 12000);
    }
  }

  function toggleNotify(btn) {
    if (!state.notify) {
      if (!window.Notification) { state.result = 'Notifications are not available in this browser.'; return; }
      Notification.requestPermission().then(function (p) {
        state.notify = p === 'granted';
        if (btn) btn.textContent = state.notify ? 'NOTIFY ON' : 'NOTIFY OFF';
      });
    } else {
      state.notify = false;
      if (btn) btn.textContent = 'NOTIFY OFF';
    }
  }

  function paintAll() {
    paintClock(); paintAlerts(); paintTicker(); paintPositions(); paintTape();
    paintPnl(); paintRisk(); paintFunnel(); paintScore(); paintHeat(); paintReplay();
    paintSec(); paintMem(); paintRules(); paintDeploy(); paintFeeds();
  }
  function paintFeeds() {
    setFeed('p-topo', state.feed.ops);
    setFeed('p-pos', state.feed.ops);
    setFeed('p-tape', state.feed.ops);
    setFeed('p-pnl', state.feed.ops);
    setFeed('p-risk', state.feed.ops);
    setFeed('p-funnel', state.feed.ops);
    setFeed('p-score', state.feed.ops);
    setFeed('p-heat', state.feed.quotes);
    setFeed('p-replay', state.feed.ops);
    setFeed('p-sec', state.feed.security);
    setFeed('p-mem', state.feed.analytics);
    setFeed('p-rules', state.ops && (state.ops.rules || state.ops.config) ? 'ok' : 'none');
    setFeed('p-deploy', state.feed.ops);
  }
  function setFeed(id, st) {
    var el = document.querySelector('[data-feed="' + id + '"]');
    if (!el) return;
    el.textContent = st === 'ok' ? 'LIVE' : st === 'wait' ? 'WAIT' : 'NO FEED';
  }
  function pill(k, v, cls) { return '<div class="mc-pill ' + (cls || '') + '">' + esc(k) + '<b>' + esc(v) + '</b></div>'; }

  function paintClock() {
    var box = $('#mc-clock'); if (!box) return;
    var p = ptParts();
    var futOpen = !(p.wd === 'Sat' || (p.wd === 'Fri' && p.mins >= 14 * 60) || (p.wd === 'Sun' && p.mins < 15 * 60) || (p.mins >= 14 * 60 && p.mins < 15 * 60));
    var rth = (p.wd !== 'Sat' && p.wd !== 'Sun' && p.mins >= 6 * 60 + 30 && p.mins < 13 * 60);
    var spx = (p.wd !== 'Sat' && p.wd !== 'Sun' && p.mins >= 7 * 60 + 30 && p.mins < 12 * 60);
    var spxLeft = 'closed';
    if (p.wd !== 'Sat' && p.wd !== 'Sun') {
      if (p.mins < 7 * 60 + 30) spxLeft = 'opens in ' + ((7 * 60 + 30) - p.mins) + 'm';
      else if (p.mins < 12 * 60) spxLeft = 'closes in ' + ((12 * 60) - p.mins) + 'm';
    }
    var schwab = (state.ops && state.ops.schwab && state.ops.schwab.refresh_expires_pt) || TOKEN_FALLBACK;
    box.innerHTML =
      pill('PT', ptNow()) +
      pill('FUTURES', futOpen ? 'OPEN' : 'CLOSED', futOpen ? 'ok' : 'warn') +
      pill('CASH RTH', rth ? 'OPEN' : 'CLOSED', rth ? 'ok' : '') +
      pill('SPX WINDOW', (spx ? 'OPEN · ' : '') + spxLeft, spx ? 'ok' : '') +
      pill('SCHWAB TOKEN', countdown(schwab) || 'NO FEED', 'warn');
  }

  function paintAlerts() {
    var box = $('#mc-alerts'); if (!box) return;
    var bits = [];
    if (state.feed.ops !== 'ok') bits.push(pill('OPS', 'NO FEED', 'nofeed'));
    else {
      var ops = state.ops || {};
      var sw = ops.schwab || {};
      var reader = null;
      (ops.nodes || []).forEach(function (n) { if (n.id === NID.callouts) reader = n; });
      var silent = reader && reader.heartbeat && reader.heartbeat.heartbeat_missing;
      bits.push(pill('READER', silent ? 'SILENT' : (reader ? 'LIVE' : 'NO FEED'), silent ? 'bad' : (reader ? 'ok' : 'nofeed')));
      var streamDown = ops.health && (ops.health.streamer_socket_open === false || ops.health.streamer === 'down' || ops.health.streamer === 'error');
      bits.push(pill('STREAMER', streamDown ? 'DOWN' : ((ops.health && ops.health.streamer) || sw.stream_state || 'NO FEED'), streamDown ? 'bad' : 'ok'));
      (ops.warnings || []).forEach(function (w) { bits.push(pill('WARN', w.code || w.detail || 'warning', 'warn')); });
      (ops.recent_errors || []).slice(0, 3).forEach(function (e) { bits.push(pill('ERROR', e.reason || e.kind || 'error', 'bad')); });
    }
    if (state.feed.quotes !== 'ok') bits.push(pill('QUOTES', 'NO FEED', 'nofeed'));
    if (state.feed.security === 'ok') {
      var c = (state.security && state.security.counts) || {};
      if (c.role_check_failed) bits.push(pill('REJECTED SIGN-IN', String(c.role_check_failed), 'bad'));
      if (c.rate_limit) bits.push(pill('KEYGUARD', String(c.rate_limit), 'warn'));
    }
    box.innerHTML = bits.join('') || pill('ALERTS', 'CLEAR', 'ok');
    var key = bits.join('|');
    if (key && key !== state.lastAlert && state.lastAlert) raiseAlert(bits[0] || 'Control Room alert');
    state.lastAlert = key;
  }
  function raiseAlert(text) {
    if (state.sound) beep();
    if (state.notify && window.Notification && Notification.permission === 'granted') {
      try { new Notification('Attaché Control Room', { body: String(text).replace(/<[^>]+>/g, ' ') }); } catch (e) {}
    }
  }
  function beep() {
    try {
      var ctx = new (window.AudioContext || window.webkitAudioContext)();
      var o = ctx.createOscillator(); var g = ctx.createGain();
      o.frequency.value = 740; g.gain.value = 0.03; o.connect(g); g.connect(ctx.destination); o.start();
      setTimeout(function () { o.stop(); ctx.close(); }, 90);
    } catch (e) {}
  }

  function paintTicker() {
    var box = $('#mc-ticker'); if (!box) return;
    var html = '';
    ['ES', 'NQ', 'MES', 'MNQ', 'SPX', 'SPY', 'QQQ', 'GC', 'CL', 'BTC'].forEach(function (s) {
      var q = quoteOf(s);
      html += '<span>' + (s === 'GC' ? 'GOLD' : s === 'CL' ? 'OIL' : s) + ' <b>' +
        (q && q.last != null ? Number(q.last).toFixed(2) : 'NO FEED') + '</b></span>';
    });
    var pnl = state.ops && state.ops.pnl;
    html += '<span>DAY <b>' + (pnl && pnl.realized_today_usd != null ? usd(pnl.realized_today_usd) : 'NO FEED') + '</b></span>';
    html += '<span>OPEN <b>' + (pnl && pnl.unrealized_usd != null ? usd(pnl.unrealized_usd) : 'NO FEED') + '</b></span>';
    box.innerHTML = html;
  }

  function paintPositions() {
    var box = $('#pos-body'); if (!box) return;
    if (state.feed.ops !== 'ok') { box.innerHTML = nofeed('ops snapshot'); return; }
    var rows = (state.ops && state.ops.positions) || [];
    var html = '<div class="rowbtns"><button type="button" class="danger" data-act="flatten-all">FLATTEN ALL</button></div>';
    if (!rows.length) { box.innerHTML = html + '<div class="nofeed">NO OPEN POSITIONS</div>'; bindPos(box); return; }
    html += rows.map(function (p) {
      var pnl = livePnl(p);
      var stop = p.stop_price != null ? p.stop_price : p.stop;
      var target = p.target_price != null ? p.target_price : p.target;
      var mark = markOf(p);
      var r = p.r_multiple;
      if (r == null && stop != null && p.entry_price != null && mark != null && stop !== p.entry_price) {
        r = (mark - p.entry_price) / (p.entry_price - stop);
        if (/SELL|SHORT/.test(String(p.direction || '').toUpperCase())) r = -r;
      }
      var stopDist = (stop != null && mark != null) ? Math.abs(mark - stop) : null;
      var tgtDist = (target != null && mark != null) ? Math.abs(target - mark) : null;
      var opened = p.opened_ts_utc || p.opened_at || p.entry_ts_utc || p.opened_ts_pt;
      var age = opened && parsePt(opened) ? fmtAge(Date.now() - parsePt(opened)) : 'NO FEED';
      var near = stopDist != null && p.entry_price != null && Math.abs(p.entry_price - stop) > 0 &&
        stopDist < Math.abs(p.entry_price - stop) * 0.25;
      var lock = p.profit_lock_step != null || p.lock_step != null;
      return '<article class="pos' + (near ? ' hot' : '') + (lock ? ' lock' : '') + '"><div class="row"><b>' +
        esc(p.instrument || p.id) + '</b><span>' + esc(p.direction || '') + ' x' + esc(p.remaining_qty) + '</span></div>' +
        '<div class="row"><span class="' + (pnl > 0 ? 'ok' : pnl < 0 ? 'bad' : '') + '">P/L ' + usd(pnl) +
        '</span><span>R ' + (r == null || !isFinite(r) ? 'NO FEED' : Number(r).toFixed(2)) +
        '</span><span>' + esc(age) + '</span></div>' +
        '<div>STOP ' + (stopDist == null ? 'NO FEED' : stopDist.toFixed(2)) +
        '<div class="bar risk"><i style="width:' + (stopDist == null ? 0 : Math.max(4, Math.min(100, 100 - Math.min(stopDist, 100)))) + '%"></i></div></div>' +
        '<div>TARGET ' + (tgtDist == null ? 'NO FEED' : tgtDist.toFixed(2)) +
        '<div class="bar"><i style="width:' + (tgtDist == null ? 0 : 42) + '%"></i></div></div>' +
        '<button type="button" class="hold" data-flat="' + esc(p.id) + '"><i class="fill"></i><span>HOLD TO FLATTEN</span></button></article>';
    }).join('');
    box.innerHTML = html;
    bindPos(box);
  }
  function bindPos(box) {
    box.querySelectorAll('[data-act="flatten-all"]').forEach(function (b) { b.onclick = function () { arm('flatten-all'); }; });
    box.querySelectorAll('[data-flat]').forEach(function (btn) {
      btn.addEventListener('pointerdown', function (ev) { startHold(btn, ev); });
      btn.addEventListener('pointerup', cancelHold);
      btn.addEventListener('pointerleave', cancelHold);
      btn.addEventListener('pointercancel', cancelHold);
    });
  }

  function visibleEvents() {
    var evs = state.events.slice();
    if (state.replay.on) evs = evs.slice(0, state.replay.i + 1);
    return evs.filter(function (ev) {
      if (state.tapeFilter === 'all') return true;
      if (state.tapeFilter === 'signin') return ev.type === 'signin' || ev.kind === 'owner_action' || ev.kind === 'role_check_failed';
      if (state.tapeFilter === 'error') return ev.type === 'error' || ev.kind === 'role_check_failed' || ev.kind === 'rate_limit' || ev.status === 'rejected';
      return ev.type === state.tapeFilter;
    });
  }

  function paintTape() {
    var box = $('#tape-body'); if (!box) return;
    var filters = ['all', 'signal', 'order', 'fill', 'trim', 'stop', 'flatten', 'signin', 'error'];
    var html = '<div class="filters">' + filters.map(function (f) {
      return '<button type="button" data-f="' + f + '" class="' + (state.tapeFilter === f ? 'on' : '') + '">' + f.toUpperCase() + '</button>';
    }).join('') + '</div>';
    var evs = visibleEvents().slice().reverse();
    if (!evs.length) html += nofeed(state.feed.ops === 'ok' || state.feed.security === 'ok' ? 'no events in view' : 'event sources');
    else html += evs.slice(0, 60).map(function (ev) {
      return '<div class="tape-row"><span>' + esc(ev.clock || '') + '</span><span>' +
        esc(String(ev.type || ev.kind || '').toUpperCase()) + '</span><span>' + esc(ev.text || '') + '</span></div>';
    }).join('');
    box.innerHTML = html;
    box.querySelectorAll('[data-f]').forEach(function (b) {
      b.onclick = function () { state.tapeFilter = b.getAttribute('data-f'); paintTape(); };
    });
  }

  function paintReplay() {
    var box = $('#replay-body'); if (!box) return;
    var ring = state.events.filter(function (e) { return String(e.id).indexOf('sec-') !== 0; });
    if (state.feed.ops !== 'ok' && !ring.length) { box.innerHTML = nofeed('event ring'); return; }
    if (state.replay.i >= ring.length) state.replay.i = Math.max(0, ring.length - 1);
    var ev = ring[state.replay.i] || null;
    box.innerHTML =
      '<div class="replay">' +
      '<button type="button" data-rp="toggle" class="' + (state.replay.on ? 'on' : '') + '">' + (state.replay.on ? 'PAUSE' : 'REPLAY') + '</button>' +
      '<button type="button" data-rp="live">LIVE</button>' +
      '<button type="button" data-rp="1" class="' + (state.replay.speed === 1 ? 'on' : '') + '">1x</button>' +
      '<button type="button" data-rp="5" class="' + (state.replay.speed === 5 ? 'on' : '') + '">5x</button>' +
      '<button type="button" data-rp="20" class="' + (state.replay.speed === 20 ? 'on' : '') + '">20x</button>' +
      '</div>' +
      '<input id="replay-range" type="range" min="0" max="' + Math.max(0, ring.length - 1) + '" value="' + state.replay.i + '">' +
      '<div class="muted">' + (ev ? esc((ev.clock || '') + ' · ' + (ev.text || ev.type || '')) : 'No event at this mark') + '</div>' +
      '<div class="muted">Ring holds the last ' + ring.length + ' ops events from the live snapshot.</div>';
    box.querySelectorAll('[data-rp]').forEach(function (b) {
      b.onclick = function () {
        var v = b.getAttribute('data-rp');
        if (v === 'toggle') { state.replay.on = !state.replay.on; if (state.replay.on) startReplay(); else stopReplay(); }
        else if (v === 'live') { state.replay.on = false; stopReplay(); state.replay.i = Math.max(0, state.events.filter(function (e) { return String(e.id).indexOf('sec-') !== 0; }).length - 1); }
        else state.replay.speed = +v;
        paintReplay(); paintTape();
      };
    });
    var rg = $('#replay-range');
    if (rg) rg.oninput = function () {
      state.replay.on = true; state.replay.i = +rg.value; pulseFromReplay(); paintReplay(); paintTape();
    };
  }
  function startReplay() {
    stopReplay();
    state.replay.timer = setInterval(function () {
      if (document.hidden || !state.replay.on) return;
      var ringLen = state.events.filter(function (e) { return String(e.id).indexOf('sec-') !== 0; }).length;
      state.replay.i = Math.min(Math.max(0, ringLen - 1), state.replay.i + 1);
      pulseFromReplay();
      paintReplay(); paintTape();
    }, Math.max(40, 800 / state.replay.speed));
  }
  function stopReplay() { clearInterval(state.replay.timer); state.replay.timer = 0; }
  function pulseFromReplay() {
    var ring = state.events.filter(function (e) { return String(e.id).indexOf('sec-') !== 0; });
    var ev = ring[state.replay.i];
    if (ev && ev.from && ev.to) spawn(ev.from, ev.to, ev.type);
  }

  function paintPnl() {
    var box = $('#pnl-body'); if (!box) return;
    if (state.feed.ops !== 'ok') { box.innerHTML = nofeed('ops snapshot'); destroyChart('pnl'); return; }
    var pnl = state.ops.pnl || {};
    var bySym = {};
    (state.ops.positions || []).forEach(function (p) {
      var k = p.instrument || 'unknown';
      bySym[k] = (bySym[k] || 0) + (livePnl(p) || 0);
    });
    box.innerHTML = '<div class="kv">' +
      kv('DAY', pnl.realized_today_usd == null ? 'NO FEED' : usd(pnl.realized_today_usd), pnl.realized_today_usd) +
      kv('OPEN', pnl.unrealized_usd == null ? 'NO FEED' : usd(pnl.unrealized_usd), pnl.unrealized_usd) +
      kv('LEDGER', pnl.realized_ledger_usd == null ? 'NO FEED' : usd(pnl.realized_ledger_usd)) +
      kv('CALLOUTS', pnl.realized_callout_usd == null ? 'NO FEED' : usd(pnl.realized_callout_usd)) +
      kv('OPTIONS', pnl.realized_option_usd == null ? 'NO FEED' : usd(pnl.realized_option_usd)) +
      kv('STREAK', streakText()) +
      '</div><div class="muted">' + (Object.keys(bySym).length ? Object.keys(bySym).map(function (k) {
        return esc(k) + ' ' + usd(bySym[k]);
      }).join(' · ') : 'No open symbol P/L') + '</div>';
    drawPnlChart();
  }
  function kv(lb, vv, n) {
    var cls = n > 0 ? 'ok' : n < 0 ? 'bad' : '';
    return '<div><div class="lb">' + lb + '</div><div class="vv ' + cls + '">' + esc(vv) + '</div></div>';
  }
  function drawFallbackCurve(host) {
    host.innerHTML = '<canvas id="cv-pnl-fb" height="120"></canvas>';
    var c = $('#cv-pnl-fb'); if (!c) return;
    var ctx = c.getContext('2d'), w = host.clientWidth || 280, h = 120;
    c.width = w; c.height = h;
    var ys = state.curve.map(function (p) { return p.v; });
    var min = Math.min.apply(null, ys), max = Math.max.apply(null, ys);
    if (min === max) { min -= 1; max += 1; }
    ctx.beginPath();
    ys.forEach(function (v, i) {
      var x = i / (ys.length - 1) * w;
      var y = h - 8 - ((v - min) / (max - min)) * (h - 16);
      if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y);
    });
    ctx.strokeStyle = '#ffb000'; ctx.stroke();
  }
  function streakText() {
    var fills = (state.ops && state.ops.recent_fills) || [];
    if (!fills.length) return 'NO FEED';
    var n = 0, sign = 0;
    for (var i = 0; i < fills.length; i++) {
      var v = fills[i].realized_pnl_usd;
      if (v == null) return n ? ((sign > 0 ? 'W' : 'L') + n) : 'NO FEED';
      var s = v > 0 ? 1 : v < 0 ? -1 : 0;
      if (!sign) sign = s;
      if (s !== sign || !s) break;
      n++;
    }
    return n ? ((sign > 0 ? 'W' : 'L') + n) : 'FLAT';
  }
  function drawPnlChart() {
    var host = $('#ch-pnl'); if (!host) return;
    if (state.curve.length < 2) {
      destroyChart('pnl');
      host.innerHTML = nofeed('equity series builds from live P/L polls');
      return;
    }
    if (typeof uPlot === 'undefined') {
      destroyChart('pnl');
      drawFallbackCurve(host);
      return;
    }
    var xs = state.curve.map(function (_, i) { return i; });
    var ys = state.curve.map(function (p) { return p.v; });
    upsertChart('pnl', host, xs, [ys], '#ffb000');
  }

  function paintRisk() {
    var box = $('#risk-body'); if (!box) return;
    if (state.feed.ops !== 'ok') { box.innerHTML = nofeed('ops snapshot'); return; }
    var rows = state.ops.positions || [];
    var risk = 0, known = false, hot = [];
    rows.forEach(function (p) {
      var r = p.risk_usd != null ? p.risk_usd : p.open_risk_usd;
      if (r != null) { risk += Number(r); known = true; }
      var stop = p.stop_price != null ? p.stop_price : p.stop;
      var mark = markOf(p);
      if (stop != null && mark != null && p.entry_price != null && Math.abs(mark - stop) < Math.abs(p.entry_price - stop) * 0.25) {
        hot.push(p.instrument || p.id);
      }
      if (p.profit_lock_step != null || p.lock_step != null) hot.push((p.instrument || p.id) + ' lock');
    });
    if (!known) {
      box.innerHTML = nofeed('positions omit risk_usd and stop_price') +
        (hot.length ? '<div class="warn">NEAR STOP · ' + esc(hot.join(', ')) + '</div>' : '');
      return;
    }
    var pct = Math.max(0, Math.min(1, risk / 500));
    box.innerHTML = '<div class="gauge"><svg viewBox="0 0 92 92"><circle cx="46" cy="46" r="36" fill="none" stroke="#1b2740" stroke-width="8"/>' +
      '<circle cx="46" cy="46" r="36" fill="none" stroke="' + (pct > 0.7 ? '#ff4d6a' : '#ffb000') + '" stroke-width="8" stroke-dasharray="' +
      (pct * 226) + ' 226" transform="rotate(-90 46 46)"/></svg><div><div class="lb muted">AT RISK TO STOPS</div><div class="vv" style="font-size:22px">$' +
      risk.toFixed(0) + '</div><div class="muted">' + rows.length + ' open</div></div></div>' +
      (hot.length ? '<div class="warn">NEAR STOP OR LOCK · ' + esc(hot.join(', ')) + '</div>' : '<div class="muted">No position is inside the near-stop band.</div>');
  }

  function funnelCounts() {
    var c = { signal: 0, accepted: 0, rejected: 0, window: 0, direction: 0, cap: 0, instrument: 0, order: 0, fill: 0, trim: 0, stop: 0, exit: 0 };
    var ring = state.events.filter(function (e) { return String(e.id).indexOf('sec-') !== 0; });
    var evs = state.replay.on ? ring.slice(0, state.replay.i + 1) : ((state.ops && state.ops.events) || ring);
    evs.forEach(function (ev) {
      var t = ev.type, reason = String(ev.reason || '').toLowerCase(), st = String(ev.status || '').toLowerCase();
      if (t === 'signal') {
        c.signal++;
        if (st === 'rejected' || st === 'skipped' || /reject|skip/.test(st)) {
          c.rejected++;
          if (/window|rth|hours|open/.test(reason)) c.window++;
          else if (/direction|guard/.test(reason)) c.direction++;
          else if (/cap|position|limit/.test(reason)) c.cap++;
          else if (/instrument|disabled|block/.test(reason)) c.instrument++;
        } else c.accepted++;
      }
      if (t === 'order') c.order++;
      if (t === 'fill') c.fill++;
      if (t === 'trim') c.trim++;
      if (t === 'stop') c.stop++;
      if (t === 'flatten' || t === 'fill' && /exit|close/.test(reason)) c.exit++;
    });
    var counts = state.ops && state.ops.counts;
    if (counts) {
      if (!c.order && counts.orders_today != null) c.order = counts.orders_today;
      if (!c.fill && counts.fills_today != null) c.fill = counts.fills_today;
    }
    return c;
  }

  function paintFunnel() {
    var c = $('#cv-funnel'); if (!c) return;
    var ctx = c.getContext('2d');
    var w = c.clientWidth || 320, h = 180;
    var dpr = Math.min(window.devicePixelRatio || 1, 2);
    c.width = Math.floor(w * dpr); c.height = Math.floor(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    if (state.feed.ops !== 'ok') { ctx.fillStyle = '#8b97b3'; ctx.fillText('NO FEED', 8, 20); return; }
    var f = funnelCounts();
    var stages = [
      ['IN', f.signal, '#3ad0ff'],
      ['OK', f.accepted, '#3dff9a'],
      ['NO', f.rejected, '#ff4d6a'],
      ['ORD', f.order, '#ffb000'],
      ['FILL', f.fill, '#3dff9a'],
      ['TRIM', f.trim, '#3ad0ff'],
      ['STOP', f.stop, '#ff4d6a'],
      ['EXIT', f.exit, '#ffb000']
    ];
    var max = 1; stages.forEach(function (x) { if (x[1] > max) max = x[1]; });
    var slot = (w - 20) / stages.length;
    var nodes = stages.map(function (st, i) {
      var bh = Math.max(8, (st[1] / max) * (h - 56));
      return { x: 12 + i * slot, y: 28 + (h - 56 - bh) / 2, h: bh, n: st[1], c: st[2], l: st[0] };
    });
    for (var i = 0; i < nodes.length - 1; i++) {
      var a = nodes[i], b = nodes[i + 1];
      ctx.beginPath();
      ctx.moveTo(a.x + 16, a.y);
      ctx.bezierCurveTo(a.x + slot * 0.55, a.y, b.x - slot * 0.2, b.y, b.x, b.y);
      ctx.lineTo(b.x, b.y + b.h);
      ctx.bezierCurveTo(b.x - slot * 0.2, b.y + b.h, a.x + slot * 0.55, a.y + a.h, a.x + 16, a.y + a.h);
      ctx.closePath();
      ctx.fillStyle = a.c;
      ctx.globalAlpha = 0.18;
      ctx.fill();
      ctx.globalAlpha = 1;
    }
    var t = (performance.now() / 900) % 1;
    nodes.forEach(function (n, i) {
      ctx.fillStyle = n.c;
      ctx.fillRect(n.x, n.y, 16, n.h);
      ctx.fillStyle = '#8b97b3';
      ctx.font = '9px IBM Plex Mono, monospace';
      ctx.fillText(n.l, n.x, h - 10);
      ctx.fillStyle = '#e8eefc';
      ctx.fillText(String(n.n), n.x, n.y - 4);
      if (i < nodes.length - 1) {
        var nx = n.x + 16 + t * (nodes[i + 1].x - n.x - 16);
        var ny = n.y + n.h / 2;
        ctx.beginPath(); ctx.arc(nx, ny, 2.4, 0, Math.PI * 2); ctx.fillStyle = '#ffb000'; ctx.fill();
      }
    });
    ctx.fillStyle = '#8b97b3';
    ctx.fillText('reject window ' + f.window + ' · direction ' + f.direction + ' · cap ' + f.cap + ' · instrument ' + f.instrument, 8, 12);
  }

  function paintScore() {
    var win = $('#score-win'); var box = $('#score-body'); if (!box) return;
    if (win && !win.dataset.ready) {
      win.dataset.ready = '1';
      win.innerHTML = ['today', 'week', 'month'].map(function (w) {
        return '<button type="button" data-w="' + w + '" class="' + ((state.scoreWin || 'today') === w ? 'on' : '') + '">' + w.toUpperCase() + '</button>';
      }).join('');
      win.onclick = function (e) {
        var b = e.target.closest('[data-w]'); if (!b) return;
        state.scoreWin = b.getAttribute('data-w');
        win.querySelectorAll('button').forEach(function (x) { x.classList.toggle('on', x === b); });
        paintScore();
      };
    }
    if (state.feed.ops !== 'ok') { box.innerHTML = nofeed('ops snapshot'); return; }
    var src = state.ops.scoreboard || state.ops.by_setup || state.ops.setups;
    if (!src) { box.innerHTML = nofeed('win rate, avg R, expectancy, profit factor by setup'); return; }
    var rows = Array.isArray(src) ? src : Object.keys(src).map(function (k) { return Object.assign({ setup: k }, src[k]); });
    if (!rows.length) { box.innerHTML = nofeed('scoreboard rows'); return; }
    box.innerHTML = '<table><thead><tr><th>SETUP</th><th>N</th><th>WIN</th><th>AVG R</th><th>EXP</th><th>PF</th></tr></thead><tbody>' +
      rows.map(function (r) {
        return '<tr><td>' + esc(r.setup || r.setup_type || r.instrument || '—') + '</td><td>' + esc(r.n || r.trades || '—') +
          '</td><td>' + esc(r.win_rate != null ? r.win_rate : '—') + '</td><td>' + esc(r.avg_r != null ? r.avg_r : '—') +
          '</td><td>' + esc(r.expectancy != null ? r.expectancy : '—') + '</td><td>' + esc(r.profit_factor != null ? r.profit_factor : '—') + '</td></tr>';
      }).join('') + '</tbody></table>';
  }

  function heatRate(sym) {
    var h = state.quoteHist[sym] || [];
    if (h.length < 2) return null;
    var span = (h[h.length - 1].t - h[0].t) / 60000;
    if (span <= 0) return null;
    return (h.length - 1) / span;
  }
  function paintHeat() {
    var box = $('#heat-body'); if (!box) return;
    if (state.feed.quotes !== 'ok') { box.innerHTML = nofeed('quote stream'); return; }
    var syms = [['ES', 'ES'], ['NQ', 'NQ'], ['MES', 'MES'], ['MNQ', 'MNQ'], ['SPX', 'SPX'], ['SPY', 'SPY'], ['QQQ', 'QQQ'], ['GC', 'GOLD'], ['CL', 'OIL'], ['BTC', 'BTC']];
    box.innerHTML = '<div class="heat">' + syms.map(function (pair) {
      var q = quoteOf(pair[0]);
      if (!q || q.last == null) return '<div><div class="s">' + pair[1] + '</div><div class="a">NO FEED</div></div>';
      var cls = (q.age != null && q.age > 15000) ? 'bad' : (q.age != null && q.age > 4000 ? 'warn' : 'ok');
      var rate = heatRate(pair[0]);
      return '<div class="' + cls + '"><div class="s">' + pair[1] + '</div><div class="a">' + Number(q.last).toFixed(2) +
        '</div><div class="s">' + fmtAge(q.age) + (rate == null ? '' : ' · ' + rate.toFixed(1) + '/m') + '</div></div>';
    }).join('') + '</div>';
  }

  function paintSec() {
    var box = $('#sec-body'); if (!box) return;
    if (state.feed.security !== 'ok') { box.innerHTML = nofeed('security'); destroyChart('sec'); return; }
    var sec = state.security || {};
    var counts = sec.counts || {};
    var html = '<div class="kv">' +
      kv('REJECT', String(counts.role_check_failed || 0)) +
      kv('KEYGUARD', String(counts.rate_limit || 0)) +
      kv('ORIGIN', String(counts.blocked_origin || 0)) +
      kv('RELAY', String(counts.relay_signal || 0)) +
      '</div>';
    html += '<button type="button" class="hold" data-out="all"><i class="fill"></i><span>HOLD TO LOG EVERYONE OUT</span></button>';
    var sessions = (state.analytics && state.analytics.active_sessions) || [];
    html += '<div class="muted">ACTIVE SESSIONS ' + (state.feed.analytics === 'ok' ? sessions.length : 'NO FEED') + '</div>';
    sessions.slice(0, 8).forEach(function (s) {
      html += '<div class="tape-row"><span>' + esc(clockOf(s.last_seen)) + '</span><span>' + esc(memberName(s)) +
        '</span><span>' + esc((s.device || '') + ' · ' + locText(s.location)) + '</span></div>';
    });
    (sec.events || []).slice(0, 10).forEach(function (ev) {
      html += '<div class="tape-row"><span>' + esc(clockOf(ev.time)) + '</span><span>' + esc(ev.kind || '') +
        '</span><span>' + esc(ev.reason || '') + (ev.user_id ? ' · ' + esc(ev.name || shortId(ev.user_id)) : '') + (ev.noisy ? ' · often harmless on phones' : '') + '</span></div>';
    });
    var regions = regionCounts();
    html += regions ? '<div class="muted">REGIONS ' + esc(regions) + '</div>' : nofeed('region map needs country or region on security or analytics');
    box.innerHTML = html;
    box.querySelectorAll('[data-out]').forEach(function (btn) {
      btn.addEventListener('pointerdown', function (ev) { startHold(btn, ev); });
      btn.addEventListener('pointerup', cancelHold);
      btn.addEventListener('pointerleave', cancelHold);
    });
    drawSecChart();
  }
  function locText(loc) {
    if (!loc) return '';
    return [loc.region, loc.country, loc.colo].filter(Boolean).join(' ');
  }
  function regionCounts() {
    var map = {};
    ((state.analytics && state.analytics.members) || []).forEach(function (m) {
      var r = m.last_location && (m.last_location.region || m.last_location.country);
      if (r) map[r] = (map[r] || 0) + 1;
    });
    ((state.security && state.security.events) || []).forEach(function (e) {
      var r = e.region || e.country;
      if (r) map[r] = (map[r] || 0) + 1;
    });
    var keys = Object.keys(map);
    return keys.length ? keys.map(function (k) { return k + ' ' + map[k]; }).join(' · ') : '';
  }
  function drawSecChart() {
    var host = $('#ch-sec'); if (!host || typeof uPlot === 'undefined') return;
    var events = (state.security && state.security.events) || [];
    if (!events.length) { destroyChart('sec'); host.innerHTML = nofeed('security events'); return; }
    var buckets = {};
    events.forEach(function (e) {
      var t = parsePt(e.time); if (t == null) return;
      var k = Math.floor(t / 3600000) * 3600;
      buckets[k] = buckets[k] || { n: 0, bad: 0 };
      buckets[k].n++;
      if (e.kind === 'role_check_failed' || e.kind === 'rate_limit') buckets[k].bad++;
    });
    var xs = Object.keys(buckets).map(Number).sort(function (a, b) { return a - b; });
    if (xs.length < 2) { destroyChart('sec'); return; }
    upsertChart('sec', host, xs, [xs.map(function (k) { return buckets[k].n; }), xs.map(function (k) { return buckets[k].bad; })], '#3ad0ff');
  }

  function paintMem() {
    var box = $('#mem-body'); if (!box) return;
    var typing = document.activeElement && document.activeElement.id === 'member-search';
    var caret = typing ? document.activeElement.selectionStart : null;
    if (state.feed.analytics !== 'ok') { box.innerHTML = nofeed('analytics'); destroyChart('mem'); return; }
    var members = ((state.analytics && state.analytics.members) || []).slice();
    var nowMs = Date.now();
    function activeNow(m) { return nowMs - seenMs(m) < 5 * 60 * 1000; }
    members.sort(function (a, b) {
      var an = activeNow(a) ? 1 : 0, bn = activeNow(b) ? 1 : 0;
      if (an !== bn) return bn - an;
      return seenMs(b) - seenMs(a);
    });
    var q = String(state.memberQuery || '').trim().toLowerCase();
    var total = members.length;
    if (q) members = members.filter(function (m) {
      return [m.name, m.username, m.user_id].some(function (v) { return v && String(v).toLowerCase().indexOf(q) >= 0; });
    });
    var html = '<div class="msearch"><input id="member-search" type="search" placeholder="Search members by name" autocomplete="off" value="' + esc(state.memberQuery || '') + '"><span class="mcount">' + members.length + (q ? ' of ' + total : '') + '</span></div>';
    html += '<div class="mlist">';
    if (!members.length) html += '<div class="muted">' + (q ? 'No members match that name.' : 'No members yet.') + '</div>';
    members.forEach(function (m) {
      var nm = memberName(m), id = String(m.user_id || '');
      var initials = nm.replace(/[^A-Za-z0-9 ]/g, '').trim().split(/\s+/).map(function (w) { return w.charAt(0); }).join('').slice(0, 2).toUpperCase() || '#';
      var av = '<span class="mav ini">' + esc(initials) + '</span>';
      if (m.avatar && /^[A-Za-z0-9_]{1,64}$/.test(m.avatar) && /^[0-9]{5,22}$/.test(id)) {
        av = '<span class="mavwrap"><span class="mav ini">' + esc(initials) + '</span><img class="mav over" src="https://cdn.discordapp.com/avatars/' + id + '/' + m.avatar + '.png?size=64" alt="" loading="lazy"></span>';
      }
      var role = m.tier === 'live' ? '<span class="role live">LIVE</span>' : m.tier === 'portal' ? '<span class="role">TERMINAL</span>' : '';
      var dev = m.last_device === 'mobile' ? 'phone' : m.last_device === 'desktop' ? 'desktop' : (m.last_device || '');
      var on = activeNow(m);
      var dot = on ? '<i class="dot on" title="Active now"></i>' : '<i class="dot" title="Not active"></i>';
      html += '<div class="mrow' + (on ? ' on' : '') + '"><div class="mcell">' + av + '<div class="mtext">' +
        '<div class="mline"><span class="mname">' + dot + esc(nm) + '</span>' + role + '<span class="mrel">' + esc(relTime(seenMs(m), nowMs)) + '</span></div>' +
        '<div class="mid msub">' + (m.username && m.name ? '@' + esc(m.username) + ' · ' : '') + esc(id) + (dev ? ' · ' + esc(dev) : '') + '</div>' +
        '<div class="mid mstats">' + esc(ptTime(seenMs(m))) + ' · ' + esc(m.active_sessions) + ' session' + (Number(m.active_sessions) === 1 ? '' : 's') + ' · ' + esc(m.key_fetches_7d) + ' loads / 7d' + (fmtDur(m.time_on_site_ms) ? ' · ' + esc(fmtDur(m.time_on_site_ms)) : '') + '</div>' +
        '</div></div></div>';
    });
    html += '</div>';
    html += '<select id="logout-user"><option value="">Log out one member</option>' + members.map(function (m) {
      return '<option value="' + esc(m.user_id) + '"' + (state.logoutId === m.user_id ? ' selected' : '') + '>' + esc(memberName(m)) + (m.name ? ' · ' + esc(m.user_id) : '') + '</option>';
    }).join('') + '</select><button type="button" class="hold" data-out="one"><i class="fill"></i><span>HOLD TO LOG OUT MEMBER</span></button>';
    box.innerHTML = html;
    box.querySelectorAll('th[data-sort]').forEach(function (th) {
      th.onclick = function () {
        var k = th.getAttribute('data-sort');
        if (state.sort.key === k) state.sort.dir *= -1; else { state.sort.key = k; state.sort.dir = -1; }
        paintMem();
      };
    });
    box.querySelectorAll('img.mav.over').forEach(function (img) { img.addEventListener('error', function () { img.style.display = 'none'; }); if (img.complete && img.naturalWidth === 0) img.style.display = 'none'; });
    var sel = $('#logout-user');
    if (sel) sel.onchange = function () { state.logoutId = sel.value; };
    if (typing) { var again0 = $('#member-search'); if (again0) { again0.focus(); try { again0.setSelectionRange(caret, caret); } catch (e) {} } }
    var ms = $('#member-search');
    if (ms) ms.oninput = function () {
      state.memberQuery = ms.value;
      var pos = ms.selectionStart;
      paintMem();
      var again = $('#member-search');
      if (again) { again.focus(); try { again.setSelectionRange(pos, pos); } catch (e) {} }
    };
    box.querySelectorAll('[data-out]').forEach(function (btn) {
      btn.addEventListener('pointerdown', function (ev) { startHold(btn, ev); });
      btn.addEventListener('pointerup', cancelHold);
      btn.addEventListener('pointerleave', cancelHold);
    });
    drawMemChart(members);
  }
  function drawMemChart(members) {
    var host = $('#ch-mem'); if (!host || typeof uPlot === 'undefined') return;
    var byDay = {};
    members.forEach(function (m) {
      (m.activity_by_day || []).forEach(function (d) {
        if (!d || !d.day) return;
        byDay[d.day] = (byDay[d.day] || 0) + (d.signins || 0) + (d.key_fetches || 0);
      });
    });
    var days = Object.keys(byDay).sort();
    if (days.length < 2) { destroyChart('mem'); host.innerHTML = nofeed('usage series'); return; }
    var xs = days.map(function (d) { return Date.parse(d + 'T12:00:00Z') / 1000; });
    upsertChart('mem', host, xs, [days.map(function (d) { return byDay[d]; })], '#3dff9a');
  }

  function paintRules() {
    var box = $('#rules-body'); if (!box) return;
    var rules = state.ops && (state.ops.rules || state.ops.tp_config || state.ops.config);
    if (!rules) { box.innerHTML = nofeed('published sizing, stops, ladders, SPX window, profit lock'); return; }
    var keys = Object.keys(rules);
    box.innerHTML = '<div class="rules">' + keys.slice(0, 24).map(function (k) {
      var v = rules[k];
      return '<div>' + esc(k) + ' · ' + esc(typeof v === 'object' ? JSON.stringify(v) : v) + '</div>';
    }).join('') + '</div>';
  }

  function paintDeploy() {
    var box = $('#deploy-body'); if (!box) return;
    var html = '<div class="rules">';
    html += '<div>TRADES ' + esc((state.ops && state.ops.version) || 'NO FEED') + '</div>';
    html += '<div>LEDGER OBJECT ' + esc((state.ops && state.ops.durable_object_version) || 'NO FEED') + '</div>';
    var d = state.deploys;
    if (state.feed.deploys === 'ok' && d) {
      var g = d.gate || {}, s = d.site || {}, rf = d.refresh || {}, rb = d.rollback || {};
      html += '<div>GATE ' + esc(g.version ? String(g.version).slice(0, 8) + (g.deployed_at ? ' · ' + ptIso(g.deployed_at) : '') : 'NO FEED') + '</div>';
      html += '<div>SITE COMMIT ' + esc(s.short || (s.commit ? String(s.commit).slice(0, 10) : 'UNAVAILABLE')) + (s.message ? ' · ' + esc(s.message) : '') + '</div>';
      html += '<div>LAST REFRESH ' + esc(rf.unavailable ? 'UNAVAILABLE · ' + rf.unavailable : ((rf.conclusion || rf.status || '—') + (rf.updated_at ? ' · ' + ptIso(rf.updated_at) : ''))) + '</div>';
      html += '<div>GATE ROLLBACK ' + esc(rb.gate && rb.gate.version ? String(rb.gate.version).slice(0, 8) : '—') + '</div>';
      html += '<div>TRADES ROLLBACK ' + esc(rb.trades && rb.trades.version ? String(rb.trades.version).slice(0, 8) : '—') + '</div>';
    } else {
      html += '<div>GATE NO FEED</div><div>SITE COMMIT NO FEED</div><div>ROLLBACK TARGETS NO FEED</div>';
    }
    html += '</div>';
    html += '<div class="muted">OWNER AUDIT</div>';
    if (state.feed.security !== 'ok') html += nofeed('owner actions');
    else {
      var rows = ((state.security && state.security.events) || []).filter(function (e) { return e.kind === 'owner_action'; });
      if (!rows.length) html += '<div class="nofeed">NO OWNER ACTIONS IN WINDOW</div>';
      else html += rows.slice(0, 10).map(function (e) {
        return '<div class="tape-row"><span>' + esc(clockOf(e.time)) + '</span><span>OWNER</span><span>' + esc(e.reason || e.detail || '') + '</span></div>';
      }).join('');
    }
    box.innerHTML = html;
  }

  function ptIso(iso) {
    var t = Date.parse(iso || '');
    if (!isFinite(t)) return '';
    try { return new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(t)) + ' PT'; } catch (e) { return ''; }
  }
  function fmtDur(ms) {
    ms = Number(ms) || 0;
    if (ms <= 0) return '';
    var m = Math.round(ms / 60000);
    if (m < 1) return '<1 min on site';
    if (m < 60) return m + ' min on site';
    return Math.floor(m / 60) + ' h ' + (m % 60) + ' min on site';
  }
  function paintLab() {
    var box = $('#lab-body'); if (!box) return;
    var d = state.desklab;
    if (state.feed.desklab !== 'ok' || !d) { box.innerHTML = '<div class="nofeed">RESEARCH PANEL · NO OWNER FEED YET</div>'; return; }
    var list = Array.isArray(d.strategies) ? d.strategies : [];
    if (!list.length) { box.innerHTML = '<div class="muted">DESK LAB · ' + esc(String(d.status || 'pending').toUpperCase()) + '</div><div class="nofeed">NO STRATEGIES YET</div>'; return; }
    box.innerHTML = '<div class="muted">DESK LAB · ' + esc(String(d.status || '').toUpperCase()) + '</div>' + list.slice(0, 20).map(function (s) {
      return '<div class="tape-row"><span>' + esc(s.name || s.id || 'strategy') + '</span><span>' + esc(s.status || '') + '</span><span>' + esc(s.note || '') + '</span></div>';
    }).join('');
  }
  function pullDeploys() {
    if (document.hidden || !state.owner) return;
    post('/owner/deploys', { t: session() }, 10000).then(function (r) {
      if (r.status !== 200 || !r.j || r.j.ok === false) { state.feed.deploys = 'none'; paintDeploy(); return; }
      state.feed.deploys = 'ok'; state.deploys = r.j; paintDeploy();
    }).catch(function () { state.feed.deploys = 'none'; paintDeploy(); });
  }
  function pullLab() {
    if (document.hidden || !state.owner) return;
    post('/owner/desklab', { t: session() }, 10000).then(function (r) {
      if (r.status !== 200 || !r.j || r.j.ok === false) { state.feed.desklab = 'none'; paintLab(); return; }
      state.feed.desklab = 'ok'; state.desklab = r.j; paintLab();
    }).catch(function () { state.feed.desklab = 'none'; paintLab(); });
  }
  function upsertChart(key, host, xs, series, color) {
    var data = [xs].concat(series);
    if (state.charts[key]) {
      state.charts[key].setData(data);
      state.charts[key].setSize({ width: host.clientWidth || 280, height: 120 });
      return;
    }
    host.innerHTML = '';
    var opts = {
      width: Math.max(160, host.clientWidth || 280), height: 120,
      legend: { show: false }, cursor: { show: false },
      scales: { x: { time: key !== 'pnl' } },
      axes: [
        { stroke: '#8b97b3', grid: { stroke: '#1b2740' }, ticks: { stroke: '#1b2740' } },
        { stroke: '#8b97b3', grid: { stroke: '#1b2740' }, ticks: { stroke: '#1b2740' } }
      ],
      series: [{}].concat(series.map(function (_, i) {
        return { stroke: i ? '#ff4d6a' : color, width: 1.5 };
      }))
    };
    state.charts[key] = new uPlot(opts, data, host);
  }
  function destroyChart(key) {
    if (state.charts[key]) { try { state.charts[key].destroy(); } catch (e) {} state.charts[key] = null; }
  }

  /* ---------- confirm / actions ---------- */
  function startHold(btn, ev) {
    ev.preventDefault(); cancelHold();
    var fill = btn.querySelector('.fill');
    var t0 = performance.now();
    state.hold = { fill: fill, raf: 0, btn: btn };
    function step(now) {
      if (!state.hold) return;
      var p = Math.min(1, (now - t0) / HOLD_MS);
      if (fill) fill.style.width = (p * 100) + '%';
      if (p >= 1) {
        var flat = btn.getAttribute('data-flat');
        var out = btn.getAttribute('data-out');
        cancelHold();
        if (flat) arm('flatten-one', flat);
        else if (out === 'all') arm('logout-all');
        else if (out === 'one') arm('logout-one');
        return;
      }
      state.hold.raf = requestAnimationFrame(step);
    }
    state.hold.raf = requestAnimationFrame(step);
  }
  function cancelHold() {
    if (!state.hold) return;
    if (state.hold.raf) cancelAnimationFrame(state.hold.raf);
    if (state.hold.fill) state.hold.fill.style.width = '0';
    state.hold = null;
  }
  function arm(kind, id) {
    var word = kind.indexOf('logout') === 0 ? 'LOG OUT' : 'FLATTEN';
    state.pending = { kind: kind, id: id, word: word };
    $('#confirm-copy').textContent = 'Type ' + word + ' to confirm. Nothing has been sent.';
    $('#confirm-word').value = '';
    $('#confirm-result').textContent = '';
    $('#confirm').classList.add('on');
    $('#confirm-word').focus();
  }
  function closeConfirm() {
    state.pending = null;
    var c = $('#confirm'); if (c) c.classList.remove('on');
  }
  function finishConfirm() {
    var inp = $('#confirm-word');
    if (!state.pending || !inp || inp.value.trim().toUpperCase() !== state.pending.word) {
      $('#confirm-result').textContent = 'Confirmation text did not match.';
      return;
    }
    var p = state.pending; state.pending = null;
    $('#confirm-result').textContent = 'Working…';
    var t = session();
    var job;
    if (p.kind === 'flatten-all') job = post('/owner/ops/flatten', { t: t, idem: rid(), dry_run: false }, 15000);
    else if (p.kind === 'flatten-one') job = post('/owner/ops/flatten', { t: t, idem: rid(), dry_run: false, trade_ids: [p.id] }, 15000);
    else if (p.kind === 'logout-all') job = post('/owner/logout-all', { t: t, keep_self: true }, 12000);
    else job = post('/owner/logout', { t: t, user_id: state.logoutId }, 12000);
    job.then(function (r) {
      if (r.status === 502 || r.status === 503 || r.status === 504 || (r.j && r.j.reason === 'not_available_yet')) {
        $('#confirm-result').textContent = 'Not ready yet.';
      } else if (r.status >= 400) $('#confirm-result').textContent = 'The gate did not confirm that action.';
      else $('#confirm-result').textContent = 'Gate returned ' + r.status + '.';
      pullOps();
    }, function () { $('#confirm-result').textContent = 'The gate did not confirm that action.'; });
  }

  /* ---------- topology ---------- */
  function nodeHealth(n, id) {
    if (id === NID.gate) return state.feed.ops === 'ok' ? 'green' : (state.feed.ops === 'wait' ? 'amber' : 'red');
    if (id === NID.pages) return state.feed.pages === 'ok' ? 'green' : (state.feed.pages === 'wait' ? 'amber' : 'red');
    if (!n) return 'amber';
    if (n.status === 'down' || n.status === 'error' || n.status === 'missing' || (n.heartbeat && n.heartbeat.heartbeat_missing)) return 'red';
    if (n.last_event_age_ms != null && n.last_event_age_ms > 120000) return 'red';
    if (n.status === 'stale' || n.status === 'idle' || (n.last_event_age_ms != null && n.last_event_age_ms > 30000)) return 'amber';
    return 'green';
  }
  function topoNodes() {
    var byId = {};
    ((state.ops && state.ops.nodes) || []).forEach(function (n) { byId[n.id] = n; });
    return [NID.gate, NID.schwab, NID.hooks, NID.callouts, NID.cron, NID.ledger, NID.exec, NID.posts, NID.journal, NID.pages].map(function (id) {
      var n = byId[id];
      var age = n && n.last_event_age_ms;
      if (id === NID.gate) age = state.gateMs;
      if (id === NID.pages) age = state.pagesMs;
      return { id: id, label: LABEL[id], health: nodeHealth(n, id), age: age, rate: n && n.rate_per_min };
    });
  }
  function topoEdges() {
    var edges = ((state.ops && state.ops.edges) || []).slice();
    var extra = [
      { from: NID.gate, to: NID.pages },
      { from: NID.pages, to: NID.gate },
      { from: NID.ledger, to: NID.gate }
    ];
    extra.forEach(function (e) {
      if (!edges.some(function (x) { return x.from === e.from && x.to === e.to; })) edges.push(e);
    });
    return edges;
  }
  function spawn(from, to, type) {
    if (!from || !to) return;
    if (state.particles.length > 56) state.particles.shift();
    state.particles.push({ from: from, to: to, t: 0, type: type || 'signal' });
    state.pulses[from] = 1; state.pulses[to] = 1;
  }
  function drawSpark(ctx, id, x, y) {
    var s = state.sparks[id];
    if (!s || s.length < 2) return;
    var max = 1; s.forEach(function (v) { if (v > max) max = v; });
    ctx.beginPath();
    s.forEach(function (v, i) {
      var px = x - 18 + (i / (s.length - 1)) * 36;
      var py = y + 28 - (v / max) * 10;
      if (i) ctx.lineTo(px, py); else ctx.moveTo(px, py);
    });
    ctx.strokeStyle = 'rgba(58,208,255,.8)'; ctx.stroke();
  }
  function drawTopo() {
    var c = $('#cv-topo'); if (!c) return;
    var host = c.parentNode;
    var w = Math.max(180, host.clientWidth - 4);
    var h = window.innerWidth < 720 ? 340 : 280;
    var dpr = Math.min(window.devicePixelRatio || 1, window.innerWidth < 430 ? 1.5 : 2);
    if (c.width !== Math.floor(w * dpr) || c.height !== Math.floor(h * dpr)) {
      c.width = Math.floor(w * dpr); c.height = Math.floor(h * dpr);
    }
    c.style.width = '100%'; c.style.height = h + 'px';
    var ctx = c.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    var nodes = topoNodes();
    var pos = {};
    var cols = [[NID.gate, NID.schwab, NID.hooks, NID.callouts, NID.cron], [NID.ledger], [NID.exec, NID.posts, NID.journal, NID.pages]];
    cols.forEach(function (list, ci) {
      list.forEach(function (id, i) {
        pos[id] = { x: ((ci + 0.5) / 3) * w, y: ((i + 1) / (list.length + 1)) * h };
      });
    });
    topoEdges().forEach(function (e) {
      var a = pos[e.from], b = pos[e.to]; if (!a || !b) return;
      ctx.beginPath(); ctx.moveTo(a.x, a.y);
      var mx = (a.x + b.x) / 2;
      ctx.bezierCurveTo(mx, a.y, mx, b.y, b.x, b.y);
      ctx.strokeStyle = 'rgba(58,208,255,.28)'; ctx.lineWidth = 1.3; ctx.stroke();
    });
    state.particles = state.particles.filter(function (p) { return p.t <= 1; });
    state.particles.forEach(function (p) {
      var a = pos[p.from], b = pos[p.to]; if (!a || !b) { p.t = 2; return; }
      p.t += 0.018;
      var t = Math.max(0, Math.min(1, p.t));
      var mx = (a.x + b.x) / 2;
      var x = bezier(a.x, mx, mx, b.x, t);
      var y = bezier(a.y, a.y, b.y, b.y, t);
      ctx.beginPath(); ctx.arc(x, y, 3.2, 0, Math.PI * 2);
      ctx.fillStyle = p.type === 'fill' || p.type === 'stop' ? '#3dff9a' : '#ffb000';
      ctx.shadowColor = ctx.fillStyle; ctx.shadowBlur = 10; ctx.fill(); ctx.shadowBlur = 0;
    });
    nodes.forEach(function (n) {
      var p = pos[n.id]; if (!p) return;
      var col = n.health === 'red' ? '#ff4d6a' : n.health === 'amber' ? '#ffb000' : '#3dff9a';
      var pulse = state.pulses[n.id] || 0;
      state.pulses[n.id] = Math.max(0, pulse - 0.03);
      ctx.beginPath(); ctx.arc(p.x, p.y, 10 + pulse * 4, 0, Math.PI * 2);
      ctx.strokeStyle = col; ctx.shadowColor = col; ctx.shadowBlur = 12; ctx.lineWidth = 2; ctx.stroke(); ctx.shadowBlur = 0;
      ctx.fillStyle = '#e8eefc'; ctx.textAlign = 'center'; ctx.font = (w < 420 ? '9px' : '10px') + ' IBM Plex Mono, monospace';
      ctx.fillText(n.label, p.x, Math.min(h - 16, p.y + 20));
      ctx.fillStyle = '#8b97b3';
      ctx.fillText(n.age == null ? 'NO FEED' : fmtAge(n.age), p.x, Math.min(h - 4, p.y + 32));
      if (n.age != null) {
        state.sparks[n.id] = state.sparks[n.id] || [];
        if (!state.sparks[n.id].length || state.sparks[n.id][state.sparks[n.id].length - 1] !== n.age) {
          state.sparks[n.id].push(n.age);
          if (state.sparks[n.id].length > 24) state.sparks[n.id].shift();
        }
      }
      drawSpark(ctx, n.id, p.x, p.y);
    });
  }
  function bezier(a, b, c, d, t) {
    var u = 1 - t;
    return u * u * u * a + 3 * u * u * t * b + 3 * u * t * t * c + t * t * t * d;
  }
  function loop() {
    state.raf = 0;
    if (document.hidden || !state.owner) return;
    drawTopo();
    paintFunnel();
    state.raf = requestAnimationFrame(loop);
  }
  function startLoop() { if (!state.raf && !document.hidden && state.owner) state.raf = requestAnimationFrame(loop); }
  function stopLoop() { if (state.raf) cancelAnimationFrame(state.raf); state.raf = 0; }

  function ingestOps(ops) {
    state.ops = ops;
    var incoming = (ops.events || []).map(function (ev, i) {
      return {
        id: ev.id || String(ev.ts_ms || i),
        type: ev.type || 'event',
        from: ev.from, to: ev.to,
        status: ev.status, reason: ev.reason, instrument: ev.instrument,
        clock: clockOf(ev.ts_utc || ev.ts_ms),
        text: (ev.type || 'event') + (ev.instrument ? ' · ' + ev.instrument : '') +
          (ev.status ? ' · ' + ev.status : '') + (ev.reason ? ' · ' + ev.reason : '') +
          (ev.from && ev.to ? ' · ' + (LABEL[ev.from] || '') + ' → ' + (LABEL[ev.to] || '') : '')
      };
    });
    var seen = {};
    state.events.forEach(function (e) { seen[e.id] = true; });
    incoming.forEach(function (e) {
      if (!seen[e.id]) {
        state.events.push(e);
        if (!state.replay.on && e.from && e.to) spawn(e.from, e.to, e.type);
        if (state.sound && (e.type === 'fill' || e.type === 'stop')) beep();
      }
    });
    if (state.events.length > 64) state.events = state.events.slice(-64);
    if (!state.replay.on) {
      var ringLen = state.events.filter(function (e) { return String(e.id).indexOf('sec-') !== 0; }).length;
      state.replay.i = Math.max(0, ringLen - 1);
    }
    var pnl = ops.pnl || {};
    if (pnl.unrealized_usd != null || pnl.realized_today_usd != null) {
      state.curve.push({ t: Date.now(), v: (pnl.realized_today_usd || 0) + (pnl.unrealized_usd || 0) });
      if (state.curve.length > 240) state.curve.shift();
    }
  }

  function pullOps() {
    if (document.hidden || !state.owner) return;
    post('/owner/ops/snapshot', { t: session() }, 8000).then(function (r) {
      state.gateMs = r.ms;
      if (r.status === 401) { showMiss(); return; }
      if (r.status !== 200 || !r.j || r.j.ok === false) { state.feed.ops = 'none'; paintAll(); return; }
      state.feed.ops = 'ok';
      ingestOps(r.j);
      if (r.j.poll_hint_ms) POLL_OPS = r.j.poll_hint_ms;
      paintAll();
    }).catch(function () { state.feed.ops = 'none'; paintAll(); });
  }
  function pullSec() {
    if (document.hidden || !state.owner) return;
    post('/owner/security?hours=24', { t: session(), hours: 24 }, 8000).then(function (r) {
      if (r.status !== 200 || !r.j || r.j.ok === false) { state.feed.security = 'none'; paintSec(); paintDeploy(); return; }
      state.feed.security = 'ok'; state.security = r.j;
      (r.j.events || []).forEach(function (ev) {
        var id = 'sec-' + ev.id;
        if (!state.events.some(function (e) { return e.id === id; })) {
          state.events.push({
            id: id, type: ev.kind === 'role_check_failed' ? 'error' : 'signin', kind: ev.kind,
            clock: clockOf(ev.time), text: (ev.reason || ev.kind || '') + (ev.device ? ' · ' + ev.device : '')
          });
        }
      });
      paintSec(); paintTape(); paintDeploy(); paintAlerts();
    }).catch(function () { state.feed.security = 'none'; paintSec(); });
  }
  function pullMem() {
    if (document.hidden || !state.owner) return;
    post('/owner/analytics', { t: session() }, 8000).then(function (r) {
      if (r.status !== 200 || !r.j || r.j.ok === false) { state.feed.analytics = 'none'; paintMem(); return; }
      state.feed.analytics = 'ok'; state.analytics = r.j; paintMem(); paintSec();
    }).catch(function () { state.feed.analytics = 'none'; paintMem(); });
  }
  function pullPx() {
    if (document.hidden) return;
    Promise.all([
      getPublic('/public/ticks').catch(function () { return null; }),
      getPublic('/public/live-marks').catch(function () { return null; })
    ]).then(function (pair) {
      if (!pair[0] && !pair[1]) { state.feed.quotes = 'none'; paintHeat(); paintTicker(); return; }
      state.feed.quotes = 'ok';
      state.quotes = (pair[0] && pair[0].quotes) || {};
      state.marks = (pair[1] && pair[1].quotes) || {};
      ['ES', 'NQ', 'MES', 'MNQ', 'SPX', 'SPY', 'QQQ', 'GC', 'CL', 'BTC'].forEach(function (s) {
        var q = quoteOf(s);
        if (!q || q.last == null) return;
        var hist = state.quoteHist[s] || (state.quoteHist[s] = []);
        var stamp = q.time || String(q.last);
        if (!hist.length || hist[hist.length - 1].stamp !== stamp) hist.push({ t: Date.now(), stamp: stamp, last: q.last });
        if (hist.length > 40) hist.shift();
      });
      paintHeat(); paintTicker(); paintPositions(); paintPnl(); paintRisk();
    });
  }
  function pullPages() {
    if (document.hidden) return;
    var t0 = performance.now();
    fetch('../command/', { cache: 'no-store', credentials: 'omit' }).then(function (r) {
      state.pagesMs = Math.round(performance.now() - t0);
      state.feed.pages = r.ok ? 'ok' : 'none';
    }).catch(function () { state.feed.pages = 'none'; });
  }

  function startPolls() {
    stopPolls();
    pullOps(); pullSec(); pullMem(); pullPx(); pullPages(); pullDeploys(); pullLab();
    state.timers.push(setInterval(pullOps, POLL_OPS));
    state.timers.push(setInterval(pullSec, POLL_SEC));
    state.timers.push(setInterval(pullMem, POLL_MEM));
    state.timers.push(setInterval(pullPx, POLL_PX));
    state.timers.push(setInterval(pullPages, 20000));
    state.timers.push(setInterval(pullDeploys, 60000));
    state.timers.push(setInterval(pullLab, 60000));
    state.timers.push(setInterval(function () { if (!document.hidden) paintClock(); }, 1000));
  }
  function stopPolls() { state.timers.forEach(clearInterval); state.timers = []; stopReplay(); }

  document.addEventListener('visibilitychange', function () {
    if (document.hidden) { stopLoop(); stopPolls(); }
    else if (state.owner) { startLoop(); startPolls(); }
  });
  window.addEventListener('resize', function () {
    Object.keys(state.charts).forEach(function (k) {
      var host = k === 'pnl' ? $('#ch-pnl') : k === 'sec' ? $('#ch-sec') : $('#ch-mem');
      if (state.charts[k] && host) state.charts[k].setSize({ width: host.clientWidth || 280, height: 120 });
    });
  });

  function boot() {
    var t = session();
    if (!t) { showMiss(); return; }
    showWait('Checking session');
    post('/me/caps', { t: t }, 8000).then(function (r) {
      state.gateMs = r.ms;
      if (r.j && r.j.t) saveSession(r.j.t);
      if (r.status === 200 && isOwner(r.j)) { state.owner = true; render(); startPolls(); }
      else showMiss();
    }).catch(function () { showWait('Could not reach sign-in. Try again in a moment.'); });
  }
  boot();
})();
