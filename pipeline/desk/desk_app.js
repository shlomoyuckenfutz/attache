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
    overnight: REG.indicativePerps.catalog.map(x => x.key),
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
    indPrev: {},
    printSeen: {},
    audioCtx: null,
    pvCache: {},
    watchlist: [],
    monPrev: {},
    liveRows: [],
    bigRows: [],
    bigMin: 10000,
    indTrades: {},
    indBars: {},
    symVal24: {},
    obPrev: {},
    profCache: {},
    chartSig: "",
    indCandleCache: {},
    bookStats: { l2Ts: [], bboTs: [], l2Count: 0, bboCount: 0 },
  };

  const $ = id => document.getElementById(id);
  const num = v => typeof v === "number" && isFinite(v);
  const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  function decFor(sym) {
    if (sym === "BTC" || sym === "ETH" || sym === "SOL") return 2;
    if (sym.startsWith("IND:")) { const m = REG.indicativePerps.catalog.find(x => x.key === sym); return m && Number.isInteger(m.dec) ? m.dec : 2; }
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

  function fmtUsd(v) {
    if (!num(v) || v <= 0) return "—";
    if (v >= 1e9) return "$" + (v / 1e9).toFixed(2) + "B";
    if (v >= 1e6) return "$" + (v / 1e6).toFixed(1) + "M";
    if (v >= 1e3) return "$" + (v / 1e3).toFixed(1) + "K";
    return "$" + Math.round(v).toLocaleString("en-US");
  }

  function fmtTime(secOrMs) {
    if (!num(secOrMs) || secOrMs <= 0) return "—";
    const ms = secOrMs > 1e12 ? secOrMs : secOrMs * 1000;
    try {
      return new Intl.DateTimeFormat("en-US", {
        timeZone: "America/Los_Angeles",
        hourCycle: "h23",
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
        timeZone: "America/Los_Angeles",
        hourCycle: "h23",
        hour: "2-digit",
        minute: "2-digit",
      }).format(new Date(ms));
    } catch (e) { return ""; }
  }

  function fmtMd(secOrMsOrStr) {
    if (typeof secOrMsOrStr === "string") {
      const m = secOrMsOrStr.match(/^\d{4}-(\d{2})-(\d{2})/);
      return m ? (m[1] + "/" + m[2]) : secOrMsOrStr.slice(5);
    }
    if (!num(secOrMsOrStr) || secOrMsOrStr <= 0) return "";
    const ms = secOrMsOrStr > 1e12 ? secOrMsOrStr : secOrMsOrStr * 1000;
    try {
      const p = {};
      new Intl.DateTimeFormat("en-US", {
        timeZone: "America/Los_Angeles",
        month: "2-digit",
        day: "2-digit",
      }).formatToParts(new Date(ms)).forEach(x => { p[x.type] = x.value; });
      return (p.month || "01") + "/" + (p.day || "01");
    } catch (e) { return ""; }
  }

  function fmtMdHm(secOrMsOrStr) {
    if (typeof secOrMsOrStr === "string") return fmtMd(secOrMsOrStr) + " 17:00";
    if (!num(secOrMsOrStr) || secOrMsOrStr <= 0) return "";
    return fmtMd(secOrMsOrStr) + " " + fmtHm(secOrMsOrStr);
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
        feedClass: iq.stale ? "stale" : "indicative",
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
    const snapQuotes = Object.values(REG.snapshotJson.snapshot().quotes || {});
    const snapTimes = snapQuotes.map(q => num(q.ts) ? (q.ts > 1e12 ? q.ts : q.ts * 1000) : 0);
    let rateTxt = "SNAPSHOT · " + asOfPT(snapTimes.length ? Math.max(...snapTimes) : 0);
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

  const asOfFormat = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Los_Angeles", month: "numeric", day: "numeric",
    hour: "numeric", minute: "2-digit", hour12: true
  });
  function asOfPT(ts) {
    if (typeof ts === "string" && /^\d{4}-\d{2}-\d{2}$/.test(ts)) return "as of " + fmtMd(ts) + " daily close";
    const n = typeof ts === "string" ? Date.parse(ts) : ts;
    if (!num(n) || n <= 0) return "awaiting data";
    try {
      const p = {};
      asOfFormat.formatToParts(new Date(n > 1e12 ? n : n * 1000)).forEach(x => { p[x.type] = x.value; });
      return "as of " + p.month + "/" + p.day + " " + p.hour + ":" + p.minute + " " + p.dayPeriod + " PT";
    } catch (e) { return "awaiting data"; }
  }
  function quoteFeed(sym, q, fallback) {
    if (!q) return fallback || { badge: "awaiting data", cls: "fc-asof", dot: "asof" };
    const fc = FEED_META[q.feedClass] || FEED_META.delayed;
    if (!q.feedClass || q.feedClass === "delayed" || !FEED_META[q.feedClass]) {
      return { badge: asOfPT(q.ts), cls: "fc-asof", dot: "asof" };
    }
    return fc;
  }

  // ---- Quote Headers (Left & Right) ----
  function renderQuoteHeaders() {
    const sym = state.sym;
    const m = getMeta(sym);
    const q = getQuote(sym);
    const dec = decFor(sym);
    const series = state.seriesCache[sym];
    const missing = !q && !sym.startsWith("IND:") && !snapHas(sym);
    const fc = quoteFeed(sym, q);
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
        (missing ? '<span class="fc fc-stale">' + (REG.snapshotJson.snapshot().loaded ? "NO SNAPSHOT" : "OFFLINE") + '</span>' : '') +
        '<span class="fc ' + fc.cls + '" title="' + esc(q && q.feedClass === "indicative" ? REG.indicativePerps.tooltip : (q && q.feedClass === "partial" ? REG.relay.tooltip : REG.snapshotJson.tooltip)) + '">' + esc(fc.badge) + '</span>' +
      '</div>';

    $("quoteLeft").innerHTML = html;
    $("quoteRight").innerHTML = html;
    $("secLeft").textContent = dispSym + (sym.startsWith("IND:") ? " IND" : "");
    $("secRight").textContent = dispSym + (sym.startsWith("IND:") ? " IND" : "");
    $("chSymLabel").textContent = m.n + " (" + dispSym + ")";
    if ($("symSel").value !== sym) $("symSel").value = sym;
  }

  // ---- Market Monitor Table (rows updated in place; full-cell flashes on change) ----
  function buildMonitorRows() {
    const isWatch = state.monTab === "watchlist";
    const syms = isWatch ? state.watchlist : (GROUPS[state.monTab] || GROUPS.stocks);
    state.rowMap = {};
    const tbody = $("monBody");
    const isOvernight = state.monTab === "overnight";
    const showValCol = isOvernight || state.monTab === "indices" || state.monTab === "crypto";
    const exHdr = $("monExtraHdr");
    if (exHdr) exHdr.textContent = "Value";
    const iSt = REG.indicativePerps.status();
    const snapLoaded = REG.snapshotJson.snapshot().loaded;
    const key = state.monTab + "|" + syms.join(",") + "|" + (isOvernight && !iSt.active ? "o" : "");
    const cols = ["last", "chg", "pct", "bid", "ask"];
    const rebuild = tbody.dataset.key !== key;
    if (rebuild) {
      let rowsHtml = "";
      syms.forEach((sym, idx) => {
        rowsHtml += '<tr data-sym="' + esc(sym) + '">' +
          '<td class="l"><span class="rn">' + (idx + 1) + ')</span><i class="fc-dot delayed"></i><span class="nm"></span>' +
          (isWatch ? '<button type="button" class="wl-x" data-rm="' + esc(sym) + '" title="Remove from Watchlist" aria-label="Remove ' + esc(sym) + ' from Watchlist">×</button>' : '') +
          '</td>' +
          '<td data-c="last">—</td><td data-c="chg">—</td><td data-c="pct">—</td>' +
          '<td class="col-m mut" data-c="time">—</td>' +
          '<td class="col-m mut" data-c="bid">—</td><td class="col-m mut" data-c="ask">—</td>' +
          '<td class="col-m" data-c="extra">—</td></tr>';
      });
      if (isWatch && !syms.length) {
        rowsHtml += '<tr class="note"><td colspan="8" class="l mut" style="padding:8px 10px">Watchlist is empty. Use + Watch or type WATCH ADD &lt;SYM&gt;.</td></tr>';
      }
      if (isOvernight && !iSt.active) {
        rowsHtml += '<tr class="note"><td colspan="8" class="l mut" style="padding:8px 10px;background:#090c10">' +
          '<span class="fc fc-indicative">INDICATIVE · AFTER-HOURS</span> &nbsp;' +
          esc(iSt.label) + ' — proxied over the single live stream; never overwrites official ES/SPY/GOLD/CL quotes.' +
          '</td></tr>';
      }
      tbody.innerHTML = rowsHtml;
      tbody.dataset.key = key;
    }
    const trs = tbody.querySelectorAll("tr[data-sym]");
    syms.forEach((sym, idx) => {
      const tr = trs[idx];
      if (!tr) return;
      const rNum = idx + 1;
      state.rowMap[String(rNum)] = sym;
      const m = getMeta(sym);
      const q = getQuote(sym);
      const dec = decFor(sym);
      const cls = q && num(q.d1) ? (q.d1 > 0 ? "up" : q.d1 < 0 ? "dn" : "mut") : "mut";
      const fc = quoteFeed(syms[idx], q, isOvernight ? FEED_META.indicative : null);
      tr.classList.toggle("on", sym === state.sym);
      const dot = tr.querySelector(".fc-dot");
      dot.className = "fc-dot " + (fc.dot || "delayed");
      dot.title = fc.badge;
      const known = !!q || sym.startsWith("IND:") || snapHas(sym);
      const nm = tr.querySelector(".nm");
      if (!known) {
        nm.innerHTML = esc(sym) + ' <span class="fc fc-stale">' + (snapLoaded ? "NO SNAPSHOT" : "OFFLINE") + '</span>';
      } else {
        nm.textContent = m.n === sym ? sym : m.n;
      }
      const l2b = (REG.indicativePerps.books ? REG.indicativePerps.books()[sym] : null) || (global.__attachePreviewBooks ? global.__attachePreviewBooks[sym] : null);
      const topBid = q && num(q.b) ? q.b : (l2b && l2b.b && l2b.b[0] ? l2b.b[0][0] : null);
      const topAsk = q && num(q.a) ? q.a : (l2b && l2b.a && l2b.a[0] ? l2b.a[0][0] : null);
      const vals = {
        last: q ? q.last : null,
        chg: q && num(q.chg) ? q.chg : null,
        pct: q && num(q.d1) ? q.d1 : null,
        bid: topBid,
        ask: topAsk,
      };
      const txt = {
        last: q ? fmtPx(q.last, dec) : (isOvernight ? "Awaiting" : "—"),
        chg: q && num(q.chg) ? fmtSigned(q.chg, dec) : "—",
        pct: q && num(q.d1) ? fmtSigned(q.d1, 2, "") : "—",
        bid: num(topBid) ? fmtPx(topBid, dec) : "—",
        ask: num(topAsk) ? fmtPx(topAsk, dec) : "—",
      };
      const pk = state.monTab + "|" + sym;
      const prev = state.monPrev[pk];
      cols.forEach(c => {
        const td = tr.querySelector('td[data-c="' + c + '"]');
        if (td.textContent !== txt[c]) td.textContent = txt[c];
        if (c === "chg" || c === "pct") td.className = cls;
        else if (c === "last") { const keep = ["mm-fl-up", "mm-fl-dn"].filter(k => td.classList.contains(k)); td.className = (cls === "mut" ? [] : [cls]).concat(keep).join(" "); }
      });
      const mmFlash = (c, fcls) => {
        const td = c === "l" ? tr.querySelector("td.l") : tr.querySelector('td[data-c="' + c + '"]');
        if (!td) return;
        td.classList.remove("mm-fl-desc", "mm-fl-up", "mm-fl-dn", "mm-fl-ba");
        void td.offsetWidth;
        td.classList.add(fcls);
      };
      const lastMoved = !!(prev && num(vals.last) && num(prev.last) && vals.last !== prev.last);
      const bidMoved = !!(prev && num(vals.bid) && num(prev.bid) && vals.bid !== prev.bid);
      const askMoved = !!(prev && num(vals.ask) && num(prev.ask) && vals.ask !== prev.ask);
      if (lastMoved || bidMoved || askMoved) mmFlash("l", "mm-fl-desc");
      if (lastMoved) mmFlash("last", vals.last > prev.last ? "mm-fl-up" : "mm-fl-dn");
      if (bidMoved) mmFlash("bid", "mm-fl-ba");
      if (askMoved) mmFlash("ask", "mm-fl-ba");
      const tm = tr.querySelector('td[data-c="time"]');
      const tmTxt = q ? fmtTime(q.ts) : "—";
      if (tm.textContent !== tmTxt) {
        tm.textContent = tmTxt;
        if (prev) { tm.classList.remove("tm-tick"); void tm.offsetWidth; tm.classList.add("tm-tick"); }
      }
      const ex = tr.querySelector('td[data-c="extra"]');
      const valUsd = isOvernight
        ? (q && num(q.v24) ? q.v24 : (state.indTrades[sym] ? state.indTrades[sym].usd : null))
        : showValCol
          ? (state.symVal24[sym] || (q && num(q.vol) && num(q.last) ? q.vol * q.last : null))
          : null;
      const fmtValNoDollar = v => {
        if (!num(v) || v <= 0) return "—";
        if (v >= 1e9) return (v / 1e9).toFixed(2) + "B";
        if (v >= 1e6) return (v / 1e6).toFixed(1) + "M";
        if (v >= 1e3) return (v / 1e3).toFixed(1) + "K";
        return v.toFixed(0);
      };
      const exTxt = valUsd ? fmtValNoDollar(valUsd) : (q && num(q.vol) && num(q.last) ? fmtValNoDollar(q.vol * q.last) : "—");
      if (ex.textContent !== exTxt) ex.textContent = exTxt;
      state.monPrev[pk] = vals;
    });
    if (isWatch && $("wlNote")) {
      $("wlNote").textContent = syms.length + " saved · stored in this browser";
    }
  }


  // ======================= Slice F2 helpers =======================
  const WL_KEY = "attache_fatui_watchlist_v1";
  const WL_SEED = ["SPY", "QQQ", "NVDA", "BTC", "ES"];
  const etDayFmt = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" });
  const etHmFmt = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour12: false, hour: "2-digit", minute: "2-digit" });
  function etDay(sec) { return etDayFmt.format(new Date(sec * 1000)); }
  function etMins(sec) { const p = etHmFmt.format(new Date(sec * 1000)).split(":"); return (parseInt(p[0], 10) % 24) * 60 + parseInt(p[1], 10); }
  function etStamp(sec) { return sec ? (fmtMd(sec).replace("/", "-") + " " + fmtHm(sec) + " PT") : "—"; }
  function snapHas(sym) { return REG.snapshotJson.snapshot().meta.some(m => m.k === sym); }
  function normWatch(s) {
    let u = String(s || "").trim().toUpperCase().replace(/^\//, "");
    const alias = { "/ES": "ES", "ES=F": "ES", "BTC-USD": "BTC", "BTCUSD": "BTC", "^GSPC": "SPX", "GC": "GOLD" };
    return alias[u] || u;
  }

  // ---- Watchlist (localStorage) ----
  function loadWatchlist() {
    try {
      const raw = localStorage.getItem(WL_KEY);
      if (raw) {
        const arr = JSON.parse(raw);
        if (Array.isArray(arr)) return arr.map(normWatch).filter(s => /^[A-Z0-9:.\-]{1,12}$/.test(s)).slice(0, 60);
      }
    } catch (e) {}
    const snap = REG.snapshotJson.snapshot();
    return snap.loaded ? WL_SEED.filter(snapHas) : WL_SEED.slice();
  }
  function saveWatchlist() { try { localStorage.setItem(WL_KEY, JSON.stringify(state.watchlist)); } catch (e) {} }
  function watchAdd(sym) {
    const s = normWatch(sym);
    if (!/^[A-Z0-9:.\-]{1,12}$/.test(s)) { showToast("Enter a symbol to watch"); return; }
    if (state.watchlist.includes(s)) { showToast(s + " already on Watchlist"); return; }
    state.watchlist.push(s);
    saveWatchlist();
    showToast(s + " added to Watchlist" + (snapHas(s) || s.startsWith("IND:") ? "" : " · NO SNAPSHOT"));
    if (state.monTab !== "watchlist") setMonTab("watchlist"); else buildMonitorRows();
  }
  function watchRemove(sym) {
    const s = normWatch(sym);
    const i = state.watchlist.indexOf(s);
    if (i < 0) { showToast(s + " is not on Watchlist"); return; }
    state.watchlist.splice(i, 1);
    saveWatchlist();
    showToast(s + " removed from Watchlist");
    buildMonitorRows();
  }
  function setMonTab(tab) {
    state.monTab = tab;
    document.querySelectorAll("#monTabs button").forEach(b => b.setAttribute("aria-selected", b.dataset.mon === tab ? "true" : "false"));
    const wb = $("wlBar");
    if (wb) wb.hidden = tab !== "watchlist";
    buildMonitorRows();
  }

  // ---- Partial-venue bars ----
  async function loadPartialBars(sym) {
    if (!sym || sym.startsWith("IND:") || state.pvCache[sym] !== undefined) return;
    const d = await REG.partialBars.load(sym);
    state.pvCache[sym] = d || null;
  }
  function pvBars(sym) { const d = state.pvCache[sym]; return d && d.bars && d.bars.length ? d.bars : []; }

  // Latest session profile from real partial-venue 5m bars (regular hours when present)
  function profileFor(sym) {
    const bars = pvBars(sym);
    if (!bars.length) return null;
    const day = etDay(bars[bars.length - 1][0]);
    const dayBars = bars.filter(b => etDay(b[0]) === day);
    const rth = dayBars.filter(b => { const m = etMins(b[0]); return m >= 570 && m < 960; });
    const use = (rth.length ? rth : dayBars).filter(b => b[5] > 0 && b[2] >= b[3]);
    if (use.length < 3) return null;
    const N = 24;
    const lo = Math.min(...use.map(b => b[3])), hi = Math.max(...use.map(b => b[2]));
    const w = (hi - lo) / N || 1;
    const bins = new Array(N).fill(0), up = new Array(N).fill(0), dn = new Array(N).fill(0);
    let vol = 0, pv = 0;
    for (const b of use) {
      const tp = (b[2] + b[3] + b[4]) / 3;
      vol += b[5]; pv += tp * b[5];
      const a = Math.max(0, Math.min(N - 1, Math.floor((b[3] - lo) / w)));
      const z = Math.max(0, Math.min(N - 1, Math.floor((b[2] - lo) / w)));
      const share = b[5] / (z - a + 1);
      for (let i = a; i <= z; i++) { bins[i] += share; if (b[4] >= b[1]) up[i] += share; else dn[i] += share; }
    }
    if (!(vol > 0)) return null;
    let poc = 0;
    for (let i = 1; i < N; i++) if (bins[i] > bins[poc]) poc = i;
    let a = poc, z = poc, acc = bins[poc];
    while (acc < vol * 0.7 && (a > 0 || z < N - 1)) {
      const below = a > 0 ? bins[a - 1] : -1, above = z < N - 1 ? bins[z + 1] : -1;
      if (above >= below) { z++; acc += bins[z]; } else { a--; acc += bins[a]; }
    }
    return {
      day, rth: rth.length > 0, bars: use, n: use.length, N, lo, hi, w, bins, up, dn, vol, poc,
      pocPx: lo + (poc + 0.5) * w,
      val: lo + a * w, vah: lo + (z + 1) * w,
      vwap: pv / vol,
      asOf: use[use.length - 1][0],
    };
  }

  // ---- Flash helpers ----
  function flashEl(el, dir) {
    if (!el || !dir) return;
    el.classList.remove("fl-up", "fl-dn");
    void el.offsetWidth;
    el.classList.add(dir > 0 ? "fl-up" : "fl-dn");
    clearTimeout(el._flT);
    el._flT = setTimeout(() => el.classList.remove("fl-up", "fl-dn"), 480);
  }
  function flashText(el, dir) {
    if (!el || !dir) return;
    el.classList.remove("ft-up", "ft-dn");
    void el.offsetWidth;
    el.classList.add(dir > 0 ? "ft-up" : "ft-dn");
    clearTimeout(el._flT);
    el._flT = setTimeout(() => el.classList.remove("ft-up", "ft-dn"), 480);
  }

  function flashOrange(el) {
    if (!el) return;
    el.classList.remove("fl-or");
    void el.offsetWidth;
    el.classList.add("fl-or");
    clearTimeout(el._orT);
    el._orT = setTimeout(() => el.classList.remove("fl-or"), 680);
  }

  // ---- Bottom-left Chart (10-frame exact target parity: 1H=1m, 1D=15m, 1W=1h, 1M=4h, 300D=1d) ----
  const IND_SERIES_PROXY = {
    SP500:    { intra: "ES",   offset: -68.20,  daily: "SPX",  dailyOffset: -2.94 },
    XYZ100:   { intra: "NQ",   offset: -300.50, daily: "NDX",  dailyOffset: 0 },
    GOLD:     { intra: "GOLD", offset: -13.10,  daily: "GOLD", dailyOffset: -13.10 },
    CL:       { intra: "WTI",  offset: 0,       daily: "WTI",  dailyOffset: 0 },
    BRENTOIL: { intra: "BRENT",offset: 0,       daily: "BRENT",dailyOffset: 0 },
    SILVER:   { intra: "SILVER",offset: 0,      daily: "SILVER",dailyOffset: 0 },
    COPPER:   { intra: "COPPER",offset: 0,      daily: "COPPER",dailyOffset: 0 },
    PLATINUM: { intra: "PLAT", offset: 0,       daily: "PLAT", dailyOffset: 0 },
    NATGAS:   { intra: "NG",   offset: 0,       daily: "NG",   dailyOffset: 0 },
    NVDA:     { intra: "NVDA", offset: 0,       daily: "NVDA", dailyOffset: 0 },
    AAPL:     { intra: "AAPL", offset: 0,       daily: "AAPL", dailyOffset: 0 },
    MSFT:     { intra: "MSFT", offset: 0,       daily: "MSFT", dailyOffset: 0 },
    GOOGL:    { intra: "GOOGL",offset: 0,       daily: "GOOGL",dailyOffset: 0 },
    AMZN:     { intra: "AMZN", offset: 0,       daily: "AMZN", dailyOffset: 0 },
    META:     { intra: "META", offset: 0,       daily: "META", dailyOffset: 0 },
    TSLA:     { intra: "TSLA", offset: 0,       daily: "TSLA", dailyOffset: 0 },
    AMD:      { intra: "AMD",  offset: 0,       daily: "AMD",  dailyOffset: 0 },
    AVGO:     { intra: "AVGO", offset: 0,       daily: "AVGO", dailyOffset: 0 },
    PLTR:     { intra: "PLTR", offset: 0,       daily: "PLTR", dailyOffset: 0 },
    COIN:     { intra: "COIN", offset: 0,       daily: "COIN", dailyOffset: 0 },
    MU:       { intra: "MU",   offset: 0,       daily: "MU",   dailyOffset: 0 },
    SOXL:     { intra: "SOXL", offset: 0,       daily: "SOXL", dailyOffset: 0 },
    TLT:      { intra: "TLT",  offset: 0,       daily: "TLT",  dailyOffset: 0 },
  };

  function normBarSec(t) {
    if (typeof t === "string") return t;
    return t > 1e12 ? Math.floor(t / 1000) : Math.floor(t);
  }

  function shiftBars(bars, offset) {
    if (!Array.isArray(bars) || !bars.length) return [];
    const d = num(offset) ? offset : 0;
    return bars.map(b => [
      normBarSec(b[0]),
      +(b[1] + d).toFixed(4),
      +(b[2] + d).toFixed(4),
      +(b[3] + d).toFixed(4),
      +(b[4] + d).toFixed(4),
      b.length >= 6 && num(b[5]) ? b[5] : 0,
    ]);
  }

  function resampleBars(bars, bucketSec) {
    if (!Array.isArray(bars) || !bars.length || !(bucketSec > 0)) return bars || [];
    const out = [];
    for (const b of bars) {
      if (typeof b[0] === "string") { out.push(b); continue; }
      const ts = normBarSec(b[0]);
      const bk = Math.floor(ts / bucketSec) * bucketSec;
      const last = out[out.length - 1];
      const v = b.length >= 6 && num(b[5]) ? b[5] : 0;
      if (!last || last[0] !== bk) {
        out.push([bk, b[1], b[2], b[3], b[4], v]);
      } else {
        if (b[2] > last[2]) last[2] = b[2];
        if (b[3] < last[3]) last[3] = b[3];
        last[4] = b[4];
        last[5] = (last[5] || 0) + v;
      }
    }
    return out;
  }

  async function ensureIndSeries(sym, tf) {
    if (!sym || !sym.startsWith("IND:")) return;
    const raw = sym.slice(4);
    const cacheKey = raw + "|" + tf;
    if (REG.indicativePerps.loadCandles && !state.indCandleCache[cacheKey]) {
      const c = await REG.indicativePerps.loadCandles(raw, tf);
      if (c && c.length) {
        state.indCandleCache[cacheKey] = c.map(b => {
          const isArr = Array.isArray(b);
          const t0 = isArr ? b[0] : (b && b.t), o0 = isArr ? b[1] : (b && b.o), h0 = isArr ? b[2] : (b && b.h);
          const l0 = isArr ? b[3] : (b && b.l), c0 = isArr ? b[4] : (b && b.c), v0 = isArr ? b[5] : (b && b.v);
          return [normBarSec(+t0), +o0, +h0, +l0, +c0, num(+v0) && +v0 > 0 ? +v0 : 0];
        }).filter(b => b.every(x => typeof x === "number" && isFinite(x)) && b[1] > 0 && b[4] > 0);
      }
    }
    const px = IND_SERIES_PROXY[raw];
    if (px) {
      const need = [...new Set([px.intra, px.daily].filter(Boolean))];
      await Promise.all(need.map(async k => {
        if (!state.seriesCache[k]) {
          const s = await REG.snapshotJson.loadSeries(k);
          if (s) state.seriesCache[k] = s;
        }
      }));
    }
  }

  function getIndProxyBars(sym, tf) {
    const raw = sym.slice(4);
    const liveInd = Array.isArray(state.indBars[sym]) ? state.indBars[sym] : [];
    const direct = state.indCandleCache[raw + "|" + tf];
    if (direct && direct.length) {
      const merged = liveInd.length
        ? direct.concat(liveInd.filter(b => b[0] > direct[direct.length - 1][0]))
        : direct.slice();
      return { bars: merged, isIntra: tf !== "300D", proxy: false };
    }
    const histInd = global.__attacheIndBars && Array.isArray(global.__attacheIndBars[raw])
      ? global.__attacheIndBars[raw].map(b => [normBarSec(b[0]), b[1], b[2], b[3], b[4], b.length >= 6 && num(b[5]) ? b[5] : 0])
      : [];
    const px = IND_SERIES_PROXY[raw];
    const intraSer = px && state.seriesCache[px.intra] && Array.isArray(state.seriesCache[px.intra].i)
      ? shiftBars(state.seriesCache[px.intra].i, px.offset) : [];
    const dailySer = px && state.seriesCache[px.daily] && Array.isArray(state.seriesCache[px.daily].d)
      ? shiftBars(state.seriesCache[px.daily].d, px.dailyOffset) : [];

    // Combine historical intraday + live 1m indicative bars seamlessly
    const baseIntra = histInd.length ? histInd : intraSer;
    const mergedIntra = baseIntra.length
      ? baseIntra.concat(liveInd.filter(b => typeof b[0] === "number" && b[0] > baseIntra[baseIntra.length - 1][0]))
      : liveInd.slice();

    if (tf === "1H") {
      // Target: 1m bars over last 60m (when 1m ticks exist, prefer 1m; else last 60m of 5m + live 1m)
      const nowSec = Math.floor(Date.now() / 1000);
      if (liveInd.length >= 15) return { bars: liveInd.slice(-60), isIntra: true, proxy: false };
      const cut = mergedIntra.length ? (mergedIntra[mergedIntra.length - 1][0] - 3600) : (nowSec - 3600);
      const recent = mergedIntra.filter(b => b[0] >= cut);
      return { bars: recent.length >= 6 ? recent : mergedIntra.slice(-24), isIntra: true, proxy: !histInd.length && intraSer.length > 0 };
    }
    if (tf === "1D") {
      // Target: 15m bars over 24h PT
      const res = resampleBars(mergedIntra, 900);
      return { bars: res.slice(-96), isIntra: true, proxy: !histInd.length && intraSer.length > 0 };
    }
    if (tf === "1W") {
      // Target: 1h bars over 7d
      const res = resampleBars(mergedIntra, 3600);
      if (res.length >= 12) return { bars: res.slice(-168), isIntra: true, proxy: !histInd.length && intraSer.length > 0 };
      return { bars: dailySer.slice(-7), isIntra: false, proxy: true };
    }
    if (tf === "1M") {
      // Target: 4h bars over 30d (if intraday spans <10d, use 30d daily bars)
      const res = resampleBars(mergedIntra, 14400);
      if (res.length >= 40) return { bars: res.slice(-180), isIntra: true, proxy: !histInd.length && intraSer.length > 0 };
      return { bars: dailySer.slice(-24), isIntra: false, proxy: true };
    }
    // 300D: 1d bars
    return { bars: dailySer.slice(-300), isIntra: false, proxy: true };
  }

  function getChartBars() {
    const sym = state.sym;
    const tf = state.tf;
    if (sym.startsWith("IND:")) {
      const res = getIndProxyBars(sym, tf);
      const bars = res.bars || [];
      const hasVol = bars.some(b => b.length >= 6 && num(b[5]) && b[5] > 0);
      return { bars, isIntra: res.isIntra, hasVol, dailyFallback: false, shownTf: tf, volPartial: false, partialSource: false, proxySource: res.proxy };
    }
    const series = state.seriesCache[sym];
    const pv = pvBars(sym);
    const sIntra = series && Array.isArray(series.i) ? series.i : [];
    const daily = series && Array.isArray(series.d) ? series.d : [];
    const intra = pv.length ? pv : sIntra;
    const partial = pv.length > 0;
    let bars = [], isIntra = false, dailyFallback = false, shownTf = tf;
    if (tf === "1H") {
      if (intra.length) { bars = intra.slice(-12); isIntra = true; }
      else if (daily.length) { bars = daily.slice(-300); dailyFallback = true; shownTf = "300D"; }
    } else if (tf === "1D") {
      if (intra.length) { bars = resampleBars(intra, 900).slice(-96); isIntra = true; }
      else if (daily.length) { bars = daily.slice(-300); dailyFallback = true; shownTf = "300D"; }
    } else if (tf === "1W") {
      if (intra.length >= 12) { bars = resampleBars(intra, 3600).slice(-168); isIntra = true; }
      else if (daily.length) { bars = daily.slice(-7); shownTf = "1W"; }
    } else if (tf === "1M") {
      bars = daily.slice(-24);
    } else {
      bars = daily.slice(-300);
    }
    if (!bars.length && daily.length) { bars = daily.slice(-60); isIntra = false; dailyFallback = tf === "1H" || tf === "1D"; if (dailyFallback) shownTf = "300D"; }
    const hasVol = bars.some(b => b.length >= 6 && num(b[5]) && b[5] > 0);
    const volPartial = hasVol && isIntra && partial;
    return { bars, isIntra, hasVol, dailyFallback, shownTf, volPartial, partialSource: partial && isIntra, proxySource: false };
  }

  function niceStep(span, targetTicks) {
    const raw = span / Math.max(1, targetTicks);
    const mag = Math.pow(10, Math.floor(Math.log10(Math.max(raw, 1e-9))));
    const norm = raw / mag;
    let mult = 1;
    if (norm <= 1.2) mult = 1;
    else if (norm <= 2.5) mult = 2;
    else if (norm <= 6) mult = 5;
    else mult = 10;
    return mult * mag;
  }

  function fmtVolCompact(v) {
    if (!num(v) || v <= 0) return "0";
    if (v >= 1e6) return (v / 1e6).toFixed(1) + "M";
    if (v >= 1e3) return (v / 1e3).toFixed(1) + "K";
    return String(Math.round(v));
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

    // Pure black background (matching exact 10-frame target spec)
    ctx.fillStyle = "#000000";
    ctx.fillRect(0, 0, w, h);

    const cb = getChartBars();
    const { bars: rawBars, isIntra, hasVol, dailyFallback, shownTf, volPartial } = cb;
    const dec = decFor(state.sym);
    const leg = $("chartLeg");
    document.querySelectorAll("#tfBar button[data-tf]").forEach(b => b.setAttribute("aria-pressed", b.dataset.tf === shownTf ? "true" : "false"));
    const tfB = $("tfBadge"), vB = $("volBadge");
    if (tfB) {
      tfB.hidden = !dailyFallback;
      if (dailyFallback) tfB.textContent = "DAILY BARS · " + shownTf + " (no intraday bars for " + state.sym + ")";
    }
    if (vB) {
      vB.hidden = !volPartial;
      const pv = state.pvCache[state.sym];
      if (volPartial && pv) vB.title = "5-minute volume from one trading venue · as of " + etStamp(pv.asOf);
    }

    if (!rawBars.length) {
      ctx.fillStyle = "#8f9aa6";
      ctx.font = "12px Verdana, sans-serif";
      ctx.textAlign = "center";
      ctx.fillText("Loading historical OHLC bars for " + state.sym.replace(/^IND:/, "") + "...", w / 2, h / 2);
      if (leg) leg.hidden = true;
      return;
    }

    // Clone last bar and sync with live quote so stat box & right-axis pill NEVER contradict plotted wicks
    const q = getQuote(state.sym);
    const bars = rawBars.map(b => b.slice());
    const lastB = bars[bars.length - 1];
    const lastPx = q && num(q.last) && q.last > 0 ? q.last : lastB[4];
    if (q && num(q.last) && q.last > 0) {
      lastB[4] = q.last;
      if (q.last > lastB[2]) lastB[2] = q.last;
      if (q.last < lastB[3]) lastB[3] = q.last;
    }

    // Widened right gutter so 2dp pointed price pill NEVER clips off right edge
    const padL = 6;
    let padR = lastPx >= 1000 ? 78 : 66;
    const padT = 8;
    const padB = 22;
    const volH = Math.max(40, Math.round((h - padT - padB) * 0.23));
    const plotW = w - padL - padR;
    const plotH = h - padT - padB - volH;
    const volTop = padT + plotH;

    let hi = -Infinity, lo = Infinity, hiIdx = 0, loIdx = 0, sumC = 0, sumVol = 0;
    bars.forEach((b, i) => {
      if (b[2] > hi) { hi = b[2]; hiIdx = i; }
      if (b[3] < lo) { lo = b[3]; loIdx = i; }
      sumC += b[4];
      if (b.length >= 6 && num(b[5]) && b[5] > 0) sumVol += b[5];
    });
    // Right gutter must fit the widest right-axis text: the LAST price pill (text starts 15px in) and the
    // "Vol ..." label (starts 6px in). Keep a 4px margin so neither clips at the right edge (e.g. TLT 300D).
    {
      const prevFont = ctx.font;
      ctx.font = "700 11px IBM Plex Mono, monospace";
      padR = Math.max(padR, Math.ceil(ctx.measureText(fmtPx(lastPx, dec)).width) + 15 + 4);
      if (sumVol > 0) {
        ctx.font = "500 10.5px IBM Plex Mono, monospace";
        padR = Math.max(padR, Math.ceil(ctx.measureText("Vol " + fmtVolCompact(sumVol)).width) + 6 + 5);
      }
      ctx.font = prevFont;
    }
    const avg = sumC / bars.length;
    const span = (hi - lo) || Math.max(1e-4, hi * 0.005);
    const yMin = lo - span * 0.06;
    const yMax = hi + span * 0.06;
    const xOf = i => padL + (bars.length === 1 ? plotW / 2 : (i / (bars.length - 1)) * (plotW - 6) + 3);
    const yOf = v => padT + (1 - (v - yMin) / (yMax - yMin)) * (plotH - 4) + 2;

    // Dotted horizontal gridlines + nice rounded right-axis labels
    const yStep = niceStep(yMax - yMin, 3);
    const yStart = Math.ceil(yMin / yStep) * yStep;
    const yTickDec = yStep >= 1 ? 0 : (yStep >= 0.1 ? 1 : dec);
    ctx.strokeStyle = "rgba(255, 255, 255, 0.17)";
    ctx.lineWidth = 1;
    ctx.setLineDash([1, 3]);
    ctx.font = "600 11px IBM Plex Mono, monospace";
    ctx.fillStyle = "#e8edf5";
    ctx.textAlign = "left";
    for (let v = yStart; v <= yMax; v += yStep) {
      const y = Math.round(yOf(v)) + 0.5;
      if (y < padT + 8 || y > volTop - 8) continue;
      ctx.beginPath();
      ctx.moveTo(padL, y);
      ctx.lineTo(w - padR, y);
      ctx.stroke();
      ctx.fillText(fmtPx(v, yTickDec), w - padR + 7, y + 4);
    }

    // Dotted vertical gridlines + bold white PT x-axis labels
    const xTicks = Math.min(6, Math.max(2, Math.floor(plotW / 105)));
    const showDateOnly = shownTf === "1W" || shownTf === "1M" || shownTf === "300D" || !isIntra;
    const tickIdxs = [];
    for (let t = 0; t < xTicks; t++) {
      const frac = (t + 0.5) / xTicks;
      const idx = Math.max(0, Math.min(bars.length - 1, Math.round(frac * (bars.length - 1))));
      if (tickIdxs.length && tickIdxs[tickIdxs.length - 1] === idx) continue;
      tickIdxs.push(idx);
      const x = Math.round(xOf(idx)) + 0.5;
      ctx.strokeStyle = "rgba(255, 255, 255, 0.17)";
      ctx.beginPath();
      ctx.moveTo(x, padT);
      ctx.lineTo(x, h - padB);
      ctx.stroke();
    }
    ctx.setLineDash([]);

    // Plot Line/Area (navy fill + crisp white line) or Candles
    if (state.chartType === "candle") {
      const cw = Math.max(2, Math.min(7, (plotW / Math.max(1, bars.length)) * 0.62));
      bars.forEach((b, i) => {
        const x = Math.round(xOf(i)) + 0.5;
        const up = b[4] >= b[1];
        const col = up ? "#22d45a" : "#ef3b3b";
        ctx.strokeStyle = col;
        ctx.fillStyle = col;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(x, yOf(b[2]));
        ctx.lineTo(x, yOf(b[3]));
        ctx.stroke();
        const yO = yOf(b[1]), yC = yOf(b[4]);
        ctx.fillRect(x - cw / 2, Math.min(yO, yC), cw, Math.max(1.5, Math.abs(yC - yO)));
      });
    } else {
      ctx.beginPath();
      bars.forEach((b, i) => {
        const x = xOf(i), y = yOf(b[4]);
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      });
      ctx.lineTo(xOf(bars.length - 1), volTop - 1);
      ctx.lineTo(xOf(0), volTop - 1);
      ctx.closePath();
      ctx.fillStyle = "rgba(19, 44, 108, 0.88)";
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

    // Solid horizontal volume divider + right y-axis vertical border
    ctx.strokeStyle = "#5a6270";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, Math.round(volTop) + 0.5);
    ctx.lineTo(w - padR, Math.round(volTop) + 0.5);
    ctx.moveTo(w - padR + 0.5, padT);
    ctx.lineTo(w - padR + 0.5, h - padB);
    ctx.stroke();

    // Volume sub-pane histogram + right-axis "Vol <sum>"
    const volPadT = 4, volPadB = 2;
    if (hasVol && sumVol > 0) {
      const maxV = Math.max(...bars.map(b => (b[5] || 0))) || 1;
      const bw = Math.max(1.5, Math.min(7, (plotW / Math.max(1, bars.length)) * 0.62));
      bars.forEach((b, i) => {
        const v = b[5] || 0;
        if (v <= 0) return;
        const bh = Math.max(1, (v / maxV) * (volH - volPadT - volPadB));
        ctx.fillStyle = b[4] >= b[1] ? "#22d45a" : "#ef3b3b";
        ctx.fillRect(xOf(i) - bw / 2, volTop + volH - volPadB - bh, bw, bh);
      });
      ctx.fillStyle = "#9aa4b2";
      ctx.font = "500 10.5px IBM Plex Mono, monospace";
      ctx.textAlign = "left";
      ctx.fillText("Vol " + fmtVolCompact(sumVol), w - padR + 6, volTop + 14);
    } else {
      // Honest volume absence when proxy bars do not carry volume (never fabricate volume)
      ctx.fillStyle = "#6c7684";
      ctx.font = "500 10px IBM Plex Mono, monospace";
      ctx.textAlign = "left";
      ctx.fillText("Vol —", w - padR + 6, volTop + 14);
    }

    // Bold white PT x-axis labels
    ctx.fillStyle = "#ffffff";
    ctx.font = "700 11px IBM Plex Mono, monospace";
    ctx.textAlign = "center";
    const dayOf = t => fmtMd(t);
    const multiDay = bars.length > 1 && dayOf(bars[0][0]) !== dayOf(bars[bars.length - 1][0]);
    const longLbl = !showDateOnly && multiDay;
    if (longLbl) ctx.font = "700 10px IBM Plex Mono, monospace";
    let prevLbl = "";
    let prevRight = -Infinity;
    tickIdxs.forEach(idx => {
      const rawT = bars[idx][0];
      const lbl = showDateOnly ? fmtMd(rawT) : (multiDay ? fmtMd(rawT) + " " + fmtHm(rawT) : fmtHm(rawT));
      if (!lbl || lbl === prevLbl) return;
      const half = ctx.measureText(lbl).width / 2 + 4;
      const lx = Math.max(half, Math.min(w - padR - half, xOf(idx)));
      if (lx - half < prevRight + 6) return;
      ctx.fillText(lbl, lx, h - 6);
      prevLbl = lbl;
      prevRight = lx + half;
    });

    // Interactive amber vertical crosshair + solid amber OHLC strip right above volume divider
    if (state.hoverIdx >= 0 && state.hoverIdx < bars.length) {
      const hb = bars[state.hoverIdx];
      const hx = Math.round(xOf(state.hoverIdx)) + 0.5;
      ctx.strokeStyle = "#d9822b";
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(hx, padT);
      ctx.lineTo(hx, h - padB);
      ctx.stroke();

      const stripTxt = fmtMdHm(hb[0]) +
        "  O " + fmtPx(hb[1], dec) +
        "  H " + fmtPx(hb[2], dec) +
        "  L " + fmtPx(hb[3], dec) +
        "  C " + fmtPx(hb[4], dec);
      ctx.font = "600 11px IBM Plex Mono, monospace";
      const tw = ctx.measureText(stripTxt).width + 14;
      const sx = Math.max(2, Math.min(w - padR - tw - 2, hx - tw / 2));
      const sy = volTop - 20;
      ctx.fillStyle = "#ff9824";
      ctx.fillRect(sx, sy, Math.min(tw, w - padR - 4), 18);
      ctx.fillStyle = "#000000";
      ctx.textAlign = "left";
      ctx.fillText(stripTxt, sx + 7, sy + 13);
    }

    // Pointed white right-axis LAST price pill (strict 2dp, zero right-edge clipping)
    const ly = Math.max(padT + 9, Math.min(volTop - 9, yOf(lastPx)));
    const pxLeft = w - padR + 1;
    const pillTxt = fmtPx(lastPx, dec);
    ctx.fillStyle = "#ffffff";
    ctx.beginPath();
    ctx.moveTo(pxLeft, ly);
    ctx.lineTo(pxLeft + 6, ly - 9);
    ctx.lineTo(w - 3, ly - 9);
    ctx.lineTo(w - 3, ly + 9);
    ctx.lineTo(pxLeft + 6, ly + 9);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = "#000000";
    ctx.font = "700 11px IBM Plex Mono, monospace";
    ctx.textAlign = "left";
    ctx.fillText(pillTxt, pxLeft + 8, ly + 4);

    state.chartGeom = { w, h, padR, padT, plotH: volTop - padT, yOf, lastDrawn: lastPx };
    hideChartPill();

    // Top-left stats box (strictly matching plotted wicks and live tick)
    if (leg) {
      const hiLbl = showDateOnly ? fmtMd(bars[hiIdx][0]) : fmtHm(bars[hiIdx][0]);
      const loLbl = showDateOnly ? fmtMd(bars[loIdx][0]) : fmtHm(bars[loIdx][0]);
      leg.hidden = false;
      leg.innerHTML =
        '<div><span>Last Price</span><b>' + fmtPx(lastPx, dec) + '</b></div>' +
        '<div><span>High on ' + esc(hiLbl) + '</span><b>' + fmtPx(hi, dec) + '</b></div>' +
        '<div><span>Average</span><b>' + fmtPx(avg, dec) + '</b></div>' +
        '<div><span>Low on ' + esc(loLbl) + '</span><b>' + fmtPx(lo, dec) + '</b></div>';
    }
  }

  function flashTape(ticks) {
    if (!ticks || !ticks.length) return;
    const by = {};
    ticks.forEach(t => { by[t.sym] = t.dir; });
    $("tapeInner").querySelectorAll("button[data-sym]").forEach(b => { if (by[b.dataset.sym]) flashText(b.querySelector("span") || b, by[b.dataset.sym]); });
  }

  // Calm tick update: move an HTML last-price pill over the canvas (no chart redraw)
  function updateChartPill() {
    hideChartPill();
    const g = state.chartGeom;
    const q = getQuote(state.sym);
    if (!g || !q || !num(q.last) || q.last === g.lastDrawn) return;
    renderMainChart();
  }
  function hideChartPill() { const pill = $("livePill"); if (pill) pill.hidden = true; }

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

  function latestSession(bars) {
    if (!bars.length) return bars;
    const t = b => (b[0] > 1e12 ? b[0] / 1000 : b[0]);
    const day = etDay(t(bars[bars.length - 1]));
    const d = bars.filter(b => etDay(t(b)) === day);
    return d.length ? d : bars;
  }

  function renderSummary() {
    const sym = state.sym;
    const series = state.seriesCache[sym];
    const pv = pvBars(sym);
    const indB = sym.startsWith("IND:") && Array.isArray(state.indBars[sym]) ? state.indBars[sym] : [];
    const sIntra = indB.length ? indB : (series && Array.isArray(series.i) ? series.i : []);
    const intra = pv.length ? latestSession(pv) : sIntra;
    const daily = series && Array.isArray(series.d) ? series.d : [];
    const dec = decFor(sym);
    const src = intra.length ? intra : daily;
    const isIntra = intra.length > 0;
    const pvTag = pv.length ? ' <span class="fc fc-partial" title="Volume from one trading venue">PARTIAL VENUE VOLUME</span>' : (sym.startsWith("IND:") ? ' <span class="fc fc-indicative">24/7 LIVE</span>' : "");

    // 1) Calculation table: VWAP / Avg | Volume | $ Value | Trades | Avg Size | Range
    const trStat = state.indTrades[sym] || null;
    const w24 = calcWindowStats(src, pv.length ? intra.length : (isIntra ? 78 : 5));
    const w1h = isIntra ? calcWindowStats(intra, 12) : null;
    const w15 = isIntra ? calcWindowStats(intra, 3) : null;

    const row = (lbl, st, liveTr) => {
      if (liveTr && liveTr.count > 0) {
        const vwap = liveTr.vol > 0 ? liveTr.sumPV / liveTr.vol : (st ? st.vwap : null);
        const avgSz = liveTr.vol / liveTr.count;
        const rng = isFinite(liveTr.hi) && isFinite(liveTr.lo) ? (liveTr.hi - liveTr.lo) : (st ? st.range : null);
        return '<tr>' +
          '<td class="l">' + lbl + '</td>' +
          '<td class="w">' + fmtPx(vwap, dec) + '</td>' +
          '<td>' + (liveTr.vol >= 100 ? Math.round(liveTr.vol).toLocaleString("en-US") : (+liveTr.vol.toFixed(3))) + '</td>' +
          '<td class="w">' + fmtUsd(liveTr.usd) + '</td>' +
          '<td>' + liveTr.count.toLocaleString("en-US") + '</td>' +
          '<td>' + (avgSz >= 100 ? Math.round(avgSz).toLocaleString("en-US") : (+avgSz.toFixed(3))) + '</td>' +
          '<td>' + fmtPx(rng, dec) + '</td>' +
        '</tr>';
      }
      if (!st) return '<tr><td class="l">' + lbl + '</td><td>—</td><td>—</td><td>—</td><td>—</td><td>—</td><td>—</td></tr>';
      const avgSz = st.hasVol && st.bars > 0 ? st.vol / st.bars : null;
      return '<tr>' +
        '<td class="l">' + lbl + '</td>' +
        '<td class="w" title="' + (st.hasVol ? "Volume-weighted average price" : "Typical price average (OHLC-only bars)") + '">' + fmtPx(st.vwap, dec) + '</td>' +
        '<td>' + (st.hasVol ? Math.round(st.vol).toLocaleString("en-US") : "—") + '</td>' +
        '<td>' + (st.hasVol ? fmtUsd(st.val) : "—") + '</td>' +
        '<td>' + st.bars + '</td>' +
        '<td>' + (num(avgSz) ? Math.round(avgSz).toLocaleString("en-US") : "—") + '</td>' +
        '<td>' + fmtPx(st.range, dec) + '</td>' +
      '</tr>';
    };
    const q = getQuote(sym);
    const v24Row = sym.startsWith("IND:") && q && num(q.v24)
      ? '<tr><td class="l">24h Indicative' + pvTag + '</td><td class="w">' + fmtPx(q.last, dec) + '</td><td>—</td><td class="w">' + fmtUsd(q.v24) + '</td><td>' + (trStat ? trStat.count : "—") + '</td><td>' + (trStat && trStat.count ? (+(trStat.vol / trStat.count).toFixed(3)) : "—") + '</td><td>' + (trStat && isFinite(trStat.hi) ? fmtPx(trStat.hi - trStat.lo, dec) : "—") + '</td></tr>'
      : row((isIntra ? "Last session" : "Last 5 days") + pvTag, w24, null);
    $("calcBody").innerHTML =
      v24Row +
      (sym.startsWith("IND:") ? row("Live session tape", w1h, trStat) : row("Last hour", w1h, null)) +
      row("Last 15 min", w15, null);

    // 2) Price Profile / VAP Histogram (with now line)
    const prof = profileFor(sym);
    state.profCache[sym] = prof;
    if (prof) renderVolumeProfile(prof, dec);
    else if (sym.startsWith("IND:")) {
      const d1 = getIndProxyBars(sym, "1D").bars;
      renderVapHistogram(d1.length ? d1 : (state.indBars[sym] || []), dec);
    } else renderVapHistogram(intra.length ? (pv.length ? intra : intra.slice(-78)) : daily.slice(-30), dec);

    // 3) Order Book + 4) Trades (fixed rows, updated in place; Analyst Desk lives ONLY in 7) Analyst tab)
    renderOrderBook();
    renderLiveTrades();
    renderTopTrades();
  }

  // Order Book: 11-level L2 Order Book for 24/7 indicative tickers; honest "L2 depth unavailable on current feed" for RTH SPY/SPX.
  function renderOrderBook() {
    const obEl = $("obBody"), obHdr = $("obHdr");
    if (!obEl) return;
    const sym = state.sym;
    const dec = decFor(sym);
    const isInd = sym.startsWith("IND:");
    const isCryptoL2 = sym === "BTC" || sym === "ETH" || sym === "SOL";
    const MEGA_PROXY = new Set(["NVDA", "AAPL", "MSFT", "GOOGL", "AMZN", "META", "TSLA", "AMD", "AVGO", "PLTR", "COIN", "MU"]);
    const SCALE_PROXY = { SPY: { src: "IND:SP500", div: 10.041663 }, QQQ: { src: "IND:XYZ100", div: 41.114540 } };
    const isProxy = MEGA_PROXY.has(sym) || !!SCALE_PROXY[sym];
    const books = REG.indicativePerps.books ? REG.indicativePerps.books() : {};
    const pBooks = global.__attachePreviewBooks || {};
    let bk = null;
    if (isInd || isCryptoL2) bk = books[sym] || pBooks[sym] || null;
    else if (MEGA_PROXY.has(sym)) bk = books["IND:" + sym] || pBooks["IND:" + sym] || null;
    else if (SCALE_PROXY[sym]) {
      const sc = SCALE_PROXY[sym], raw = books[sc.src] || pBooks[sc.src] || null;
      if (raw && ((raw.b && raw.b.length) || (raw.a && raw.a.length))) {
        bk = {
          sym, ts: raw.ts,
          b: (raw.b || []).map(([p, s]) => [+(p / sc.div).toFixed(2), s]),
          a: (raw.a || []).map(([p, s]) => [+(p / sc.div).toFixed(2), s]),
        };
      }
    }

    if ((isInd || isCryptoL2 || isProxy) && bk && ((bk.b && bk.b.length) || (bk.a && bk.a.length))) {
      const bids = (bk.b || []).slice(0, 11);
      const asks = (bk.a || []).slice(0, 11);
      const rowsN = Math.max(bids.length, asks.length, 1);
      let bTot = 0, aTot = 0;
      const bCum = [], aCum = [];
      for (const x of bids) { bTot += x[1]; bCum.push(bTot); }
      for (const x of asks) { aTot += x[1]; aCum.push(aTot); }
      const maxCum = Math.max(bTot, aTot, 1e-9);
      const tot = bTot + aTot;
      const buyPct = tot > 0 ? Math.round((bTot / tot) * 100) : 50;
      const dispSym = sym.replace(/^IND:/, "");
      const badgeHtml = isCryptoL2 ? '<span class="fc fc-live">LIVE L2</span>' : (isProxy ? '<span class="fc fc-indicative">INDICATIVE PROXY</span>' : '<span class="fc fc-indicative">INDICATIVE</span>');
      obHdr.innerHTML = '<span class="ob-imbal">' + esc(dispSym) + ', buyers hold ' + buyPct + '%</span> ' + badgeHtml;
      const fmtSz = v => {
        if (!num(v)) return "";
        if (v >= 1e6) return (v / 1e6).toFixed(2) + "M";
        if (v >= 1e5) return (v / 1e6).toFixed(2) + "M";
        if (v >= 1000) return (v / 1000).toFixed(1).replace(/\.0$/, "") + "K";
        if (v >= 100) return v.toFixed(0);
        return v.toFixed(2);
      };
      const modeKey = "l2:" + sym;
      let tbody = obEl.dataset.mode === modeKey ? obEl.querySelector(".ob-tbl tbody") : null;
      if (!tbody || tbody.children.length !== rowsN) {
        obEl.dataset.mode = modeKey;
        obEl.innerHTML = '<div class="ob-wrap"><table class="ob-tbl"><thead><tr><th>Size</th><th>Bid</th><th>Ask</th><th>Size</th></tr></thead><tbody>' +
          '<tr><td class="ob-bsz"></td><td class="ob-bid"></td><td class="ob-ask"></td><td class="ob-asz"></td></tr>'.repeat(rowsN) +
          '</tbody></table></div>';
        tbody = obEl.querySelector(".ob-tbl tbody");
      }
      const flCell = (td, cls) => { td.classList.remove(cls); void td.offsetWidth; td.classList.add(cls); };
      for (let i = 0; i < rowsN; i++) {
        const tr = tbody.children[i];
        const tds = tr.children;
        const b = bids[i], a = asks[i];
        const bsTxt = b ? fmtSz(b[1]) : "", bpTxt = b ? fmtPx(b[0], dec) : "";
        const apTxt = a ? fmtPx(a[0], dec) : "", asTxt = a ? fmtSz(a[1]) : "";
        if (tds[0].textContent !== bsTxt) { const had = !!tds[0].textContent; tds[0].textContent = bsTxt; if (had && bsTxt) flCell(tds[0], "ob-fl-b"); }
        if (tds[1].textContent !== bpTxt) tds[1].textContent = bpTxt;
        if (tds[2].textContent !== apTxt) tds[2].textContent = apTxt;
        if (tds[3].textContent !== asTxt) { const had = !!tds[3].textContent; tds[3].textContent = asTxt; if (had && asTxt) flCell(tds[3], "ob-fl-a"); }
        const bp = b ? Math.min(100, (bCum[i] / maxCum) * 100).toFixed(1) : 0;
        const ap = a ? Math.min(100, (aCum[i] / maxCum) * 100).toFixed(1) : 0;
        tds[1].style.backgroundImage = bp > 0 ? "linear-gradient(90deg,rgba(16,120,52,0.42),rgba(16,120,52,0.42))" : "";
        tds[1].style.backgroundSize = bp > 0 ? bp + "% 100%" : "";
        tds[2].style.backgroundImage = ap > 0 ? "linear-gradient(90deg,rgba(165,28,38,0.42),rgba(165,28,38,0.42))" : "";
        tds[2].style.backgroundSize = ap > 0 ? ap + "% 100%" : "";
      }
      return;
    }

    if (isInd) {
      const q = getQuote(sym);
      obHdr.innerHTML = '<span class="fc fc-indicative">INDICATIVE</span> Loading 11-level L2...';
      obEl.dataset.mode = "wait:" + sym;
      const topLine = q && num(q.b) && num(q.a)
        ? 'Top of book: Bid ' + fmtPx(q.b, dec) + ' / Ask ' + fmtPx(q.a, dec) + ' · subscribing to 11-level depth...'
        : 'Subscribing to 11-level L2 depth for ' + esc(sym.replace(/^IND:/, "")) + '...';
      obEl.innerHTML = '<div class="empty-state"><strong>Order Book</strong>' + topLine + '</div>';
      return;
    }

    // Real RTH equities/indices (SPY, SPX, etc.): honest L2 depth unavailable notice
    obHdr.textContent = "L2 depth not provided";
    obEl.dataset.mode = "rth:" + sym;
    obEl.innerHTML = '<div class="empty-state"><strong>Order Book · ' + esc(sym) + '</strong>L2 depth is not provided by the current feed</div>';
  }

  const LIVE_ROWS = 12;
  function ensureRows(el, n, cols, head) {
    if (el.dataset.fixed === "1") return;
    el.dataset.fixed = "1";
    let rows = "";
    for (let i = 0; i < n; i++) rows += "<tr>" + cols.map(c => '<td class="' + c + '">—</td>').join("") + "</tr>";
    el.innerHTML = '<table class="t fixedrows"><thead><tr>' + head + "</tr></thead><tbody>" + rows + "</tbody></table>";
  }
  function pushLiveRow(row) {
    state.liveRows.unshift(row);
    if (state.liveRows.length > LIVE_ROWS) state.liveRows.length = LIVE_ROWS;
  }
  // Trades, Live: solid green/red row fills with Time / Sym / Price / Value ($)
  function renderLiveTrades() {
    const el = $("tradesLive");
    if (!el) return;
    if (!state.liveRows.length) {
      if (el.dataset.fixed !== "empty") { el.dataset.fixed = "empty"; el.innerHTML = '<div class="empty-state">Awaiting live stream ticks...</div>'; }
      return;
    }
    if (el.dataset.fixed === "empty") el.dataset.fixed = "";
    ensureRows(el, LIVE_ROWS, ["l mut", "l w", "px-c", ""], '<th class="l">Time</th><th class="l">Stock</th><th>Price</th><th>Value</th>');
    const fmtTradeVal = v => {
      if (!num(v) || v <= 0) return "—";
      if (v >= 1e6) return "$" + (v / 1e6).toFixed(1).replace(/\.0$/, "") + "M";
      if (v >= 1e3) { const k = v / 1e3; return "$" + (k >= 100 ? Math.round(k) : k.toFixed(1).replace(/\.0$/, "")) + "K"; }
      return "$" + Math.round(v).toLocaleString("en-US");
    };
    const trs = el.querySelectorAll("tbody tr");
    for (let i = 0; i < LIVE_ROWS; i++) {
      const tr = trs[i], r = state.liveRows[i];
      if (!tr) continue;
      const tds = tr.children;
      if (!r) { if (tr.dataset.k) { tr.dataset.k = ""; tr.className = ""; for (const td of tds) td.textContent = "—"; } continue; }
      const usdVal = num(r.usd) && r.usd > 0 ? r.usd : (num(r.sz) && r.sz > 0 ? r.p * r.sz : 0);
      const key = r.sym + "|" + r.t + "|" + r.p + "|" + usdVal + "|" + (r.side || r.dir);
      if (tr.dataset.k === key) continue;
      tr.dataset.k = key;
      const d = decFor(r.sym);
      const isWhale = usdVal >= 25000;
      const isBuy = r.side === "B" || (!r.side && r.dir > 0);
      const isSell = r.side === "S" || (!r.side && r.dir < 0);
      const arrow = r.dir > 0 ? "↑" : (r.dir < 0 ? "↓" : (r.side === "B" ? "↑" : (r.side === "S" ? "↓" : "")));
      const arrCls = isWhale ? "tr-arr-a" : (isBuy ? "tr-arr-g" : (isSell ? "tr-arr-r" : ""));
      tr.className = isWhale ? "tl-whale" : (isBuy ? "tl-buy" : (isSell ? "tl-sell" : ""));
      tds[0].textContent = fmtTime(r.t);
      tds[1].textContent = r.sym.replace(/^IND:/, "").toUpperCase();
      tds[2].innerHTML = esc(fmtPx(r.p, d)) + (arrow ? ' <span class="' + arrCls + '">' + arrow + "</span>" : "");
      tds[3].textContent = fmtTradeVal(usdVal);
    }
  }

  const TOP_ROWS = 10;
  function renderTopTrades() {
    const el = $("tradesTop");
    if (!el) return;
    const cell = el.closest(".cell");
    const hd = cell && cell.querySelector("h2 small");
    if (hd) {
      if (!hd.querySelector("select")) {
        hd.innerHTML = 'whale ≥ <select id="bigMin" aria-label="Minimum trade value"><option value="5000">$5K</option><option value="10000">$10K</option><option value="25000">$25K</option><option value="50000">$50K</option><option value="100000">$100K</option><option value="250000">$250K</option></select>';
        const sel = hd.querySelector("select");
        sel.value = String(state.bigMin);
        sel.addEventListener("change", () => { state.bigMin = +sel.value || 10000; renderTopTrades(); });
      }
    }
    const rows = state.bigRows.filter(r => r.usd >= state.bigMin).sort((x, y) => y.usd - x.usd).slice(0, TOP_ROWS);
    if (!rows.length) {
      const msg = state.bigRows.length
        ? "No prints ≥ $" + (state.bigMin / 1000) + "K yet this session"
        : "Awaiting sized prints from the live stream...";
      if (el.dataset.fixed !== "empty") { el.dataset.fixed = "empty"; el.innerHTML = '<div class="empty-state"></div>'; }
      const d = el.querySelector(".empty-state");
      if (d && d.textContent !== msg) d.textContent = msg;
      return;
    }
    if (el.dataset.fixed === "empty") el.dataset.fixed = "";
    ensureRows(el, TOP_ROWS, ["l mut", "l w", "px-c", ""], '<th class="l">Time</th><th class="l">Sym</th><th>Price</th><th>Value ($)</th>');
    const trs = el.querySelectorAll("tbody tr");
    for (let i = 0; i < TOP_ROWS; i++) {
      const tr = trs[i], r = rows[i];
      if (!tr) continue;
      const tds = tr.children;
      if (!r) { if (tr.dataset.k) { tr.dataset.k = ""; tr.className = ""; for (const td of tds) td.textContent = "—"; } continue; }
      const key = r.sym + "|" + r.t + "|" + r.usd;
      if (tr.dataset.k === key) continue;
      tr.dataset.k = key;
      const isBuy = r.side === "B";
      const isSell = r.side === "S";
      tr.className = (isBuy ? "tr-buy" : (isSell ? "tr-sell" : "")) + " tr-fl-top";
      tds[0].textContent = fmtTime(r.t);
      tds[1].textContent = r.sym.replace(/^IND:/, "");
      tds[2].textContent = fmtPx(r.p, decFor(r.sym));
      tds[3].textContent = fmtUsd(r.usd);
    }
  }

  function renderVolumeProfile(pr, dec) {
    const canvas = $("vapChart");
    if (!canvas) return;
    const par = canvas.parentElement;
    const w = Math.max(200, par.clientWidth);
    const h = Math.max(60, par.clientHeight);
    const dpr = global.devicePixelRatio || 1;
    canvas.width = w * dpr; canvas.height = h * dpr;
    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = "#000"; ctx.fillRect(0, 0, w, h);
    $("vapTitle").innerHTML = 'Volume at Price · ' + esc(pr.day.slice(5)) + (pr.rth ? " RTH" : "") +
      ' <span class="fc fc-partial" title="One trading venue, not consolidated volume">PARTIAL VENUE VOLUME</span>' +
      ' <small class="mut">as of ' + esc(etStamp(pr.asOf)) + '</small>' +
      ' <small><b style="color:#ff4a3d">POC ' + fmtPx(pr.pocPx, dec) + '</b> · <b style="color:#49c8f5">VWAP ' + fmtPx(pr.vwap, dec) + '</b> · <b style="color:#ffa028">VA ' + fmtPx(pr.val, dec) + '–' + fmtPx(pr.vah, dec) + '</b></small>';
    const padL = 8, padR = 62, padT = 6, padB = 16;
    const pw = w - padL - padR, ph = h - padT - padB;
    const maxT = Math.max(...pr.bins) || 1;
    const xOf = px => padL + ((px - pr.lo) / ((pr.hi - pr.lo) || 1)) * pw;
    // 70% value area shading
    ctx.fillStyle = "rgba(255, 160, 40, 0.10)";
    ctx.fillRect(xOf(pr.val), padT, Math.max(1, xOf(pr.vah) - xOf(pr.val)), ph);
    const bw = pw / pr.N;
    for (let i = 0; i < pr.N; i++) {
      const x = padL + i * bw + 1, wBar = Math.max(2, bw - 3);
      const hUp = (pr.up[i] / maxT) * ph, hDn = (pr.dn[i] / maxT) * ph;
      if (i === pr.poc) {
        ctx.fillStyle = "#e8202e";
        ctx.fillRect(x, padT + ph - (hUp + hDn), wBar, hUp + hDn);
      } else {
        ctx.fillStyle = "#ffe93b";
        ctx.fillRect(x, padT + ph - hUp, wBar, hUp);
        ctx.fillStyle = "#3f8cff";
        ctx.fillRect(x, padT + ph - hUp - hDn, wBar, hDn);
      }
    }
    const q = getQuote(state.sym);
    const last = q && num(q.last) ? q.last : null;
    const marks = [
      { px: pr.pocPx, col: "#ff4a3d", lbl: "POC " + fmtPx(pr.pocPx, dec) },
      { px: pr.vwap, col: "#49c8f5", lbl: "VWAP " + fmtPx(pr.vwap, dec) },
    ];
    if (last) marks.push({ px: last, col: "#ffffff", lbl: "now " + fmtPx(last, dec) });
    ctx.font = "9.5px IBM Plex Mono, monospace";
    marks.forEach((mk, i) => {
      if (mk.px < pr.lo - pr.w || mk.px > pr.hi + pr.w) return;
      const x = Math.round(xOf(mk.px)) + 0.5;
      ctx.strokeStyle = mk.col; ctx.setLineDash(i === 2 ? [] : [3, 3]);
      ctx.beginPath(); ctx.moveTo(x, padT); ctx.lineTo(x, padT + ph); ctx.stroke();
      ctx.setLineDash([]);
    });
    ctx.fillStyle = "rgba(0,0,0,0.82)";
    ctx.fillRect(0, padT + ph + 1, w, h - padT - ph - 1);
    // Price axis along the bottom of the plot
    ctx.fillStyle = "#d5dbe0";
    ctx.font = "9.5px IBM Plex Mono, monospace";
    for (let t = 0; t < 4; t++) {
      const f = t / 3;
      ctx.textAlign = t === 0 ? "left" : (t === 3 ? "right" : "center");
      const tx = padL + pw * f;
      const tw = ctx.measureText(fmtPx(pr.lo + (pr.hi - pr.lo) * f, dec)).width;
      const bx = t === 0 ? tx : (t === 3 ? tx - tw : tx - tw / 2);
      ctx.fillStyle = "rgba(0,0,0,0.7)";
      ctx.fillRect(bx - 2, padT + 1, tw + 4, 12);
      ctx.fillStyle = "#d5dbe0";
      ctx.fillText(fmtPx(pr.lo + (pr.hi - pr.lo) * f, dec), tx, padT + 11);
    }
  }
  function renderVapHistogram(bars, dec) {
    const canvas = $("vapChart");
    if (!canvas) return;
    const rect = canvas.parentElement.getBoundingClientRect();
    const w = Math.max(200, Math.floor(rect.width));
    const h = Math.max(60, Math.floor(rect.height));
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

    const padL = 12, padR = 46, padT = 14, padB = 28;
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
    // Crisp "now" price marker line
    const qNow = getQuote(state.sym);
    if (qNow && num(qNow.last) && qNow.last >= lo && qNow.last <= hi) {
      const nx = padL + ((qNow.last - lo) / span) * pw;
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 1.25;
      ctx.setLineDash([3, 2]);
      ctx.beginPath(); ctx.moveTo(nx, padT); ctx.lineTo(nx, padT + ph); ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = "#ffe93b";
      ctx.font = "bold 9.5px IBM Plex Mono, monospace";
      ctx.textAlign = nx > w - padR - 28 ? "right" : "left";
      ctx.fillText("now", nx + (nx > w - padR - 28 ? -3 : 3), padT + 9);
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


  // ---- Right Tab 4: Strategy Replay (client-side, real historical bars, simulated) ----
  const rp = { result: null, key: "" };

  function rpBars(sym, src) {
    if (src === "5m") {
      const pv = pvBars(sym);
      if (pv.length) return { bars: pv.map(b => ({ t: b[0], o: b[1], h: b[2], l: b[3], c: b[4], lbl: etDay(b[0]).slice(5) + " " + fmtHm(b[0]) })), kind: "5m", partial: true };
      const series = state.seriesCache[sym];
      const i = series && Array.isArray(series.i) ? series.i : [];
      if (i.length) return { bars: i.map(b => { const t = b[0] > 1e12 ? b[0] / 1000 : b[0]; return { t, o: b[1], h: b[2], l: b[3], c: b[4], lbl: etDay(t).slice(5) + " " + fmtHm(t) }; }), kind: "5m", partial: false };
      return { bars: [], kind: "5m", partial: false };
    }
    const series = state.seriesCache[sym];
    const d = series && Array.isArray(series.d) ? series.d : [];
    return { bars: d.slice(-252).map(b => ({ t: b[0], o: b[1], h: b[2], l: b[3], c: b[4], lbl: String(b[0]) })), kind: "daily", partial: false };
  }

  function smaAt(c, n, i) { if (i + 1 < n) return null; let s = 0; for (let k = i - n + 1; k <= i; k++) s += c[k]; return s / n; }
  function rsiSeries(c, n) {
    const out = new Array(c.length).fill(null);
    if (c.length <= n) return out;
    let g = 0, l = 0;
    for (let i = 1; i <= n; i++) { const d = c[i] - c[i - 1]; if (d > 0) g += d; else l -= d; }
    g /= n; l /= n;
    out[n] = l === 0 ? 100 : 100 - 100 / (1 + g / l);
    for (let i = n + 1; i < c.length; i++) {
      const d = c[i] - c[i - 1];
      g = (g * (n - 1) + Math.max(0, d)) / n;
      l = (l * (n - 1) + Math.max(0, -d)) / n;
      out[i] = l === 0 ? 100 : 100 - 100 / (1 + g / l);
    }
    return out;
  }

  // Signals computed on bar i close; fills at bar i+1 open, so no look-ahead.
  function runStrategy(bars, cfg) {
    const c = bars.map(b => b.c);
    const n = bars.length;
    const cost = (cfg.feeBps + cfg.slipBps) / 10000;
    const want = new Array(n).fill(null); // desired position after close of i
    let warm = 0;
    if (cfg.rule === "sma") {
      if (cfg.fast >= cfg.slow) return { bad: "Fast length must be shorter than slow length" };
      warm = cfg.slow;
      for (let i = 0; i < n; i++) {
        const f = smaAt(c, cfg.fast, i), s = smaAt(c, cfg.slow, i);
        want[i] = f == null || s == null ? 0 : (f > s ? 1 : 0);
      }
    } else if (cfg.rule === "rsi") {
      warm = cfg.rsiLen + 1;
      const r = rsiSeries(c, cfg.rsiLen);
      let pos = 0;
      for (let i = 0; i < n; i++) {
        if (r[i] != null) {
          if (!pos && r[i] < cfg.rsiLo) pos = 1;
          else if (pos && r[i] > cfg.rsiHi) pos = 0;
        }
        want[i] = pos;
      }
    } else {
      warm = Math.max(cfg.brkN, cfg.brkX) + 1;
      let pos = 0;
      for (let i = 0; i < n; i++) {
        if (i >= cfg.brkN && i >= cfg.brkX) {
          let hh = -Infinity, ll = Infinity;
          for (let k = i - cfg.brkN; k < i; k++) hh = Math.max(hh, bars[k].h);
          for (let k = i - cfg.brkX; k < i; k++) ll = Math.min(ll, bars[k].l);
          if (!pos && c[i] > hh) pos = 1;
          else if (pos && c[i] < ll) pos = 0;
        }
        want[i] = pos;
      }
    }
    if (n < warm + 10) return { insufficient: true, need: warm + 10, have: n };
    const start = warm; // first bar where signals are valid
    let cash = cfg.cash, units = 0, pos = 0, fees = 0, entry = null;
    const eq = [], trades = [];
    // Buy-and-hold over the same window, same costs
    const bhUnits = (cfg.cash * (1 - cost)) / bars[start].o;
    const bhFees = cfg.cash * cost;
    const bh = [];
    for (let i = start; i < n; i++) {
      if (i > start) {
        const target = want[i - 1];
        const px = bars[i].o;
        if (target === 1 && !pos) {
          const fee = cash * cost;
          units = (cash - fee) / px; fees += fee; cash = 0; pos = 1;
          entry = { i, px, t: bars[i].lbl, fee };
        } else if (target === 0 && pos) {
          const gross = units * px, fee = gross * cost;
          fees += fee; cash = gross - fee;
          trades.push({ inT: entry.t, inPx: entry.px, outT: bars[i].lbl, outPx: px, ret: (cash / (entry.units0 || 1) - 1) * 100, pnl: cash - entry.cost0, fees: entry.fee + fee, open: false });
          units = 0; pos = 0; entry = null;
        }
        if (entry && !entry.units0) { entry.units0 = units * px + entry.fee; entry.cost0 = entry.units0; }
      }
      eq.push(cash + units * c[i]);
      bh.push(bhUnits * c[i]);
    }
    if (pos && entry) {
      const px = c[n - 1], gross = units * px, fee = gross * cost;
      const net = gross - fee;
      trades.push({ inT: entry.t, inPx: entry.px, outT: bars[n - 1].lbl + " (open)", outPx: px, ret: (net / entry.cost0 - 1) * 100, pnl: net - entry.cost0, fees: entry.fee + fee, open: true });
      eq[eq.length - 1] = net;
    }
    const bhExitFee = bh[bh.length - 1] * cost;
    bh[bh.length - 1] -= bhExitFee;
    const mdd = arr => { let pk = -Infinity, m = 0; for (const v of arr) { if (v > pk) pk = v; const d = pk > 0 ? (v / pk - 1) * 100 : 0; if (d < m) m = d; } return m; };
    const closed = trades;
    const wins = closed.filter(t => t.pnl > 0).length;
    return {
      eq, bh, trades, fees: fees + (pos ? 0 : 0),
      ret: (eq[eq.length - 1] / cfg.cash - 1) * 100,
      bhRet: (bh[bh.length - 1] / cfg.cash - 1) * 100,
      mdd: mdd(eq), bhMdd: mdd(bh),
      winRate: closed.length ? (wins / closed.length) * 100 : null,
      n: closed.length,
      bhFees: bhFees + bhExitFee,
      startLbl: bars[start].lbl, endLbl: bars[n - 1].lbl, bars: n - start,
    };
  }

  function rpCfg() {
    const v = (id, d) => { const x = parseFloat($(id).value); return isFinite(x) ? x : d; };
    return {
      rule: $("rpRule").value, src: $("rpSrc").value,
      fast: Math.max(2, Math.round(v("rpFast", 10))), slow: Math.max(3, Math.round(v("rpSlow", 30))),
      rsiLen: Math.max(2, Math.round(v("rpRsiLen", 14))), rsiLo: v("rpRsiLo", 30), rsiHi: v("rpRsiHi", 55),
      brkN: Math.max(2, Math.round(v("rpBrkN", 20))), brkX: Math.max(2, Math.round(v("rpBrkX", 10))),
      feeBps: Math.max(0, v("rpFee", 1)), slipBps: Math.max(0, v("rpSlip", 2)), cash: Math.max(100, v("rpCash", 10000)),
    };
  }

  function renderReplay() {
    const sym = state.sym;
    $("rpSym").textContent = sym.replace(/^IND:/, "");
    document.querySelectorAll("#rpForm .rp-p").forEach(l => { l.hidden = l.dataset.for !== $("rpRule").value; });
    const cfg = rpCfg();
    const src = rpBars(sym, cfg.src);
    const cards = $("repCards"), log = $("rpLog"), canvas = $("repChart");
    const feed = $("rpFeed");
    const lastReplayBar = src.bars[src.bars.length - 1];
    let replayAsOf = lastReplayBar ? asOfPT(lastReplayBar.t) : "awaiting data";
    if (lastReplayBar && typeof lastReplayBar.t === "string") {
      // Daily bars have dates only; use a recorded intraday timestamp from that same day when present.
      const series = state.seriesCache[sym] || {};
      const intra = Array.isArray(series.i) ? series.i : [];
      for (let j = intra.length - 1; j >= 0; j--) {
        const t = intra[j][0];
        const ms = t > 1e12 ? t : t * 1000;
        const day = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date(ms));
        if (day === lastReplayBar.t) { replayAsOf = asOfPT(t); break; }
        if (day < lastReplayBar.t) break;
      }
    }
    feed.textContent = lastReplayBar && src.kind === "5m" && src.partial ? "PARTIAL VENUE · " + replayAsOf : replayAsOf;
    feed.className = "fc fc-asof";
    const clear = msg => {
      cards.innerHTML = '<div class="rep-card rp-empty" style="grid-column:1/-1"><small>Status</small><b>' + esc(msg) + "</b></div>";
      log.innerHTML = "";
      $("rpSpan").textContent = src.bars.length ? (src.bars.length + " bars") : "";
      const ctx = canvas.getContext("2d");
      const rect = canvas.parentElement.getBoundingClientRect();
      canvas.width = Math.max(240, rect.width); canvas.height = Math.max(120, rect.height);
      ctx.fillStyle = "#000"; ctx.fillRect(0, 0, canvas.width, canvas.height);
      rp.result = null;
    };
    if (sym.startsWith("IND:")) { clear("Insufficient real bars for replay"); renderReplayStats(); return; }
    const res = runStrategy(src.bars, cfg);
    if (!src.bars.length || res.insufficient) {
      clear("Insufficient real bars for replay" + (src.bars.length ? " (" + res.have + " " + src.kind + " bars, need " + res.need + ")" : " (no " + src.kind + " bars for " + sym + ")"));
      renderReplayStats();
      return;
    }
    if (res.bad) { clear(res.bad); renderReplayStats(); return; }
    rp.result = res;
    $("rpSpan").textContent = res.bars + " " + src.kind + " bars · " + res.startLbl + " → " + res.endLbl;
    const cls = v => (v > 0 ? "up" : v < 0 ? "dn" : "");
    const delta = res.ret - res.bhRet;
    cards.innerHTML =
      '<div class="rep-card"><small>Strategy Return</small><b class="' + cls(res.ret) + '">' + fmtSigned(res.ret, 2, "%") + "</b></div>" +
      '<div class="rep-card"><small>Buy &amp; Hold Return</small><b class="' + cls(res.bhRet) + '">' + fmtSigned(res.bhRet, 2, "%") + "</b></div>" +
      '<div class="rep-card"><small>Net vs B&amp;H</small><b class="' + cls(delta) + '">' + fmtSigned(delta, 2, " pts") + "</b></div>" +
      '<div class="rep-card"><small>Strategy Max DD</small><b class="dn">' + fmtSigned(res.mdd, 2, "%") + "</b></div>" +
      '<div class="rep-card"><small>B&amp;H Max DD</small><b class="dn">' + fmtSigned(res.bhMdd, 2, "%") + "</b></div>" +
      '<div class="rep-card"><small>Win Rate</small><b>' + (res.winRate == null ? "—" : fmtPx(res.winRate, 1) + "%") + "</b></div>" +
      '<div class="rep-card"><small>Trades</small><b>' + res.n + "</b></div>" +
      '<div class="rep-card"><small>Costs Paid (fees+slip)</small><b>$' + fmtPx(res.fees, 2) + "</b></div>";
    log.innerHTML = res.trades.length
      ? '<table class="t"><thead><tr><th class="l">#</th><th class="l">Entry</th><th>Entry Px</th><th class="l">Exit</th><th>Exit Px</th><th>Return</th><th>P/L $</th></tr></thead><tbody>' +
        res.trades.slice(-40).map((t, i) => '<tr><td class="l mut">' + (i + 1) + '</td><td class="l">' + esc(t.inT) + "</td><td>" + fmtPx(t.inPx, decFor(sym)) + '</td><td class="l">' + esc(t.outT) + "</td><td>" + fmtPx(t.outPx, decFor(sym)) + '</td><td class="' + cls(t.ret) + '">' + fmtSigned(t.ret, 2, "%") + '</td><td class="' + cls(t.pnl) + '">' + fmtSigned(t.pnl, 2) + "</td></tr>").join("") +
        "</tbody></table>"
      : '<div class="empty-state" style="height:auto;padding:8px">No rule entries in this window</div>';
    drawReplayChart(res, sym, cfg);
    renderReplayStats();
  }

  function drawReplayChart(res, sym, cfg) {
    const canvas = $("repChart");
    const rect = canvas.parentElement.getBoundingClientRect();
    const w = Math.max(240, Math.floor(rect.width)), h = Math.max(140, Math.floor(rect.height));
    const dpr = global.devicePixelRatio || 1;
    canvas.width = w * dpr; canvas.height = h * dpr;
    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = "#000"; ctx.fillRect(0, 0, w, h);
    const padL = 10, padR = 64, padT = 20, padB = 20;
    const pw = w - padL - padR, ph = h - padT - padB;
    const all = res.eq.concat(res.bh, [cfg.cash]);
    let hi = Math.max(...all), lo = Math.min(...all);
    const sp = (hi - lo) || 1; hi += sp * 0.06; lo -= sp * 0.06;
    const n = res.eq.length;
    const xOf = i => padL + (i / Math.max(1, n - 1)) * pw;
    const yOf = v => padT + (1 - (v - lo) / (hi - lo)) * ph;
    ctx.strokeStyle = "#23292f"; ctx.fillStyle = "#c5ced6"; ctx.font = "10px IBM Plex Mono, monospace"; ctx.textAlign = "left";
    for (let g = 0; g <= 3; g++) {
      const v = lo + ((hi - lo) * g) / 3, y = Math.round(yOf(v)) + 0.5;
      ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(w - padR, y); ctx.stroke();
      ctx.fillText("$" + Math.round(v).toLocaleString("en-US"), w - padR + 4, y + 3);
    }
    const line = (arr, col, wid) => {
      ctx.beginPath(); arr.forEach((v, i) => { const x = xOf(i), y = yOf(v); if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y); });
      ctx.strokeStyle = col; ctx.lineWidth = wid; ctx.stroke();
    };
    line(res.bh, "#8f9aa6", 1.3);
    line(res.eq, "#ffa028", 1.8);
    ctx.font = "10.5px Verdana, sans-serif";
    ctx.fillStyle = "#ffa028"; ctx.fillText("— Strategy", padL, 12);
    ctx.fillStyle = "#8f9aa6"; ctx.fillText("— Buy & Hold", padL + 70, 12);
    ctx.fillStyle = "#c5ced6"; ctx.fillText(sym + " · historical replay, fees " + cfg.feeBps + " bps + slippage " + cfg.slipBps + " bps per side", padL + 150, 12);
    ctx.fillStyle = "#b8c4d8"; ctx.font = "10px IBM Plex Mono, monospace";
    ctx.textAlign = "left"; ctx.fillText(res.startLbl, padL, h - 6);
    ctx.textAlign = "right"; ctx.fillText(res.endLbl, padL + pw, h - 6);
  }

  // Existing 1Y historical stats, kept under a collapsed section
  function renderReplayStats() {
    const host = $("rpStats");
    if (!host) return;
    const series = state.seriesCache[state.sym];
    const daily = series && Array.isArray(series.d) ? series.d : [];
    if (!daily.length) { host.innerHTML = '<div class="rep-card"><small>Status</small><b>No daily bar history for ' + esc(state.sym) + "</b></div>"; return; }
    const sl = daily.slice(-252);
    let peak = -Infinity, maxDd = 0, upDays = 0;
    const rets = [];
    for (let i = 0; i < sl.length; i++) {
      const c = sl[i][4];
      if (c > peak) peak = c;
      const dd = peak > 0 ? ((c - peak) / peak) * 100 : 0;
      if (dd < maxDd) maxDd = dd;
      if (i > 0 && sl[i - 1][4] > 0) { const r = (c / sl[i - 1][4] - 1) * 100; rets.push(r); if (r > 0) upDays++; }
    }
    host.innerHTML =
      '<div class="rep-card"><small>1Y Max Drawdown</small><b class="dn">' + fmtSigned(maxDd, 2, "%") + "</b></div>" +
      '<div class="rep-card"><small>Up Days (' + rets.length + 'd)</small><b>' + fmtPx((upDays / Math.max(1, rets.length)) * 100, 1) + "%</b></div>" +
      '<div class="rep-card"><small>Daily Bars</small><b>' + sl.length + "</b></div>";
  }

  // ---- Right Tab 5: News & Filings ----
  const PT_DAY_FMT = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Los_Angeles",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const PT_TIME_FMT = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Los_Angeles",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  });
  const PT_DATE_FMT = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Los_Angeles",
    month: "short",
    day: "numeric",
  });

  function fmtNewsTimePT(iso) {
    const ms = Date.parse(iso || "");
    if (!Number.isFinite(ms)) return "—";
    const d = new Date(ms);
    const tStr = PT_TIME_FMT.format(d).toLowerCase();
    const todayKey = PT_DAY_FMT.format(new Date());
    const itemKey = PT_DAY_FMT.format(d);
    if (itemKey === todayKey) return tStr;
    return PT_DATE_FMT.format(d) + " " + tStr;
  }

  function orderNewsItems(rawItems) {
    const list = Array.isArray(rawItems) ? rawItems : [];
    const pinned = [];
    const regular = [];
    for (const it of list) {
      if (it && it.pinned) pinned.push(it);
      else if (it) regular.push(it);
    }
    return pinned.concat(regular);
  }

  function renderNewsTab() {
    const nSt = REG.newsroom.status();
    const snap = REG.newsroom.snapshot();
    const sSt = REG.secFilings.status();
    const ordered = orderNewsItems(snap && snap.items);
    const syncText = nSt.updatedAt ? ("Sync " + fmtNewsTimePT(nSt.updatedAt) + " PT") : nSt.label;

    let listHtml = "";
    if (!ordered.length) {
      listHtml = '<p class="news-empty">' + esc(nSt.label) + '.</p>';
    } else {
      listHtml = '<div class="news-list">' + ordered.map(it => {
        const tsLabel = fmtNewsTimePT(it.ts);
        const pinHtml = it.pinned ? '<span class="news-pin" title="Pinned macro headline">&#9650; PIN</span>' : '';
        const tagsHtml = (it.tags && it.tags.length)
          ? '<span class="news-tags">' + it.tags.map(t => '<span class="news-tag nt-' + esc(t.toLowerCase()) + '">' + esc(t) + '</span>').join('') + '</span>'
          : '';
        return '<div class="news-row' + (it.pinned ? ' is-pinned' : '') + '">' +
          '<span class="news-ts">' + esc(tsLabel) + '</span>' +
          '<div class="news-body">' + pinHtml + '<span class="news-txt">' + esc(it.text) + '</span>' + tagsHtml + '</div>' +
          '</div>';
      }).join('') + '</div>';
    }

    $("newsSlots").innerHTML =
      '<div class="news-slot news-wire">' +
        '<h3>' +
          '<span class="nw-title">Wire 1 <small class="nw-meta">' + esc(ordered.length ? (ordered.length + " items · " + syncText) : syncText) + '</small></span>' +
          '<span class="fc ' + esc(nSt.badgeCls || "fc-delayed") + '">' + esc(nSt.badge || "awaiting live feed") + '</span>' +
        '</h3>' +
        listHtml +
      '</div>' +
      '<div class="news-slot news-filings"><h3><span>Corporate Filings &amp; Insider Reports</span><span class="fc fc-official">' + esc(REG.secFilings.badgeLabel) + '</span></h3>' +
      '<p>' + esc(sSt.label) + '.</p></div>';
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


  // ---- Analyst Desk (deterministic adapter, real on-screen numbers only) ----
  function analystContext() {
    const sym = state.sym;
    const q = getQuote(sym);
    const snap = REG.snapshotJson.snapshot();
    const base = snap.quotes[sym] || {};
    const dec = decFor(sym);
    const series = state.seriesCache[sym];
    const pv = pvBars(sym);
    const intra = pv.length ? latestSession(pv) : (series && Array.isArray(series.i) ? series.i : []);
    const daily = series && Array.isArray(series.d) ? series.d : [];
    const src = intra.length ? intra : daily;
    const st = src.length ? calcWindowStats(src, pv.length ? intra.length : (intra.length ? 78 : 5)) : null;
    const prof = profileFor(sym);
    const vix = getQuote("VIX");
    const syms = [...new Set([...GROUPS.stocks, ...GROUPS.indices, ...GROUPS.crypto])];
    let adv = 0, decn = 0;
    syms.forEach(s => { const x = getQuote(s); if (x && num(x.d1)) { if (x.d1 > 0) adv++; else if (x.d1 < 0) decn++; } });
    const fc = quoteFeed(state.sym, q);
    const hasFeed = !!q;
    return {
      sym: sym.replace(/^IND:/, ""), dec,
      last: q && num(q.last) ? q.last : null,
      prev: q && num(q.prev) ? q.prev : null,
      d1: q && num(q.d1) ? q.d1 : null,
      w1: num(base.w1) ? base.w1 : null,
      m3: num(base.m3) ? base.m3 : null,
      hi52: q && num(q.hi52) ? q.hi52 : null,
      lo52: q && num(q.lo52) ? q.lo52 : null,
      ma50: q && num(q.ma50) ? q.ma50 : null,
      vwap: prof ? prof.vwap : (st ? st.vwap : null),
      vwapLabel: prof ? "partial-venue VWAP" : (st && st.hasVol ? "VWAP" : "average price"),
      poc: prof ? prof.pocPx : null,
      pocLabel: prof ? "PARTIAL VENUE VOLUME" : "",
      range: st ? st.range : null,
      std: st ? st.std : null,
      bars: st ? st.bars : 0,
      vix: vix && num(vix.last) ? vix.last : null,
      vixD1: vix && num(vix.d1) ? vix.d1 : null,
      adv, dec_: decn,
      breadthPct: adv + decn > 0 ? (adv / (adv + decn)) * 100 : null,
      feedBadge: hasFeed ? fc.badge : (snap.loaded ? "NO SNAPSHOT" : "OFFLINE"),
      feedCls: hasFeed ? fc.cls : "fc-asof",
      asOf: q ? fmtTime(q.ts) + " PT" : "",
      partialVol: !!prof,
    };
  }
  function analystCardsHtml(res) {
    const card = (title, cls, items) => '<div class="an-card ' + cls + '"><h3>' + title + '</h3><ul>' + items.map(x => "<li>" + esc(x) + "</li>").join("") + "</ul></div>";
    return card("BULL", "an-bull", res.bull) + card("BEAR", "an-bear", res.bear) + card("RISK", "an-risk", res.risk);
  }
  function renderAnalyst() {
    const ctx = analystContext();
    const res = REG.analyst.analyze(ctx);
    if ($("anSym")) {
      $("anSym").textContent = ctx.sym;
      $("anFeed").textContent = ctx.feedBadge;
      $("anFeed").className = "fc " + ctx.feedCls;
      $("anAsOf").textContent = ctx.asOf ? "as of " + ctx.asOf : "";
      $("anTilt").textContent = res.tilt;
      $("anCards").innerHTML = analystCardsHtml(res);
    }
  }
  function renderAnalystStrip() {
    const el = $("anStrip");
    if (!el) return;
    if (state.rightTab !== "summary") return;
    const ctx = analystContext();
    const res = REG.analyst.analyze(ctx);
    el.innerHTML = '<div class="an-strip-h"><b>Analyst Desk · ' + esc(ctx.sym) + '</b> <span class="fc fc-delayed">RULE-BASED · $0</span> <span class="an-tilt">' + esc(res.tilt) + '</span> <button type="button" data-go-analyst>7) Analyst</button></div>' +
      '<div class="an-grid">' + analystCardsHtml(res) + "</div>";
  }

  // ---- Bottom Chrome: Tape, Alert Strip, Headlines Strip ----
  function renderTape() {
    const items = TAPE_SYMS.map(sym => {
      const q = getQuote(sym);
      if (!q) return "";
      const c = num(q.d1) ? (q.d1 > 0 ? "up" : q.d1 < 0 ? "dn" : "mut") : "mut";
      const rthTag = sym === "VIX" ? '<span class="tape-rth" title="' + esc("RTH cash snapshot · " + asOfPT(q.ts)) + '">RTH</span>' : '';
      return '<button data-sym="' + esc(sym) + '"' + (sym === "VIX" ? ' title="' + esc("VIX — RTH cash snapshot · " + asOfPT(q.ts) + " (not streamed live)") + '"' : '') + '>' + esc(sym) + ' ' + fmtPx(q.last, decFor(sym)) +
        '<span class="' + c + '">' + fmtSigned(q.d1, 2, "%") + '</span>' + rthTag + '</button>';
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
    const snap = REG.newsroom.snapshot();
    const ordered = orderNewsItems(snap && snap.items);
    const bar = $("newsBar");
    if (!bar) return;
    if (ordered.length) {
      const top = ordered.slice(0, 2);
      bar.innerHTML = top.map(it => {
        const tag = it.pinned ? "MACRO" : ((it.tags && it.tags[0]) || (st.delayed ? st.badge : "WIRE 1"));
        return '<div class="nb-row' + (it.pinned ? ' is-pinned' : '') + '">' +
          '<span>' + esc(fmtNewsTimePT(it.ts)) + '</span>' +
          '<span>' + esc(st.delayed ? st.badge : "WIRE 1") + '</span>' +
          '<span>' + esc(tag) + '</span>' +
          '<span>' + esc(it.text) + '</span>' +
          '</div>';
      }).join("");
    } else {
      bar.innerHTML =
        '<div class="nb-row"><span>WIRE 1</span><span>—</span><span>' + esc(st.badge || "awaiting live feed") + '</span><span>' + esc(st.label) + '</span></div>' +
        '<div class="nb-row"><span>SEC</span><span>—</span><span>FILINGS</span><span>' + esc(REG.secFilings.status().label) + '</span></div>';
    }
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
    else if (state.rightTab === "analyst") renderAnalyst();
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
    // Switch monitor tab if symbol lives in another group (stay on Watchlist when it holds the symbol)
    if (!(state.monTab === "watchlist" && state.watchlist.includes(sym))) for (const [g, list] of Object.entries(GROUPS)) {
      if (list.includes(sym) && state.monTab !== g) {
        state.monTab = g;
        document.querySelectorAll("#monTabs button").forEach(b => b.setAttribute("aria-selected", b.dataset.mon === g ? "true" : "false"));
        break;
      }
    }
    if (REG.indicativePerps.focus) REG.indicativePerps.focus(sym);
    renderQuoteHeaders();
    buildMonitorRows();
    if (sym.startsWith("IND:")) {
      await ensureIndSeries(sym, state.tf);
    } else if (!state.seriesCache[sym]) {
      const s = await REG.snapshotJson.loadSeries(sym);
      if (s) state.seriesCache[sym] = s;
    }
    await loadPartialBars(sym);
    if (state.sym !== sym) return;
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
    const wm = cmd.match(/^WATCH\s+(ADD|RM|REMOVE|DEL)\s+(.+)$/);
    if (wm) { if (wm[1] === "ADD") watchAdd(wm[2]); else watchRemove(wm[2]); return; }
    if (cmd === "WATCH" || cmd === "WATCHLIST") { setMonTab("watchlist"); return; }
    if (cmd === "97" || cmd === "ALERTS") { showToast("Alert threshold: >=0.25% live tick or >=1.5% session move"); return; }
    const tabMap = {
      "SUM": "summary", "SUMMARY": "summary", "VAP": "summary",
      "HEAT": "heatmap", "HEATMAP": "heatmap",
      "MOV": "movers", "MOVERS": "movers",
      "REPLAY": "replay", "HIST": "replay",
      "NEWS": "news", "SEC": "news",
      "CHECK": "check", "PANIC": "check", "MARKET": "check",
      "ANALYST": "analyst", "BULL": "analyst",
    };
    if (tabMap[cmd]) { switchRightTab(tabMap[cmd]); showToast("View: " + tabMap[cmd].toUpperCase()); return; }
    if (state.rowMap[cmd]) { selectSymbol(state.rowMap[cmd]); return; }
    const indHit = REG.indicativePerps.catalog.find(x => x.raw === cmd || x.key === cmd);
    if (indHit) { selectSymbol(indHit.key); return; }
    if (false) {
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
      if (btn) setMonTab(btn.dataset.mon);
    });
    $("monBody").addEventListener("click", e => {
      const rm = e.target.closest("button[data-rm]");
      if (rm) { watchRemove(rm.dataset.rm); return; }
      const tr = e.target.closest("tr[data-sym]");
      if (tr) selectSymbol(tr.dataset.sym);
    });
    $("wlBar").addEventListener("submit", e => {
      e.preventDefault();
      const inp = $("wlInput");
      if (inp.value.trim()) watchAdd(inp.value);
      inp.value = "";
    });
    $("wlCur").addEventListener("click", () => watchAdd(state.sym));
    $("rpForm").addEventListener("submit", e => { e.preventDefault(); renderReplay(); });
    $("rpRule").addEventListener("change", () => renderReplay());
    $("rpSrc").addEventListener("change", () => renderReplay());
    if ($("anStrip")) $("anStrip").addEventListener("click", e => { if (e.target.closest("[data-go-analyst]")) switchRightTab("analyst"); });
    $("rightTabs").addEventListener("click", e => {
      const btn = e.target.closest("button[data-tab]");
      if (btn) switchRightTab(btn.dataset.tab);
    });
    $("tfBar").addEventListener("click", async e => {
      const tf = e.target.closest("button[data-tf]");
      if (tf) {
        state.tf = tf.dataset.tf;
        document.querySelectorAll("#tfBar button[data-tf]").forEach(b => b.setAttribute("aria-pressed", b === tf ? "true" : "false"));
        if (state.sym.startsWith("IND:")) await ensureIndSeries(state.sym, state.tf);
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
    // Redraw canvases when their boxes change size (e.g. Analyst strip mounts after first paint)
    if (global.ResizeObserver) {
      let roT = null;
      const ro = new ResizeObserver(() => {
        clearTimeout(roT);
        roT = setTimeout(() => {
          renderMainChart();
          if (state.rightTab === "summary" || state.rightTab === "replay") renderActiveRight();
        }, 80);
      });
      ["mainChart", "vapChart", "repChart"].forEach(id => { const c = $(id); if (c && c.parentElement) ro.observe(c.parentElement); });
    }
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
      if (ev.ticks && ev.ticks.length) {
        for (const tk of ev.ticks) {
          pushLiveRow({ sym: tk.sym, p: tk.p, prev: tk.prev, t: tk.t, dir: tk.dir, sz: tk.sz });
          if (num(tk.sz) && tk.sz > 0) {
            state.bigRows.push({ sym: tk.sym, p: tk.p, t: tk.t, sz: tk.sz, usd: tk.p * tk.sz });
            if (state.bigRows.length > 400) state.bigRows.shift();
          }
        }
      }
      // Also record streamed price changes that arrive without a tick delta list (snap frames)
      renderQuoteHeaders();
      buildMonitorRows();
      renderTape();
      flashTape(ev.ticks);
      renderAlertStrip();
      updateChartPill();
      if (state.rightTab === "summary") { renderOrderBook(); renderLiveTrades(); renderTopTrades(); }
    });

    // Real single-trade prints pr:[sym, px, ms, sz] AND ipr:[wireKey, px, ms, sz, side] on the same single socket
    if (REG.relay.subscribeRaw) REG.relay.subscribeRaw(m => {
      if (!m || typeof m !== "object") return;
      let addedTop = false, addedLive = false, alertAdded = false, chartDirty = false;
      const ingestPrint = (sym, px, t, z, side, isInd) => {
        if (!sym || !(px > 0) || !(z > 0)) return;
        const key = sym + "|" + px + "|" + t + "|" + z + "|" + (side || "");
        if (state.printSeen[key]) return;
        state.printSeen[key] = 1;
        const usd = px * z;
        state.bigRows.push({ sym, p: px, t, sz: z, usd, side: side || "" });
        if (state.bigRows.length > 400) state.bigRows.shift();
        addedTop = true;
        pushLiveRow({ sym, p: px, prev: null, t, dir: side === "B" ? 1 : side === "S" ? -1 : 0, sz: z, usd, side: side || "" });
        addedLive = true;
        if (!isInd) state.symVal24[sym] = (state.symVal24[sym] || 0) + usd;
        if (isInd) {
          const st = state.indTrades[sym] || (state.indTrades[sym] = { count: 0, vol: 0, usd: 0, sumPV: 0, hi: -Infinity, lo: Infinity });
          st.count++; st.vol += z; st.usd += usd; st.sumPV += px * z;
          if (px > st.hi) st.hi = px;
          if (px < st.lo) st.lo = px;
          const minSec = Math.floor((t > 1e12 ? t / 1000 : t) / 60) * 60;
          const bars = state.indBars[sym] || (state.indBars[sym] = []);
          const lastB = bars[bars.length - 1];
          if (lastB && lastB[0] === minSec) {
            if (px > lastB[2]) lastB[2] = px;
            if (px < lastB[3]) lastB[3] = px;
            lastB[4] = px;
            lastB[5] += z;
          } else if (!lastB || minSec > lastB[0]) {
            bars.push([minSec, px, px, px, px, z]);
            if (bars.length > 1440) bars.shift();
          }
          if (sym === state.sym) chartDirty = true;
        }
        if (usd >= 5000) {
          const verb = side === "B" ? "bought" : (side === "S" ? "sold" : "printed");
          const cleanSym = sym.replace(/^IND:/, "");
          state.alerts.unshift({ text: fmtUsd(usd) + " " + verb + " at " + fmtPx(px, decFor(sym)) + " (" + cleanSym + ")", t });
          if (state.alerts.length > 25) state.alerts.length = 25;
          alertAdded = true;
        }
      };
      if (Array.isArray(m.pr)) {
        for (const pr of m.pr) {
          if (!Array.isArray(pr) || pr.length < 4) continue;
          ingestPrint(String(pr[0] || "").toUpperCase(), +pr[1], +pr[2], +pr[3], pr[4] || "", false);
        }
      }
      if (Array.isArray(m.ipr)) {
        for (const pr of m.ipr) {
          if (!Array.isArray(pr) || pr.length < 4) continue;
          const raw = String(pr[0] || "").toUpperCase().replace(/^IND:/, "");
          ingestPrint("IND:" + raw, +pr[1], +pr[2], +pr[3], pr[4] || "", true);
        }
      }
      if (alertAdded) renderAlertStrip();
      if (chartDirty) renderMainChart();
      if (state.rightTab === "summary") {
        if (addedLive) renderLiveTrades();
        if (addedTop) renderTopTrades();
        if (chartDirty) renderSummary();
      }
    });

    REG.indicativePerps.subscribe(ev => {
      if (ev && ev.type === "book") {
        const cur = state.sym;
        const match = ev.sym === cur ||
          ev.sym === ("IND:" + cur) ||
          (cur === "SPY" && ev.sym === "IND:SP500") ||
          (cur === "QQQ" && ev.sym === "IND:XYZ100") ||
          (cur === "SPX" && ev.sym === "IND:SP500") ||
          (cur === "ES" && ev.sym === "IND:SP500") ||
          (cur === "NQ" && ev.sym === "IND:XYZ100") ||
          (cur === "GOLD" && ev.sym === "IND:GOLD") ||
          (cur === "WTI" && ev.sym === "IND:CL");
        if (match) {
          const now = Date.now();
          if (ev.kind === "bbo") {
            state.bookStats.bboCount++;
            state.bookStats.bboTs.push(now);
            if (state.bookStats.bboTs.length > 60) state.bookStats.bboTs.shift();
          } else {
            state.bookStats.l2Count++;
            state.bookStats.l2Ts.push(now);
            if (state.bookStats.l2Ts.length > 60) state.bookStats.l2Ts.shift();
          }
          if (state.rightTab === "summary") renderOrderBook();
        }
        return;
      }
      const qs = REG.indicativePerps.snapshot();
      for (const k of Object.keys(qs)) {
        const iq = qs[k];
        // Seed continuous 1m bar point even before prints arrive so 24/7 charts stay alive
        if (num(iq.p) && iq.p > 0) {
          const minSec = Math.floor(Date.now() / 60000) * 60;
          const bars = state.indBars[k] || (state.indBars[k] = []);
          const lastB = bars[bars.length - 1];
          if (!lastB) bars.push([minSec, iq.p, iq.p, iq.p, iq.p, 0]);
          else if (lastB[0] === minSec) {
            if (iq.p > lastB[2]) lastB[2] = iq.p;
            if (iq.p < lastB[3]) lastB[3] = iq.p;
            lastB[4] = iq.p;
          } else if (minSec > lastB[0]) {
            bars.push([minSec, iq.p, iq.p, iq.p, iq.p, 0]);
            if (bars.length > 1440) bars.shift();
          }
        }
        state.indPrev[k] = { p: iq.p };
      }
      buildMonitorRows();
      if (state.sym.startsWith("IND:")) {
        renderQuoteHeaders();
        updateChartPill();
      }
      if (state.rightTab === "summary") { renderOrderBook(); renderLiveTrades(); }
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
    state.watchlist = loadWatchlist();
    populateSymSelect();
    renderTape();
    renderAlertStrip();
    await selectSymbol("SPY", false);

    // Live Wire 1 news feed (Hibernatable WS push + 10s HTTP fallback)
    REG.newsroom.subscribe(() => {
      renderHeadlinesStrip();
      if (state.rightTab === "news") renderNewsTab();
    });
    const nb = $("newsBar");
    if (nb) {
      nb.style.cursor = "pointer";
      nb.addEventListener("click", () => switchRightTab("news"));
    }
    setInterval(() => {
      renderHeadlinesStrip();
      if (state.rightTab === "news") renderNewsTab();
    }, 15000);
    REG.newsroom.connect();

    // Single shared WebSocket + piggybacked indicative proxy (zero extra WS)
    REG.indicativePerps.connect();
    REG.relay.connect();
  }

  global.__ATTACHE_DESK__ = { state, REG, runCommand, selectSymbol, switchRightTab, DESK_TITLE, DESK_SLUG, PERP_WS_MODE };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
  else boot();
})(window);
