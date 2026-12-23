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
      bg: "#090c11",
      surface: "#0f131b",
      surfaceElev: "#151b26",
      grid: "rgba(148,163,184,0.055)",
      axis: "rgba(148,163,184,0.14)",
      axisText: "#647084",
      muted: "#8592a6",
      bull: "#26a69a",
      bear: "#ef5350",
      res: "#f05a65",
      sup: "#26b99a",
      pivot: "#f0b90b",
      ma: "#7d8fb3",
      maAlt: "#8b88d8",
      dp: "#9b7ed9",
      blue: "#6d8fd8",
      white: "#e6ebf4",
      lastBg: "#f8fafc",
      lastFg: "#090c11",
      pillBg: "rgba(21,27,38,0.90)",
      pillRing: "rgba(255,255,255,0.07)",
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

    function etLabel(ms, multiDay) {
      try {
        const d = new Date(ms);
        const t = d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: "America/New_York" });
        if (!multiDay) return t + " ET";
        const md = d.toLocaleDateString("en-US", { month: "2-digit", day: "2-digit", timeZone: "America/New_York" });
        return md + " " + t + " ET";
      } catch (e) { return ""; }
    }

    function shortLvlLabel(lbl) {
      const s = String(lbl || "").trim();
      if (!s) return "LVL";
      const u = s.toUpperCase();
      if (u.indexOf("CALL WALL") >= 0) return "CW";
      if (u.indexOf("PUT WALL") >= 0) return "PW";
      if (u.indexOf("GEX FLIP") >= 0) return "GEX";
      if (u.indexOf("BIGGEST") >= 0 || u.indexOf("KING") >= 0) return "KING";
      if (u.indexOf("EM HIGH") >= 0) return "EMH";
      if (u.indexOf("EM LOW") >= 0) return "EML";
      if (u.indexOf("DARK POOL") >= 0 || u === "DP") return "DP";
      if (u.indexOf("SESSION HIGH") >= 0) return "HOD";
      if (u.indexOf("SESSION LOW") >= 0) return "LOD";
      if (u.indexOf("PM HIGH") >= 0) return "PMH";
      if (u.indexOf("PM LOW") >= 0) return "PML";
      if (u.indexOf("PLAN") >= 0) return "PLAN";
      if (u.indexOf("PIVOT") >= 0) return "PIV";
      return s.slice(0, 6).toUpperCase();
    }

    // ===== Intraday VWAP + 1m 200 SMA + 5m 200 EMA (computed from existing bars) =====
    function computeIndicators(sym) {
      const st = state[sym], b = st.base, cs = st.candles;
      const out = { vwap: [], ma1m: null, ma5m: [] };
      if (!cs.length) return out;
      const startIdx = (!b.h24 && b.rth_idx != null && b.rth_idx >= 0) ? b.rth_idx : 0;
      let sumPV = 0, sumV = 0;
      for (let i = 0; i < cs.length; i++) {
        if (i < startIdx) { out.vwap.push(null); continue; }
        const c = cs[i];
        const tp = (c.h + c.l + c.c) / 3;
        const w = Math.max(c.r || (c.h - c.l), b.tick || 0.01);
        sumPV += tp * w;
        sumV += w;
        out.vwap.push(sumV > 0 ? sumPV / sumV : null);
      }
      // 5m 200 EMA (uses EMA 200 when >= 20 bars; seeded from first close)
      if (cs.length >= 20) {
        const k = 2 / (200 + 1);
        let ema = cs[0].c;
        for (let i = 0; i < cs.length; i++) {
          ema = i === 0 ? cs[i].c : (cs[i].c * k + ema * (1 - k));
          out.ma5m.push(ema);
        }
      }
      // 1m 200 SMA from merged 1m bars if >= 200 bars exist
      const covers = b.mx && b.mx.length && cs.length && b.mx[0][0] <= cs[0].t;
      const src = (sym === "ES" && covers ? b.mx : b.m1) || [];
      const m1 = mergedM1(st, src);
      if (m1.length >= 200) {
        let s200 = 0;
        for (let i = m1.length - 200; i < m1.length; i++) s200 += m1[i].c;
        out.ma1m = s200 / 200;
      }
      return out;
    }

    // ===== Zone Health (deterministic decay from existing bars after box forms) =====
    // Formula: health = clamp(round(100 - 14 * visits - 35 * maxPen - 30 * closeThroughs), 0, 100)
    // - visits: distinct re-entry visits after leaving the box (on bars with c.t > z.l)
    // - maxPen: deepest penetration ratio into box height H = max(z.t - z.b, tick), clamped [0, 1]
    // - closeThroughs: completed bars closing beyond the far edge of the box
    function zoneHealth(z, side, cs, endIdx, tick) {
      const H = Math.max(z.t - z.b, tick || 0.01);
      let inside = false, visits = 0, maxPen = 0, closeThroughs = 0;
      for (let i = 0; i < endIdx; i++) {
        const c = cs[i];
        if (c.t <= z.l) continue;
        const touched = side === "demand" ? (c.l <= z.t && c.h >= z.b) : (c.h >= z.b && c.l <= z.t);
        if (touched) {
          if (!inside) { visits++; inside = true; }
          const pen = side === "demand"
            ? clamp((z.t - Math.max(c.l, z.b)) / H, 0, 1)
            : clamp((Math.min(c.h, z.t) - z.b) / H, 0, 1);
          if (pen > maxPen) maxPen = pen;
          const through = side === "demand" ? (c.c < z.b) : (c.c > z.t);
          if (through) closeThroughs++;
        } else {
          inside = false;
        }
      }
      const pct = clamp(Math.round(100 - 14 * visits - 35 * maxPen - 30 * closeThroughs), 0, 100);
      const dots = Math.round(pct / 20);
      return { pct, dots, visits, maxPen: Number(maxPen.toFixed(2)), closeThroughs };
    }

    // ===== Signal Tags (CALLS / PUTS ported from Attaché Perches Pine logic) =====
    // Primary: A+ Gold Money Zone fresh touch (nowIn && !prevIn).
    // Secondary: Active 30m/5m money box fresh touch with rejection candle (spaced >= 5 bars).
    function detectSignalTags(sym) {
      const st = state[sym], cs = st.candles, P = st.perches;
      if (!P || !cs.length) return [];
      const end = st.livePx ? cs.length - 1 : cs.length;
      const out = [];
      const taggedBar = {};

      // 1. Gold A+ Money Zone touches (exact Pine goldCallTouch / goldPutTouch logic)
      let prevGC = false, prevGP = false;
      for (let i = 0; i < end; i++) {
        const c = cs[i];
        let nowGC = false, nowGP = false;
        for (let k = 0; k < P.goldC.length; k++) {
          const z = P.goldC[k];
          if (c.t > z.l && c.l <= z.t && c.h >= z.b) { nowGC = true; break; }
        }
        for (let k = 0; k < P.goldP.length; k++) {
          const z = P.goldP[k];
          if (c.t > z.l && c.h >= z.b && c.l <= z.t) { nowGP = true; break; }
        }
        if (nowGC && !prevGC) {
          out.push({ i, t: c.t, p: c.l, px: c.c, dir: "bull", label: "CALLS", banner: "BOTTOM", gold: true });
          taggedBar[i] = true;
        }
        if (nowGP && !prevGP) {
          out.push({ i, t: c.t, p: c.h, px: c.c, dir: "bear", label: "PUTS", banner: "TOP", gold: true });
          taggedBar[i] = true;
        }
        prevGC = nowGC;
        prevGP = nowGP;
      }

      // 2. Standard 30m/5m Money Box fresh touch + rejection (min 5-bar spacing per side)
      const gBoxes = P.g30.concat(P.g5);
      const rBoxes = P.r30.concat(P.r5);
      let prevC = false, prevP = false, lastCI = -10, lastPI = -10;
      for (let i = 0; i < end; i++) {
        const c = cs[i];
        const rng = Math.max(c.h - c.l, 1e-9);
        let nowC = false, nowP = false;
        for (let k = 0; k < gBoxes.length; k++) {
          const z = gBoxes[k];
          if (c.t > z.l && c.l <= z.t && c.h >= z.b) { nowC = true; break; }
        }
        for (let k = 0; k < rBoxes.length; k++) {
          const z = rBoxes[k];
          if (c.t > z.l && c.h >= z.b && c.l <= z.t) { nowP = true; break; }
        }
        const bullRej = c.c >= c.o || (Math.min(c.o, c.c) - c.l) / rng >= 0.30;
        const bearRej = c.c <= c.o || (c.h - Math.max(c.o, c.c)) / rng >= 0.30;
        if (nowC && !prevC && bullRej && !taggedBar[i] && i - lastCI >= 5) {
          out.push({ i, t: c.t, p: c.l, px: c.c, dir: "bull", label: "CALLS", banner: "BOTTOM", gold: false });
          lastCI = i;
        }
        if (nowP && !prevP && bearRej && !taggedBar[i] && i - lastPI >= 5) {
          out.push({ i, t: c.t, p: c.h, px: c.c, dir: "bear", label: "PUTS", banner: "TOP", gold: false });
          lastPI = i;
        }
        prevC = nowC;
        prevP = nowP;
      }
      out.sort((a, z) => a.i - z.i);
      return out.slice(-8);
    }

    function recompute(sym) {
      const st = state[sym];
      try { st.smt = sessionSweepOf(sym); } catch (e) { st.smt = []; }
      try { st.perches = perchesOf(sym); } catch (e) { st.perches = null; }
      try { st.ind = computeIndicators(sym); } catch (e) { st.ind = { vwap: [], ma1m: null, ma5m: [] }; }
      try { st.sigTags = detectSignalTags(sym); } catch (e) { st.sigTags = []; }
    }
    SYMS.forEach(s => { state[s].perches = null; state[s].ind = { vwap: [], ma1m: null, ma5m: [] }; state[s].sigTags = []; recompute(s); });

    toggles.tags = true;
    toggles.ma = true;
    toggles.allLevels = false;
    toggles.fitLevels = false;

    // DOM elements
    const elChartHead = document.getElementById("lcChartHead");
    const elChartOhlc = document.getElementById("lcChartOhlc");
    const elLvlMode = document.getElementById("lcLvlMode");
    const elFitMode = document.getElementById("lcFitMode");
    const cv = root.querySelector("canvas");
    const symBtns = [...root.querySelectorAll(".lc-sym button")];
    const togInputs = [...root.querySelectorAll(".lc-tog input[data-k]")];
    const elLive = root.querySelector("[data-lc='live']");
    const elCd = root.querySelector("[data-lc='cd']");
    const elPx = root.querySelector("[data-lc='px']");
    const elLast = root.querySelector("[data-lc='last']");
    const elBias = root.querySelector("[data-lc='bias']");
    const elScore = root.querySelector("[data-lc='score']");
    const elOrb = root.querySelector("[data-lc='orb']");
    const elRes = root.querySelector("[data-lc='res']");
    const elSup = root.querySelector("[data-lc='sup']");
    const elStamp = root.querySelector("[data-lc='stamp']");
    const elRadar = document.getElementById("lcRadar");
    const elRadarChips = document.getElementById("lcRadarChips");
    const elRadarDet = document.getElementById("lcRadarDet");
    const elSigBan = document.getElementById("lcSigBan");
    const elAlertBtn = document.getElementById("lcAlertBtn");
    const elAlertCnt = document.getElementById("lcAlertCnt");
    const elAlertDrawer = document.getElementById("lcAlertDrawer");
    const elAlertForm = document.getElementById("lcAlertForm");
    const elAlertSym = document.getElementById("lcAlertSym");
    const elAlertPx = document.getElementById("lcAlertPx");
    const elAlertMode = document.getElementById("lcAlertMode");
    const elAlertNote = document.getElementById("lcAlertNote");
    const elAlertList = document.getElementById("lcAlertList");
    const elAlertSnd = document.getElementById("lcAlertSnd");
    const elAlertDesk = document.getElementById("lcAlertDesk");
    const elAlertPrev = document.getElementById("lcAlertPrev");
    const elAlertClose = document.getElementById("lcAlertClose");
    const elAlertStat = document.getElementById("lcAlertStat");
    const elAlertToast = document.getElementById("lcAlertToast");

    let highlightBar = -1;
    let highlightUntil = 0;
    const extraPx = {}; // streamed prices for non-chart symbols that have DATA.radar_levels
    const radarLevels = (DATA && DATA.radar_levels && typeof DATA.radar_levels === "object") ? DATA.radar_levels : {};

    // ===== Browser Level Alerts (client-side localStorage + Web Audio chime + Desktop Notification) =====
    const ALERT_KEY = "attache_cc_alerts_v1";
    const PREF_KEY = "attache_cc_alert_prefs_v1";
    let alerts = [];
    let alertPrefs = { sound: true, desktop: false };
    try {
      const saved = JSON.parse(localStorage.getItem(ALERT_KEY) || "[]");
      if (Array.isArray(saved)) alerts = saved.filter(a => a && num(a.price) && a.sym);
    } catch (e) {}
    try {
      const sp = JSON.parse(localStorage.getItem(PREF_KEY) || "{}");
      if (sp && typeof sp === "object") {
        if (typeof sp.sound === "boolean") alertPrefs.sound = sp.sound;
        if (typeof sp.desktop === "boolean") alertPrefs.desktop = sp.desktop;
      }
    } catch (e) {}

    function saveAlerts() {
      try { localStorage.setItem(ALERT_KEY, JSON.stringify(alerts)); } catch (e) {}
    }
    function savePrefs() {
      try { localStorage.setItem(PREF_KEY, JSON.stringify(alertPrefs)); } catch (e) {}
    }
    function playChime() {
      if (!alertPrefs.sound) return;
      try {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return;
        const ctx = new AC();
        const now = ctx.currentTime;
        const o = ctx.createOscillator();
        const gn = ctx.createGain();
        o.type = "sine";
        o.frequency.setValueAtTime(880, now);
        o.frequency.setValueAtTime(1174.66, now + 0.08);
        gn.gain.setValueAtTime(0.0001, now);
        gn.gain.exponentialRampToValueAtTime(0.11, now + 0.015);
        gn.gain.exponentialRampToValueAtTime(0.0001, now + 0.26);
        o.connect(gn);
        gn.connect(ctx.destination);
        o.start(now);
        o.stop(now + 0.28);
        setTimeout(() => { try { ctx.close(); } catch (e) {} }, 380);
      } catch (e) {}
    }
    function sendDeskNote(title, body) {
      if (!alertPrefs.desktop) return;
      try {
        if (typeof window.Notification === "function" && window.Notification.permission === "granted") {
          new window.Notification(title, { body });
        }
      } catch (e) {}
    }
    function showAlertStatus(msg) {
      if (!elAlertStat) return;
      elAlertStat.textContent = msg;
      elAlertStat.hidden = false;
      clearTimeout(elAlertStat._t);
      elAlertStat._t = setTimeout(() => { elAlertStat.hidden = true; }, 4500);
    }
    function showAlertToast(title, detail) {
      if (!elAlertToast) return;
      elAlertToast.textContent = "";
      const b = document.createElement("b");
      b.textContent = title;
      const sp = document.createElement("span");
      sp.textContent = detail;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.setAttribute("aria-label", "Dismiss");
      btn.textContent = "×";
      btn.addEventListener("click", () => { elAlertToast.hidden = true; });
      elAlertToast.appendChild(b);
      elAlertToast.appendChild(sp);
      elAlertToast.appendChild(btn);
      elAlertToast.hidden = false;
    }
    function renderAlerts() {
      const armedCount = alerts.filter(a => a.armed).length;
      if (elAlertCnt) {
        elAlertCnt.textContent = String(armedCount);
        elAlertCnt.hidden = armedCount === 0;
      }
      if (elAlertSnd) elAlertSnd.checked = !!alertPrefs.sound;
      if (elAlertDesk) elAlertDesk.checked = !!alertPrefs.desktop;
      if (!elAlertList) return;
      elAlertList.textContent = "";
      if (!alerts.length) {
        const em = document.createElement("div");
        em.className = "lc-aempty";
        em.textContent = "No level alerts armed yet.";
        elAlertList.appendChild(em);
        return;
      }
      alerts.forEach(a => {
        const row = document.createElement("div");
        row.className = "lc-aitem" + (a.armed ? "" : " fired");
        row.setAttribute("data-alert-id", a.id);
        const s = document.createElement("span");
        s.className = "as";
        s.textContent = (state[a.sym] ? state[a.sym].base.name : a.sym);
        const p = document.createElement("span");
        p.className = "ap";
        p.textContent = fmt(a.price, 2);
        const m = document.createElement("span");
        m.className = "am";
        m.textContent = a.mode === "above" ? "Break above" : a.mode === "below" ? "Break below" : "Touch";
        row.appendChild(s);
        row.appendChild(p);
        row.appendChild(m);
        if (a.note) {
          const n = document.createElement("span");
          n.className = "an";
          n.textContent = "· " + a.note;
          row.appendChild(n);
        }
        if (!a.armed) {
          const fd = document.createElement("span");
          fd.className = "am";
          fd.textContent = "· triggered";
          row.appendChild(fd);
        }
        const del = document.createElement("button");
        del.type = "button";
        del.className = "adel";
        del.textContent = "Delete";
        del.addEventListener("click", () => {
          alerts = alerts.filter(x => x.id !== a.id);
          saveAlerts();
          renderAlerts();
          scheduleDraw();
        });
        row.appendChild(del);
        elAlertList.appendChild(row);
      });
    }
    function checkAlerts(sym, prevPx, px) {
      if (!num(px) || !alerts.length) return;
      const tick = (state[sym] && state[sym].base && state[sym].base.tick) || 0.01;
      const tol = Math.max(tick * 2, Math.abs(px) * 0.0002);
      let changed = false;
      for (let i = 0; i < alerts.length; i++) {
        const a = alerts[i];
        if (!a.armed || a.sym !== sym) continue;
        let hit = false;
        if (a.mode === "touch") {
          if (num(prevPx) && ((prevPx < a.price && px >= a.price) || (prevPx > a.price && px <= a.price))) hit = true;
          else if (Math.abs(px - a.price) <= tol) hit = true;
        } else if (a.mode === "above") {
          if ((num(prevPx) && prevPx < a.price && px >= a.price) || (!num(prevPx) && px >= a.price)) hit = true;
        } else if (a.mode === "below") {
          if ((num(prevPx) && prevPx > a.price && px <= a.price) || (!num(prevPx) && px <= a.price)) hit = true;
        }
        if (hit) {
          a.armed = false;
          a.firedAt = Date.now();
          changed = true;
          const label = state[sym] ? state[sym].base.name : sym;
          const msg = label + " " + (a.mode === "above" ? "broke above" : a.mode === "below" ? "broke below" : "touched") + " " + fmt(a.price, 2) + (a.note ? " (" + a.note + ")" : "") + " · live " + fmt(px, 2);
          playChime();
          sendDeskNote("Attaché Level Alert", msg);
          showAlertToast("LEVEL ALERT", msg);
          showAlertStatus("Triggered: " + msg);
        }
      }
      if (changed) {
        saveAlerts();
        renderAlerts();
      }
    }

    // ===== Level Radar ("Closest to a level") =====
    function renderRadar() {
      if (!elRadar || !elRadarChips) return;
      const items = [];
      // Chart symbols first
      SYMS.forEach(sym => {
        const st = state[sym], b = st.base, px = st.last;
        if (!num(px) || px <= 0) return;
        let inBox = false;
        const P = st.perches;
        if (P) {
          const allB = P.goldC.concat(P.goldP, P.r30, P.g30, P.r5, P.g5);
          for (let i = 0; i < allB.length; i++) {
            if (px >= allB[i].b && px <= allB[i].t) { inBox = true; break; }
          }
        }
        if (inBox) {
          items.push({ sym, name: b.name, px, absPct: 0, pct: 0, label: "Money Box", inBox: true, isChart: true, lvlPx: px });
          return;
        }
        const lvls = (b.levels || []).filter(l => l && num(l.p));
        if (st.orb && num(st.orb.hi)) lvls.push({ p: st.orb.hi, label: "ORB H" });
        if (st.orb && num(st.orb.lo)) lvls.push({ p: st.orb.lo, label: "ORB L" });
        if (!lvls.length) return;
        let best = null, bestD = Infinity;
        for (let i = 0; i < lvls.length; i++) {
          const d = Math.abs(lvls[i].p - px);
          if (d < bestD) { bestD = d; best = lvls[i]; }
        }
        if (!best) return;
        const pct = ((best.p - px) / px) * 100;
        items.push({ sym, name: b.name, px, absPct: Math.abs(pct), pct, label: shortLvlLabel(best.label), fullLabel: best.label, inBox: false, isChart: true, lvlPx: best.p });
      });
      // Streamed extra symbols that have built levels in radarLevels
      Object.keys(extraPx).forEach(sym => {
        if (state[sym]) return;
        const px = extraPx[sym];
        const lvls = radarLevels[sym];
        if (!num(px) || px <= 0 || !Array.isArray(lvls) || !lvls.length) return;
        let best = null, bestD = Infinity;
        for (let i = 0; i < lvls.length; i++) {
          const d = Math.abs(lvls[i].p - px);
          if (d < bestD) { bestD = d; best = lvls[i]; }
        }
        if (!best) return;
        const pct = ((best.p - px) / px) * 100;
        items.push({ sym, name: sym, px, absPct: Math.abs(pct), pct, label: shortLvlLabel(best.label), fullLabel: best.label, inBox: false, isChart: false, lvlPx: best.p });
      });
      items.sort((a, z) => (a.inBox === z.inBox ? a.absPct - z.absPct : a.inBox ? -1 : 1));
      if (!items.length) { elRadar.hidden = true; return; }
      elRadar.hidden = false;
      elRadarChips.textContent = "";
      items.slice(0, 10).forEach(it => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "lc-rc" + (it.inBox ? " in" : "") + (it.sym === active ? " on" : "");
        btn.setAttribute("data-radar-sym", it.sym);
        btn.setAttribute("data-radar-dist", it.absPct.toFixed(4));
        const bEl = document.createElement("b");
        bEl.textContent = it.name;
        const dEl = document.createElement("span");
        dEl.className = "rc-d " + (it.inBox ? "in" : it.pct >= 0 ? "up" : "dn");
        dEl.textContent = it.inBox ? "IN BOX" : fmtSigned(it.pct, 2) + "%";
        const sm = document.createElement("small");
        sm.textContent = it.inBox ? "Zone" : it.label;
        btn.appendChild(bEl);
        btn.appendChild(dEl);
        btn.appendChild(sm);
        btn.addEventListener("click", () => {
          if (it.isChart && state[it.sym]) {
            if (elRadarDet) elRadarDet.hidden = true;
            if (active !== it.sym) {
              active = it.sym;
              hover = null;
              updateHeader(0, 0);
              renderRadar();
              scheduleDraw();
            }
          } else if (elRadarDet) {
            elRadarDet.textContent = "";
            const txt = document.createElement("span");
            txt.textContent = it.name + " " + fmt(it.px, 2) + " · nearest " + (it.fullLabel || it.label) + " @ " + fmt(it.lvlPx, 2) + " (" + fmtSigned(it.pct, 2) + "%)";
            const armBtn = document.createElement("button");
            armBtn.type = "button";
            armBtn.textContent = "Arm alert";
            armBtn.addEventListener("click", () => {
              if (elAlertDrawer) elAlertDrawer.hidden = false;
              if (elAlertBtn) elAlertBtn.setAttribute("aria-expanded", "true");
              if (elAlertPx) elAlertPx.value = String(it.lvlPx);
              if (elAlertNote) elAlertNote.value = it.name + " " + (it.fullLabel || it.label);
            });
            elRadarDet.appendChild(txt);
            elRadarDet.appendChild(armBtn);
            elRadarDet.hidden = false;
          }
        });
        elRadarChips.appendChild(btn);
      });
    }

    // ===== Signal Banner (BOTTOM · CALLS / TOP · PUTS) =====
    function updateSignalBanner() {
      if (!elSigBan) return;
      const st = state[active], b = st.base;
      const tags = (toggles.tags && st.sigTags) ? st.sigTags : [];
      if (!tags.length) {
        elSigBan.hidden = true;
        return;
      }
      const latest = tags[tags.length - 1];
      elSigBan.className = "lc-sigban " + (latest.dir === "bull" ? "bull" : "bear");
      elSigBan.textContent = "";
      const dot = document.createElement("i");
      const main = document.createElement("span");
      main.textContent = latest.banner + " · " + latest.label + " @ " + fmt(latest.px, b.dec);
      elSigBan.appendChild(dot);
      elSigBan.appendChild(main);
      if (latest.gold) {
        const ap = document.createElement("span");
        ap.className = "sb-ap";
        ap.textContent = "A+";
        elSigBan.appendChild(ap);
      }
      const tm = document.createElement("span");
      tm.className = "sb-tm";
      tm.textContent = etLabel(latest.t, !!b.h24);
      elSigBan.appendChild(tm);
      elSigBan.setAttribute("data-sig-bar", String(latest.i));
      elSigBan.hidden = false;
    }

    function fmtCountdown() {
      const now = Date.now();
      const rem = Math.max(0, Math.ceil((Math.ceil(now / BAR_MS) * BAR_MS - now) / 1000));
      const m = Math.floor(rem / 60);
      const s = rem % 60;
      return String(m).padStart(2, "0") + ":" + String(s).padStart(2, "0");
    }

    function updateCountdown() {
      if (!elLive || !elCd) return;
      const st = state[active], b = st.base;
      const showLive = !!((liveSig || b.h24) && !st.isLast && st.livePx);
      elLive.hidden = !showLive;
      if (showLive) {
        elCd.textContent = " · " + fmtCountdown();
      } else {
        elCd.textContent = "";
      }
    }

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
      updateCountdown();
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
          cls = b.orb_status.toUpperCase().indexOf("LONG") >= 0 ? "up" : b.orb_status.toUpperCase().indexOf("SHORT") >= 0 ? "dn" : "amb";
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
      if (elAlertSym && elAlertSym.value !== active) elAlertSym.value = active;
      updateSignalBanner();
      renderRadar();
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
        const st = state[active];
        if (flashAlpha(st.pxFlash, Date.now()) > 0.01 || Date.now() < highlightUntil) scheduleDraw();
      });
    }

    function roundRectPath(g, x, y, w, h, r) {
      const rr = Math.min(r, w / 2, h / 2);
      g.beginPath();
      g.moveTo(x + rr, y);
      g.lineTo(x + w - rr, y);
      g.quadraticCurveTo(x + w, y, x + w, y + rr);
      g.lineTo(x + w, y + h - rr);
      g.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
      g.lineTo(x + rr, y + h);
      g.quadraticCurveTo(x, y + h, x, y + h - rr);
      g.lineTo(x, y + rr);
      g.quadraticCurveTo(x, y, x + rr, y);
      g.closePath();
    }

    function levelColor(l, stg) {
      if (stg === "DP") return C.dp;
      if (stg === "GEX" || stg === "KING") return C.pivot;
      if (stg === "CW" || stg === "EMH") return C.res;
      if (stg === "PW" || stg === "EML") return C.sup;
      if (l.kind === "res") return C.res;
      if (l.kind === "sup") return C.sup;
      return C.pivot;
    }

    function draw() {
      if (!cv) return;
      const parent = cv.parentElement;
      const cssW = parent ? parent.clientWidth : 0;
      if (cssW <= 0) return;
      root.setAttribute("data-bars", String(state[active].candles.length));
      root.setAttribute("data-last-bar", String(state[active].candles.length ? state[active].candles[state[active].candles.length - 1].t : 0));
      const narrow = cssW < 580;
      const cssH = narrow ? 376 : 492;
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

      // Update dedicated chart header strip above canvas (keeps top of plot 100% unobstructed)
      if (elChartHead) elChartHead.textContent = "ATTACHÉ · " + b.name + " · 5m";
      if (elChartOhlc) {
        const hc0 = cs.length ? cs[cs.length - 1] : null;
        elChartOhlc.textContent = hc0 ? ("O " + fmt(hc0.o, b.dec) + "  H " + fmt(hc0.h, b.dec) + "  L " + fmt(hc0.l, b.dec) + "  C " + fmt(hc0.c, b.dec)) : "";
      }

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

      const compact = cssW < 520;
      const axisW = compact ? 84 : narrow ? 102 : 136;
      const timeH = 26;
      const volH = Math.round(H * 0.16);
      const left = 10;
      const right = W - axisW;
      const top = 12;
      const priceB = H - timeH - volH - 8;
      const volTop = priceB + 6;
      const volB = H - timeH;
      const pw = right - left;
      const futureBars = compact ? 10 : 14;
      const slot = pw / (cs.length + futureBars);
      const xOf = i => left + slot * (i + 0.5);

      // Smart Y-axis auto-zoom: fit visible candles cleanly by default; Fit levels expands for distant targets
      let lo = Infinity, hi = -Infinity;
      for (let i = 0; i < cs.length; i++) {
        lo = Math.min(lo, cs[i].l);
        hi = Math.max(hi, cs[i].h);
      }
      if (num(st.last)) { lo = Math.min(lo, st.last); hi = Math.max(hi, st.last); }
      const candleSpan = (hi - lo) || 1;
      if (toggles.fitLevels) {
        if (toggles.levels || toggles.zones) {
          const lvls = (b.levels || []).filter(l => l.major);
          for (let i = 0; i < lvls.length; i++) {
            const p = lvls[i].p;
            if (p > hi && p - hi < candleSpan * 0.85) hi = p;
            if (p < lo && lo - p < candleSpan * 0.85) lo = p;
          }
        }
        if (toggles.orb && !b.h24 && st.orb) {
          if (num(st.orb.hi) && st.orb.hi > hi && st.orb.hi - hi < candleSpan * 0.85) hi = st.orb.hi;
          if (num(st.orb.lo) && st.orb.lo < lo && lo - st.orb.lo < candleSpan * 0.85) lo = st.orb.lo;
        }
      } else if (toggles.levels) {
        // Gentle nudge only for immediately adjacent levels within 12% of candle span
        const lvls = (b.levels || []).filter(l => l.major);
        for (let i = 0; i < lvls.length; i++) {
          const p = lvls[i].p;
          if (p > hi && p - hi <= candleSpan * 0.12) hi = p;
          if (p < lo && lo - p <= candleSpan * 0.12) lo = p;
        }
      }
      const pad = (hi - lo) * 0.085 || 1;
      lo -= pad; hi += pad;
      const yOf = p => top + ((hi - p) / (hi - lo)) * (priceB - top);

      // Subtle dark price grid (5 calm divisions) + muted axis ticks
      g.font = "10px " + FONT;
      g.textBaseline = "middle";
      const span = hi - lo;
      const rawStep = span / 5;
      const mag = Math.pow(10, Math.floor(Math.log10(Math.max(rawStep, 1e-6))));
      const cands = [1, 2, 2.5, 5, 10].map(m => m * mag);
      let gstep = cands.find(s => s >= rawStep) || mag * 10;
      if (active === "ES" && gstep < 1) gstep = 1;
      g.lineWidth = 1;
      const axisTicks = [];
      const startP = Math.ceil(lo / gstep) * gstep;
      for (let stepIdx = 0; stepIdx < 30; stepIdx++) {
        const p = startP + stepIdx * gstep;
        if (p > hi) break;
        const y = Math.round(yOf(p)) + 0.5;
        g.strokeStyle = C.grid;
        g.beginPath(); g.moveTo(left, y); g.lineTo(right, y); g.stroke();
        axisTicks.push({ p, y });
      }

      // Time axis (PT) + whisper-quiet vertical grid
      g.textAlign = "center";
      const labelEvery = Math.max(1, Math.round((narrow ? 76 : 86) / Math.max(slot, 1)));
      for (let i = 0; i < cs.length; i++) {
        if (i % labelEvery !== 0) continue;
        const x = Math.round(xOf(i)) + 0.5;
        g.strokeStyle = C.grid;
        g.beginPath(); g.moveTo(x, top); g.lineTo(x, volB); g.stroke();
        g.fillStyle = C.axisText;
        g.fillText(ptLabel(cs[i].t), x, H - timeH / 2);
      }

      // Subtle separator above volume band
      g.strokeStyle = "rgba(148,163,184,0.08)";
      g.beginPath(); g.moveTo(left, Math.round(volTop) + 0.5); g.lineTo(right, Math.round(volTop) + 0.5); g.stroke();

      // Premarket / RTH vertical shading (equities & ES only, never 24/7 BTC)
      let rthIdx = 0;
      if (!b.h24 && num(b.rth_open_ms)) {
        for (let i = 0; i < cs.length; i++) {
          if (cs[i].t >= b.rth_open_ms) { rthIdx = i; break; }
        }
        if (rthIdx > 0) {
          const rx = Math.round(xOf(rthIdx) - slot / 2) + 0.5;
          g.fillStyle = "rgba(148,163,184,0.025)";
          g.fillRect(left, top, rx - left, volB - top);
          g.setLineDash([2, 4]);
          g.strokeStyle = "rgba(148,163,184,0.16)";
          g.beginPath(); g.moveTo(rx, top); g.lineTo(rx, volB); g.stroke();
          g.setLineDash([]);
        }
      }
      const orbEndIdx = rthIdx + 3;
      if (!b.h24 && rthIdx < cs.length) {
        const xa = xOf(rthIdx) - slot / 2;
        const xb = xOf(Math.min(orbEndIdx, cs.length) - 1) + slot / 2;
        const w15 = Math.max(4, xb - xa);
        g.fillStyle = "rgba(109,143,216,0.045)";
        g.fillRect(xa, top, w15, priceB - top);
        if (!compact) {
          g.font = "9px " + FONT;
          const lab = "6:30–6:45";
          const lw = g.measureText(lab).width;
          const cx = Math.max(left + lw / 2 + 2, Math.min((xa + xb) / 2, right - lw / 2 - 2));
          g.fillStyle = C.axisText;
          g.textAlign = "center";
          g.fillText(lab, cx, priceB - 7);
          g.font = "10px " + FONT;
          g.textAlign = "left";
        }
      }

      // Right-axis pill collector & collision tracking
      const tags = [];
      const healthSummary = [];
      const usedZoneY = [];
      const usedBoxRects = [];

      // Attaché Perches (30m money boxes, 5m and 3m wick zones, A+ gold overlap) + Zone Health
      if (toggles.zones && st.perches) {
        const P = st.perches;
        const endIdx = st.livePx ? cs.length - 1 : cs.length;
        const band = (z, side, fill, edgeCol, label, isGold, addAxis) => {
          if (!z || z.t < lo || z.b > hi) return;
          const y1 = yOf(Math.min(z.t, hi)), y2 = yOf(Math.max(z.b, lo));
          const zh = Math.max(3, y2 - y1);
          // Soft-edged translucent fill across chart into future-padding zone
          g.fillStyle = fill;
          g.fillRect(left, y1, pw, zh);
          // Subtle top & bottom hairlines (no heavy dashed box walls)
          g.strokeStyle = edgeCol;
          g.lineWidth = 1;
          g.beginPath();
          g.moveTo(left, Math.round(y1) + 0.5); g.lineTo(right, Math.round(y1) + 0.5);
          g.moveTo(left, Math.round(y1 + zh) + 0.5); g.lineTo(right, Math.round(y1 + zh) + 0.5);
          g.stroke();

          // Zone health computation & compact badge anchored in right-margin future-padding zone (off candles)
          const zhInfo = zoneHealth(z, side, cs, endIdx, b.tick);
          healthSummary.push({ label, side, pct: zhInfo.pct, dots: zhInfo.dots, visits: zhInfo.visits, t: z.t, b: z.b });
          const hCol = zhInfo.pct >= 70 ? (isGold ? C.pivot : C.sup) : zhInfo.pct >= 40 ? C.pivot : C.res;
          const shortName = compact ? label.replace(" BOX", "") : label;
          const pillTxt = shortName + " " + zhInfo.pct + "%";
          g.font = "600 " + (compact ? "8.5px " : "9px ") + FONT;
          const barW = compact ? 14 : 22;
          const tw = g.measureText(pillTxt).width + barW + 16;
          const ph = compact ? 14 : 15;
          const pxBox = Math.max(left + 4, right - tw - 6);
          let pyBox = clamp(y1 + (zh - ph) / 2, top + 2, priceB - ph - 2);
          for (let uy = 0; uy < usedZoneY.length; uy++) {
            if (Math.abs(pyBox - usedZoneY[uy]) < ph + 3) {
              pyBox = clamp(usedZoneY[uy] + ph + 3, top + 2, priceB - ph - 2);
            }
          }
          usedZoneY.push(pyBox);
          usedBoxRects.push({ x1: pxBox - 4, y1: pyBox - 3, x2: pxBox + tw + 4, y2: pyBox + ph + 3 });

          g.fillStyle = "rgba(15,19,27,0.92)";
          roundRectPath(g, pxBox, pyBox, tw, ph, 4);
          g.fill();
          g.strokeStyle = hCol;
          g.globalAlpha = 0.42;
          g.lineWidth = 1;
          g.stroke();
          g.globalAlpha = 1;

          // Mini health progress bar + crisp text
          const bxBar = pxBox + 6;
          const byBar = Math.round(pyBox + ph / 2 - 2);
          g.fillStyle = "rgba(148,163,184,0.18)";
          roundRectPath(g, bxBar, byBar, barW, 4, 2);
          g.fill();
          g.fillStyle = hCol;
          roundRectPath(g, bxBar, byBar, Math.max(2, Math.round((barW * zhInfo.pct) / 100)), 4, 2);
          g.fill();

          g.fillStyle = C.white;
          g.textAlign = "left";
          g.textBaseline = "middle";
          g.fillText(pillTxt, bxBar + barW + 5, pyBox + ph / 2 + 0.5);

          if (addAxis) {
            const pCol = isGold ? C.pivot : (side === "supply" ? C.res : C.sup);
            if (z.t >= lo && z.t <= hi) tags.push({ y: yOf(z.t), tag: isGold ? "GOLD" : "BOX", price: fmt(z.t, b.dec), color: pCol, kind: "box", prio: isGold ? 86 : 66 });
            if (z.b >= lo && z.b <= hi) tags.push({ y: yOf(z.b), tag: isGold ? "GOLD" : "BOX", price: fmt(z.b, b.dec), color: pCol, kind: "box", prio: isGold ? 85 : 64 });
          }
        };
        const goldL = P.goldP.concat(P.goldC).map(z => z.l);
        const draw30 = (arr, red) => arr.forEach(z => {
          const isG = goldL.includes(z.l);
          if (isG) band(z, red ? "supply" : "demand", "rgba(240,185,11,0.12)", "rgba(240,185,11,0.45)", red ? "A+ PUTS" : "A+ CALLS", true, true);
          else band(z, red ? "supply" : "demand", red ? "rgba(240,90,101,0.085)" : "rgba(38,185,154,0.085)", red ? "rgba(240,90,101,0.34)" : "rgba(38,185,154,0.34)", "30M BOX", false, true);
        });
        draw30(P.r30, true); draw30(P.g30, false);
        P.r5.forEach(z => band(z, "supply", "rgba(240,90,101,0.06)", "rgba(240,90,101,0.28)", "5M BOX", false, false));
        P.g5.forEach(z => band(z, "demand", "rgba(38,185,154,0.06)", "rgba(38,185,154,0.28)", "5M BOX", false, false));
        P.r3.forEach(z => band(z, "supply", "rgba(240,90,101,0.04)", "rgba(240,90,101,0.22)", "3M BOX", false, false));
        P.g3.forEach(z => band(z, "demand", "rgba(38,185,154,0.04)", "rgba(38,185,154,0.22)", "3M BOX", false, false));
      }
      root.setAttribute("data-zone-health", JSON.stringify(healthSummary));

      // 15m ORB box + clean subtle extensions
      if (toggles.orb && !b.h24 && st.orb && num(st.orb.hi) && num(st.orb.lo)) {
        const o = st.orb;
        const x1 = xOf(rthIdx) - slot / 2;
        const x2 = xOf(Math.min(orbEndIdx, cs.length) - 1) + slot / 2;
        const y1 = yOf(o.hi);
        const y2 = yOf(o.lo);
        g.fillStyle = "rgba(109,143,216,0.09)";
        g.fillRect(x1, y1, Math.max(4, x2 - x1), Math.max(2, y2 - y1));
        g.strokeStyle = "rgba(109,143,216,0.45)";
        g.lineWidth = 1;
        g.strokeRect(Math.round(x1) + 0.5, Math.round(y1) + 0.5, Math.max(4, Math.round(x2 - x1)), Math.max(2, Math.round(y2 - y1)));
        g.setLineDash([4, 5]);
        g.strokeStyle = "rgba(109,143,216,0.34)";
        [o.hi, o.lo].forEach(p => {
          if (p < lo || p > hi) return;
          const y = Math.round(yOf(p)) + 0.5;
          g.beginPath(); g.moveTo(x1, y); g.lineTo(right, y); g.stroke();
        });
        g.setLineDash([]);
        if (!narrow && o.hi >= lo && o.hi <= hi) {
          g.fillStyle = "rgba(139,165,224,0.85)";
          g.textAlign = "left";
          g.font = "500 9.5px " + FONT;
          g.fillText("15m ORB " + fmt(o.lo, b.dec) + "–" + fmt(o.hi, b.dec), x1 + 4, Math.max(top + 8, y1 - 7));
        }
        if (o.hi >= lo && o.hi <= hi) tags.push({ y: yOf(o.hi), tag: "ORBH", price: fmt(o.hi, b.dec), color: C.ma, kind: "orb", prio: 72 });
        if (o.lo >= lo && o.lo <= hi) tags.push({ y: yOf(o.lo), tag: "ORBL", price: fmt(o.lo, b.dec), color: C.ma, kind: "orb", prio: 70 });
      }

      // VWAP & 1m/5m 200 MA curves + right-axis pills
      if (toggles.ma && st.ind) {
        const drawLine = (arr, color, dash, width, alpha) => {
          g.strokeStyle = color;
          g.globalAlpha = alpha;
          g.lineWidth = width;
          if (dash) g.setLineDash(dash);
          g.beginPath();
          let started = false;
          for (let i = 0; i < arr.length; i++) {
            const v = arr[i];
            if (!num(v)) continue;
            const x = xOf(i), y = yOf(v);
            if (!started) { g.moveTo(x, y); started = true; }
            else g.lineTo(x, y);
          }
          if (started) g.stroke();
          g.setLineDash([]);
          g.lineWidth = 1;
          g.globalAlpha = 1;
        };
        if (st.ind.vwap && st.ind.vwap.length) {
          drawLine(st.ind.vwap, C.pivot, [5, 3], 1.5, 0.9);
          const lastV = st.ind.vwap[st.ind.vwap.length - 1];
          if (num(lastV) && lastV >= lo && lastV <= hi) {
            tags.push({ y: yOf(lastV), tag: "VWAP", price: fmt(lastV, b.dec), color: C.pivot, kind: "ma", prio: 86 });
          }
        }
        if (st.ind.ma5m && st.ind.ma5m.length) {
          drawLine(st.ind.ma5m, C.maAlt, null, 1.3, 0.8);
          const lastE = st.ind.ma5m[st.ind.ma5m.length - 1];
          if (num(lastE) && lastE >= lo && lastE <= hi) {
            tags.push({ y: yOf(lastE), tag: "5m200", price: fmt(lastE, b.dec), color: C.maAlt, kind: "ma", prio: 76 });
          }
        }
        if (num(st.ind.ma1m) && st.ind.ma1m >= lo && st.ind.ma1m <= hi) {
          const y1m = Math.round(yOf(st.ind.ma1m)) + 0.5;
          g.strokeStyle = C.ma;
          g.globalAlpha = toggles.allLevels ? 0.55 : 0.34;
          g.setLineDash([2, 4]);
          g.beginPath(); g.moveTo(toggles.allLevels ? left : right - (compact ? 26 : 44), y1m); g.lineTo(right, y1m); g.stroke();
          g.setLineDash([]);
          g.globalAlpha = 1;
          tags.push({ y: y1m, tag: "1m200", price: fmt(st.ind.ma1m, b.dec), color: C.ma, kind: "ma", prio: 74, dim: !toggles.allLevels });
        }
      }

      // Key Levels — eliminate line spaghetti:
      // Key levels mode (default): nearest 2 active Res + nearest 2 active Sup draw clean full-width lines;
      // distant/minor levels draw as short right-margin tick stubs (24–40px) + ultra-faint hairlines.
      if (toggles.levels && b.levels && b.levels.length) {
        const refPx = num(st.last) ? st.last : cs[cs.length - 1].c;
        const visLvls = b.levels.filter(l => l.p >= lo && l.p <= hi);
        const majorAbove = visLvls.filter(l => l.major && l.p >= refPx).sort((a, z) => a.p - z.p);
        const majorBelow = visLvls.filter(l => l.major && l.p < refPx).sort((a, z) => z.p - a.p);
        const primarySet = new Set();
        const secondarySet = new Set();
        if (majorAbove[0]) primarySet.add(majorAbove[0]);
        if (majorBelow[0]) primarySet.add(majorBelow[0]);
        if (majorAbove[1]) secondarySet.add(majorAbove[1]);
        if (majorBelow[1]) secondarySet.add(majorBelow[1]);
        if (majorAbove[2]) secondarySet.add(majorAbove[2]);
        const stubW = compact ? 24 : 40;

        for (let i = 0; i < visLvls.length; i++) {
          const l = visLvls[i];
          const y = Math.round(yOf(l.p)) + 0.5;
          const stg = shortLvlLabel(l.label);
          const col = levelColor(l, stg);
          const isPrimary = primarySet.has(l);
          const isSecondary = secondarySet.has(l);
          const isKey = stg === "CW" || stg === "PW" || stg === "GEX" || stg === "KING" || stg === "PMH" || stg === "PML";

          if (toggles.allLevels) {
            g.strokeStyle = col;
            g.globalAlpha = l.major ? 0.52 : 0.22;
            g.lineWidth = isPrimary ? 1.2 : 1;
            if (!l.major) g.setLineDash([2, 5]);
            g.beginPath(); g.moveTo(left, y); g.lineTo(right, y); g.stroke();
            g.setLineDash([]);
            g.globalAlpha = 1;
          } else if (isPrimary) {
            // Immediate nearest Res / Sup: clean crisp full-width line
            g.strokeStyle = col;
            g.globalAlpha = 0.56;
            g.lineWidth = 1.15;
            g.beginPath(); g.moveTo(left, y); g.lineTo(right, y); g.stroke();
            g.globalAlpha = 1;
          } else if (isSecondary) {
            // Next 1–2 nearby levels: subtle dashed full-width line
            g.strokeStyle = col;
            g.globalAlpha = 0.30;
            g.lineWidth = 1;
            g.setLineDash([4, 5]);
            g.beginPath(); g.moveTo(left, y); g.lineTo(right, y); g.stroke();
            g.setLineDash([]);
            g.globalAlpha = 1;
          } else {
            // Distant / minor levels: short right-margin tick stub (+ whisper-faint hairline for major)
            if (l.major) {
              g.strokeStyle = col;
              g.globalAlpha = 0.11;
              g.lineWidth = 1;
              g.beginPath(); g.moveTo(left, y); g.lineTo(right - stubW, y); g.stroke();
            }
            g.strokeStyle = col;
            g.globalAlpha = l.major ? 0.42 : 0.24;
            g.lineWidth = 1;
            g.beginPath(); g.moveTo(right - stubW, y); g.lineTo(right, y); g.stroke();
            g.globalAlpha = 1;
          }

          if (l.major || toggles.allLevels) {
            const distPrio = num(refPx) ? Math.max(0, 14 - Math.abs(l.p - refPx) / Math.max(span * 0.08, 1e-6)) : 0;
            const boost = isPrimary ? 24 : isSecondary ? 12 : 0;
            const dim = !toggles.allLevels && !isPrimary && !isSecondary && !isKey;
            tags.push({
              y,
              tag: stg,
              price: fmt(l.p, b.dec),
              color: col,
              kind: "level",
              prio: (l.major ? (isKey ? 68 : 48) : 20) + boost + distPrio,
              dim,
            });
          }
        }
      }

      // Armed browser level alerts on active symbol
      alerts.forEach(a => {
        if (!a.armed || a.sym !== active || a.price < lo || a.price > hi) return;
        const ay = Math.round(yOf(a.price)) + 0.5;
        g.strokeStyle = C.pivot;
        g.setLineDash([6, 3]);
        g.lineWidth = 1.2;
        g.beginPath(); g.moveTo(left, ay); g.lineTo(right, ay); g.stroke();
        g.setLineDash([]);
        g.lineWidth = 1;
        tags.push({ y: ay, tag: "ALT", price: fmt(a.price, b.dec), color: C.pivot, kind: "alert", prio: 94 });
      });

      // Bottom range/activity histogram (calm muted alpha inside dedicated bottom band)
      let rmax = 1e-6;
      for (let i = 0; i < cs.length; i++) rmax = Math.max(rmax, cs[i].r);
      const bw = Math.max(2.2, Math.min(13, slot * 0.72));
      const vbw = Math.max(1.8, bw * 0.88);
      for (let i = 0; i < cs.length; i++) {
        const c = cs[i];
        const up = c.c >= c.o;
        g.fillStyle = up ? "rgba(38,166,154,0.34)" : "rgba(239,83,80,0.34)";
        const vh = Math.max(1.5, (c.r / rmax) * (volH - 6));
        g.fillRect(xOf(i) - vbw / 2, volB - vh, vbw, vh);
      }

      // Highlighted signal bar glow (from clicking banner)
      if (highlightBar >= 0 && highlightBar < cs.length && now < highlightUntil) {
        const hx = xOf(highlightBar);
        g.fillStyle = "rgba(240,185,11,0.12)";
        g.fillRect(hx - slot, top, slot * 2, priceB - top);
      }

      // Candlesticks (crisp 1px wicks + wider balanced bodies)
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
        const bh = Math.max(1.5, Math.abs(yo - yc));
        g.fillRect(Math.round(xOf(i) - bw / 2), Math.min(yo, yc), Math.max(2, Math.round(bw)), bh);
      }

      // Signal Tags (CALLS / PUTS arrow labels) with explicit collision avoidance against Money Box badges
      if (toggles.tags && st.sigTags && st.sigTags.length) {
        const rectsOverlap = (a, z) => !(a.x2 < z.x1 || a.x1 > z.x2 || a.y2 < z.y1 || a.y1 > z.y2);
        const placedSig = [];
        g.font = "700 " + (compact ? "8.5px " : "9px ") + FONT;
        for (let i = 0; i < st.sigTags.length; i++) {
          const tg = st.sigTags[i];
          if (tg.i >= cs.length) continue;
          const x = xOf(tg.i);
          const bull = tg.dir === "bull";
          const col = tg.gold ? C.pivot : (bull ? C.sup : C.res);
          const y = yOf(tg.p);
          const tip = bull ? y + 6 : y - 6;
          const dSize = 3.5;

          // Subtle triangle pointer
          g.fillStyle = col;
          g.beginPath();
          g.moveTo(x, tip);
          g.lineTo(x - dSize, tip + (bull ? dSize * 1.4 : -dSize * 1.4));
          g.lineTo(x + dSize, tip + (bull ? dSize * 1.4 : -dSize * 1.4));
          g.closePath();
          g.fill();

          const lbl = tg.label;
          const tw = g.measureText(lbl).width + 12;
          const ph = compact ? 15 : 16;
          let pxT = clamp(x - tw / 2, left + 2, right - tw - 4);
          let pyT = clamp(bull ? tip + dSize * 1.4 + 4 : tip - dSize * 1.4 - ph - 4, top + 2, priceB - ph - 2);

          // Avoid colliding with Money Box health badges or other signal tags
          const obstacles = usedBoxRects.concat(placedSig);
          for (let attempt = 0; attempt < 8; attempt++) {
            const cand = { x1: pxT - 2, y1: pyT - 2, x2: pxT + tw + 2, y2: pyT + ph + 2 };
            const hit = obstacles.find(o => rectsOverlap(cand, o));
            if (!hit) break;
            if (bull) {
              if (hit.y2 + 3 + ph <= priceB - 2) pyT = hit.y2 + 3;
              else if (hit.x1 - tw - 6 >= left + 2) pxT = hit.x1 - tw - 6;
              else pyT = clamp(hit.y1 - ph - 4, top + 2, priceB - ph - 2);
            } else {
              if (hit.y1 - ph - 3 >= top + 2) pyT = hit.y1 - ph - 3;
              else if (hit.x1 - tw - 6 >= left + 2) pxT = hit.x1 - tw - 6;
              else pyT = clamp(hit.y2 + 4, top + 2, priceB - ph - 2);
            }
          }
          placedSig.push({ x1: pxT - 2, y1: pyT - 2, x2: pxT + tw + 2, y2: pyT + ph + 2 });

          // Subtle connector line when badge shifted away from pointer to avoid collision
          const anchorY = bull ? pyT : pyT + ph;
          const ptrY = tip + (bull ? dSize * 1.4 : -dSize * 1.4);
          if (Math.abs(anchorY - ptrY) > 10) {
            g.strokeStyle = col;
            g.globalAlpha = 0.35;
            g.setLineDash([2, 2]);
            g.beginPath();
            g.moveTo(x, ptrY);
            g.lineTo(clamp(x, pxT + 4, pxT + tw - 4), anchorY);
            g.stroke();
            g.setLineDash([]);
            g.globalAlpha = 1;
          }

          g.fillStyle = "rgba(15,19,27,0.94)";
          roundRectPath(g, pxT, pyT, tw, ph, 4);
          g.fill();
          g.strokeStyle = col;
          g.globalAlpha = 0.72;
          g.lineWidth = 1;
          g.stroke();
          g.globalAlpha = 1;
          g.fillStyle = col;
          g.textAlign = "center";
          g.textBaseline = "middle";
          g.fillText(lbl, pxT + tw / 2, pyT + ph / 2 + 0.5);
        }
      }

      // Session Sweep + SMT (completed bars only) — clean translucent chip
      if (toggles.smt && st.smt && st.smt.length) {
        g.font = "600 9.5px " + FONT;
        for (let i = 0; i < st.smt.length; i++) {
          const m = st.smt[i];
          if (m.i >= cs.length) continue;
          const x = xOf(m.i);
          const bull = m.dir === "bull";
          const col = bull ? C.sup : C.res;
          const y = yOf(m.p);
          const tip = bull ? y + 6 : y - 6;
          const base = bull ? y + 14 : y - 14;
          g.fillStyle = col;
          g.beginPath(); g.moveTo(x, tip); g.lineTo(x - 4.5, base); g.lineTo(x + 4.5, base); g.closePath(); g.fill();
          if (narrow) continue;
          const label = m.kind ? m.tag : ("SMT · " + m.tag);
          const tw = g.measureText(label).width + 16;
          const ch = 17;
          const ly = clamp(bull ? base + 12 : base - 12, top + 12, priceB - 12);
          const lx = clamp(x - tw / 2, left + 4, right - tw - 4);
          // Thin connector line
          g.strokeStyle = col;
          g.globalAlpha = 0.4;
          g.beginPath(); g.moveTo(x, base); g.lineTo(x, bull ? ly - ch / 2 : ly + ch / 2); g.stroke();
          g.globalAlpha = 1;
          // Sleek rounded obsidian chip
          g.fillStyle = "rgba(15,19,27,0.90)";
          roundRectPath(g, lx, ly - ch / 2, tw, ch, 4);
          g.fill();
          g.strokeStyle = col;
          g.globalAlpha = 0.42;
          g.lineWidth = 1;
          g.stroke();
          g.globalAlpha = 1;
          // Accent dot
          g.fillStyle = col;
          g.beginPath(); g.arc(lx + 7, ly, 2.3, 0, Math.PI * 2); g.fill();
          g.fillStyle = C.white;
          g.textAlign = "left";
          g.textBaseline = "middle";
          g.fillText(label, lx + 13, ly + 0.5);
        }
      }

      // Last / Live price horizontal line + highest-priority inverted pill
      if (num(st.last)) {
        const ly = Math.round(yOf(st.last)) + 0.5;
        const lastBar = cs[cs.length - 1];
        const lastUp = lastBar.c >= lastBar.o;
        const lineCol = st.isLast ? "rgba(248,250,252,0.55)" : (lastUp ? C.bull : C.bear);
        const pillBg = st.isLast ? C.lastBg : (lastUp ? C.bull : C.bear);
        g.setLineDash([3, 3]);
        g.strokeStyle = lineCol;
        g.lineWidth = 1;
        g.beginPath(); g.moveTo(left, ly); g.lineTo(right, ly); g.stroke();
        g.setLineDash([]);
        tags.push({ y: ly, tag: st.isLast ? "LAST" : "LIVE", price: fmt(st.last, b.dec), color: pillBg, kind: "price", prio: 100 });
      }

      // Collision-free right-axis HUD pills (upgraded visual hierarchy, capped ~8-9 by default)
      const PILL_H = 18;
      const PILL_GAP = 21;
      const minY = top + PILL_H / 2;
      const maxY = priceB - PILL_H / 2;
      const fitMax = Math.max(4, Math.floor((maxY - minY) / PILL_GAP) + 1);
      const defaultCap = compact ? 7 : 9;
      const maxPills = toggles.allLevels ? Math.min(16, fitMax) : Math.min(defaultCap, fitMax);
      const kept = tags.slice().sort((a, z) => z.prio - a.prio).slice(0, maxPills);
      const hiddenCount = Math.max(0, tags.length - kept.length);
      kept.sort((a, z) => a.y - z.y);
      for (let i = 0; i < kept.length; i++) {
        kept[i].y = clamp(kept[i].y, minY, maxY);
      }
      for (let i = 1; i < kept.length; i++) {
        if (kept[i].y - kept[i - 1].y < PILL_GAP) kept[i].y = kept[i - 1].y + PILL_GAP;
      }
      if (kept.length) {
        if (kept[kept.length - 1].y > maxY) kept[kept.length - 1].y = maxY;
        for (let i = kept.length - 2; i >= 0; i--) {
          if (kept[i + 1].y - kept[i].y < PILL_GAP) kept[i].y = kept[i + 1].y - PILL_GAP;
        }
        if (kept[0].y < minY) kept[0].y = minY;
      }

      // Draw muted background axis tick labels only where they won't peek behind a HUD pill
      g.font = "10px " + FONT;
      g.fillStyle = C.axisText;
      g.textAlign = "right";
      g.textBaseline = "middle";
      for (let ti = 0; ti < axisTicks.length; ti++) {
        const tk = axisTicks[ti];
        const nearPill = kept.some(k => Math.abs(k.y - tk.y) < PILL_H * 0.85);
        if (!nearPill) g.fillText(fmt(tk.p, b.dec), W - 7, tk.y);
      }

      const pa = flashAlpha(st.pxFlash, now);
      const renderedPills = [];
      const drawOrder = kept.filter(t => t.kind !== "price").concat(kept.filter(t => t.kind === "price"));
      for (let i = 0; i < drawOrder.length; i++) {
        const t = drawOrder[i];
        const yy = Math.round(t.y);
        const pyTop = Math.round(yy - PILL_H / 2);
        const pxX = right + 3;
        const pxW = axisW - 6;
        renderedPills.push({ kind: t.kind, tag: t.tag, price: t.price, y: yy, top: pyTop, bottom: pyTop + PILL_H });

        if (t.kind === "price") {
          // High-contrast inverted LAST / LIVE pill
          g.fillStyle = t.color;
          roundRectPath(g, pxX, pyTop, pxW, PILL_H, 3);
          g.fill();
          if (pa > 0) {
            g.fillStyle = st.pxFlash.dir > 0 ? ("rgba(255,255,255," + (0.45 * pa).toFixed(3) + ")") : ("rgba(0,0,0," + (0.35 * pa).toFixed(3) + ")");
            roundRectPath(g, pxX, pyTop, pxW, PILL_H, 3);
            g.fill();
          }
          g.fillStyle = C.lastFg;
          g.textBaseline = "middle";
          if (!compact) {
            g.font = "700 9px " + FONT;
            g.textAlign = "left";
            g.fillText(t.tag, pxX + 6, yy + 0.5);
          }
          g.font = "700 10.5px " + FONT;
          g.textAlign = "right";
          g.fillText(t.price, pxX + pxW - 5, yy + 0.5);
        } else {
          // Sleek hairline obsidian pill with 2.5px semantic left accent bar
          g.globalAlpha = t.dim ? 0.56 : 1;
          g.fillStyle = C.pillBg;
          roundRectPath(g, pxX, pyTop, pxW, PILL_H, 3);
          g.fill();
          g.strokeStyle = C.pillRing;
          g.lineWidth = 1;
          g.stroke();
          // Semantic left accent strip
          g.fillStyle = t.color;
          roundRectPath(g, pxX, pyTop + 1, 2.5, PILL_H - 2, 1.5);
          g.fill();
          g.textBaseline = "middle";
          if (!compact) {
            g.font = "600 8.5px " + FONT;
            g.fillStyle = t.color;
            g.textAlign = "left";
            g.fillText(t.tag, pxX + 6.5, yy + 0.5);
          }
          g.font = "500 10px " + FONT;
          g.fillStyle = t.dim ? C.muted : C.white;
          g.textAlign = "right";
          g.fillText(t.price, pxX + pxW - 5, yy + 0.5);
          g.globalAlpha = 1;
        }
      }
      if (hiddenCount > 0 && !toggles.allLevels) {
        g.font = "500 9px " + FONT;
        g.fillStyle = C.axisText;
        g.textAlign = "center";
        g.textBaseline = "middle";
        g.fillText("+" + hiddenCount + " more", right + axisW / 2, volB - 8);
      }
      window.__attacheHudPills = renderedPills;
      root.setAttribute("data-pill-count", String(renderedPills.length));

      // Crisp hairline axis borders
      g.strokeStyle = C.axis;
      g.lineWidth = 1;
      g.beginPath();
      g.moveTo(right + 0.5, 0); g.lineTo(right + 0.5, H - timeH);
      g.moveTo(0, H - timeH + 0.5); g.lineTo(W, H - timeH + 0.5);
      g.stroke();

      // Hover crosshair + CURSOR pill + enhanced OHLC readout (vs Live + ET timestamp)
      if (hover && hover.x >= left && hover.x <= right && hover.y >= top && hover.y <= volB) {
        const idx = clamp(Math.floor((hover.x - left) / slot), 0, cs.length - 1);
        const c = cs[idx];
        const x = Math.round(xOf(idx)) + 0.5;
        const hy = Math.round(hover.y) + 0.5;
        g.setLineDash([3, 3]);
        g.strokeStyle = "rgba(148,163,184,0.45)";
        g.beginPath();
        g.moveTo(x, top); g.lineTo(x, volB);
        if (hover.y <= priceB) { g.moveTo(left, hy); g.lineTo(right, hy); }
        g.stroke();
        g.setLineDash([]);

        const hp = hover.y <= priceB ? (hi - ((hover.y - top) / (priceB - top)) * (hi - lo)) : c.c;
        // CURSOR pill on right axis
        if (hover.y <= priceB) {
          const cyTop = Math.round(clamp(hy - 9, top - 4, priceB - 18));
          g.fillStyle = C.pivot;
          roundRectPath(g, right + 3, cyTop, axisW - 6, 18, 3);
          g.fill();
          g.fillStyle = C.lastFg;
          g.textBaseline = "middle";
          if (!compact) {
            g.font = "700 8.5px " + FONT;
            g.textAlign = "left";
            g.fillText("CURSOR", right + 7, cyTop + 9.5);
          }
          g.font = "700 10.5px " + FONT;
          g.textAlign = "right";
          g.fillText(fmt(hp, b.dec), W - 7, cyTop + 9.5);
          root.setAttribute("data-cursor-px", fmt(hp, b.dec));
        } else {
          root.removeAttribute("data-cursor-px");
        }

        // Time pill on bottom axis (ET)
        const etStr = etLabel(c.t, !!b.h24);
        g.font = "600 10px " + FONT;
        const tw = g.measureText(etStr).width + 12;
        const tx = clamp(x - tw / 2, left, right - tw);
        g.fillStyle = C.lastBg;
        roundRectPath(g, tx, H - timeH + 4, tw, 18, 3);
        g.fill();
        g.fillStyle = C.lastFg;
        g.textAlign = "center";
        g.textBaseline = "middle";
        g.fillText(etStr, tx + tw / 2, H - timeH + 13.5);

        // Floating OHLC readout box with vs Live & ET timestamp
        const chg = c.c - c.o;
        const pct = c.o ? (chg / c.o) * 100 : 0;
        const refPx = num(st.last) ? st.last : c.c;
        const vsDiff = hp - refPx;
        const vsPct = refPx ? (vsDiff / refPx) * 100 : 0;
        const lines = [
          { t: fmt(hp, b.dec) + "  " + etStr, col: C.white, bold: true },
          { t: "vs Live " + fmtSigned(vsDiff, b.dec) + " (" + fmtSigned(vsPct, 2) + "%)", col: vsDiff >= 0 ? C.sup : C.res, bold: true },
          { t: "O " + fmt(c.o, b.dec) + "   H " + fmt(c.h, b.dec), col: C.white },
          { t: "L " + fmt(c.l, b.dec) + "   C " + fmt(c.c, b.dec), col: C.white },
          { t: "Bar " + fmtSigned(chg, b.dec) + " (" + fmtSigned(pct, 2) + "%)  Rng " + fmt(c.h - c.l, b.dec), col: chg >= 0 ? C.sup : C.res },
        ];
        g.font = "10.5px " + FONT;
        let bwid = 0;
        lines.forEach(ln => { bwid = Math.max(bwid, g.measureText(ln.t).width); });
        bwid += 18;
        const bhh = lines.length * 16 + 10;
        let bx = x + 14;
        if (bx + bwid > right) bx = Math.max(left + 4, x - 14 - bwid);
        const by = top + 6;
        g.fillStyle = "rgba(15,19,27,0.96)";
        g.strokeStyle = "rgba(148,163,184,0.28)";
        roundRectPath(g, bx, by, bwid, bhh, 5);
        g.fill();
        g.stroke();
        g.textAlign = "left";
        g.textBaseline = "middle";
        lines.forEach((ln, k) => {
          g.font = (ln.bold ? "600 " : "") + "10.5px " + FONT;
          g.fillStyle = ln.col;
          g.fillText(ln.t, bx + 9, by + 13 + k * 16);
        });
        root.setAttribute("data-hover-bar", String(idx));
        root.setAttribute("data-hover-info", JSON.stringify({ et: etStr, hp: Number(hp.toFixed(b.dec)), vsLive: Number(vsDiff.toFixed(b.dec)), vsLivePct: Number(vsPct.toFixed(2)) }));
      } else {
        root.removeAttribute("data-hover-bar");
        root.removeAttribute("data-cursor-px");
        root.removeAttribute("data-hover-info");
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
      // Check browser level alerts strictly on live ticks (never on k:"last")
      checkAlerts(sym, prev, px);
      const cs = st.candles;
      if (cs.length) {
        const lastBar = cs[cs.length - 1];
        const bucket = num(tsMs) ? Math.floor(tsMs / BAR_MS) * BAR_MS : lastBar.t;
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
      const d = ev && ev.detail;
      if (!d) return;
      if (d.type === "clear") { resetSignalOnly(); return; }
      let activePxDir = 0;
      let scoreDir = 0;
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
          if (!v || !num(v.p)) return;
          if (state[sym]) {
            const dir = applyLiveTick(sym, v.p, num(v.t) ? v.t : (d.raw.ts || Date.now()), v.k === "last");
            if (sym === active) activePxDir = dir;
          } else if (radarLevels[sym]) {
            extraPx[sym] = v.p;
          }
        });
      } else if (d.type === "tick" && d.raw) {
        const raw = d.raw;
        const sym = String(raw.sym || "").replace(/^[/]/, "").toUpperCase();
        const px = num(raw.p) ? raw.p : num(raw.px) ? raw.px : null;
        if (sym && num(px)) {
          if (state[sym]) {
            const dir = applyLiveTick(sym, px, raw.ts || Date.now(), raw.k === "last");
            if (sym === active) activePxDir = dir;
          } else if (radarLevels[sym]) {
            extraPx[sym] = px;
          }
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
        highlightBar = -1;
        updateHeader(0, 0);
        scheduleDraw();
      });
    });

    togInputs.forEach(inp => {
      inp.addEventListener("change", () => {
        const k = inp.getAttribute("data-k");
        if (k && Object.prototype.hasOwnProperty.call(toggles, k)) {
          toggles[k] = !!inp.checked;
          if (k === "tags") updateSignalBanner();
          scheduleDraw();
        }
      });
    });

    if (elLvlMode) {
      elLvlMode.addEventListener("click", () => {
        toggles.allLevels = !toggles.allLevels;
        elLvlMode.setAttribute("aria-pressed", toggles.allLevels ? "true" : "false");
        elLvlMode.textContent = toggles.allLevels ? "All levels" : "Key levels";
        scheduleDraw();
      });
    }
    if (elFitMode) {
      elFitMode.addEventListener("click", () => {
        toggles.fitLevels = !toggles.fitLevels;
        elFitMode.setAttribute("aria-pressed", toggles.fitLevels ? "true" : "false");
        scheduleDraw();
      });
    }

    if (elSigBan) {
      elSigBan.addEventListener("click", () => {
        const bi = parseInt(elSigBan.getAttribute("data-sig-bar") || "-1", 10);
        if (bi >= 0) {
          highlightBar = bi;
          highlightUntil = Date.now() + 1400;
          scheduleDraw();
        }
      });
    }

    if (elAlertBtn && elAlertDrawer) {
      const toggleDrawer = force => {
        const next = typeof force === "boolean" ? force : elAlertDrawer.hidden;
        elAlertDrawer.hidden = !next;
        elAlertBtn.setAttribute("aria-expanded", next ? "true" : "false");
        if (next && elAlertSym) elAlertSym.value = active;
      };
      elAlertBtn.addEventListener("click", () => toggleDrawer());
      if (elAlertClose) elAlertClose.addEventListener("click", () => toggleDrawer(false));
    }
    if (elAlertSnd) {
      elAlertSnd.addEventListener("change", () => {
        alertPrefs.sound = !!elAlertSnd.checked;
        savePrefs();
      });
    }
    if (elAlertDesk) {
      elAlertDesk.addEventListener("change", () => {
        alertPrefs.desktop = !!elAlertDesk.checked;
        savePrefs();
        if (alertPrefs.desktop && typeof window.Notification === "function" && window.Notification.permission === "default") {
          try { window.Notification.requestPermission(); } catch (e) {}
        }
      });
    }
    if (elAlertPrev) {
      elAlertPrev.addEventListener("click", () => {
        playChime();
        sendDeskNote("Attaché Level Alert", "Alert chime preview active.");
        showAlertStatus("Alert preview chimed.");
      });
    }
    if (elAlertForm) {
      elAlertForm.addEventListener("submit", ev => {
        ev.preventDefault();
        const sym = (elAlertSym && elAlertSym.value) || active;
        const price = parseFloat(elAlertPx ? elAlertPx.value : "");
        const mode = (elAlertMode && elAlertMode.value) || "touch";
        const note = elAlertNote ? elAlertNote.value.trim().slice(0, 36) : "";
        if (!num(price) || price <= 0) return;
        alerts.push({ id: "a" + Date.now() + "_" + Math.floor(Math.random() * 1000), sym, price, mode, note, armed: true, firedAt: 0 });
        saveAlerts();
        renderAlerts();
        if (elAlertPx) elAlertPx.value = "";
        if (elAlertNote) elAlertNote.value = "";
        showAlertStatus("Armed " + (state[sym] ? state[sym].base.name : sym) + " @ " + fmt(price, 2));
        scheduleDraw();
      });
    }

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
    setInterval(updateCountdown, 1000);

    // Initial render
    renderAlerts();
    updateHeader(0, 0);
    if (window.__attacheSig) onSignal({ detail: { type: "snap", sig: window.__attacheSig } });
    else scheduleDraw();
  } catch (e) {}
})();
