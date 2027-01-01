/* Attaché Control Room client.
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
  var HOLD_MS = 1400;
  var POLL_OPS = 1500;
  var POLL_SEC = 8000;
  var POLL_MEM = 15000;
  var POLL_PX = 2000;
  var MAX_PARTICLES = 42;
  var MAX_EVENTS = 64;

  /* Node ids from the trades snapshot. Built at runtime so public source stays clean. */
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
  var COL = {};
  COL[NID.schwab] = 0; COL[NID.hooks] = 0; COL[NID.callouts] = 0; COL[NID.cron] = 0;
  COL[NID.ledger] = 1;
  COL[NID.broker] = 2;
  COL[NID.posts] = 3; COL[NID.journal] = 3;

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
    opsNote: ''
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
    } catch (e) {
      return null;
    }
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
    root.innerHTML = '<div class="cr-miss">Not found</div>';
  }

  function showWait(msg) {
    root.innerHTML = '<div class="cr-wait">' + esc(msg || 'Checking session') + '</div>';
  }

  function goLogin() {
    location.replace(LOGIN);
  }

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

  function normalizeOps(raw) {
    raw = raw || {};
    var nodes = (raw.nodes || []).map(function (n) {
      var id = n.id || n;
      return {
        id: id,
        label: LABEL[id] || n.label || id,
        col: COL[id] != null ? COL[id] : 1,
        health: nodeHealth(n),
        detail: n.status || n.detail || ''
      };
    });
    if (!nodes.length) {
      nodes = Object.keys(LABEL).map(function (id) {
        return { id: id, label: LABEL[id], col: COL[id], health: 'amber', detail: 'awaiting' };
      });
    }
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
      return { id: p.id, label: bits.filter(Boolean).join(' '), kind: p.kind || '' };
    });
    var schwab = raw.schwab || {};
    var lat = null;
    (raw.nodes || []).forEach(function (n) {
      if (n && n.id === NID.schwab && n.last_event_age_ms != null) lat = n.last_event_age_ms;
    });
    return {
      ok: raw.ok !== false,
      version: raw.version || (raw.versions && raw.versions.trades) || '—',
      generated_at: raw.generated_at_utc || raw.generated_at,
      poll_hint_ms: raw.poll_hint_ms || POLL_OPS,
      feed_latency_ms: lat,
      schwab_login_expires_at: schwab.refresh_expires_pt || raw.schwab_login_expires_at || null,
      schwab: schwab,
      health: raw.health || {},
      nodes: nodes,
      edges: raw.edges || [],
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
    var a30 = days.slice(-30).map(function (day) { return { day: day, value: byDay[day] }; });
    var a7 = days.slice(-7).map(function (day) { return { day: day, value: byDay[day] }; });
    if (raw.activity_7d) a7 = raw.activity_7d;
    if (raw.activity_30d) a30 = raw.activity_30d;
    return {
      ok: raw.ok !== false,
      members: members,
      online: members.filter(function (m) { return m.online; }).map(function (m) { return m.label; }),
      activity_7d: a7,
      activity_30d: a30
    };
  }

  function shortId(id) {
    id = String(id || '');
    return id.length > 6 ? 'Member ' + id.slice(-4) : (id || 'Member');
  }

  function normalizeSecurity(raw) {
    raw = raw || {};
    return {
      ok: raw.ok !== false,
      counts: raw.counts || {},
      notes: raw.notes || {},
      events: raw.events || [],
      window_hours: raw.window_hours || 24
    };
  }

  /* ---------- mock adapter (flagged) ---------- */
  function mockOps() {
    state.mockTick += 1;
    var t = Date.now();
    var ids = [NID.schwab, NID.hooks, NID.callouts, NID.cron, NID.ledger, NID.broker, NID.posts, NID.journal];
    var nodes = ids.map(function (id, i) {
      return {
        id: id,
        status: (state.mockTick + i) % 11 === 0 ? 'warn' : 'ok',
        last_event_age_ms: 400 + ((state.mockTick * 17 + i * 9) % 800)
      };
    });
    var edges = [
      { from: NID.schwab, to: NID.ledger },
      { from: NID.hooks, to: NID.ledger },
      { from: NID.callouts, to: NID.ledger },
      { from: NID.cron, to: NID.ledger },
      { from: NID.ledger, to: NID.broker },
      { from: NID.broker, to: NID.ledger },
      { from: NID.ledger, to: NID.posts },
      { from: NID.journal, to: NID.ledger }
    ];
    var hop = edges[state.mockTick % edges.length];
    var events = (state.ops && state.ops.events ? state.ops.events.slice() : []);
    events.push({
      id: 'm' + state.mockTick,
      type: ['signal', 'order', 'fill', 'post', 'heartbeat'][state.mockTick % 5],
      ts_ms: t,
      ts_utc: new Date(t).toISOString(),
      from: hop.from,
      to: hop.to
    });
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
        { id: 'pt_preview_es', kind: 'futures', instrument: '/MES', direction: 'BUY', remaining_qty: 2, unrealized_usd: 40 },
        { id: 'ct_preview_spx', kind: 'callout', instrument: 'SPX', direction: 'CALLS', remaining_qty: 1, unrealized_usd: 18 }
      ],
      warnings: state.mockTick % 9 === 0 ? [{ code: 'schwab_refresh', detail: 'expires_within_48h' }] : [],
      schwab: { linked: true, refresh_expires_pt: new Date(t + 36 * 3600 * 1000).toISOString(), stream_state: 'subscribed' }
    };
  }

  function mockAnalytics() {
    var now = Date.now();
    var members = [];
    var sessions = [];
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
      counts: { blocked_origin: 1, mirror: 1, rate_limit: 1, relay_signal: 2, role_check_failed: 0, owner_action: 0 },
      notes: { relay_signal: 'Relay signals are noisy on phones because mobile IPs and ASNs change.' },
      events: [
        { id: 1, time: new Date().toISOString(), kind: 'rate_limit', reason: 'session_burst', noisy: false },
        { id: 2, time: new Date().toISOString(), kind: 'mirror', reason: 'blocked_copy', host: 'example.invalid', noisy: false },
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
        flatten: function (ids) {
          return Promise.resolve({ status: 200, j: { ok: true, dry_run: false, closed: ids && ids.length ? ids.length : 2, results: [] } });
        },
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
            var err = new Error('not_available_yet');
            err.soft = true;
            throw err;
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
      logoutAll: function () {
        return post('/owner/logout-all', { t: t, keep_self: true }, 12000);
      },
      logoutOne: function (userId) {
        return post('/owner/logout', { t: t, user_id: userId }, 12000);
      }
    };
  }

  /* ---------- prices ---------- */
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
      if (changed) spawnAlong(NID.schwab, NID.ledger, true);
    });
  }

  function paintTicker() {
    var el = $('#cr-ticker');
    if (!el) return;
    var bits = [];
    ['ES', 'NQ', 'SPY'].forEach(function (k) {
      if (state.prices[k] != null) bits.push(k + ' ' + Number(state.prices[k]).toFixed(2));
    });
    el.textContent = bits.join('   ');
  }

  /* ---------- map ---------- */
  function layout(canvas) {
    var w = canvas.clientWidth || 320;
    var h = canvas.clientHeight || 280;
    var cols = 4;
    var groups = [[], [], [], []];
    (state.nodes || []).forEach(function (n) {
      var c = Math.max(0, Math.min(cols - 1, n.col == null ? 1 : n.col));
      groups[c].push(n);
    });
    var placed = {};
    groups.forEach(function (list, c) {
      list.forEach(function (n, i) {
        placed[n.id] = {
          x: ((c + 0.5) / cols) * w,
          y: ((i + 1) / (list.length + 1)) * h,
          n: n
        };
      });
    });
    return placed;
  }

  function healthColor(h) {
    if (h === 'red' || h === 'bad') return '#ff4d4d';
    if (h === 'amber' || h === 'warn') return '#ffb000';
    return '#3ddc5c';
  }

  function spawnAlong(from, to, quiet) {
    if (!from || !to) return;
    if (state.particles.length >= MAX_PARTICLES) state.particles.shift();
    state.particles.push({ from: from, to: to, t: 0, speed: quiet ? 0.012 : 0.018, quiet: !!quiet });
  }

  function ingestEvents(ops) {
    var events = (ops && ops.events) || [];
    var last = state.lastEventKey;
    var start = 0;
    if (last) {
      for (var i = 0; i < events.length; i++) if (events[i].id === last) start = i + 1;
    } else {
      start = Math.max(0, events.length - 3);
    }
    for (var j = start; j < events.length; j++) {
      var ev = events[j];
      if (ev && ev.from && ev.to) spawnAlong(ev.from, ev.to, false);
    }
    if (events.length) state.lastEventKey = events[events.length - 1].id;
    var cap = $('#cr-event');
    if (cap && events.length) cap.textContent = events[events.length - 1].text || '';
  }

  function drawMap() {
    var canvas = $('#cr-map');
    if (!canvas) return;
    var dpr = Math.min(window.devicePixelRatio || 1, 2);
    var w = canvas.clientWidth || 320;
    var h = canvas.clientHeight || 280;
    if (canvas.width !== Math.floor(w * dpr) || canvas.height !== Math.floor(h * dpr)) {
      canvas.width = Math.floor(w * dpr);
      canvas.height = Math.floor(h * dpr);
    }
    var ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    var placed = layout(canvas);
    (state.edges || []).forEach(function (e) {
      var a = placed[e.from], b = placed[e.to];
      if (!a || !b) return;
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      var mx = (a.x + b.x) / 2;
      ctx.bezierCurveTo(mx, a.y, mx, b.y, b.x, b.y);
      ctx.strokeStyle = 'rgba(255,176,0,.22)';
      ctx.lineWidth = 1.4;
      ctx.stroke();
    });

    var now = performance.now();
    state.particles = state.particles.filter(function (p) { return p.t <= 1; });
    state.particles.forEach(function (p) {
      var a = placed[p.from], b = placed[p.to];
      if (!a || !b) { p.t = 2; return; }
      p.t += p.speed;
      var t = Math.max(0, Math.min(1, p.t));
      var mx = (a.x + b.x) / 2;
      ctx.beginPath();
      ctx.arc(bezier(a.x, mx, mx, b.x, t), bezier(a.y, a.y, b.y, b.y, t), p.quiet ? 2.2 : 3.4, 0, Math.PI * 2);
      ctx.fillStyle = p.quiet ? 'rgba(34,199,232,.9)' : '#ffb000';
      ctx.shadowColor = ctx.fillStyle;
      ctx.shadowBlur = 10;
      ctx.fill();
      ctx.shadowBlur = 0;
    });

    Object.keys(placed).forEach(function (id) {
      var p = placed[id];
      var col = healthColor(p.n.health);
      ctx.beginPath();
      ctx.arc(p.x, p.y, 11, 0, Math.PI * 2);
      ctx.fillStyle = '#0a0a0a';
      ctx.fill();
      ctx.lineWidth = 2;
      ctx.strokeStyle = col;
      ctx.shadowColor = col;
      ctx.shadowBlur = 10 + 4 * Math.sin(now / 280 + p.x);
      ctx.stroke();
      ctx.shadowBlur = 0;
      ctx.fillStyle = '#e6e0cc';
      ctx.font = (w < 420 ? '9px' : '11px') + ' IBM Plex Mono, monospace';
      ctx.textAlign = 'center';
      ctx.fillText(shortLabel(p.n.label, w), p.x, Math.min(h - 6, p.y + 24));
    });
  }

  function shortLabel(label, w) {
    if (w >= 420) return label;
    return {
      'Schwab feed': 'Schwab',
      'Indicator webhooks': 'Hooks',
      'Callout reader': 'Callouts',
      'Trades ledger': 'Ledger',
      'Channel posts': 'Posts',
      'Journal sheet': 'Journal'
    }[label] || label;
  }

  function bezier(a, b, c, d, t) {
    var u = 1 - t;
    return u * u * u * a + 3 * u * u * t * b + 3 * u * t * t * c + t * t * t * d;
  }

  function loop() {
    state.raf = 0;
    if (document.hidden || !state.owner) return;
    if (state.particles.length < 8 && state.edges.length) {
      var e = state.edges[Math.floor(Math.random() * state.edges.length)];
      if (e) spawnAlong(e.from, e.to, true);
    }
    drawMap();
    state.raf = requestAnimationFrame(loop);
  }

  function startLoop() {
    if (!state.raf && !document.hidden && state.owner) state.raf = requestAnimationFrame(loop);
  }

  function stopLoop() {
    if (state.raf) cancelAnimationFrame(state.raf);
    state.raf = 0;
  }

  /* ---------- render ---------- */
  function fmtTime(iso) {
    var ms = typeof iso === 'number' ? iso : Date.parse(iso);
    if (!isFinite(ms)) return '—';
    try {
      return new Intl.DateTimeFormat('en-US', {
        timeZone: 'America/Los_Angeles', month: 'short', day: 'numeric',
        hour: 'numeric', minute: '2-digit'
      }).format(new Date(ms)) + ' PT';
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
      '<main class="cr-main">' +
      '<div class="cr-kicker">OWNER CONSOLE</div>' +
      '<h1 class="cr-title">Control Room</h1>' +
      '<p class="cr-sub"><span class="cr-live"><i></i> LIVE</span> · system map, health, controls, members</p>' +
      '<section class="cr-map-wrap" aria-label="Live system map">' +
      '<div class="cr-map-cap">LIVE SYSTEM MAP</div>' +
      '<div class="cr-ticker" id="cr-ticker"></div>' +
      '<canvas id="cr-map"></canvas>' +
      '<div class="cr-event" id="cr-event"></div>' +
      '</section>' +
      '<div class="cr-grid">' +
      '<section class="cr-card" id="cr-health"><h2>HEALTH AND SECURITY</h2><div id="cr-health-body"></div></section>' +
      '<section class="cr-card" id="cr-controls"><h2>CONTROLS</h2><div id="cr-controls-body"></div></section>' +
      '</div>' +
      '<section class="cr-card cr-members"><h2>MEMBERS</h2><div id="cr-members-body"></div></section>' +
      '<section class="cr-empty"><h2>TRADING PROFILES</h2>' +
      '<p>Custom trading profiles per member will land here once live agentic trading exists. Nothing to configure yet.</p>' +
      '<div class="cr-skel" aria-hidden="true"><div></div><div></div><div></div></div></section>' +
      (mockOn() ? '<p class="cr-note">Mock adapter is on for this preview. Live owner APIs stay unused until the flag is off.</p>' : '') +
      '</main>';
    paintHealth();
    paintControls();
    paintMembers();
    paintTicker();
    startLoop();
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
      metric('FEED LATENCY', lat == null ? '—' : Math.round(lat) + ' ms', lat > 2500 ? 'warn' : 'ok') +
      metric('SCHWAB LOGIN', expH == null ? (ops.schwab_login_expires_at || '—') : Math.max(0, expH).toFixed(1) + ' h left', expCls) +
      '</div>';
    if (state.opsNote) html += '<p class="cr-note">' + esc(state.opsNote) + '</p>';
    html += '<ul class="cr-list">';
    (ops.warnings || []).forEach(function (w) {
      html += '<li><span class="tag">WARN</span> ' + esc(warnText(w)) + '</li>';
    });
    var counts = sec.counts || {};
    if (counts.rate_limit) html += '<li><span class="tag">RATE</span> ' + esc(counts.rate_limit) + ' rate-limit hits in the window</li>';
    (sec.events || []).forEach(function (ev) {
      var kind = ev.kind || '';
      var tag = kind === 'rate_limit' ? 'RATE' : kind === 'mirror' || kind === 'blocked_origin' ? 'COPY' : kind === 'relay_signal' ? 'RELAY' : 'SEC';
      var line = (ev.reason || kind || 'event') + (ev.device ? ' · ' + ev.device : '');
      html += '<li><span class="tag">' + tag + '</span> ' + esc(line);
      if (ev.noisy || kind === 'relay_signal') html += ' <span class="harm">often harmless on phones</span>';
      html += '</li>';
    });
    if (!(ops.warnings || []).length && !(sec.events || []).length && !counts.rate_limit) {
      html += '<li>No warnings in the current snapshot.</li>';
    }
    html += '</ul>';
    box.innerHTML = html;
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
    html += '<div class="cr-pick" id="cr-pos">';
    if (!positions.length) html += '<div class="cr-note">No open positions in the snapshot.</div>';
    positions.forEach(function (p) {
      html += '<label><input type="checkbox" data-pos="' + esc(p.id) + '"' + (state.selected[p.id] ? ' checked' : '') + '> ' +
        esc(p.label || p.id) + '</label>';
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
    html += '<div class="cr-result ' + esc(state.resultCls) + '" id="cr-result">' + esc(state.result) + '</div></div>';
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
      inp.addEventListener('change', function () {
        state.selected[inp.getAttribute('data-pos')] = inp.checked;
      });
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
    state.hold = { btn: btn, fill: fill, t0: t0, raf: 0, id: btn.getAttribute('data-hold') };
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
    if (r.status === 502 || r.status === 503 || r.status === 504 || j.reason === 'not_available_yet') {
      return { text: 'Closing is not ready yet.', cls: 'bad' };
    }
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
      if (!ids.length) {
        state.result = 'Select at least one position.';
        state.resultCls = 'bad';
        paintControls();
        return;
      }
      job = api.flatten(ids);
    } else if (id === 'out-all') job = api.logoutAll();
    else if (id === 'out-one') {
      if (!state.logoutId) {
        state.result = 'Choose a member first.';
        state.resultCls = 'bad';
        paintControls();
        return;
      }
      job = api.logoutOne(state.logoutId);
    } else return;
    job.then(function (r) {
      if (id === 'flat-all' || id === 'flat-sel') {
        var s = flattenSummary(r);
        state.result = s.text;
        state.resultCls = s.cls;
      } else if (r.status === 200 && r.j && r.j.ok !== false) {
        state.result = id === 'out-all'
          ? 'Logged out ' + (r.j.revoked_sessions != null ? r.j.revoked_sessions : '') + ' sessions. Your session stayed open.'
          : 'That member was logged out.';
        state.resultCls = 'ok';
      } else if (r.status === 503) {
        state.result = 'Logout is busy. Try again in a moment.';
        state.resultCls = 'bad';
      } else {
        state.result = 'The gate did not confirm that action.';
        state.resultCls = 'bad';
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
    html += '</tbody></table></div><canvas class="cr-chart" id="cr-chart" width="640" height="120"></canvas>';
    box.innerHTML = html;
    drawChart(a.activity_7d || [], a.activity_30d || []);
  }

  function drawChart(a7, a30) {
    var c = $('#cr-chart');
    if (!c) return;
    var ctx = c.getContext('2d');
    var w = c.clientWidth || 640, h = 120;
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
    bars(a30, 'rgba(255,176,0,.28)', 8, 48);
    bars(a7, 'rgba(61,220,92,.8)', 64, 48);
  }

  /* ---------- polling ---------- */
  function pullOps() {
    if (document.hidden || !state.owner) return;
    adapter().ops().then(function (ops) {
      state.opsNote = '';
      state.ops = ops || {};
      state.nodes = state.ops.nodes || [];
      state.edges = state.ops.edges || [];
      if (state.ops.poll_hint_ms && state.ops.poll_hint_ms !== POLL_OPS) POLL_OPS = state.ops.poll_hint_ms;
      ingestEvents(state.ops);
      paintHealth();
      paintControls();
    }).catch(function (e) {
      if (e && e.message === 'gate') { goLogin(); return; }
      state.opsNote = 'Ops snapshot is not ready yet.';
      if (!state.ops) state.ops = normalizeOps({ nodes: [], edges: [], events: [], positions: [], warnings: [] });
      state.nodes = state.ops.nodes;
      state.edges = state.ops.edges;
      paintHealth();
    });
  }

  function pullSec() {
    if (document.hidden || !state.owner) return;
    adapter().security().then(function (sec) {
      state.security = sec || {};
      paintHealth();
    }).catch(function () {});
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
  window.addEventListener('resize', function () { if (!document.hidden) drawMap(); });

  /* ---------- boot ---------- */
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
