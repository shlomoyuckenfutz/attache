// Interactive Command Center live candlestick chart (Attaché).
// Renders real 5-minute session candles, Key Levels, 15m ORB, Attaché Perches, and completed-bar Session Sweep + SMT,
// updating the forming candle and live readouts smoothly from the live signal stream with clean fallback to baseline.
(() => {
  try {
    const root = document.getElementById("liveChart");
    const dataEl = document.getElementById("cc-chart-d");
    if (!root || !dataEl) return;
    let DATA;
    try { DATA = JSON.parse(dataEl.textContent || "{}"); } catch (e) { return; }
    const SYMS = (DATA.order || []).filter(s => DATA.syms && DATA.syms[s]);
    if (!SYMS.length) return;

    const C = {
      bg: "#0d0f12",
      grid: "#1b1f27",
      axis: "#2a303c",
      muted: "#8a93a6",
      bull: "#26a69a",
      bear: "#ef5350",
      pivot: "#d9a441",
      blue: "#5b8def",
      white: "#e8ecf1",
    };
    const BAR_MS = 300000;
    const FLASH_MS = 520;
    const FONT = "'IBM Plex Mono',ui-monospace,Menlo,Consolas,monospace";
    const BIAS_CLS = { BULLISH: "up", BEARISH: "dn", NEUTRAL: "mut" };
    const ORB_MAP = {
      above: ["ORB BREAKOUT", "up"],
      below: ["ORB BREAKDOWN", "dn"],
      inside: ["INSIDE ORB", "amb"],
      forming: ["ORB FORMING", "mut"],
    };

    const num = x => typeof x === "number" && isFinite(x);
    const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
    const fmt = (x, d = 2) => num(x) ? x.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d }) : "—";
    const fmtSigned = (x, d = 2) => !num(x) ? "—" : (x > 0 ? "+" : x < 0 ? "−" : "") + Math.abs(x).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
    const ptLabel = ms => {
      try {
        const s = new Date(ms).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", hour12: false, timeZone: "America/Los_Angeles" });
        const parts = s.split(":");
        const h = parseInt(parts[0], 10);
        const h12 = h === 0 ? 12 : h > 12 ? h - 12 : h;
        return h12 + ":" + parts[1];
      } catch (e) { return ""; }
    };

    // Per-symbol mutable runtime state (candles cloned from baseline so restore is exact)
    const state = {};
    SYMS.forEach(sym => {
      const b = DATA.syms[sym];
      state[sym] = {
        base: b,
        candles: (b.bars || []).map(r => ({ t: r[0], o: r[1], h: r[2], l: r[3], c: r[4], r: Math.max(0, r[5] != null ? r[5] : r[2] - r[3]) })),
        last: num(b.px) ? b.px : (b.bars && b.bars.length ? b.bars[b.bars.length - 1][4] : null),
        isLast: false,
        livePx: false,
        orb: b.orb ? Object.assign({}, b.orb) : null,
        orbState: b.orb_state || "",
        smt: [],
        pxFlash: { dir: 0, at: 0 },
        liveM1: [],
      };
    });
    function noteM1(st, t, o, h, l, c) {
      if (!num(t)) return;
      const m = Math.floor(t / 60000) * 60000, a = st.liveM1, x = a[a.length - 1];
      if (x && x.t === m) { x.h = Math.max(x.h, h); x.l = Math.min(x.l, l); x.c = c; }
      else if (!x || m > x.t) { a.push({ t: m, o, h, l, c }); if (a.length > 600) a.splice(0, a.length - 600); }
    }
    function mergedM1(st, rows) {
      const m1 = rows.map(r => ({ t: r[0], o: r[1], h: r[2], l: r[3], c: r[4] }));
      const lastT = m1.length ? m1[m1.length - 1].t : -Infinity;
      st.liveM1.forEach(x => { if (x.t > lastT) m1.push({ t: x.t, o: x.o, h: x.h, l: x.l, c: x.c }); });
      return m1;
    }

    let active = SYMS[0];
    const toggles = { levels: true, orb: true, zones: true, smt: true };
    let hover = null;
    let liveSig = null;
    let prevScore = null;
    let rafId = 0;


    // ===== Attaché Perches: multi-timeframe wick money boxes + A+ gold overlap =====
    // Port of the published Attaché Perches zone math (defaults): swing 5 left / 3 right, min wick 35% of the
    // candle, 5m/3m cap 0.50 x ATR, 30m cap 0.50 x 30m ATR, max 1 merged zone per side, today only,
    // zones removed on a confirmed close through them, gold where an active 5m box overlaps an active 30m box.
    const PQ = { swL: 5, swR: 3, wickMin: 0.35, cap30: 0.5, wzCap: 0.5, maxN: 1 };
    function aggTF(m1, mins) {
      const span = mins * 60000, out = [];
      let cur = null;
      for (let i = 0; i < m1.length; i++) {
        const b = m1[i], k = Math.floor(b.t / span) * span;
        if (!cur || cur.t !== k) { cur = { t: k, o: b.o, h: b.h, l: b.l, c: b.c, end: k + span }; out.push(cur); }
        else { cur.h = Math.max(cur.h, b.h); cur.l = Math.min(cur.l, b.l); cur.c = b.c; }
      }
      return out;
    }
    function atrW(bars, len) {
      const out = new Array(bars.length).fill(NaN);
      let prev = NaN, sum = 0;
      for (let i = 0; i < bars.length; i++) {
        const b = bars[i];
        const tr = i === 0 ? b.h - b.l : Math.max(b.h - b.l, Math.abs(b.h - bars[i - 1].c), Math.abs(b.l - bars[i - 1].c));
        if (i < len) { sum += tr; if (i === len - 1) { prev = sum / len; out[i] = prev; } }
        else { prev = (prev * (len - 1) + tr) / len; out[i] = prev; }
      }
      return out;
    }
    // Pivot confirmed at bar c (pivot candle c - sr); value exposed one bar later with the pivot candle's OHLC/ATR/time.
    function pivPack(bars, atr) {
      const n = bars.length, sl = PQ.swL, sr = PQ.swR;
      const confH = new Array(n).fill(false), confL = new Array(n).fill(false);
      for (let p = sl; p + sr < n; p++) {
        let isH = true, isL = true;
        for (let k = p - sl; k <= p + sr; k++) {
          if (k === p) continue;
          if (bars[k].h >= bars[p].h) isH = false;
          if (bars[k].l <= bars[p].l) isL = false;
        }
        confH[p + sr] = isH; confL[p + sr] = isL;
      }
      const ev = [];
      for (let j = 1; j < n; j++) {
        const c = j - 1, p = c - sr;
        if (p < 0) { ev.push(null); continue; }
        ev[j] = { pH: confH[c], pL: confL[c], h: bars[p].h, l: bars[p].l, o: bars[p].o, c: bars[p].c, a: atr[p], t: bars[p].t, prevT: bars[c].t };
      }
      return ev;
    }
    function pushZ(a, t, b, l) {
      if (!(t > b)) return;
      for (let i = 0; i < a.length; i++) if (a[i].l === l) return;
      a.push({ t, b, l });
      if (a.length > 40) a.shift();
    }
    function addPivZone(R, G, e, cap, close) {
      if (!e || !num(e.a)) return;
      const rr = Math.max(e.h - e.l, 1e-9);
      if (e.pH) {
        const bt = Math.max(e.o, e.c);
        if ((e.h - bt) / rr >= PQ.wickMin && close <= e.h) pushZ(R, e.h, cap > 0 ? Math.max(bt, e.h - cap * e.a) : bt, e.t);
      }
      if (e.pL) {
        const bb = Math.min(e.o, e.c);
        if ((bb - e.l) / rr >= PQ.wickMin && close >= e.l) pushZ(G, cap > 0 ? Math.min(bb, e.l + cap * e.a) : bb, e.l, e.t);
      }
    }
    function mergeZ(a, maxN) {
      const o = [];
      for (let k = 0; k < a.length; k++) {
        const z = a[a.length - 1 - k];
        let merged = false;
        for (let j = 0; j < o.length; j++) {
          if (!merged && z.b <= o[j].t && z.t >= o[j].b) {
            o[j] = { t: Math.max(z.t, o[j].t), b: Math.min(z.b, o[j].b), l: Math.min(z.l, o[j].l) };
            merged = true;
          }
        }
        if (!merged && o.length < maxN) o.push({ t: z.t, b: z.b, l: z.l });
      }
      return o;
    }
    function goldOvl(a5, a30) {
      const g = [];
      for (let i = 0; i < a5.length; i++) for (let j = 0; j < a30.length; j++) {
        if (a5[i].b <= a30[j].t && a5[i].t >= a30[j].b && !g.some(x => x.l === a30[j].l)) g.push({ t: a30[j].t, b: a30[j].b, l: a30[j].l });
      }
      return g;
    }
    function dayKeyOf(ms, h24) {
      // trading day: ET calendar day; 24/7 symbols roll at 18:00 ET (start of the next trading day)
      try {
        const d = new Date(ms + (h24 ? 6 * 3600000 : 0));
        return d.toLocaleDateString("en-CA", { timeZone: "America/New_York" });
      } catch (e) { return ""; }
    }
    function perchesOf(sym) {
      const st = state[sym], b = st.base;
      const covers = b.mx && b.mx.length && st.candles.length && b.mx[0][0] <= st.candles[0].t;
      const src = (sym === "ES" && covers ? b.mx : b.m1) || [];
      const empty = { r30: [], g30: [], r5: [], g5: [], r3: [], g3: [], goldP: [], goldC: [] };
      const m1 = mergedM1(st, src);
      if (m1.length < 20) return empty;
      const cs = st.candles;
      if (!cs.length) return empty;
      // Chart bars = real 5m candles (pipeline + live). Each chart bar's close is the chart "close" used by the zone math.
      const chart = cs.map((c, i) => ({ t: c.t, c: c.c, end: c.t + BAR_MS }));
      const dataEnd = m1[m1.length - 1].t + 60000;
      const mk = (mins) => {
        const bars = aggTF(m1, mins);
        return { bars, ev: pivPack(bars, atrW(bars, 14)), span: mins * 60000 };
      };
      const T5 = mk(5), T3 = mk(3), T30 = mk(30);
      // Value of an HTF pack as seen on a 5m chart bar.
      // lookahead_off (5m, 3m): the latest HTF bar that has closed by this chart bar's close.
      // lookahead_on (30m): the HTF bar containing this chart bar, once that HTF bar is complete (historical),
      //   otherwise the latest completed HTF bar (realtime).
      const seen = (TF, cb, lookOn) => {
        const bars = TF.bars;
        let idx = -1;
        if (lookOn) {
          const k = Math.floor(cb.t / TF.span) * TF.span;
          for (let j = 0; j < bars.length; j++) if (bars[j].t === k) { idx = j; break; }
          if (idx >= 0 && bars[idx].end > dataEnd) idx = -1;
          if (idx < 0) for (let j = bars.length - 1; j >= 0; j--) if (bars[j].end <= cb.end) { idx = j; break; }
        } else {
          for (let j = bars.length - 1; j >= 0; j--) if (bars[j].end <= cb.end) { idx = j; break; }
        }
        return idx;
      };
      const Z = { eR: [], eG: [], d5R: [], d5G: [], d3R: [], d3G: [] };
      let prevDay = null, curDayT = null, keepFromT = null;
      let last5 = -2, last3 = -2, last30 = -2;
      const futDay = sym === "ES" || !!b.h24;
      for (let i = 0; i < chart.length; i++) {
        const cb = chart[i];
        const dk = dayKeyOf(cb.t, futDay);
        if (prevDay !== null && dk !== prevDay) {
          keepFromT = curDayT; curDayT = cb.t;
          if (keepFromT != null) {
            [Z.eR, Z.eG, Z.d5R, Z.d5G, Z.d3R, Z.d3G].forEach(a => {
              for (let k = a.length - 1; k >= 0; k--) if (a[k].l < keepFromT) a.splice(k, 1);
            });
          }
        } else if (prevDay === null) curDayT = cb.t;
        prevDay = dk;
        const i5 = seen(T5, cb, false), i3 = seen(T3, cb, false), i30 = seen(T30, cb, true);
        if (i30 !== last30) { if (last30 !== -2 && i30 >= 0) addPivZone(Z.eR, Z.eG, T30.ev[i30], PQ.cap30, cb.c); last30 = i30; }
        if (i5 !== last5) { if (last5 !== -2 && i5 >= 0) addPivZone(Z.d5R, Z.d5G, T5.ev[i5], PQ.wzCap, cb.c); last5 = i5; }
        if (i3 !== last3) { if (last3 !== -2 && i3 >= 0) addPivZone(Z.d3R, Z.d3G, T3.ev[i3], PQ.wzCap, cb.c); last3 = i3; }
        const confirmed = !(st.livePx && i === chart.length - 1);
        if (confirmed) {
          const cl = cb.c;
          [[Z.eR, true], [Z.d5R, true], [Z.d3R, true], [Z.eG, false], [Z.d5G, false], [Z.d3G, false]].forEach(([a, red]) => {
            for (let k = a.length - 1; k >= 0; k--) if ((red && cl > a[k].t) || (!red && cl < a[k].b)) a.splice(k, 1);
          });
        }
      }
      const m30R = mergeZ(Z.eR, PQ.maxN), m30G = mergeZ(Z.eG, PQ.maxN);
      const m5R = mergeZ(Z.d5R, PQ.maxN), m5G = mergeZ(Z.d5G, PQ.maxN);
      const m3R = mergeZ(Z.d3R, PQ.maxN), m3G = mergeZ(Z.d3G, PQ.maxN);
      return { r30: m30R, g30: m30G, r5: m5R, g5: m5G, r3: m3R, g3: m3G, goldP: goldOvl(m5R, m30R), goldC: goldOvl(m5G, m30G) };
    }

    // ===== Session Sweep + SMT =====
    // Port of the published Attaché Session Sweep + SMT math: Asia (20:00-00:00 ET) and London (02:00-05:00 ET)
    // highs/lows frozen at session end; a sweep pierces the level by >= 1 tick and closes back within 1 bar;
    // SMT = the chart swept a session level while the paired symbol did not pierce its own level within 3 bars
    // (leader), or the pair swept while the chart did not pierce its own (laggard). Trading day starts 18:00 ET.
    const SQ = { pierceT: 1, confirmN: 1, smtTol: 3 };
    function etMin(ms) {
      const s = new Date(ms).toLocaleString("en-US", { timeZone: "America/New_York", hour12: false, hour: "2-digit", minute: "2-digit" });
      const p = s.split(":"); return (parseInt(p[0], 10) % 24) * 60 + parseInt(p[1], 10);
    }
    function sessTrack(bars, a, z) {
      // returns per bar frozen high/low (available once the session has ended)
      const out = []; let h = NaN, l = NaN, fh = NaN, fl = NaN, prevIn = false, prevM = 0;
      for (let i = 0; i < bars.length; i++) {
        const m = etMin(bars[i].t);
        const td = i > 0 && m >= 1080 && prevM < 1080;
        if (td) { h = NaN; l = NaN; fh = NaN; fl = NaN; }
        const inS = z > a ? (m >= a && m < z) : (m >= a || m < z);
        if (inS && !prevIn) { h = bars[i].h; l = bars[i].l; }
        else if (inS) { h = Math.max(isNaN(h) ? bars[i].h : h, bars[i].h); l = Math.min(isNaN(l) ? bars[i].l : l, bars[i].l); }
        if (!inS && prevIn) { fh = h; fl = l; }
        prevIn = inS; prevM = m;
        out.push({ fh, fl });
      }
      return out;
    }
    function lvlSM(bars, lvls, isH, tol) {
      const out = []; let st = 0, pend = 0, lastLv = NaN;
      for (let i = 0; i < bars.length; i++) {
        const lv = lvls[i]; let sw = false;
        if (isNaN(lv)) st = 0;
        else if (isNaN(lastLv)) { st = 0; pend = 0; }
        lastLv = lv;
        if (!isNaN(lv)) {
          const pierce = isH ? bars[i].h > lv + tol : bars[i].l < lv - tol;
          const back = isH ? bars[i].c <= lv : bars[i].c >= lv;
          if (st === 0 && pierce) { st = 1; pend = i; }
          if (st === 1) {
            if (back) { st = 2; sw = true; }
            else if (i >= pend + SQ.confirmN - 1) st = 3;
          }
        }
        out.push({ sw, pierce: !isNaN(lv) && (isH ? bars[i].h > lv + tol : bars[i].l < lv - tol), lv });
      }
      return out;
    }
    function sweepModel(m1, tick, completedUntil) {
      const bars = aggTF(m1, 5).filter(b => b.t + BAR_MS <= completedUntil);
      const tol = SQ.pierceT * tick;
      const A = sessTrack(bars, 1200, 0), L = sessTrack(bars, 120, 300);
      const r = {
        bars,
        AH: lvlSM(bars, A.map(x => x.fh), true, tol), AL: lvlSM(bars, A.map(x => x.fl), false, tol),
        LH: lvlSM(bars, L.map(x => x.fh), true, tol), LL: lvlSM(bars, L.map(x => x.fl), false, tol),
      };
      return r;
    }
    function winAny(arr, i, key) {
      for (let k = Math.max(0, i - SQ.smtTol); k <= i; k++) if (arr[k] && arr[k][key]) return true;
      return false;
    }
    function sessionSweepOf(sym) {
      const st = state[sym], b = st.base;
      const src = (sym === "ES" && b.mx && b.mx.length ? b.mx : b.m1) || [];
      const m1 = mergedM1(st, src);
      const out = [];
      if (m1.length < 10) return out;
      const cs = st.candles;
      const completedUntil = st.livePx && cs.length ? cs[cs.length - 1].t : (cs.length ? cs[cs.length - 1].t + BAR_MS : Infinity);
      const tick = b.tick || 0.01;
      const M = sweepModel(m1, tick, completedUntil);
      const pairKey = sym === "SPY" ? "QQQ" : sym === "QQQ" ? "SPY" : sym === "ES" ? "NQ" : null;
      let P = null, pIdx = null;
      if (pairKey) {
        const psrc = pairKey === "NQ" ? (DATA.pair_nq || []) : ((DATA.syms[pairKey] || {}).m1 || []);
        const pst = pairKey === "NQ" ? null : state[pairKey];
        const pm1 = pst ? mergedM1(pst, psrc) : psrc.map(r => ({ t: r[0], o: r[1], h: r[2], l: r[3], c: r[4] }));
        if (pm1.length >= 10) {
          P = sweepModel(pm1, tick, Infinity);
          pIdx = {}; P.bars.forEach((x, i) => { pIdx[x.t] = i; });
        }
      }
      const names = { AH: "Asia high", AL: "Asia low", LH: "London high", LL: "London low" };
      const idxOf = t => { for (let i = 0; i < cs.length; i++) if (cs[i].t === t) return i; return -1; };
      for (let i = 0; i < M.bars.length; i++) {
        const t = M.bars[i].t, ci = idxOf(t);
        if (ci < 0) continue;
        ["AH", "LH", "AL", "LL"].forEach(key => {
          const hi = key[1] === "H";
          const me = M[key][i];
          let smt = false, lag = false;
          if (P && pIdx && pIdx[t] != null) {
            const j = pIdx[t], pe = P[key][j];
            if (me.sw && !isNaN(pe.lv) && !winAny(P[key], j, "pierce")) smt = true;
            if (pe.sw && !isNaN(me.lv) && !winAny(M[key], i, "pierce")) lag = true;
          }
          if (me.sw) out.push({ i: ci, p: hi ? M.bars[i].h : M.bars[i].l, dir: hi ? "bear" : "bull", kind: "sweep", smt, tag: (smt ? "SWEEP+SMT · " : "SWEEP · ") + names[key] + " " + fmt(me.lv, b.dec) });
          else if (lag) out.push({ i: ci, p: hi ? M.bars[i].h : M.bars[i].l, dir: hi ? "bear" : "bull", kind: "smt", smt: true, tag: "SMT · pair swept " + names[key] });
        });
      }
      return out;
    }

    // Completed-bar liquidity sweep detector (strictly from real completed candles against real levels)
    function detectSmt(sym) {
      const st = state[sym];
      const cs = st.candles;
      const lvls = (st.base.levels || []).filter(l => l.major);
      const tick = st.base.tick || 0.01;
      const out = [];
      if (cs.length < 8) return out;
      // Only completed bars (never the rightmost bar while live)
      const end = st.livePx ? cs.length - 1 : cs.length;
      let lastIdx = -6;
      for (let i = 6; i < end; i++) {
        if (i - lastIdx < 5) continue;
        const c = cs[i];
        // Check against major key levels first
        let hit = null;
        for (let j = 0; j < lvls.length; j++) {
          const l = lvls[j];
          if (l.kind !== "res" && c.l < l.p - tick && c.c > l.p && c.o > l.p) {
            hit = { i, p: c.l, dir: "bull", tag: "Swept " + fmt(l.p, st.base.dec) + ", reclaimed" };
            break;
          }
          if (l.kind !== "sup" && c.h > l.p + tick && c.c < l.p && c.o < l.p) {
            hit = { i, p: c.h, dir: "bear", tag: "Swept " + fmt(l.p, st.base.dec) + ", rejected" };
            break;
          }
        }
        // Fallback: clear 6-bar swing low/high sweep + close back inside range
        if (!hit) {
          let pHi = -Infinity, pLo = Infinity;
          for (let k = i - 6; k < i; k++) { pHi = Math.max(pHi, cs[k].h); pLo = Math.min(pLo, cs[k].l); }
          const body = Math.abs(c.c - c.o);
          const rng = c.h - c.l;
          if (rng > tick * 4 && c.l < pLo - tick && c.c > pLo && (Math.min(c.o, c.c) - c.l) > rng * 0.35 && body < rng * 0.7) {
            hit = { i, p: c.l, dir: "bull", tag: "Low sweep, reclaimed" };
          } else if (rng > tick * 4 && c.h > pHi + tick && c.c < pHi && (c.h - Math.max(c.o, c.c)) > rng * 0.35 && body < rng * 0.7) {
            hit = { i, p: c.h, dir: "bear", tag: "High sweep, rejected" };
          }
        }
        if (hit) {
          out.push(hit);
          lastIdx = i;
          if (out.length >= 4) break;
        }
      }
      return out;
    }

    function recompute(sym) {
      const st = state[sym];
      try { st.smt = sessionSweepOf(sym); } catch (e) { st.smt = []; }
      try { st.perches = perchesOf(sym); } catch (e) { st.perches = null; }
    }
    SYMS.forEach(s => { state[s].perches = null; recompute(s); });

    // DOM elements
    const cv = root.querySelector("canvas");
    const symBtns = [...root.querySelectorAll(".lc-sym button")];
    const togInputs = [...root.querySelectorAll(".lc-tog input[data-k]")];
    const elLive = root.querySelector("[data-lc='live']");
    const elPx = root.querySelector("[data-lc='px']");
    const elLast = root.querySelector("[data-lc='last']");
    const elBias = root.querySelector("[data-lc='bias']");
    const elScore = root.querySelector("[data-lc='score']");
    const elOrb = root.querySelector("[data-lc='orb']");
    const elRes = root.querySelector("[data-lc='res']");
    const elSup = root.querySelector("[data-lc='sup']");
    const elStamp = root.querySelector("[data-lc='stamp']");

    function pulseEl(el, dir) {
      if (!el || !dir) return;
      el.classList.remove("lc-fu", "lc-fd");
      void el.offsetWidth;
      el.classList.add(dir > 0 ? "lc-fu" : "lc-fd");
    }

    function updateHeader(pxDir, scoreDir) {
      const st = state[active];
      const b = st.base;
      const px = st.last;
      if (elPx) {
        elPx.textContent = num(px) ? fmt(px, b.dec) : "—";
        if (pxDir && !st.isLast) pulseEl(elPx, pxDir);
        else elPx.classList.remove("lc-fu", "lc-fd");
      }
      if (elLast) elLast.hidden = !st.isLast;
      if (elLive) {
        const showLive = !!((liveSig || b.h24) && !st.isLast && st.livePx);
        elLive.hidden = !showLive;
      }
      // Bias & score
      const biasTxt = (liveSig && BIAS_CLS[liveSig.bias]) ? liveSig.bias : (DATA.bias_label || "NEUTRAL");
      const scoreVal = (liveSig && num(liveSig.score)) ? Math.round(liveSig.score) : DATA.bias_score;
      if (elBias) {
        elBias.textContent = biasTxt;
        elBias.className = "lc-pill " + (BIAS_CLS[biasTxt] || "mut");
      }
      if (elScore) {
        elScore.textContent = num(scoreVal) ? ((scoreVal > 0 ? "+" : scoreVal < 0 ? "−" : "") + Math.abs(Math.round(scoreVal))) : "—";
        if (scoreDir) pulseEl(elScore, scoreDir);
      }
      // ORB badge
      if (elOrb && b.h24) {
        elOrb.textContent = "24/7"; elOrb.className = "lc-pill mut"; elOrb.hidden = false;
      } else if (elOrb) {
        let lbl = "", cls = "mut";
        if (st.orbState && ORB_MAP[st.orbState]) {
          lbl = ORB_MAP[st.orbState][0];
          cls = ORB_MAP[st.orbState][1];
        } else if (st.orb && num(px)) {
          if (px > st.orb.hi) { lbl = "ORB BREAKOUT"; cls = "up"; }
          else if (px < st.orb.lo) { lbl = "ORB BREAKDOWN"; cls = "dn"; }
          else { lbl = "INSIDE ORB"; cls = "amb"; }
        } else if (b.orb_status) {
          lbl = b.orb_status;
          cls = /LONG/i.test(lbl) ? "up" : /SHORT/i.test(lbl) ? "dn" : "amb";
        }
        elOrb.textContent = lbl || "ORB —";
        elOrb.className = "lc-pill " + cls;
        elOrb.hidden = !lbl;
      }
      // Nearest Res / Sup
      if (num(px)) {
        const lvls = (b.levels || []).filter(l => l.major);
        const ab = lvls.filter(l => l.p > px).sort((a, z) => a.p - z.p)[0];
        const bl = lvls.filter(l => l.p <= px).sort((a, z) => z.p - a.p)[0];
        if (elRes) elRes.textContent = ab ? ("Res " + fmt(ab.p, b.dec) + " (" + fmtSigned(ab.p - px, b.dec) + ")") : "Res —";
        if (elSup) elSup.textContent = bl ? ("Sup " + fmt(bl.p, b.dec) + " (" + fmtSigned(bl.p - px, b.dec) + ")") : "Sup —";
      }
      if (elStamp) elStamp.textContent = b.stamp || "";
      symBtns.forEach(btn => {
        const on = btn.getAttribute("data-sym") === active;
        btn.classList.toggle("on", on);
        btn.setAttribute("aria-pressed", on ? "true" : "false");
      });
    }

    function flashAlpha(f, now) {
      if (!f || !f.dir) return 0;
      const dt = now - f.at;
      if (dt < 0 || dt > FLASH_MS) return 0;
      return 1 - dt / FLASH_MS;
    }

    function scheduleDraw() {
      if (rafId) return;
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        draw();
        // Keep animating while canvas price-tag flash is active
        const st = state[active];
        if (flashAlpha(st.pxFlash, Date.now()) > 0.01) scheduleDraw();
      });
    }

    function draw() {
      if (!cv) return;
      const parent = cv.parentElement;
      const cssW = parent ? parent.clientWidth : 0;
      if (cssW <= 0) return; // never paint a hidden zero-width canvas
      root.setAttribute("data-bars", String(state[active].candles.length));
      root.setAttribute("data-last-bar", String(state[active].candles.length ? state[active].candles[state[active].candles.length - 1].t : 0));
      const narrow = cssW < 580;
      const cssH = narrow ? 360 : 480;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const pwPx = Math.round(cssW * dpr), phPx = Math.round(cssH * dpr);
      if (cv.width !== pwPx || cv.height !== phPx) {
        cv.width = pwPx;
        cv.height = phPx;
      }
      cv.style.height = cssH + "px";
      const g = cv.getContext("2d");
      if (!g) return;
      g.setTransform(dpr, 0, 0, dpr, 0, 0);

      const st = state[active];
      const b = st.base;
      const cs = st.candles;
      const W = cssW, H = cssH;
      const now = Date.now();

      g.fillStyle = C.bg;
      g.fillRect(0, 0, W, H);

      if (!cs.length) {
        g.fillStyle = C.muted;
        g.font = "12px " + FONT;
        g.textAlign = "center";
        g.textBaseline = "middle";
        g.fillText("Awaiting session bars for " + b.name, W / 2, H / 2);
        return;
      }

      const compact = cssW < 520; // phone: compact right-axis ORB tags so every digit fits
      const axisW = compact ? 82 : narrow ? 76 : 112;
      const timeH = 26;
      const volH = Math.round(H * 0.15);
      const left = 8;
      const right = W - axisW;
      const top = 30;
      const priceB = H - timeH - volH - 6;
      const volB = H - timeH;
      const pw = right - left;
      const slot = pw / (cs.length + 3);
      const xOf = i => left + slot * (i + 0.5);

      let lo = Infinity, hi = -Infinity;
      for (let i = 0; i < cs.length; i++) {
        lo = Math.min(lo, cs[i].l);
        hi = Math.max(hi, cs[i].h);
      }
      if (num(st.last)) { lo = Math.min(lo, st.last); hi = Math.max(hi, st.last); }
      const baseSpan = (hi - lo) || 1;
      if (toggles.levels || toggles.zones) {
        const lvls = (b.levels || []).filter(l => l.major);
        for (let i = 0; i < lvls.length; i++) {
          const p = lvls[i].p;
          if (p > hi && p - hi < baseSpan * 0.35) hi = p;
          if (p < lo && lo - p < baseSpan * 0.35) lo = p;
        }
      }
      if (toggles.orb && !b.h24 && st.orb) {
        if (num(st.orb.hi) && st.orb.hi > hi && st.orb.hi - hi < baseSpan * 0.35) hi = st.orb.hi;
        if (num(st.orb.lo) && st.orb.lo < lo && lo - st.orb.lo < baseSpan * 0.35) lo = st.orb.lo;
      }
      const pad = (hi - lo) * 0.08 || 1;
      lo -= pad; hi += pad;
      const yOf = p => top + ((hi - p) / (hi - lo)) * (priceB - top);

      // Price grid + right axis ticks
      g.font = "11px " + FONT;
      g.textBaseline = "middle";
      const span = hi - lo;
      const rawStep = span / 7;
      const mag = Math.pow(10, Math.floor(Math.log10(Math.max(rawStep, 1e-6))));
      const cands = [1, 2, 2.5, 5, 10].map(m => m * mag);
      let gstep = cands.find(s => s >= rawStep) || mag * 10;
      if (active === "ES" && gstep < 1) gstep = 1;
      g.lineWidth = 1;
      const startP = Math.ceil(lo / gstep) * gstep;
      for (let stepIdx = 0; stepIdx < 40; stepIdx++) {
        const p = startP + stepIdx * gstep;
        if (p > hi) break;
        const y = Math.round(yOf(p)) + 0.5;
        g.strokeStyle = C.grid;
        g.beginPath(); g.moveTo(left, y); g.lineTo(right, y); g.stroke();
        g.fillStyle = C.muted;
        g.textAlign = "left";
        g.fillText(fmt(p, b.dec), right + 7, y);
      }

      // Time axis (PT)
      g.textAlign = "center";
      const labelEvery = Math.max(1, Math.round((narrow ? 68 : 74) / Math.max(slot, 1)));
      for (let i = 0; i < cs.length; i++) {
        if (i % labelEvery !== 0) continue;
        const x = Math.round(xOf(i)) + 0.5;
        g.strokeStyle = C.grid;
        g.beginPath(); g.moveTo(x, top); g.lineTo(x, volB); g.stroke();
        g.fillStyle = C.muted;
        g.fillText(ptLabel(cs[i].t), x, H - timeH / 2);
      }

      // Session markers (6:30 open & 6:45 ORB close)
      const rthIdx = b.rth_idx != null ? b.rth_idx : 0;
      const orbEndIdx = b.orb_end_idx != null ? b.orb_end_idx : 3;
      if (!b.h24) {
      g.setLineDash([2, 3]);
      // One clean "6:30–6:45" label centred under the ORB window, so the two session labels never overlap
      const mk = [{ i: rthIdx, l: "" }, { i: orbEndIdx, l: "" }];
      mk.forEach(m => {
        if (m.i < 0 || m.i >= cs.length) return;
        const x = Math.round(xOf(m.i) - slot / 2) + 0.5;
        g.strokeStyle = "#3a4150";
        g.beginPath(); g.moveTo(x, top); g.lineTo(x, volB); g.stroke();
      });
      g.setLineDash([]);
      if (rthIdx >= 0 && rthIdx < cs.length) {
        const xa = xOf(rthIdx) - slot / 2;
        const xb = xOf(Math.min(orbEndIdx, cs.length) - 1) + slot / 2;
        const lab = "6:30–6:45";
        g.font = "10px " + FONT;
        const lw = g.measureText(lab).width;
        const cx = Math.max(left + lw / 2 + 2, Math.min((xa + xb) / 2, right - lw / 2 - 2));
        g.fillStyle = C.muted;
        g.textAlign = "center";
        g.fillText(lab, cx, priceB - 8);
        g.font = "11px " + FONT;
        g.textAlign = "left";
      }
      }

      // Attaché Perches (30m money boxes, 5m and 3m wick zones, A+ gold overlap)
      if (toggles.zones && st.perches) {
        const P = st.perches;
        const band = (z, fill, stroke, label, dash) => {
          if (!z || z.t < lo || z.b > hi) return;
          const y1 = yOf(Math.min(z.t, hi)), y2 = yOf(Math.max(z.b, lo));
          const zh = Math.max(2, y2 - y1);
          g.fillStyle = fill; g.fillRect(left, y1, pw, zh);
          g.strokeStyle = stroke; if (dash) g.setLineDash([5, 4]);
          g.strokeRect(left + 0.5, Math.round(y1) + 0.5, pw - 1, Math.max(2, Math.round(zh)));
          g.setLineDash([]);
          if (!narrow && label) { g.fillStyle = stroke; g.textAlign = "left"; g.font = "10px " + FONT; g.fillText(label, left + 6, y1 + 9); g.font = "11px " + FONT; }
        };
        const goldL = P.goldP.concat(P.goldC).map(z => z.l);
        const draw30 = (arr, red) => arr.forEach(z => {
          if (goldL.includes(z.l)) band(z, "rgba(255,179,0,0.16)", "#ffb300", red ? "MONEY BOX · puts" : "MONEY BOX · calls", false);
          else band(z, red ? "rgba(239,83,80,0.13)" : "rgba(38,166,154,0.13)", red ? "rgba(239,83,80,0.55)" : "rgba(38,166,154,0.55)", "MONEY BOX", true);
        });
        draw30(P.r30, true); draw30(P.g30, false);
        P.r5.forEach(z => band(z, "rgba(239,83,80,0.08)", "rgba(239,83,80,0.45)", "5", true));
        P.g5.forEach(z => band(z, "rgba(38,166,154,0.08)", "rgba(38,166,154,0.45)", "5", true));
        P.r3.forEach(z => band(z, "rgba(239,83,80,0.05)", "rgba(239,83,80,0.35)", "3", true));
        P.g3.forEach(z => band(z, "rgba(38,166,154,0.05)", "rgba(38,166,154,0.35)", "3", true));
      }

      // 15m ORB box + dashed high/low extensions
      const tags = [];
      if (toggles.orb && !b.h24 && st.orb && num(st.orb.hi) && num(st.orb.lo)) {
        const o = st.orb;
        const x1 = xOf(rthIdx) - slot / 2;
        const x2 = xOf(Math.min(orbEndIdx, cs.length) - 1) + slot / 2;
        const y1 = yOf(o.hi);
        const y2 = yOf(o.lo);
        g.fillStyle = "rgba(91,141,239,0.16)";
        g.fillRect(x1, y1, Math.max(4, x2 - x1), Math.max(2, y2 - y1));
        g.strokeStyle = "rgba(91,141,239,0.72)";
        g.strokeRect(Math.round(x1) + 0.5, Math.round(y1) + 0.5, Math.max(4, Math.round(x2 - x1)), Math.max(2, Math.round(y2 - y1)));
        g.setLineDash([5, 4]);
        g.strokeStyle = "rgba(91,141,239,0.75)";
        [o.hi, o.lo].forEach(p => {
          const y = Math.round(yOf(p)) + 0.5;
          g.beginPath(); g.moveTo(x1, y); g.lineTo(right, y); g.stroke();
        });
        g.setLineDash([]);
        if (!narrow) {
          g.fillStyle = C.blue;
          g.textAlign = "left";
          g.font = "10px " + FONT;
          g.fillText("15m ORB " + fmt(o.lo, b.dec) + "–" + fmt(o.hi, b.dec), x1 + 4, Math.max(top + 10, y1 - 8));
          g.font = "11px " + FONT;
        }
        [o.hi, o.lo].forEach((p, k) => {
          if (p >= lo && p <= hi) tags.push({ y: yOf(p), text: (k === 0 ? (compact ? "H " : "ORBH ") : (compact ? "L " : "ORBL ")) + fmt(p, b.dec), color: C.blue, kind: "orb" });
        });
      }

      // Key Levels (major solid + right-axis tags; minor tucked/dashed)
      if (toggles.levels && b.levels && b.levels.length) {
        for (let i = 0; i < b.levels.length; i++) {
          const l = b.levels[i];
          if (l.p < lo || l.p > hi) continue;
          const y = Math.round(yOf(l.p)) + 0.5;
          const col = l.kind === "res" ? C.bear : l.kind === "sup" ? C.bull : C.pivot;
          g.strokeStyle = col;
          g.globalAlpha = l.major ? 0.85 : 0.42;
          g.lineWidth = 1;
          if (!l.major) g.setLineDash([2, 4]);
          g.beginPath(); g.moveTo(left, y); g.lineTo(right, y); g.stroke();
          g.setLineDash([]);
          g.globalAlpha = 1;
          if (!narrow && l.major && l.label) {
            g.fillStyle = col;
            g.textAlign = "right";
            g.font = "600 10px " + FONT;
            g.fillText(l.label, right - 6, y - 7);
            g.font = "11px " + FONT;
          }
          if (l.major) tags.push({ y, text: fmt(l.p, b.dec), color: col, kind: "level" });
        }
      }

      // Bottom range/activity histogram
      let rmax = 1e-6;
      for (let i = 0; i < cs.length; i++) rmax = Math.max(rmax, cs[i].r);
      const bw = Math.max(1.5, Math.min(12, slot * 0.68));
      for (let i = 0; i < cs.length; i++) {
        const c = cs[i];
        const up = c.c >= c.o;
        g.fillStyle = up ? "rgba(38,166,154,0.45)" : "rgba(239,83,80,0.45)";
        const vh = Math.max(1, (c.r / rmax) * (volH - 4));
        g.fillRect(xOf(i) - bw / 2, volB - vh, bw, vh);
      }

      // Candlesticks
      for (let i = 0; i < cs.length; i++) {
        const c = cs[i];
        const x = Math.round(xOf(i)) + 0.5;
        const up = c.c >= c.o;
        const col = up ? C.bull : C.bear;
        g.strokeStyle = col;
        g.fillStyle = col;
        g.lineWidth = 1;
        g.beginPath(); g.moveTo(x, yOf(c.h)); g.lineTo(x, yOf(c.l)); g.stroke();
        const yo = yOf(c.o), yc = yOf(c.c);
        const bh = Math.max(1, Math.abs(yo - yc));
        g.fillRect(xOf(i) - bw / 2, Math.min(yo, yc), bw, bh);
      }

      // Session Sweep + SMT (completed bars only)
      if (toggles.smt && st.smt && st.smt.length) {
        g.font = "600 10px " + FONT;
        for (let i = 0; i < st.smt.length; i++) {
          const m = st.smt[i];
          if (m.i >= cs.length) continue;
          const x = xOf(m.i);
          const bull = m.dir === "bull";
          const col = bull ? C.bull : C.bear;
          const y = yOf(m.p);
          const tip = bull ? y + 6 : y - 6;
          const base = bull ? y + 16 : y - 16;
          g.fillStyle = col;
          g.beginPath(); g.moveTo(x, tip); g.lineTo(x - 5, base); g.lineTo(x + 5, base); g.closePath(); g.fill();
          if (narrow) continue;
          const label = m.kind ? m.tag : ("SMT · " + m.tag);
          const tw = g.measureText(label).width + 10;
          let ly = clamp(bull ? base + 10 : base - 10, top + 12, priceB - 10);
          let lx = clamp(x - tw / 2, left + 2, right - tw - 2);
          g.fillStyle = bull ? "rgba(38,166,154,0.22)" : "rgba(239,83,80,0.22)";
          g.strokeStyle = col;
          g.fillRect(lx, ly - 8, tw, 16);
          g.strokeRect(lx + 0.5, ly - 7.5, tw - 1, 15);
          g.fillStyle = C.white;
          g.textAlign = "center";
          g.fillText(label, lx + tw / 2, ly);
        }
        g.font = "11px " + FONT;
      }

      // Last price horizontal line + right-axis tag (with directional flash)
      if (num(st.last)) {
        const ly = Math.round(yOf(st.last)) + 0.5;
        const lastBar = cs[cs.length - 1];
        const lastUp = lastBar.c >= lastBar.o;
        const pcol = st.isLast ? C.muted : (lastUp ? C.bull : C.bear);
        g.setLineDash([3, 3]);
        g.strokeStyle = pcol;
        g.beginPath(); g.moveTo(left, ly); g.lineTo(right, ly); g.stroke();
        g.setLineDash([]);
        tags.push({ y: ly, text: fmt(st.last, b.dec), color: pcol, kind: "price" });
      }

      // Collision-free right-side price axis tags
      tags.sort((a, z) => a.y - z.y);
      const th = 17;
      for (let i = 1; i < tags.length; i++) {
        if (tags[i].y - tags[i - 1].y < th) tags[i].y = tags[i - 1].y + th;
      }
      if (tags.length) {
        const bottom = H - timeH - th / 2;
        if (tags[tags.length - 1].y > bottom) tags[tags.length - 1].y = bottom;
        for (let i = tags.length - 2; i >= 0; i--) {
          if (tags[i + 1].y - tags[i].y < th) tags[i].y = tags[i + 1].y - th;
        }
      }
      const pa = flashAlpha(st.pxFlash, now);
      for (let i = 0; i < tags.length; i++) {
        const t = tags[i];
        const yy = clamp(t.y, top - 12, H - timeH - th / 2);
        g.fillStyle = t.color;
        g.fillRect(right + 1, yy - th / 2, axisW - 4, th);
        if (t.kind === "price" && pa > 0) {
          g.fillStyle = st.pxFlash.dir > 0 ? ("rgba(255,255,255," + (0.55 * pa).toFixed(3) + ")") : ("rgba(0,0,0," + (0.45 * pa).toFixed(3) + ")");
          g.fillRect(right + 1, yy - th / 2, axisW - 4, th);
        }
        g.fillStyle = "#0b0d10";
        g.textAlign = "left";
        g.font = (t.kind === "price" ? "600 " : "") + "11px " + FONT;
        g.fillText(t.text, right + 5, yy);
      }

      // Axis borders
      g.strokeStyle = C.axis;
      g.beginPath();
      g.moveTo(right + 0.5, 0); g.lineTo(right + 0.5, H - timeH);
      g.moveTo(0, H - timeH + 0.5); g.lineTo(W, H - timeH + 0.5);
      g.stroke();

      // Top-left chart legend
      g.textAlign = "left";
      g.font = "600 11.5px " + FONT;
      g.fillStyle = C.white;
      const head = "ATTACHÉ · " + b.name + " · 5m";
      g.fillText(head, left + 4, 14);
      const hc = cs[cs.length - 1];
      if (!narrow && hc) {
        const hw = g.measureText(head).width;
        g.font = "11px " + FONT;
        g.fillStyle = C.muted;
        g.fillText("  O " + fmt(hc.o, b.dec) + "  H " + fmt(hc.h, b.dec) + "  L " + fmt(hc.l, b.dec) + "  C " + fmt(hc.c, b.dec), left + 4 + hw, 14);
      }

      // Hover crosshair + OHLC readout box
      if (hover && hover.x >= left && hover.x <= right && hover.y >= top && hover.y <= volB) {
        const idx = clamp(Math.floor((hover.x - left) / slot), 0, cs.length - 1);
        const c = cs[idx];
        const x = Math.round(xOf(idx)) + 0.5;
        const hy = Math.round(hover.y) + 0.5;
        g.setLineDash([3, 3]);
        g.strokeStyle = "#5c6678";
        g.beginPath();
        g.moveTo(x, top); g.lineTo(x, volB);
        if (hover.y <= priceB) { g.moveTo(left, hy); g.lineTo(right, hy); }
        g.stroke();
        g.setLineDash([]);

        // Price pill on right axis
        if (hover.y <= priceB) {
          const hp = hi - ((hover.y - top) / (priceB - top)) * (hi - lo);
          g.fillStyle = "#3a4150";
          g.fillRect(right + 1, hy - 9, axisW - 4, 18);
          g.fillStyle = C.white;
          g.textAlign = "left";
          g.font = "11px " + FONT;
          g.fillText(fmt(hp, b.dec), right + 5, hy);
        }
        // Time pill on bottom axis
        const tl = ptLabel(c.t) + " PT";
        g.font = "11px " + FONT;
        const tw = g.measureText(tl).width + 12;
        const tx = clamp(x - tw / 2, left, right - tw);
        g.fillStyle = "#3a4150";
        g.fillRect(tx, H - timeH + 3, tw, 18);
        g.fillStyle = C.white;
        g.textAlign = "center";
        g.fillText(tl, tx + tw / 2, H - timeH + 12);

        // Floating OHLC readout box
        const chg = c.c - c.o;
        const pct = c.o ? (chg / c.o) * 100 : 0;
        const lines = [
          b.name + " · " + tl,
          "O " + fmt(c.o, b.dec) + "   H " + fmt(c.h, b.dec),
          "L " + fmt(c.l, b.dec) + "   C " + fmt(c.c, b.dec),
          "Chg " + fmtSigned(chg, b.dec) + " (" + fmtSigned(pct, 2) + "%)",
          "Rng " + fmt(c.h - c.l, b.dec),
        ];
        let bwid = 0;
        lines.forEach(s => { bwid = Math.max(bwid, g.measureText(s).width); });
        bwid += 16;
        const bhh = lines.length * 16 + 10;
        let bx = x + 14;
        if (bx + bwid > right) bx = Math.max(left + 4, x - 14 - bwid);
        const by = top + 6;
        g.fillStyle = "rgba(16,19,24,0.95)";
        g.strokeStyle = "#3a4150";
        g.fillRect(bx, by, bwid, bhh);
        g.strokeRect(bx + 0.5, by + 0.5, bwid, bhh);
        g.textAlign = "left";
        lines.forEach((s, k) => {
          g.fillStyle = k === 0 ? C.muted : k === 3 ? (chg >= 0 ? C.bull : C.bear) : C.white;
          g.fillText(s, bx + 8, by + 13 + k * 16);
        });
        root.setAttribute("data-hover-bar", String(idx));
      } else {
        root.removeAttribute("data-hover-bar");
      }
    }

    function applyLiveTick(sym, px, tsMs, isLast) {
      const st = state[sym];
      if (!st || !num(px)) return 0;
      const b = st.base;
      const prev = st.last;
      st.isLast = !!isLast;
      st.last = px;
      if (isLast) {
        // Static price tagged last: never fake-tick or flash the forming candle
        st.livePx = false;
        return 0;
      }
      if (num(st.lastTickT) && num(tsMs) && tsMs < st.lastTickT) return 0;
      if (num(tsMs)) st.lastTickT = tsMs;
      st.livePx = true;
      if (num(tsMs)) noteM1(st, tsMs, px, px, px, px);
      let dir = 0;
      if (num(prev) && prev !== px) {
        dir = px > prev ? 1 : -1;
        st.pxFlash = { dir, at: Date.now() };
      }
      // Update rightmost forming 5m candle cleanly
      const cs = st.candles;
      if (cs.length) {
        const lastBar = cs[cs.length - 1];
        const bucket = num(tsMs) ? Math.floor(tsMs / BAR_MS) * BAR_MS : lastBar.t;
        // Open a new 5m bar at each 5-minute boundary; 24/7 symbols roll across any gap, others within 30m of the last bar
        if (bucket > lastBar.t && (b.h24 || bucket - lastBar.t <= 1800000)) {
          cs.push({ t: bucket, o: px, h: px, l: px, c: px, r: 0, v: 0 });
          recompute(sym);
        } else {
          lastBar.c = px;
          if (px > lastBar.h) lastBar.h = px;
          if (px < lastBar.l) lastBar.l = px;
          lastBar.r = Math.max(lastBar.r, lastBar.h - lastBar.l);
        }
      }
      return dir;
    }

    function resetSignalOnly() {
      const keep = {};
      SYMS.forEach(sym => { const st = state[sym]; if (st.base.h24 && st.livePx) keep[sym] = { candles: st.candles, last: st.last, isLast: st.isLast, livePx: st.livePx, pxFlash: st.pxFlash, lastTickT: st.lastTickT }; });
      resetToBaseline();
      Object.keys(keep).forEach(sym => Object.assign(state[sym], keep[sym]));
      SYMS.forEach(sym => { if (keep[sym]) recompute(sym); });
      updateHeader(0, 0);
      scheduleDraw();
    }

    function resetToBaseline() {
      liveSig = null;
      prevScore = null;
      SYMS.forEach(sym => {
        const st = state[sym], b = st.base;
        st.candles = (b.bars || []).map(r => ({ t: r[0], o: r[1], h: r[2], l: r[3], c: r[4], r: Math.max(0, r[5] != null ? r[5] : r[2] - r[3]) }));
        st.last = num(b.px) ? b.px : (b.bars && b.bars.length ? b.bars[b.bars.length - 1][4] : null);
        st.isLast = false;
        st.livePx = false;
        st.orb = b.orb ? Object.assign({}, b.orb) : null;
        st.orbState = b.orb_state || "";
        st.pxFlash = { dir: 0, at: 0 };
        recompute(sym);
      });
      updateHeader(0, 0);
      scheduleDraw();
    }

    function onSignal(ev) {
      const d = (ev && ev.detail) || {};
      if (d.type === "px") {
        // price snapshot / heartbeat: update 24/7 symbols (and any symbol quoted in s) without touching the signal strip state
      } else if (d.type === "clear" || (!d.sig && d.type !== "tick")) {
        resetSignalOnly();
        return;
      }
      let scoreDir = 0;
      let activePxDir = 0;
      if (d.sig) {
        const s = d.sig;
        liveSig = s;
        if (num(s.score)) {
          const ns = Math.round(s.score);
          if (num(prevScore) && ns !== prevScore) scoreDir = ns > prevScore ? 1 : -1;
          prevScore = ns;
        }
        const L = s.levels || {};
        SYMS.forEach(sym => {
          const l = L[sym];
          if (l && num(l.p)) {
            const dir = applyLiveTick(sym, l.p, s.ts, l.k === "last");
            if (sym === active) activePxDir = dir;
          }
          // Live ORB update for SPY / QQQ
          const ok = sym.toLowerCase();
          const o = s.orb && s.orb[ok];
          if (o && (num(o.hi) || num(o.lo) || o.state)) {
            if (!state[sym].orb) state[sym].orb = { hi: o.hi, lo: o.lo };
            if (num(o.hi)) state[sym].orb.hi = o.hi;
            if (num(o.lo)) state[sym].orb.lo = o.lo;
            if (o.state) state[sym].orbState = o.state;
          }
        });
      }
      if ((d.type === "tick" || d.type === "px") && d.raw && d.raw.s && typeof d.raw.s === "object") {
        const S = d.raw.s;
        if (d.raw.bars && typeof d.raw.bars === "object") {
          Object.keys(d.raw.bars).forEach(k => {
            const sym = String(k).replace(/^[/]/, "").toUpperCase();
            const arr = d.raw.bars[k];
            if (!state[sym] || !Array.isArray(arr)) return;
            arr.forEach(r => { if (Array.isArray(r) && r.length >= 5 && num(r[0])) noteM1(state[sym], r[0], r[1], r[2], r[3], r[4]); });
          });
        }
        Object.keys(S).forEach(k => {
          const sym = String(k).replace(/^[/]/, "").toUpperCase();
          const v = S[k];
          if (!state[sym] || !v || !num(v.p)) return;
          const dir = applyLiveTick(sym, v.p, num(v.t) ? v.t : (d.raw.ts || Date.now()), v.k === "last");
          if (sym === active) activePxDir = dir;
        });
      } else if (d.type === "tick" && d.raw) {
        const raw = d.raw;
        const sym = String(raw.sym || "").replace(/^[/]/, "").toUpperCase();
        const px = num(raw.p) ? raw.p : num(raw.px) ? raw.px : null;
        if (sym && state[sym] && num(px)) {
          const dir = applyLiveTick(sym, px, raw.ts || Date.now(), raw.k === "last");
          if (sym === active) activePxDir = dir;
        }
      }
      updateHeader(activePxDir, scoreDir);
      scheduleDraw();
    }

    // Wire UI controls
    symBtns.forEach(btn => {
      btn.addEventListener("click", () => {
        const sym = btn.getAttribute("data-sym");
        if (!sym || !state[sym] || sym === active) return;
        active = sym;
        hover = null;
        updateHeader(0, 0);
        scheduleDraw();
      });
    });

    togInputs.forEach(inp => {
      inp.addEventListener("change", () => {
        const k = inp.getAttribute("data-k");
        if (k && Object.prototype.hasOwnProperty.call(toggles, k)) {
          toggles[k] = !!inp.checked;
          scheduleDraw();
        }
      });
    });

    if (cv) {
      const onPtr = e => {
        const r = cv.getBoundingClientRect();
        hover = { x: e.clientX - r.left, y: e.clientY - r.top };
        scheduleDraw();
      };
      cv.addEventListener("pointermove", onPtr);
      cv.addEventListener("pointerdown", onPtr);
      cv.addEventListener("pointerleave", () => { hover = null; scheduleDraw(); });
    }

    window.addEventListener("attache:sig", onSignal);
    window.addEventListener("resize", scheduleDraw);

    // Initial render (pick up any signal already buffered)
    updateHeader(0, 0);
    if (window.__attacheSig) onSignal({ detail: { type: "snap", sig: window.__attacheSig } });
    else scheduleDraw();
  } catch (e) {}
})();
