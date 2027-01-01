/* Attaché real-time market ticks: ONE shared connection per browser tab.
   Every widget on the page subscribes to window.AttacheFuturesRT instead of opening its own socket or poll.
   Source: a public read-only tick endpoint on the trades service (config below). Until it exists, or while it is
   missing, stale (exchange time older than 20 s while futures hours are open) or failing, every widget keeps the
   values it already shows from the site's own bars and quotes.
   Exposes: subscribe(fn) -> unsubscribe, get(sym) -> {p,t,fresh,root,feed,age_ms,candle}|null, candle(sym), status(), cmeOpen(), rootOf(s).
   Events: window 'attache:futrt' with detail {type:'tick'|'state', status}. Pauses while the tab is hidden. */
(() => {
  try {
    if (window.AttacheFuturesRT) return;
    const CFG = Object.assign({
      base: "https://attache-trades-webhook.shlomoyuckenfutz.workers.dev",
      httpPath: "/public/ticks",
      mode: "http",            /* HTTP only: one /public/ticks poll per cycle for all symbols */
      pollMs: 2000,            /* every 2s while tab is visible */
      timeoutMs: 6000,
      staleMs: 20000,
      missRetryMs: 120000,
      errBaseMs: 10000,        /* backoff 10s -> 20s -> 30s on errors */
      errMaxMs: 30000
    }, window.ATTACHE_FUTURES_RT_CONFIG || {});
    CFG.pollMs = Math.max(2000, +CFG.pollMs || 2000);

    const num = x => typeof x === "number" && isFinite(x);
    const ROOT = {
      ES: "ES", "/ES": "ES", "ES=F": "ES",
      MES: "MES", "/MES": "MES", "MES=F": "MES", MES_CONTRACT: "MES",
      NQ: "NQ", "/NQ": "NQ", "NQ=F": "NQ",
      MNQ: "MNQ", "/MNQ": "MNQ", "MNQ=F": "MNQ", MNQ_CONTRACT: "MNQ",
      SPX: "SPX", "$SPX": "SPX", SPY: "SPY", QQQ: "QQQ", VIX: "VIX", "$VIX": "VIX",
      GC: "GC", "/GC": "GC", GOLD: "GC",
      CL: "CL", "/CL": "CL", OIL: "CL", WTI: "CL",
      BTC: "BTC", "/BTC": "BTC"
    };
    const SYMS = ["ES", "NQ", "MES", "MNQ", "SPX", "SPY", "QQQ", "VIX", "GC", "CL", "BTC"];
    const rootOf = s => {
      if (s == null) return null;
      let k = String(s).trim().toUpperCase();
      if (ROOT[k]) return ROOT[k];
      k = k.replace(/^\//, "");
      const m = k.match(/^(ES|NQ|MES|MNQ|GC|CL|BTC)[FGHJKMNQUVXZ]\d{1,2}$/);
      if (m) return ROOT[m[1]];
      return ROOT[k] || null;
    };

    /* ---- Equity index futures hours, Pacific time ---- */
    const HOL = { "2026-01-01": 1, "2026-04-03": 1, "2026-12-25": 1, "2027-01-01": 1, "2027-03-26": 1, "2027-12-24": 1, "2027-12-25": 1 };
    const PTF = new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit", weekday: "short", hour: "2-digit", minute: "2-digit", hour12: false });
    function ptParts(ms) {
      const o = {}; PTF.formatToParts(new Date(ms)).forEach(p => { o[p.type] = p.value; });
      let hr = +o.hour; if (hr === 24) hr = 0;
      return { wd: { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }[o.weekday], hr, iso: o.year + "-" + o.month + "-" + o.day };
    }
    function cmeOpen(ms) {
      const p = ptParts(ms == null ? Date.now() : ms);
      if (HOL[p.iso] || p.wd === 6) return false;
      if (p.wd === 0) return p.hr >= 15;
      if (p.wd === 5) return p.hr < 14;
      return !(p.hr >= 14 && p.hr < 15);
    }
    function tsMs(v) {
      if (v == null || v === "") return null;
      if (typeof v === "number" || /^\d+(\.\d+)?$/.test(String(v))) {
        let n = +v; if (n < 1e11) n *= 1000; else if (n > 1e14) n /= 1000;
        return isFinite(n) ? n : null;
      }
      let s = String(v).trim();
      const m = s.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}(?:\.\d+)?))?\s*(PST|PDT|PT)?$/);
      if (m && m[7]) return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4] + (m[7] === "PDT" ? 7 : 8), +m[5], +(m[6] || 0));
      if (m && !/[zZ]|[+-]\d\d:?\d\d$/.test(s)) s = s.replace(" ", "T") + "Z";
      const t = Date.parse(s);
      return isFinite(t) ? t : null;
    }

    /* ---- state ---- */
    const S = { ES: null, NQ: null, MES: null, MNQ: null, SPX: null, SPY: null, QQQ: null, VIX: null, GC: null, CL: null, BTC: null };
    const C = { ES: [], NQ: [], MES: [], MNQ: [], SPX: [], SPY: [], QQQ: [], VIX: [], GC: [], CL: [], BTC: [] };
    const subs = new Set();
    const st = {
      transport: null, state: "idle", httpMissingUntil: 0, lastOk: 0, errors: 0,
      polls: 0, msgs: 0, conns: 0, timer: 0, polling: false, paused: false, lastFresh: false
    };

    const P_KEYS = ["last", "price", "p", "mark", "last_price", "lastPrice", "px", "close"];
    const T_KEYS = [
      "exchange_time", "exchange_ts", "exchange_ts_utc", "exch_time", "exch_ts", "trade_time", "trade_ts",
      "quote_ts_utc", "quote_time", "ts_utc", "ts", "t", "time", "timestamp",
      "quote_ts_pt", "trade_time_pt", "quote_time_pt", "trade_time_utc", "quote_time_utc"
    ];
    function pick(o, keys) { for (let i = 0; i < keys.length; i++) { const k = keys[i]; if (o[k] !== undefined && o[k] !== null && o[k] !== "") return o[k]; } return null; }
    function pickTime(o) {
      let best = null;
      for (let i = 0; i < T_KEYS.length; i++) {
        const t = tsMs(o[T_KEYS[i]]);
        if (t != null && (best == null || t > best)) best = t;
      }
      return best;
    }
    function readOne(root, v, fallbackT) {
      if (v == null) return;
      let p = null, t = null;
      let invalid = false;
      if (typeof v === "number") p = v;
      else if (typeof v === "object") {
        const pv = pick(v, P_KEYS); p = typeof pv === "string" ? parseFloat(pv) : pv;
        t = pickTime(v);
        if (v.stale === true || v.closed === true || (v.fallback === true && v.feed !== "stream")) invalid = true;
      }
      if (!num(p) || p <= 0) return;
      if (t == null) t = fallbackT;
      if (t == null) return;
      const cur = S[root];
      if (cur && !cur.invalid && !invalid && t < cur.t) return;
      const changed = !cur || cur.p !== p || cur.t !== t || !!cur.invalid !== invalid;
      const feed = (v && typeof v === "object" && v.feed) ? String(v.feed) : null;
      const age = (v && typeof v === "object" && typeof v.age_ms === "number" && isFinite(v.age_ms)) ? v.age_ms : null;
      S[root] = { p, t, rx: Date.now(), feed, age_ms: age, invalid };
      if (changed && !invalid) addCandle(root, t, p);
    }
    function addCandle(root, t, p) {
      const m = Math.floor(t / 60000) * 60000, a = C[root], x = a[a.length - 1];
      if (x && m < x.t) return;
      if (x && m === x.t) { x.c = p; if (p > x.h) x.h = p; if (p < x.l) x.l = p; x.n++; }
      else { a.push({ t: m, o: p, h: p, l: p, c: p, n: 1 }); if (a.length > 240) a.splice(0, a.length - 240); }
    }
    function ingest(j) {
      if (!j || typeof j !== "object" || j.ok === false) return false;
      const topT = null;
      let src = j;
      const containers = ["ticks", "quotes", "marks", "symbols", "data", "futures"];
      for (let i = 0; i < containers.length; i++) {
        const k = containers[i];
        if (j[k] && typeof j[k] === "object") { src = j[k]; break; }
      }
      const before = SYMS.map(rt => S[rt] ? (S[rt].p + "@" + S[rt].t + ":" + (S[rt].feed || "") + ":" + !!S[rt].invalid) : "").join("|");
      if (Array.isArray(src)) {
        src.forEach(r => { if (r && typeof r === "object") { const rt = rootOf(r.symbol || r.sym || r.instrument || r.root || r.key); if (rt) readOne(rt, r, topT); } });
      } else {
        Object.keys(src).forEach(k => {
          if (k === "/MES" || k === "/MNQ") return;
          const rt = rootOf(k); if (rt) readOne(rt, src[k], topT);
        });
        if (src.MES_CONTRACT) readOne("MES", src.MES_CONTRACT, topT);
        else if (src["/MES"]) readOne("MES", src["/MES"], topT);
        if (src.MNQ_CONTRACT) readOne("MNQ", src.MNQ_CONTRACT, topT);
        else if (src["/MNQ"]) readOne("MNQ", src["/MNQ"], topT);
      }
      if (!Array.isArray(src)) {
        ["ES", "NQ", "MES", "MNQ", "SPX", "SPY", "QQQ", "GC", "CL", "BTC"].forEach(rt => {
          const keys = rt === "MES" ? ["MES_CONTRACT", "MES"] : rt === "MNQ" ? ["MNQ_CONTRACT", "MNQ"] : ["/" + rt, rt, rt.toLowerCase(), rt + "=F"];
          let k = null;
          for (let i = 0; i < keys.length; i++) { if (src[keys[i]] && typeof src[keys[i]] === "object") { k = keys[i]; break; } }
          if (!k) return;
          const q = src[k];
          const bad = q.stale === true || q.closed === true || (q.fallback === true && q.feed !== "stream");
          if (S[rt] && bad) S[rt].invalid = true;
        });
      }
      st.lastOk = Date.now();
      const after = SYMS.map(rt => S[rt] ? (S[rt].p + "@" + S[rt].t + ":" + (S[rt].feed || "") + ":" + !!S[rt].invalid) : "").join("|");
      emit(before !== after ? "tick" : "state");
      return true;
    }

    function freshRoot(rt) {
      const v = S[rt]; if (!v || v.invalid) return false;
      const now = Date.now();
      if (v.t > now + 60000) return false;
      if (v.feed) {
        if (v.feed !== "stream") return false;
        const age = (v.age_ms == null ? (now - v.t) : v.age_ms + (now - v.rx));
        return age <= CFG.staleMs;
      }
      if (rt === "BTC") return now - v.t <= CFG.staleMs;
      if (rt === "SPX" || rt === "SPY" || rt === "QQQ" || rt === "VIX") {
        const p = ptParts(now);
        const rth = p.wd >= 1 && p.wd <= 5 && !HOL[p.iso] && p.hr >= 6 && p.hr < 13;
        if (!rth) return false;
      } else if (!cmeOpen(now)) return false;
      return now - v.t <= CFG.staleMs;
    }
    function anyFresh() { return SYMS.some(freshRoot); }
    function pub(rt) {
      const v = S[rt]; if (!v) return null;
      const a = C[rt], c = a[a.length - 1];
      return { p: v.p, t: v.t, fresh: freshRoot(rt), root: rt, feed: v.feed || null, age_ms: v.age_ms, candle: c ? Object.assign({}, c) : null };
    }
    function snapshot() {
      const q = {};
      const aliases = {};
      for (let i = 0; i < SYMS.length; i++) {
        const rt = SYMS[i];
        const v = pub(rt);
        q[rt] = v;
        aliases[rt.toLowerCase()] = v;
      }
      return Object.assign({
        state: st.state, transport: st.transport, fresh: anyFresh(), es: q.ES, nq: q.NQ, q,
        polls: st.polls, msgs: st.msgs, conns: st.conns, errors: st.errors, mode: CFG.mode
      }, aliases);
    }
    function emit(type) {
      const snap = snapshot();
      subs.forEach(fn => { try { fn(snap, type); } catch (e) {} });
      try { window.dispatchEvent(new CustomEvent("attache:futrt", { detail: { type, status: snap } })); } catch (e) {}
      st.lastFresh = snap.fresh;
    }

    /* ---- single HTTP poll loop, paused when hidden, backoff 10s-30s on errors ---- */
    const httpUrl = () => CFG.base.replace(/\/$/, "") + CFG.httpPath;
    function later(ms) { clearTimeout(st.timer); if (st.paused || document.hidden) return; st.timer = setTimeout(step, ms); }
    function errBackoff() {
      const n = Math.max(0, Math.min(st.errors - 1, 2));
      return Math.min(CFG.errMaxMs, CFG.errBaseMs * Math.pow(2, n));
    }
    function step() {
      if (st.paused || document.hidden || CFG.mode === "off") return;
      const now = Date.now();
      if (now < st.httpMissingUntil) { later(Math.max(1000, st.httpMissingUntil - now)); return; }
      poll();
    }
    function poll() {
      if (st.polling) return;
      st.polling = true;
      st.polls++;
      const ac = (typeof AbortController === "function") ? new AbortController() : null;
      let timedOut = false;
      const to = setTimeout(() => { timedOut = true; if (ac) { try { ac.abort(); } catch (e) {} } }, CFG.timeoutMs);
      fetch(httpUrl(), { cache: "no-store", signal: ac ? ac.signal : undefined }).then(r => {
        if (r.status === 404 || r.status === 405 || r.status === 501) throw { missing: true };
        if (!r.ok) throw {};
        return r.json();
      }).then(j => {
        clearTimeout(to); st.polling = false;
        if (timedOut) { later(errBackoff()); return; }
        st.transport = "http"; st.state = "ok"; st.errors = 0;
        ingest(j);
        later(CFG.pollMs);
      }).catch(e => {
        clearTimeout(to); st.polling = false;
        st.errors++;
        if (e && e.missing) { st.httpMissingUntil = Date.now() + CFG.missRetryMs; st.state = "missing"; }
        else { st.state = "failing"; }
        emit("state");
        later(e && e.missing ? CFG.missRetryMs : errBackoff());
      });
    }
    function pause() {
      st.paused = true; clearTimeout(st.timer);
    }
    function resume() {
      st.paused = false; step(); emit("state");
    }
    document.addEventListener("visibilitychange", () => { if (document.hidden) pause(); else resume(); });
    window.addEventListener("pagehide", pause);
    window.addEventListener("pageshow", () => { if (!document.hidden) resume(); });
    setInterval(() => {
      if (document.hidden) return;
      const f = anyFresh();
      if (f !== st.lastFresh) emit("state");
    }, 2000);

    window.AttacheFuturesRT = {
      config: CFG,
      subscribe(fn) { if (typeof fn !== "function") return () => {}; subs.add(fn); try { fn(snapshot(), "state"); } catch (e) {} return () => subs.delete(fn); },
      get(sym) { try { const rt = rootOf(sym); return rt ? pub(rt) : null; } catch (e) { return null; } },
      candle(sym) { try { const g = this.get(sym); return g ? g.candle : null; } catch (e) { return null; } },
      candles(sym) { try { const rt = rootOf(sym); return rt ? C[rt].map(c => Object.assign({}, c)) : []; } catch (e) { return []; } },
      status: snapshot,
      cmeOpen,
      rootOf
    };
    if (document.hidden) st.paused = true; else step();
  } catch (e) {}
})();
