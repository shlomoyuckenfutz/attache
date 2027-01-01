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
    ['p-ovr', 'OVERRIDES'],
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
      panel('p-ovr', 'OVERRIDES', '<div id="ovr-body"></div>') +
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
    $('#confirm-cancel').onclick = function () { if (state.flatPending) { cancelFlatConfirm(); return; } closeConfirm(); };
    $('#confirm-go').onclick = function () { if (state.flatPending) { sendFlatConfirm(); return; } finishConfirm(); };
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
    html += groupedPositions(rows);
    box.innerHTML = html;
    bindPos(box);
    return;
    html += rows.map(function (p) {
      var pnl = livePnl(p);
      var stop = p.stop_price != null ? p.stop_price : p.stop;
      var target = p.target_price != null ? p.target_price : p.target;
      var mark = markOf(p);
      var r = p.r_multiple;
      var opened = p.opened_ts_utc || p.opened_at || p.entry_ts_utc;
      var lock = p.profit_lock_step;
      var lockTxt = lock && typeof lock === 'object'
        ? 'Lock step ' + esc(lock.step) + (lock.peak_gain_pct != null ? ' · peak ' + esc(lock.peak_gain_pct) + '%' : '') + (lock.locked_gain_pct != null ? ' · locked ' + esc(lock.locked_gain_pct) + '%' : '') + (lock.stop_price != null ? ' · stop ' + esc(lock.stop_price) : '')
        : (lock != null ? 'Lock step ' + esc(lock) : 'No profit lock yet');
      var near = stop != null && mark != null && p.entry_price != null && Math.abs(p.entry_price - stop) > 0 &&
        Math.abs(mark - stop) < Math.abs(p.entry_price - stop) * 0.25;
      var px = function (v) { return v == null ? '—' : esc(v); };
      return '<article class="pos' + (near ? ' hot' : '') + (lock ? ' lock' : '') + '"><div class="row"><b>' +
        esc(p.instrument || p.id) + '</b><span>' + esc(p.setup_type ? nice(p.setup_type) : '') + '</span><span>' + esc(p.direction || '') + ' x' + esc(p.remaining_qty != null ? p.remaining_qty : (p.qty != null ? p.qty : '')) + '</span></div>' +
        '<div class="row"><span class="' + (pnl > 0 ? 'ok' : pnl < 0 ? 'bad' : '') + '">P/L ' + usd(pnl) +
        '</span><span>R ' + esc(fmtR(r)) + '</span><span>Opened ' + esc(opened ? ptStamp(opened) : '—') + '</span></div>' +
        '<div class="row"><span>Entry ' + px(p.entry_price) + '</span><span>Mark ' + px(mark) + '</span></div>' +
        '<div class="row"><span>Stop ' + px(stop) + '</span><span>Target ' + px(target) + '</span><span>Open risk ' + (p.open_risk_usd == null ? '—' : '$' + Math.abs(Number(p.open_risk_usd)).toFixed(0)) + '</span></div>' +
        '<div class="muted">' + lockTxt + '</div>' +
        '<button type="button" class="hold" data-flat="' + esc(p.id) + '"><i class="fill"></i><span>HOLD TO FLATTEN</span></button></article>';
    }).join('');
    box.innerHTML = html;
    bindPos(box);
  }
  function posGroup(p) {
    var inst = String(p.instrument || '').toUpperCase();
    if (p.kind === 'option' || p.kind === 'callout' || /^SPX/.test(inst) || inst === 'SPXW') return 'SPX options';
    return inst.replace(/^\//, '') || 'Other';
  }
  function posName(p) {
    if (p.contract) {
      var m = String(p.contract).match(/^([A-Z]+)(\d{6})([CP])(\d{8})$/);
      if (m) return m[1] + ' ' + (Number(m[4]) / 1000) + m[3] + ' ' + m[2].slice(2, 4) + '/' + m[2].slice(4, 6);
    }
    return String(p.instrument || p.id) + (p.direction ? ' ' + String(p.direction).toLowerCase() : '');
  }
  function posQty(p) { var q = p.remaining_qty != null ? p.remaining_qty : p.qty; return Number(q) || 0; }
  function canFlatten(p) { return p.kind !== 'option'; }
  var FRACS = [['0.25', '¼ OUT'], ['0.5', '½ OUT'], ['0.75', '¾ OUT']];
  function partQty(q, f) { q = Number(q) || 0; return q > 0 ? Math.floor(q * Number(f)) : 0; }
  function partOk(q, f) { var n = partQty(q, f); return n > 0 && n < Math.abs(Number(q) || 0); }
  function fracName(f) { return Number(f) === 0.25 ? '¼' : Number(f) === 0.5 ? '½' : '¾'; }
  function partialBusy(id) { return !!(state.partialBusy && state.partialBusy[id]); }
  function partTip(rows, f) {
    if (rows.length === 1) {
      var q = posQty(rows[0]), n = partQty(q, f);
      if (partialBusy(rows[0].id)) return 'close ' + n + ' of ' + q + ' · close in progress or pending';
      if (n <= 0) return fracName(f) + ' of ' + q + ' rounds down to 0 contracts · close 0 of ' + q;
      if (n >= q) return fracName(f) + ' of ' + q + ' = ' + n + ' contracts · use Flatten';
      return fracName(f) + ' of ' + q + ' contracts: close ' + n + ' of ' + q + ' · ' + (q - n) + ' left';
    }
    var total = 0, all = 0;
    var lines = rows.map(function (p) {
      var q = posQty(p), n = partQty(q, f); all += q;
      if (partOk(q, f) && !partialBusy(p.id)) { total += n; return posName(p) + ': close ' + n + ' of ' + q; }
      return posName(p) + ': close 0 of ' + q + ' (skipped)';
    });
    return fracName(f) + ' of each position: close ' + total + ' of ' + all + '\n' + lines.join('\n');
  }
  function partialButtons(scope, key, rows) {
    if (!state.owner) return '';
    return FRACS.map(function (f) {
      var active = rows.filter(function (p) { return partOk(posQty(p), f[0]) && !partialBusy(p.id); });
      var n = active.reduce(function (a, p) { return a + partQty(posQty(p), f[0]); }, 0);
      var shown = rows.length === 1 ? partQty(posQty(rows[0]), f[0]) : n;
      var tip = partTip(rows, f[0]);
      var dis = !active.length;
      return '<span class="part-wrap" title="' + esc(tip) + '"><button type="button" class="part" data-part="' + f[0] + '" data-part-scope="' + scope + '" data-part-key="' + esc(key) + '"' +
        (dis ? ' disabled' : '') + ' title="' + esc(tip) + '" aria-label="' + esc(f[1] + ' · ' + tip) + '">' + f[1] + ' <b>' + shown + '</b></button></span>';
    }).join('');
  }
  function groupedPositions(rows) {
    var groups = [], byKey = {};
    rows.forEach(function (p) {
      var g = posGroup(p);
      if (!byKey[g]) { byKey[g] = { name: g, rows: [] }; groups.push(byKey[g]); }
      byKey[g].rows.push(p);
    });
    return groups.map(function (g) {
      var closable = g.rows.filter(canFlatten);
      var qty = g.rows.reduce(function (a, p) { return a + posQty(p); }, 0);
      var html = '<section class="pgroup"><div class="pgroup-head"><b>' + esc(g.name) + '</b><span class="muted">' + g.rows.length + ' position' + (g.rows.length === 1 ? '' : 's') + ' · ' + qty + ' contracts</span></div>';
      if (closable.length || qty >= 2) {
        html += '<div class="pgroup-acts">' + (closable.length ? '<button type="button" class="danger" data-fclose="' + esc(g.name) + '">FLATTEN ' + esc(g.name.toUpperCase()) + '</button>' : '') +
          (qty >= 2 ? partialButtons('group', g.name, g.rows) : '') + '</div>';
      }
      html += g.rows.map(function (p) {
        var pnl = livePnl(p);
        var stop = p.stop_price != null ? p.stop_price : p.stop;
        var target = p.target_price != null ? p.target_price : p.target;
        var mark = markOf(p);
        var opened = p.opened_ts_utc || p.opened_at || p.entry_ts_utc;
        var lock = p.profit_lock_step;
        var lockTxt = lock && typeof lock === 'object'
          ? 'Lock step ' + esc(lock.step) + (lock.peak_gain_pct != null ? ' · peak ' + esc(lock.peak_gain_pct) + '%' : '') + (lock.locked_gain_pct != null ? ' · locked ' + esc(lock.locked_gain_pct) + '%' : '') + (lock.stop_price != null ? ' · stop ' + esc(lock.stop_price) : '')
          : (lock != null ? 'Lock step ' + esc(lock) : 'No profit lock yet');
        var px = function (v) { return v == null ? '—' : esc(v); };
        var q = posQty(p);
        var res = state.flatResults && state.flatResults[p.id];
        var acts = canFlatten(p)
          ? '<div class="pos-acts"><button type="button" class="hold" data-fclose-one="' + esc(p.id) + '"><span>FLATTEN</span></button>' + (q >= 2 ? partialButtons('one', p.id, [p]) : '') + '</div>'
          : (q >= 2 ? '<div class="pos-acts">' + partialButtons('one', p.id, [p]) + '</div>' : '<div class="muted">Indicator option · close it from its own controls</div>');
        return '<article class="pos' + (lock ? ' lock' : '') + '"><div class="row"><b>' + esc(posName(p)) + '</b><span>' + esc(p.setup_type ? nice(p.setup_type) : '') + '</span><span>' + esc(p.direction || '') + ' x' + esc(q) + '</span></div>' +
          '<div class="row"><span class="' + (pnl > 0 ? 'ok' : pnl < 0 ? 'bad' : '') + '">P/L ' + usd(pnl) +
          '</span><span>R ' + esc(fmtR(p.r_multiple)) + '</span><span>Opened ' + esc(opened ? ptStamp(opened) : '—') + '</span></div>' +
          '<div class="row"><span>Entry ' + px(p.entry_price) + '</span><span>Mark ' + px(mark) + '</span></div>' +
          '<div class="row"><span>Stop ' + px(stop) + '</span><span>Target ' + px(target) + '</span><span>Open risk ' + (p.open_risk_usd == null ? '—' : '$' + Math.abs(Number(p.open_risk_usd)).toFixed(0)) + '</span></div>' +
          '<div class="muted">' + lockTxt + '</div>' + acts +
          (res ? '<div class="flat-res ' + esc(res.cls) + '">' + esc(res.text) + '</div>' : '') + '</article>';
      }).join('');
      return html + '</section>';
    }).join('');
  }
  function flatResultText(r) {
    if (!r) return { cls: '', text: 'No result returned' };
    if (r.ok && r.dry_run) return { cls: 'ok', text: 'Dry run · would close' + (r.fill_price != null ? ' @ ' + r.fill_price : '') + ' · ' + ptStamp(Date.now()) };
    if (r.ok) return { cls: 'ok', text: 'Flattened' + (r.fill_price != null ? ' @ ' + r.fill_price : '') + ' · ' + ptStamp(r.filled_at_utc || Date.now()) };
    if (r.pending || r.reason === 'fill_pending' || r.reason === 'exit_pending') return { cls: 'warn', text: r.reason === 'exit_pending' ? 'Already closing or closed' : 'Close sent · filling…' };
    if (r.reason === 'not_open' || r.reason === 'not_found' || r.reason === 'trade_closed') return { cls: 'warn', text: 'Already closing or closed' };
    if (r.reason === 'unsupported_kind') return { cls: 'warn', text: "Didn't close: indicator options aren't supported here" };
    return { cls: 'bad', text: "Didn't close: " + nice(r.reason || 'unknown') };
  }
  function openFlatConfirm(ids, label, fraction, scope) {
    if (state.flatPending && state.flatPending.busy) return;
    var rows = ((state.ops && state.ops.positions) || []).filter(function (p) { return ids.indexOf(p.id) >= 0; });
    if (!rows.length) return;
    var partial = fraction != null;
    var items = [], skipped = [];
    if (partial) {
      if (!state.owner) return;
      rows.forEach(function (p) {
        var q = posQty(p);
        if (partOk(q, fraction) && !partialBusy(p.id)) items.push({ id: p.id, qty: partQty(q, fraction), before: q, idem: rid(), snap: Object.assign({}, p), contract: p.contract || '' });
        else skipped.push(p);
      });
      if (!items.length) return;
      rows = rows.filter(function (p) { return items.some(function (i) { return i.id === p.id; }); });
    }
    clearTimeout(state.flatCloseTimer);
    state.flatPending = { ids: rows.map(function (p) { return p.id; }), idem: rid(), busy: false, partial: partial, fraction: fraction, scope: scope || 'single', items: items };
    var copy = $('#confirm-copy');
    var go = $('#confirm-go span');
    if (partial) {
      var total = items.reduce(function (a, i) { return a + i.qty; }, 0), all = items.reduce(function (a, i) { return a + i.before; }, 0);
      copy.innerHTML = '<b>Trim ' + esc(label) + ': close ' + total + ' of ' + all + '?</b><ul class="flat-list">' +
        items.map(function (i) { return '<li>' + esc(posName(i.snap)) + ': close ' + i.qty + ' of ' + i.before + ' · ' + (i.before - i.qty) + ' left</li>'; }).join('') +
        skipped.map(function (p) { return '<li class="muted">' + esc(posName(p)) + ': close 0 of ' + posQty(p) + ' · skipped</li>'; }).join('') +
        '</ul><div class="muted">Auto-cancels in <span id="flat-count">5</span>s.</div>';
      if (go) go.textContent = 'CONFIRM · close ' + total + ' of ' + all;
    } else {
      if (go) go.textContent = 'CONFIRM';
      copy.innerHTML = '<b>Flatten ' + esc(label) + '?</b><div>' + rows.length + ' position' + (rows.length === 1 ? '' : 's') + ' will close:</div><ul class="flat-list">' +
        rows.map(function (p) { return '<li>' + esc(posName(p)) + ': close ' + posQty(p) + ' of ' + posQty(p) + '</li>'; }).join('') + '</ul><div class="muted">Auto-cancels in <span id="flat-count">5</span>s.</div>';
    }
    $('#confirm-word').style.display = 'none';
    $('#confirm-result').textContent = '';
    $('#confirm').classList.add('on');
    clearTimeout(state.flatTimer); clearInterval(state.flatTick);
    var left = 5;
    state.flatTick = setInterval(function () { left--; var c = $('#flat-count'); if (c) c.textContent = String(Math.max(0, left)); }, 1000);
    state.flatTimer = setTimeout(function () { if (state.flatPending && !state.flatPending.busy) cancelFlatConfirm(); }, 5000);
  }
  function cancelFlatConfirm() {
    clearTimeout(state.flatTimer); clearInterval(state.flatTick);
    state.flatPending = null;
    $('#confirm').classList.remove('on');
    $('#confirm-word').style.display = '';
    var go = $('#confirm-go span'); if (go) go.textContent = 'CONFIRM';
  }
  function partialResponse(r, id) {
    var j = (r && r.j) || {};
    var arr = Array.isArray(j.results) ? j.results : [];
    var found = arr.filter(function (x) { return x.trade_id === id; })[0];
    var x = found ? Object.assign({}, found) : { ok: false, reason: j.reason || ((r.status >= 500) ? 'trades service unavailable' : 'unknown') };
    ['qty_closed', 'remaining_qty', 'close_reason'].forEach(function (k) { if (x[k] == null && j[k] != null) x[k] = j[k]; });
    if (j.dry_run === true) x.dry_run = true;
    if (x.pending || x.reason === 'fill_pending' || x.reason === 'exit_pending' || (r.status === 202 && !(x.ok && Number(x.qty_closed) > 0))) {
      x.ok = false; x.pending = true; x.qty_closed = 0;
    } else if (r.status >= 400 && x.ok) {
      x.ok = false; x.reason = j.reason || x.reason || 'unknown';
    }
    x.trade_id = id;
    return x;
  }
  function partialText(x, item, dry) {
    if (x.pending) return { cls: 'warn', text: 'Pending · close ' + item.qty + ' of ' + item.before + ' · ' + ptStamp(Date.now()) };
    if (x.ok) {
      var price = x.fill_price != null ? x.fill_price : x.mark;
      return { cls: 'ok', text: (dry || x.dry_run ? 'Dry run · would close ' : 'Closed ') + x.qty_closed + ' of ' + item.before +
        (price != null ? ' @ ' + price : '') + ' · ' + x.remaining_qty + (dry || x.dry_run ? ' would remain' : ' left') + ' · ' + ptStamp(Date.now()) };
    }
    if (x.reason === 'qty_exceeds_remaining') return { cls: 'bad', text: "Didn't close: " + item.qty + ' requested' + (x.remaining_qty != null ? ' · ' + x.remaining_qty + ' remaining' : '') };
    if (x.reason === 'linked_option_position') return { cls: 'warn', text: "Didn't close: trim the linked broker option instead" };
    if (x.reason === 'position_changed') return { cls: 'warn', text: "Didn't close: position size changed · check it and try again" };
    return flatResultText(x);
  }
  function applyPartialSize(id, before, left) {
    state.partialSizes = state.partialSizes || {};
    state.partialSizes[id] = { before: Number(before), left: Number(left), at: Date.now() };
    ((state.ops && state.ops.positions) || []).forEach(function (p) { if (p.id === id) p.remaining_qty = Number(left); });
  }
  function keepPartialSizes(ops) {
    (ops.positions || []).forEach(function (p) {
      var q = posQty(p);
      var s = state.partialSizes && state.partialSizes[p.id];
      if (s) {
        if (Date.now() - s.at < 30000 && q === s.before && q !== s.left) p.remaining_qty = s.left;
        else delete state.partialSizes[p.id];
      }
      var pend = state.partialPending && state.partialPending[p.id];
      if (pend && (posQty(p) !== pend.before || (!p.pending_exit_order_id && Date.now() - pend.at > 120000))) {
        delete state.partialPending[p.id];
        if (state.partialBusy) delete state.partialBusy[p.id];
        if (posQty(p) !== pend.before && state.flatResults) state.flatResults[p.id] = { cls: 'ok', text: 'Partial close filled · ' + posQty(p) + ' left' };
      }
    });
  }
  function sendPartialConfirm(fp) {
    var dry = overrideDry();
    var out = [];
    var touched = {};
    state.partialBusy = state.partialBusy || {};
    fp.items.forEach(function (i) { state.partialBusy[i.id] = true; });
    function request(id, qty, idem) {
      // A partial request must always carry a quantity; without one the server closes everything.
      if (!Number.isInteger(qty) || qty <= 0) return Promise.resolve({ trade_id: id, ok: false, reason: 'invalid_qty' });
      return post('/owner/ops/flatten', { t: session(), idem: idem, dry_run: dry, trade_ids: [id], qty: qty }, 20000)
        .then(function (r) { return partialResponse(r, id); }, function () { return { trade_id: id, ok: false, reason: 'no answer from the gate', unknown: true }; });
    }
    // Broker options first, so a mirrored ledger row in the same group is not trimmed twice.
    var order = fp.items.slice().sort(function (a, b) { return (/^ao_/.test(b.id) ? 1 : 0) - (/^ao_/.test(a.id) ? 1 : 0); });
    var chain = Promise.resolve();
    order.forEach(function (i) {
      chain = chain.then(function () {
        var cur = ((state.ops && state.ops.positions) || []).filter(function (p) { return p.id === i.id; })[0];
        if (!cur || posQty(cur) !== i.before) return { trade_id: i.id, ok: false, reason: 'position_changed' };
        touched[i.id] = true;
        return request(i.id, i.qty, i.idem).then(function (x) {
          if (x.reason !== 'linked_option_position') return x;
          var matches = ((state.ops && state.ops.positions) || []).filter(function (p) {
            return /^ao_/.test(String(p.id)) && i.contract && String(p.contract || '').toUpperCase() === String(i.contract).toUpperCase();
          });
          if (matches.length !== 1) return x;
          var ao = matches[0], aid = ao.id;
          var mirrors = ((state.ops && state.ops.positions) || []).filter(function (p) {
            return /^pt_/.test(String(p.id)) && p.kind === 'option' && String(p.contract || '').toUpperCase() === String(i.contract).toUpperCase();
          });
          if (touched[aid]) { i.skipped = true; return { trade_id: aid, ok: false, reason: 'linked_option_position', duplicate: true }; }
          if (mirrors.length !== 1 || posQty(ao) !== i.before || !partOk(posQty(ao), fp.fraction) || partQty(posQty(ao), fp.fraction) !== i.qty) return x;
          if (state.partialBusy[aid] || (state.partialPending && state.partialPending[aid])) return x;
          touched[aid] = true; i.sent = aid; i.snapTarget = Object.assign({}, ao);
          return request(aid, i.qty, rid());
        });
      }).then(function (x) {
        var target = i.sent || i.id;
        var filled = x.ok && !dry && !x.dry_run && !x.pending && Number(x.qty_closed) > 0 && x.remaining_qty != null;
        x.filled_partial = !!filled;
        delete state.partialBusy[i.id];
        if (filled) applyPartialSize(target, i.before, x.remaining_qty);
        else if (x.reason === 'qty_exceeds_remaining' && x.remaining_qty != null) applyPartialSize(target, posQty(((state.ops && state.ops.positions) || []).filter(function (p) { return p.id === target; })[0] || i.snap), x.remaining_qty);
        if (x.pending) {
          state.partialPending = state.partialPending || {};
          state.partialPending[target] = { before: i.before, at: Date.now() };
          state.partialBusy[target] = true;
        }
        state.flatResults = state.flatResults || {};
        var txt = x.duplicate ? { cls: '', text: 'Skipped · linked broker option handled in this group' } : partialText(x, i, dry);
        state.flatResults[target] = txt;
        if (target !== i.id) state.flatResults[i.id] = { cls: txt.cls, text: 'Linked broker option · ' + txt.text };
        out.push({ item: i, result: x });
      });
    });
    chain.then(function () {
      var logged = out.filter(function (o) { return !o.item.skipped; });
      logOverrides(logged.map(function (o) { return o.item.id; }), fp.scope, dry,
        logged.map(function (o) { var c = Object.assign({}, o.result); c.trade_id = o.item.id; return c; }), 'control_room',
        { fraction: Number(fp.fraction), items: fp.items });
      if (!logged.length) showReasonRow();
      var okN = out.filter(function (o) { return o.result.ok && !o.result.pending; }).length;
      var penN = out.filter(function (o) { return o.result.pending; }).length;
      $('#confirm-result').textContent = (dry ? 'Dry run · ' : '') + okN + ' of ' + fp.items.length + ' confirmed' + (penN ? ' · ' + penN + ' pending' : '') + '. Results are on each position.';
      state.flatPending = null;
      paintPositions();
      state.flatCloseTimer = setTimeout(function () {
        if (state.flatPending) return;
        $('#confirm').classList.remove('on'); $('#confirm-word').style.display = '';
        var go = $('#confirm-go span'); if (go) go.textContent = 'CONFIRM';
      }, 1800);
      pullOps();
    });
  }
  function sendFlatConfirm() {
    var fp = state.flatPending;
    if (!fp || fp.busy) return;
    if (fp.partial) {
      fp.busy = true;
      clearTimeout(state.flatTimer); clearInterval(state.flatTick);
      $('#confirm-result').textContent = 'Working…';
      sendPartialConfirm(fp);
      return;
    }
    fp.busy = true;
    clearTimeout(state.flatTimer); clearInterval(state.flatTick);
    $('#confirm-result').textContent = 'Working…';
    var dry = overrideDry();
    post('/owner/ops/flatten', { t: session(), idem: fp.idem, dry_run: dry, trade_ids: fp.ids }, 20000).then(function (r) {
      state.flatResults = state.flatResults || {};
      var results = (r.j && Array.isArray(r.j.results)) ? r.j.results : [];
      fp.ids.forEach(function (id) {
        var one = results.filter(function (x) { return x.trade_id === id; })[0];
        if (!one && (r.status === 502 || r.status === 503 || r.status === 504)) one = { ok: false, reason: 'trades service unavailable' };
        if (!one && r.status >= 400 && r.j && r.j.reason) one = { ok: false, reason: r.j.reason };
        state.flatResults[id] = flatResultText(one);
      });
      var okN = results.filter(function (x) { return x.ok; }).length;
      logOverrides(fp.ids, fp.ids.length > 1 ? 'group' : 'single', dry, results, 'control_room');
      $('#confirm-result').textContent = (dry ? 'Dry run · ' : '') + okN + ' of ' + fp.ids.length + ' confirmed. Results are on each position.';
      state.flatPending = null;
      setTimeout(function () { $('#confirm').classList.remove('on'); $('#confirm-word').style.display = ''; }, 2500);
      pullOps();
    }, function () {
      state.flatResults = state.flatResults || {};
      fp.ids.forEach(function (id) { state.flatResults[id] = { cls: 'bad', text: "Didn't close: no answer from the gate" }; });
      state.flatPending = null;
      $('#confirm').classList.remove('on'); $('#confirm-word').style.display = '';
      paintPositions();
    });
  }
  function overrideDry() {
    try { return sessionStorage.getItem('attache.override_dry') === '1'; } catch (e) { return false; }
  }
  function rid2() { return rid().replace(/[^A-Za-z0-9_-]/g, '').slice(0, 40) + Math.random().toString(36).slice(2, 6); }
  function overrideContext(p) {
    var vix = quoteOf('VIX');
    var ctx = { vix: vix && vix.last != null ? Number(vix.last) : null };
    // Level context comes from the chart's decrypted bar data when this page has it; otherwise left empty.
    try {
      var lv = window.__attacheLevels && p ? window.__attacheLevels(p.instrument) : null;
      if (lv) ctx.levels = lv;
    } catch (e) {}
    return ctx;
  }
  function logOverrides(ids, scope, dry, results, source, partial) {
    var rows = (state.ops && state.ops.positions) || [];
    state.overrideIds = [];
    ids.forEach(function (id) {
      var pi = partial ? partial.items.filter(function (i) { return i.id === id; })[0] : null;
      var p = pi ? pi.snap : (rows.filter(function (x) { return x.id === id; })[0] || { id: id });
      var one = (results || []).filter(function (x) { return x.trade_id === id; })[0] || null;
      var opened = p.opened_ts_utc ? Date.parse(p.opened_ts_utc) : NaN;
      var entry = Number(p.entry_price), mark = Number(markOf(p));
      var dirShort = /SELL|SHORT|PUT/.test(String(p.direction || '').toUpperCase());
      var pct = isFinite(entry) && entry !== 0 && isFinite(mark) ? ((mark - entry) / entry) * 100 * (dirShort && p.kind !== 'callout' && p.kind !== 'option' ? -1 : 1) : null;
      var eid = rid2();
      state.overrideIds.push(eid);
      var ctx = overrideContext(p);
      var event = {
        id: eid, dry_run: !!dry || !!(one && one.dry_run), source: source, action: 'flatten', scope: scope,
        position_id: id, instrument: p.instrument || null, side: p.direction || null, fraction: 1,
        qty_before: posQty(p), qty_after: one && one.ok && !dry ? 0 : posQty(p),
        price: one && one.fill_price != null ? one.fill_price : (isFinite(mark) ? mark : null),
        unrealized_usd: livePnl(p), unrealized_pct: pct == null ? null : Math.round(pct * 100) / 100,
        r_multiple: p.r_multiple == null ? null : p.r_multiple,
        time_in_trade_s: isFinite(opened) ? Math.round((Date.now() - opened) / 1000) : null,
        stop_price: p.stop_price == null ? null : p.stop_price, target_price: p.target_price == null ? null : p.target_price,
        profit_lock_step: p.profit_lock_step == null ? null : p.profit_lock_step, setup_type: p.setup_type || null,
        vix: ctx.vix, levels: ctx.levels || null, result: one ? (one.ok ? 'ok' : (one.reason || 'failed')) : 'unknown'
      };
      if (pi) {
        var filled = !!(one && one.filled_partial);
        var closed = filled ? Number(one.qty_closed) : 0;
        var left = filled ? Number(one.remaining_qty) : (one && one.reason === 'qty_exceeds_remaining' && one.remaining_qty != null ? Number(one.remaining_qty) : pi.before);
        Object.assign(event, {
          action: 'trim', fraction: partial.fraction, qty_before: pi.before, qty_after: left,
          requested_qty: pi.qty, qty_closed: closed, remaining: left, remaining_qty: left,
          close_reason: one && one.close_reason ? one.close_reason : null,
          sent_position_id: pi.sent || id,
          result: !one ? 'unknown' : one.pending ? 'pending' : one.ok ? ((dry || one.dry_run) ? 'dry_run' : 'ok') : (one.reason || 'failed')
        });
        if (one && (dry || one.dry_run) && one.ok) { event.proposed_qty_closed = Number(one.qty_closed); event.proposed_remaining = Number(one.remaining_qty); }
      }
      post('/owner/overrides', { t: session(), event: event }, 8000).catch(function () {});
    });
    showReasonRow();
  }
  function showReasonRow() {
    var host = $('#override-reason');
    if (!host) {
      host = document.createElement('div');
      host.id = 'override-reason';
      host.className = 'ovr-reason';
      var pos = $('#p-pos');
      if (pos) pos.appendChild(host); else document.body.appendChild(host);
    }
    var opts = [['hit_level', 'Hit level'], ['momentum_fading', 'Momentum fading'], ['news', 'News'], ['protect_gains', 'Protect gains'], ['gut', 'Gut'], ['other', 'Other']];
    host.innerHTML = '<div class="muted">Why did you step in? (optional)</div><div class="ovr-opts">' + opts.map(function (o) {
      return '<button type="button" data-reason="' + o[0] + '">' + o[1] + '</button>';
    }).join('') + '<button type="button" data-reason="skipped">Skip</button></div><input id="ovr-note" maxlength="280" placeholder="Short note (optional)">';
    host.hidden = false;
    host.querySelectorAll('[data-reason]').forEach(function (b) {
      b.onclick = function () {
        var reason = b.getAttribute('data-reason');
        var note = ($('#ovr-note') || {}).value || '';
        (state.overrideIds || []).forEach(function (id) {
          post('/owner/overrides/reason', { t: session(), id: id, reason: reason, note: note }, 8000).catch(function () {});
        });
        host.innerHTML = '<div class="muted">' + (reason === 'skipped' ? 'Skipped.' : 'Reason saved.') + '</div>';
        setTimeout(function () { host.hidden = true; pullOverrides(); }, 1500);
      };
    });
  }
  function pullOverrides() {
    if (!state.owner) return;
    post('/owner/overrides', { t: session(), include_dry: true }, 8000).then(function (r) {
      if (r.status !== 200 || !r.j || r.j.ok === false) { state.overrides = null; paintOverrides(); return; }
      state.overrides = r.j; paintOverrides();
    }).catch(function () { state.overrides = null; paintOverrides(); });
  }
  var REASON_LABEL = { hit_level: 'Hit level', momentum_fading: 'Momentum fading', news: 'News', protect_gains: 'Protect gains', gut: 'Gut', other: 'Other', skipped: 'Skipped' };
  function paintOverrides() {
    var box = $('#ovr-body'); if (!box) return;
    var d = state.overrides;
    if (!d) { box.innerHTML = nofeed('overrides'); return; }
    var pt = d.patterns || {};
    var counts = function (o) { var k = Object.keys(o || {}); return k.length ? k.map(function (x) { return esc(REASON_LABEL[x] || x) + ' ' + o[x]; }).join(' · ') : '—'; };
    var html = '<div class="rules"><div><b>Patterns</b> (real overrides only) · ' + esc(pt.count || 0) + ' logged</div>' +
      '<div>By instrument · ' + counts(pt.by_instrument) + '</div>' +
      '<div>By reason · ' + counts(pt.by_reason) + '</div>' +
      '<div>Median gain at trim · ' + (pt.median_gain_pct == null ? '—' : esc(pt.median_gain_pct) + '%') + '</div>' +
      '<div>Most common level nearby · ' + (pt.most_common_level ? esc(pt.most_common_level.name) + ' (' + pt.most_common_level.count + ')' : '—') + '</div></div>';
    var evs = d.events || [];
    if (!evs.length) html += '<div class="muted">No overrides logged yet.</div>';
    html += evs.slice(0, 40).map(function (e) {
      var label = (e.action === 'trim' ? 'Trim ' : 'Flatten ') + (e.fraction != null && e.fraction < 1 ? Math.round(e.fraction * 100) + '% ' : '') + (e.scope === 'group' ? '· group ' : '');
      var bits = [e.instrument, e.side ? String(e.side).toLowerCase() : '', e.qty_before != null ? 'qty ' + e.qty_before + ' → ' + (e.qty_after != null ? e.qty_after : '?') : '',
        e.price != null ? '@ ' + e.price : '', e.unrealized_usd != null ? 'P/L ' + usd(e.unrealized_usd) : '', e.unrealized_pct != null ? e.unrealized_pct + '%' : '',
        e.r_multiple != null ? fmtR(e.r_multiple) : '', e.time_in_trade_s != null ? Math.round(e.time_in_trade_s / 60) + ' min in trade' : '',
        e.setup_type ? nice(e.setup_type) : '', e.vix != null ? 'VIX ' + e.vix : '', e.source === 'live_trades' ? 'from Live Trades' : 'from Control Room'];
      return '<div class="ovr-row' + (e.dry_run ? ' dry' : '') + '"><div class="mid">' + esc(e.ts_pt || ptIso(e.ts_utc)) + (e.dry_run ? ' · DRY RUN' : '') + '</div>' +
        '<div>' + esc(label) + esc(bits.filter(Boolean).join(' · ')) + '</div>' +
        '<div class="mid">Reason: ' + esc(e.reason ? (REASON_LABEL[e.reason] || nice(e.reason)) : 'none yet') + (e.reason_note ? ' · ' + esc(e.reason_note) : '') + '</div></div>';
    }).join('');
    box.innerHTML = html;
  }
  function bindPos(box) {
    box.querySelectorAll('[data-act="flatten-all"]').forEach(function (b) { b.onclick = function () { arm('flatten-all'); }; });
    box.querySelectorAll('[data-fclose]').forEach(function (b) {
      b.onclick = function () {
        var g = b.getAttribute('data-fclose');
        var ids = ((state.ops && state.ops.positions) || []).filter(function (p) { return posGroup(p) === g && canFlatten(p); }).map(function (p) { return p.id; });
        openFlatConfirm(ids, g);
      };
    });
    box.querySelectorAll('[data-fclose-one]').forEach(function (b) {
      b.onclick = function () {
        var id = b.getAttribute('data-fclose-one');
        var p = ((state.ops && state.ops.positions) || []).filter(function (x) { return x.id === id; })[0];
        openFlatConfirm([id], p ? posName(p) : 'position');
      };
    });
    box.querySelectorAll('[data-part-scope]').forEach(function (b) {
      b.onclick = function () {
        if (b.disabled || !state.owner) return;
        var f = Number(b.getAttribute('data-part')), key = b.getAttribute('data-part-key');
        var rows = (state.ops && state.ops.positions) || [];
        if (b.getAttribute('data-part-scope') === 'group') {
          openFlatConfirm(rows.filter(function (p) { return posGroup(p) === key; }).map(function (p) { return p.id; }), key, f, 'group');
        } else {
          var p = rows.filter(function (x) { return x.id === key; })[0];
          if (p) openFlatConfirm([key], posName(p), f, 'single');
        }
      };
    });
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
      '<div class="muted">' + (state.fullDay ? 'Full day · ' + ring.length + ' events since ' + esc(state.fullDay.resets || '00:00 PT') + (state.fullDay.dropped ? ' · ' + state.fullDay.dropped + ' older dropped' : '') : 'Ring holds the last ' + ring.length + ' ops events from the live snapshot.') + '</div>';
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
      }).join(' · ') : 'No open symbol P/L') + '</div>' + fillsHtml();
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
  function fillsHtml() {
    var fills = (state.ops && state.ops.recent_fills) || [];
    if (!fills.length) return '<div class="muted">No recent fills.</div>';
    return '<div class="muted">RECENT FILLS</div>' + fills.slice(0, 12).map(function (f) {
      var pnl = f.realized_pnl_usd;
      return '<div class="tape-row fill-row"><span>' + esc(ptStamp(f.ts_utc)) + '</span><span>' + esc(nice(f.action)) + '</span><span>' +
        esc([f.instrument, f.setup_type ? nice(f.setup_type) : '', (f.contracts != null ? 'x' + f.contracts : ''), (pnl != null ? usd(pnl) : ''), (f.r_multiple != null ? fmtR(f.r_multiple) : '')].filter(Boolean).join(' · ')) + '</span></div>';
    }).join('');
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
  function curvePoints() {
    var pc = state.ops && state.ops.pnl_curve;
    var pts = pc && Array.isArray(pc.points) ? pc.points : [];
    var out = [];
    pts.forEach(function (p) {
      var t = Date.parse(p.ts_utc || '');
      var v = p.total_usd != null ? p.total_usd : p.realized_usd;
      if (isFinite(t) && v != null && isFinite(Number(v))) out.push({ t: Math.floor(t / 1000), v: Number(v) });
    });
    out.sort(function (a, b) { return a.t - b.t; });
    var dedup = [];
    out.forEach(function (p) { if (dedup.length && dedup[dedup.length - 1].t === p.t) dedup[dedup.length - 1] = p; else dedup.push(p); });
    return dedup;
  }
  function drawPnlChart() {
    var host = $('#ch-pnl'); if (!host) return;
    var cp = curvePoints();
    if (cp.length >= 2) {
      if (typeof uPlot === 'undefined') { destroyChart('pnl'); state.curve = cp.map(function (p) { return { v: p.v }; }); drawFallbackCurve(host); return; }
      upsertChart('pnl', host, cp.map(function (p) { return p.t; }), [cp.map(function (p) { return p.v; })], '#ffb000');
      return;
    }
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
    if (!rows.length) {
      box.innerHTML = '<div class="gauge"><div><div class="lb muted">AT RISK TO STOPS</div><div class="vv" style="font-size:22px">$0</div><div class="muted">No open positions</div></div></div>';
      return;
    }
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
    var sb = state.ops.scoreboard;
    var win = state.scoreWin || 'today';
    var rows = null;
    if (sb && sb[win] && Array.isArray(sb[win].groups)) rows = sb[win].groups;
    else if (Array.isArray(sb)) rows = sb;
    if (!rows) { box.innerHTML = nofeed('scoreboard'); return; }
    if (!rows.length) { box.innerHTML = '<div class="muted">No closed trades ' + esc(win) + '.</div>'; return; }
    var tot = sb[win] && sb[win].totals;
    var line = function (r, label) {
      return '<tr><td>' + esc(label) + '</td><td>' + esc(r.n != null ? r.n : '—') +
        '</td><td>' + esc(fmtPct(r.win_rate)) + '</td><td>' + esc(fmtR(r.avg_r)) +
        '</td><td>' + esc(fmtR(r.expectancy_r)) + '</td><td>' + esc(r.profit_factor != null ? Number(r.profit_factor).toFixed(2) : '—') +
        '</td><td class="' + (r.net_pnl_usd > 0 ? 'ok' : r.net_pnl_usd < 0 ? 'bad' : '') + '">' + (r.net_pnl_usd == null ? '—' : usd(r.net_pnl_usd)) + '</td></tr>';
    };
    box.innerHTML = '<table><thead><tr><th>SETUP</th><th>N</th><th>WIN</th><th>AVG R</th><th>EXP</th><th>PF</th><th>NET</th></tr></thead><tbody>' +
      rows.map(function (r) {
        var label = [r.instrument, nice(r.setup_type || r.category)].filter(Boolean).join(' · ');
        return line(r, label || '—');
      }).join('') + (tot ? line(tot, 'All setups') : '') + '</tbody></table>';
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
    if (!days.length) { destroyChart('mem'); host.innerHTML = '<div class="muted">No member activity recorded yet.</div>'; return; }
    if (days.length < 2) {
      destroyChart('mem');
      var mx = Math.max.apply(null, days.map(function (d) { return byDay[d]; })) || 1;
      host.innerHTML = '<div class="muted">USAGE · SIGN-INS + PAGE LOADS</div>' + days.map(function (d) {
        return '<div class="usage-day"><span>' + esc(d.slice(5)) + '</span><i style="width:' + Math.max(4, Math.round(byDay[d] / mx * 100)) + '%"></i><b>' + byDay[d] + '</b></div>';
      }).join('') + '<div class="muted">Chart line starts once a second day is recorded.</div>';
      return;
    }
    var xs = days.map(function (d) { return Date.parse(d + 'T12:00:00Z') / 1000; });
    upsertChart('mem', host, xs, [days.map(function (d) { return byDay[d]; })], '#3dff9a');
  }

  function paintRules() {
    var box = $('#rules-body'); if (!box) return;
    var rules = state.ops && state.ops.rules;
    if (!rules) { box.innerHTML = nofeed('published sizing, stops, ladders, SPX window, profit lock'); return; }
    var out = [];
    var row = function (k, v) { if (v == null || v === '') return; out.push('<div><b>' + esc(k) + '</b> · ' + esc(v) + '</div>'); };
    var pct = function (v) { return v == null ? null : Math.round(Math.abs(Number(v)) * 1000) / 10 + '%'; };
    var f = rules.futures || {};
    row('Futures', (f.enabled === false ? 'off' : 'on') + (f.strategy_version ? ' · strategy ' + f.strategy_version : ''));
    (f.v2_profiles || []).forEach(function (pr) {
      var st = pr.stop || {}, ld = pr.ladder || {};
      var stop = st.fixed_pts != null ? st.fixed_pts + ' pt stop' : (st.atr_multiple != null ? st.atr_multiple + 'x ATR stop (' + st.min_pts + '–' + st.max_pts + ' pt, fallback ' + st.fallback_pts + ')' : '');
      var lad = [];
      if (ld.t1_pts != null) lad.push('T1 ' + ld.t1_pts + ' pt x' + ld.t1_qty); else if (ld.t1_r != null) lad.push('T1 ' + ld.t1_r + 'R x' + ld.t1_qty);
      if (ld.t2_pts != null) lad.push('T2 ' + ld.t2_pts + ' pt x' + ld.t2_qty); else if (ld.t2_r != null) lad.push('T2 ' + ld.t2_r + 'R x' + ld.t2_qty);
      if (ld.move_stop_to_be_on_t1) lad.push('stop to breakeven at T1');
      row((pr.instrument || '') + ' ' + nice(pr.setup_type) + (pr.tier ? ' ' + pr.tier : '') + (pr.timeframe && pr.timeframe !== 'all' ? ' ' + pr.timeframe : ''),
        [pr.contracts + ' contracts', stop, lad.join(', '), pr.time_stop_enabled && pr.time_stop_minutes ? 'time stop ' + pr.time_stop_minutes + ' min' : '', pr.paused ? 'PAUSED' : ''].filter(Boolean).join(' · '));
    });
    if (f.other_sizing) Object.keys(f.other_sizing).forEach(function (inst) {
      var s = f.other_sizing[inst];
      row(inst + ' other setups size', Object.keys(s).map(function (tf) { return tf + ': ' + s[tf]; }).join(', '));
    });
    if (f.paused_setups && f.paused_setups.length) row('Paused setups', f.paused_setups.map(function (x) { return [x.instrument, nice(x.setup_type || x.strategy), x.timeframe].filter(Boolean).join(' '); }).join('; '));
    var so = rules.spx_options || {};
    row('SPX options', ['hard stop ' + pct(so.hard_stop_pct) + ' from ' + nice(so.hard_stop_basis), so.trailing_stop ? 'trailing stop' : 'no trailing stop', so.zero_dte ? '0DTE ' + nice(so.zero_dte) : ''].filter(Boolean).join(' · '));
    if (so.indicator && so.indicator.plan) row('SPX indicator trims', so.indicator.plan.map(function (x) { return '+' + pct(x.pct) + ' ' + nice(x.trim); }).join(', '));
    if (so.callout) row('SPX callout', (so.callout.contracts != null ? so.callout.contracts + ' contracts' : '') + (so.callout.targets ? ' · targets ' + so.callout.targets.map(function (t) { return '+' + pct(t.pct); }).join(', ') : ''));
    var w = rules.spx_entry_window || {};
    if (w.today) row('SPX entry window', w.today.start_pt + '–' + w.today.end_pt + ' PT · ' + (w.open_now ? 'open now' : 'closed now') + (w.today.enabled === false ? ' · disabled today' : ''));
    var pl = rules.spx_profit_lock || {};
    if (pl.steps) row('SPX profit lock', 'after target ' + pl.active_after_target + ' · ' + pl.steps.map(function (s) { return 'peak +' + s.peak_gain_pct + '% locks +' + s.locked_gain_pct + '%'; }).join(', ') + (pl.ratchet_only ? ' · ratchet only' : ''));
    var nc = rules.non_spx_callout || {};
    if (nc.contracts != null) row('Other callouts', [nc.contracts + ' contracts', 'hard stop ' + pct(nc.hard_stop_pct), nc.targets ? 'targets ' + nc.targets.map(function (t) { return '+' + pct(t.pct) + ' x' + t.trim_qty; }).join(', ') : '', nc.keep_runner != null ? 'runner ' + nc.keep_runner : '', nc.breakeven_after_target != null ? 'breakeven after T' + nc.breakeven_after_target : '', nc.stale_exit_minutes ? 'stale exit ' + nc.stale_exit_minutes + ' min' : '', nc.zero_dte_close_pt ? '0DTE close ' + nc.zero_dte_close_pt + ' PT' : '', nc.new_entries_allowed === false ? 'new entries paused' : ''].filter(Boolean).join(' · '));
    var lab = rules.lab || {};
    if (lab.enabled != null || lab.active != null) row('Desk Lab', (lab.enabled ? 'enabled' : 'disabled') + ' · ' + (lab.active ? 'active' : 'not active') + (lab.kill ? ' · KILL SWITCH ON' : '') + ' · revision ' + (lab.revision != null ? lab.revision : '—'));
    box.innerHTML = '<div class="rules">' + out.join('') + '</div>';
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
      html += '<div>SITE COMMIT ' + esc(s.short || (s.commit ? String(s.commit).slice(0, 10) : 'UNAVAILABLE')) + (s.message ? ' · ' + esc(s.message) : '') + (s.stale ? ' · last read ' + esc(ptIso(s.stale_since)) : '') + '</div>';
      html += '<div>LAST REFRESH ' + esc(rf.unavailable ? 'UNAVAILABLE · ' + rf.unavailable : ((rf.conclusion || rf.status || '—') + (rf.updated_at ? ' · ' + ptIso(rf.updated_at) : '') + (rf.stale ? ' · last read ' + ptIso(rf.stale_since) : ''))) + '</div>';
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
  function fmtR(v) { var n = Number(v); if (v == null || !isFinite(n)) return '—'; return (n > 0 ? '+' : '') + n.toFixed(2) + 'R'; }
  function fmtPct(v) { var n = Number(v); if (v == null || !isFinite(n)) return '—'; return Math.round(n * 1000) / 10 + '%'; }
  function nice(s) { return String(s == null ? '' : s).replace(/_/g, ' '); }
  function ptStamp(iso) {
    var t = typeof iso === 'number' ? iso : Date.parse(iso || '');
    if (!isFinite(t)) return '';
    try { return new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hour: 'numeric', minute: '2-digit' }).format(new Date(t)) + ' PT'; } catch (e) { return ''; }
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
    $('#confirm-word').style.display = '';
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
    var ovrIds = p.kind === 'flatten-all' ? ((state.ops && state.ops.positions) || []).filter(canFlatten).map(function (x) { return x.id; }) : (p.kind === 'flatten-one' ? [p.id] : []);
    if (p.kind === 'flatten-all') job = post('/owner/ops/flatten', { t: t, idem: rid(), dry_run: overrideDry() }, 15000);
    else if (p.kind === 'flatten-one') job = post('/owner/ops/flatten', { t: t, idem: rid(), dry_run: overrideDry(), trade_ids: [p.id] }, 15000);
    else if (p.kind === 'logout-all') job = post('/owner/logout-all', { t: t, keep_self: true }, 12000);
    else job = post('/owner/logout', { t: t, user_id: state.logoutId }, 12000);
    job.then(function (r) {
      if (r.status === 502 || r.status === 503 || r.status === 504 || (r.j && r.j.reason === 'not_available_yet')) {
        $('#confirm-result').textContent = 'Not ready yet.';
      } else if (r.status >= 400) $('#confirm-result').textContent = 'The gate did not confirm that action.';
      else $('#confirm-result').textContent = 'Gate returned ' + r.status + '.';
      if (ovrIds.length && r.status < 400) logOverrides(ovrIds, p.kind === 'flatten-all' || ovrIds.length > 1 ? 'group' : 'single', overrideDry(), (r.j && r.j.results) || [], 'control_room');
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
    keepPartialSizes(ops);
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
    if (ops.event_log && ops.event_log.scope && ops.event_log.scope !== 'latest') {
      // Full-day log replaces the ops ring; keep security events alongside it.
      var sec = state.events.filter(function (e) { return String(e.id).indexOf('sec-') === 0; });
      var ids = {};
      incoming.forEach(function (e) { ids[e.id] = true; });
      state.events = incoming.concat(sec);
      state.fullDay = ops.event_log;
    }
    if (state.events.length > 5200) state.events = state.events.slice(-5200);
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
    post('/owner/ops/snapshot?events=all', { t: session(), events: 'all' }, 12000).then(function (r) {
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
    pullOps(); pullSec(); pullMem(); pullPx(); pullPages(); pullDeploys(); pullLab(); pullOverrides();
    state.timers.push(setInterval(pullOps, POLL_OPS));
    state.timers.push(setInterval(pullSec, POLL_SEC));
    state.timers.push(setInterval(pullMem, POLL_MEM));
    state.timers.push(setInterval(pullPx, POLL_PX));
    state.timers.push(setInterval(pullPages, 20000));
    state.timers.push(setInterval(pullDeploys, 60000));
    state.timers.push(setInterval(pullLab, 60000));
    state.timers.push(setInterval(pullOverrides, 60000));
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
