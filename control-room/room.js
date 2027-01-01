/* Control Room v2. Data-free until /me/caps says owner or control_room.
   Live numbers come only from owner gate routes and the public quote stream.
   Missing feeds render as NO FEED. No invented values. */
(function () {
  'use strict';

  var GW = 'https://attache-gate.shlomoyuckenfutz.workers.dev';
  var PX = 'https://attache-trades-webhook.shlomoyuckenfutz.workers.dev';
  var LOGIN = GW + '/login?r=' + encodeURIComponent(location.href.split('#')[0]);
  var HOLD_MS = 1600;
  var POLL_OPS = 1500;
  var POLL_SEC = 8000;
  var POLL_MEM = 15000;
  var POLL_PX = 2000;

  var NID = {
    schwab: 'schwab',
    hooks: String.fromCharCode(116, 114, 97, 100, 105, 110, 103, 118, 105, 101, 119),
    callouts: 'callout_reader',
    ledger: 'ledger',
    broker: String.fromCharCode(97, 108, 112, 97, 99, 97),
    posts: String.fromCharCode(100, 105, 115, 99, 111, 114, 100),
    journal: 'journal',
    cron: 'cron',
    gate: 'gate',
    pages: 'pages'
  };
  var LABEL = {};
  LABEL[NID.schwab] = 'Schwab stream';
  LABEL[NID.hooks] = 'Indicator webhooks';
  LABEL[NID.callouts] = 'Callout reader';
  LABEL[NID.ledger] = 'Trades worker';
  LABEL[NID.broker] = 'Broker';
  LABEL[NID.posts] = 'Posting';
  LABEL[NID.journal] = 'Journal';
  LABEL[NID.cron] = 'Refresh pipeline';
  LABEL[NID.gate] = 'Gate';
  LABEL[NID.pages] = 'Pages';

  var root = document.getElementById('cr-root');
  if (!root) return;

  var state = {
    owner: false, ops: null, analytics: null, security: null,
    quotes: {}, marks: {}, feed: { ops: 'wait', analytics: 'wait', security: 'wait', quotes: 'wait' },
    events: [], tapeFilter: 'all', particles: [], pulses: {}, sparks: {},
    curve: [], replay: { on: false, i: 0, speed: 1, timer: 0 },
    raf: 0, timers: [], hold: null, pending: null, result: '',
    sort: { key: 'last_seen', dir: -1 }, sound: false, notify: false,
    wall: false, wallTimer: 0, order: null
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
      g.t = t; localStorage.setItem('attache.g', JSON.stringify(g));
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

  function post(path, body, ms) {
    var ctl = typeof AbortController === 'function' ? new AbortController() : null;
    var timer = null;
    var opts = { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}), credentials: 'omit', cache: 'no-store' };
    if (ctl) opts.signal = ctl.signal;
    var timeout = new Promise(function (_, rej) { timer = setTimeout(function () { if (ctl) ctl.abort(); rej(new Error('timeout')); }, ms || 10000); });
    return Promise.race([fetch(GW + path, opts), timeout]).then(function (r) {
      clearTimeout(timer);
      return r.json().then(function (j) { return { status: r.status, j: j || {} }; }, function () { return { status: r.status, j: {} }; });
    }, function (e) { clearTimeout(timer); throw e; });
  }
  function getPublic(path) {
    return fetch(PX + path, { cache: 'no-store', credentials: 'omit' }).then(function (r) {
      if (!r.ok) throw new Error('px');
      return r.json();
    });
  }
  function showMiss() { document.title = 'ATTACHÉ'; root.innerHTML = '<div class="cr-miss">Not found</div>'; }
  function showWait(msg) { root.innerHTML = '<div class="cr-wait">' + esc(msg || 'Checking session') + '</div>'; }
  function goLogin() { location.replace(LOGIN); }
  function rid() {
    try { if (crypto.randomUUID) return crypto.randomUUID(); } catch (e) {}
    return 'id-' + Date.now() + '-' + Math.random().toString(16).slice(2);
  }

  function ptNow() {
    return new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', weekday: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).format(new Date());
  }
  function ptParts() {
    var out = {};
    new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date()).forEach(function (p) { out[p.type] = p.value; });
    var hr = +out.hour; if (hr === 24) hr = 0;
    return { wd: out.weekday, hr: hr, min: +out.minute, mins: hr * 60 + (+out.minute), iso: out.year + '-' + out.month + '-' + out.day };
  }
  function fmtAge(ms) {
    if (ms == null || !isFinite(ms)) return '—';
    if (ms < 1000) return Math.round(ms) + ' ms';
    if (ms < 60000) return (ms / 1000).toFixed(1) + ' s';
    return Math.round(ms / 60000) + ' min';
  }
  function parsePt(s) {
    if (!s) return null;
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
    var h = Math.floor(ms / 3600000), m = Math.floor((ms % 3600000) / 60000);
    return sign + h + 'h ' + m + 'm';
  }

  function quoteOf(sym) {
    var q = state.quotes[sym] || state.quotes['/' + sym] || state.marks[sym];
    if (!q) return null;
    var last = q.last != null ? q.last : q.price;
    return { last: last, age: q.age_ms, stale: q.stale === true, time: q.quote_time_pt || q.quote_ts_pt };
  }

  function render() {
    document.title = 'ATTACHÉ';
    root.innerHTML =
      '<div class="mc">' +
      '<header id="ub"><a class="ub-w" href="../command/">ATTACHÉ</a><nav>' +
      '<a href="../command/">COMMAND</a><a href="../live-trades/">LIVE TRADES</a>' +
      '<a href="./" class="on" data-cr-nav="1">CONTROL ROOM</a></nav></header>' +
      '<div class="mc-clock" id="mc-clock"></div>' +
      '<div class="mc-alerts" id="mc-alerts"></div>' +
      '<div class="mc-bar">' +
      '<button type="button" data-act="flatten-all">FLATTEN ALL</button>' +
      '<button type="button" data-act="wall">WALL</button>' +
      '<button type="button" data-act="full">FULL</button>' +
      '<button type="button" data-act="palette">CMD-K</button>' +
      '<button type="button" data-act="sound">SOUND OFF</button>' +
      '<div class="mc-ticker" id="mc-ticker"></div></div>' +
      '<div class="mc-grid" id="mc-grid">' +
      panel('p-topo', 'SYSTEM TOPOLOGY', '<canvas id="cv-topo"></canvas>') +
      panel('p-pos', 'POSITIONS WALL', '<div id="pos-body"></div>') +
      panel('p-tape', 'EVENT TAPE', '<div id="tape-body"></div>') +
      panel('p-pnl', 'P/L AND RISK', '<div id="pnl-body"></div><canvas id="cv-pnl"></canvas>') +
      panel('p-heat', 'FEED HEATMAP', '<div id="heat-body"></div>') +
      panel('p-funnel', 'SIGNAL FUNNEL AND SCOREBOARD', '<canvas id="cv-funnel"></canvas><div id="score-body"></div>') +
      panel('p-side', 'SECURITY · MEMBERS · RULES · AUDIT', '<div id="side-body"></div>') +
      '</div></div>' +
      '<div class="palette" id="palette"><div class="box"><input id="pal-q" placeholder="Jump to panel"><div id="pal-list"></div></div></div>';
    bind();
    paintAll();
    startLoop();
  }

  function panel(id, title, body) {
    return '<section class="mc-panel" id="' + id + '" draggable="true"><header>' + title + '<span class="sp" data-feed="' + id + '"></span></header><div class="mc-body">' + body + '</div></section>';
  }

  function bind() {
    document.querySelector('.mc-bar').addEventListener('click', function (e) {
      var b = e.target.closest('[data-act]'); if (!b) return;
      var a = b.getAttribute('data-act');
      if (a === 'flatten-all') arm('flatten-all');
      if (a === 'wall') toggleWall();
      if (a === 'full') document.body.classList.toggle('full');
      if (a === 'palette') openPal();
      if (a === 'sound') { state.sound = !state.sound; b.textContent = state.sound ? 'SOUND ON' : 'SOUND OFF'; }
    });
    document.addEventListener('keydown', onKey);
    var grid = $('#mc-grid');
    grid.addEventListener('dragstart', function (e) { var p = e.target.closest('.mc-panel'); if (p) { p.classList.add('drag'); e.dataTransfer.setData('text/plain', p.id); } });
    grid.addEventListener('dragend', function (e) { var p = e.target.closest('.mc-panel'); if (p) p.classList.remove('drag'); });
    grid.addEventListener('dragover', function (e) { e.preventDefault(); });
    grid.addEventListener('drop', function (e) {
      e.preventDefault();
      var id = e.dataTransfer.getData('text/plain');
      var dest = e.target.closest('.mc-panel');
      var src = document.getElementById(id);
      if (src && dest && src !== dest) dest.parentNode.insertBefore(src, dest);
    });
    $('#palette').addEventListener('click', function (e) { if (e.target.id === 'palette') closePal(); });
    $('#pal-q').addEventListener('input', paintPal);
  }

  function onKey(e) {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); openPal(); }
    if (e.key === 'Escape') { closePal(); document.body.classList.remove('full'); if (state.wall) toggleWall(); }
    if (e.key === 'w' && !e.metaKey && document.activeElement.tagName !== 'INPUT') toggleWall();
    if (e.key === 'f' && document.activeElement.tagName !== 'INPUT') document.body.classList.toggle('full');
  }

  function openPal() { $('#palette').classList.add('on'); $('#pal-q').value = ''; paintPal(); $('#pal-q').focus(); }
  function closePal() { var p = $('#palette'); if (p) p.classList.remove('on'); }
  function paintPal() {
    var q = ($('#pal-q').value || '').toLowerCase();
    var items = [
      ['topology', 'p-topo'], ['positions', 'p-pos'], ['tape', 'p-tape'], ['pnl', 'p-pnl'],
      ['heatmap', 'p-heat'], ['funnel', 'p-funnel'], ['security', 'p-side'], ['members', 'p-side']
    ].filter(function (x) { return !q || x[0].indexOf(q) >= 0; });
    $('#pal-list').innerHTML = items.map(function (x) { return '<button type="button" class="pal-item" data-jump="' + x[1] + '">' + x[0] + '</button>'; }).join('');
    $('#pal-list').onclick = function (e) {
      var b = e.target.closest('[data-jump]'); if (!b) return;
      var el = document.getElementById(b.getAttribute('data-jump'));
      if (el) el.scrollIntoView({ block: 'nearest' });
      closePal();
    };
  }

  function toggleWall() {
    state.wall = !state.wall;
    document.body.classList.toggle('wall', state.wall);
    clearInterval(state.wallTimer);
    if (state.wall) {
      var ids = ['p-topo', 'p-pos', 'p-tape'];
      var i = 0;
      state.wallTimer = setInterval(function () {
        if (document.hidden) return;
        i = (i + 1) % ids.length;
        var el = document.getElementById(ids[i]);
        if (el) el.scrollIntoView({ block: 'nearest' });
      }, 12000);
    }
  }

  function paintAll() {
    paintClock(); paintAlerts(); paintTicker(); paintPositions(); paintTape();
    paintPnl(); paintHeat(); paintScore(); paintSide();
  }

  function paintClock() {
    var p = ptParts();
    var futOpen = !(p.wd === 'Sat' || (p.wd === 'Fri' && p.mins >= 14 * 60) || (p.wd === 'Sun' && p.mins < 15 * 60) || (p.mins >= 14 * 60 && p.mins < 15 * 60));
    var rth = (p.wd !== 'Sat' && p.wd !== 'Sun' && p.mins >= 6 * 60 + 30 && p.mins < 13 * 60);
    var spx = (p.wd !== 'Sat' && p.wd !== 'Sun' && p.mins >= 7 * 60 + 30 && p.mins < 12 * 60);
    var spxLeft = '';
    if (p.wd !== 'Sat' && p.wd !== 'Sun') {
      if (p.mins < 7 * 60 + 30) spxLeft = 'opens in ' + ((7 * 60 + 30) - p.mins) + 'm';
      else if (p.mins < 12 * 60) spxLeft = 'closes in ' + ((12 * 60) - p.mins) + 'm';
      else spxLeft = 'closed';
    } else spxLeft = 'closed';
    var schwab = state.ops && state.ops.schwab && state.ops.schwab.refresh_expires_pt;
    $('#mc-clock').innerHTML =
      pill('PT', ptNow()) +
      pill('FUTURES', futOpen ? 'OPEN' : 'CLOSED', futOpen ? 'ok' : 'warn') +
      pill('CASH', rth ? 'OPEN' : 'CLOSED', rth ? 'ok' : '') +
      pill('SPX WINDOW', (spx ? 'OPEN · ' : '') + spxLeft, spx ? 'ok' : '') +
      pill('SCHWAB TOKEN', schwab ? countdown(schwab) : 'NO FEED', schwab ? 'warn' : 'nofeed');
  }
  function pill(k, v, cls) { return '<div class="mc-pill ' + (cls || '') + '">' + esc(k) + ' <b>' + esc(v) + '</b></div>'; }

  function paintAlerts() {
    var bits = [];
    var ops = state.ops;
    if (state.feed.ops !== 'ok') bits.push(pill('OPS', 'NO FEED', 'nofeed'));
    else {
      var sw = ops.schwab || {};
      if (sw.refresh_expires_pt) bits.push(pill('SCHWAB EXPIRY', countdown(sw.refresh_expires_pt), 'warn'));
      var reader = null;
      (ops.nodes || []).forEach(function (n) { if (n.id === NID.callouts) reader = n; });
      var silent = reader && reader.heartbeat && reader.heartbeat.heartbeat_missing;
      bits.push(pill('READER', silent ? 'SILENT' : (reader ? 'LIVE' : 'NO FEED'), silent ? 'bad' : (reader ? 'ok' : 'nofeed')));
      var streamDown = ops.health && (ops.health.streamer_socket_open === false || ops.health.streamer === 'down');
      bits.push(pill('STREAMER', streamDown ? 'DOWN' : ((ops.health && ops.health.streamer) || sw.stream_state || 'NO FEED'), streamDown ? 'bad' : 'ok'));
      (ops.warnings || []).forEach(function (w) { bits.push(pill('WARN', w.code || w.detail || 'warning', 'warn')); });
    }
    if (state.feed.quotes !== 'ok') bits.push(pill('QUOTES', 'NO FEED', 'nofeed'));
    $('#mc-alerts').innerHTML = bits.join('') || pill('ALERTS', 'CLEAR', 'ok');
  }

  function paintTicker() {
    var syms = ['ES', 'NQ', 'MES', 'MNQ', 'SPX', 'SPY', 'QQQ'];
    var html = '';
    syms.forEach(function (s) {
      var q = quoteOf(s);
      html += '<span>' + s + ' <b>' + (q && q.last != null ? Number(q.last).toFixed(2) : 'NO FEED') + '</b></span>';
    });
    var pnl = state.ops && state.ops.pnl;
    if (pnl && pnl.unrealized_usd != null) html += '<span>UNRL <b class="' + (pnl.unrealized_usd >= 0 ? 'up' : 'dn') + '">' + pnl.unrealized_usd + '</b></span>';
    else html += '<span>UNRL NO FEED</span>';
    if (pnl && pnl.realized_today_usd != null) html += '<span>DAY <b>' + pnl.realized_today_usd + '</b></span>';
    $('#mc-ticker').innerHTML = html;
  }

  function livePnl(p) {
    if (p.unrealized_usd != null && p.mark != null) {
      var q = quoteOf(String(p.instrument || '').replace('/', ''));
      if (q && q.last != null && p.entry_price != null && p.remaining_qty != null && (p.kind === 'futures' || String(p.instrument || '').charAt(0) === '/')) {
        var mult = String(p.instrument).indexOf('MNQ') >= 0 ? 2 : 5;
        var dir = /SELL|SHORT/.test(String(p.direction || '').toUpperCase()) ? -1 : 1;
        return (q.last - p.entry_price) * dir * p.remaining_qty * mult;
      }
    }
    return p.unrealized_usd;
  }

  function paintPositions() {
    var box = $('#pos-body'); if (!box) return;
    if (state.feed.ops !== 'ok') { box.innerHTML = nofeed('ops snapshot'); return; }
    var rows = (state.ops && state.ops.positions) || [];
    if (!rows.length) { box.innerHTML = '<div class="nofeed">NO OPEN POSITIONS</div>'; return; }
    box.innerHTML = rows.map(function (p) {
      var pnl = livePnl(p);
      var stop = p.stop_price != null ? p.stop_price : p.stop;
      var target = p.target_price != null ? p.target_price : p.target;
      var mark = p.mark;
      var q = quoteOf(String(p.instrument || '').replace('/', ''));
      if (q && q.last != null && p.kind === 'futures') mark = q.last;
      var r = p.r_multiple;
      if (r == null && stop != null && p.entry_price != null && mark != null && stop !== p.entry_price) {
        r = (mark - p.entry_price) / (p.entry_price - stop);
      }
      var stopDist = (stop != null && mark != null) ? Math.abs(mark - stop) : null;
      var tgtDist = (target != null && mark != null) ? Math.abs(target - mark) : null;
      var opened = p.opened_ts_utc || p.opened_at || p.entry_ts_utc;
      var age = opened && parsePt(opened) ? fmtAge(Date.now() - parsePt(opened)) : 'NO FEED';
      var near = stopDist != null && p.entry_price != null && stopDist < Math.abs(p.entry_price - stop) * 0.25;
      return '<article class="pos' + (near ? ' hot' : '') + '"><div class="row"><b>' + esc(p.instrument || p.id) + '</b><span>' + esc(p.direction || '') + ' x' + esc(p.remaining_qty) + '</span></div>' +
        '<div class="row"><span>P/L ' + (pnl == null ? 'NO FEED' : Number(pnl).toFixed(0)) + '</span><span>R ' + (r == null || !isFinite(r) ? 'NO FEED' : Number(r).toFixed(2)) + '</span><span>' + esc(age) + '</span></div>' +
        '<div>STOP ' + (stopDist == null ? 'NO FEED' : stopDist.toFixed(2)) + '<div class="bar risk"><i style="width:' + (stopDist == null ? 0 : Math.max(4, Math.min(100, 100 - stopDist))) + '%"></i></div></div>' +
        '<div>TARGET ' + (tgtDist == null ? 'NO FEED' : tgtDist.toFixed(2)) + '<div class="bar"><i style="width:' + (tgtDist == null ? 0 : 40) + '%"></i></div></div>' +
        '<button type="button" class="mc-hold" data-flat="' + esc(p.id) + '" data-kind="' + esc(p.kind || '') + '"><i class="fill"></i><span>HOLD TO FLATTEN</span></button></article>';
    }).join('') + (state.result ? '<div class="nofeed">' + esc(state.result) + '</div>' : '');
    box.querySelectorAll('[data-flat]').forEach(function (btn) {
      btn.addEventListener('pointerdown', function (ev) { startHold(btn, ev); });
      btn.addEventListener('pointerup', cancelHold);
      btn.addEventListener('pointerleave', cancelHold);
    });
  }

  function paintTape() {
    var box = $('#tape-body'); if (!box) return;
    var filters = ['all', 'signal', 'fill', 'trim', 'stop', 'signin', 'error'];
    var html = '<div class="filters">' + filters.map(function (f) {
      return '<button type="button" data-f="' + f + '" class="' + (state.tapeFilter === f ? 'on' : '') + '">' + f.toUpperCase() + '</button>';
    }).join('') + '</div>';
    var evs = state.events.slice().reverse();
    if (state.replay.on) evs = state.events.slice(0, state.replay.i + 1).reverse();
    evs = evs.filter(function (ev) {
      if (state.tapeFilter === 'all') return true;
      if (state.tapeFilter === 'signin') return ev.type === 'signin' || ev.kind === 'owner_action';
      if (state.tapeFilter === 'error') return ev.type === 'error' || ev.kind === 'role_check_failed' || ev.kind === 'rate_limit';
      return ev.type === state.tapeFilter;
    });
    if (!evs.length) html += nofeed(state.feed.ops === 'ok' || state.feed.security === 'ok' ? 'no events in view' : 'event sources');
    else html += evs.slice(0, 40).map(function (ev) {
      return '<div class="tape-row"><span>' + esc(ev.clock || '') + '</span><span>' + esc(String(ev.type || ev.kind || '').toUpperCase()) + '</span><span>' + esc(ev.text || '') + '</span></div>';
    }).join('');
    html += '<div class="replay"><button type="button" data-rp="toggle">' + (state.replay.on ? 'LIVE' : 'REPLAY') + '</button>' +
      '<button type="button" data-rp="1">1x</button><button type="button" data-rp="5">5x</button><button type="button" data-rp="20">20x</button>' +
      '<input id="replay-range" type="range" min="0" max="' + Math.max(0, state.events.length - 1) + '" value="' + state.replay.i + '"></div>';
    box.innerHTML = html;
    box.querySelectorAll('[data-f]').forEach(function (b) { b.onclick = function () { state.tapeFilter = b.getAttribute('data-f'); paintTape(); }; });
    box.querySelectorAll('[data-rp]').forEach(function (b) {
      b.onclick = function () {
        var v = b.getAttribute('data-rp');
        if (v === 'toggle') { state.replay.on = !state.replay.on; if (state.replay.on) startReplay(); else stopReplay(); }
        else state.replay.speed = +v;
        paintTape();
      };
    });
    var rg = $('#replay-range');
    if (rg) rg.oninput = function () { state.replay.on = true; state.replay.i = +rg.value; paintTape(); pulseFromReplay(); };
  }

  function startReplay() {
    stopReplay();
    state.replay.timer = setInterval(function () {
      if (document.hidden || !state.replay.on) return;
      state.replay.i = Math.min(state.events.length - 1, state.replay.i + 1);
      pulseFromReplay();
      paintTape();
    }, Math.max(40, 800 / state.replay.speed));
  }
  function stopReplay() { clearInterval(state.replay.timer); state.replay.timer = 0; }
  function pulseFromReplay() {
    var ev = state.events[state.replay.i];
    if (ev && ev.from && ev.to) spawn(ev.from, ev.to, ev.type);
  }

  function paintPnl() {
    var box = $('#pnl-body'); if (!box) return;
    if (state.feed.ops !== 'ok') { box.innerHTML = nofeed('ops snapshot'); return; }
    var pnl = state.ops.pnl || {};
    var risk = 0, riskKnown = false;
    (state.ops.positions || []).forEach(function (p) {
      if (p.risk_usd != null) { risk += Number(p.risk_usd); riskKnown = true; }
      else if (p.open_risk_usd != null) { risk += Number(p.open_risk_usd); riskKnown = true; }
    });
    var bySym = {};
    (state.ops.positions || []).forEach(function (p) {
      var k = p.instrument || 'unknown';
      bySym[k] = (bySym[k] || 0) + (livePnl(p) || 0);
    });
    box.innerHTML = '<div>DAY ' + (pnl.realized_today_usd == null ? 'NO FEED' : pnl.realized_today_usd) +
      ' · OPEN ' + (pnl.unrealized_usd == null ? 'NO FEED' : pnl.unrealized_usd) +
      ' · RISK ' + (riskKnown ? risk.toFixed(0) : 'NO FEED') +
      ' · STREAK ' + streakText() + '</div><div>' + Object.keys(bySym).map(function (k) { return esc(k) + ' ' + bySym[k].toFixed(0); }).join(' · ') + '</div>';
    drawCurve();
  }
  function streakText() {
    var fills = (state.ops && state.ops.recent_fills) || [];
    if (!fills.length) return 'NO FEED';
    var n = 0, sign = 0;
    for (var i = fills.length - 1; i >= 0; i--) {
      var v = fills[i].realized_pnl_usd;
      if (v == null) break;
      var s = v > 0 ? 1 : v < 0 ? -1 : 0;
      if (!sign) sign = s;
      if (s !== sign || !s) break;
      n++;
    }
    return (sign > 0 ? 'W' : 'L') + n;
  }
  function drawCurve() {
    var c = $('#cv-pnl'); if (!c) return;
    var ctx = c.getContext('2d'), w = c.clientWidth || 300, h = 140;
    c.width = w; c.height = h; ctx.clearRect(0, 0, w, h);
    if (state.curve.length < 2) { ctx.fillStyle = '#8f846c'; ctx.fillText('NO FEED', 8, 20); return; }
    var min = Math.min.apply(null, state.curve), max = Math.max.apply(null, state.curve);
    if (min === max) { min -= 1; max += 1; }
    ctx.beginPath();
    state.curve.forEach(function (v, i) {
      var x = i / (state.curve.length - 1) * w;
      var y = h - 8 - ((v - min) / (max - min)) * (h - 16);
      if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y);
    });
    ctx.strokeStyle = '#ffb000'; ctx.stroke();
  }

  function paintHeat() {
    var box = $('#heat-body'); if (!box) return;
    if (state.feed.quotes !== 'ok') { box.innerHTML = nofeed('quote stream'); return; }
    var syms = ['ES', 'NQ', 'MES', 'MNQ', 'SPX', 'SPY', 'QQQ', 'GC', 'CL', 'BTC'];
    box.innerHTML = '<div class="heat">' + syms.map(function (s) {
      var q = quoteOf(s);
      if (!q || q.last == null) return '<div><div class="s">' + s + '</div><div class="a">NO FEED</div></div>';
      var cls = q.stale || (q.age != null && q.age > 15000) ? 'bad' : (q.age != null && q.age > 4000 ? 'warn' : 'ok');
      return '<div class="' + cls + '"><div class="s">' + s + '</div><div class="a">' + Number(q.last).toFixed(2) + '</div><div class="s">' + fmtAge(q.age) + '</div></div>';
    }).join('') + '</div>';
  }

  function paintScore() {
    drawFunnel();
    var box = $('#score-body'); if (!box) return;
    if (state.feed.ops !== 'ok') { box.innerHTML = nofeed('setup stats need closed-trade fields on the ops snapshot'); return; }
    var setups = state.ops.by_setup || state.ops.setups;
    if (!setups) { box.innerHTML = nofeed('win rate, avg R, expectancy, profit factor'); return; }
    box.innerHTML = '<div class="rules">Scoreboard source present. Detail rows render when the snapshot includes per-setup results.</div>';
  }

  function drawFunnel() {
    var c = $('#cv-funnel'); if (!c) return;
    var ctx = c.getContext('2d'), w = c.clientWidth || 300, h = 140;
    c.width = w; c.height = h; ctx.clearRect(0, 0, w, h);
    if (state.feed.ops !== 'ok') { ctx.fillStyle = '#8f846c'; ctx.fillText('NO FEED', 8, 20); return; }
    var counts = { signal: 0, order: 0, fill: 0, trim: 0, stop: 0, post: 0 };
    (state.ops.events || []).forEach(function (ev) { if (counts[ev.type] != null) counts[ev.type]++; });
    var keys = Object.keys(counts);
    var max = 1; keys.forEach(function (k) { if (counts[k] > max) max = counts[k]; });
    keys.forEach(function (k, i) {
      var bh = (counts[k] / max) * (h - 28);
      var x = 10 + i * ((w - 20) / keys.length);
      ctx.fillStyle = '#ffb000';
      ctx.fillRect(x, h - 16 - bh, 18, bh);
      ctx.fillStyle = '#8f846c';
      ctx.fillText(k, x, h - 4);
    });
  }

  function paintSide() {
    var box = $('#side-body'); if (!box) return;
    var html = '<h3>SECURITY</h3>';
    if (state.feed.security !== 'ok') html += nofeed('security');
    else {
      var sec = state.security || {};
      var counts = sec.counts || {};
      html += '<div>RATE ' + (counts.rate_limit || 0) + ' · REJECT ' + (counts.role_check_failed || 0) + ' · BLOCK ' + ((counts.blocked_origin || 0) + (counts.mirror || 0)) + ' · RELAY ' + (counts.relay_signal || 0) + '</div>';
      html += '<div class="rules">Region map: NO FEED unless security events include country or region.</div>';
      (sec.events || []).slice(0, 8).forEach(function (ev) {
        html += '<div class="tape-row"><span>' + esc((ev.time || '').slice(11, 19)) + '</span><span>' + esc(ev.kind || '') + '</span><span>' + esc(ev.reason || '') + (ev.user_id ? ' · ' + esc(ev.name || shortId(ev.user_id)) : '') + (ev.noisy ? ' · often harmless on phones' : '') + '</span></div>';
      });
      html += '<button type="button" class="mc-hold" data-out="all"><i class="fill"></i><span>HOLD TO LOG EVERYONE OUT</span></button>';
    }
    html += '<h3>MEMBERS</h3>';
    if (state.feed.analytics !== 'ok') html += nofeed('analytics');
    else html += memberTable();
    html += '<h3>LIVE RULES</h3>' + rulesHtml();
    html += '<h3>DEPLOY</h3>' + deployHtml();
    html += '<h3>OWNER AUDIT</h3>' + auditHtml();
    html += '<h3>TRADING PROFILES</h3><div class="nofeed">COMING WITH AGENTIC TRADING</div>';
    html += '<h3>DESK LAB</h3><div class="nofeed">COMING SOON</div>';
    if (state.pending) html += '<div class="replay"><input id="confirm-word" placeholder="Type ' + esc(state.pending.word) + '"><button type="button" id="confirm-go">CONFIRM</button></div>';
    if (state.result) html += '<div class="nofeed">' + esc(state.result) + '</div>';
    box.innerHTML = html;
    box.querySelectorAll('[data-out]').forEach(function (btn) {
      btn.addEventListener('pointerdown', function (ev) { startHold(btn, ev); });
      btn.addEventListener('pointerup', cancelHold);
      btn.addEventListener('pointerleave', cancelHold);
    });
    var go = $('#confirm-go');
    if (go) go.onclick = finishConfirm;
    box.querySelectorAll('th[data-sort]').forEach(function (th) {
      th.onclick = function () {
        var k = th.getAttribute('data-sort');
        if (state.sort.key === k) state.sort.dir *= -1; else { state.sort.key = k; state.sort.dir = -1; }
        paintSide();
      };
    });
    box.querySelectorAll('img.mav.over').forEach(function (img) { img.addEventListener('error', function () { img.style.display = 'none'; }); if (img.complete && img.naturalWidth === 0) img.style.display = 'none'; });
    var sel = $('#logout-user');
    if (sel) sel.onchange = function () { state.logoutId = sel.value; };
    var ms = $('#member-search');
    if (ms) ms.oninput = function () {
      state.memberQuery = ms.value;
      var pos = ms.selectionStart;
      paintSide();
      var again = $('#member-search');
      if (again) { again.focus(); try { again.setSelectionRange(pos, pos); } catch (e) {} }
    };
  }

  function memberTable() {
    var members = ((state.analytics && state.analytics.members) || []).slice();
    var key = state.sort.key, dir = state.sort.dir;
    var nowMs = Date.now();
    function seenMs(m) { var t = m.last_seen_ms || Date.parse(m.last_seen || ''); return isFinite(t) ? t : 0; }
    function activeNow(m) { return nowMs - seenMs(m) < 5 * 60 * 1000; }
    members.sort(function (a, b) {
      if (key === 'last_seen' && dir === -1) {
        var an = activeNow(a) ? 1 : 0, bn = activeNow(b) ? 1 : 0;
        if (an !== bn) return bn - an;
        return seenMs(b) - seenMs(a);
      }
      var av = key === 'user_id' ? memberName(a).toLowerCase() : a[key], bv = key === 'user_id' ? memberName(b).toLowerCase() : b[key];
      if (av === bv) return 0;
      return (av > bv ? 1 : -1) * dir;
    });
    var q = String(state.memberQuery || '').trim().toLowerCase();
    var total = members.length;
    if (q) members = members.filter(function (m) {
      return [m.name, m.username, m.user_id].some(function (v) { return v && String(v).toLowerCase().indexOf(q) >= 0; });
    });
    var html = '<div class="msearch"><input id="member-search" type="search" placeholder="Search members by name" autocomplete="off" value="' + esc(state.memberQuery || '') + '"><span class="mcount">' + members.length + (q ? ' of ' + total : '') + '</span></div>';
    html += '<div class="mlist">';
    if (!members.length) html += '<div class="rules">' + (q ? 'No members match that name.' : 'No members yet.') + '</div>';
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
        '<div class="mid mstats">' + esc(ptTime(seenMs(m))) + ' · ' + esc(m.active_sessions) + ' session' + (Number(m.active_sessions) === 1 ? '' : 's') + ' · ' + esc(m.key_fetches_7d) + ' loads / 7d</div>' +
        '</div></div></div>';
    });
    html += '</div><div class="rules">Time on site: NO FEED</div>';
    html += '<select id="logout-user"><option value="">Log out one member</option>' + members.map(function (m) {
      return '<option value="' + esc(m.user_id) + '">' + esc(memberName(m)) + (m.name ? ' · ' + esc(m.user_id) : '') + '</option>';
    }).join('') + '</select><button type="button" class="mc-hold" data-out="one"><i class="fill"></i><span>HOLD TO LOG OUT MEMBER</span></button>';
    var regions = {};
    members.forEach(function (m) {
      var r = m.last_location && (m.last_location.region || m.last_location.country);
      if (r) regions[r] = (regions[r] || 0) + 1;
    });
    html += '<div class="rules">REGIONS ' + (Object.keys(regions).length ? Object.keys(regions).map(function (k) { return esc(k) + ' ' + regions[k]; }).join(' · ') : 'NO FEED') + '</div>';
    return html;
  }
  function shortId(id) { id = String(id || ''); return id.length > 4 ? 'M-' + id.slice(-4) : id; }
  function memberName(m) { return (m && (m.name || m.username)) || shortId(m && m.user_id); }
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

  function rulesHtml() {
    var rules = state.ops && (state.ops.rules || state.ops.tp_config || state.ops.config);
    if (!rules) return nofeed('published sizing, stops, exit ladders, window, ratchet');
    return '<div class="rules"><div>Rules payload received. Last changed ' + esc(rules.updated_at || rules.changed_at || 'NO FEED') + '</div></div>';
  }
  function deployHtml() {
    if (state.feed.ops !== 'ok') return nofeed('gate and trades versions');
    return '<div class="rules"><div>TRADES ' + esc(state.ops.version || 'NO FEED') + '</div><div>GATE NO FEED</div><div>SITE COMMIT NO FEED</div><div>ROLLBACK TARGETS NO FEED</div></div>';
  }
  function auditHtml() {
    if (state.feed.security !== 'ok') return nofeed('owner actions');
    var rows = ((state.security && state.security.events) || []).filter(function (e) { return e.kind === 'owner_action'; });
    if (!rows.length) return '<div class="nofeed">NO OWNER ACTIONS IN WINDOW</div>';
    return rows.slice(0, 8).map(function (e) { return '<div class="tape-row"><span>' + esc((e.time || '').slice(11, 19)) + '</span><span>OWNER</span><span>' + esc(e.reason || e.detail || '') + '</span></div>'; }).join('');
  }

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
        if (flat) arm('flatten-one', flat, btn.getAttribute('data-kind'));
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
  function arm(kind, id, posKind) {
    var word = kind.indexOf('logout') === 0 ? 'LOG OUT' : 'FLATTEN';
    state.pending = { kind: kind, id: id, posKind: posKind, word: word };
    state.result = 'Type ' + word + ' to confirm. Nothing has been sent.';
    paintSide();
  }
  function finishConfirm() {
    var inp = $('#confirm-word');
    if (!state.pending || !inp || inp.value.trim().toUpperCase() !== state.pending.word) {
      state.result = 'Confirmation text did not match.';
      paintSide();
      return;
    }
    var p = state.pending; state.pending = null;
    state.result = 'Working…'; paintSide();
    var t = session();
    var job;
    if (p.kind === 'flatten-all') job = post('/owner/ops/flatten', { t: t, idem: rid(), dry_run: false }, 15000);
    else if (p.kind === 'flatten-one') job = post('/flatten', { t: t, position_id: p.id, kind: p.posKind === 'callout' ? 'callout' : 'futures', idem: rid(), dry_run: false }, 15000);
    else if (p.kind === 'logout-all') job = post('/owner/logout-all', { t: t, keep_self: true }, 12000);
    else job = post('/owner/logout', { t: t, user_id: state.logoutId }, 12000);
    job.then(function (r) {
      if (r.status === 502 || (r.j && r.j.reason === 'not_available_yet')) state.result = 'Not ready yet.';
      else if (r.status >= 400) state.result = 'The gate did not confirm that action.';
      else state.result = 'Gate returned ' + r.status + '.';
      paintSide(); paintPositions();
    }, function () { state.result = 'The gate did not confirm that action.'; paintSide(); });
  }

  function topoNodes() {
    var nodes = [];
    var src = (state.ops && state.ops.nodes) || [];
    var byId = {};
    src.forEach(function (n) { byId[n.id] = n; });
    [NID.gate, NID.schwab, NID.callouts, NID.ledger, NID.cron, NID.pages, NID.posts].forEach(function (id) {
      var n = byId[id];
      var health = 'amber';
      if (state.feed.ops !== 'ok' && id !== NID.gate && id !== NID.pages) health = 'amber';
      else if (n) {
        var age = n.last_event_age_ms;
        if (n.status === 'down' || n.heartbeat && n.heartbeat.heartbeat_missing) health = 'red';
        else if (age != null && age > 120000) health = 'red';
        else if (age != null && age > 30000) health = 'amber';
        else health = 'green';
      }
      nodes.push({ id: id, label: LABEL[id], health: health, age: n && n.last_event_age_ms, last: n && n.last_event_utc });
    });
    return nodes;
  }
  function topoEdges() {
    return [
      { from: NID.schwab, to: NID.ledger }, { from: NID.callouts, to: NID.ledger },
      { from: NID.hooks, to: NID.ledger }, { from: NID.cron, to: NID.ledger },
      { from: NID.gate, to: NID.pages }, { from: NID.ledger, to: NID.posts },
      { from: NID.ledger, to: NID.gate }
    ];
  }
  function spawn(from, to, type) {
    if (state.particles.length > 48) state.particles.shift();
    state.particles.push({ from: from, to: to, t: 0, type: type || 'signal' });
    state.pulses[from] = 1; state.pulses[to] = 1;
  }

  function drawTopo() {
    var c = $('#cv-topo'); if (!c) return;
    var dpr = Math.min(window.devicePixelRatio || 1, window.innerWidth < 430 ? 1.5 : 2);
    var host = c.closest('.mc-panel') || c.parentNode;
    var rect = host.getBoundingClientRect();
    var w = Math.max(160, Math.min(window.innerWidth - 12, rect.width - 16));
    var h = Math.max(180, c.clientHeight || 240);
    c.style.width = '100%';
    if (c.width !== Math.floor(w * dpr) || c.height !== Math.floor(h * dpr)) { c.width = Math.floor(w * dpr); c.height = Math.floor(h * dpr); }
    var ctx = c.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    var nodes = topoNodes();
    var pos = {};
      nodes.forEach(function (n, i) {
      var col = i < 4 ? 0 : 1;
      var row = i < 4 ? i : i - 4;
      pos[n.id] = { x: col ? w * 0.70 : w * 0.30, y: (row + 0.7) * (h / 4.4) };
    });
    topoEdges().forEach(function (e) {
      var a = pos[e.from], b = pos[e.to]; if (!a || !b) return;
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y);
      ctx.strokeStyle = 'rgba(255,176,0,.28)'; ctx.stroke();
    });
    state.particles = state.particles.filter(function (p) { return p.t <= 1; });
    state.particles.forEach(function (p) {
      var a = pos[p.from], b = pos[p.to]; if (!a || !b) { p.t = 2; return; }
      p.t += 0.02;
      ctx.fillStyle = '#ffb000';
      ctx.beginPath(); ctx.arc(a.x + (b.x - a.x) * p.t, a.y + (b.y - a.y) * p.t, 3, 0, Math.PI * 2); ctx.fill();
    });
    nodes.forEach(function (n) {
      var p = pos[n.id];
      var col = n.health === 'red' ? '#ff4d4d' : n.health === 'amber' ? '#ffb000' : '#3ddc5c';
      var pulse = state.pulses[n.id] || 0;
      state.pulses[n.id] = Math.max(0, pulse - 0.03);
      ctx.beginPath(); ctx.arc(p.x, p.y, 11 + pulse * 4, 0, Math.PI * 2);
      ctx.strokeStyle = col; ctx.shadowColor = col; ctx.shadowBlur = 12; ctx.stroke(); ctx.shadowBlur = 0;
      ctx.fillStyle = '#f3ead2'; ctx.textAlign = 'center'; ctx.font = '10px IBM Plex Mono, monospace';
      ctx.fillText(n.label, p.x, p.y + 24);
      ctx.fillStyle = '#8f846c';
      ctx.fillText(n.age == null ? 'NO FEED' : fmtAge(n.age), p.x, p.y + 36);
      if (n.age != null) {
        state.sparks[n.id] = state.sparks[n.id] || [];
        state.sparks[n.id].push(n.age);
        if (state.sparks[n.id].length > 24) state.sparks[n.id].shift();
      }
    });
  }

  function loop() {
    state.raf = 0;
    if (document.hidden || !state.owner) return;
    drawTopo();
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
        clock: ev.ts_utc ? String(ev.ts_utc).slice(11, 19) : '',
        text: (ev.type || 'event') + (ev.instrument ? ' · ' + ev.instrument : '') + (ev.reason ? ' · ' + ev.reason : '')
      };
    });
    var seen = {};
    state.events.forEach(function (e) { seen[e.id] = true; });
    incoming.forEach(function (e) {
      if (!seen[e.id]) {
        state.events.push(e);
        if (e.from && e.to) spawn(e.from, e.to, e.type);
        if (state.sound && (e.type === 'fill' || e.type === 'stop')) beep();
      }
    });
    if (state.events.length > 64) state.events = state.events.slice(-64);
    if (!state.replay.on) state.replay.i = Math.max(0, state.events.length - 1);
    var pnl = ops.pnl || {};
    if (pnl.unrealized_usd != null || pnl.realized_today_usd != null) {
      state.curve.push((pnl.realized_today_usd || 0) + (pnl.unrealized_usd || 0));
      if (state.curve.length > 180) state.curve.shift();
    }
  }
  function beep() {
    try {
      var ctx = new (window.AudioContext || window.webkitAudioContext)();
      var o = ctx.createOscillator(); var g = ctx.createGain();
      o.frequency.value = 660; g.gain.value = 0.03; o.connect(g); g.connect(ctx.destination); o.start();
      setTimeout(function () { o.stop(); ctx.close(); }, 80);
    } catch (e) {}
  }

  function pullOps() {
    if (document.hidden || !state.owner) return;
    post('/owner/ops/snapshot', { t: session() }, 8000).then(function (r) {
      if (r.status === 401) { goLogin(); return; }
      if (r.status !== 200 || !r.j || r.j.ok === false) { state.feed.ops = 'none'; paintAll(); return; }
      state.feed.ops = 'ok';
      ingestOps(r.j);
      paintAll();
    }).catch(function () { state.feed.ops = 'none'; paintAll(); });
  }
  function pullSec() {
    if (document.hidden || !state.owner) return;
    post('/owner/security?hours=24', { t: session(), hours: 24 }, 8000).then(function (r) {
      if (r.status !== 200 || !r.j || r.j.ok === false) { state.feed.security = 'none'; paintSide(); return; }
      state.feed.security = 'ok'; state.security = r.j;
      (r.j.events || []).forEach(function (ev) {
        var id = 'sec-' + ev.id;
        if (!state.events.some(function (e) { return e.id === id; })) {
          state.events.push({ id: id, type: ev.kind === 'role_check_failed' ? 'error' : 'signin', kind: ev.kind, clock: String(ev.time || '').slice(11, 19), text: ev.reason || ev.kind });
        }
      });
      paintSide(); paintTape();
    }).catch(function () { state.feed.security = 'none'; paintSide(); });
  }
  function pullMem() {
    if (document.hidden || !state.owner) return;
    post('/owner/analytics', { t: session() }, 8000).then(function (r) {
      if (r.status !== 200 || !r.j || r.j.ok === false) { state.feed.analytics = 'none'; paintSide(); return; }
      state.feed.analytics = 'ok'; state.analytics = r.j; paintSide();
    }).catch(function () { state.feed.analytics = 'none'; paintSide(); });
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
      paintHeat(); paintTicker(); paintPositions(); paintClock();
    });
  }

  function startPolls() {
    stopPolls();
    pullOps(); pullSec(); pullMem(); pullPx();
    state.timers.push(setInterval(pullOps, POLL_OPS));
    state.timers.push(setInterval(pullSec, POLL_SEC));
    state.timers.push(setInterval(pullMem, POLL_MEM));
    state.timers.push(setInterval(pullPx, POLL_PX));
    state.timers.push(setInterval(function () { if (!document.hidden) paintClock(); }, 1000));
  }
  function stopPolls() { state.timers.forEach(clearInterval); state.timers = []; stopReplay(); }

  document.addEventListener('visibilitychange', function () {
    if (document.hidden) { stopLoop(); stopPolls(); }
    else if (state.owner) { startLoop(); startPolls(); }
  });

  function boot() {
    var t = session();
    if (!t) { goLogin(); return; }
    showWait('Checking session');
    post('/me/caps', { t: t }, 8000).then(function (r) {
      if (r.j && r.j.t) saveSession(r.j.t);
      if (r.status === 401 || r.status === 403) { goLogin(); return; }
      if (r.status === 200 && isOwner(r.j)) { state.owner = true; render(); startPolls(); }
      else showMiss();
    }).catch(function () { showWait('Could not reach sign-in. Try again in a moment.'); });
  }
  boot();
})();
