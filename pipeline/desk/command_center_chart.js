// Interactive Command Center live candlestick chart (Attaché).
// Renders real 5-minute session candles, Key Levels, 15m ORB, Desk Zones, and completed-bar Session Sweep SMT,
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
      };
    });

    let active = SYMS[0];
    const toggles = { levels: true, orb: true, zones: true, smt: true };
    let hover = null;
    let liveSig = null;
    let prevScore = null;
    let rafId = 0;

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

    SYMS.forEach(s => { state[s].smt = detectSmt(s); });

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
        const showLive = !!(liveSig && !st.isLast && st.livePx);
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
      if (elOrb) {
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
      if (toggles.orb && st.orb) {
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

      // Desk Zones (shaded supply/demand reaction zones around key level clusters)
      if (toggles.zones && b.zones && b.zones.length) {
        for (let i = 0; i < b.zones.length; i++) {
          const z = b.zones[i];
          if (z.hi < lo || z.lo > hi) continue;
          const y1 = yOf(Math.min(z.hi, hi));
          const y2 = yOf(Math.max(z.lo, lo));
          const zh = Math.max(3, y2 - y1);
          g.fillStyle = z.kind === "supply" ? "rgba(239,83,80,0.13)" : "rgba(38,166,154,0.13)";
          g.fillRect(left, y1, pw, zh);
          g.strokeStyle = z.kind === "supply" ? "rgba(239,83,80,0.36)" : "rgba(38,166,154,0.36)";
          g.strokeRect(left + 0.5, Math.round(y1) + 0.5, pw - 1, Math.max(2, Math.round(zh)));
          if (!narrow && z.label) {
            g.fillStyle = z.kind === "supply" ? "#e58a88" : "#6fc9bf";
            g.textAlign = "left";
            g.font = "10px " + FONT;
            g.fillText(z.label, left + 6, y1 + 9);
            g.font = "11px " + FONT;
          }
        }
      }

      // 15m ORB box + dashed high/low extensions
      const tags = [];
      if (toggles.orb && st.orb && num(st.orb.hi) && num(st.orb.lo)) {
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

      // Session Sweep SMT (completed bars only)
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
          const label = "SMT · " + m.tag;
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
      const prev = st.last;
      st.isLast = !!isLast;
      st.last = px;
      if (isLast) {
        // Static after-hours/overnight price: never fake-tick or flash the forming candle
        st.livePx = false;
        return 0;
      }
      st.livePx = true;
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
        // Only open a new 5m bar if tick falls within the active session (within 30m of last bar)
        if (bucket > lastBar.t && bucket - lastBar.t <= 1800000) {
          cs.push({ t: bucket, o: lastBar.c, h: Math.max(lastBar.c, px), l: Math.min(lastBar.c, px), c: px, r: Math.abs(px - lastBar.c) });
          st.smt = detectSmt(sym);
        } else {
          lastBar.c = px;
          if (px > lastBar.h) lastBar.h = px;
          if (px < lastBar.l) lastBar.l = px;
          lastBar.r = Math.max(lastBar.r, lastBar.h - lastBar.l);
        }
      }
      return dir;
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
        st.smt = detectSmt(sym);
      });
      updateHeader(0, 0);
      scheduleDraw();
    }

    function onSignal(ev) {
      const d = (ev && ev.detail) || {};
      if (d.type === "clear" || (!d.sig && d.type !== "tick")) {
        resetToBaseline();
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
      if (d.type === "tick" && d.raw) {
        const raw = d.raw;
        const sym = String(raw.sym || raw.s || "").replace(/^[/]/, "").toUpperCase();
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
