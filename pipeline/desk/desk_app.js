/* Attaché Fatui — Dense Black-and-Amber Terminal UI
   Single renameable config constants at top (also overridden via window.__DESK_CFG__ from desk_build.py). */
(function (global) {
  "use strict";

  const CFG = global.__DESK_CFG__ || {};
  const DESK_TITLE = CFG.title || "Attaché Fatui";
  const DESK_SLUG = CFG.slug || "fatui";
  const PERP_WS_MODE = CFG.perpWsMode || "proxy"; // "hold" | "proxy" | "direct" | "off"
  const BUILT_PT = CFG.builtPt || "";

  const Adapters = global.AttacheDeskAdapters;
  const REG = Adapters.createRegistry();
  const FEED_META = Adapters.FEED_META;

  // Monitor tab universes (real symbols from built q.json / u.json + 4 namespaced indicative perps)
  const GROUPS = {
    stocks: ["NVDA", "AAPL", "MSFT", "GOOGL", "AMZN", "META", "TSLA", "AMD", "SPY", "QQQ", "IWM", "XLK", "XLF", "XLE"],
    indices: ["ES", "NQ", "YM", "RTY", "SPX", "NDX", "VIX", "GOLD", "SILVER", "COPPER", "PLAT", "WTI", "BRENT", "NG"],
    crypto: ["BTC", "ETH"],
    overnight: ["IND:SP500", "IND:XYZ100", "IND:GOLD", "IND:CL"],
  };
  const TAPE_SYMS = ["ES", "NQ", "SPY", "QQQ", "IWM", "NVDA", "AAPL", "MSFT", "GOOGL", "AMZN", "META", "TSLA", "AMD", "GOLD", "WTI", "BTC", "ETH", "VIX"];

  const state = {
    sym: "SPY",
    monTab: "stocks",
    rightTab: "summary",
    tf: "1D",
    chartType: "line",
    sound: false,
    history: ["SPY"],
    histIdx: 0,
    seriesCache: {},
    liveTicks: [],
    topMoves: [],
    alerts: [],
    rowMap: {},
    hoverIdx: -1,
    audioCtx: null,
  };

  const $ = id => document.getElementById(id);
  const num = v => typeof v === "number" && isFinite(v);
  const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  function decFor(sym) {
    if (sym.startsWith("IND:")) return 2;
    const snap = REG.snapshotJson.snapshot();
    const m = snap.meta.find(x => x.k === sym);
    if (m && Number.isInteger(m.dec)) return m.dec;
    const q = getQuote(sym);
    if (q && num(q.last) && q.last < 10) return 3;
    return 2;
  }

  function fmtPx(v, dec) {
    if (!num(v)) return "—";
    const d = Number.isInteger(dec) ? dec : 2;
    return v.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
  }

  function fmtSigned(v, dec, suffix) {
    if (!num(v)) return "—";
    const sign = v > 0 ? "+" : v < 0 ? "-" : "";
    return sign + fmtPx(Math.abs(v), dec) + (suffix || "");
  }

  function fmtTime(secOrMs) {
    if (!num(secOrMs) || secOrMs <= 0) return "—";
    const ms = secOrMs > 1e12 ? secOrMs : secOrMs * 1000;
    try {
      return new Intl.DateTimeFormat("en-US", {
        timeZone: "America/New_York",
        hour12: false,
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
      }).format(new Date(ms));
    } catch (e) { return "—"; }
  }

  function fmtHm(secOrMs) {
    if (!num(secOrMs) || secOrMs <= 0) return "";
    const ms = secOrMs > 1e12 ? secOrMs : secOrMs * 1000;
    try {
      return new Intl.DateTimeFormat("en-US", {
        timeZone: "America/New_York",
        hour12: false,
        hour: "2-digit",
        minute: "2-digit",
      }).format(new Date(ms));
    } catch (e) { return ""; }
  }

  function getMeta(sym) {
    if (sym.startsWith("IND:")) {
      const m = REG.indicativePerps.catalog.find(x => x.key === sym);
      return m ? { k: m.key, n: m.name, g: "Overnight Indicative", kind: "px", dec: m.dec } : { k: sym, n: sym, g: "Overnight", kind: "px", dec: 2 };
    }
    const snap = REG.snapshotJson.snapshot();
    return snap.meta.find(x => x.k === sym) || { k: sym, n: sym, g: "Other", kind: "px", dec: 2 };
  }

  // Merge snapshot + live partial relay (keeping indicative strictly isolated under IND:*)
  function getQuote(sym) {
    if (sym.startsWith("IND:")) {
      const iq = REG.indicativePerps.snapshot()[sym];
      if (!iq) return null;
      const chg = num(iq.o24) ? iq.p - iq.o24 : null;
      return {
        k: sym,
        last: iq.p,
        prev: iq.o24,
        chg,
        d1: iq.d1,
        b: iq.b,
        a: iq.a,
        ts: iq.t,
        hi52: null,
        lo52: null,
        vol: null,
        ma50: null,
        feedClass: "indicative",
      };
    }
    const snap = REG.snapshotJson.snapshot();
    const base = snap.quotes[sym];
    const rLive = REG.relay.snapshot()[sym];
    const now = Date.now();
    const isFresh = rLive && (now - rLive.rx) < REG.relay.staleAfterMs;
    if (isFresh) {
      const prev = base && num(base.prev) && base.prev > 0 ? base.prev : null;
      const chg = prev ? rLive.p - prev : null;
      const d1 = prev ? +((chg / prev) * 100).toFixed(2) : (base ? base.d1 : null);
      return {
        k: sym,
        last: rLive.p,
        prev,
        chg,
        d1,
        b: rLive.b,
        a: rLive.a,
        ts: rLive.t,
        hi52: base ? base.hi52 : null,
        lo52: base ? base.lo52 : null,
        vol: base ? base.vol : null,
        ma50: base ? base.ma50 : null,
        feedClass: "partial",
      };
    }
    if (!base) return null;
    const chg = num(base.last) && num(base.prev) ? base.last - base.prev : null;
    return {
      k: sym,
      last: base.last,
      prev: base.prev,
      chg,
      d1: base.d1,
      b: null,
      a: null,
      ts: base.ts,
      hi52: base.hi52,
      lo52: base.lo52,
      vol: base.vol,
      ma50: base.ma50,
      feedClass: "delayed",
    };
  }

  function showToast(msg) {
    const t = $("toast");
    if (!t) return;
    t.textContent = msg;
    t.classList.add("on");
    clearTimeout(t._tm);
    t._tm = setTimeout(() => t.classList.remove("on"), 2400);
  }

  function beep(up) {
    if (!state.sound) return;
    try {
      const AC = global.AudioContext || global.webkitAudioContext;
      if (!AC) return;
      if (!state.audioCtx) state.audioCtx = new AC();
      const ctx = state.audioCtx;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.value = up ? 880 : 520;
      gain.gain.value = 0.04;
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.08);
    } catch (e) {}
  }

  // ---- Global clocks strip ----
  function clockInTz(tz) {
    const now = new Date();
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      weekday: "short",
      hour12: false,
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    }).formatToParts(now);
    const get = t => (parts.find(p => p.type === t) || {}).value || "00";
    const h = parseInt(get("hour"), 10) % 24;
    const m = parseInt(get("minute"), 10);
    const wk = get("weekday");
    const isWknd = wk === "Sat" || wk === "Sun";
    return { text: get("hour") + ":" + get("minute") + ":" + get("second"), mins: h * 60 + m, isWknd };
  }

  function renderClocks() {
    const ny = clockInTz("America/New_York");
    const ln = clockInTz("Europe/London");
    const hk = clockInTz("Asia/Hong_Kong");
    const tk = clockInTz("Asia/Tokyo");

    let nySt = "CLOSED", nyCls = "c";
    if (!ny.isWknd) {
      if (ny.mins >= 570 && ny.mins < 960) { nySt = "REGULAR"; nyCls = "o"; }
      else if (ny.mins >= 240 && ny.mins < 570) { nySt = "PREMARKET"; nyCls = "p"; }
      else if (ny.mins >= 960 && ny.mins < 1200) { nySt = "AFTER HOURS"; nyCls = "p"; }
    }
    const lnOpen = !ln.isWknd && ln.mins >= 480 && ln.mins < 990;
    const hkOpen = !hk.isWknd && hk.mins >= 570 && hk.mins < 960;
    const tkOpen = !tk.isWknd && tk.mins >= 540 && tk.mins < 900;

    const rSt = REG.relay.status();
    const iSt = REG.indicativePerps.status();
    let ledCls = "led";
    let rateTxt = "SNAPSHOT · DELAYED";
    if (rSt.fresh) {
      ledCls = "led live";
      rateTxt = rSt.ratePerSec > 0 ? ("LIVE · " + rSt.ratePerSec.toFixed(1) + "/s") : "LIVE · PARTIAL SLICE";
    } else if (iSt.active) {
      ledCls = "led ind";
      rateTxt = "INDICATIVE · AFTER-HOURS";
    } else if (PERP_WS_MODE === "proxy") {
      rateTxt = "SNAPSHOT · OVERNIGHT PROXY READY";
    }

    $("clkStrip").innerHTML =
      '<span>New York <i>' + ny.text + '</i> <b class="' + nyCls + '">' + nySt + '</b></span>' +
      '<span>London <i>' + ln.text + '</i> <b class="' + (lnOpen ? "o" : "c") + '">' + (lnOpen ? "OPEN" : "CLOSED") + '</b></span>' +
      '<span>Hong Kong <i>' + hk.text + '</i> <b class="' + (hkOpen ? "o" : "c") + '">' + (hkOpen ? "OPEN" : "CLOSED") + '</b></span>' +
      '<span>Tokyo <i>' + tk.text + '</i> <b class="' + (tkOpen ? "o" : "c") + '">' + (tkOpen ? "OPEN" : "CLOSED") + '</b></span>' +
      '<span class="rate"><i class="' + ledCls + '"></i>' + esc(rateTxt) + '</span>';
  }

  // ---- Sparkline SVG ----
  function sparkSvg(series, up) {
    if (!series) return '<svg class="q-spark" viewBox="0 0 72 18"></svg>';
    const arr = (series.i && series.i.length >= 6 ? series.i.slice(-40) : (series.d || []).slice(-30)).map(r => r[4]).filter(num);
    if (arr.length < 2) return '<svg class="q-spark" viewBox="0 0 72 18"></svg>';
    const mn = Math.min(...arr), mx = Math.max(...arr), sp = (mx - mn) || 1;
    const pts = arr.map((v, i) => {
      const x = (i / (arr.length - 1)) * 70 + 1;
      const y = 16 - ((v - mn) / sp) * 14;
      return x.toFixed(1) + "," + y.toFixed(1);
    }).join(" ");
    const col = up ? "#22e05a" : "#ff4a3d";
    return '<svg class="q-spark" viewBox="0 0 72 18" aria-hidden="true"><polyline fill="none" stroke="' + col + '" stroke-width="1.4" points="' + pts + '"/></svg>';
  }

  // ---- Quote Headers (Left & Right) ----
  function renderQuoteHeaders() {
    const sym = state.sym;
    const m = getMeta(sym);
    const q = getQuote(sym);
    const dec = decFor(sym);
    const series = state.seriesCache[sym];
    const fc = q ? (FEED_META[q.feedClass] || FEED_META.delayed) : FEED_META.delayed;
    const up = q && num(q.d1) ? q.d1 >= 0 : true;
    const cls = q && num(q.d1) ? (q.d1 > 0 ? "up" : q.d1 < 0 ? "dn" : "mut") : "mut";
    const arrow = q && num(q.d1) ? (q.d1 > 0 ? "▲" : q.d1 < 0 ? "▼" : "•") : "•";

    // Compute session hi/lo from intraday bars if available
    let sHi = null, sLo = null;
    if (series && series.i && series.i.length) {
      const recent = series.i.slice(-78);
      sHi = Math.max(...recent.map(r => r[2]).filter(num));
      sLo = Math.min(...recent.map(r => r[3]).filter(num));
    } else if (series && series.d && series.d.length) {
      const last = series.d[series.d.length - 1];
      sHi = last[2]; sLo = last[3];
    }

    const baTxt = q && (num(q.b) || num(q.a)) ? (fmtPx(q.b, dec) + " / " + fmtPx(q.a, dec)) : "— / —";
    const dispSym = sym.replace(/^IND:/, "");
    const html =
      '<div class="q-row q-top">' +
        '<span class="q-sym">' + esc(dispSym) + '</span>' +
        '<span class="q-px ' + cls + '">' + arrow + fmtPx(q && q.last, dec) + '</span>' +
        '<span class="q-chg ' + cls + '">' + fmtSigned(q && q.chg, dec) + ' (' + fmtSigned(q && q.d1, 2, "%") + ')</span>' +
        sparkSvg(series, up) +
        '<span class="q-ba" title="Bid / Ask (shown only when feed provides top-of-book)">' + esc(baTxt) + '</span>' +
      '</div>' +
      '<div class="q-row q-sub">' +
        '<span>At <i>' + esc(q ? fmtTime(q.ts) : "—") + '</i></span>' +
        '<span>Prev <i>' + fmtPx(q && q.prev, dec) + '</i></span>' +
        '<span>Hi <i>' + fmtPx(sHi, dec) + '</i></span>' +
        '<span>Lo <i>' + fmtPx(sLo, dec) + '</i></span>' +
        (q && num(q.hi52) ? '<span>52W <i>' + fmtPx(q.lo52, dec) + '–' + fmtPx(q.hi52, dec) + '</i></span>' : '') +
        '<span class="fc ' + fc.cls + '" title="' + esc(q && q.feedClass === "indicative" ? REG.indicativePerps.tooltip : (q && q.feedClass === "partial" ? REG.relay.tooltip : REG.snapshotJson.tooltip)) + '">' + esc(fc.badge) + '</span>' +
      '</div>';

    $("quoteLeft").innerHTML = html;
    $("quoteRight").innerHTML = html;
    $("secLeft").textContent = dispSym + (sym.startsWith("IND:") ? " IND" : "");
    $("secRight").textContent = dispSym + (sym.startsWith("IND:") ? " IND" : "");
    $("chSymLabel").textContent = m.n + " (" + dispSym + ")";
    if ($("symSel").value !== sym) $("symSel").value = sym;
  }

  // ---- Market Monitor Table ----
  function buildMonitorRows() {
    const syms = GROUPS[state.monTab] || GROUPS.stocks;
    state.rowMap = {};
    const tbody = $("monBody");
    const isOvernight = state.monTab === "overnight";
    const iSt = REG.indicativePerps.status();

    let rowsHtml = "";
    syms.forEach((sym, idx) => {
      const rNum = idx + 1;
      state.rowMap[String(rNum)] = sym;
      const m = getMeta(sym);
      const q = getQuote(sym);
      const dec = decFor(sym);
      const cls = q && num(q.d1) ? (q.d1 > 0 ? "up" : q.d1 < 0 ? "dn" : "mut") : "mut";
      const fc = q ? (FEED_META[q.feedClass] || FEED_META.delayed) : (isOvernight ? FEED_META.indicative : FEED_META.delayed);
      const isOn = sym === state.sym ? ' class="on"' : "";
      const lastCell = q ? fmtPx(q.last, dec) : (isOvernight ? '<span class="mut">Awaiting</span>' : "—");
      const chgCell = q && num(q.chg) ? fmtSigned(q.chg, dec) : "—";
      const pctCell = q && num(q.d1) ? fmtSigned(q.d1, 2, "%") : "—";
      const tmCell = q ? fmtTime(q.ts) : "—";
      const bidCell = q && num(q.b) ? fmtPx(q.b, dec) : "—";
      const askCell = q && num(q.a) ? fmtPx(q.a, dec) : "—";
      const extraCell = isOvernight
        ? (q && num(q.prev) ? fmtPx(q.prev, dec) : "—")
        : (q && num(q.hi52) ? fmtPx(q.hi52, dec) : "—");

      rowsHtml +=
        '<tr data-sym="' + esc(sym) + '"' + isOn + '>' +
          '<td class="l"><span class="rn">' + rNum + ')</span><i class="fc-dot ' + fc.dot + '" title="' + esc(fc.badge) + '"></i>' + esc(m.n) + '</td>' +
          '<td class="' + cls + '">' + lastCell + '</td>' +
          '<td class="' + cls + '">' + chgCell + '</td>' +
          '<td class="' + cls + '">' + pctCell + '</td>' +
          '<td class="col-m mut">' + esc(tmCell) + '</td>' +
          '<td class="col-m mut">' + bidCell + '</td>' +
          '<td class="col-m mut">' + askCell + '</td>' +
          '<td class="col-m">' + extraCell + '</td>' +
        '</tr>';
    });

    if (isOvernight && !iSt.active) {
      rowsHtml +=
        '<tr><td colspan="8" class="l mut" style="padding:8px 10px;background:#090c10">' +
        '<span class="fc fc-indicative">INDICATIVE · AFTER-HOURS</span> &nbsp;' +
        esc(iSt.label) + ' — proxied over the single live stream; never overwrites official ES/SPY/GOLD/CL quotes.' +
        '</td></tr>';
    }
    tbody.innerHTML = rowsHtml;
  }

  // ---- Bottom-left Navy Area / Candle Chart ----
  function getChartBars() {
    const series = state.seriesCache[state.sym];
    if (!series) return { bars: [], isIntra: false, hasVol: false };
    const intra = Array.isArray(series.i) ? series.i : [];
    const daily = Array.isArray(series.d) ? series.d : [];
    let bars = [];
    let isIntra = false;
    if (state.tf === "1H" && intra.length) {
      bars = intra.slice(-14); isIntra = true;
    } else if (state.tf === "1D" && intra.length) {
      bars = intra.slice(-78); isIntra = true;
    } else if (state.tf === "1W") {
      if (intra.length >= 20) { bars = intra.slice(-390); isIntra = true; }
      else { bars = daily.slice(-7); isIntra = false; }
    } else if (state.tf === "1M") {
      bars = daily.slice(-22); isIntra = false;
    } else {
      bars = daily.slice(-300); isIntra = false;
    }
    if (!bars.length && daily.length) { bars = daily.slice(-60); isIntra = false; }
    const hasVol = bars.some(b => b.length >= 6 && num(b[5]) && b[5] > 0);
    return { bars, isIntra, hasVol };
  }

  function renderMainChart() {
    const canvas = $("mainChart");
    if (!canvas) return;
    const rect = canvas.parentElement.getBoundingClientRect();
    const w = Math.max(260, Math.floor(rect.width));
    const h = Math.max(160, Math.floor(rect.height));
    const dpr = global.devicePixelRatio || 1;
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // Deep navy background
    ctx.fillStyle = "#050a2e";
    ctx.fillRect(0, 0, w, h);

    const { bars, isIntra, hasVol } = getChartBars();
    const dec = decFor(state.sym);
    const leg = $("chartLeg");

    if (!bars.length) {
      ctx.fillStyle = "#8f9aa6";
      ctx.font = "12px Verdana, sans-serif";
      ctx.textAlign = "center";
      const msg = state.sym.startsWith("IND:")
        ? "Indicative overnight quotes do not carry historical OHLC bars"
        : "No historical OHLC bars available for " + state.sym;
      ctx.fillText(msg, w / 2, h / 2);
      if (leg) leg.hidden = true;
      return;
    }

    const padL = 8, padR = 58, padT = 12, padB = 34;
    const volH = hasVol ? 32 : 16;
    const plotW = w - padL - padR;
    const plotH = h - padT - padB - volH;

    let hi = -Infinity, lo = Infinity, hiIdx = 0, loIdx = 0, sumC = 0;
    bars.forEach((b, i) => {
      if (b[2] > hi) { hi = b[2]; hiIdx = i; }
      if (b[3] < lo) { lo = b[3]; loIdx = i; }
      sumC += b[4];
    });
    const avg = sumC / bars.length;
    const span = (hi - lo) || Math.max(1e-4, hi * 0.01);
    const yMin = lo - span * 0.06;
    const yMax = hi + span * 0.06;
    const xOf = i => padL + (bars.length === 1 ? plotW / 2 : (i / (bars.length - 1)) * plotW);
    const yOf = v => padT + (1 - (v - yMin) / (yMax - yMin)) * plotH;

    // Gridlines & right axis labels
    ctx.strokeStyle = "rgba(120, 148, 210, 0.22)";
    ctx.lineWidth = 1;
    ctx.font = "10.5px IBM Plex Mono, monospace";
    ctx.fillStyle = "#b8c4d8";
    ctx.textAlign = "left";
    for (let g = 0; g <= 4; g++) {
      const val = yMin + ((yMax - yMin) * g) / 4;
      const y = Math.round(yOf(val)) + 0.5;
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(w - padR, y);
      ctx.stroke();
      ctx.fillText(fmtPx(val, dec), w - padR + 4, y + 3);
    }

    // Plot Line/Area or Candles
    if (state.chartType === "candle") {
      const cw = Math.max(2, Math.min(8, (plotW / bars.length) * 0.65));
      bars.forEach((b, i) => {
        const x = xOf(i);
        const up = b[4] >= b[1];
        ctx.strokeStyle = up ? "#22e05a" : "#ff4a3d";
        ctx.fillStyle = up ? "#22e05a" : "#ff4a3d";
        ctx.beginPath();
        ctx.moveTo(x, yOf(b[2]));
        ctx.lineTo(x, yOf(b[3]));
        ctx.stroke();
        const yO = yOf(b[1]), yC = yOf(b[4]);
        ctx.fillRect(x - cw / 2, Math.min(yO, yC), cw, Math.max(1.5, Math.abs(yC - yO)));
      });
    } else {
      const grad = ctx.createLinearGradient(0, padT, 0, padT + plotH);
      grad.addColorStop(0, "rgba(63, 140, 255, 0.52)");
      grad.addColorStop(1, "rgba(18, 38, 120, 0.14)");
      ctx.beginPath();
      bars.forEach((b, i) => {
        const x = xOf(i), y = yOf(b[4]);
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      });
      ctx.lineTo(xOf(bars.length - 1), padT + plotH);
      ctx.lineTo(xOf(0), padT + plotH);
      ctx.closePath();
      ctx.fillStyle = grad;
      ctx.fill();

      ctx.beginPath();
      bars.forEach((b, i) => {
        const x = xOf(i), y = yOf(b[4]);
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      });
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 1.6;
      ctx.stroke();
    }

    // Bottom volume strip (strictly real volume only; honest note when absent)
    const volTop = padT + plotH + 4;
    ctx.strokeStyle = "rgba(120, 148, 210, 0.25)";
    ctx.beginPath();
    ctx.moveTo(padL, volTop);
    ctx.lineTo(w - padR, volTop);
    ctx.stroke();

    if (hasVol) {
      const maxV = Math.max(...bars.map(b => b[5] || 0)) || 1;
      const bw = Math.max(1.5, (plotW / bars.length) * 0.7);
      bars.forEach((b, i) => {
        const v = b[5] || 0;
        const bh = (v / maxV) * (volH - 4);
        ctx.fillStyle = b[4] >= b[1] ? "#22e05a" : "#ff4a3d";
        ctx.fillRect(xOf(i) - bw / 2, volTop + volH - bh - 2, bw, bh);
      });
    } else {
      ctx.fillStyle = "rgba(170, 188, 220, 0.65)";
      ctx.font = "10px Verdana, sans-serif";
      ctx.textAlign = "left";
      ctx.fillText("Bar volume unavailable on current OHLC feed", padL + 2, volTop + 12);
    }

    // X-axis time labels
    ctx.fillStyle = "#b8c4d8";
    ctx.font = "10px IBM Plex Mono, monospace";
    const ticks = Math.min(5, bars.length);
    for (let t = 0; t < ticks; t++) {
      const idx = Math.round((t / Math.max(1, ticks - 1)) * (bars.length - 1));
      const rawT = bars[idx][0];
      const lbl = isIntra ? fmtHm(rawT) : String(rawT).slice(5);
      ctx.textAlign = t === 0 ? "left" : (t === ticks - 1 ? "right" : "center");
      ctx.fillText(lbl, xOf(idx), h - 6);
    }

    // Crisp white right-axis LAST price pill
    const lastB = bars[bars.length - 1];
    const q = getQuote(state.sym);
    const lastPx = q && num(q.last) ? q.last : lastB[4];
    const ly = Math.max(padT + 8, Math.min(padT + plotH - 8, yOf(lastPx)));
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(w - padR + 1, ly - 8, padR - 2, 16);
    ctx.fillStyle = "#000000";
    ctx.font = "bold 10.5px IBM Plex Mono, monospace";
    ctx.textAlign = "left";
    ctx.fillText(fmtPx(lastPx, dec), w - padR + 4, ly + 4);

    // Crosshair hover
    if (state.hoverIdx >= 0 && state.hoverIdx < bars.length) {
      const hb = bars[state.hoverIdx];
      const hx = xOf(state.hoverIdx), hy = yOf(hb[4]);
      ctx.strokeStyle = "rgba(255, 233, 59, 0.65)";
      ctx.setLineDash([3, 3]);
      ctx.beginPath(); ctx.moveTo(hx, padT); ctx.lineTo(hx, padT + plotH); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(padL, hy); ctx.lineTo(w - padR, hy); ctx.stroke();
      ctx.setLineDash([]);
    }

    // Top-left stats box
    if (leg) {
      const hiLbl = isIntra ? fmtHm(bars[hiIdx][0]) : String(bars[hiIdx][0]).slice(5);
      const loLbl = isIntra ? fmtHm(bars[loIdx][0]) : String(bars[loIdx][0]).slice(5);
      leg.hidden = false;
      leg.innerHTML =
        '<div><span>Last Price</span><b>' + fmtPx(lastPx, dec) + '</b></div>' +
        '<div><span>High on ' + esc(hiLbl) + '</span><b>' + fmtPx(hi, dec) + '</b></div>' +
        '<div><span>Average</span><b>' + fmtPx(avg, dec) + '</b></div>' +
        '<div><span>Low on ' + esc(loLbl) + '</span><b>' + fmtPx(lo, dec) + '</b></div>';
    }
  }

  // ---- Right Tab 1: Summary (Calc table, VAP/Profile, Order Book, Live/Top Trades) ----
  function calcWindowStats(bars, count) {
    if (!bars.length) return null;
    const sl = bars.slice(-count);
    const hasVol = sl.some(b => b.length >= 6 && num(b[5]) && b[5] > 0);
    let sumP = 0, sumV = 0, sumPV = 0, hi = -Infinity, lo = Infinity;
    const closes = [];
    for (const b of sl) {
      const tp = (b[2] + b[3] + b[4]) / 3;
      const v = hasVol && num(b[5]) ? b[5] : 0;
      sumP += tp;
      sumV += v;
      sumPV += tp * v;
      if (b[2] > hi) hi = b[2];
      if (b[3] < lo) lo = b[3];
      closes.push(b[4]);
    }
    const mean = sumP / sl.length;
    const vwap = hasVol && sumV > 0 ? sumPV / sumV : mean;
    const variance = closes.reduce((acc, c) => acc + (c - mean) * (c - mean), 0) / Math.max(1, closes.length);
    return {
      vwap,
      hasVol,
      vol: hasVol ? sumV : null,
      val: hasVol ? sumPV : null,
      bars: sl.length,
      range: hi - lo,
      std: Math.sqrt(variance),
    };
  }

  function renderSummary() {
    const series = state.seriesCache[state.sym];
    const intra = series && Array.isArray(series.i) ? series.i : [];
    const daily = series && Array.isArray(series.d) ? series.d : [];
    const dec = decFor(state.sym);
    const src = intra.length ? intra : daily;
    const isIntra = intra.length > 0;

    // 1) Calculation table
    const w24 = calcWindowStats(src, isIntra ? 78 : 5);
    const w1h = isIntra ? calcWindowStats(intra, 12) : null;
    const w15 = isIntra ? calcWindowStats(intra, 3) : null;

    const row = (lbl, st) => {
      if (!st) return '<tr><td class="l">' + lbl + '</td><td>—</td><td>—</td><td>—</td><td>—</td><td>—</td><td>—</td></tr>';
      return '<tr>' +
        '<td class="l">' + lbl + '</td>' +
        '<td class="w" title="' + (st.hasVol ? "Volume-weighted average price" : "Typical price average (OHLC-only bars)") + '">' + fmtPx(st.vwap, dec) + '</td>' +
        '<td>' + (st.hasVol ? Math.round(st.vol).toLocaleString("en-US") : "—") + '</td>' +
        '<td>' + (st.hasVol ? ("$" + (st.val / 1e6).toFixed(2) + "M") : "—") + '</td>' +
        '<td>' + st.bars + '</td>' +
        '<td>' + fmtPx(st.range, dec) + '</td>' +
        '<td>' + fmtPx(st.std, dec) + '</td>' +
      '</tr>';
    };
    $("calcBody").innerHTML =
      row(isIntra ? "Last session" : "Last 5 days", w24) +
      row("Last hour", w1h) +
      row("Last 15 min", w15);

    // 2) Price Profile / VAP Histogram
    renderVapHistogram(intra.length ? intra.slice(-78) : daily.slice(-30), dec);

    // 3) Order Book (honest empty state or top-of-book only)
    const q = getQuote(state.sym);
    const obEl = $("obBody");
    const obHdr = $("obHdr");
    if (q && num(q.b) && num(q.a)) {
      obHdr.textContent = "Top-of-book only";
      obEl.innerHTML =
        '<table class="t"><thead><tr><th>Bid</th><th>Ask</th><th>Spread</th></tr></thead><tbody>' +
        '<tr><td class="up">' + fmtPx(q.b, dec) + '</td><td class="dn">' + fmtPx(q.a, dec) + '</td><td>' + fmtPx(q.a - q.b, dec) + '</td></tr>' +
        '</tbody></table>' +
        '<div class="empty-state" style="height:auto;padding-top:12px">L2 depth unavailable on current feed — adapter ready</div>';
    } else {
      obHdr.textContent = "Adapter ready";
      obEl.innerHTML = '<div class="empty-state"><strong>Order Book</strong>L2 depth unavailable on current feed — adapter ready</div>';
    }

    // 4) Trades, Live & Top Trades (real live ticks only)
    const liveEl = $("tradesLive");
    const topEl = $("tradesTop");
    if (state.liveTicks.length) {
      liveEl.innerHTML = '<table class="t"><thead><tr><th class="l">Time</th><th class="l">Sym</th><th>Price</th><th>Delta</th></tr></thead><tbody>' +
        state.liveTicks.slice(0, 14).map(tk => {
          const c = tk.dir > 0 ? "up" : "dn";
          return '<tr><td class="l mut">' + fmtTime(tk.t) + '</td><td class="l w">' + esc(tk.sym) + '</td><td class="' + c + '">' + fmtPx(tk.p, decFor(tk.sym)) + '</td><td class="' + c + '">' + fmtSigned(tk.p - tk.prev, decFor(tk.sym)) + '</td></tr>';
        }).join("") + '</tbody></table>';
    } else {
      liveEl.innerHTML = '<div class="empty-state">Awaiting live stream ticks...</div>';
    }

    if (state.topMoves.length) {
      topEl.innerHTML = '<table class="t"><thead><tr><th class="l">Time</th><th class="l">Sym</th><th>Price</th><th>Move %</th></tr></thead><tbody>' +
        state.topMoves.slice(0, 14).map(tk => {
          const c = tk.pct >= 0 ? "up" : "dn";
          return '<tr><td class="l mut">' + fmtTime(tk.t) + '</td><td class="l w">' + esc(tk.sym) + '</td><td class="' + c + '">' + fmtPx(tk.p, decFor(tk.sym)) + '</td><td class="' + c + '">' + fmtSigned(tk.pct, 2, "%") + '</td></tr>';
        }).join("") + '</tbody></table>';
    } else {
      topEl.innerHTML = '<div class="empty-state">Top live tick moves populate as stream prints arrive</div>';
    }
  }

  function renderVapHistogram(bars, dec) {
    const canvas = $("vapChart");
    if (!canvas) return;
    const rect = canvas.parentElement.getBoundingClientRect();
    const w = Math.max(200, Math.floor(rect.width));
    const h = Math.max(120, Math.floor(rect.height));
    const dpr = global.devicePixelRatio || 1;
    canvas.width = w * dpr;
    canvas.height = h * dpr;
    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = "#000";
    ctx.fillRect(0, 0, w, h);

    const hasVol = bars.some(b => b.length >= 6 && num(b[5]) && b[5] > 0);
    $("vapTitle").textContent = hasVol ? "Volume at Price, 24h" : "Price Profile, 24h (bar count)";

    if (!bars.length) {
      ctx.fillStyle = "#8f9aa6";
      ctx.font = "11px Verdana, sans-serif";
      ctx.textAlign = "center";
      ctx.fillText("No intraday bars on current feed", w / 2, h / 2);
      return;
    }

    const bins = 18;
    let hi = -Infinity, lo = Infinity;
    for (const b of bars) { if (b[2] > hi) hi = b[2]; if (b[3] < lo) lo = b[3]; }
    const span = (hi - lo) || 1;
    const upB = new Array(bins).fill(0);
    const dnB = new Array(bins).fill(0);
    for (const b of bars) {
      const tp = (b[2] + b[3] + b[4]) / 3;
      const idx = Math.max(0, Math.min(bins - 1, Math.floor(((tp - lo) / span) * bins)));
      const wt = hasVol && num(b[5]) ? b[5] : 1;
      if (b[4] >= b[1]) upB[idx] += wt; else dnB[idx] += wt;
    }
    let poc = 0, maxT = 0;
    for (let i = 0; i < bins; i++) {
      const tot = upB[i] + dnB[i];
      if (tot > maxT) { maxT = tot; poc = i; }
    }
    if (maxT <= 0) return;

    const padL = 8, padR = 40, padT = 14, padB = 20;
    const pw = w - padL - padR, ph = h - padT - padB;
    const bw = pw / bins;

    // Horizontal guide lines
    ctx.strokeStyle = "#1f252b";
    ctx.font = "9.5px IBM Plex Mono, monospace";
    ctx.fillStyle = "#8f9aa6";
    ctx.textAlign = "left";
    for (let g = 0; g <= 2; g++) {
      const y = padT + (ph * g) / 2;
      ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(w - padR, y); ctx.stroke();
      const val = Math.round(maxT * (1 - g / 2));
      ctx.fillText(hasVol ? (val > 1000 ? (val / 1000).toFixed(1) + "K" : String(val)) : (val + "b"), w - padR + 4, y + 3);
    }

    for (let i = 0; i < bins; i++) {
      const tot = upB[i] + dnB[i];
      const x = padL + i * bw + 1;
      const wBar = Math.max(2, bw - 3);
      const hUp = (upB[i] / maxT) * ph;
      const hDn = (dnB[i] / maxT) * ph;
      if (i === poc) {
        ctx.fillStyle = "#e8202e";
        ctx.fillRect(x, padT + ph - (hUp + hDn), wBar, hUp + hDn);
      } else {
        ctx.fillStyle = "#ffe93b";
        ctx.fillRect(x, padT + ph - hUp, wBar, hUp);
        ctx.fillStyle = "#3f8cff";
        ctx.fillRect(x, padT + ph - hUp - hDn, wBar, hDn);
      }
    }

    // X-axis price ticks
    ctx.fillStyle = "#d5dbe0";
    for (let t = 0; t < 4; t++) {
      const f = t / 3;
      const px = lo + span * f;
      ctx.textAlign = t === 0 ? "left" : (t === 3 ? "right" : "center");
      ctx.fillText(fmtPx(px, dec), padL + pw * f, h - 5);
    }
  }

  // ---- Right Tab 2: Heatmap ----
  function renderHeatmap() {
    const syms = [...new Set([...GROUPS.stocks, ...GROUPS.indices, ...GROUPS.crypto])];
    const html = syms.map(sym => {
      const m = getMeta(sym);
      const q = getQuote(sym);
      const d = q && num(q.d1) ? q.d1 : 0;
      const mag = Math.min(1, Math.abs(d) / 3.5);
      const bg = d > 0.05
        ? "rgb(" + Math.round(12 + (1 - mag) * 18) + "," + Math.round(70 + mag * 115) + "," + Math.round(28 + (1 - mag) * 16) + ")"
        : d < -0.05
          ? "rgb(" + Math.round(95 + mag * 125) + "," + Math.round(22 + (1 - mag) * 18) + "," + Math.round(22 + (1 - mag) * 16) + ")"
          : "#23292f";
      return '<button class="h-tile" data-sym="' + esc(sym) + '" style="background:' + bg + '">' +
        '<b>' + esc(sym) + '</b>' +
        '<span>' + fmtSigned(q && q.d1, 2, "%") + '</span>' +
        '<small>' + esc(m.n) + '</small></button>';
    }).join("");
    $("heatGrid").innerHTML = html;
  }

  // ---- Right Tab 3: Movers ----
  function renderMovers() {
    const syms = [...new Set([...GROUPS.stocks, ...GROUPS.indices, ...GROUPS.crypto])];
    const list = syms.map(sym => ({ sym, m: getMeta(sym), q: getQuote(sym) })).filter(x => x.q && num(x.q.d1));
    const gainers = [...list].sort((a, b) => b.q.d1 - a.q.d1).slice(0, 12);
    const losers = [...list].sort((a, b) => a.q.d1 - b.q.d1).slice(0, 12);
    const mk = rows => rows.map(x => {
      const c = x.q.d1 >= 0 ? "up" : "dn";
      return '<tr data-sym="' + esc(x.sym) + '"><td class="l w">' + esc(x.sym) + ' <small class="mut">' + esc(x.m.n) + '</small></td>' +
        '<td class="' + c + '">' + fmtPx(x.q.last, decFor(x.sym)) + '</td>' +
        '<td class="' + c + '">' + fmtSigned(x.q.d1, 2, "%") + '</td></tr>';
    }).join("");
    $("mvGain").innerHTML = mk(gainers);
    $("mvLose").innerHTML = mk(losers);
  }

  // ---- Right Tab 4: Replay (real historical stats, zero fabricated claims) ----
  function renderReplay() {
    const series = state.seriesCache[state.sym];
    const daily = series && Array.isArray(series.d) ? series.d : [];
    const cards = $("repCards");
    const canvas = $("repChart");
    if (!daily.length) {
      cards.innerHTML = '<div class="rep-card" style="grid-column:1/-1"><small>Status</small><b>No daily bar history for ' + esc(state.sym) + '</b></div>';
      return;
    }
    const sl = daily.slice(-252);
    let peak = -Infinity, maxDd = 0, upDays = 0, best = -Infinity, worst = Infinity, rangeSum = 0;
    const rets = [];
    const dds = [];
    for (let i = 0; i < sl.length; i++) {
      const [, o, h, l, c] = sl[i];
      if (c > peak) peak = c;
      const dd = peak > 0 ? ((c - peak) / peak) * 100 : 0;
      dds.push(dd);
      if (dd < maxDd) maxDd = dd;
      if (l > 0) rangeSum += ((h - l) / l) * 100;
      if (i > 0 && sl[i - 1][4] > 0) {
        const r = (c / sl[i - 1][4] - 1) * 100;
        rets.push(r);
        if (r > 0) upDays++;
        if (r > best) best = r;
        if (r < worst) worst = r;
      }
    }
    const r20 = rets.slice(-20);
    const mean20 = r20.reduce((a, b) => a + b, 0) / Math.max(1, r20.length);
    const var20 = r20.reduce((a, b) => a + (b - mean20) * (b - mean20), 0) / Math.max(1, r20.length - 1);
    const rv20 = Math.sqrt(var20) * Math.sqrt(252);
    const q = getQuote(state.sym);
    const maDist = q && num(q.last) && num(q.ma50) && q.ma50 > 0 ? ((q.last / q.ma50) - 1) * 100 : null;
    const pos52 = q && num(q.last) && num(q.hi52) && num(q.lo52) && q.hi52 > q.lo52
      ? ((q.last - q.lo52) / (q.hi52 - q.lo52)) * 100 : null;

    cards.innerHTML =
      '<div class="rep-card"><small>1Y Max Drawdown</small><b class="dn">' + fmtSigned(maxDd, 2, "%") + '</b></div>' +
      '<div class="rep-card"><small>20D Realized Vol</small><b>' + fmtPx(rv20, 1) + '%</b></div>' +
      '<div class="rep-card"><small>Avg Daily Range</small><b>' + fmtPx(rangeSum / sl.length, 2) + '%</b></div>' +
      '<div class="rep-card"><small>Up Days (' + rets.length + 'd)</small><b>' + fmtPx((upDays / Math.max(1, rets.length)) * 100, 1) + '%</b></div>' +
      '<div class="rep-card"><small>Best Day (1Y)</small><b class="up">' + fmtSigned(best, 2, "%") + '</b></div>' +
      '<div class="rep-card"><small>Worst Day (1Y)</small><b class="dn">' + fmtSigned(worst, 2, "%") + '</b></div>' +
      '<div class="rep-card"><small>vs 50D MA</small><b class="' + (num(maDist) && maDist >= 0 ? "up" : "dn") + '">' + fmtSigned(maDist, 2, "%") + '</b></div>' +
      '<div class="rep-card"><small>52W Range Pos</small><b>' + (num(pos52) ? fmtPx(pos52, 0) + "%" : "—") + '</b></div>';

    // Drawdown curve canvas
    const rect = canvas.parentElement.getBoundingClientRect();
    const w = Math.max(240, Math.floor(rect.width)), h = Math.max(140, Math.floor(rect.height));
    const dpr = global.devicePixelRatio || 1;
    canvas.width = w * dpr; canvas.height = h * dpr;
    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = "#000"; ctx.fillRect(0, 0, w, h);
    const padL = 10, padR = 48, padT = 14, padB = 22;
    const pw = w - padL - padR, ph = h - padT - padB;
    const floor = Math.min(-5, maxDd * 1.15);
    const xOf = i => padL + (i / Math.max(1, dds.length - 1)) * pw;
    const yOf = v => padT + (v / floor) * ph;

    ctx.strokeStyle = "#23292f";
    ctx.beginPath(); ctx.moveTo(padL, padT); ctx.lineTo(w - padR, padT); ctx.stroke();
    ctx.beginPath();
    dds.forEach((v, i) => { const x = xOf(i), y = yOf(v); if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y); });
    ctx.lineTo(xOf(dds.length - 1), padT); ctx.lineTo(padL, padT); ctx.closePath();
    ctx.fillStyle = "rgba(255, 74, 61, 0.25)"; ctx.fill();

    ctx.beginPath();
    dds.forEach((v, i) => { const x = xOf(i), y = yOf(v); if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y); });
    ctx.strokeStyle = "#ff4a3d"; ctx.lineWidth = 1.5; ctx.stroke();

    ctx.fillStyle = "#c5ced6"; ctx.font = "10px IBM Plex Mono, monospace"; ctx.textAlign = "left";
    ctx.fillText("0%", w - padR + 5, padT + 4);
    ctx.fillText(floor.toFixed(0) + "%", w - padR + 5, padT + ph + 3);
    ctx.fillStyle = "#ffa028";
    ctx.fillText(state.sym + " 1Y Drawdown Curve (real daily closes)", padL, h - 6);
  }

  // ---- Right Tab 5: News & Filings ----
  function renderNewsTab() {
    const nSt = REG.newsroom.status();
    const sSt = REG.secFilings.status();
    $("newsSlots").innerHTML =
      '<div class="news-slot"><h3><span>Public Headline Wire</span><span class="fc fc-delayed">' + esc(REG.newsroom.badgeLabel) + '</span></h3>' +
      '<p>' + esc(nSt.label) + '. Pluggable adapter is wired and ready once attribution policy is cleared.</p></div>' +
      '<div class="news-slot"><h3><span>Corporate Filings &amp; Insider Reports</span><span class="fc fc-official">' + esc(REG.secFilings.badgeLabel) + '</span></h3>' +
      '<p>' + esc(sSt.label) + '. Scheduled sync will populate Form 4, 13F, and 8-K items here.</p></div>';
  }

  // ---- Right Tab 6: Market Check ----
  function renderMarketCheck() {
    const vix = getQuote("VIX");
    const spy = getQuote("SPY");
    const qqq = getQuote("QQQ");
    const btc = getQuote("BTC");
    const syms = [...new Set([...GROUPS.stocks, ...GROUPS.indices, ...GROUPS.crypto])];
    let adv = 0, dec = 0;
    syms.forEach(s => {
      const q = getQuote(s);
      if (q && num(q.d1)) { if (q.d1 > 0) adv++; else if (q.d1 < 0) dec++; }
    });
    const tot = Math.max(1, adv + dec);
    const breadthPct = (adv / tot) * 100;

    // Stress score 0 (calm) .. 100 (elevated stress) from real VIX + SPY/QQQ 52W drawdown + breadth
    const vixVal = vix && num(vix.last) ? vix.last : 16;
    const vixScore = Math.max(0, Math.min(45, ((vixVal - 12) / 23) * 45));
    const spyDd = spy && num(spy.last) && num(spy.hi52) && spy.hi52 > 0 ? ((spy.last - spy.hi52) / spy.hi52) * 100 : 0;
    const qqqDd = qqq && num(qqq.last) && num(qqq.hi52) && qqq.hi52 > 0 ? ((qqq.last - qqq.hi52) / qqq.hi52) * 100 : 0;
    const btcDd = btc && num(btc.last) && num(btc.hi52) && btc.hi52 > 0 ? ((btc.last - btc.hi52) / btc.hi52) * 100 : 0;
    const ddScore = Math.max(0, Math.min(35, (Math.abs(Math.min(0, spyDd)) / 15) * 35));
    const brScore = Math.max(0, Math.min(20, ((100 - breadthPct) / 100) * 20));
    const score = Math.round(vixScore + ddScore + brScore);

    let regime = "CALM / RISK-ON", rCol = "#22e05a";
    if (score >= 65) { regime = "ELEVATED STRESS"; rCol = "#ff4a3d"; }
    else if (score >= 38) { regime = "MIXED / CAUTION"; rCol = "#ffe93b"; }

    $("mcScore").textContent = String(score) + "/100";
    $("mcScore").style.color = rCol;
    $("mcLabel").textContent = regime;
    $("mcLabel").style.color = rCol;
    $("mcPin").style.left = Math.max(2, Math.min(98, score)) + "%";

    const tagCol = ok => ok ? "#22e05a" : "#ffe93b";
    $("mcRows").innerHTML =
      '<div class="mc-row"><span class="mc-tag" style="background:' + (vixVal < 18 ? "#22e05a" : vixVal < 25 ? "#ffe93b" : "#ff4a3d") + '">VOLATILITY</span>' +
        '<span class="mc-val">VIX ' + fmtPx(vixVal, 2) + '</span>' +
        '<span class="mc-desc">' + (vixVal < 18 ? "Contained implied volatility regime." : vixVal < 25 ? "Moderately elevated implied volatility." : "High stress implied volatility regime.") + '</span></div>' +
      '<div class="mc-row"><span class="mc-tag" style="background:' + tagCol(breadthPct >= 50) + '">BREADTH</span>' +
        '<span class="mc-val">' + adv + ' Up / ' + dec + ' Dn</span>' +
        '<span class="mc-desc">' + breadthPct.toFixed(0) + '% of monitored universe advancing on the session.</span></div>' +
      '<div class="mc-row"><span class="mc-tag" style="background:' + tagCol(spyDd > -5) + '">SPY vs 52W</span>' +
        '<span class="mc-val">' + fmtSigned(spyDd, 2, "%") + '</span>' +
        '<span class="mc-desc">Last ' + fmtPx(spy && spy.last, 2) + ' vs 52W high ' + fmtPx(spy && spy.hi52, 2) + '.</span></div>' +
      '<div class="mc-row"><span class="mc-tag" style="background:' + tagCol(qqqDd > -6) + '">QQQ vs 52W</span>' +
        '<span class="mc-val">' + fmtSigned(qqqDd, 2, "%") + '</span>' +
        '<span class="mc-desc">Last ' + fmtPx(qqq && qqq.last, 2) + ' vs 52W high ' + fmtPx(qqq && qqq.hi52, 2) + '.</span></div>' +
      '<div class="mc-row"><span class="mc-tag" style="background:' + tagCol(btcDd > -20) + '">BTC vs 52W</span>' +
        '<span class="mc-val">' + fmtSigned(btcDd, 2, "%") + '</span>' +
        '<span class="mc-desc">Last ' + fmtPx(btc && btc.last, 0) + ' vs 52W high ' + fmtPx(btc && btc.hi52, 0) + '.</span></div>';
  }

  // ---- Bottom Chrome: Tape, Alert Strip, Headlines Strip ----
  function renderTape() {
    const items = TAPE_SYMS.map(sym => {
      const q = getQuote(sym);
      if (!q) return "";
      const c = num(q.d1) ? (q.d1 > 0 ? "up" : q.d1 < 0 ? "dn" : "mut") : "mut";
      return '<button data-sym="' + esc(sym) + '">' + esc(sym) + ' ' + fmtPx(q.last, decFor(sym)) +
        '<span class="' + c + '">' + fmtSigned(q.d1, 2, "%") + '</span></button>';
    }).filter(Boolean).join("");
    $("tapeInner").innerHTML = items + items;
  }

  function renderAlertStrip() {
    const el = $("alertStrip");
    if (state.alerts.length) {
      const top = state.alerts[0];
      const rest = state.alerts.slice(1, 3).map(a => a.text).join("  ·  ");
      el.innerHTML = '<b>ALERT</b><span class="al-item">' + esc(top.text) + '</span>' +
        (rest ? '<span class="al-sub">' + esc(rest) + '</span>' : '');
      return;
    }
    // Honest daily move outliers from real monitor quotes (>= 1.5% move)
    const syms = [...new Set([...GROUPS.stocks, ...GROUPS.indices, ...GROUPS.crypto])];
    const movers = syms.map(s => ({ s, q: getQuote(s) }))
      .filter(x => x.q && num(x.q.d1) && Math.abs(x.q.d1) >= 1.5)
      .sort((a, b) => Math.abs(b.q.d1) - Math.abs(a.q.d1));
    if (movers.length) {
      const m0 = movers[0];
      const rest = movers.slice(1, 3).map(x => x.s + " " + fmtSigned(x.q.d1, 2, "%") + " @ " + fmtPx(x.q.last, decFor(x.s))).join("  ·  ");
      el.innerHTML = '<b>ALERT</b><span class="al-item">DAILY MOVE · ' + esc(m0.s) + ' ' + fmtSigned(m0.q.d1, 2, "%") + ' @ ' + fmtPx(m0.q.last, decFor(m0.s)) + '</span>' +
        (rest ? '<span class="al-sub">' + esc(rest) + '</span>' : '');
    } else {
      el.innerHTML = '<b>ALERT</b><span class="al-sub">Monitoring live stream for >=0.25% tick moves &amp; >=1.5% session movers</span>';
    }
  }

  function renderHeadlinesStrip() {
    const st = REG.newsroom.status();
    $("newsBar").innerHTML =
      '<div class="nb-row"><span>WIRE</span><span>—</span><span>HEADLINES</span><span>' + esc(st.label) + '</span></div>' +
      '<div class="nb-row"><span>SEC</span><span>—</span><span>FILINGS</span><span>' + esc(REG.secFilings.status().label) + '</span></div>';
  }

  // ---- Navigation & Selection ----
  function populateSymSelect() {
    const sel = $("symSel");
    const mkGrp = (label, syms) => '<optgroup label="' + label + '">' +
      syms.map(s => '<option value="' + esc(s) + '">' + esc(s.replace(/^IND:/, "")) + ' — ' + esc(getMeta(s).n) + '</option>').join("") +
      '</optgroup>';
    sel.innerHTML =
      mkGrp("Stocks & ETFs", GROUPS.stocks) +
      mkGrp("Indices, Metals & Energy", GROUPS.indices) +
      mkGrp("Crypto", GROUPS.crypto) +
      mkGrp("Overnight Indicative (24/7)", GROUPS.overnight);
    sel.value = state.sym;
  }

  function switchRightTab(tab) {
    state.rightTab = tab;
    document.querySelectorAll("#rightTabs button").forEach(b => {
      b.setAttribute("aria-selected", b.dataset.tab === tab ? "true" : "false");
    });
    document.querySelectorAll(".pg[data-pane]").forEach(p => {
      p.hidden = p.dataset.pane !== tab;
    });
    $("viewSel").value = tab;
    renderActiveRight();
  }

  function renderActiveRight() {
    if (state.rightTab === "summary") renderSummary();
    else if (state.rightTab === "heatmap") renderHeatmap();
    else if (state.rightTab === "movers") renderMovers();
    else if (state.rightTab === "replay") renderReplay();
    else if (state.rightTab === "news") renderNewsTab();
    else if (state.rightTab === "check") renderMarketCheck();
  }

  async function selectSymbol(sym, pushHist) {
    if (!sym) return;
    state.sym = sym;
    if (pushHist !== false) {
      state.history = state.history.slice(0, state.histIdx + 1);
      if (state.history[state.history.length - 1] !== sym) {
        state.history.push(sym);
        state.histIdx = state.history.length - 1;
      }
    }
    // Switch monitor tab if symbol lives in another group
    for (const [g, list] of Object.entries(GROUPS)) {
      if (list.includes(sym) && state.monTab !== g) {
        state.monTab = g;
        document.querySelectorAll("#monTabs button").forEach(b => b.setAttribute("aria-selected", b.dataset.mon === g ? "true" : "false"));
        break;
      }
    }
    renderQuoteHeaders();
    buildMonitorRows();
    if (!sym.startsWith("IND:") && !state.seriesCache[sym]) {
      const s = await REG.snapshotJson.loadSeries(sym);
      if (s) state.seriesCache[sym] = s;
    }
    renderQuoteHeaders();
    renderMainChart();
    renderActiveRight();
  }

  // ---- Command Bar Parser ----
  function runCommand(raw) {
    const cmd = String(raw || "").trim().toUpperCase();
    if (!cmd) return;
    if (cmd === "HELP" || cmd === "98") { $("helpDlg").showModal(); return; }
    if (cmd === "99" || cmd === "SOUND") { toggleSound(); return; }
    if (cmd === "96" || cmd === "RESET") { selectSymbol("SPY"); switchRightTab("summary"); showToast("Reset to SPY · Summary"); return; }
    if (cmd === "97" || cmd === "ALERTS") { showToast("Alert threshold: >=0.25% live tick or >=1.5% session move"); return; }
    const tabMap = {
      "SUM": "summary", "SUMMARY": "summary", "VAP": "summary",
      "HEAT": "heatmap", "HEATMAP": "heatmap",
      "MOV": "movers", "MOVERS": "movers",
      "REPLAY": "replay", "HIST": "replay",
      "NEWS": "news", "SEC": "news",
      "CHECK": "check", "PANIC": "check", "MARKET": "check",
    };
    if (tabMap[cmd]) { switchRightTab(tabMap[cmd]); showToast("View: " + tabMap[cmd].toUpperCase()); return; }
    if (state.rowMap[cmd]) { selectSymbol(state.rowMap[cmd]); return; }
    if (["SP500", "XYZ100", "IND:SP500", "IND:XYZ100", "IND:GOLD", "IND:CL"].includes(cmd)) {
      const key = cmd.startsWith("IND:") ? cmd : "IND:" + cmd;
      selectSymbol(key);
      return;
    }
    // Check snapshot catalog
    const snap = REG.snapshotJson.snapshot();
    const hit = snap.meta.find(m => m.k.toUpperCase() === cmd);
    if (hit) { selectSymbol(hit.k); return; }
    showToast("Unknown command or symbol: " + cmd);
  }

  function toggleSound() {
    state.sound = !state.sound;
    const btn = $("sndBtn");
    btn.setAttribute("aria-pressed", state.sound ? "true" : "false");
    btn.textContent = state.sound ? "99) Sound on" : "99) Sound off";
    if (state.sound) beep(true);
  }

  // ---- Wire Events ----
  function wireEvents() {
    $("cmd").addEventListener("submit", e => {
      e.preventDefault();
      const inp = $("cmdInput");
      runCommand(inp.value);
      inp.value = "";
    });
    $("symSel").addEventListener("change", e => selectSymbol(e.target.value));
    $("viewSel").addEventListener("change", e => switchRightTab(e.target.value));
    $("btnBack").addEventListener("click", () => {
      if (state.histIdx > 0) { state.histIdx--; selectSymbol(state.history[state.histIdx], false); }
    });
    $("btnFwd").addEventListener("click", () => {
      if (state.histIdx < state.history.length - 1) { state.histIdx++; selectSymbol(state.history[state.histIdx], false); }
    });
    $("helpBtn").addEventListener("click", () => $("helpDlg").showModal());
    $("helpBtn2").addEventListener("click", () => $("helpDlg").showModal());
    $("helpClose").addEventListener("click", () => $("helpDlg").close());
    $("sndBtn").addEventListener("click", toggleSound);
    $("resetBtn").addEventListener("click", () => runCommand("96"));
    $("alertBtn").addEventListener("click", () => runCommand("97"));

    $("monTabs").addEventListener("click", e => {
      const btn = e.target.closest("button[data-mon]");
      if (!btn) return;
      state.monTab = btn.dataset.mon;
      document.querySelectorAll("#monTabs button").forEach(b => b.setAttribute("aria-selected", b === btn ? "true" : "false"));
      buildMonitorRows();
    });
    $("monBody").addEventListener("click", e => {
      const tr = e.target.closest("tr[data-sym]");
      if (tr) selectSymbol(tr.dataset.sym);
    });
    $("rightTabs").addEventListener("click", e => {
      const btn = e.target.closest("button[data-tab]");
      if (btn) switchRightTab(btn.dataset.tab);
    });
    $("tfBar").addEventListener("click", e => {
      const tf = e.target.closest("button[data-tf]");
      if (tf) {
        state.tf = tf.dataset.tf;
        document.querySelectorAll("#tfBar button[data-tf]").forEach(b => b.setAttribute("aria-pressed", b === tf ? "true" : "false"));
        renderMainChart();
        return;
      }
      const ct = e.target.closest("button[data-ct]");
      if (ct) {
        state.chartType = ct.dataset.ct;
        document.querySelectorAll("#tfBar button[data-ct]").forEach(b => b.setAttribute("aria-pressed", b === ct ? "true" : "false"));
        renderMainChart();
      }
    });
    $("heatGrid").addEventListener("click", e => {
      const b = e.target.closest("button[data-sym]");
      if (b) { selectSymbol(b.dataset.sym); switchRightTab("summary"); }
    });
    $("mvPane").addEventListener("click", e => {
      const tr = e.target.closest("tr[data-sym]");
      if (tr) { selectSymbol(tr.dataset.sym); switchRightTab("summary"); }
    });
    $("tapeInner").addEventListener("click", e => {
      const b = e.target.closest("button[data-sym]");
      if (b) selectSymbol(b.dataset.sym);
    });
    $("mainChart").addEventListener("mousemove", e => {
      const { bars } = getChartBars();
      if (!bars.length) return;
      const r = e.currentTarget.getBoundingClientRect();
      const x = e.clientX - r.left;
      const plotW = Math.max(1, r.width - 66);
      const frac = Math.max(0, Math.min(1, (x - 8) / plotW));
      state.hoverIdx = Math.round(frac * (bars.length - 1));
      renderMainChart();
    });
    $("mainChart").addEventListener("mouseleave", () => {
      state.hoverIdx = -1;
      renderMainChart();
    });
    global.addEventListener("resize", () => {
      renderMainChart();
      if (state.rightTab === "summary" || state.rightTab === "replay") renderActiveRight();
    });
    global.addEventListener("keydown", e => {
      if (e.key === "/" && document.activeElement !== $("cmdInput")) {
        e.preventDefault();
        $("cmdInput").focus();
      }
    });
  }

  // ---- Subscribe to Pluggable Adapters ----
  function wireAdapters() {
    REG.relay.subscribe(ev => {
      if (ev.ticks && ev.ticks.length) {
        for (const tk of ev.ticks) {
          state.liveTicks.unshift(tk);
          const pct = tk.prev > 0 ? ((tk.p - tk.prev) / tk.prev) * 100 : 0;
          if (Math.abs(pct) >= 0.05) {
            state.topMoves.push({ sym: tk.sym, p: tk.p, pct, t: tk.t });
            state.topMoves.sort((a, b) => Math.abs(b.pct) - Math.abs(a.pct));
            if (state.topMoves.length > 30) state.topMoves.length = 30;
          }
          if (Math.abs(pct) >= 0.25) {
            state.alerts.unshift({ text: "LIVE TICK · " + tk.sym + " " + fmtSigned(pct, 2, "%") + " @ " + fmtPx(tk.p, decFor(tk.sym)), t: tk.t });
            if (state.alerts.length > 20) state.alerts.length = 20;
            beep(pct >= 0);
          }
        }
        if (state.liveTicks.length > 60) state.liveTicks.length = 60;
      }
      renderQuoteHeaders();
      buildMonitorRows();
      renderTape();
      renderAlertStrip();
      renderActiveRight();
    });

    REG.indicativePerps.subscribe(() => {
      if (state.monTab === "overnight") buildMonitorRows();
      if (state.sym.startsWith("IND:")) {
        renderQuoteHeaders();
        renderActiveRight();
      }
    });
  }

  // ---- Boot ----
  async function boot() {
    document.title = DESK_TITLE + " — Attaché";
    $("brandTag").textContent = DESK_TITLE.toUpperCase();
    $("ftTitle").textContent = DESK_TITLE;
    $("ftBuilt").textContent = BUILT_PT ? ("Built " + BUILT_PT) : "";

    wireEvents();
    wireAdapters();
    renderClocks();
    setInterval(renderClocks, 1000);
    renderHeadlinesStrip();
    renderNewsTab();

    await REG.snapshotJson.connect();
    populateSymSelect();
    renderTape();
    renderAlertStrip();
    await selectSymbol("SPY", false);

    // Single shared WebSocket + piggybacked indicative proxy (zero extra WS)
    REG.indicativePerps.connect();
    REG.relay.connect();
  }

  global.__ATTACHE_DESK__ = { state, REG, runCommand, selectSymbol, switchRightTab, DESK_TITLE, DESK_SLUG, PERP_WS_MODE };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})(window);
