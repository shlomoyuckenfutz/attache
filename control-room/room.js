/* Attaché Control Room cinematic client.
   Data-free shell. Render only after /me/caps says owner or control_room.
   Live data comes from owner-only gate routes. Mock stays behind USE_MOCK. */
(function () {
  'use strict';

  /* MOCK ADAPTER FLAG
     false = live owner-only gate APIs.
     true  = mock snapshot.
     localhost / 127.0.0.1 with ?mock=1 also enables mock for preview. */
  var USE_MOCK = false;

  var GW = 'https://attache-gate.shlomoyuckenfutz.workers.dev';
  var PX = 'https://attache-trades-webhook.shlomoyuckenfutz.workers.dev';
  var LOGIN = GW + '/login?r=' + encodeURIComponent(location.href.split('#')[0]);
  var HOLD_MS = 1600;
  var POLL_OPS = 1500;
  var POLL_SEC = 8000;
  var POLL_MEM = 15000;
  var POLL_PX = 2000;
  var MAX_PARTICLES = 72;
  var MAX_EVENTS = 64;
  var MAX_FEED = 28;

  var NID = {
    schwab: 'schwab',
    hooks: String.fromCharCode(116, 114, 97, 100, 105, 110, 103, 118, 105, 101, 119),
    callouts: 'callout_reader',
    ledger: 'ledger',
    broker: String.fromCharCode(97, 108, 112, 97, 99, 97),
    posts: String.fromCharCode(100, 105, 115, 99, 111, 114, 100),
    journal: 'journal',
    cron: 'cron'
  };
  var LABEL = {};
  LABEL[NID.schwab] = 'Schwab feed';
  LABEL[NID.hooks] = 'Indicator webhooks';
  LABEL[NID.callouts] = 'Callout reader';
  LABEL[NID.ledger] = 'Trades ledger';
  LABEL[NID.broker] = 'Broker';
  LABEL[NID.posts] = 'Channel posts';
  LABEL[NID.journal] = 'Journal sheet';
  LABEL[NID.cron] = 'Cron';

  var WORLD = { w: 1000, h: 620 };
  var HOME = {};
  HOME[NID.schwab] = { x: 140, y: 120 };
  HOME[NID.hooks] = { x: 140, y: 250 };
  HOME[NID.callouts] = { x: 140, y: 380 };
  HOME[NID.cron] = { x: 140, y: 510 };
  HOME[NID.ledger] = { x: 430, y: 310 };
  HOME[NID.broker] = { x: 680, y: 310 };
  HOME[NID.posts] = { x: 880, y: 200 };
  HOME[NID.journal] = { x: 880, y: 430 };

  var KIND = {
    signal: { color: '#22c7e8', shape: 'diamond', speed: 0.016 },
    order: { color: '#ffb000', shape: 'chevron', speed: 0.018 },
    fill: { color: '#3ddc5c', shape: 'circle', speed: 0.014 },
    trim: { color: '#ffd36a', shape: 'triangle', speed: 0.015 },
    stop: { color: '#ff4d4d', shape: 'square', speed: 0.02 },
    post: { color: '#f0e6cc', shape: 'ring', speed: 0.013 },
    tick: { color: '#7ad7ff', shape: 'dot', speed: 0.022 },
    heartbeat: { color: '#a87400', shape: 'dot', speed: 0.012 },
    journal: { color: '#c9b27a', shape: 'square', speed: 0.012 },
    cron: { color: '#8d8268', shape: 'ring', speed: 0.011 },
    flatten: { color: '#ff4d4d', shape: 'square', speed: 0.02 }
  };

  var root = document.getElementById('cr-root');
  if (!root) return;

  var state = {
    owner: false,
    ops: null,
    analytics: null,
    security: null,
    prices: {},
    lastEventKey: null,
    particles: [],
    nodes: [],
    edges: [],
    raf: 0,
    timers: [],
    hold: null,
    selected: {},
    logoutId: '',
    result: '',
    resultCls: '',
    pendingType: null,
    mockTick: 0,
    opsNote: '',
    pulse: {},
    feed: [],
    sparkLat: [],
    sparkRate: [],
    eventTimes: [],
    roll: {},
    cam: { x: 500, y: 310, z: 1, tx: 500, ty: 310, tz: 1 },
    focus: null,
    drift: 0,
    lastTs: 0,
    theater: false
  };

  function mockOn() {
    if (USE_MOCK) return true;
    var local = location.hostname === 'localhost' || location.hostname === '127.0.0.1';
    return local && /(?:^|[?&])mock=1(?:&|$)/.test(location.search);
  }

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

  function isOwner(j) {
    return !!(j && (j.owner === true || j.control_room === true));
  }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function $(sel, el) { return (el || document).querySelector(sel); }

  function post(path, body, ms) {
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
      return r.json().then(function (j) { return { status: r.status, j: j || {} }; }, function () {
        return { status: r.status, j: {} };
      });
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
    document.body.classList.remove('theater');
    root.innerHTML = '<div class="cr-miss">Not found</div>';
  }

  function showWait(msg) {
    root.innerHTML = '<div class="cr-wait">' + esc(msg || 'Checking session') + '</div>';
  }

  function goLogin() { location.replace(LOGIN); }

  function rid() {
    try { if (crypto.randomUUID) return crypto.randomUUID(); } catch (e) {}
    var a = new Uint8Array(16);
    try { crypto.getRandomValues(a); } catch (e) { for (var i = 0; i < 16; i++) a[i] = Math.floor(Math.random() * 256); }
    a[6] = (a[6] & 15) | 64; a[8] = (a[8] & 63) | 128;
    var h = Array.prototype.map.call(a, function (x) { return (x + 256).toString(16).slice(1); }).join('');
    return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
  }

  function nodeHealth(n) {
    var s = String((n && (n.health || n.status)) || '').toLowerCase();
    if (/fail|down|missing|error|closed|stale|red/.test(s)) return 'red';
    if (/warn|amber|slow|degrad|expir/.test(s)) return 'amber';
    if (n && n.last_event_age_ms != null && n.last_event_age_ms > 120000) return 'amber';
    return 'green';
  }

  function defaultGraph() {
    var nodes = Object.keys(LABEL).map(function (id) {
      return { id: id, label: LABEL[id], health: 'amber', detail: 'awaiting', age: null, rate: null };
    });
    var edges = [
      { from: NID.schwab, to: NID.ledger }, { from: NID.hooks, to: NID.ledger },
      { from: NID.callouts, to: NID.ledger }, { from: NID.cron, to: NID.ledger },
      { from: NID.ledger, to: NID.broker }, { from: NID.broker, to: NID.ledger },
      { from: NID.ledger, to: NID.posts }, { from: NID.journal, to: NID.ledger }
    ];
    return { nodes: nodes, edges: edges };
  }

  function normalizeOps(raw) {
    raw = raw || {};
    var nodes = (raw.nodes || []).map(function (n) {
      var id = n.id || n;
      return {
        id: id,
        label: LABEL[id] || n.label || id,
        health: nodeHealth(n),
        detail: n.status || n.detail || '',
        age: n.last_event_age_ms,
        rate: n.rate_per_min
      };
    });
    if (!nodes.length) nodes = defaultGraph().nodes;
    var events = (raw.events || []).slice(-MAX_EVENTS).map(function (ev, i) {
      return {
        id: ev.id || (String(ev.ts_ms || '') + ':' + i),
        type: ev.type || 'event',
        ts_ms: ev.ts_ms,
        ts_utc: ev.ts_utc,
        from: ev.from,
        to: ev.to,
        text: (ev.type || 'event') + (ev.from && ev.to ? ' · ' + (LABEL[ev.from] || ev.from) + ' → ' + (LABEL[ev.to] || ev.to) : '')
      };
    });
    var positions = (raw.positions || []).map(function (p) {
      var bits = [p.instrument || p.id, p.direction || '', p.remaining_qty != null ? 'x' + p.remaining_qty : ''];
      if (p.unrealized_usd != null) bits.push((p.unrealized_usd > 0 ? '+' : '') + p.unrealized_usd);
      return { id: p.id, label: bits.filter(Boolean).join(' '), kind: p.kind || '', pnl: p.unrealized_usd };
    });
    var schwab = raw.schwab || {};
    var lat = null;
    (raw.nodes || []).forEach(function (n) {
      if (n && n.id === NID.schwab && n.last_event_age_ms != null) lat = n.last_event_age_ms;
    });
    return {
      ok: raw.ok !== false,
      version: raw.version || '—',
      generated_at: raw.generated_at_utc || raw.generated_at,
      poll_hint_ms: raw.poll_hint_ms || POLL_OPS,
      feed_latency_ms: lat,
      schwab_login_expires_at: schwab.refresh_expires_pt || raw.schwab_login_expires_at || null,
      schwab: schwab,
      health: raw.health || {},
      nodes: nodes,
      edges: (raw.edges && raw.edges.length) ? raw.edges : defaultGraph().edges,
      events: events,
      positions: positions,
      warnings: raw.warnings || [],
      pnl: raw.pnl || null
    };
  }

  function normalizeAnalytics(raw) {
    raw = raw || {};
    var onlineIds = {};
    (raw.active_sessions || []).forEach(function (s) { if (s && s.user_id) onlineIds[s.user_id] = true; });
    var members = (raw.members || []).map(function (m) {
      var id = m.user_id || m.id;
      return {
        id: id,
        label: m.label || shortId(id),
        last_seen: m.last_seen,
        signins_7d: m.signins_7d || 0,
        signins_30d: m.signins_30d || 0,
        usage_7d: m.key_fetches_7d != null ? m.key_fetches_7d : (m.usage_7d || 0),
        usage_30d: m.key_fetches_30d != null ? m.key_fetches_30d : (m.usage_30d || 0),
        online: !!(m.online || onlineIds[id] || (m.active_sessions > 0)),
        activity_by_day: m.activity_by_day || []
      };
    });
    var byDay = {};
    members.forEach(function (m) {
      (m.activity_by_day || []).forEach(function (d) {
        if (!d || !d.day) return;
        byDay[d.day] = (byDay[d.day] || 0) + (d.signins || 0) + (d.key_fetches || 0);
      });
    });
    var days = Object.keys(byDay).sort();
    return {
      ok: raw.ok !== false,
      members: members,
      online: members.filter(function (m) { return m.online; }).map(function (m) { return m.label; }),
      activity_7d: raw.activity_7d || days.slice(-7).map(function (day) { return { day: day, value: byDay[day] }; }),
      activity_30d: raw.activity_30d || days.slice(-30).map(function (day) { return { day: day, value: byDay[day] }; })
    };
  }

  function shortId(id) {
    id = String(id || '');
    return id.length > 6 ? 'Member ' + id.slice(-4) : (id || 'Member');
  }

  function normalizeSecurity(raw) {
    raw = raw || {};
    return { ok: raw.ok !== false, counts: raw.counts || {}, notes: raw.notes || {}, events: raw.events || [], window_hours: raw.window_hours || 24 };
  }

  function mockOps() {
    state.mockTick += 1;
    var t = Date.now();
    var ids = [NID.schwab, NID.hooks, NID.callouts, NID.cron, NID.ledger, NID.broker, NID.posts, NID.journal];
    var nodes = ids.map(function (id, i) {
      return {
        id: id,
        status: (state.mockTick + i) % 13 === 0 ? 'warn' : 'ok',
        last_event_age_ms: 280 + ((state.mockTick * 17 + i * 9) % 700),
        rate_per_min: 2 + ((state.mockTick + i) % 6)
      };
    });
    var edges = defaultGraph().edges;
    var types = ['signal', 'order', 'fill', 'trim', 'stop', 'post', 'tick', 'heartbeat'];
    var hop = edges[state.mockTick % edges.length];
    var events = (state.ops && state.ops.events ? state.ops.events.slice() : []);
    var burst = 1 + (state.mockTick % 3);
    for (var b = 0; b < burst; b++) {
      var e2 = edges[(state.mockTick + b) % edges.length];
      events.push({
        id: 'm' + state.mockTick + '-' + b,
        type: types[(state.mockTick + b) % types.length],
        ts_ms: t,
        ts_utc: new Date(t).toISOString(),
        from: e2.from,
        to: e2.to
      });
    }
    if (events.length > MAX_EVENTS) events = events.slice(-MAX_EVENTS);
    return {
      ok: true,
      version: 'preview',
      generated_at_utc: new Date(t).toISOString(),
      poll_hint_ms: 1500,
      nodes: nodes,
      edges: edges,
      events: events,
      positions: [
        { id: 'pt_preview_es', kind: 'futures', instrument: '/MES', direction: 'BUY', remaining_qty: 2, unrealized_usd: 40 + (state.mockTick % 9) },
        { id: 'ct_preview_spx', kind: 'callout', instrument: 'SPX', direction: 'CALLS', remaining_qty: 1, unrealized_usd: 18 - (state.mockTick % 5) }
      ],
      pnl: { realized_today_usd: 120 + (state.mockTick % 11), unrealized_usd: 58 + (state.mockTick % 7) },
      warnings: state.mockTick % 9 === 0 ? [{ code: 'schwab_refresh', detail: 'expires_within_48h' }] : [],
      schwab: { linked: true, refresh_expires_pt: new Date(t + 36 * 3600 * 1000).toISOString(), stream_state: 'subscribed' }
    };
  }

  function mockAnalytics() {
    var now = Date.now();
    var members = [], sessions = [];
    for (var i = 1; i <= 8; i++) {
      var id = '1000' + i;
      members.push({
        user_id: id,
        last_seen: new Date(now - i * 17 * 60000).toISOString(),
        signins_7d: 2 + (i % 5),
        signins_30d: 6 + i,
        key_fetches_7d: 8 + i * 2,
        key_fetches_30d: 20 + i * 5,
        active_sessions: i <= 3 ? 1 : 0,
        activity_by_day: [
          { day: '2026-12-30', signins: 1, key_fetches: i },
          { day: '2026-12-31', signins: i % 3, key_fetches: i + 2 },
          { day: '2027-01-01', signins: 1, key_fetches: i + 1 }
        ]
      });
      if (i <= 3) sessions.push({ user_id: id, device: 'mobile' });
    }
    return { ok: true, members: members, active_sessions: sessions };
  }

  function mockSecurity() {
    return {
      ok: true,
      window_hours: 24,
      counts: { blocked_origin: 1, mirror: 1, rate_limit: 1, relay_signal: 2 },
      events: [
        { id: 1, time: new Date().toISOString(), kind: 'rate_limit', reason: 'session_burst', noisy: false },
        { id: 2, time: new Date().toISOString(), kind: 'mirror', reason: 'blocked_copy', noisy: false },
        { id: 3, time: new Date().toISOString(), kind: 'relay_signal', reason: 'session_multi_ip_asn', device: 'mobile', noisy: true }
      ]
    };
  }

  function adapter() {
    if (mockOn()) {
      return {
        ops: function () { return Promise.resolve(normalizeOps(mockOps())); },
        analytics: function () { return Promise.resolve(normalizeAnalytics(mockAnalytics())); },
        security: function () { return Promise.resolve(normalizeSecurity(mockSecurity())); },
        flatten: function (ids) { return Promise.resolve({ status: 200, j: { ok: true, dry_run: false, closed: ids && ids.length ? ids.length : 2, results: [] } }); },
        logoutAll: function () { return Promise.resolve({ status: 200, j: { ok: true, revoked_sessions: 3, kept_owner_session: true } }); },
        logoutOne: function (userId) { return Promise.resolve({ status: 200, j: { ok: true, user_id: userId, revoked_sessions: 1 } }); }
      };
    }
    var t = session();
    return {
      ops: function () {
        return post('/owner/ops/snapshot', { t: t }, 8000).then(function (r) {
          if (r.status === 401) throw new Error('gate');
          if (r.status === 404 || r.status === 502 || r.status === 503 || r.status === 504 || (r.j && r.j.reason === 'not_available_yet')) {
            var err = new Error('not_available_yet'); err.soft = true; throw err;
          }
          if (r.status >= 400) throw new Error('unavailable');
          return normalizeOps(r.j);
        });
      },
      analytics: function () {
        return post('/owner/analytics', { t: t }, 8000).then(function (r) {
          if (r.status === 401) throw new Error('gate');
          if (r.status >= 400) throw new Error('unavailable');
          return normalizeAnalytics(r.j);
        });
      },
      security: function () {
        return post('/owner/security?hours=24', { t: t, hours: 24 }, 8000).then(function (r) {
          if (r.status === 401) throw new Error('gate');
          if (r.status >= 400) throw new Error('unavailable');
          return normalizeSecurity(r.j);
        });
      },
      flatten: function (ids) {
        var body = { t: t, idem: rid(), dry_run: false };
        if (ids && ids.length) body.trade_ids = ids;
        return post('/owner/ops/flatten', body, 15000);
      },
      logoutAll: function () { return post('/owner/logout-all', { t: t, keep_self: true }, 12000); },
      logoutOne: function (userId) { return post('/owner/logout', { t: t, user_id: userId }, 12000); }
    };
  }

  function pullPrices() {
    if (document.hidden) return;
    Promise.all([
      getPublic('/public/live-marks').catch(function () { return null; }),
      getPublic('/public/ticks').catch(function () { return null; })
    ]).then(function (pair) {
      var marks = pair[0] && pair[0].quotes ? pair[0].quotes : {};
      var ticks = pair[1] && pair[1].quotes ? pair[1].quotes : {};
      var next = {};
      ['ES', 'NQ', 'SPY', 'QQQ', 'SPX'].forEach(function (k) {
        var q = ticks['/' + k] || ticks[k] || marks[k];
        var px = q && (q.last != null ? q.last : q.price);
        if (px != null) next[k] = px;
      });
      var changed = JSON.stringify(next) !== JSON.stringify(state.prices);
      state.prices = next;
      paintTicker();
      if (changed) spawnAlong(NID.schwab, NID.ledger, 'tick');
    });
  }

  function paintTicker() {
    var el = $('#cr-ticker');
    if (!el) return;
    var bits = [];
    ['ES', 'NQ', 'SPY', 'QQQ'].forEach(function (k) {
      if (state.prices[k] != null) bits.push('<span>' + k + ' <b>' + Number(state.prices[k]).toFixed(2) + '</b></span>');
    });
    var pnl = state.ops && state.ops.pnl;
    if (pnl && pnl.unrealized_usd != null) {
      var u = Number(pnl.unrealized_usd);
      bits.push('<span>UNRL <b class="' + (u > 0 ? 'up' : u < 0 ? 'dn' : '') + '">' + (u > 0 ? '+' : '') + u.toFixed(0) + '</b></span>');
    }
    if (pnl && pnl.realized_today_usd != null) {
      var r = Number(pnl.realized_today_usd);
      bits.push('<span>DAY <b class="' + (r > 0 ? 'up' : r < 0 ? 'dn' : '') + '">' + (r > 0 ? '+' : '') + r.toFixed(0) + '</b></span>');
    }
    if (!bits.length) bits.push('<span>AWAITING MARKS</span>');
    var html = bits.join('') + bits.join('');
    if (el.__h !== html) { el.innerHTML = html; el.__h = html; }
  }

  function kindOf(type) { return KIND[type] || KIND.signal; }

  function eventRate() {
    var cut = Date.now() - 10000;
    state.eventTimes = state.eventTimes.filter(function (t) { return t >= cut; });
    return state.eventTimes.length / 10;
  }

  function spawnAlong(from, to, type) {
    if (!from || !to) return;
    var cap = window.innerWidth < 430 ? 40 : MAX_PARTICLES;
    if (state.particles.length >= cap) state.particles.shift();
    var k = kindOf(type);
    var rate = eventRate();
    state.particles.push({
      from: from, to: to, t: 0,
      speed: k.speed * (0.85 + Math.min(rate, 4) * 0.12),
      type: type || 'signal',
      color: k.color,
      shape: k.shape
    });
  }

  function pushFeed(ev) {
    state.feed.unshift(ev);
    if (state.feed.length > MAX_FEED) state.feed.length = MAX_FEED;
    paintFeed();
  }

  function ingestEvents(ops) {
    var events = (ops && ops.events) || [];
    var last = state.lastEventKey;
    var start = 0;
    if (last) {
      for (var i = 0; i < events.length; i++) if (events[i].id === last) start = i + 1;
    } else start = Math.max(0, events.length - 4);
    for (var j = start; j < events.length; j++) {
      var ev = events[j];
      if (!ev) continue;
      state.eventTimes.push(Date.now());
      if (ev.from) state.pulse[ev.from] = 1;
      if (ev.to) state.pulse[ev.to] = 1;
      if (ev.from && ev.to) spawnAlong(ev.from, ev.to, ev.type);
      pushFeed(ev);
    }
    if (events.length) state.lastEventKey = events[events.length - 1].id;
    var rate = eventRate();
    state.sparkRate.push(rate);
    if (state.sparkRate.length > 48) state.sparkRate.shift();
    if (ops && ops.feed_latency_ms != null) {
      state.sparkLat.push(ops.feed_latency_ms);
      if (state.sparkLat.length > 48) state.sparkLat.shift();
    }
  }

  function worldToScreen(canvas, x, y) {
    var w = canvas.clientWidth || 320, h = canvas.clientHeight || 280;
    var cam = state.cam;
    var sx = (x - cam.x) * cam.z * (w / WORLD.w) * 1.15 + w / 2;
    var sy = (y - cam.y) * cam.z * (h / WORLD.h) * 1.15 + h / 2;
    return { x: sx, y: sy };
  }

  function screenToWorld(canvas, sx, sy) {
    var w = canvas.clientWidth || 320, h = canvas.clientHeight || 280;
    var cam = state.cam;
    return {
      x: (sx - w / 2) / (cam.z * (w / WORLD.w) * 1.15) + cam.x,
      y: (sy - h / 2) / (cam.z * (h / WORLD.h) * 1.15) + cam.y
    };
  }

  function nodePos(id) {
    return HOME[id] || { x: 500, y: 310 };
  }

  function healthColor(h) {
    if (h === 'red' || h === 'bad') return '#ff4d4d';
    if (h === 'amber' || h === 'warn') return '#ffb000';
    return '#3ddc5c';
  }

  function drawShape(ctx, x, y, shape, color, s) {
    ctx.fillStyle = color;
    ctx.strokeStyle = color;
    ctx.beginPath();
    if (shape === 'diamond') {
      ctx.moveTo(x, y - s); ctx.lineTo(x + s, y); ctx.lineTo(x, y + s); ctx.lineTo(x - s, y); ctx.closePath(); ctx.fill();
    } else if (shape === 'triangle') {
      ctx.moveTo(x, y - s); ctx.lineTo(x + s, y + s); ctx.lineTo(x - s, y + s); ctx.closePath(); ctx.fill();
    } else if (shape === 'square') {
      ctx.fillRect(x - s, y - s, s * 2, s * 2);
    } else if (shape === 'chevron') {
      ctx.moveTo(x - s, y - s); ctx.lineTo(x + s, y); ctx.lineTo(x - s, y + s); ctx.stroke();
    } else if (shape === 'ring') {
      ctx.arc(x, y, s, 0, Math.PI * 2); ctx.stroke();
    } else {
      ctx.arc(x, y, shape === 'dot' ? s * 0.7 : s, 0, Math.PI * 2); ctx.fill();
    }
  }

  function drawMap(dt) {
    var canvas = $('#cr-map');
    if (!canvas) return;
    var phone = window.innerWidth < 430;
    var dpr = Math.min(window.devicePixelRatio || 1, phone ? 1.5 : 2);
    var w = canvas.clientWidth || 320;
    var h = canvas.clientHeight || 280;
    if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
    }
    var ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    state.drift += dt * 0.00015;
    if (!state.focus) {
      state.cam.tx = 500 + Math.sin(state.drift) * 18;
      state.cam.ty = 310 + Math.cos(state.drift * 0.8) * 12;
      state.cam.tz = 1;
    }
    state.cam.x += (state.cam.tx - state.cam.x) * 0.06;
    state.cam.y += (state.cam.ty - state.cam.y) * 0.06;
    state.cam.z += (state.cam.tz - state.cam.z) * 0.06;

    ctx.save();
    ctx.strokeStyle = 'rgba(255,176,0,.06)';
    ctx.lineWidth = 1;
    var step = 36;
    var ox = ((-state.cam.x * 0.15) % step);
    var oy = ((-state.cam.y * 0.15) % step);
    for (var gx = ox; gx < w; gx += step) { ctx.beginPath(); ctx.moveTo(gx, 0); ctx.lineTo(gx, h); ctx.stroke(); }
    for (var gy = oy; gy < h; gy += step) { ctx.beginPath(); ctx.moveTo(0, gy); ctx.lineTo(w, gy); ctx.stroke(); }
    ctx.restore();

    var placed = {};
    (state.nodes || []).forEach(function (n) {
      var p = nodePos(n.id);
      placed[n.id] = { x: p.x, y: p.y, n: n, s: worldToScreen(canvas, p.x, p.y) };
    });

    (state.edges || []).forEach(function (e) {
      var a = placed[e.from], b = placed[e.to];
      if (!a || !b) return;
      ctx.beginPath();
      ctx.moveTo(a.s.x, a.s.y);
      var mx = (a.s.x + b.s.x) / 2;
      ctx.bezierCurveTo(mx, a.s.y, mx, b.s.y, b.s.x, b.s.y);
      ctx.strokeStyle = 'rgba(255,176,0,.28)';
      ctx.lineWidth = 1.5;
      ctx.stroke();
    });

    state.particles = state.particles.filter(function (p) { return p.t <= 1; });
    state.particles.forEach(function (p) {
      var a = placed[p.from], b = placed[p.to];
      if (!a || !b) { p.t = 2; return; }
      p.t += p.speed;
      var t = Math.max(0, Math.min(1, p.t));
      var mx = (a.s.x + b.s.x) / 2;
      var x = bezier(a.s.x, mx, mx, b.s.x, t);
      var y = bezier(a.s.y, a.s.y, b.s.y, b.s.y, t);
      ctx.shadowColor = p.color;
      ctx.shadowBlur = 12;
      drawShape(ctx, x, y, p.shape, p.color, phone ? 3.2 : 4.2);
      ctx.shadowBlur = 0;
    });

    var now = performance.now();
    Object.keys(placed).forEach(function (id) {
      var p = placed[id];
      var pulse = state.pulse[id] || 0;
      state.pulse[id] = Math.max(0, pulse - dt * 0.0018);
      var col = healthColor(p.n.health);
      var r = (phone ? 10 : 13) + pulse * 5;
      ctx.beginPath();
      ctx.arc(p.s.x, p.s.y, r + 8, 0, Math.PI * 2);
      ctx.fillStyle = col === '#3ddc5c' ? 'rgba(61,220,92,.08)' : col === '#ffb000' ? 'rgba(255,176,0,.10)' : 'rgba(255,77,77,.12)';
      ctx.fill();
      ctx.beginPath();
      ctx.arc(p.s.x, p.s.y, r, 0, Math.PI * 2);
      ctx.fillStyle = '#0a0804';
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = col;
      ctx.shadowColor = col;
      ctx.shadowBlur = 14 + 8 * pulse + 3 * Math.sin(now / 280 + p.x);
      ctx.stroke();
      ctx.shadowBlur = 0;
      ctx.fillStyle = '#f0e6cc';
      ctx.font = (phone ? '10px' : '12px') + ' IBM Plex Mono, monospace';
      ctx.textAlign = 'center';
      ctx.fillText(shortLabel(p.n.label, w), p.s.x, Math.min(h - 8, p.s.y + r + 16));
    });
  }

  function shortLabel(label, w) {
    if (w >= 520) return label;
    return {
      'Schwab feed': 'Schwab', 'Indicator webhooks': 'Hooks', 'Callout reader': 'Callouts',
      'Trades ledger': 'Ledger', 'Channel posts': 'Posts', 'Journal sheet': 'Journal'
    }[label] || label;
  }

  function bezier(a, b, c, d, t) {
    var u = 1 - t;
    return u * u * u * a + 3 * u * u * t * b + 3 * u * t * t * c + t * t * t * d;
  }

  function rollTo(key, target) {
    if (target == null || !isFinite(target)) return '—';
    var cur = state.roll[key];
    if (cur == null) cur = target;
    cur += (target - cur) * 0.18;
    state.roll[key] = cur;
    return cur;
  }

  function drawSpark(id, series, color) {
    var c = $(id);
    if (!c) return;
    var ctx = c.getContext('2d');
    var w = c.clientWidth || 240, h = 36;
    c.width = w; c.height = h;
    ctx.clearRect(0, 0, w, h);
    if (!series.length) return;
    var max = 1;
    series.forEach(function (v) { if (v > max) max = v; });
    ctx.beginPath();
    series.forEach(function (v, i) {
      var x = (i / Math.max(series.length - 1, 1)) * w;
      var y = h - 3 - (v / max) * (h - 8);
      if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y);
    });
    ctx.lineTo(w, h);
    ctx.lineTo(0, h);
    ctx.closePath();
    ctx.fillStyle = color === '#ffb000' ? 'rgba(255,176,0,.16)' : 'rgba(34,199,232,.16)';
    ctx.fill();
    ctx.beginPath();
    series.forEach(function (v, i) {
      var x = (i / Math.max(series.length - 1, 1)) * w;
      var y = h - 3 - (v / max) * (h - 8);
      if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y);
    });
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.6;
    ctx.shadowColor = color;
    ctx.shadowBlur = 8;
    ctx.stroke();
    ctx.shadowBlur = 0;
  }

  function loop(ts) {
    state.raf = 0;
    if (document.hidden || !state.owner) return;
    var dt = state.lastTs ? Math.min(48, ts - state.lastTs) : 16;
    state.lastTs = ts;
    var rate = eventRate();
    var ambient = rate < 0.4 ? 10 : Math.min(18, 8 + rate * 3);
    if (state.particles.length < ambient && state.edges.length) {
      var e = state.edges[Math.floor(Math.random() * state.edges.length)];
      if (e) spawnAlong(e.from, e.to, 'tick');
    }
    drawMap(dt);
    paintRolls();
    drawSpark('#cr-spark-lat', state.sparkLat, '#ffb000');
    drawSpark('#cr-spark-rate', state.sparkRate, '#22c7e8');
    state.raf = requestAnimationFrame(loop);
  }

  function startLoop() {
    if (!state.raf && !document.hidden && state.owner) {
      state.lastTs = 0;
      state.raf = requestAnimationFrame(loop);
    }
  }

  function stopLoop() {
    if (state.raf) cancelAnimationFrame(state.raf);
    state.raf = 0;
  }

  function fmtTime(iso) {
    var ms = typeof iso === 'number' ? iso : Date.parse(iso);
    if (!isFinite(ms)) return '—';
    try {
      return new Intl.DateTimeFormat('en-US', {
        timeZone: 'America/Los_Angeles', hour: 'numeric', minute: '2-digit', second: '2-digit'
      }).format(new Date(ms));
    } catch (e) { return '—'; }
  }

  function hoursUntil(iso) {
    var ms = Date.parse(iso);
    if (!isFinite(ms)) return null;
    return (ms - Date.now()) / 3600000;
  }

  function warnText(w) {
    if (w == null) return '';
    if (typeof w === 'string') return w;
    if (w.code === 'schwab_refresh') return 'Schwab login expires soon' + (w.refresh_expires_pt ? ' · ' + w.refresh_expires_pt : '');
    return w.detail || w.code || w.text || '';
  }

  function renderRoom() {
    document.title = 'ATTACHÉ';
    root.innerHTML =
      '<header id="ub"><a class="ub-w" href="../command/">ATTACHÉ</a><nav>' +
      '<a href="../command/">COMMAND CENTER</a><a href="../live-trades/">LIVE TRADES</a>' +
      '<a href="./" class="on" data-cr-nav="1">CONTROL ROOM</a></nav></header>' +
      '<div class="cr-shell">' +
      '<div class="cr-top"><div><div class="cr-kicker">OWNER CONSOLE</div>' +
      '<h1 class="cr-title">Control Room</h1>' +
      '<div class="cr-live"><i></i> LIVE SYSTEM</div></div>' +
      '<div class="cr-actions"><button type="button" class="cr-btn" id="cr-theater">THEATER</button></div></div>' +
      '<div class="cr-ticker-wrap"><div class="cr-ticker" id="cr-ticker"></div></div>' +
      '<section class="cr-stage" aria-label="Live system map">' +
      '<div class="cr-stage-cap">LIVE SYSTEM MAP · CLICK A NODE</div>' +
      '<canvas id="cr-map"></canvas>' +
      '<aside class="cr-inspect" id="cr-inspect"></aside>' +
      '<div class="cr-legend">' +
      '<span><i style="background:#22c7e8"></i>SIGNAL</span>' +
      '<span><i style="background:#ffb000"></i>ORDER</span>' +
      '<span><i style="background:#3ddc5c"></i>FILL</span>' +
      '<span><i style="background:#ffd36a"></i>TRIM</span>' +
      '<span><i style="background:#ff4d4d"></i>STOP</span>' +
      '<span><i style="background:#f0e6cc"></i>POST</span>' +
      '<span><i style="background:#7ad7ff"></i>TICK</span>' +
      '</div>' +
      '<button type="button" class="cr-btn cr-theater-exit" id="cr-theater-exit">EXIT THEATER</button>' +
      '</section>' +
      '<div class="cr-deck">' +
      '<section class="cr-hud"><h2>HEALTH AND SECURITY</h2><div id="cr-health-body"></div></section>' +
      '<section class="cr-hud"><h2>CONTROLS</h2><div id="cr-controls-body"></div></section>' +
      '</div>' +
      '<section class="cr-hud cr-members"><h2>MEMBERS</h2><div id="cr-members-body"></div></section>' +
      '<section class="cr-empty"><h2>TRADING PROFILES</h2>' +
      '<p>Custom trading profiles per member will land here once live agentic trading exists. Nothing to configure yet.</p>' +
      '<div class="cr-skel" aria-hidden="true"><div></div><div></div><div></div></div></section>' +
      (mockOn() ? '<p class="cr-note">Mock adapter is on for this preview. Live owner APIs stay unused until the flag is off.</p>' : '') +
      '</div>';
    if (!state.nodes.length) {
      var g = defaultGraph();
      state.nodes = g.nodes;
      state.edges = g.edges;
    }
    bindStage();
    paintHealth();
    paintControls();
    paintMembers();
    paintTicker();
    paintFeed();
    startLoop();
  }

  function bindStage() {
    var canvas = $('#cr-map');
    var theater = $('#cr-theater');
    var exit = $('#cr-theater-exit');
    if (theater) theater.addEventListener('click', function () { setTheater(true); });
    if (exit) exit.addEventListener('click', function () { setTheater(false); });
    if (!canvas) return;
    canvas.addEventListener('click', function (ev) {
      var rect = canvas.getBoundingClientRect();
      var wpt = screenToWorld(canvas, ev.clientX - rect.left, ev.clientY - rect.top);
      var hit = null, best = 36;
      (state.nodes || []).forEach(function (n) {
        var p = nodePos(n.id);
        var d = Math.hypot(p.x - wpt.x, p.y - wpt.y);
        if (d < best) { best = d; hit = n; }
      });
      if (hit) focusNode(hit.id);
      else clearFocus();
    });
  }

  function setTheater(on) {
    state.theater = !!on;
    document.body.classList.toggle('theater', state.theater);
    drawMap(16);
  }

  function focusNode(id) {
    var p = nodePos(id);
    state.focus = id;
    state.cam.tx = p.x;
    state.cam.ty = p.y;
    state.cam.tz = window.innerWidth < 430 ? 1.55 : 1.85;
    paintInspect();
  }

  function clearFocus() {
    state.focus = null;
    state.cam.tz = 1;
    var box = $('#cr-inspect');
    if (box) box.classList.remove('on');
  }

  function paintInspect() {
    var box = $('#cr-inspect');
    if (!box || !state.focus) return;
    var node = null;
    (state.nodes || []).forEach(function (n) { if (n.id === state.focus) node = n; });
    if (!node) return;
    var recent = state.feed.filter(function (ev) { return ev.from === node.id || ev.to === node.id; }).slice(0, 6);
    var html = '<h3>' + esc(node.label) + '</h3>' +
      '<p>' + esc(node.health.toUpperCase()) + ' · ' + esc(node.detail || '—') +
      (node.age != null ? ' · ' + Math.round(node.age) + ' ms' : '') +
      (node.rate != null ? ' · ' + node.rate + '/min' : '') + '</p><ul>';
    recent.forEach(function (ev) { html += '<li>' + esc(ev.text || ev.type) + '</li>'; });
    if (!recent.length) html += '<li>No recent events on this node.</li>';
    html += '</ul>';
    box.innerHTML = html;
    box.classList.add('on');
  }

  function paintFeed() {
    var host = $('#cr-feed-inner');
    if (!host) return;
    var html = '';
    state.feed.forEach(function (ev) {
      var k = kindOf(ev.type);
      html += '<div class="cr-feed-row"><span>' + esc(fmtTime(ev.ts_ms || ev.ts_utc)) + '</span>' +
        '<span class="k" style="color:' + k.color + '">' + esc(String(ev.type || '').toUpperCase()) + '</span>' +
        '<span>' + esc(ev.text || '') + '</span></div>';
    });
    host.innerHTML = html || '<div class="cr-feed-row"><span></span><span></span><span>Awaiting events</span></div>';
  }

  function paintRolls() {
    var lat = $('#cr-roll-lat');
    var rate = $('#cr-roll-rate');
    if (lat && state.ops && state.ops.feed_latency_ms != null) {
      lat.textContent = Math.round(rollTo('lat', state.ops.feed_latency_ms)) + ' ms';
    }
    if (rate) rate.textContent = rollTo('rate', eventRate()).toFixed(1) + '/s';
  }

  function paintHealth() {
    var box = $('#cr-health-body');
    if (!box) return;
    var ops = state.ops || {};
    var sec = state.security || {};
    var lat = ops.feed_latency_ms;
    var expH = hoursUntil(ops.schwab_login_expires_at);
    var expCls = expH == null ? '' : expH < 12 ? 'bad' : expH < 48 ? 'warn' : 'ok';
    var html = '<div class="cr-metrics">' +
      metric('TRADES', ops.version || '—') +
      metric('STREAM', (ops.schwab && ops.schwab.stream_state) || (ops.health && ops.health.streamer) || '—') +
      '<div class="cr-metric"><div class="lb">FEED LATENCY</div><div class="vv ' + (lat > 2500 ? 'warn' : 'ok') + '" id="cr-roll-lat">' + (lat == null ? '—' : Math.round(lat) + ' ms') + '</div></div>' +
      metric('SCHWAB LOGIN', expH == null ? (ops.schwab_login_expires_at || '—') : Math.max(0, expH).toFixed(1) + ' h left', expCls) +
      '<div class="cr-metric"><div class="lb">EVENT RATE</div><div class="vv ok" id="cr-roll-rate">0.0/s</div></div>' +
      metric('NODES', String((state.nodes || []).length)) +
      '</div>' +
      '<canvas class="cr-spark" id="cr-spark-lat"></canvas>' +
      '<canvas class="cr-spark" id="cr-spark-rate"></canvas>' +
      '<div class="cr-feed"><div class="cr-feed-inner" id="cr-feed-inner"></div></div>';
    if (state.opsNote) html += '<p class="cr-note">' + esc(state.opsNote) + '</p>';
    html += '<ul class="cr-list">';
    (ops.warnings || []).forEach(function (w) { html += '<li><span class="tag">WARN</span> ' + esc(warnText(w)) + '</li>'; });
    var counts = sec.counts || {};
    if (counts.rate_limit) html += '<li><span class="tag">RATE</span> ' + esc(counts.rate_limit) + ' rate-limit hits in the window</li>';
    (sec.events || []).forEach(function (ev) {
      var kind = ev.kind || '';
      var tag = kind === 'rate_limit' ? 'RATE' : kind === 'mirror' || kind === 'blocked_origin' ? 'COPY' : kind === 'relay_signal' ? 'RELAY' : 'SEC';
      html += '<li><span class="tag">' + tag + '</span> ' + esc((ev.reason || kind || 'event') + (ev.device ? ' · ' + ev.device : ''));
      if (ev.noisy || kind === 'relay_signal') html += ' <span class="harm">often harmless on phones</span>';
      html += '</li>';
    });
    html += '</ul>';
    box.innerHTML = html;
    paintFeed();
  }

  function metric(lb, vv, cls) {
    return '<div class="cr-metric"><div class="lb">' + lb + '</div><div class="vv ' + (cls || '') + '">' + esc(vv) + '</div></div>';
  }

  function paintControls() {
    var box = $('#cr-controls-body');
    if (!box) return;
    var positions = (state.ops && state.ops.positions) || [];
    var members = (state.analytics && state.analytics.members) || [];
    var html = '<div class="cr-controls">';
    html += holdBtn('flat-all', 'HOLD TO FLATTEN ALL', '');
    html += '<div class="cr-pick">';
    if (!positions.length) html += '<div class="cr-note">No open positions in the snapshot.</div>';
    positions.forEach(function (p) {
      html += '<label><input type="checkbox" data-pos="' + esc(p.id) + '"' + (state.selected[p.id] ? ' checked' : '') + '> ' + esc(p.label || p.id) + '</label>';
    });
    html += '</div>';
    html += holdBtn('flat-sel', 'HOLD TO FLATTEN SELECTED', 'alt');
    html += holdBtn('out-all', 'HOLD TO LOG EVERYONE OUT', '');
    html += '<div class="cr-type"><select id="cr-user"><option value="">Choose a member</option>';
    members.forEach(function (m) {
      html += '<option value="' + esc(m.id) + '"' + (state.logoutId === m.id ? ' selected' : '') + '>' + esc(m.label || m.id) + '</option>';
    });
    html += '</select></div>';
    html += holdBtn('out-one', 'HOLD TO LOG OUT MEMBER', 'alt');
    if (state.pendingType) {
      html += '<div class="cr-type"><input id="cr-confirm" maxlength="16" placeholder="Type ' + esc(state.pendingType.word) + '">' +
        '<button type="button" class="cr-hold alt" id="cr-confirm-go" style="width:auto;padding:0 12px"><span class="lbl">CONFIRM</span></button></div>';
    }
    html += '<div class="cr-result ' + esc(state.resultCls) + '">' + esc(state.result) + '</div></div>';
    box.innerHTML = html;
    bindControls();
  }

  function holdBtn(id, label, cls) {
    return '<button type="button" class="cr-hold ' + cls + '" data-hold="' + id + '"><i class="fill"></i><span class="lbl">' + label + '</span></button>';
  }

  function bindControls() {
    var box = $('#cr-controls-body');
    if (!box) return;
    box.querySelectorAll('[data-pos]').forEach(function (inp) {
      inp.addEventListener('change', function () { state.selected[inp.getAttribute('data-pos')] = inp.checked; });
    });
    var sel = $('#cr-user');
    if (sel) sel.addEventListener('change', function () { state.logoutId = sel.value; });
    box.querySelectorAll('[data-hold]').forEach(function (btn) {
      btn.addEventListener('pointerdown', function (ev) { startHold(btn, ev); });
      btn.addEventListener('pointerup', cancelHold);
      btn.addEventListener('pointerleave', cancelHold);
      btn.addEventListener('pointercancel', cancelHold);
    });
    var go = $('#cr-confirm-go');
    if (go) go.addEventListener('click', finishTyped);
  }

  function startHold(btn, ev) {
    ev.preventDefault();
    cancelHold();
    var fill = btn.querySelector('.fill');
    var t0 = performance.now();
    state.hold = { fill: fill, raf: 0, id: btn.getAttribute('data-hold') };
    function step(now) {
      if (!state.hold) return;
      var p = Math.min(1, (now - t0) / HOLD_MS);
      if (fill) fill.style.width = (p * 100) + '%';
      if (p >= 1) { var id = state.hold.id; cancelHold(); afterHold(id); return; }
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

  function afterHold(id) {
    if (id === 'flat-all') { state.pendingType = { act: id, word: 'FLATTEN' }; paintControls(); return; }
    if (id === 'out-all') { state.pendingType = { act: id, word: 'LOG OUT' }; paintControls(); return; }
    runAction(id);
  }

  function finishTyped() {
    var inp = $('#cr-confirm');
    var need = state.pendingType && state.pendingType.word;
    if (!need || !inp || inp.value.trim().toUpperCase() !== need) {
      state.result = 'Type ' + need + ' to confirm.';
      state.resultCls = 'bad';
      paintControls();
      return;
    }
    var act = state.pendingType.act;
    state.pendingType = null;
    runAction(act);
  }

  function flattenSummary(r) {
    var j = r.j || {};
    if (r.status === 502 || r.status === 503 || r.status === 504 || j.reason === 'not_available_yet') return { text: 'Closing is not ready yet.', cls: 'bad' };
    if (r.status === 202) return { text: 'Close sent · filling…', cls: 'ok' };
    if (r.status === 409) return { text: 'Some positions did not close. Check the book.', cls: 'bad' };
    if (r.status === 200 && j.ok !== false) {
      var n = j.closed != null ? j.closed : ((j.results || []).length);
      return { text: 'Flatten confirmed' + (n !== '' && n != null ? ' · ' + n + ' closed' : '') + '.', cls: 'ok' };
    }
    return { text: 'The gate did not confirm that action.', cls: 'bad' };
  }

  function runAction(id) {
    var api = adapter();
    state.result = 'Working…';
    state.resultCls = '';
    paintControls();
    var job;
    if (id === 'flat-all') job = api.flatten(null);
    else if (id === 'flat-sel') {
      var ids = Object.keys(state.selected).filter(function (k) { return state.selected[k]; });
      if (!ids.length) { state.result = 'Select at least one position.'; state.resultCls = 'bad'; paintControls(); return; }
      job = api.flatten(ids);
    } else if (id === 'out-all') job = api.logoutAll();
    else if (id === 'out-one') {
      if (!state.logoutId) { state.result = 'Choose a member first.'; state.resultCls = 'bad'; paintControls(); return; }
      job = api.logoutOne(state.logoutId);
    } else return;
    job.then(function (r) {
      if (id === 'flat-all' || id === 'flat-sel') {
        var s = flattenSummary(r); state.result = s.text; state.resultCls = s.cls;
      } else if (r.status === 200 && r.j && r.j.ok !== false) {
        state.result = id === 'out-all'
          ? 'Logged out ' + (r.j.revoked_sessions != null ? r.j.revoked_sessions : '') + ' sessions. Your session stayed open.'
          : 'That member was logged out.';
        state.resultCls = 'ok';
      } else if (r.status === 503) {
        state.result = 'Logout is busy. Try again in a moment.'; state.resultCls = 'bad';
      } else {
        state.result = 'The gate did not confirm that action.'; state.resultCls = 'bad';
      }
      paintControls();
      pullOps();
    }, function () {
      state.result = 'The gate did not confirm that action.';
      state.resultCls = 'bad';
      paintControls();
    });
  }

  function paintMembers() {
    var box = $('#cr-members-body');
    if (!box) return;
    var a = state.analytics;
    if (!a) { box.innerHTML = '<p class="cr-note">Member snapshot is not available yet.</p>'; return; }
    var html = '<div class="cr-online">';
    (a.online || []).forEach(function (n) { html += '<span class="cr-chip">' + esc(n) + ' online</span>'; });
    if (!(a.online || []).length) html += '<span class="cr-note">Nobody is marked online.</span>';
    html += '</div><div class="cr-table-wrap"><table class="cr-table"><thead><tr>' +
      '<th>MEMBER</th><th>LAST SEEN</th><th>SIGN-IN 7D</th><th>SIGN-IN 30D</th><th>USE 7D</th><th>USE 30D</th>' +
      '</tr></thead><tbody>';
    (a.members || []).forEach(function (m) {
      html += '<tr><td>' + esc(m.label || m.id) + (m.online ? ' · online' : '') + '</td><td>' + esc(fmtTime(m.last_seen)) +
        '</td><td>' + esc(m.signins_7d) + '</td><td>' + esc(m.signins_30d) + '</td><td>' + esc(m.usage_7d) +
        '</td><td>' + esc(m.usage_30d) + '</td></tr>';
    });
    html += '</tbody></table></div><canvas class="cr-chart" id="cr-chart"></canvas>';
    box.innerHTML = html;
    drawChart(a.activity_7d || [], a.activity_30d || []);
  }

  function drawChart(a7, a30) {
    var c = $('#cr-chart');
    if (!c) return;
    var ctx = c.getContext('2d');
    var w = c.clientWidth || 640, h = 110;
    c.width = w; c.height = h;
    ctx.clearRect(0, 0, w, h);
    function bars(series, color, yOff, maxH) {
      var max = 1;
      series.forEach(function (p) { if (p.value > max) max = p.value; });
      var bw = w / Math.max(series.length, 1);
      series.forEach(function (p, i) {
        var bh = (p.value / max) * maxH;
        ctx.fillStyle = color;
        ctx.fillRect(i * bw + 1, yOff + maxH - bh, Math.max(1, bw - 2), bh);
      });
    }
    bars(a30, 'rgba(255,176,0,.28)', 6, 46);
    bars(a7, 'rgba(61,220,92,.8)', 58, 46);
  }

  function pullOps() {
    if (document.hidden || !state.owner) return;
    adapter().ops().then(function (ops) {
      state.opsNote = '';
      state.ops = ops || {};
      state.nodes = state.ops.nodes || [];
      state.edges = state.ops.edges || [];
      ingestEvents(state.ops);
      paintHealth();
      paintControls();
      paintTicker();
      if (state.focus) paintInspect();
    }).catch(function (e) {
      if (e && e.message === 'gate') { goLogin(); return; }
      state.opsNote = 'Ops snapshot is not ready yet.';
      if (!state.ops) {
        var g = defaultGraph();
        state.ops = normalizeOps({ nodes: [], edges: g.edges, events: [], positions: [], warnings: [] });
      }
      state.nodes = state.ops.nodes;
      state.edges = state.ops.edges;
      paintHealth();
    });
  }

  function pullSec() {
    if (document.hidden || !state.owner) return;
    adapter().security().then(function (sec) { state.security = sec || {}; paintHealth(); }).catch(function () {});
  }

  function pullMem() {
    if (document.hidden || !state.owner) return;
    adapter().analytics().then(function (a) {
      state.analytics = a || {};
      paintMembers();
      paintControls();
    }).catch(function () {});
  }

  function startPolls() {
    stopPolls();
    pullOps(); pullSec(); pullMem(); pullPrices();
    state.timers.push(setInterval(pullOps, POLL_OPS));
    state.timers.push(setInterval(pullSec, POLL_SEC));
    state.timers.push(setInterval(pullMem, POLL_MEM));
    state.timers.push(setInterval(pullPrices, POLL_PX));
  }

  function stopPolls() {
    state.timers.forEach(clearInterval);
    state.timers = [];
  }

  document.addEventListener('visibilitychange', function () {
    if (document.hidden) { stopLoop(); stopPolls(); }
    else if (state.owner) { startLoop(); startPolls(); }
  });
  window.addEventListener('resize', function () { if (!document.hidden) drawMap(16); });
  document.addEventListener('keydown', function (ev) {
    if (ev.key === 'Escape' && state.theater) setTheater(false);
  });

  function boot() {
    if (mockOn()) {
      state.owner = true;
      renderRoom();
      startPolls();
      return;
    }
    var t = session();
    if (!t) { goLogin(); return; }
    showWait('Checking session');
    post('/me/caps', { t: t }, 8000).then(function (r) {
      if (r.j && r.j.t) saveSession(r.j.t);
      if (r.status === 401 || r.status === 403) { goLogin(); return; }
      if (r.status === 200 && isOwner(r.j)) {
        state.owner = true;
        renderRoom();
        startPolls();
      } else showMiss();
    }).catch(function () {
      showWait('Could not reach sign-in. Try again in a moment.');
    });
  }

  boot();
})();
