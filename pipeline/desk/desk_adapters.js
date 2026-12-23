/* Attaché Fatui — Pluggable Data Adapter Layer
   Every feed implements { id, feedClass, badgeLabel, tooltip, staleAfterMs, status(), subscribe(fn), snapshot(), connect(), disconnect() }
   so swapping to a paid SIP or broker feed later is a single adapter swap.
   Zero extra WebSockets: indicativePerpsAdapter in "proxy" mode piggybacks on relayAdapter's single socket. */
(function (global) {
  "use strict";

  const CFG = global.__DESK_CFG__ || {};
  const DATA_BASE = CFG.dataBase || "../terminal/d/2fc7a03231e3b043";
  const PERP_WS_MODE = CFG.perpWsMode || "proxy"; // "hold" | "proxy" | "direct" | "off"
  const RELAY_WS_URL = CFG.relayWsUrl || "wss://attache-tick.shlomoyuckenfutz.workers.dev/v1/ws";

  const FEED_META = {
    official: { badge: "OFFICIAL", cls: "fc-official", dot: "official" },
    partial: { badge: "PARTIAL SLICE", cls: "fc-partial", dot: "partial" },
    delayed: { badge: "DELAYED", cls: "fc-delayed", dot: "delayed" },
    indicative: { badge: "INDICATIVE · AFTER-HOURS", cls: "fc-indicative", dot: "indicative" },
  };

  function makeEmitter() {
    const subs = new Set();
    return {
      subscribe(fn) { subs.add(fn); return () => subs.delete(fn); },
      emit(ev) { subs.forEach(fn => { try { fn(ev); } catch (e) {} }); },
    };
  }

  // 1) Snapshot JSON adapter (reads built q.json / u.json / x.json / s_<KEY>.json)
  function createSnapshotJsonAdapter(baseUrl) {
    const em = makeEmitter();
    const state = { gen: 0, meta: [], quotes: {}, series: {}, loaded: false };

    async function fetchJson(file) {
      const bust = Math.floor(Date.now() / 120000);
      const r = await fetch(baseUrl + "/" + file + "?v=" + bust, { cache: "no-store" });
      if (!r.ok) return null;
      return r.json();
    }

    async function loadAll() {
      const [q, u, x] = await Promise.all([
        fetchJson("q.json").catch(() => null),
        fetchJson("u.json").catch(() => null),
        fetchJson("x.json").catch(() => null),
      ]);
      const seen = new Set();
      const meta = [];
      const quotes = {};
      const ingest = (doc, isExtra) => {
        if (!doc || !Array.isArray(doc.meta)) return;
        if (doc.gen && doc.gen > state.gen) state.gen = doc.gen;
        for (const m of doc.meta) {
          const qv = (doc.q || {})[m.k];
          if (!qv || seen.has(m.k)) continue;
          seen.add(m.k);
          meta.push({
            k: m.k,
            n: m.n || m.k,
            g: m.g || "Other",
            kind: m.kind || "px",
            dec: Number.isInteger(m.dec) ? m.dec : 2,
            clock: m.clock || "rth",
            extra: !!isExtra,
          });
          quotes[m.k] = Object.assign({}, qv, { feedClass: "delayed" });
        }
      };
      ingest(q, false);
      ingest(u, true);
      ingest(x, true);
      state.meta = meta;
      state.quotes = quotes;
      state.loaded = meta.length > 0;
      em.emit({ type: "snapshot", meta, quotes, gen: state.gen });
      return state;
    }

    async function loadSeries(sym) {
      if (state.series[sym]) return state.series[sym];
      const doc = await fetchJson("s_" + encodeURIComponent(sym) + ".json").catch(() => null);
      if (doc && (Array.isArray(doc.d) || Array.isArray(doc.i))) {
        state.series[sym] = doc;
        return doc;
      }
      return null;
    }

    return {
      id: "snapshotJson",
      feedClass: "delayed",
      badgeLabel: FEED_META.delayed.badge,
      tooltip: "Scheduled refresh snapshot quotes and historical OHLC bars.",
      staleAfterMs: 4 * 3600 * 1000,
      subscribe: em.subscribe,
      snapshot: () => state,
      status: () => ({ ok: state.loaded, gen: state.gen }),
      connect: loadAll,
      disconnect: () => {},
      loadSeries,
    };
  }

  // 2) Single shared Relay WebSocket adapter (partial-volume live slice)
  function createRelayAdapter(wsUrl) {
    const em = makeEmitter();
    const rawEm = makeEmitter();
    const live = {};
    const prevPx = {};
    let ws = null;
    let connected = false;
    let tries = 0;
    let retryTimer = null;
    let lastMsg = 0;
    let mode = "init";
    let msgTimes = [];

    const ALIAS = {
      "/ES": "ES", "ES=F": "ES", "/NQ": "NQ", "NQ=F": "NQ",
      "/GC": "GOLD", "GC=F": "GOLD", "GC": "GOLD",
      "BTC-USD": "BTC", "BTCUSD": "BTC", "^GSPC": "SPX",
    };
    const normSym = k => {
      if (!k) return "";
      const u = String(k).trim().toUpperCase();
      return ALIAS[u] || u.replace(/^\//, "").replace(/=F$/, "");
    };

    function recordMsgRate(now) {
      msgTimes.push(now);
      const cut = now - 5000;
      while (msgTimes.length && msgTimes[0] < cut) msgTimes.shift();
    }

    function onFrame(m) {
      if (!m || typeof m !== "object") return;
      const now = Date.now();
      lastMsg = now;
      recordMsgRate(now);
      if (typeof m.mode === "string") mode = m.mode;
      // Forward raw frame to piggybacked adapters (e.g. indicativePerpsAdapter in proxy mode)
      rawEm.emit(m);

      if ((m.t === "snap" || m.t === "tick" || m.t === "hb") && m.s && typeof m.s === "object") {
        const ticks = [];
        for (const [rawKey, v] of Object.entries(m.s)) {
          if (!v || typeof v !== "object" || typeof v.p !== "number" || !isFinite(v.p) || v.p <= 0) continue;
          // Skip indicative-class symbols so they NEVER overwrite official ES/SPY/GOLD/CL quotes
          if (v.fc === "indicative" || v.k === "indicative") continue;
          const sym = normSym(rawKey);
          const oldP = live[sym] ? live[sym].p : null;
          const rec = {
            sym,
            p: v.p,
            t: typeof v.t === "number" ? v.t : now,
            k: v.k || "live",
            sz: typeof v.sz === "number" && v.sz > 0 ? v.sz : null,
            b: typeof v.b === "number" ? v.b : null,
            a: typeof v.a === "number" ? v.a : null,
            rx: now,
            feedClass: "partial",
          };
          live[sym] = rec;
          if (m.t === "tick" && oldP !== null && oldP !== v.p) {
            ticks.push({ sym, p: v.p, prev: oldP, t: rec.t, sz: rec.sz, dir: v.p > oldP ? 1 : -1 });
          }
          prevPx[sym] = v.p;
        }
        em.emit({ type: m.t, live, ticks, mode, now });
      }
    }

    function connect() {
      if (CFG.disableLiveWs || !global.WebSocket || ws) return;
      try {
        ws = new global.WebSocket(wsUrl);
        ws.onopen = () => { tries = 0; connected = true; em.emit({ type: "status", connected: true }); };
        ws.onmessage = ev => {
          try { onFrame(JSON.parse(typeof ev.data === "string" ? ev.data : "")); } catch (e) {}
        };
        ws.onclose = () => {
          ws = null; connected = false;
          em.emit({ type: "status", connected: false });
          if (!CFG.disableLiveWs) {
            const dly = Math.min(30000, 1000 * Math.pow(2, tries++)) + Math.floor(Math.random() * 400);
            retryTimer = setTimeout(connect, dly);
          }
        };
        ws.onerror = () => { try { ws && ws.close(); } catch (e) {} };
      } catch (e) { ws = null; }
    }

    function disconnect() {
      clearTimeout(retryTimer);
      if (ws) { try { ws.close(); } catch (e) {} ws = null; }
      connected = false;
    }

    return {
      id: "relay",
      feedClass: "partial",
      badgeLabel: FEED_META.partial.badge,
      tooltip: "Live streamed quotes from a partial-volume exchange slice; non-streamed rows stay on scheduled refresh.",
      staleAfterMs: 90000,
      subscribe: em.subscribe,
      subscribeRaw: rawEm.subscribe,
      snapshot: () => live,
      status: () => {
        const now = Date.now();
        const cut = now - 5000;
        const recent = msgTimes.filter(t => t >= cut).length;
        return { connected, fresh: connected && lastMsg > 0 && (now - lastMsg) < 90000, mode, ratePerSec: +(recent / 5).toFixed(1), lastMsg };
      },
      connect,
      disconnect,
      _injectFrame: onFrame, // clean hook for local verification without network
    };
  }

  // 3) Indicative Perps adapter (4 core overnight symbols: SP500, XYZ100, GOLD, CL)
  // Strictly namespaced as IND:<SYM> so they NEVER overwrite official ES/SPY/GOLD/CL quotes.
  const CORE_IND_META = [
    { raw: "SP500", key: "IND:SP500", name: "S&P 500 Indicative (24/7)", dec: 2 },
    { raw: "XYZ100", key: "IND:XYZ100", name: "US Tech 100 Indicative (24/7)", dec: 2 },
    { raw: "GOLD", key: "IND:GOLD", name: "Gold Indicative (24/7)", dec: 2 },
    { raw: "CL", key: "IND:CL", name: "WTI Crude Indicative (24/7)", dec: 2 },
  ];
  const CORE_IND_SET = new Set(CORE_IND_META.map(m => m.raw));

  function createIndicativePerpsAdapter(mode, relayAdapter) {
    const em = makeEmitter();
    const quotes = {};
    let indUp = false;
    let lastRx = 0;
    let unsub = null;

    function handleRelayFrame(m) {
      if (!m || typeof m !== "object") return;
      if (typeof m.ind_up === "boolean") indUp = m.ind_up;
      if (!m.s || typeof m.s !== "object") return;
      const now = Date.now();
      let changed = false;
      for (const [rawKey, v] of Object.entries(m.s)) {
        const sym = String(rawKey).trim().toUpperCase();
        if (!CORE_IND_SET.has(sym)) continue;
        if (!v || typeof v !== "object" || typeof v.p !== "number" || !isFinite(v.p) || v.p <= 0) continue;
        if (v.fc !== "indicative" && v.k !== "indicative") continue;
        const nKey = "IND:" + sym;
        const prev = quotes[nKey] ? quotes[nKey].p : null;
        const o24 = typeof v.o24 === "number" && v.o24 > 0 ? v.o24 : (quotes[nKey] ? quotes[nKey].o24 : null);
        const d1 = o24 ? +(((v.p - o24) / o24) * 100).toFixed(2) : null;
        quotes[nKey] = {
          k: nKey,
          raw: sym,
          p: v.p,
          last: v.p,
          prev: o24,
          o24,
          d1,
          b: typeof v.b === "number" ? v.b : null,
          a: typeof v.a === "number" ? v.a : null,
          t: typeof v.t === "number" ? v.t : now,
          kind: v.k === "last" ? "last" : "indicative",
          fc: "indicative",
          feedClass: "indicative",
          rx: now,
          dir: prev !== null ? (v.p > prev ? 1 : v.p < prev ? -1 : 0) : 0,
        };
        lastRx = now;
        changed = true;
      }
      if (changed || typeof m.ind_up === "boolean") {
        em.emit({ type: "indicative", quotes, indUp, lastRx });
      }
    }

    function connect() {
      if (mode === "proxy" && relayAdapter && !unsub) {
        unsub = relayAdapter.subscribeRaw(handleRelayFrame);
      }
      // "hold", "off", and unconfigured "direct" open zero external connections
    }

    function disconnect() {
      if (unsub) { unsub(); unsub = null; }
    }

    return {
      id: "indicativePerps",
      mode,
      feedClass: "indicative",
      badgeLabel: FEED_META.indicative.badge,
      tooltip: "After-hours indicative proxy stream only. Never replaces official RTH quotes or plan levels.",
      staleAfterMs: 120000,
      catalog: CORE_IND_META,
      subscribe: em.subscribe,
      snapshot: () => quotes,
      status: () => {
        if (mode === "hold") return { active: false, label: "On hold" };
        if (mode === "off") return { active: false, label: "Disabled" };
        if (mode === "proxy") {
          const hasData = Object.keys(quotes).length > 0;
          if (indUp && hasData) return { active: true, label: "Overnight proxy live" };
          return { active: false, label: "Awaiting overnight stream" };
        }
        return { active: false, label: "Adapter ready" };
      },
      connect,
      disconnect,
    };
  }

  // 4) Delayed Options adapter (stub ready for delayed chain JSON)
  function createDelayedOptionsAdapter() {
    const em = makeEmitter();
    return {
      id: "delayedOptions",
      feedClass: "delayed",
      badgeLabel: FEED_META.delayed.badge,
      tooltip: "Delayed options positioning adapter (ready for scheduled chain sync).",
      staleAfterMs: 3600 * 1000,
      subscribe: em.subscribe,
      snapshot: () => ({ chains: {} }),
      status: () => ({ active: false, label: "Adapter ready" }),
      connect: () => {},
      disconnect: () => {},
    };
  }

  // 5) Newsroom adapter (pending attribution review — zero external names/URLs)
  function createNewsroomAdapter() {
    const em = makeEmitter();
    return {
      id: "newsroom",
      feedClass: "delayed",
      badgeLabel: "PENDING",
      tooltip: "Pluggable public headline wire awaiting attribution approval.",
      staleAfterMs: 600 * 1000,
      subscribe: em.subscribe,
      snapshot: () => [],
      status: () => ({ active: false, label: "Public headline wire pending attribution review" }),
      connect: () => {},
      disconnect: () => {},
    };
  }

  // 6) Official Filings adapter (pending scheduled sync)
  function createSecFilingsAdapter() {
    const em = makeEmitter();
    return {
      id: "secFilings",
      feedClass: "official",
      badgeLabel: FEED_META.official.badge,
      tooltip: "Official corporate filings and insider reports adapter (pending scheduled sync).",
      staleAfterMs: 6 * 3600 * 1000,
      subscribe: em.subscribe,
      snapshot: () => [],
      status: () => ({ active: false, label: "Official filings wire pending scheduled sync" }),
      connect: () => {},
      disconnect: () => {},
    };
  }

  global.AttacheDeskAdapters = {
    FEED_META,
    PERP_WS_MODE,
    createRegistry() {
      const snapshotJson = createSnapshotJsonAdapter(DATA_BASE);
      const relay = createRelayAdapter(RELAY_WS_URL);
      const indicativePerps = createIndicativePerpsAdapter(PERP_WS_MODE, relay);
      const delayedOptions = createDelayedOptionsAdapter();
      const newsroom = createNewsroomAdapter();
      const secFilings = createSecFilingsAdapter();
      return { snapshotJson, relay, indicativePerps, delayedOptions, newsroom, secFilings };
    },
  };
})(window);
