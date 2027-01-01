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
        // 24h PT so post-RTH labels (13:30, 17:40, 18:10) stay monotonic after 12:55
        return new Date(ms).toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: "America/Los_Angeles" });
      } catch (e) { return ""; }
    };

    // Per-symbol mutable runtime state (candles cloned from baseline so restore is exact)
    const state = {};
    SYMS.forEach(sym => {
      const b = DATA.syms[sym];
      state[sym] = {
        base: b,
        candles: (b.bars || []).map(r => ({ t: r[0], o: r[1], h: r[2], l: r[3], c: r[4], v: b.has_vol && num(r[5]) && r[5] >= 0 ? r[5] : null, r: Math.max(0, r[5] != null ? r[5] : r[2] - r[3]) })),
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


    // ===== Attaché Perches v17: multi-timeframe wick Attaché Zones + A+ gold overlap =====
    // Exact port of Attaché Perches v17 zone math: swing 3 left / 1 right, min wick 35% of the candle,
    // 5m/3m cap 0.50 x ATR, 30m cap 0.50 x 30m ATR, max 1 merged zone per side, today only,
    // close-through pruning on first confirmed close past far edge (Pine line 870),
    // Zone Health = clamp(round(100 - tests * 12 - maxPen * 35), 0, 100), tiers >=60 / 30-59 / <30,
    // merged zones & Gold overlaps take min(hp_a, hp_b).
    const PQ = { swL: 3, swR: 1, wickMin: 0.35, cap30: 0.5, wzCap: 0.5, maxN: 1, minW: 0.30, trim30: true, trim30Max: 0.30 };
    function calcZoneHp(tests, maxPen) {
      return clamp(Math.round(100 - tests * 12 - maxPen * 35), 0, 100);
    }
    function zoneHpDots(hp) {
      const filled = clamp(Math.round(hp / 20), 0, 5);
      return "●".repeat(filled) + "○".repeat(5 - filled);
    }
    function zoneHpColor(hp, baseCol) {
      return hp >= 60 ? baseCol : hp >= 30 ? "#ffb300" : "#ff1744";
    }
    function ordStr(n) {
      const r100 = n % 100, r10 = n % 10;
      const suf = (r100 >= 11 && r100 <= 13) ? "th" : r10 === 1 ? "st" : r10 === 2 ? "nd" : r10 === 3 ? "rd" : "th";
      return n + suf;
    }
    function calcWallHp(tests, maxPenAtr) {
      return clamp(Math.round(100 - tests * 12 - maxPenAtr * 18), 0, 100);
    }
    function wallHpTier(tag, hp, tests) {
      const ord = ordStr(tests) + " test";
      if (hp < 25) return { tier: "rd", bg: "#ff1744", fg: "#ffffff", text: tag + " " + hp + "% · CRITICAL (" + ord + ")" };
      if (hp < 60) return { tier: "am", bg: "#ffb300", fg: "#090c11", text: tag + " " + hp + "% · WEAKENING (" + ord + ")" };
      return { tier: "cy", bg: "#0d2b36", fg: "#00e5ff", text: tag + " " + ord };
    }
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
      a.push({ t, b, l, tc: 0, mp: 0, inZ: false });
      if (a.length > 40) a.shift();
    }
    function addPivZone(R, G, e, cap, close) {
      if (!e || !num(e.a)) return;
      const rr = Math.max(e.h - e.l, 1e-9);
      const minHW = PQ.minW * e.a; // exact Pine v18 line 974: zoneHW(0.15) * pva * 2.0 = 0.30 * pva
      if (e.pH) {
        const bt = Math.max(e.o, e.c);
        if ((e.h - bt) / rr >= PQ.wickMin && close <= e.h) {
          const zB0 = cap > 0 ? Math.max(bt, e.h - cap * e.a) : bt;
          pushZ(R, e.h, Math.min(zB0, e.h - minHW), e.t);
        }
      }
      if (e.pL) {
        const bb = Math.min(e.o, e.c);
        if ((bb - e.l) / rr >= PQ.wickMin && close >= e.l) {
          const zT0 = cap > 0 ? Math.min(bb, e.l + cap * e.a) : bb;
          pushZ(G, Math.max(zT0, e.l + minHW), e.l, e.t);
        }
      }
    }
    function splitTall30mBox(z, atrD) {
      if (!z || !PQ.trim30 || !num(atrD) || atrD <= 0) return [z];
      const maxH = PQ.trim30Max * atrD;
      const h = z.t - z.b;
      if (!(maxH > 0) || !(h > maxH)) return [z];
      const slab = Math.min(maxH * 0.5, h * 0.35);
      return [
        Object.assign({}, z, { t: z.t, b: z.t - slab, split: "top" }),
        Object.assign({}, z, { t: z.b + slab, b: z.b, split: "bot" }),
      ];
    }
    function estimateAtrD(st, cs) {
      if (st && st.base && num(st.base.atr_d) && st.base.atr_d > 0) return st.base.atr_d;
      if (!cs || !cs.length) return 0;
      const sym = st && st.sym ? st.sym : active;
      const byDay = {};
      for (let i = 0; i < cs.length; i++) {
        const c = cs[i], dk = dayKeyOf(c.t, sym);
        if (!byDay[dk]) byDay[dk] = { h: c.h, l: c.l };
        else { if (c.h > byDay[dk].h) byDay[dk].h = c.h; if (c.l < byDay[dk].l) byDay[dk].l = c.l; }
      }
      const ranges = Object.keys(byDay).map(k => byDay[k].h - byDay[k].l).filter(x => x > 0);
      if (!ranges.length) return 0;
      return ranges.reduce((a, b) => a + b, 0) / ranges.length;
    }
    function mergeZ(a, maxN) {
      const o = [];
      for (let k = 0; k < a.length; k++) {
        const z = a[a.length - 1 - k];
        const zHp = calcZoneHp(z.tc || 0, z.mp || 0);
        let merged = false;
        for (let j = 0; j < o.length; j++) {
          if (!merged && z.b <= o[j].t && z.t >= o[j].b) {
            o[j] = {
              t: Math.max(z.t, o[j].t),
              b: Math.min(z.b, o[j].b),
              l: Math.min(z.l, o[j].l),
              hp: Math.min(zHp, o[j].hp),
              tc: Math.max(z.tc || 0, o[j].tc || 0),
              mp: Math.max(z.mp || 0, o[j].mp || 0),
            };
            merged = true;
          }
        }
        if (!merged && o.length < maxN) o.push({ t: z.t, b: z.b, l: z.l, hp: zHp, tc: z.tc || 0, mp: z.mp || 0 });
      }
      return o;
    }
    function goldOvl(a5, a30) {
      const g = [];
      for (let i = 0; i < a5.length; i++) for (let j = 0; j < a30.length; j++) {
        if (a5[i].b <= a30[j].t && a5[i].t >= a30[j].b && !g.some(x => x.l === a30[j].l)) {
          const hp5 = num(a5[i].hp) ? a5[i].hp : 100;
          const hp30 = num(a30[j].hp) ? a30[j].hp : 100;
          g.push({ t: a30[j].t, b: a30[j].b, l: a30[j].l, hp: Math.min(hp5, hp30) });
        }
      }
      return g;
    }
    const _utcDayFmt = new Intl.DateTimeFormat("en-CA", { timeZone: "UTC" });
    const _etDayFmt = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" });
    const _dayCacheUtc = new Map(), _dayCacheEt = new Map();
    function dayKeyOf(ms, symOrH24) {
      // Daily roll per asset class (memoized by hour bucket for fast load):
      // - BTC (24/7 crypto): 00:00 UTC
      // - Index futures (ES, NQ): 18:00 ET (start of next trading day)
      // - US equities (SPY, QQQ): 00:00 ET calendar day
      try {
        const s = typeof symOrH24 === "string" ? symOrH24.toUpperCase() : "";
        if (s === "BTC") {
          const bk = Math.floor(ms / 3600000);
          let v = _dayCacheUtc.get(bk);
          if (v === undefined) { v = _utcDayFmt.format(new Date(bk * 3600000)); _dayCacheUtc.set(bk, v); }
          return v;
        }
        const isFut = s === "ES" || s === "NQ" || s === "MES" || s === "MNQ" || symOrH24 === true;
        const adj = ms + (isFut ? 6 * 3600000 : 0);
        const bk = Math.floor(adj / 3600000);
        let v = _dayCacheEt.get(bk);
        if (v === undefined) { v = _etDayFmt.format(new Date(bk * 3600000)); _dayCacheEt.set(bk, v); }
        return v;
      } catch (e) { return ""; }
    }
    function perchesOf(sym) {
      const st = state[sym], b = st.base;
      const covers = b.mx && b.mx.length && st.candles.length && b.mx[0][0] <= st.candles[0].t;
      const src = ((sym === "ES" || sym === "NQ") && covers ? b.mx : b.m1) || [];
      const empty = { r30: [], g30: [], r5: [], g5: [], r3: [], g3: [], goldP: [], goldC: [] };
      const m1 = mergedM1(st, src);
      if (m1.length < 20) return empty;
      const cs = st.candles;
      if (!cs.length) return empty;
      // Chart bars = real 5m candles (pipeline + live). Each chart bar's OHLC drives exact Pine v17 f_updateHpAndPrune.
      const chart = cs.map((c, i) => ({ t: c.t, h: c.h, l: c.l, c: c.c, end: c.t + BAR_MS }));
      const tick = b.tick || 0.01;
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
      for (let i = 0; i < chart.length; i++) {
        const cb = chart[i];
        const dk = dayKeyOf(cb.t, sym);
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
            for (let k = a.length - 1; k >= 0; k--) {
              const z = a[k];
              if ((red && cl > z.t) || (!red && cl < z.b)) {
                a.splice(k, 1);
                continue;
              }
              // Exact Pine v18 f_updateHpAndPrune (lines 879-892): no extra cb.t > z.l filter
              const overlaps = cb.l <= z.t && cb.h >= z.b;
              if (overlaps) {
                if (!z.inZ) { z.tc += 1; z.inZ = true; }
                const zh = Math.max(z.t - z.b, tick);
                const barPen = red ? clamp((cb.h - z.b) / zh, 0, 1) : clamp((z.t - cb.l) / zh, 0, 1);
                if (barPen > z.mp) z.mp = barPen;
              } else {
                z.inZ = false;
              }
            }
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
    const _etMinFmt = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour12: false, hour: "2-digit", minute: "2-digit" });
    const _etMinCache = new Map();
    function etMin(ms) {
      const mk = Math.floor(ms / 60000);
      let v = _etMinCache.get(mk);
      if (v !== undefined) return v;
      const s = _etMinFmt.format(new Date(mk * 60000));
      const p = s.split(":");
      v = (parseInt(p[0], 10) % 24) * 60 + parseInt(p[1], 10);
      _etMinCache.set(mk, v);
      return v;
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
      const src = ((sym === "ES" || sym === "NQ") && b.mx && b.mx.length ? b.mx : b.m1) || [];
      const m1 = mergedM1(st, src);
      const out = [];
      if (m1.length < 10) return out;
      const cs = st.candles;
      const completedUntil = st.livePx && cs.length ? cs[cs.length - 1].t : (cs.length ? cs[cs.length - 1].t + BAR_MS : Infinity);
      const tick = b.tick || 0.01;
      const M = sweepModel(m1, tick, completedUntil);
      const pairKey = sym === "SPY" ? "QQQ" : sym === "QQQ" ? "SPY" : sym === "ES" ? "NQ" : sym === "NQ" ? "ES" : null;
      let P = null, pIdx = null;
      if (pairKey) {
        const pst = state[pairKey] || null;
        const pb = pst ? pst.base : (DATA.syms[pairKey] || null);
        const psrc = (pb && ((pairKey === "ES" || pairKey === "NQ") && pb.mx && pb.mx.length ? pb.mx : pb.m1)) || (pairKey === "NQ" ? (DATA.pair_nq || []) : []);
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

    function ptFullLabel(ms, multiDay) {
      try {
        const d = new Date(ms);
        const t = d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: "America/Los_Angeles" });
        if (!multiDay) return t + " PT";
        const md = d.toLocaleDateString("en-US", { month: "2-digit", day: "2-digit", timeZone: "America/Los_Angeles" });
        return md + " " + t + " PT";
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

    // ===== Rolling VWAP (exact Pine v17 bounded time-window ring queue, 1/2/3/5 days, +-1sd & +-2sd) =====
    function computeRollingVwap(bars, days, minBars, tick) {
      const rvDays = (days === 5 || days === 3 || days === 2) ? days : 1;
      const rvWinMs = rvDays * 86400000;
      const minB = minBars || 10;
      const rvT = [], rvPV = [], rvP2V = [], rvV = [];
      let sumPV = 0, sumP2V = 0, sumV = 0;
      const hasRealVol = bars.some(c => num(c.v) && c.v > 0 && !c.ind);
      const vwap = [], up1 = [], dn1 = [], up2 = [], dn2 = [];
      let lastV = null, lastU1 = null, lastD1 = null, lastU2 = null, lastD2 = null;
      for (let i = 0; i < bars.length; i++) {
        const c = bars[i];
        const tp = (c.h + c.l + c.c) / 3;
        const barV = hasRealVol ? (!c.ind && num(c.v) && c.v > 0 ? c.v : 0) : (!c.ind ? 1 : 0);
        if (barV > 0) {
          const pv = tp * barV, p2v = tp * tp * barV;
          rvT.push(c.t); rvPV.push(pv); rvP2V.push(p2v); rvV.push(barV);
          sumPV += pv; sumP2V += p2v; sumV += barV;
          while (rvT.length > minB && (c.t - rvT[0]) > rvWinMs) {
            rvT.shift();
            sumPV -= rvPV.shift();
            sumP2V -= rvP2V.shift();
            sumV -= rvV.shift();
          }
          if (rvT.length > 4000) {
            rvT.shift();
            sumPV -= rvPV.shift();
            sumP2V -= rvP2V.shift();
            sumV -= rvV.shift();
          }
          if (rvT.length >= minB && sumV > 0) {
            const val = sumPV / sumV;
            const vari = Math.max(sumP2V / sumV - val * val, 0);
            const sd = Math.sqrt(vari);
            lastV = val; lastU1 = val + sd; lastD1 = val - sd; lastU2 = val + 2 * sd; lastD2 = val - 2 * sd;
          }
        }
        vwap.push(lastV); up1.push(lastU1); dn1.push(lastD1); up2.push(lastU2); dn2.push(lastD2);
      }
      return { vwap, up1, dn1, up2, dn2, days: rvDays };
    }

    // ===== Separate RTH PDH/PDL, PMH/PML, HOD/LOD derivation from available bar data =====
    // When multi-day 1m/mx bars exist (e.g. ES), separates prior-day RTH (9:30-16:00 ET) PDH/PDL
    // from extended-hours/globex prior day. When payload carries only 1 RTH day (e.g. SPY/QQQ),
    // falls back to b.levels for PDH/PDL/PMH/PML and computes HOD/LOD from today's bars.
    function deriveSessionLevels(sym) {
      const st = state[sym], b = st.base, cs = st.candles;
      const res = { pdh: null, pdl: null, pmh: null, pml: null, hod: null, lod: null, rthPdhSeparate: false };
      if (!cs.length) return res;
      const covers = b.mx && b.mx.length && cs.length && b.mx[0][0] <= cs[0].t;
      const src = (sym === "ES" && covers ? b.mx : b.m1) || [];
      const m1 = mergedM1(st, src);
      const barsForSess = m1.length ? m1 : cs;
      const byDayRth = {}, byDayExt = {}, pmByDay = {};
      for (let i = 0; i < barsForSess.length; i++) {
        const x = barsForSess[i];
        const dk = dayKeyOf(x.t, false);
        if (!dk) continue;
        const m = etMin(x.t);
        if (!byDayExt[dk]) byDayExt[dk] = { hi: x.h, lo: x.l };
        else { byDayExt[dk].hi = Math.max(byDayExt[dk].hi, x.h); byDayExt[dk].lo = Math.min(byDayExt[dk].lo, x.l); }
        if (m >= 570 && m < 960) {
          if (!byDayRth[dk]) byDayRth[dk] = { hi: x.h, lo: x.l };
          else { byDayRth[dk].hi = Math.max(byDayRth[dk].hi, x.h); byDayRth[dk].lo = Math.min(byDayRth[dk].lo, x.l); }
        } else if (m >= 240 && m < 570) {
          if (!pmByDay[dk]) pmByDay[dk] = { hi: x.h, lo: x.l };
          else { pmByDay[dk].hi = Math.max(pmByDay[dk].hi, x.h); pmByDay[dk].lo = Math.min(pmByDay[dk].lo, x.l); }
        }
      }
      const rthDays = Object.keys(byDayRth).sort();
      if (rthDays.length >= 2) {
        const prevRth = byDayRth[rthDays[rthDays.length - 2]];
        res.pdh = prevRth.hi; res.pdl = prevRth.lo; res.rthPdhSeparate = true;
      }
      if (rthDays.length >= 1 && !b.h24) {
        const curRth = byDayRth[rthDays[rthDays.length - 1]];
        res.hod = curRth.hi; res.lod = curRth.lo;
        const curPm = pmByDay[rthDays[rthDays.length - 1]];
        if (curPm) { res.pmh = curPm.hi; res.pml = curPm.lo; }
      } else {
        let hi = -Infinity, lo = Infinity;
        for (let i = 0; i < cs.length; i++) { hi = Math.max(hi, cs[i].h); lo = Math.min(lo, cs[i].l); }
        if (isFinite(hi)) { res.hod = hi; res.lod = lo; }
      }
      (b.levels || []).forEach(l => {
        if (!l || !num(l.p)) return;
        const u = String(l.label || "").toUpperCase();
        if (res.pdh == null && (u === "PDH" || u.indexOf("PRIOR DAY HIGH") >= 0)) res.pdh = l.p;
        if (res.pdl == null && (u === "PDL" || u.indexOf("PRIOR DAY LOW") >= 0)) res.pdl = l.p;
        if (res.pmh == null && (u === "PMH" || u.indexOf("PM HIGH") >= 0)) res.pmh = l.p;
        if (res.pml == null && (u === "PML" || u.indexOf("PM LOW") >= 0)) res.pml = l.p;
      });
      return res;
    }

    // ===== Intraday VWAP + 1m 200 EMA (v17 default) + 1m 200 SMA + 5m 200 EMA + Rolling VWAP =====
    const v17State = { rvwap: false, rvwapDays: 1, rvwapBands: false, barClose: true, wallHealth: true, manWalls: {} };
    const V17_KEY = "attache_cc_v17_prefs_v1";
    try {
      const sv = JSON.parse(localStorage.getItem(V17_KEY) || "{}");
      if (sv && typeof sv === "object") {
        if (typeof sv.rvwap === "boolean") v17State.rvwap = sv.rvwap;
        if ([1, 2, 3, 5].includes(sv.rvwapDays)) v17State.rvwapDays = sv.rvwapDays;
        if (typeof sv.rvwapBands === "boolean") v17State.rvwapBands = sv.rvwapBands;
        if (typeof sv.barClose === "boolean") v17State.barClose = sv.barClose;
        if (typeof sv.wallHealth === "boolean") v17State.wallHealth = sv.wallHealth;
        if (sv.manWalls && typeof sv.manWalls === "object") v17State.manWalls = sv.manWalls;
      }
    } catch (e) {}
    function saveV17() { try { localStorage.setItem(V17_KEY, JSON.stringify(v17State)); } catch (e) {} }

    function computeIndicators(sym) {
      const st = state[sym], b = st.base, cs = st.candles;
      const out = { vwap: [], ma1m: null, ma1mSma: null, ma5m: [], rvwap: null, sess: deriveSessionLevels(sym) };
      if (!cs.length) return out;
      const hasRealVol = cs.some(c => num(c.v) && c.v > 0 && !c.ind);
      let startIdx = 0;
      if (!b.h24) {
        if (num(b.rth_start_ms)) {
          const ri = cs.findIndex(c => c.t >= b.rth_start_ms);
          startIdx = ri >= 0 ? ri : 0;
        } else if (b.rth_idx != null && b.rth_idx >= 0) {
          startIdx = b.rth_idx;
        }
      }
      let sumPV = 0, sumV = 0, prevDayV = null;
      for (let i = 0; i < cs.length; i++) {
        const c = cs[i];
        if (i < startIdx) { out.vwap.push(null); continue; }
        const dk = dayKeyOf(c.t, sym);
        if (prevDayV !== null && dk !== prevDayV && !c.ind) { sumPV = 0; sumV = 0; }
        if (!c.ind) prevDayV = dk;
        const tp = (c.h + c.l + c.c) / 3;
        if (hasRealVol) {
          // Real-volume VWAP: accumulate only on bars with real volume > 0; hold last VWAP across zero-vol/post-RTH bars (never range-weight!)
          if (!c.ind && num(c.v) && c.v > 0) { sumPV += tp * c.v; sumV += c.v; }
        } else {
          // Fallback when payload carries no volume field: equal-weight typical price, holding continuously across post-RTH bars
          if (!c.ind) { sumPV += tp; sumV += 1; }
        }
        out.vwap.push(sumV > 0 ? sumPV / sumV : null);
      }
      // 5m 200 EMA (cyan EMA) — continuous across all bars including post-RTH indicative bars
      if (cs.length >= 20) {
        const k = 2 / (200 + 1);
        let ema = cs[0].c;
        for (let i = 0; i < cs.length; i++) {
          ema = i === 0 ? cs[i].c : (cs[i].c * k + ema * (1 - k));
          out.ma5m.push(ema);
        }
      }
      // 1m 200 EMA (v17 c200Type="EMA" default) + 1m 200 SMA (1m-on-5m extra line)
      const covers = b.mx && b.mx.length && cs.length && b.mx[0][0] <= cs[0].t;
      const src = ((sym === "ES" || sym === "NQ") && covers ? b.mx : b.m1) || [];
      const m1 = mergedM1(st, src);
      if (m1.length >= 200) {
        let sFirst = 0;
        for (let i = 0; i < 200; i++) sFirst += m1[i].c;
        let ema1 = sFirst / 200;
        const k1 = 2 / (200 + 1);
        for (let i = 200; i < m1.length; i++) ema1 = m1[i].c * k1 + ema1 * (1 - k1);
        out.ma1m = ema1;
        let sLast = 0;
        for (let i = m1.length - 200; i < m1.length; i++) sLast += m1[i].c;
        out.ma1mSma = sLast / 200;
      }
      out.rvwap = computeRollingVwap(cs, v17State.rvwapDays, 10, b.tick || 0.01);
      return out;
    }

    // ===== Wall / King Test Count & Health (exact Pine v17 showWallHealth) =====
    function computeWallHealth(sym) {
      const st = state[sym], b = st.base, cs = st.candles;
      if (!cs.length) return [];
      const end = st.livePx ? cs.length - 1 : cs.length;
      const tick = b.tick || 0.01;
      const atr = atrW(cs, 14);
      const sess = (st.ind && st.ind.sess) || deriveSessionLevels(sym);
      const man = (v17State.manWalls && v17State.manWalls[sym]) || {};
      const defs = [
        { tag: "PMH", lvl: sess.pmh, manual: false, col: "#ff4d79" },
        { tag: "PML", lvl: sess.pml, manual: false, col: "#00e676" },
        { tag: "PDH", lvl: sess.pdh, manual: false, col: "#b026ff" },
        { tag: "PDL", lvl: sess.pdl, manual: false, col: "#c084fc" },
        { tag: "HOD", lvl: sess.hod, manual: false, col: "#ff4d79" },
        { tag: "LOD", lvl: sess.lod, manual: false, col: "#00e676" },
        { tag: "CW", lvl: num(man.cw) && man.cw > 0 ? man.cw : null, manual: true, col: "#ff3b5c" },
        { tag: "PW", lvl: num(man.pw) && man.pw > 0 ? man.pw : null, manual: true, col: "#22e39a" },
        { tag: "KING", lvl: num(man.king) && man.king > 0 ? man.king : null, manual: true, col: "#ffd700" },
      ];
      const out = [];
      for (let d = 0; d < defs.length; d++) {
        const w = defs[d];
        if (!num(w.lvl) || w.lvl <= 0) continue;
        let tests = 0, maxPenAtr = 0, inBand = false;
        for (let i = 0; i < end; i++) {
          const c = cs[i];
          const a = num(atr[i]) ? atr[i] : Math.max(c.h - c.l, tick);
          const tol = Math.max(a * 0.15, tick * 2);
          if (c.l <= w.lvl + tol && c.h >= w.lvl - tol) {
            if (!inBand) { tests += 1; inBand = true; }
            const penAtr = clamp(Math.max(c.h - w.lvl, w.lvl - c.l) / Math.max(a, tick), 0, 2.0);
            if (penAtr > maxPenAtr) maxPenAtr = penAtr;
          } else {
            inBand = false;
          }
        }
        const hp = calcWallHp(tests, maxPenAtr);
        const tier = tests >= 1 ? wallHpTier(w.tag, hp, tests) : { tier: "idle", bg: "rgba(21,27,38,0.8)", fg: "#8592a6", text: w.tag + " · untouched" };
        out.push({ tag: w.tag, lvl: w.lvl, manual: w.manual, col: w.col, tests, maxPenAtr: Number(maxPenAtr.toFixed(2)), hp, tier });
      }
      return out;
    }

    // ===== Zone Health (exact Pine v17 formula; close-throughs pruned structurally = 0) =====
    // Formula: hp = clamp(round(100 - tests * 12 - maxPen * 35), 0, 100)
    // Tiers: >= 60 zone color, 30-59 #ffb300, < 30 #ff1744. Merged & Gold zones carry precomputed min(hp_a, hp_b).
    function zoneHealth(z, side, cs, endIdx, tick) {
      if (z && num(z.hp)) {
        const pct = clamp(Math.round(z.hp), 0, 100);
        return { pct, dots: Math.round(pct / 20), dotStr: zoneHpDots(pct), visits: z.tc || 0, maxPen: Number((z.mp || 0).toFixed(2)) };
      }
      const H = Math.max(z.t - z.b, tick || 0.01);
      let inside = false, visits = 0, maxPen = 0;
      for (let i = 0; i < endIdx; i++) {
        const c = cs[i];
        const touched = c.l <= z.t && c.h >= z.b;
        if (touched) {
          if (!inside) { visits++; inside = true; }
          const pen = side === "demand"
            ? clamp((z.t - c.l) / H, 0, 1)
            : clamp((c.h - z.b) / H, 0, 1);
          if (pen > maxPen) maxPen = pen;
        } else {
          inside = false;
        }
      }
      const pct = calcZoneHp(visits, maxPen);
      return { pct, dots: Math.round(pct / 20), dotStr: zoneHpDots(pct), visits, maxPen: Number(maxPen.toFixed(2)) };
    }

    // ===== Signal Tags (CALLS / PUTS exact port of live DZ TEST v18/v17) =====
    // 1. Gold A+ Attaché Zone fresh touch (Pine 1100-1110, 24h, no c.t > z.l mismatch).
    // 2. Exact RTH Tops & Bottoms reversal rules (Pine 1359-1413: pPMH/cPML/cPDL, pREV/cREV, pW/cW, pZT, p30/c30).
    function detectSignalTagsFor(sym, cs, P, ind, tick, endIdx) {
      if (!P || !cs.length) return [];
      const end = num(endIdx) ? Math.min(endIdx, cs.length) : cs.length;
      const out = [];
      const taggedBar = {};

      // 1. Gold A+ Attaché Zone touches (exact Pine 1100-1110: no c.t > z.l filter)
      let prevGC = false, prevGP = false;
      for (let i = 0; i < end; i++) {
        const c = cs[i];
        let nowGC = false, nowGP = false;
        for (let k = 0; k < P.goldC.length; k++) {
          const z = P.goldC[k];
          if (c.l <= z.t && c.h >= z.b) { nowGC = true; break; }
        }
        for (let k = 0; k < P.goldP.length; k++) {
          const z = P.goldP[k];
          if (c.h >= z.b && c.l <= z.t) { nowGP = true; break; }
        }
        if (nowGC && !prevGC) {
          out.push({ i, t: c.t, p: c.l, px: c.c, dir: "bull", label: "CALLS", banner: "BOTTOM", gold: true, kind: "goldC" });
          taggedBar[i] = true;
        }
        if (nowGP && !prevGP) {
          out.push({ i, t: c.t, p: c.h, px: c.c, dir: "bear", label: "PUTS", banner: "TOP", gold: true, kind: "goldP" });
          taggedBar[i] = true;
        }
        prevGC = nowGC;
        prevGP = nowGP;
      }

      // 2. Exact Pine v18 RTH Tops & Bottoms rules (lines 1359-1413)
      const atr = atrW(cs, 14);
      const hasRealVol = cs.some(c => num(c.v) && c.v > 0 && !c.ind);
      const sess = (ind && ind.sess) || {};
      const pmhLvl = num(sess.pmh) ? sess.pmh : null;
      const pmlLvl = num(sess.pml) ? sess.pml : null;
      const pdhLvl = num(sess.pdh) ? sess.pdh : null;
      const pdlLvl = num(sess.pdl) ? sess.pdl : null;
      const vwapArr = (ind && ind.vwap) || [];
      const ma5mArr = (ind && ind.ma5m) || [];
      const rzTop = P.r5.length ? P.r5[0].t : null, rzBot = P.r5.length ? P.r5[0].b : null;
      const gzTop = P.g5.length ? P.g5[0].t : null, gzBot = P.g5.length ? P.g5[0].b : null;
      const r30Top = P.r30.length ? P.r30[0].t : null, r30Bot = P.r30.length ? P.r30[0].b : null;
      const g30Top = P.g30.length ? P.g30[0].t : null, g30Bot = P.g30.length ? P.g30[0].b : null;
      const inBox = (px, t, bt) => num(t) && num(bt) && px <= t && px >= bt;
      const ovl = (lo, hi, t, bt) => num(t) && num(bt) && lo <= t && hi >= bt;
      const inRed = px => inBox(px, rzTop, rzBot) || inBox(px, r30Top, r30Bot);
      const inGreen = px => inBox(px, gzTop, gzBot) || inBox(px, g30Top, g30Bot);
      const winHi = (idx, n) => { let m = -Infinity; for (let k = Math.max(0, idx - n + 1); k <= idx; k++) if (cs[k].h > m) m = cs[k].h; return m; };
      const winLo = (idx, n) => { let m = Infinity; for (let k = Math.max(0, idx - n + 1); k <= idx; k++) if (cs[k].l < m) m = cs[k].l; return m; };
      const volSma = (idx, n) => {
        if (!hasRealVol) return 0;
        let s = 0, cnt = 0;
        for (let k = Math.max(0, idx - n + 1); k <= idx; k++) { const v = num(cs[k].v) ? cs[k].v : 0; s += v; cnt++; }
        return cnt ? s / cnt : 0;
      };
      const wFlag = new Array(end).fill(0);
      let prevDay = null, dayHigh = -Infinity, dayLow = Infinity;
      let sweptPml = false, sweptPdl = false;
      let pmhTagCnt = 0, pmlTagCnt = 0, pdlTagCnt = 0, revCnt = 0, fadeCnt = 0, cwCnt = 0, ztCnt = 0;
      let lastPutB = -100, lastCallB = -100;
      const COOLDOWN = 6, OPP_COOL = 2, VOL_X = 1.30, W_TOL = 0.25, REV_DROP_ATR = 1.5, REV_RECLAIM = 0.5;

      for (let i = 0; i < end; i++) {
        const c = cs[i];
        const dk = dayKeyOf(c.t, sym);
        if (dk !== prevDay) {
          prevDay = dk;
          dayHigh = c.h; dayLow = c.l;
          sweptPml = false; sweptPdl = false;
          pmhTagCnt = 0; pmlTagCnt = 0; pdlTagCnt = 0; revCnt = 0; fadeCnt = 0; cwCnt = 0; ztCnt = 0;
        } else {
          if (c.h > dayHigh) dayHigh = c.h;
          if (c.l < dayLow) dayLow = c.l;
        }
        const mins = etMin(c.t);
        const inRTH = mins >= 570 && mins < 960;
        const inWin = (a, b) => mins >= a && mins < b;
        if (inRTH && pmlLvl != null && c.l < pmlLvl) sweptPml = true;
        if (inRTH && pdlLvl != null && c.l < pdlLvl) sweptPdl = true;

        const a = num(atr[i]) ? atr[i] : Math.max(c.h - c.l, tick || 0.01);
        const rng = Math.max(c.h - c.l, tick || 1e-9);
        const upperWick = c.h - Math.max(c.o, c.c);
        const lowerWick = Math.min(c.o, c.c) - c.l;
        const uwPct = upperWick / rng;
        const lwPct = lowerWick / rng;
        const hh6 = winHi(i, 6), hh24 = winHi(i, 24), ll24 = winLo(i, 24), hh48 = winHi(i, 48);
        wFlag[i] = (c.h >= hh6 - W_TOL * a && uwPct >= PQ.wickMin) ? 1 : 0;
        let wClust = 0;
        for (let k = Math.max(0, i - 5); k <= i; k++) wClust += wFlag[k];

        const vAvg = volSma(i, 20);
        const volOk = !hasRealVol || (num(c.v) && vAvg > 0 && c.v >= vAvg * VOL_X);
        const vwapV = num(vwapArr[i]) ? vwapArr[i] : null;
        const maRaw = num(ma5mArr[i]) ? ma5mArr[i] : null;
        const maRef = maRaw;
        const nearVwap = vwapV != null && Math.abs(c.c - vwapV) <= 0.25 * a;
        const callHOD = (dayHigh - c.c <= 0.35 * a) || (dayHigh - c.h <= 0.35 * a);
        const putLOD = (c.c - dayLow <= 0.35 * a) || (c.l - dayLow <= 0.35 * a);
        const callRed = inRed(c.c) || (rzBot != null && c.c < rzBot && (rzBot - c.c) <= 0.25 * a);
        const putGreen = inGreen(c.c) || (gzTop != null && c.c > gzTop && (c.c - gzTop) <= 0.25 * a);
        const putAbv200 = inRTH && maRef != null && c.c > maRef;
        const oppCoolP = (i - lastCallB) < OPP_COOL;
        const oppCoolC = (i - lastPutB) < OPP_COOL;
        const putGate = !putLOD && !putGreen && !nearVwap && !oppCoolP && (i - lastPutB) >= COOLDOWN;
        const callGate = !callHOD && !callRed && !nearVwap && !oppCoolC && (i - lastCallB) >= COOLDOWN;

        // 3. PMH / PML / PDL sweep & reclaim (Pine 1360-1362)
        const pPMH = putGate && pmhTagCnt === 0 && inRTH && mins >= 585 && pmhLvl != null && c.h >= pmhLvl && c.c < pmhLvl;
        const cPML = callGate && pmlTagCnt === 0 && inRTH && mins >= 585 && pmlLvl != null && sweptPml && c.c > c.o && c.c > pmlLvl && c.l <= pmlLvl + 0.25 * a;
        const cPDL = callGate && pdlTagCnt === 0 && inRTH && mins >= 585 && pdlLvl != null && sweptPdl && c.c > c.o && c.c > pdlLvl && c.l <= pdlLvl + 0.25 * a;

        // 5. Reversal (A REV, Pine 1380-1387)
        const revHiDrop = winHi(i, 3), revLoRec = winLo(i, 3), revHiRec = winHi(i, 3), revLoDrop = winLo(i, 3);
        const revFreshL = winLo(i, 12), revFreshH = winHi(i, 12);
        const dropDnAmt = revHiDrop - revLoRec;
        const dropUpAmt = revHiRec - revLoDrop;
        const cRevRule = dropDnAmt >= REV_DROP_ATR * a && (c.c - revLoRec) >= dropDnAmt * REV_RECLAIM && revLoRec <= revFreshL + 0.1 * a;
        const pRevRule = dropUpAmt >= REV_DROP_ATR * a && (revHiRec - c.c) >= dropUpAmt * REV_RECLAIM && revHiRec >= revFreshH - 0.1 * a;
        const prevLow = i > 0 ? cs[i - 1].l : c.l;
        const bouncePdlOk = (pdlLvl != null && c.l <= pdlLvl + 0.5 * a) || c.l >= prevLow;
        const noRevC2Ok = (maRaw == null || c.c > maRaw) || (vwapV == null || c.c > vwapV);

        const pREV = putGate && !putAbv200 && inRTH && inWin(585, 955) && revCnt < 2 && c.h >= hh24 && uwPct >= 0.45 && c.c < c.o && volOk && pRevRule;
        const cREV = callGate && inRTH && inWin(585, 955) && revCnt < 2 && c.l <= ll24 && lwPct >= 0.45 && c.c > c.o && volOk && noRevC2Ok && cRevRule && bouncePdlOk;

        // Wick Cluster (W / FADE, Pine 1390-1399)
        const hh3 = winHi(i, 3);
        const sweptPmhPdh3 = (pmhLvl != null && hh3 >= pmhLvl && c.c < pmhLvl) || (pdhLvl != null && hh3 >= pdhLvl && c.c < pdhLvl);
        const fadeAbv200Ok = !putAbv200 || sweptPmhPdh3;
        const pWRaw = putGate && inRTH && inWin(585, 930) && !inWin(720, 780) && fadeCnt < 2 && wClust >= 2 && c.c < c.o && c.h >= hh48 - 0.5 * a;
        const pW = pWRaw && fadeAbv200Ok;
        const cW = callGate && inRTH && inWin(585, 930) && cwCnt < 2 && c.l <= ll24 && rng >= a && lwPct >= 0.65 && volOk;

        // Z TOP (Pine 1401-1403)
        const pZT = putGate && mins >= 450 && mins < 1020 && ztCnt < 2 && c.h >= hh48 && uwPct >= 0.5 && c.c < c.o && inRed(c.h);

        // 30m box touch (Pine 1405-1406)
        const p30 = putGate && !putAbv200 && inRTH && inWin(585, 600) && ovl(c.l, c.h, r30Top, r30Bot) && c.c < c.o;
        const c30 = callGate && inRTH && inWin(660, 720) && ovl(c.l, c.h, g30Top, g30Bot) && c.c > c.o;

        const firePut = pPMH || pREV || pW || pZT || p30;
        const fireCall = cPML || cPDL || cREV || cW || c30;

        if (firePut && !taggedBar[i]) {
          if (pPMH) pmhTagCnt++;
          if (pREV) revCnt++;
          if (pW) fadeCnt++;
          if (pZT) ztCnt++;
          lastPutB = i;
          out.push({ i, t: c.t, p: c.h, px: c.c, dir: "bear", label: "PUTS", banner: "TOP", gold: false, kind: pPMH ? "pPMH" : pREV ? "pREV" : pW ? "pW" : pZT ? "pZT" : "p30" });
        }
        if (fireCall && !taggedBar[i]) {
          if (cPML) pmlTagCnt++;
          if (cPDL) pdlTagCnt++;
          if (cREV) revCnt++;
          if (cW) cwCnt++;
          lastCallB = i;
          out.push({ i, t: c.t, p: c.l, px: c.c, dir: "bull", label: "CALLS", banner: "BOTTOM", gold: false, kind: cPML ? "cPML" : cPDL ? "cPDL" : cREV ? "cREV" : cW ? "cW" : "c30" });
        }
      }
      out.sort((a, z) => a.i - z.i);
      return out.slice(-8);
    }
    function detectSignalTags(sym) {
      const st = state[sym];
      const end = st.livePx ? st.candles.length - 1 : st.candles.length;
      return detectSignalTagsFor(sym, st.candles, st.perches, st.ind, st.base.tick || 0.01, end);
    }

    function recompute(sym) {
      const st = state[sym];
      try { st.smt = sessionSweepOf(sym); } catch (e) { st.smt = []; }
      try { st.perches = perchesOf(sym); } catch (e) { st.perches = null; }
      try { st.ind = computeIndicators(sym); } catch (e) { st.ind = { vwap: [], ma1m: null, ma1mSma: null, ma5m: [], rvwap: null, sess: {} }; }
      try { st.walls = computeWallHealth(sym); } catch (e) { st.walls = []; }
      try { st.sigTags = detectSignalTags(sym); } catch (e) { st.sigTags = []; }
    }
    SYMS.forEach(s => { state[s].perches = null; state[s].ind = { vwap: [], ma1m: null, ma1mSma: null, ma5m: [], rvwap: null, sess: {} }; state[s].walls = []; state[s].sigTags = []; recompute(s); });

    toggles.tags = true;
    toggles.topsBottoms = true;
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
          items.push({ sym, name: b.name, px, absPct: 0, pct: 0, label: "Attaché Zone", inBox: true, isChart: true, lvlPx: px });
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

    function visibleSignalTags(st) {
      const raw = st.sigTags || [];
      return raw.filter(tg => tg.gold ? toggles.tags : toggles.topsBottoms);
    }

    // ===== Signal Banner (BOTTOM · CALLS / TOP · PUTS, PT timestamp) =====
    function updateSignalBanner() {
      if (!elSigBan) return;
      const st = state[active], b = st.base;
      const tags = visibleSignalTags(st);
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
      tm.textContent = ptFullLabel(latest.t, !!b.h24);
      elSigBan.appendChild(tm);
      elSigBan.setAttribute("data-sig-bar", String(latest.i));
      elSigBan.hidden = false;
    }

    // Exact Pine v17 bar-close countdown: H:MM:SS if >= 1h, else MM:SS, else "CLOSED"
    function fmtBarCountdown(remMs) {
      if (!num(remMs) || remMs <= 0) return "CLOSED";
      const totSec = Math.floor(remMs / 1000);
      const h = Math.floor(totSec / 3600);
      const m = Math.floor((totSec % 3600) / 60);
      const s = totSec % 60;
      if (h > 0) return h + ":" + String(m).padStart(2, "0") + ":" + String(s).padStart(2, "0");
      return String(m).padStart(2, "0") + ":" + String(s).padStart(2, "0");
    }

    function futuresStatusApplies() {
      return !!window.AttacheFuturesRT && ["ES", "NQ", "MES", "MNQ", "SPX", "SPY", "QQQ", "GC", "CL", "BTC"].indexOf(active) >= 0;
    }
    function futuresChartLive() {
      const v = futuresStatusApplies() ? window.AttacheFuturesRT.get(active) : null;
      return !!(v && v.fresh && !state[active].isInd && state[active].last === v.p);
    }
    function futuresAsOf(ms) {
      if (!num(ms) || !isFinite(ms)) return "";
      const opt = { timeZone: "America/Los_Angeles" };
      const d = new Date(ms);
      const day = x => x.toLocaleDateString("en-CA", opt);
      const prefix = day(d) === day(new Date()) ? "" : d.toLocaleDateString("en-US", { ...opt, month: "numeric", day: "numeric" }) + " ";
      return "as of " + prefix + d.toLocaleTimeString("en-US", { ...opt, hour: "numeric", minute: "2-digit" }) + " PT";
    }
    function updateCountdown() {
      if (!elLive || !elCd) return;
      const st = state[active], b = st.base;
      let showLive = !!((liveSig || b.h24) && !st.isLast && st.livePx);
      const liveTxt = elLive.querySelector("[data-lc='livetxt']"), dot = elLive.querySelector("i");
      let muted = false, label = "LIVE";
      if (futuresStatusApplies()) {
        showLive = futuresChartLive();
        if (!showLive) {
          const rt = window.AttacheFuturesRT.get(active);
          const last = st.candles && st.candles[st.candles.length - 1];
          let ts = num(st.lastTickT) ? st.lastTickT : (last ? last.t : null);
          if (st.isInd && last && last.ind && !num(st.lastTickT)) ts = last.t;
          if (!st.isInd && rt && rt.p === st.last) ts = rt.t;
          label = futuresAsOf(ts);
          muted = !!label;
        }
      }
      if (liveTxt && liveTxt.textContent !== label) liveTxt.textContent = label;
      if (dot) dot.style.display = muted ? "none" : "";
      elLive.style.color = muted ? "#8a93a6" : "";
      elLive.style.fontWeight = muted ? "400" : "";
      elLive.style.letterSpacing = muted ? "normal" : "";
      if (futuresStatusApplies()) {
        const key = active + ":" + (showLive ? "live" : "asof");
        if (root.getAttribute("data-fut-status") !== key) {
          root.setAttribute("data-fut-status", key);
          if (typeof scheduleDraw === "function") scheduleDraw();
        }
      }
      elLive.hidden = !(showLive || muted);
      if (showLive && v17State.barClose) {
        const now = Date.now();
        const timeClose = (Math.floor(now / BAR_MS) + 1) * BAR_MS;
        elCd.textContent = " · " + fmtBarCountdown(timeClose - now);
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
        if (pxDir && !st.isLast && (!futuresStatusApplies() || futuresChartLive())) pulseEl(elPx, pxDir);
        else elPx.classList.remove("lc-fu", "lc-fd");
      }
      if (elLast) {
        if (st.isInd) {
          elLast.hidden = false;
          elLast.textContent = "INDICATIVE";
          elLast.style.background = "rgba(255,176,0,0.16)";
          elLast.style.borderColor = "rgba(255,176,0,0.55)";
          elLast.style.color = "#ffb000";
        } else {
          elLast.textContent = "LAST";
          elLast.style.background = "";
          elLast.style.borderColor = "";
          elLast.style.color = "";
          elLast.hidden = !st.isLast;
        }
      }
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

    /* AB-58 session zoom: default view = current session (most recent 3:00 PM PT futures open -> now; SPY/QQQ from
       6:30 AM PT), at least the last 40 bars, last full session while closed. Wheel / drag zoom and pan; double-click resets. */
    const VIEW = {};   /* sym -> {n, end} user zoom/pan; absent = session default */
    const PTF2 = new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit", weekday: "short", hour: "2-digit", minute: "2-digit", hour12: false });
    function ptP(ms) {
      const o = {}; PTF2.formatToParts(new Date(ms)).forEach(p => o[p.type] = p.value);
      let hr = +o.hour; if (hr === 24) hr = 0;
      return { y: +o.year, mo: +o.month, d: +o.day, wd: { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }[o.weekday], mins: hr * 60 + (+o.minute) };
    }
    function ptMs(y, mo, d, mins) { /* PT wall clock -> epoch ms, DST-safe */
      const want = Date.UTC(y, mo - 1, d, Math.floor(mins / 60), mins % 60); let t = want + 8 * 3600000;
      for (let k = 0; k < 3; k++) { const p = ptP(t), got = Date.UTC(p.y, p.mo - 1, p.d, Math.floor(p.mins / 60), p.mins % 60); if (got === want) return t; t += want - got; }
      return t;
    }
    const HOLZ = { "2026-01-01": 1, "2026-01-19": 1, "2026-02-16": 1, "2026-04-03": 1, "2026-05-25": 1, "2026-06-19": 1, "2026-07-03": 1, "2026-09-07": 1, "2026-11-26": 1, "2026-12-25": 1, "2027-01-01": 1 };
    const isoP = p => p.y + "-" + String(p.mo).padStart(2, "0") + "-" + String(p.d).padStart(2, "0");
    function sessionWindow(sym, now) {
      const cash = sym === "SPY" || sym === "QQQ";
      const openM = cash ? 390 : 900, closeM = cash ? 780 : 840; /* 6:30-13:00 PT cash; 15:00 -> 14:00 PT next day futures/BTC */
      const always = sym === "BTC";
      for (let back = 0; back < 8; back++) {
        const day = ptP(now - back * 86400000);
        const start = ptMs(day.y, day.mo, day.d, openM);
        if (start > now) continue;
        if (cash) { if (day.wd === 0 || day.wd === 6 || HOLZ[isoP(day)]) continue; }
        else if (!always) { if (day.wd === 5 || day.wd === 6) continue; } /* futures open Sun-Thu 15:00 PT */
        const nd = ptP(start + (cash ? 0 : 86400000) + 3600000 * (cash ? 0 : 2));
        const end = cash ? ptMs(day.y, day.mo, day.d, closeM) : ptMs(nd.y, nd.mo, nd.d, closeM);
        const hol = !always && HOLZ[isoP(day)];
        if (now < end && !hol) return { start, end: now, live: true };
        return { start, end, live: false };
      }
      return null;
    }
    function defaultView(sym, cs, barMs) {
      const n = cs.length; if (!n) return { a: 0, b: 0 };
      const w = sessionWindow(sym, Date.now());
      let a = 0, b = n - 1;
      if (w) {
        let i = n - 1; while (i >= 0 && cs[i].t > w.end) i--;
        b = Math.max(0, i);
        let j = 0; while (j < n && cs[j].t + barMs <= w.start) j++;
        a = Math.min(j, b);
      }
      if (b - a + 1 < 40) a = Math.max(0, b - 39);
      return { a, b };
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
      const minFuturePx = compact ? 98 : 138;
      const barMsZ = cs.length > 1 ? Math.max(60000, cs[1].t - cs[0].t) : 300000;
      let vz0, vz1;
      const ov = VIEW[active];
      if (ov) {
        const cnt = Math.max(10, Math.min(cs.length, ov.n));
        vz1 = Math.max(cnt - 1, Math.min(cs.length - 1, ov.end));
        vz0 = Math.max(0, vz1 - cnt + 1);
      } else { const dv = defaultView(active, cs, barMsZ); vz0 = dv.a; vz1 = dv.b; }
      const visN = Math.max(1, vz1 - vz0 + 1);
      const atLiveEdge = vz1 >= cs.length - 1;
      const rightBars = atLiveEdge ? (compact ? 3 : 4) : 0;
      const slot = Math.max(0.35, pw / (visN + rightBars));
      const xOf = i => left + slot * (i - vz0 + 0.5);
      const lastCandleRight = left + (cs.length - vz0) * slot;
      root.__ab58View = { sym: active, a: vz0, b: vz1, n: cs.length, user: !!ov };

      // Smart Y-axis auto-zoom: fit visible candles cleanly by default; Fit levels expands for distant targets
      let lo = Infinity, hi = -Infinity;
      for (let i = vz0; i <= vz1; i++) {
        lo = Math.min(lo, cs[i].l);
        hi = Math.max(hi, cs[i].h);
      }
      if (atLiveEdge && num(st.last)) { lo = Math.min(lo, st.last); hi = Math.max(hi, st.last); }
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
      g.save(); g.beginPath(); g.rect(left, 0, right - left, H); g.clip();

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

      // Time axis (PT) + whisper-quiet vertical grid (extends across POST-RTH · INDICATIVE zone)
      g.textAlign = "center";
      const labelEvery = Math.max(1, Math.round((narrow ? 76 : 86) / Math.max(slot, 1)));
      const lastBarT = cs.length ? cs[cs.length - 1].t : 0;
      const maxSlots = Math.max(cs.length, Math.floor((right - left) / Math.max(slot, 1)));
      let lastLblX = -999;
      for (let i = vz0; i < Math.max(maxSlots, vz1 + 1); i++) {
        if ((i - vz0) % labelEvery !== 0) continue;
        const x = Math.round(xOf(i)) + 0.5;
        if (x < left + 14 || x > right - 14 || (x - lastLblX) < (narrow ? 44 : 52)) continue;
        const ts = i < cs.length ? cs[i].t : (lastBarT ? lastBarT + (i - (cs.length - 1)) * 300000 : 0);
        if (!ts) continue;
        // Future-padding slots to the right of the last bar are extrapolated; never print a time later than now (PT wall clock)
        if (i >= cs.length && ts > Date.now()) continue;
        lastLblX = x;
        g.strokeStyle = C.grid;
        g.beginPath(); g.moveTo(x, top); g.lineTo(x, volB); g.stroke();
        g.fillStyle = i >= cs.length || (cs[i] && cs[i].ind) ? "rgba(255,176,0,0.78)" : C.axisText;
        g.fillText(ptLabel(ts), x, H - timeH / 2);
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

      // Attaché Perches v17 (30m Attaché Zones, 5m & 3m wick zones, A+ gold overlap) + Zone Health (60/30 tiers, 5-dot readout)
      if (toggles.zones && st.perches) {
        const P = st.perches;
        const endIdx = st.livePx ? cs.length - 1 : cs.length;
        const refPxZ = num(st.last) ? st.last : cs[cs.length - 1].c;
        const goldByL = {};
        P.goldP.concat(P.goldC).forEach(gz => { goldByL[gz.l] = gz; });
        const boxSpecs = [];
        const addSpec = (z, side, fill, edgeCol, label, shortTag, isGold, addAxis, prio) => {
          if (!z || z.t < lo || z.b > hi) return;
          const gz = isGold ? goldByL[z.l] : null;
          const zForHp = gz ? { t: z.t, b: z.b, l: z.l, hp: gz.hp, tc: z.tc, mp: z.mp } : z;
          const zhInfo = zoneHealth(zForHp, side, cs, endIdx, b.tick);
          const mid = (z.t + z.b) / 2;
          const dist = Math.abs(mid - refPxZ);
          boxSpecs.push({ z, side, fill, edgeCol, label, shortTag, isGold, addAxis, prio, dist, zhInfo });
        };
        const atrD = estimateAtrD(st, cs);
        const push30 = (arr, red) => arr.forEach(z => {
          const isG = !!goldByL[z.l];
          if (isG) addSpec(z, red ? "supply" : "demand", "rgba(240,185,11,0.12)", "rgba(240,185,11,0.45)", red ? "A+ SELL" : "A+ BUY", "A+", true, true, 100);
          else splitTall30mBox(z, atrD).forEach(sz => addSpec(sz, red ? "supply" : "demand", red ? "rgba(240,90,101,0.085)" : "rgba(38,185,154,0.085)", red ? "rgba(240,90,101,0.34)" : "rgba(38,185,154,0.34)", red ? "30M SELL" : "30M BUY", "30M", false, true, 70));
        });
        push30(P.r30, true); push30(P.g30, false);
        P.r5.forEach(z => addSpec(z, "supply", "rgba(240,90,101,0.06)", "rgba(240,90,101,0.28)", "5M SELL", "5M", false, false, 60));
        P.g5.forEach(z => addSpec(z, "demand", "rgba(38,185,154,0.06)", "rgba(38,185,154,0.28)", "5M BUY", "5M", false, false, 60));
        P.r3.forEach(z => addSpec(z, "supply", "rgba(240,90,101,0.04)", "rgba(240,90,101,0.22)", "3M SELL", "3M", false, false, 40));
        P.g3.forEach(z => addSpec(z, "demand", "rgba(38,185,154,0.04)", "rgba(38,185,154,0.22)", "3M BUY", "3M", false, false, 40));

        // Sort: Gold A+ first, then closest to current price
        boxSpecs.sort((a, z) => (z.isGold ? 1 : 0) - (a.isGold ? 1 : 0) || a.dist - z.dist || z.prio - a.prio);
        const maxBoxes = toggles.allLevels ? boxSpecs.length : 3;
        const shownBoxes = boxSpecs.slice(0, maxBoxes);
        const hiddenBoxes = Math.max(0, boxSpecs.length - shownBoxes.length);

        const badgeMinX = Math.ceil(lastCandleRight) + 8;
        const maxBadgeW = Math.max(68, right - badgeMinX - 4);

        shownBoxes.forEach(sp => {
          const { z, side, fill, edgeCol, label, shortTag, isGold, addAxis, zhInfo } = sp;
          const y1 = yOf(Math.min(z.t, hi)), y2 = yOf(Math.max(z.b, lo));
          const zh = Math.max(3, y2 - y1);
          g.fillStyle = fill;
          g.fillRect(left, y1, pw, zh);
          g.strokeStyle = edgeCol;
          g.lineWidth = 1;
          g.beginPath();
          g.moveTo(left, Math.round(y1) + 0.5); g.lineTo(right, Math.round(y1) + 0.5);
          g.moveTo(left, Math.round(y1 + zh) + 0.5); g.lineTo(right, Math.round(y1 + zh) + 0.5);
          g.stroke();

          healthSummary.push({ label, side, pct: zhInfo.pct, dots: zhInfo.dots, dotStr: zhInfo.dotStr, visits: zhInfo.visits, t: z.t, b: z.b });
          const baseCol = isGold ? C.pivot : (side === "supply" ? C.res : C.sup);
          const hCol = zoneHpColor(zhInfo.pct, baseCol);

          // Compact Perches v17 5-dot badge strictly inside future-padding zone (never overlapping candles)
          g.font = "600 " + (compact ? "8px " : "8.5px ") + FONT;
          let pillTxt = compact
            ? (shortTag + " " + zhInfo.pct + "%")
            : (shortTag + " " + zhInfo.dotStr + " " + zhInfo.pct + "%");
          let tw = g.measureText(pillTxt).width + 14;
          if (tw > maxBadgeW) {
            pillTxt = shortTag + " " + zhInfo.pct + "%";
            tw = Math.min(maxBadgeW, g.measureText(pillTxt).width + 12);
          }
          const ph = compact ? 14 : 15;
          const pxBox = Math.max(badgeMinX, right - tw - 5);
          let pyBox = clamp(y1 + (zh - ph) / 2, top + 2, priceB - ph - 2);
          for (let uy = 0; uy < usedZoneY.length; uy++) {
            if (Math.abs(pyBox - usedZoneY[uy]) < ph + 3) {
              pyBox = clamp(usedZoneY[uy] + ph + 3, top + 2, priceB - ph - 2);
            }
          }
          usedZoneY.push(pyBox);
          usedBoxRects.push({ x1: pxBox - 4, y1: pyBox - 3, x2: pxBox + tw + 4, y2: pyBox + ph + 3 });

          g.fillStyle = "rgba(15,19,27,0.94)";
          roundRectPath(g, pxBox, pyBox, tw, ph, 4);
          g.fill();
          g.strokeStyle = hCol;
          g.globalAlpha = 0.55;
          g.lineWidth = 1;
          g.stroke();
          g.globalAlpha = 1;

          g.fillStyle = hCol;
          g.textAlign = "center";
          g.textBaseline = "middle";
          g.fillText(pillTxt, pxBox + tw / 2, pyBox + ph / 2 + 0.5);

          if (addAxis) {
            const pCol = isGold ? C.pivot : (side === "supply" ? C.res : C.sup);
            const hiTag = isGold ? "G-HI" : "BX-HI";
            const loTag = isGold ? "G-LO" : "BX-LO";
            if (z.t >= lo && z.t <= hi) tags.push({ y: yOf(z.t), tag: hiTag, price: fmt(z.t, b.dec), color: pCol, kind: "box", prio: isGold ? 86 : 66 });
            if (z.b >= lo && z.b <= hi) tags.push({ y: yOf(z.b), tag: loTag, price: fmt(z.b, b.dec), color: pCol, kind: "box", prio: isGold ? 85 : 64 });
          }
        });

        if (hiddenBoxes > 0 && !toggles.allLevels) {
          g.font = "500 8.5px " + FONT;
          const mTxt = "+" + hiddenBoxes + (hiddenBoxes === 1 ? " box" : " boxes");
          const mw = g.measureText(mTxt).width + 12;
          const mh = 13;
          const mx = Math.max(badgeMinX, right - mw - 5);
          const lastY = usedZoneY.length ? usedZoneY[usedZoneY.length - 1] + 18 : top + 6;
          const my = clamp(lastY, top + 2, priceB - mh - 2);
          g.fillStyle = "rgba(15,19,27,0.86)";
          roundRectPath(g, mx, my, mw, mh, 3);
          g.fill();
          g.strokeStyle = "rgba(148,163,184,0.22)";
          g.lineWidth = 1;
          g.stroke();
          g.fillStyle = C.muted;
          g.textAlign = "center";
          g.textBaseline = "middle";
          g.fillText(mTxt, mx + mw / 2, my + mh / 2 + 0.5);
          usedBoxRects.push({ x1: mx - 3, y1: my - 2, x2: mx + mw + 3, y2: my + mh + 2 });
        }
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
          g.fillStyle = "rgba(139,165,224,0.88)";
          g.textAlign = "left";
          g.font = "500 9.5px " + FONT;
          const orbLbl = "15m ORB " + fmt(o.lo, b.dec) + "–" + fmt(o.hi, b.dec);
          const orbLblX = (x1 - left < 18) ? Math.min(x2 + 6, right - 150) : (x1 + 8);
          g.fillText(orbLbl, orbLblX, Math.max(top + 10, y1 - 8));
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
        if (v17State.rvwap && st.ind.rvwap && st.ind.rvwap.vwap.length) {
          const rv = st.ind.rvwap;
          drawLine(rv.vwap, C.white, null, 1.4, 0.85);
          if (v17State.rvwapBands) {
            drawLine(rv.up1, "rgba(230,235,244,0.34)", [4, 4], 1, 0.85);
            drawLine(rv.dn1, "rgba(230,235,244,0.34)", [4, 4], 1, 0.85);
            drawLine(rv.up2, "rgba(230,235,244,0.18)", [2, 4], 1, 0.85);
            drawLine(rv.dn2, "rgba(230,235,244,0.18)", [2, 4], 1, 0.85);
          }
          const lastRv = rv.vwap[rv.vwap.length - 1];
          if (num(lastRv) && lastRv >= lo && lastRv <= hi) {
            tags.push({ y: yOf(lastRv), tag: "RVWAP", price: fmt(lastRv, b.dec), color: C.white, kind: "ma", prio: 84 });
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

      // Post-RTH INDICATIVE shaded backdrop + subtle divider
      const firstIndIdx = cs.findIndex(c => c.ind);
      if (firstIndIdx >= 0) {
        const indX = Math.max(left, Math.round(xOf(firstIndIdx) - slot / 2) + 0.5);
        g.fillStyle = "rgba(255,176,0,0.045)";
        g.fillRect(indX, top, Math.max(0, right - indX), volB - top);
        g.save();
        g.setLineDash([3, 3]);
        g.strokeStyle = "rgba(255,176,0,0.42)";
        g.lineWidth = 1;
        g.beginPath(); g.moveTo(indX, top); g.lineTo(indX, volB); g.stroke();
        g.setLineDash([]);
        g.font = "700 9px " + FONT;
        g.fillStyle = "rgba(255,176,0,0.85)";
        g.textAlign = "left";
        g.textBaseline = "top";
        g.fillText("POST-RTH · INDICATIVE", Math.min(indX + 6, right - 125), top + 4);
        g.restore();
      }

      // Candlesticks (crisp 1px wicks + wider balanced bodies; post-RTH INDICATIVE bars shaded & dashed)
      for (let i = 0; i < cs.length; i++) {
        const c = cs[i];
        const x = Math.round(xOf(i)) + 0.5;
        const up = c.c >= c.o;
        const col = up ? C.bull : C.bear;
        const yo = yOf(c.o), yc = yOf(c.c);
        const bh = Math.max(1.5, Math.abs(yo - yc));
        const rx = Math.round(xOf(i) - bw / 2), rw = Math.max(2, Math.round(bw));
        if (c.ind) {
          g.save();
          g.strokeStyle = up ? "rgba(38,166,154,0.75)" : "rgba(239,83,80,0.75)";
          g.fillStyle = up ? "rgba(38,166,154,0.34)" : "rgba(239,83,80,0.34)";
          g.lineWidth = 1;
          g.setLineDash([2, 2]);
          g.beginPath(); g.moveTo(x, yOf(c.h)); g.lineTo(x, yOf(c.l)); g.stroke();
          g.fillRect(rx, Math.min(yo, yc), rw, bh);
          g.strokeRect(rx + 0.5, Math.min(yo, yc) + 0.5, Math.max(1, rw - 1), Math.max(1, bh - 1));
          g.restore();
        } else {
          g.strokeStyle = col;
          g.fillStyle = col;
          g.lineWidth = 1;
          g.beginPath(); g.moveTo(x, yOf(c.h)); g.lineTo(x, yOf(c.l)); g.stroke();
          g.fillRect(rx, Math.min(yo, yc), rw, bh);
        }
      }

      // Wall / King Health badges (exact Pine v17 showWallHealth, rendered subtly along left-inner margin)
      const wallSummary = (st.walls || []).map(w => ({ tag: w.tag, lvl: w.lvl, tests: w.tests, hp: w.hp, text: w.tier.text, tier: w.tier.tier }));
      root.setAttribute("data-wall-health", JSON.stringify(wallSummary));
      if (v17State.wallHealth && st.walls && st.walls.length) {
        const testedWalls = st.walls.filter(w => w.lvl >= lo && w.lvl <= hi && (w.tests >= 1 || w.manual));
        testedWalls.forEach(w => {
          if (!w.manual) return;
          const wy = Math.round(yOf(w.lvl)) + 0.5;
          g.setLineDash([5, 4]);
          g.strokeStyle = w.col;
          g.globalAlpha = 0.65;
          g.lineWidth = 1.1;
          g.beginPath(); g.moveTo(left, wy); g.lineTo(right, wy); g.stroke();
          g.setLineDash([]);
          g.globalAlpha = 1;
          tags.push({ y: wy, tag: w.tag, price: fmt(w.lvl, b.dec), color: w.col, kind: "level", prio: 88 });
        });
        const badgeWalls = testedWalls.filter(w => w.tests >= 1);
        const maxWallBadges = toggles.allLevels ? badgeWalls.length : (compact ? 2 : 3);
        const usedWallY = [];
        g.font = "600 " + (compact ? "8px " : "8.5px ") + FONT;
        badgeWalls.slice(0, maxWallBadges).forEach(w => {
          const txt = compact ? (w.tag + " " + w.hp + "% (" + ordStr(w.tests) + ")") : w.tier.text;
          const tw = g.measureText(txt).width + 12;
          const ph = 14;
          const wx = left + 6;
          let wy = clamp(yOf(w.lvl) - ph / 2, top + 16, priceB - ph - 4);
          for (let k = 0; k < usedWallY.length; k++) {
            if (Math.abs(wy - usedWallY[k]) < ph + 3) wy = clamp(usedWallY[k] + ph + 3, top + 16, priceB - ph - 4);
          }
          usedWallY.push(wy);
          g.fillStyle = w.tier.bg;
          g.globalAlpha = 0.90;
          roundRectPath(g, wx, wy, tw, ph, 3);
          g.fill();
          g.globalAlpha = 1;
          g.fillStyle = w.tier.fg;
          g.textAlign = "left";
          g.textBaseline = "middle";
          g.fillText(txt, wx + 6, wy + ph / 2 + 0.5);
        });
      }

      // Signal Tags (Gold Touches + Tops & Bottoms) with same-side cluster dedupe in Key levels mode
      const visTagsRaw = visibleSignalTags(st);
      const visTags = toggles.allLevels ? visTagsRaw : (() => {
        const minGap = cs.length > 150 ? 14 : 10;
        const keptT = [];
        for (let i = 0; i < visTagsRaw.length; i++) {
          const tg = visTagsRaw[i];
          const prevIdx = keptT.findIndex(k => k.dir === tg.dir && Math.abs(tg.i - k.i) < minGap);
          if (prevIdx >= 0) {
            if (tg.gold || !keptT[prevIdx].gold) keptT[prevIdx] = tg;
          } else {
            keptT.push(tg);
          }
        }
        return keptT;
      })();
      if (visTags.length) {
        const rectsOverlap = (a, z) => !(a.x2 < z.x1 || a.x1 > z.x2 || a.y2 < z.y1 || a.y1 > z.y2);
        const placedSig = [];
        g.font = "700 " + (compact ? "8.5px " : "9px ") + FONT;
        for (let i = 0; i < visTags.length; i++) {
          const tg = visTags[i];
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

          // Avoid colliding with Attaché Zone health badges or other signal tags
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
        const lineCol = st.isInd ? "#ffb000" : (st.isLast ? "rgba(248,250,252,0.55)" : (lastUp ? C.bull : C.bear));
        const pillBg = st.isInd ? "#b87a00" : (st.isLast ? C.lastBg : (lastUp ? C.bull : C.bear));
        g.setLineDash(st.isInd ? [5, 3] : [3, 3]);
        g.strokeStyle = lineCol;
        g.lineWidth = 1;
        g.beginPath(); g.moveTo(left, ly); g.lineTo(right, ly); g.stroke();
        g.setLineDash([]);
        tags.push({ y: ly, tag: st.isInd ? "INDICATIVE" : (st.isLast || (futuresStatusApplies() && !futuresChartLive()) ? "LAST" : "LIVE"), price: fmt(st.last, b.dec), color: pillBg, kind: "price", prio: 100 });
      }

      // Collision-free right-axis HUD pills (clean spacing; folds dim MINOR/1m200 pills when tight in Key levels mode)
      const PILL_H = 18;
      const PILL_GAP = 23;
      const minY = top + PILL_H / 2;
      const maxY = priceB - PILL_H / 2;
      const fitMax = Math.max(4, Math.floor((maxY - minY) / PILL_GAP) + 1);
      const defaultCap = compact ? 6 : 8;
      const maxPills = toggles.allLevels ? Math.min(16, fitMax) : Math.min(defaultCap, fitMax);
      const sortedTags = tags.slice().sort((a, z) => z.prio - a.prio);
      const kept = [];
      for (let i = 0; i < sortedTags.length && kept.length < maxPills; i++) {
        const cand = sortedTags[i];
        if (!toggles.allLevels && (cand.dim || cand.tag === "MINOR" || cand.tag === "1m200")) {
          if (kept.some(k => Math.abs(k.y - cand.y) < PILL_GAP * 1.15)) continue;
        }
        kept.push(cand);
      }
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
      g.restore(); /* end plot clip */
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

      // Hover crosshair + CURSOR pill + enhanced OHLC readout (vs Live + PT timestamp)
      if (hover && hover.x >= left && hover.x <= right && hover.y >= top && hover.y <= volB) {
        const idx = clamp(vz0 + Math.floor((hover.x - left) / slot), 0, cs.length - 1);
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

        // Time pill on bottom axis (PT)
        const etStr = ptFullLabel(c.t, !!b.h24);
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

        // Floating OHLC readout box with vs Live & PT timestamp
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
        root.setAttribute("data-hover-info", JSON.stringify({ pt: etStr, hp: Number(hp.toFixed(b.dec)), vsLive: Number(vsDiff.toFixed(b.dec)), vsLivePct: Number(vsPct.toFixed(2)) }));
      } else {
        root.removeAttribute("data-hover-bar");
        root.removeAttribute("data-cursor-px");
        root.removeAttribute("data-hover-info");
      }
    }

    function mergeIndBars(sym, rawBars) {
      const st = state[sym];
      if (!st || !Array.isArray(rawBars) || !rawBars.length || !window.AttacheIndicative) return;
      const cs = st.candles;
      const lastRealT = cs.reduce((m, c) => (!c.ind && c.t > m ? c.t : m), 0);
      let changed = 0;
      rawBars.forEach(rb => {
        const pb = window.AttacheIndicative.projectBar(sym, rb);
        if (!pb || pb.t <= lastRealT) return;
        const idx = cs.findIndex(c => c.t === pb.t);
        if (idx >= 0) { if (cs[idx].ind) { cs[idx] = pb; changed++; } }
        else { cs.push(pb); changed++; }
        noteM1(st, pb.t, pb.o, pb.h, pb.l, pb.c);
      });
      if (changed) {
        cs.sort((a, z) => a.t - z.t);
        const last = cs[cs.length - 1];
        if (last && last.ind) { st.last = last.c; st.isInd = true; st.isLast = false; st.livePx = true; }
        recompute(sym);
      }
    }

    function applyLiveTick(sym, px, tsMs, isLast, isInd) {
      const st = state[sym];
      if (!st || !num(px)) return 0;
      if (isLast && !isInd && st.isInd) return 0;
      const b = st.base;
      const prev = st.last;
      st.isLast = !!isLast && !isInd;
      st.isInd = !!isInd;
      st.last = px;
      if (isLast && !isInd) {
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
        if (bucket > lastBar.t && (b.h24 || isInd || bucket - lastBar.t <= 1800000)) {
          cs.push({ t: bucket, o: px, h: px, l: px, c: px, r: 0, v: 0, ind: !!isInd });
          recompute(sym);
        } else if (!isInd || lastBar.ind) {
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
      SYMS.forEach(sym => { const st = state[sym]; if ((st.base.h24 || st.isInd) && st.livePx) keep[sym] = { candles: st.candles, last: st.last, isLast: st.isLast, isInd: st.isInd, livePx: st.livePx, pxFlash: st.pxFlash, lastTickT: st.lastTickT }; });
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

    function syncFreshFutures() {
      /* Fresh real-time ticks take priority over initial backfill and indicative data. */
      const RT = window.AttacheFuturesRT;
      if (!RT) return false;
      let changed = false;
      ["ES", "NQ", "MES", "MNQ", "SPX", "SPY", "QQQ", "GC", "CL", "BTC"].forEach(sym => {
        const st = state[sym];
        let v = null;
        try { v = RT.get(sym); } catch (e) { return; }
        if (!st || !v || !num(v.p)) return;
        const last = st.candles && st.candles[st.candles.length - 1];
        if (st.isInd || st.isLast || st.last !== v.p || (last && last.c !== v.p)) {
          const ts = Math.max(Date.now(), num(st.lastTickT) ? st.lastTickT : 0);
          applyLiveTick(sym, v.p, ts, false, false);
          changed = true;
        }
      });
      return changed;
    }

    function refreshFreshFutures() {
      if (syncFreshFutures()) {
        updateHeader(0, 0);
        scheduleDraw();
      } else updateCountdown();
    }

    function onSignal(ev) {
      const d = ev && ev.detail;
      if (!d) return;
      handleSignal(d);
      if (syncFreshFutures()) {
        updateHeader(0, 0);
        scheduleDraw();
      }
    }

    function handleSignal(d) {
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
            const isInd = v.k === "indicative" || v.fc === "indicative" || !!v.ind;
            const dir = applyLiveTick(sym, v.p, num(v.t) ? v.t : (d.raw.ts || Date.now()), v.k === "last", isInd);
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
          if (k === "tags" || k === "topsBottoms") updateSignalBanner();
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
      const curView = () => { const v = root.__ab58View; return v && v.sym === active ? v : null; };
      const setView = (n, end) => {
        const cs = state[active].candles, v = curView(); if (!v || !cs.length) return;
        n = Math.max(10, Math.min(cs.length, Math.round(n)));
        end = Math.max(n - 1, Math.min(cs.length - 1, Math.round(end)));
        if (end >= cs.length - 1 && v && !VIEW[active]) { /* keep */ }
        VIEW[active] = { n, end };
        scheduleDraw();
      };
      cv.addEventListener("wheel", e => {
        const v = curView(); if (!v) return;
        e.preventDefault();
        const r = cv.getBoundingClientRect(), fx = Math.max(0, Math.min(1, (e.clientX - r.left - 10) / Math.max(1, r.width - 10)));
        const n0 = v.b - v.a + 1, n1 = n0 * (e.deltaY > 0 ? 1.18 : 1 / 1.18);
        const anchor = v.a + fx * n0;
        setView(n1, anchor + (1 - fx) * n1);
      }, { passive: false });
      let drag = null;
      cv.addEventListener("pointerdown", e => { const v = curView(); if (v) { drag = { x: e.clientX, a: v.a, b: v.b, moved: false }; try { cv.setPointerCapture(e.pointerId); } catch (x) {} } });
      cv.addEventListener("pointermove", e => {
        if (!drag) return;
        const v = curView(); if (!v) return;
        const r = cv.getBoundingClientRect(), n = drag.b - drag.a + 1;
        const plotW = Math.max(1, r.width - 10 - (r.width < 520 ? 84 : r.width < 580 ? 102 : 136));
        const dx = e.clientX - drag.x; if (Math.abs(dx) > 3) drag.moved = true;
        if (!drag.moved) return;
        const shift = Math.round(-dx / (plotW / (n + 3)));
        const end = drag.b + shift;
        if (end >= state[active].candles.length - 1 && shift >= 0 && !VIEW[active]) return;
        VIEW[active] = { n, end: Math.max(n - 1, Math.min(state[active].candles.length - 1, end)) };
        scheduleDraw();
      });
      const endDrag = () => { drag = null; };
      cv.addEventListener("pointerup", endDrag); cv.addEventListener("pointercancel", endDrag);
      cv.addEventListener("dblclick", () => { delete VIEW[active]; scheduleDraw(); });
    }

    window.addEventListener("attache:sig", onSignal);
    window.addEventListener("attache:futrt", refreshFreshFutures);
    window.addEventListener("resize", scheduleDraw);
    setInterval(updateCountdown, 1000);

    // Wire Perches v17 controls drawer (Rolling VWAP, Wall/King manual inputs, Bar-close countdown)
    const elV17Btn = document.getElementById("lcV17Btn");
    const elV17Drawer = document.getElementById("lcV17Drawer");
    const elV17Close = document.getElementById("lcV17Close");
    const elRvwapOn = document.getElementById("lcRvwapOn");
    const elRvwapWin = document.getElementById("lcRvwapWin");
    const elRvwapBands = document.getElementById("lcRvwapBands");
    const elBarCloseOn = document.getElementById("lcBarCloseOn");
    const elWallOn = document.getElementById("lcWallOn");
    const elManCw = document.getElementById("lcManCw");
    const elManPw = document.getElementById("lcManPw");
    const elManKing = document.getElementById("lcManKing");
    const elWallList = document.getElementById("lcWallList");
    const elRthPdhNote = document.getElementById("lcRthPdhNote");

    function renderV17Drawer() {
      if (elRvwapOn) elRvwapOn.checked = !!v17State.rvwap;
      if (elRvwapWin) elRvwapWin.value = String(v17State.rvwapDays);
      if (elRvwapBands) elRvwapBands.checked = !!v17State.rvwapBands;
      if (elBarCloseOn) elBarCloseOn.checked = !!v17State.barClose;
      if (elWallOn) elWallOn.checked = !!v17State.wallHealth;
      const man = (v17State.manWalls && v17State.manWalls[active]) || {};
      if (elManCw) elManCw.value = man.cw > 0 ? String(man.cw) : "";
      if (elManPw) elManPw.value = man.pw > 0 ? String(man.pw) : "";
      if (elManKing) elManKing.value = man.king > 0 ? String(man.king) : "";
      const st = state[active];
      if (elRthPdhNote) {
        const s = st && st.ind && st.ind.sess;
        elRthPdhNote.textContent = (s && s.rthPdhSeparate)
          ? ("RTH PDH " + fmt(s.pdh, st.base.dec) + " / PDL " + fmt(s.pdl, st.base.dec))
          : "1-day payload (PDH/PDL from plan levels)";
      }
      if (elWallList && st) {
        elWallList.textContent = "";
        (st.walls || []).forEach(w => {
          const sp = document.createElement("span");
          sp.className = "lc-wchip " + w.tier.tier;
          sp.textContent = w.tier.text + " @ " + fmt(w.lvl, st.base.dec);
          elWallList.appendChild(sp);
        });
        if (!elWallList.childNodes.length) {
          const sp = document.createElement("span");
          sp.className = "lc-wchip idle";
          sp.textContent = "No active walls in session";
          elWallList.appendChild(sp);
        }
      }
    }
    if (elV17Btn && elV17Drawer) {
      const togV17 = force => {
        const next = typeof force === "boolean" ? force : elV17Drawer.hidden;
        elV17Drawer.hidden = !next;
        elV17Btn.setAttribute("aria-expanded", next ? "true" : "false");
        elV17Btn.setAttribute("aria-pressed", next ? "true" : "false");
        if (next) renderV17Drawer();
      };
      elV17Btn.addEventListener("click", () => togV17());
      if (elV17Close) elV17Close.addEventListener("click", () => togV17(false));
    }
    if (elRvwapOn) elRvwapOn.addEventListener("change", () => { v17State.rvwap = !!elRvwapOn.checked; saveV17(); scheduleDraw(); });
    if (elRvwapBands) elRvwapBands.addEventListener("change", () => { v17State.rvwapBands = !!elRvwapBands.checked; saveV17(); scheduleDraw(); });
    if (elRvwapWin) elRvwapWin.addEventListener("change", () => {
      v17State.rvwapDays = parseInt(elRvwapWin.value, 10) || 1;
      saveV17();
      SYMS.forEach(s => { state[s].ind = computeIndicators(s); });
      scheduleDraw();
    });
    if (elBarCloseOn) elBarCloseOn.addEventListener("change", () => { v17State.barClose = !!elBarCloseOn.checked; saveV17(); updateCountdown(); });
    if (elWallOn) elWallOn.addEventListener("change", () => { v17State.wallHealth = !!elWallOn.checked; saveV17(); scheduleDraw(); });
    const onManWall = () => {
      const cw = parseFloat(elManCw ? elManCw.value : "0") || 0;
      const pw = parseFloat(elManPw ? elManPw.value : "0") || 0;
      const king = parseFloat(elManKing ? elManKing.value : "0") || 0;
      if (!v17State.manWalls) v17State.manWalls = {};
      v17State.manWalls[active] = { cw: cw > 0 ? cw : 0, pw: pw > 0 ? pw : 0, king: king > 0 ? king : 0 };
      saveV17();
      state[active].walls = computeWallHealth(active);
      renderV17Drawer();
      scheduleDraw();
    };
    [elManCw, elManPw, elManKing].forEach(el => { if (el) el.addEventListener("change", onManWall); });
    symBtns.forEach(btn => btn.addEventListener("click", () => { if (elV17Drawer && !elV17Drawer.hidden) renderV17Drawer(); }));

    window.__attacheV17 = { PQ, calcZoneHp, zoneHpDots, zoneHpColor, calcWallHp, wallHpTier, computeRollingVwap, fmtBarCountdown, addPivZone, dayKeyOf, splitTall30mBox, perchesOf, detectSignalTags, detectSignalTagsFor, computeIndicators, mergeIndBars, applyLiveTick, state };
    window.__attacheLoadIndBars = function (map) {
      if (!map || typeof map !== "object") return;
      const LINK = { ES: "SP500", SPX: "SP500", SPY: "SP500", NQ: "XYZ100", QQQ: "XYZ100", GC: "GOLD" };
      SYMS.forEach(sym => {
        const src = LINK[sym];
        if (src && Array.isArray(map[src])) mergeIndBars(sym, map[src]);
      });
      syncFreshFutures();
      updateHeader(0, 0);
      scheduleDraw();
    };
    if (window.__attacheIndBars) window.__attacheLoadIndBars(window.__attacheIndBars);

    // Post-RTH 5m indicative backfill: hydrate from localStorage + try relay /v1/candles (ready for relay v19)
    (function hydratePostRthIndBars() {
      const LS_KEY = "attache.cc.ind5m.v1";
      const ptDay = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" }).format(new Date());
      const loadStore = () => {
        try {
          const j = JSON.parse(localStorage.getItem(LS_KEY) || "null");
          return j && j.day === ptDay() && j.bars ? j.bars : {};
        } catch (e) { return {}; }
      };
      const saveStore = bars => {
        try { localStorage.setItem(LS_KEY, JSON.stringify({ day: ptDay(), bars })); } catch (e) {}
      };
      const applyMap = map => {
        if (!map || typeof map !== "object") return;
        window.__attacheIndBars = Object.assign({}, window.__attacheIndBars || {}, map);
        if (typeof window.__attacheLoadIndBars === "function") window.__attacheLoadIndBars(map);
        if (typeof window.__attacheEsMapIndBars === "function") window.__attacheEsMapIndBars(map);
      };
      const cached = loadStore();
      if (Object.keys(cached).length) applyMap(cached);

      // Persist incoming live indicative ticks into 5m buckets so reloads preserve post-RTH bars
      window.addEventListener("attache:sig", ev => {
        const d = ev && ev.detail;
        if (!d || !d.raw || typeof d.raw !== "object") return;
        const store = loadStore();
        let dirty = false;
        ["SP500", "XYZ100", "GOLD"].forEach(k => {
          const iv = d.raw[k] || d.raw["IND:" + k];
          if (!iv || typeof iv.p !== "number" || !isFinite(iv.p) || iv.p <= 0) return;
          const ms = typeof iv.t === "number" && iv.t > 1e12 ? iv.t : Date.now();
          const b5 = Math.floor(ms / 300000) * 300000;
          const arr = store[k] || (store[k] = []);
          const last = arr[arr.length - 1];
          if (!last || b5 > last[0]) {
            arr.push([b5, iv.p, iv.p, iv.p, iv.p]);
            if (arr.length > 288) arr.shift();
            dirty = true;
          } else if (last[0] === b5) {
            if (iv.p > last[2]) last[2] = iv.p;
            if (iv.p < last[3]) last[3] = iv.p;
            last[4] = iv.p;
            dirty = true;
          }
        });
        if (dirty) saveStore(store);
      });

      // Relay v19 historical candles enabled
      if (window.__ATTACHE_CANDLES_V19__ == null) window.__ATTACHE_CANDLES_V19__ = true;
      // Attempt relay /v1/candles?sym=<K>&tf=5m
      if (window.__ATTACHE_CANDLES_V19__ && (!window.AttacheIndicative || !window.AttacheIndicative.isRthPt())) {
        const base = "https://attache-tick.shlomoyuckenfutz.workers.dev";
        Promise.all(["SP500", "XYZ100", "GOLD"].map(async k => {
          try {
            const r = await fetch(base + "/v1/candles?sym=" + k + "&tf=5m", { cache: "no-store" });
            if (!r.ok) return null;
            const j = await r.json();
            const rawArr = Array.isArray(j && j.bars) ? j.bars : (Array.isArray(j) ? j : null);
            // Normalize objects {t,o,h,l,c,v} and arrays [t,o,h,l,c,v] to arrays (ms epoch); v:0 stays valid
            const arr = (rawArr || []).map(b => {
              if (!b || typeof b !== "object") return null;
              const A = Array.isArray(b);
              const t = +(A ? b[0] : b.t), o = +(A ? b[1] : b.o), h = +(A ? b[2] : b.h), l = +(A ? b[3] : b.l), c = +(A ? b[4] : b.c);
              if (![t, o, h, l, c].every(x => isFinite(x)) || !(t > 0) || !(c > 0)) return null;
              return [t < 1e12 ? Math.round(t * 1000) : Math.round(t), o, h, l, c];
            }).filter(Boolean).sort((a, z) => a[0] - z[0]);
            return arr.length ? [k, arr] : null;
          } catch (e) { return null; }
        })).then(res => {
          const map = {};
          res.forEach(x => { if (x) map[x[0]] = x[1]; });
          if (Object.keys(map).length) applyMap(map);
        });
      }
    })();

    // Isolated bad-print scrub for stored 1m bars: an extended-hours print far off the market can land in a
    // bar's open, high, low or close. A value is a bad print only when it is more than 0.6% away from the
    // neighbouring closes on both sides, is not on the path between those two sides, and is not a level that
    // other nearby bars closed at. Such values are pulled back to the bar's own sound prices. Real moves hold:
    // trend bars, fast drops that continue, session gaps, opening drives and ordinary sweep wicks stay untouched.
    function scrubBadPrints(m1) {
      const n = m1.length;
      if (n < 7) return;
      const LIM = 0.006;
      const O = m1.map(r => r.slice());
      const closes = O.map(r => r[4]);
      const median = a => { const s = a.slice().sort((x, y) => x - y); const m = s.length; return m % 2 ? s[(m - 1) / 2] : (s[m / 2 - 1] + s[m / 2]) / 2; };
      const sides = (i, src) => {
        const L = [], R = [];
        for (let q = i - 1; q >= Math.max(0, i - 3); q--) if (src[q] > 0) L.push(src[q]);
        for (let q = i + 1; q <= Math.min(n - 1, i + 3); q++) if (src[q] > 0) R.push(src[q]);
        return [L.length ? median(L) : null, R.length ? median(R) : null];
      };
      const clean = closes.slice();
      for (let i = 0; i < n; i++) {
        const [L0, R0] = sides(i, closes);
        const refs = [L0, R0].filter(x => x);
        const onPath = L0 && R0 && closes[i] >= Math.min(L0, R0) * 0.999 && closes[i] <= Math.max(L0, R0) * 1.001;
        if (refs.length && !onPath && refs.every(ref => Math.abs(closes[i] - ref) > ref * LIM)) clean[i] = 0;
      }
      const heldElsewhere = (i, x) => {
        let hits = 0;
        for (let q = Math.max(0, i - 5); q <= Math.min(n - 1, i + 5); q++) {
          if (q !== i && Math.abs(O[q][4] - x) <= x * 0.0015) hits++;
        }
        return hits >= 2;
      };
      for (let i = 0; i < n; i++) {
        let [L, R] = sides(i, clean);
        if (!L && !R) [L, R] = sides(i, closes);
        const refs = [L, R].filter(x => x);
        if (!refs.length) continue;
        const r = m1[i];
        // On the path between the two sides (a fast real move or a gap) is never a bad print
        const between = x => L && R && x >= Math.min(L, R) - Math.min(L, R) * 0.001 && x <= Math.max(L, R) + Math.max(L, R) * 0.001;
        const far = x => refs.every(ref => Math.abs(x - ref) > ref * LIM) && !between(x) && !heldElsewhere(i, x);
        let o = O[i][1], h = O[i][2], l = O[i][3], c = O[i][4];
        if (!far(o) && !far(h) && !far(l) && !far(c)) continue;
        const anchor = refs.reduce((b, ref) => Math.abs(ref - c) < Math.abs(b - c) ? ref : b, refs[0]);
        let pc = null;
        for (let p = i - 1; p >= 0; p--) if (clean[p] > 0) { pc = m1[p][4]; break; }
        if (far(o)) o = (pc && !far(pc)) ? pc : anchor;
        if (far(c)) c = !far(o) ? o : anchor;
        if (far(h)) h = Math.max(o, c);
        if (far(l)) l = Math.min(o, c);
        r[1] = o; r[2] = Math.max(h, o, c); r[3] = Math.min(l, o, c); r[4] = c;
      }
    }

    // Companion full-session 1m OHLCV + basis_anchors loader (graceful silent fallback if absent)
    (function hydrateCcBarsFull() {
      function applyCcBarsFull(j) {
        if (!j || typeof j !== "object") return;
        if (j.basis_anchors && window.AttacheIndicative && typeof window.AttacheIndicative.setAnchors === "function") {
          window.AttacheIndicative.setAnchors(j.basis_anchors);
          if (window.__attacheIndBars) {
            SYMS.forEach(s => { if (state[s]) state[s].candles = state[s].candles.filter(c => !c.ind); });
            window.__attacheLoadIndBars(window.__attacheIndBars);
          }
        }
        const symsObj = j.symbols;
        if (!symsObj || typeof symsObj !== "object") return;
        let touched = false;
        Object.keys(symsObj).forEach(k => {
          const sym = String(k).replace(/^[/]/, "").toUpperCase();
          const st = state[sym];
          const sd = symsObj[k];
          if (!st || !sd || !Array.isArray(sd.bars) || sd.bars.length < 10) return;
          const m1 = [];
          for (let i = 0; i < sd.bars.length; i++) {
            const r = sd.bars[i];
            if (!Array.isArray(r) || r.length < 5) continue;
            let t = +r[0], o = +r[1], h = +r[2], l = +r[3], c = +r[4], v = r.length >= 6 && num(+r[5]) && +r[5] >= 0 ? +r[5] : 0;
            if (![t, o, h, l, c].every(num) || !(t > 0) || !(c > 0)) continue;
            // Filter single-bar zero-volume extended-hours bad-print outlier wicks (>1.5% 1m range on v===0)
            if (v === 0 && (h - l) > c * 0.015) {
              const bHi = Math.max(o, c), bLo = Math.min(o, c);
              if (bHi - bLo > c * 0.015) continue;
              h = bHi; l = bLo;
            }
            m1.push([t < 1e12 ? Math.round(t * 1000) : Math.round(t), o, h, l, c, v]);
          }
          if (m1.length < 10) return;
          m1.sort((a, z) => a[0] - z[0]);
          scrubBadPrints(m1);
          const b = st.base;
          b.m1 = m1;
          b.mx = m1;
          b.has_vol = true;
          if (typeof sd.h24 === "boolean") b.h24 = sd.h24;
          if (num(sd.atr_d) && sd.atr_d > 0) b.atr_d = sd.atr_d;
          if (num(sd.rth_start_ms) && sd.rth_start_ms > 0) b.rth_start_ms = sd.rth_start_ms;
          // Aggregate 1m OHLCV into 5m candles with real summed volume
          const bkMap = new Map();
          for (let i = 0; i < m1.length; i++) {
            const r = m1[i];
            const bk = Math.floor(r[0] / BAR_MS) * BAR_MS;
            const cur = bkMap.get(bk);
            if (!cur) bkMap.set(bk, { t: bk, o: r[1], h: r[2], l: r[3], c: r[4], v: r[5], r: Math.max(0, r[2] - r[3]), ind: false });
            else {
              if (r[2] > cur.h) cur.h = r[2];
              if (r[3] < cur.l) cur.l = r[3];
              cur.c = r[4];
              cur.v += r[5];
              cur.r = Math.max(0, cur.h - cur.l);
            }
          }
          const realCs = Array.from(bkMap.values()).sort((a, z) => a.t - z.t);
          if (!realCs.length) return;
          const lastRealT = realCs[realCs.length - 1].t;
          const keptInd = st.candles.filter(c => c.ind && c.t > lastRealT);
          st.candles = realCs.concat(keptInd);
          if (!keptInd.length) {
            st.last = realCs[realCs.length - 1].c;
            st.isInd = false;
          }
          // Re-merge any cached indicative bars strictly newer than lastRealT with updated anchors
          const LINK = { ES: "SP500", SPX: "SP500", SPY: "SP500", NQ: "XYZ100", QQQ: "XYZ100", GC: "GOLD" };
          if (window.__attacheIndBars && LINK[sym] && Array.isArray(window.__attacheIndBars[LINK[sym]])) {
            mergeIndBars(sym, window.__attacheIndBars[LINK[sym]]);
          }
          recompute(sym);
          touched = true;
        });
        if (touched) {
          syncFreshFutures();
          updateHeader(0, 0);
          scheduleDraw();
        }
      }
      window.__attacheLoadCcBarsFull = applyCcBarsFull;
      fetch("./data/cc_bars_full.json", { cache: "no-store" })
        .then(r => (r && r.ok ? r.json() : null))
        .then(j => { if (j) applyCcBarsFull(j); })
        .catch(() => {});
    })();

    // Initial render
    renderAlerts();
    renderV17Drawer();
    syncFreshFutures();
    updateHeader(0, 0);
    if (window.__attacheSig) onSignal({ detail: { type: "snap", sig: window.__attacheSig } });
    else scheduleDraw();
  } catch (e) {}
})();
