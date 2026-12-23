// Attaché Terminal Phase 1 panels.
// Adds: Volume-at-price histogram + POC, large-print / bar-volume alert strip, after-hours INDICATIVE watch,
// and pluggable adapters (relay, partial_bars, delayed_options, indicative_perps, newsroom, sec_filings).
// Data rules: every number comes from real files or real stream frames already on the site. Nothing is invented.
// Network rules: opens NO new socket; passively taps the one live price socket the page already opens.
(() => {
  "use strict";
  if (window.__attP1) return;

  // ---------------------------------------------------------------- passive tap on the existing live socket
  const listeners = [];
  const sock = { opened: 0 };
  try {
    const OW = window.WebSocket;
    if (OW) {
      const tap = ws => { try {
        if (/\/v1\/ws(\?|$)/.exec(String(ws.url || ""))) {
          sock.opened++;
          ws.addEventListener("message", ev => {
            let m; try { m = JSON.parse(typeof ev.data === "string" ? ev.data : ""); } catch (e) { return; }
            if (m && typeof m === "object") listeners.forEach(f => { try { f(m); } catch (e) {} });
          });
        }
      } catch (e) {} return ws; };
      const WP = function (url, protocols) { return tap(protocols === undefined ? new OW(url) : new OW(url, protocols)); };
      WP.prototype = OW.prototype;
      for (const k of ["CONNECTING", "OPEN", "CLOSING", "CLOSED"]) WP[k] = OW[k];
      window.WebSocket = WP;
    }
  } catch (e) {}

  // ---------------------------------------------------------------- feed-quality metadata
  const FEEDS = {
    relay: { id: "relay", feedClass: "partial", badge: "LIVE PRINTS", staleAfterMs: 90000,
      tooltip: "Single trades from the live price stream. Stock prints cover one venue only, so sizes are partial-venue sizes." },
    partial_bars: { id: "partial_bars", feedClass: "partial", badge: "PARTIAL VENUE VOLUME", staleAfterMs: 36 * 3600e3,
      tooltip: "5-minute bars with volume from one trading venue (partial venue volume), not consolidated volume across all venues." },
    delayed_options: { id: "delayed_options", feedClass: "delayed", badge: "DELAYED", staleAfterMs: 30 * 3600e3,
      tooltip: "Options figures are delayed; each panel shows its own as-of time." },
    indicative_perps: { id: "indicative_perps", feedClass: "indicative", badge: "INDICATIVE", staleAfterMs: 90000,
      tooltip: "After-hours indicative prices from a 24/7 perpetual market, relayed through the live price stream. Not official exchange quotes; never used for plan or regular-session levels." },
    newsroom: { id: "newsroom", feedClass: "delayed", badge: "WIRE 1", staleAfterMs: 6 * 3600e3,
      tooltip: "Market headlines labeled Wire 1 with no publisher names or outbound links." },
    sec_filings: { id: "sec_filings", feedClass: "official", badge: "PUBLIC FILINGS", staleAfterMs: 36 * 3600e3,
      tooltip: "Public company filings linked directly to official public records." }
  };

  // ---------------------------------------------------------------- adapters
  const relayAdapter = {
    ...FEEDS.relay, last: {}, prints: [], bars: {}, seen: new Set(), lastMsg: 0,
    onFrame(m) {
      this.lastMsg = Date.now();
      if (m.s && typeof m.s === "object") {
        for (const [k, v] of Object.entries(m.s)) {
          if (!v || typeof v !== "object" || typeof v.p !== "number") continue;
          if (v.fc === "indicative" || v.k === "indicative" || k.startsWith("IND:")) continue;
          this.last[k] = v;
        }
      }
      if (m.bars && typeof m.bars === "object") this.bars = m.bars;
      if (Array.isArray(m.pr)) for (const p of m.pr) {
        if (!Array.isArray(p) || p.length < 4) continue;
        const id = p.join("|"); if (this.seen.has(id)) continue; this.seen.add(id);
        const [s, px, t, z] = p;
        if (!(px > 0) || !(z > 0)) continue;
        this.prints.push({ s, px, t, z, usd: px * z });
      }
      if (this.prints.length > 600) this.prints.splice(0, this.prints.length - 600);
      if (this.seen.size > 4000) this.seen = new Set(this.prints.map(x => [x.s, x.px, x.t, x.z].join("|")));
    }
  };

  const partialBarsAdapter = {
    ...FEEDS.partial_bars, cache: {},
    HAVE: new Set("AAPL AMD AMZN ARM AVGO BA BABA BAC COIN COST CRWD DIA GLD GME GOOGL HOOD IBIT INTC IWM JPM LLY MARA META MSFT MSTR MU NDX NDXP NFLX NVDA ORCL PLTR QQQ RBLX RIVN SHOP SLV SMCI SMH SOFI SOXL SPX SPXW SPY TLT TQQQ TSLA TSM UBER WMT XLE XOM".split(" ")),
    map(sym) { return ({ SPXW: "SPY", SPX: "SPY", NDXP: "QQQ", NDX: "QQQ" })[sym] || sym; },
    async load(sym) {
      const s = this.map(sym), c = this.cache[s];
      if (!this.HAVE.has(s)) return null;
      if (c && Date.now() - c.at < 5 * 60e3) return c.d;
      try {
        const r = await fetch("../exposure/data/bars/" + encodeURIComponent(s) + ".json", { cache: "no-store" });
        if (!r.ok) { this.cache[s] = { at: Date.now(), d: null }; return null; }
        const d = await r.json();
        const ok = d && Array.isArray(d.bars) && d.bars.some(b => b && b.v > 0);
        this.cache[s] = { at: Date.now(), d: ok ? d : null };
        return this.cache[s].d;
      } catch (e) { return null; }
    }
  };

  // indicativePerpsAdapter: reads proxied indicative entries inside the existing s map.
  // Supports both bare keys (SP500, XYZ100, GOLD, CL with fc:"indicative") and namespaced IND:* keys.
  // Preserves 3 decimals on CL; handles ind_up gracefully; never touches official ES/SPX/GC/GOLD/CL rows.
  const IND_KEYS = [["SP500", "S&P 500", 2], ["XYZ100", "US Tech 100", 2], ["GOLD", "Gold", 2], ["CL", "Crude oil", 3]];
  const IND_SET = new Set(IND_KEYS.map(x => x[0]));
  const indicativePerpsAdapter = {
    ...FEEDS.indicative_perps, q: {}, up: null,
    decimals(k) { const row = IND_KEYS.find(x => x[0] === k); return row ? row[2] : 2; },
    onFrame(m) {
      if (typeof m.ind_up === "boolean") this.up = m.ind_up;
      if (!m.s || typeof m.s !== "object") return;
      for (const [raw, v] of Object.entries(m.s)) {
        if (!v || typeof v !== "object" || typeof v.p !== "number" || !(v.p > 0)) continue;
        const isNs = raw.startsWith("IND:");
        const k = isNs ? raw.slice(4) : raw;
        if (!IND_SET.has(k)) continue;
        if (!isNs && v.fc !== "indicative") continue;
        this.q[k] = {
          p: v.p,
          t: typeof v.t === "number" ? v.t : Date.now(),
          k: v.k === "last" ? "last" : "indicative",
          fc: "indicative",
          b: typeof v.b === "number" ? v.b : null,
          a: typeof v.a === "number" ? v.a : null,
          o24: typeof v.o24 === "number" ? v.o24 : null
        };
      }
    }
  };

  // newsroomAdapter: enforces Everett's "Wire 1" rule — label "Wire 1", zero publisher names, zero outbound links.
  const newsroomAdapter = {
    ...FEEDS.newsroom, label: "Wire 1",
    cleanText(txt) {
      return String(txt || "")
        .replace(/https?:\/\/\S+/gi, "")
        .replace(/\s+(?:[-–—|])\s+[A-Z][A-Za-z0-9 .&]{1,28}$/g, "")
        .replace(/\s{2,}/g, " ")
        .trim();
    },
    normalize(items) {
      if (!Array.isArray(items)) return [];
      const out = [];
      for (const it of items) {
        if (!it || typeof it !== "object") continue;
        const h = this.cleanText(it.headline || it.title || it.text || "");
        if (!h) continue;
        out.push({
          label: "Wire 1",
          headline: h,
          ts: typeof it.ts === "number" ? it.ts : (it.ts ? Date.parse(it.ts) || null : null),
          url: null
        });
      }
      return out;
    }
  };

  // secFilingsAdapter: allows direct public-record filing URLs on sec.gov only; rejects all other hosts.
  const secFilingsAdapter = {
    ...FEEDS.sec_filings,
    allowUrl(u) {
      if (typeof u !== "string" || !u) return false;
      try {
        const parsed = new URL(u);
        return parsed.protocol === "https:" && (parsed.hostname === "www.sec.gov" || parsed.hostname === "sec.gov");
      } catch (e) { return false; }
    },
    normalize(items) {
      if (!Array.isArray(items)) return [];
      const out = [];
      for (const it of items) {
        if (!it || typeof it !== "object") continue;
        const u = this.allowUrl(it.url) ? it.url : null;
        out.push({
          ticker: String(it.ticker || "").toUpperCase(),
          company: String(it.company || "").trim(),
          form: String(it.form || "").trim(),
          filedAt: it.filedAt || it.date || null,
          summary: String(it.summary || "").trim(),
          url: u
        });
      }
      return out;
    }
  };

  const delayedOptionsAdapter = { ...FEEDS.delayed_options };
  const ADAPTERS = {
    relay: relayAdapter,
    partial_bars: partialBarsAdapter,
    delayed_options: delayedOptionsAdapter,
    indicative_perps: indicativePerpsAdapter,
    newsroom: newsroomAdapter,
    sec_filings: secFilingsAdapter
  };

  listeners.push(m => relayAdapter.onFrame(m));
  listeners.push(m => indicativePerpsAdapter.onFrame(m));

  // ---------------------------------------------------------------- helpers
  const PT = "America/Los_Angeles";
  const fmtPT = (ms, withDate) => new Date(ms).toLocaleString("en-US", { timeZone: PT, ...(withDate ? { month: "numeric", day: "numeric" } : {}), hour: "numeric", minute: "2-digit" }) + " PT";
  const etDay = ms => new Date(ms).toLocaleDateString("en-CA", { timeZone: "America/New_York" });
  const big = v => v >= 1e9 ? (v / 1e9).toFixed(2) + "B" : v >= 1e6 ? (v / 1e6).toFixed(2) + "M" : v >= 1e3 ? (v / 1e3).toFixed(1) + "K" : v.toFixed(0);
  const pxf = (v, d = 2) => v.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  function cashOpen(now = Date.now()) {
    const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: PT, weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(now)).map(x => [x.type, x.value]));
    const wd = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(p.weekday), m = (+p.hour % 24) * 60 + +p.minute;
    return wd >= 1 && wd <= 5 && m >= 390 && m < 780;
  }
  const curSym = () => { const a = document.querySelector("#chb .am"); return a ? a.textContent.trim().toUpperCase() : null; };

  // ---------------------------------------------------------------- styles
  const css = document.createElement("style");
  css.textContent =
    ".p1{font-family:var(--mono,ui-monospace,Menlo,Consolas,monospace);color:var(--txt,#e8e4d8);font-variant-numeric:tabular-nums}" +
    ".p1b{display:inline-block;border:1px solid #a86400;color:#ff9f1a;font-size:9px;letter-spacing:.08em;padding:0 4px;border-radius:2px;margin-left:6px;vertical-align:1px;cursor:help}" +
    ".p1b.ind{border-color:#7a5cff;color:#b9a8ff}" +
    "#att-vp{border-top:1px solid var(--ln,#262626);margin-top:6px;padding:6px 2px 2px}" +
    "#att-vp .h{display:flex;flex-wrap:wrap;gap:4px 10px;align-items:baseline;font-size:11px;color:#ff9f1a;font-weight:700;letter-spacing:.04em}" +
    "#att-vp .h small{color:var(--mut,#8a8478);font-weight:400;letter-spacing:0}" +
    "#att-vp .wrap{display:grid;grid-template-columns:minmax(0,1fr);gap:2px}" +
    "#att-vp canvas{width:100%;height:196px;display:block}" +
    "#att-vp .st{display:flex;flex-wrap:wrap;gap:2px 14px;font-size:11px;color:var(--mut,#8a8478)}" +
    "#att-vp .st b{color:var(--txt,#e8e4d8);font-weight:600}" +
    "#att-vp .na{font-size:11px;color:var(--mut,#8a8478);padding:4px 0}" +
    "#att-al{display:flex;flex-wrap:wrap;gap:4px 10px;align-items:center;border:1px solid var(--ln,#262626);background:#050505;padding:4px 8px;margin:6px 0;font-size:11px}" +
    "#att-al b.t{color:#ff9f1a;letter-spacing:.06em}" +
    "#att-al .it{white-space:normal;min-width:0;overflow-wrap:anywhere}#att-al .it.big{color:#ffe93b}#att-al .it.spk{color:#ff9f1a}" +
    "#att-al label{color:var(--mut,#8a8478);margin-left:auto;white-space:nowrap}" +
    "#att-al select{background:#000;color:var(--txt,#e8e4d8);border:1px solid var(--ln2,#3a3a3a);font:11px inherit}" +
    "#att-al .mut{color:var(--mut,#8a8478)}" +
    "#att-ind{border:1px solid #3a2f6b;background:#050505;padding:4px 8px;margin:6px 0;font-size:11px}" +
    "#att-ind .row{display:flex;flex-wrap:wrap;gap:4px 14px;align-items:baseline}" +
    "#att-ind b.t{color:#b9a8ff;letter-spacing:.06em}" +
    "#att-ind .q b{color:var(--txt,#e8e4d8)}#att-ind .up{color:#21d158}#att-ind .dn{color:#ff4a3d}#att-ind .mut{color:var(--mut,#8a8478)}" +
    "@media(max-width:800px){#att-vp canvas{height:176px}#att-al label{margin-left:0}}";
  document.head.appendChild(css);

  // ---------------------------------------------------------------- volume at price
  let vpHost = null, vpSym = null, vpData = null;
  function ensureVP() {
    const cht = document.getElementById("cht"); if (!cht) return null;
    if (!vpHost || !vpHost.isConnected) {
      vpHost = document.createElement("div"); vpHost.id = "att-vp"; vpHost.className = "p1";
      const lg = document.getElementById("lg");
      if (lg && lg.parentNode === cht) lg.after(vpHost); else cht.appendChild(vpHost);
    }
    return vpHost;
  }
  function sessionBars(d) {
    const bars = d.bars.filter(b => b && b.v > 0 && b.h >= b.l).map(b => ({ ...b, ms: Date.parse(b.t) }));
    if (!bars.length) return null;
    const day = etDay(bars[bars.length - 1].ms);
    const rth = bars.filter(b => {
      if (etDay(b.ms) !== day) return false;
      const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(b.ms)).map(x => [x.type, x.value]));
      const m = (+p.hour % 24) * 60 + +p.minute; return m >= 570 && m < 960;
    });
    return { day, bars: rth.length ? rth : bars.filter(b => etDay(b.ms) === day), rth: rth.length > 0 };
  }
  function profile(bars, N = 24) {
    const lo = Math.min(...bars.map(b => b.l)), hi = Math.max(...bars.map(b => b.h)), w = (hi - lo) / N || 1;
    const B = Array.from({ length: N }, (_, i) => ({ lo: lo + i * w, hi: lo + (i + 1) * w, up: 0, dn: 0 }));
    let vol = 0, pv = 0;
    for (const b of bars) {
      const a = Math.max(0, Math.min(N - 1, Math.floor((b.l - lo) / w))), z = Math.max(0, Math.min(N - 1, Math.floor((b.h - lo) / w)));
      const share = b.v / (z - a + 1), up = b.c >= b.o;
      for (let i = a; i <= z; i++) B[i][up ? "up" : "dn"] += share;
      vol += b.v; pv += b.v * (b.h + b.l + b.c) / 3;
    }
    let poc = 0; B.forEach((x, i) => { if (x.up + x.dn > B[poc].up + B[poc].dn) poc = i; });
    let a = poc, z = poc, acc = B[poc].up + B[poc].dn;
    while (acc < 0.7 * vol && (a > 0 || z < N - 1)) {
      const below = a > 0 ? B[a - 1].up + B[a - 1].dn : -1, above = z < N - 1 ? B[z + 1].up + B[z + 1].dn : -1;
      if (above >= below) { z++; acc += above; } else { a--; acc += below; }
    }
    return { B, lo, hi, vol, vwap: vol ? pv / vol : null, poc, va: [a, z], last: bars[bars.length - 1] };
  }
  function pill(x, text, gx, cy, bg, fg, padX = 5, h = 13) {
    x.font = "700 9px ui-monospace,Menlo,Consolas,monospace";
    const tw = Math.ceil(x.measureText(text).width), pw = tw + padX * 2, y = Math.round(cy - h / 2);
    x.fillStyle = bg;
    x.fillRect(gx, y, pw, h);
    x.fillStyle = fg;
    x.textAlign = "left";
    x.textBaseline = "middle";
    x.fillText(text, gx + padX, y + h / 2 + 0.5);
    return pw;
  }
  function drawVP(P) {
    const c = vpHost.querySelector("canvas"); if (!c) return;
    const r = c.getBoundingClientRect(), dpr = Math.min(2, devicePixelRatio || 1), W = Math.round(r.width), H = Math.round(r.height);
    if (W < 40 || H < 40) return;
    c.width = W * dpr; c.height = H * dpr; const x = c.getContext("2d"); x.setTransform(dpr, 0, 0, dpr, 0, 0); x.clearRect(0, 0, W, H);
    const padT = 8, padB = 8, plotH = H - padT - padB;
    const labW = 58, rightGutter = W > 520 ? 84 : 46, X0 = labW, X1 = W - rightGutter - 6, N = P.B.length, rh = plotH / N;
    const mx = Math.max(...P.B.map(b => b.up + b.dn)) || 1;
    let pocY = padT + (N - 1 - P.poc + 0.5) * rh;
    x.font = "10px ui-monospace,Menlo,Consolas,monospace"; x.textBaseline = "middle";
    for (let i = 0; i < N; i++) {
      const idx = N - 1 - i, b = P.B[idx], y = padT + i * rh, tot = b.up + b.dn;
      const inVA = idx >= P.va[0] && idx <= P.va[1], isPoc = idx === P.poc;
      const wu = (X1 - X0) * b.up / mx, wd = (X1 - X0) * b.dn / mx;
      if (isPoc) { x.fillStyle = "rgba(255,159,26,.13)"; x.fillRect(0, y, X1, rh); }
      x.fillStyle = isPoc ? "#ff9f1a" : inVA ? "#c9a24a" : "#5e4d26"; x.fillRect(X0, y + 1.5, wu, Math.max(2, rh - 3));
      x.fillStyle = isPoc ? "#ffbf5a" : inVA ? "#6f7f99" : "#343c4a"; x.fillRect(X0 + wu, y + 1.5, wd, Math.max(2, rh - 3));
      // Left price axis: always show POC price; skip regular ticks adjacent to POC so labels never touch.
      const nearPoc = !isPoc && Math.abs(idx - P.poc) <= 1;
      if (isPoc || (!nearPoc && i % 3 === 0)) {
        x.fillStyle = isPoc ? "#ff9f1a" : "#8a8478";
        x.textAlign = "right";
        x.fillText(pxf((b.lo + b.hi) / 2), labW - 6, y + rh / 2);
      }
      if (isPoc) {
        pocY = y + rh / 2;
        const pw = pill(x, "POC", X1 + 6, pocY, "#ff9f1a", "#000");
        if (W > 520) {
          x.font = "10px ui-monospace,Menlo,Consolas,monospace";
          x.fillStyle = "#ff9f1a"; x.textAlign = "left"; x.textBaseline = "middle";
          x.fillText(big(tot), X1 + 10 + pw, pocY);
        }
      }
    }
    // Last price dashed line across [X0, X1] + crisp right-gutter LAST pill, shifted away from POC pill if close.
    const lp = P.last.c, rawY = padT + plotH - (lp - P.lo) / ((P.hi - P.lo) || 1) * plotH;
    const lineY = Math.max(padT, Math.min(padT + plotH, rawY));
    x.strokeStyle = "#e8e4d8"; x.lineWidth = 1; x.setLineDash([3, 3]);
    x.beginPath(); x.moveTo(X0, lineY); x.lineTo(X1, lineY); x.stroke(); x.setLineDash([]);
    let lastPillY = Math.max(8, Math.min(H - 8, lineY));
    if (Math.abs(lastPillY - pocY) < 15) {
      lastPillY = lastPillY <= pocY ? Math.max(8, pocY - 16) : Math.min(H - 8, pocY + 16);
    }
    pill(x, "LAST", X1 + 6, lastPillY, "#e8e4d8", "#000");
  }
  async function renderVP() {
    const host = ensureVP(); if (!host) return;
    const sym = curSym(); if (!sym) return;
    if (sym !== vpSym || !vpData || Date.now() - vpData.at > 5 * 60e3) {
      vpSym = sym; const d = await partialBarsAdapter.load(sym); if (sym !== vpSym) return;
      vpData = { at: Date.now(), d };
    }
    const d = vpData.d, S = d ? sessionBars(d) : null;
    const badge = '<span class="p1b" title="' + esc(partialBarsAdapter.tooltip) + '">' + partialBarsAdapter.badge + "</span>";
    if (!S || !S.bars.length) {
      host.innerHTML = '<div class="h">VOLUME AT PRICE' + badge + '</div><div class="na">No intraday volume bars for ' + esc(sym) + ' on this site, so no volume profile is drawn.</div>';
      return;
    }
    const P = profile(S.bars), pocB = P.B[P.poc], src = partialBarsAdapter.map(sym);
    const endMs = Date.parse(S.bars[S.bars.length - 1].t) + 5 * 60e3;
    host.innerHTML = '<div class="h">VOLUME AT PRICE <small>' + esc(sym) + (src !== sym ? " (via " + esc(src) + " bars)" : "") + " · " + esc(S.day) + (S.rth ? " regular hours" : " all bars") + " · 5-minute bars</small>" + badge + "</div>" +
      '<div class="wrap"><canvas role="img" aria-label="Volume at each price for ' + esc(sym) + '"></canvas></div>' +
      '<div class="st"><span>POC <b>' + pxf((pocB.lo + pocB.hi) / 2) + "</b></span><span>Value area <b>" + pxf(P.B[P.va[0]].lo) + "–" + pxf(P.B[P.va[1]].hi) + "</b></span>" +
      "<span>VWAP <b>" + (P.vwap ? pxf(P.vwap) : "—") + "</b></span><span>Volume <b>" + big(P.vol) + "</b></span><span>As of <b>" + esc(fmtPT(endMs, true)) + "</b></span></div>";
    drawVP(P);
    host._P = P;
  }

  // ---------------------------------------------------------------- alert strip
  let alHost = null, TH = 25000;
  try { TH = +localStorage.getItem("attP1th") || 25000; } catch (e) {}
  function ensureAlerts() {
    if (alHost && alHost.isConnected) return alHost;
    const anchor = document.getElementById("cht"); if (!anchor) return null;
    alHost = document.createElement("div"); alHost.id = "att-al"; alHost.className = "p1"; alHost.setAttribute("role", "log");
    anchor.parentNode.insertBefore(alHost, anchor);
    alHost.addEventListener("change", e => { if (e.target && e.target.id === "att-th") { TH = +e.target.value || 25000; try { localStorage.setItem("attP1th", TH); } catch (x) {} renderAlerts(); } });
    return alHost;
  }
  const spikes = {};
  async function scanSpikes() {
    const sym = curSym(); if (!sym) return;
    const d = await partialBarsAdapter.load(sym); if (!d) { delete spikes[sym]; return; }
    const S = sessionBars(d); if (!S || S.bars.length < 8) return;
    const dv = S.bars.map(b => b.v * b.c);
    const i = dv.length - 1, prior = dv.slice(Math.max(0, i - 20), i).sort((a, b) => a - b);
    if (prior.length < 6) return;
    const med = prior[Math.floor(prior.length / 2)], x = med ? dv[i] / med : 0;
    if (x >= 3) spikes[sym] = { sym, x, usd: dv[i], t: Date.parse(S.bars[i].t) + 5 * 60e3 }; else delete spikes[sym];
  }
  function renderAlerts() {
    const h = ensureAlerts(); if (!h) return;
    const prints = relayAdapter.prints.filter(p => p.usd >= TH).sort((a, b) => b.t - a.t).slice(0, 4);
    const opts = [10000, 25000, 50000, 100000, 250000].map(v => '<option value="' + v + '"' + (v === TH ? " selected" : "") + ">$" + big(v) + "</option>").join("");
    let items = prints.map(p => '<span class="it big">' + esc(fmtPT(p.t)) + " " + esc(p.s) + " $" + big(p.usd) + " single trade at " + pxf(p.px) + "</span>");
    const sp = Object.values(spikes).map(s => '<span class="it spk">' + esc(fmtPT(s.t)) + " " + esc(s.sym) + " 5-minute bar volume $" + big(s.usd) + " · " + s.x.toFixed(1) + "× session median</span>");
    items = items.concat(sp);
    const seenPrints = relayAdapter.prints.length;
    const idle = '<span class="mut">' + (seenPrints ? "No single trades over $" + big(TH) + " in the prints received since this page opened (" + seenPrints + " prints seen)" : "Waiting for live prints") + " · bar-volume spikes checked on the chart symbol</span>";
    h.innerHTML = '<b class="t">ALERTS</b><span class="p1b" title="' + esc(relayAdapter.tooltip) + '">SINGLE TRADES · PARTIAL VENUE</span>' +
      (items.length ? items.join("") : idle) + '<label>Single trade over <select id="att-th" aria-label="Single trade alert threshold">' + opts + "</select></label>";
  }

  // ---------------------------------------------------------------- indicative after-hours watch
  let indHost = null;
  function renderInd() {
    const q = indicativePerpsAdapter.q, have = IND_KEYS.some(([k]) => q[k]);
    const show = !cashOpen() && have;
    if (!show) { if (indHost) { indHost.remove(); indHost = null; } return; }
    if (!indHost || !indHost.isConnected) {
      const a = document.getElementById("att-al") || document.getElementById("cht"); if (!a) return;
      indHost = document.createElement("div"); indHost.id = "att-ind"; indHost.className = "p1"; a.after(indHost);
    }
    const now = Date.now(), up = indicativePerpsAdapter.up;
    const cells = IND_KEYS.filter(([k]) => q[k]).map(([k, n, dec]) => {
      const v = q[k], old = up === false || v.k === "last" || now - v.t > indicativePerpsAdapter.staleAfterMs;
      const ch = v.o24 > 0 ? (v.p / v.o24 - 1) * 100 : null;
      return '<span class="q">' + esc(n) + " <b>" + pxf(v.p, dec) + "</b>" +
        (ch != null ? ' <span class="' + (ch >= 0 ? "up" : "dn") + '">' + (ch >= 0 ? "+" : "−") + Math.abs(ch).toFixed(2) + "%</span>" : "") +
        (old ? ' <span class="mut">last ' + esc(fmtPT(v.t)) + "</span>" : "") + "</span>";
    }).join("");
    const note = up === false ? "Indicative feed paused · not official exchange quotes" : "Not official exchange quotes";
    indHost.innerHTML = '<div class="row"><b class="t">AFTER-HOURS WATCH</b><span class="p1b ind" title="' + esc(indicativePerpsAdapter.tooltip) + '">INDICATIVE</span>' + cells +
      '<span class="mut">' + esc(note) + "</span></div>";
  }

  // ---------------------------------------------------------------- loop
  let lastSym = null;
  async function tick() {
    try {
      const s = curSym();
      if (s !== lastSym) { lastSym = s; await scanSpikes(); }
      await renderVP(); renderAlerts(); renderInd();
    } catch (e) {}
  }
  function start() {
    if (!document.getElementById("cht")) return setTimeout(start, 500);
    tick();
    setInterval(tick, 5000);
    setInterval(() => { renderAlerts(); renderInd(); }, 1000);
    let rz; addEventListener("resize", () => { clearTimeout(rz); rz = setTimeout(() => { if (vpHost && vpHost._P) drawVP(vpHost._P); }, 100); });
  }
  window.__attP1 = {
    adapters: ADAPTERS, sockets: () => sock.opened,
    state: () => ({ prints: relayAdapter.prints.length, bigPrints: relayAdapter.prints.filter(p => p.usd >= TH).length, th: TH, ind: Object.keys(indicativePerpsAdapter.q), indUp: indicativePerpsAdapter.up, sym: curSym(), vp: !!(vpHost && vpHost._P), spikes: Object.keys(spikes), cashOpen: cashOpen() })
  };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start); else start();
})();
