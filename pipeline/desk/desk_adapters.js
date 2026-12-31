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
  const NEWS_API_URL = CFG.newsApiUrl || "https://attache-news.shlomoyuckenfutz.workers.dev/v1/news";
  const NEWS_WS_URL = CFG.newsWsUrl || "wss://attache-news.shlomoyuckenfutz.workers.dev/v1/ws";

  const FEED_META = {
    official: { badge: "OFFICIAL", cls: "fc-official", dot: "official" },
    partial: { badge: "PARTIAL SLICE", cls: "fc-partial", dot: "partial" },
    delayed: { badge: "awaiting data", cls: "fc-asof", dot: "asof" },
    indicative: { badge: "INDICATIVE · AFTER-HOURS", cls: "fc-indicative", dot: "indicative" },
    stale: { badge: "STALE · LAST INDICATIVE", cls: "fc-stale", dot: "stale" },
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
    let focusSym = "";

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
        ws.onopen = () => { tries = 0; connected = true; if (focusSym) { try { ws.send(JSON.stringify({ t: "focus", sym: focusSym })); } catch (e) {} } em.emit({ type: "status", connected: true }); };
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
      send(obj) {
        if (obj && obj.t === "focus") focusSym = typeof obj.sym === "string" ? obj.sym : "";
        if (ws && ws.readyState === 1) { try { ws.send(JSON.stringify(obj)); return true; } catch (e) {} }
        return false;
      },
      connect,
      disconnect,
      _injectFrame: onFrame, // clean hook for local verification without network
    };
  }

  // 3) Indicative 24/7 Perps adapter (26 curated symbols: Indices/FX/Macro, Commodities, 24/7 Stocks)
  // Strictly namespaced as IND:<SYM> so they NEVER overwrite official RTH SPY/SPX/NVDA/GOLD/CL quotes.
  const CORE_IND_META = [
    { raw: "SP500",    key: "IND:SP500",    name: "S&P 500 24/7",      cat: "Indices",     dec: 2 },
    { raw: "XYZ100",   key: "IND:XYZ100",   name: "US Tech 100 24/7",  cat: "Indices",     dec: 2 },
    { raw: "JP225",    key: "IND:JP225",    name: "Nikkei 225 24/7",   cat: "Indices",     dec: 1 },
    { raw: "KR200",    key: "IND:KR200",    name: "KOSPI 200 24/7",    cat: "Indices",     dec: 2 },
    { raw: "SOXL",     key: "IND:SOXL",     name: "Semis 3x 24/7",     cat: "Equities",    dec: 2 },
    { raw: "TLT",      key: "IND:TLT",      name: "20Y Treasury 24/7", cat: "Rates",       dec: 2 },
    { raw: "EUR",      key: "IND:EUR",      name: "Euro FX 24/7",      cat: "FX",          dec: 4 },
    { raw: "GOLD",     key: "IND:GOLD",     name: "Gold 24/7",         cat: "Commodities", dec: 2 },
    { raw: "SILVER",   key: "IND:SILVER",   name: "Silver 24/7",       cat: "Commodities", dec: 3 },
    { raw: "PLATINUM", key: "IND:PLATINUM", name: "Platinum 24/7",     cat: "Commodities", dec: 2 },
    { raw: "COPPER",   key: "IND:COPPER",   name: "Copper 24/7",       cat: "Commodities", dec: 4 },
    { raw: "CL",       key: "IND:CL",       name: "WTI Crude 24/7",    cat: "Commodities", dec: 3 },
    { raw: "BRENTOIL", key: "IND:BRENTOIL", name: "Brent Crude 24/7",  cat: "Commodities", dec: 3 },
    { raw: "NATGAS",   key: "IND:NATGAS",   name: "Natural Gas 24/7",  cat: "Commodities", dec: 4 },
    { raw: "NVDA",     key: "IND:NVDA",     name: "NVIDIA 24/7",       cat: "Stocks",      dec: 2 },
    { raw: "AAPL",     key: "IND:AAPL",     name: "Apple 24/7",        cat: "Stocks",      dec: 2 },
    { raw: "MSFT",     key: "IND:MSFT",     name: "Microsoft 24/7",    cat: "Stocks",      dec: 2 },
    { raw: "GOOGL",    key: "IND:GOOGL",    name: "Alphabet 24/7",     cat: "Stocks",      dec: 2 },
    { raw: "AMZN",     key: "IND:AMZN",     name: "Amazon 24/7",       cat: "Stocks",      dec: 2 },
    { raw: "META",     key: "IND:META",     name: "Meta 24/7",         cat: "Stocks",      dec: 2 },
    { raw: "TSLA",     key: "IND:TSLA",     name: "Tesla 24/7",        cat: "Stocks",      dec: 2 },
    { raw: "AMD",      key: "IND:AMD",      name: "AMD 24/7",          cat: "Stocks",      dec: 2 },
    { raw: "AVGO",     key: "IND:AVGO",     name: "Broadcom 24/7",     cat: "Stocks",      dec: 2 },
    { raw: "PLTR",     key: "IND:PLTR",     name: "Palantir 24/7",     cat: "Stocks",      dec: 2 },
    { raw: "COIN",     key: "IND:COIN",     name: "COIN 24/7",     cat: "Stocks",      dec: 2 },
    { raw: "MU",       key: "IND:MU",       name: "Micron 24/7",       cat: "Stocks",      dec: 2 },
  ];
  const CORE_IND_MAP = new Map(CORE_IND_META.map(m => [m.raw, m]));

  // Relay v19 historical candles enabled (GET /v1/candles).
  if (global.__ATTACHE_CANDLES_V19__ == null) global.__ATTACHE_CANDLES_V19__ = true;

  // Accept relay bars as objects {t,o,h,l,c,v} or arrays [t,o,h,l,c,v]; emit arrays (ms epoch).
  // v === 0 is a valid volume (kept as 0, never NaN).
  function normRelayBar(b) {
    if (!b || typeof b !== "object") return null;
    const isArr = Array.isArray(b);
    const t = +(isArr ? b[0] : b.t);
    const o = +(isArr ? b[1] : b.o);
    const h = +(isArr ? b[2] : b.h);
    const l = +(isArr ? b[3] : b.l);
    const c = +(isArr ? b[4] : b.c);
    const rv = isArr ? b[5] : b.v;
    const v = typeof rv === "number" && isFinite(rv) && rv > 0 ? rv : (typeof rv === "string" && isFinite(+rv) && +rv > 0 ? +rv : 0);
    if (![t, o, h, l, c].every(x => isFinite(x)) || !(t > 0) || !(o > 0) || !(h > 0) || !(l > 0) || !(c > 0)) return null;
    return [t < 1e12 ? Math.round(t * 1000) : Math.round(t), o, h, l, c, v];
  }
  function normRelayBars(arr) {
    if (!Array.isArray(arr)) return [];
    const out = [];
    for (const b of arr) { const nb = normRelayBar(b); if (nb) out.push(nb); }
    out.sort((a, z) => a[0] - z[0]);
    const dedup = [];
    for (const b of out) { if (dedup.length && dedup[dedup.length - 1][0] === b[0]) dedup[dedup.length - 1] = b; else dedup.push(b); }
    return dedup;
  }

  function createIndicativePerpsAdapter(mode, relayAdapter) {
    const em = makeEmitter();
    const quotes = {};
    const books = {};
    let indUp = false;
    // Last full depth snapshot per book, so top-of-book patches rebuild from real depth
    // instead of compounding on an already patched ladder.
    const l2base = {};
    const cpLv = arr => (Array.isArray(arr) ? arr : []).map(lv => Array.isArray(lv) ? lv.slice() : lv);
    let lastRx = 0;
    let unsub = null;

    // Rebuild one side of a book around a new top-of-book price: level 0 is the new top,
    // followed only by existing levels strictly beyond it (bids lower, asks higher), finite and
    // positive, sorted best-first and deduplicated, never longer than the depth already held.
    function rebuildSide(levels, top, sz, isBid) {
      const src = Array.isArray(levels) ? levels : [];
      const cap = Math.max(1, src.length);
      const seen = new Set([top]);
      const rest = [];
      for (const lv of src) {
        if (!Array.isArray(lv)) continue;
        const p = lv[0], q = lv[1];
        if (typeof p !== "number" || !isFinite(p) || p <= 0) continue;
        if (typeof q === "number" && (!isFinite(q) || q < 0)) continue;
        if (isBid ? !(p < top) : !(p > top)) continue;
        if (seen.has(p)) continue;
        seen.add(p);
        rest.push(lv);
      }
      rest.sort((x, y) => isBid ? y[0] - x[0] : x[0] - y[0]);
      return [[top, sz]].concat(rest).slice(0, cap);
    }

    function handleRelayFrame(m) {
      if (!m || typeof m !== "object") return;
      if (m.t === "book" && typeof m.raw === "string") {
        const raw = m.raw.trim().toUpperCase().replace(/^IND:/, "");
        if (raw === "BTC" || raw === "ETH" || raw === "SOL") {
          books[raw] = {
            k: raw,
            raw,
            ts: typeof m.ts === "number" ? m.ts : Date.now(),
            b: Array.isArray(m.b) ? m.b : [],
            a: Array.isArray(m.a) ? m.a : [],
          };
          em.emit({ type: "book", sym: raw, book: books[raw], kind: "l2" });
          return;
        }
        if (CORE_IND_MAP.has(raw)) {
          const nKey = "IND:" + raw;
          books[nKey] = {
            k: nKey,
            raw,
            ts: typeof m.ts === "number" ? m.ts : Date.now(),
            b: Array.isArray(m.b) ? m.b : [],
            a: Array.isArray(m.a) ? m.a : [],
          };
          l2base[nKey] = { b: cpLv(books[nKey].b), a: cpLv(books[nKey].a), pb: null, pa: null };
          em.emit({ type: "book", sym: nKey, book: books[nKey], kind: "l2" });
        }
        return;
      }
      if (typeof m.ind_up === "boolean") indUp = m.ind_up;
      if (!m.s || typeof m.s !== "object") {
        if (indUp === false) {
          let flipped = false;
          for (const k of Object.keys(quotes)) {
            if (!quotes[k].stale) { quotes[k].stale = true; quotes[k].kind = "last"; flipped = true; }
          }
          if (flipped || typeof m.ind_up === "boolean") em.emit({ type: "indicative", quotes, indUp, lastRx });
        }
        return;
      }
      const now = Date.now();
      let changed = false;
      for (const [rawKey, v] of Object.entries(m.s)) {
        if (!v || typeof v !== "object" || typeof v.p !== "number" || !isFinite(v.p) || v.p <= 0) continue;
        if (v.fc !== "indicative" && v.k !== "indicative") continue;
        const raw = String(rawKey).trim().toUpperCase().replace(/^IND:/, "");
        const meta = CORE_IND_MAP.get(raw);
        if (!meta) continue;
        const nKey = meta.key;
        const isLast = v.k === "last" || indUp === false;
        const prev = quotes[nKey] ? quotes[nKey].p : null;
        const dec = meta.dec;
        const b = typeof v.b === "number" && isFinite(v.b) && v.b > 0 ? v.b : (quotes[nKey] ? quotes[nKey].b : null);
        const a = typeof v.a === "number" && isFinite(v.a) && v.a > 0 ? v.a : (quotes[nKey] ? quotes[nKey].a : null);
        // Live top-of-book mid keeps Last consistent with Bid/Ask on thin overnight perps
        const mid = (b !== null && a !== null && a >= b) ? +(((b + a) / 2).toFixed(dec)) : null;
        const px = mid !== null ? mid : v.p;
        const o24 = typeof v.o24 === "number" && v.o24 > 0 ? v.o24 : (quotes[nKey] ? quotes[nKey].o24 : null);
        const v24 = typeof v.v24 === "number" && v.v24 > 0 ? v.v24 : (quotes[nKey] ? quotes[nKey].v24 : null);
        const d1 = o24 ? +(((px - o24) / o24) * 100).toFixed(2) : null;
        const tradeStale = !(typeof v.t === "number" && v.t > 1e12 && now - v.t < 60000);
        quotes[nKey] = {
          k: nKey,
          raw,
          p: px,
          last: px,
          tradePx: v.p,
          tradeStale,
          prev: o24,
          o24,
          v24,
          d1,
          b,
          a,
          t: typeof v.t === "number" && v.t > 1e12 ? v.t : now,
          kind: isLast ? "last" : "indicative",
          stale: isLast,
          fc: "indicative",
          feedClass: "indicative",
          rx: now,
          dir: prev !== null ? (px > prev ? 1 : px < prev ? -1 : 0) : 0,
        };
        lastRx = now;
        changed = true;
      }
      if (changed) {
        // Live top-of-book BBO patching: immediately snap row 0 bid/ask when BBO ticks arrive faster than l2Book
        for (const [rawKey, v] of Object.entries(m.s || {})) {
          if (!v || typeof v !== "object") continue;
          const isInd = v.fc === "indicative" || v.k === "indicative" || rawKey.startsWith("IND:");
          if (!isInd) continue;
          const raw = rawKey.trim().toUpperCase().replace(/^IND:/, "");
          if (!CORE_IND_MAP.has(raw)) continue;
          const nKey = "IND:" + raw;
          const bk = books[nKey];
          if (!bk) continue;
          const nb = typeof v.b === "number" && isFinite(v.b) && v.b > 0 ? v.b : null;
          const na = typeof v.a === "number" && isFinite(v.a) && v.a > 0 ? v.a : null;
          // v19 top-of-book sizes ride on the BBO tick; fall back to the existing level size when omitted
          const nbs = typeof v.bsz === "number" && isFinite(v.bsz) && v.bsz > 0 ? v.bsz : null;
          const nas = typeof v.asz === "number" && isFinite(v.asz) && v.asz > 0 ? v.asz : null;
          let patched = false;
          // A top-of-book pair that is locked or crossed is not applied.
          const crossedPair = nb !== null && na !== null && nb >= na;
          if (!crossedPair) {
            if (nb !== null) {
              if (!bk.b || !bk.b.length) { bk.b = [[nb, nbs !== null ? nbs : 1]]; patched = true; }
              else if (bk.b[0][0] !== nb) { bk.b = rebuildSide((l2base[nKey] && l2base[nKey].b.length) ? l2base[nKey].b : bk.b, nb, nbs !== null ? nbs : bk.b[0][1], true); patched = true; }
              else if (nbs !== null && bk.b[0][1] !== nbs) { bk.b = [[nb, nbs]].concat(bk.b.slice(1)); patched = true; }
            }
            if (na !== null) {
              if (!bk.a || !bk.a.length) { bk.a = [[na, nas !== null ? nas : 1]]; patched = true; }
              else if (bk.a[0][0] !== na) { bk.a = rebuildSide((l2base[nKey] && l2base[nKey].a.length) ? l2base[nKey].a : bk.a, na, nas !== null ? nas : bk.a[0][1], false); patched = true; }
              else if (nas !== null && bk.a[0][1] !== nas) { bk.a = [[na, nas]].concat(bk.a.slice(1)); patched = true; }
            }
            const base = l2base[nKey] || (l2base[nKey] = { b: [], a: [], pb: null, pa: null });
            if (nb !== null && bk.b && bk.b.length) base.pb = bk.b[0];
            if (na !== null && bk.a && bk.a.length) base.pa = bk.a[0];
            // One-sided update: keep the opposite side from the last depth snapshot (plus its patched top),
            // then drop opposite-side levels that would lock or cross the new top.
            const oppSide = (side, top, isBid) => {
              const snap = cpLv(base[side]);
              if (top && (!snap.length || snap[0][0] !== top[0])) snap.unshift(top.slice());
              const cap = Math.max(1, snap.length);
              return snap.filter(lv => okPx(lv) && (isBid ? lv[0] < (na !== null ? na : Infinity) : lv[0] > (nb !== null ? nb : -Infinity))).slice(0, cap);
            };
            const okPx = lv => Array.isArray(lv) && typeof lv[0] === "number" && isFinite(lv[0]);
            if (nb !== null && na === null && Array.isArray(bk.a)) {
              const kept = oppSide("a", base.pa, false);
              if (JSON.stringify(kept) !== JSON.stringify(bk.a)) { bk.a = kept; patched = true; }
            }
            if (na !== null && nb === null && Array.isArray(bk.b)) {
              const kept = oppSide("b", base.pb, true);
              if (JSON.stringify(kept) !== JSON.stringify(bk.b)) { bk.b = kept; patched = true; }
            }
            // Two-sided update: restore opposite depth from the snapshot around each new top.
            if (nb !== null && na !== null) {
              if (base.b.length) bk.b = rebuildSide(base.b, nb, bk.b[0][1], true);
              if (base.a.length) bk.a = rebuildSide(base.a, na, bk.a[0][1], false);
            }
          }
          if (patched) {
            bk.ts = Date.now();
            em.emit({ type: "book", sym: nKey, book: bk, kind: "bbo" });
          }
        }
      }
      if (changed || typeof m.ind_up === "boolean") {
        em.emit({ type: "indicative", quotes, indUp, lastRx });
      }
    }

    const PROXY_FOCUS_MAP = {
      SPY: "SP500", SPX: "SP500", ES: "SP500",
      QQQ: "XYZ100", NDX: "XYZ100", NQ: "XYZ100",
      GOLD: "GOLD", GC: "GOLD", WTI: "CL", CL: "CL",
      SILVER: "SILVER", SI: "SILVER", COPPER: "COPPER",
      PLAT: "PLATINUM", BRENT: "BRENTOIL", NG: "NATGAS",
    };

    const candleCache = {};
    let candleEndpointDownUntil = 0;
    const RELAY_HTTP_BASE = String(RELAY_WS_URL || "")
      .replace(/^wss:/i, "https:")
      .replace(/^ws:/i, "http:")
      .replace(/\/v1\/ws.*$/i, "");

    async function loadCandles(rawSym, tf) {
      if (!global.__ATTACHE_CANDLES_V19__) return null;
      const raw = String(rawSym || "").trim().toUpperCase().replace(/^IND:/, "");
      if (!raw || !CORE_IND_MAP.has(raw) || !RELAY_HTTP_BASE) return null;
      const key = raw + "|" + tf;
      const now = Date.now();
      const hit = candleCache[key];
      if (hit && (now - hit.at) < 30000) return hit.bars;
      if (now < candleEndpointDownUntil) return null;
      try {
        const r = await fetch(
          RELAY_HTTP_BASE + "/v1/candles?sym=" + encodeURIComponent(raw) + "&tf=" + encodeURIComponent(tf),
          { cache: "no-store" }
        );
        if (r.status === 404 || r.status === 501) {
          candleEndpointDownUntil = now + 300000;
          return null;
        }
        if (!r.ok) return null;
        const j = await r.json();
        const rawArr = Array.isArray(j && j.bars) ? j.bars : (Array.isArray(j) ? j : null);
        const arr = normRelayBars(rawArr);
        if (arr && arr.length) {
          candleCache[key] = { at: now, bars: arr };
          return arr;
        }
      } catch (e) {}
      return null;
    }

    function focus(sym) {
      if (!relayAdapter || typeof relayAdapter.send !== "function") return;
      const s = typeof sym === "string" ? sym.trim().toUpperCase() : "";
      if (s === "BTC" || s === "ETH" || s === "SOL") {
        relayAdapter.send({ t: "focus", sym: s });
        return;
      }
      const raw = s.startsWith("IND:") ? s.slice(4) : (PROXY_FOCUS_MAP[s] || s);
      relayAdapter.send({ t: "focus", sym: CORE_IND_MAP.has(raw) ? raw : "" });
    }

    function connect() {
      if (mode === "proxy" && relayAdapter && !unsub) {
        unsub = relayAdapter.subscribeRaw(handleRelayFrame);
      }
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
      books: () => books,
      focus,
      loadCandles,
      status: () => {
        if (mode === "hold") return { active: false, label: "On hold" };
        if (mode === "off") return { active: false, label: "Disabled" };
        if (mode === "proxy") {
          const hasData = Object.keys(quotes).length > 0;
          if (indUp && hasData) return { active: true, label: "Overnight proxy live (26 symbols)" };
          if (!indUp && hasData) return { active: false, label: "Overnight stream paused · showing last indicative prints" };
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
      tooltip: "Options positioning snapshot adapter (ready for scheduled chain sync).",
      staleAfterMs: 3600 * 1000,
      subscribe: em.subscribe,
      snapshot: () => ({ chains: {} }),
      status: () => ({ active: false, label: "Adapter ready" }),
      connect: () => {},
      disconnect: () => {},
    };
  }

  // 5) Newsroom adapter (Wire 1 — live push over WebSocket + HTTP fallback poll)
  function createNewsroomAdapter() {
    const em = makeEmitter();
    const STALE_MS = 10 * 60 * 1000;
    const POLL_FALLBACK_MS = 10 * 1000;
    const POLL_BACKSTOP_MS = 30 * 1000;
    const MAX_ITEMS = 150;

    let items = [];
    let updatedAt = null;
    let ws = null;
    let wsOpen = false;
    let pollFailed = false;
    let closed = false;
    let reconnectTimer = null;
    let pollTimer = null;
    let pingTimer = null;
    let backoffMs = 2000;

    function mergeItems(incoming, replaceAll) {
      if (!Array.isArray(incoming)) return;
      const byId = new Map();
      if (!replaceAll) {
        for (const it of items) {
          if (it && it.id) byId.set(String(it.id), it);
        }
      }
      for (const it of incoming) {
        if (!it || !it.id || !it.text) continue;
        byId.set(String(it.id), {
          id: String(it.id),
          ts: String(it.ts || ""),
          text: String(it.text),
          tags: Array.isArray(it.tags) ? it.tags.map(String) : [],
          pinned: Boolean(it.pinned),
        });
      }
      items = Array.from(byId.values())
        .sort((a, b) => (Date.parse(b.ts) || 0) - (Date.parse(a.ts) || 0))
        .slice(0, MAX_ITEMS);
    }

    function applyPayload(doc, replaceAll) {
      if (!doc || typeof doc !== "object") return;
      if (replaceAll && !doc.updated_at && items.length) return;
      if (doc.updated_at) updatedAt = String(doc.updated_at);
      if (Array.isArray(doc.items)) mergeItems(doc.items, replaceAll);
      em.emit({ type: "update", updatedAt, items });
    }

    async function pollOnce() {
      if (closed) return;
      try {
        const r = await fetch(NEWS_API_URL, { cache: "no-store" });
        if (!r.ok) {
          pollFailed = true;
          em.emit({ type: "status" });
          return;
        }
        const doc = await r.json();
        pollFailed = false;
        applyPayload(doc, true);
      } catch (_e) {
        pollFailed = true;
        em.emit({ type: "status" });
      }
    }

    function schedulePoll() {
      if (pollTimer) clearTimeout(pollTimer);
      if (closed) return;
      const wait = wsOpen ? POLL_BACKSTOP_MS : POLL_FALLBACK_MS;
      pollTimer = setTimeout(async () => {
        await pollOnce();
        schedulePoll();
      }, wait);
    }

    function openSocket() {
      if (closed || typeof WebSocket === "undefined") return;
      try {
        ws = new WebSocket(NEWS_WS_URL);
      } catch (_e) {
        wsOpen = false;
        scheduleReconnect();
        return;
      }
      ws.onopen = () => {
        wsOpen = true;
        backoffMs = 2000;
        if (pingTimer) clearInterval(pingTimer);
        pingTimer = setInterval(() => {
          try { if (ws && ws.readyState === 1) ws.send("ping"); } catch (_e) {}
        }, 25000);
        schedulePoll();
        em.emit({ type: "status" });
      };
      ws.onmessage = (ev) => {
        if (!ev || ev.data === "pong") return;
        try {
          const doc = JSON.parse(ev.data);
          if (doc && doc.type === "snapshot") applyPayload(doc, true);
          else if (doc && doc.type === "news") applyPayload(doc, false);
        } catch (_e) {}
      };
      ws.onclose = () => {
        wsOpen = false;
        if (pingTimer) { clearInterval(pingTimer); pingTimer = null; }
        schedulePoll();
        em.emit({ type: "status" });
        scheduleReconnect();
      };
      ws.onerror = () => {
        try { if (ws) ws.close(); } catch (_e) {}
      };
    }

    function scheduleReconnect() {
      if (closed || reconnectTimer) return;
      reconnectTimer = setTimeout(() => {
        reconnectTimer = null;
        openSocket();
      }, backoffMs);
      backoffMs = Math.min(15000, Math.round(backoffMs * 1.6));
    }

    function newsAsOfPT(ms) {
      const p = {};
      new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit", hour12: true })
        .formatToParts(new Date(ms)).forEach(x => { p[x.type] = x.value; });
      return "as of " + p.month + "/" + p.day + " " + p.hour + ":" + p.minute + " " + p.dayPeriod + " PT";
    }

    function status() {
      const updMs = updatedAt ? Date.parse(updatedAt) : NaN;
      const ageMs = Number.isFinite(updMs) ? (Date.now() - updMs) : Infinity;
      const fresh = Number.isFinite(updMs) && ageMs <= STALE_MS;
      const healthy = fresh && (wsOpen || !pollFailed);
      if (healthy) {
        return {
          active: true,
          delayed: false,
          badge: wsOpen ? "LIVE" : "SYNC",
          badgeCls: "fc-partial",
          label: wsOpen ? "Live wire" : "Live wire · 10s sync",
          updatedAt,
        };
      }
      return {
        active: false,
        delayed: true,
        badge: Number.isFinite(updMs) ? newsAsOfPT(updMs) : "awaiting live feed",
        badgeCls: "fc-asof",
        label: Number.isFinite(updMs) ? newsAsOfPT(updMs) + " · >10m since last update" : "awaiting live feed",
        updatedAt,
      };
    }

    return {
      id: "newsroom",
      feedClass: "partial",
      badgeLabel: "WIRE 1",
      tooltip: "Wire 1 live headlines (macro pins first, PT timestamps, no publisher names or outbound links).",
      staleAfterMs: STALE_MS,
      subscribe: em.subscribe,
      snapshot: () => ({ updatedAt, items: items.slice() }),
      status,
      connect: () => {
        closed = false;
        pollOnce();
        openSocket();
        schedulePoll();
      },
      disconnect: () => {
        closed = true;
        wsOpen = false;
        if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
        if (pollTimer) { clearTimeout(pollTimer); pollTimer = null; }
        if (pingTimer) { clearInterval(pingTimer); pingTimer = null; }
        try { if (ws) ws.close(); } catch (_e) {}
        ws = null;
      },
    };
  }

  // 6) Official Filings adapter (direct public-record sec.gov links allowed; pending scheduled sync)
  function createSecFilingsAdapter() {
    const em = makeEmitter();
    return {
      id: "secFilings",
      feedClass: "official",
      badgeLabel: FEED_META.official.badge,
      tooltip: "Official corporate filings and insider reports adapter (direct public-record sec.gov links; pending scheduled sync).",
      staleAfterMs: 6 * 3600 * 1000,
      subscribe: em.subscribe,
      snapshot: () => [],
      status: () => ({ active: false, label: "Official filings wire pending scheduled sync (direct public-record links)" }),
      connect: () => {},
      disconnect: () => {},
    };
  }


  // Symbols that publish partial-venue 5-minute bars (skip requests for others so no missing-file lookups)
  const PARTIAL_BAR_SYMS = new Set(["AAPL", "AMD", "AMZN", "ARM", "AVGO", "BA", "BABA", "BAC", "COIN", "COST", "CRWD", "DIA", "GLD", "GME", "GOOGL", "HOOD", "IBIT", "INTC", "IWM", "JPM", "LLY", "MARA", "META", "MSFT", "MSTR", "MU", "NDXP", "NFLX", "NVDA", "ORCL", "PLTR", "QQQ", "RBLX", "RIVN", "SHOP", "SLV", "SMCI", "SMH", "SOFI", "SOXL", "SPXW", "SPY", "TLT", "TQQQ", "TSLA", "TSM", "UBER", "WMT", "XLE", "XOM"]);

  // 7) Partial-venue intraday bars (5-minute OHLCV from one trading venue; scheduled refresh snapshot)
  function createPartialBarsAdapter() {
    const cache = {};
    const pending = {};
    async function load(sym) {
      const s = String(sym || "").toUpperCase();
      if (!s || s.startsWith("IND:") || !PARTIAL_BAR_SYMS.has(s)) { cache[s] = null; return null; }
      if (s in cache) return cache[s];
      if (pending[s]) return pending[s];
      pending[s] = (async () => {
        try {
          const r = await fetch("../exposure/data/bars/" + encodeURIComponent(s) + ".json", { cache: "no-store" });
          if (!r.ok) { cache[s] = null; return null; }
          const d = await r.json();
          if (!d || !Array.isArray(d.bars)) { cache[s] = null; return null; }
          const bars = d.bars
            .filter(b => b && num0(b.o) && num0(b.h) && num0(b.l) && num0(b.c) && b.t)
            .map(b => [Math.floor(Date.parse(b.t) / 1000), +b.o, +b.h, +b.l, +b.c, num0(b.v) ? +b.v : 0])
            .filter(b => isFinite(b[0]))
            .sort((a, b) => a[0] - b[0]);
          const daily = Array.isArray(d.daily) ? d.daily
            .filter(b => b && b.t && num0(b.c))
            .map(b => [String(b.t).slice(0, 10), +b.o, +b.h, +b.l, +b.c, num0(b.v) ? +b.v : 0]) : [];
          const out = bars.length ? { sym: s, bars, daily, asOf: bars[bars.length - 1][0] } : null;
          cache[s] = out;
          return out;
        } catch (e) {
          cache[s] = null;
          return null;
        } finally {
          delete pending[s];
        }
      })();
      return pending[s];
    }
    const num0 = v => typeof v === "number" && isFinite(v);
    return {
      id: "partialBars",
      feedClass: "partial",
      badgeLabel: "PARTIAL VENUE VOLUME",
      tooltip: "5-minute bars with volume from one trading venue, not consolidated volume across all venues.",
      staleAfterMs: 36 * 3600 * 1000,
      subscribe: () => () => {},
      snapshot: () => cache,
      status: () => ({ ok: true }),
      connect: () => {},
      disconnect: () => {},
      load,
    };
  }

  // 8) Analyst adapter: $0 deterministic rules over real on-screen numbers only.
  // Swappable: a future keyed backend can replace analyze() while keeping the same { bull, bear, risk } shape.
  function createAnalystAdapter() {
    const pct = (a, b) => (typeof a === "number" && typeof b === "number" && b > 0 && isFinite(a) && isFinite(b)) ? ((a / b) - 1) * 100 : null;
    const f = (v, d) => (typeof v === "number" && isFinite(v)) ? v.toLocaleString("en-US", { minimumFractionDigits: d == null ? 2 : d, maximumFractionDigits: d == null ? 2 : d }) : "—";
    const sg = (v, d) => (typeof v === "number" && isFinite(v)) ? ((v > 0 ? "+" : v < 0 ? "-" : "") + f(Math.abs(v), d == null ? 2 : d) + "%") : "—";
    function analyze(c) {
      const bull = [], bear = [], risk = [];
      const d = c.dec;
      if (typeof c.d1 === "number") (c.d1 >= 0 ? bull : bear).push("1D change " + sg(c.d1) + " (last " + f(c.last, d) + " vs prev " + f(c.prev, d) + ").");
      if (typeof c.w1 === "number") (c.w1 >= 0 ? bull : bear).push("1W change " + sg(c.w1) + ".");
      if (typeof c.m3 === "number") (c.m3 >= 0 ? bull : bear).push("3M change " + sg(c.m3) + ".");
      if (typeof c.vwap === "number" && typeof c.last === "number") {
        const dv = pct(c.last, c.vwap);
        (dv >= 0 ? bull : bear).push("Last " + f(c.last, d) + " is " + sg(dv) + " vs " + c.vwapLabel + " " + f(c.vwap, d) + ".");
      } else {
        risk.push("No VWAP / average available for " + c.sym + " on screen.");
      }
      if (typeof c.poc === "number" && typeof c.last === "number") {
        const dp = pct(c.last, c.poc);
        (dp >= 0 ? bull : bear).push("Last is " + sg(dp) + " vs price-profile POC " + f(c.poc, d) + (c.pocLabel ? " (" + c.pocLabel + ")" : "") + ".");
      }
      if (typeof c.ma50 === "number" && typeof c.last === "number") {
        const dm = pct(c.last, c.ma50);
        (dm >= 0 ? bull : bear).push("Last is " + sg(dm) + " vs 50D average " + f(c.ma50, d) + ".");
      }
      if (typeof c.hi52 === "number" && typeof c.lo52 === "number" && typeof c.last === "number") {
        const dh = pct(c.last, c.hi52), dl = pct(c.last, c.lo52);
        bull.push("Distance below 52W high " + f(c.hi52, d) + ": " + sg(dh) + ".");
        bear.push("Distance above 52W low " + f(c.lo52, d) + ": " + sg(dl) + ".");
        if (dh != null && dh > -3) risk.push("Within 3% of the 52W high (" + f(c.hi52, d) + "); watch for rejection.");
        if (dl != null && dl < 5) risk.push("Within 5% of the 52W low (" + f(c.lo52, d) + "); downside cushion is thin.");
      }
      if (typeof c.range === "number") risk.push("Window range " + f(c.range, d) + (typeof c.std === "number" ? ", close Std Dev " + f(c.std, d) : "") + " across " + c.bars + " bars.");
      if (typeof c.vix === "number") {
        const reg = c.vix < 15 ? "calm" : c.vix < 20 ? "normal" : c.vix < 30 ? "elevated" : "high stress";
        risk.push("Volatility index " + f(c.vix, 2) + " (" + reg + " regime" + (typeof c.vixD1 === "number" ? ", " + sg(c.vixD1) + " 1D" : "") + ").");
        if (c.vix >= 20) bear.push("Volatility index " + f(c.vix, 2) + " is in the " + reg + " zone.");
        else bull.push("Volatility index " + f(c.vix, 2) + " is in the " + reg + " zone.");
      }
      if (typeof c.breadthPct === "number") {
        (c.breadthPct >= 50 ? bull : bear).push("Market Monitor breadth: " + c.adv + " up / " + c.dec_ + " down (" + f(c.breadthPct, 0) + "% advancing).");
      }
      if (c.feedBadge) risk.push("Feed class " + c.feedBadge + (c.asOf ? " as of " + c.asOf : "") + ".");
      if (c.partialVol) risk.push("Volume figures use PARTIAL VENUE VOLUME (one venue), not consolidated volume.");
      if (!bull.length) bull.push("No bullish readings available from current screen numbers.");
      if (!bear.length) bear.push("No bearish readings available from current screen numbers.");
      if (!risk.length) risk.push("No risk readings available from current screen numbers.");
      const score = bull.length - bear.length;
      return { mode: "deterministic", bull, bear, risk, tilt: score > 1 ? "BULL TILT" : score < -1 ? "BEAR TILT" : "MIXED" };
    }
    return {
      id: "analyst",
      mode: "deterministic",
      badgeLabel: "RULE-BASED · $0",
      tooltip: "Deterministic rule cards quoting numbers already shown on screen. No external calls, no orders.",
      analyze,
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
      const partialBars = createPartialBarsAdapter();
      const analyst = createAnalystAdapter();
      return { snapshotJson, relay, indicativePerps, delayedOptions, newsroom, secFilings, partialBars, analyst };
    },
  };
})(window);
