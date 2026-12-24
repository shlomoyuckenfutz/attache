// Attaché Terminal live ticks. Connects to the live price stream and, while fresh prices arrive, updates
// every tagged row (data-sym + data-prev-close) in the left watchlist rail, the MON Market Monitor, the top
// scrolling quote strip, the chart LAST box and the movers list: Last price, 1D % and its color, with a ~0.5 s green/red
// tick flash on live moves. Prices tagged "last" update without a flash. With no connection, or no live price
// for 90 s, every row goes back to exactly the values built by the refresh and the status line says so.
(() => {
  try {
    if (!window.WebSocket || window.__attacheTermLive) return;
    window.__attacheTermLive = true;
    const WS = "wss://attache-tick.shlomoyuckenfutz.workers.dev/v1/ws";
    const FRESH = 90000;
    const num = x => typeof x === "number" && isFinite(x);
    const px = (x, d) => x.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
    const pctTxt = v => (v > 0 ? "+" : v < 0 ? "\u2212" : "") + Math.abs(v).toFixed(2) + "%";
    const cls = v => (v > 0 ? "up" : v < 0 ? "dn" : "mut");

    const css = document.createElement("style");
    css.id = "tlCss";
    css.textContent =
      ".tl-px{border-radius:2px;padding:0 1px}" +
      ".tl-fu{animation:tlfu .75s ease-out}.tl-fd{animation:tlfd .75s ease-out}" +
      "@keyframes tlfu{0%{background-color:#1658b8;color:#fff}100%{background-color:transparent}}" +
      "@keyframes tlfd{0%{background-color:#c8232c;color:#fff}100%{background-color:transparent}}" +
      "tr.tl-rfu td{animation:tlrfu .75s ease-out}tr.tl-rfd td{animation:tlrfd .75s ease-out}" +
      ".r.tl-rfu{animation:tlrfu .75s ease-out}.r.tl-rfd{animation:tlrfd .75s ease-out}" +
      "#sts>div.tl-rfu{animation:tlrfu .75s ease-out}#sts>div.tl-rfd{animation:tlrfd .75s ease-out}" +
      "@keyframes tlrfu{0%{background-color:#1658b8}100%{background-color:transparent}}" +
      "@keyframes tlrfd{0%{background-color:#c8232c}100%{background-color:transparent}}" +
      ".tl-last{display:inline-block;margin-left:4px;padding:0 3px;border:1px solid #333;border-radius:3px;color:var(--mut,#857d6a);font-size:9px;letter-spacing:.06em;vertical-align:1px}" +
      ".tl-ind{display:inline-block;margin-left:4px;padding:0 4px;border:1px solid rgba(255,176,0,.55);border-radius:3px;background:rgba(255,176,0,.14);color:#ffb000;font-size:9px;font-weight:700;letter-spacing:.06em;vertical-align:1px}" +
      ".tl-st{display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap}" +
      ".tl-st i{width:7px;height:7px;border-radius:50%;background:#666;flex:none}" +
      ".tl-st.tl-on{color:var(--up,#3ddc5c);font-weight:700;letter-spacing:.06em}" +
      ".tl-st.tl-on i{background:var(--up,#3ddc5c);box-shadow:0 0 6px var(--up,#3ddc5c);animation:tlp 1.6s ease-in-out infinite}" +
      ".tl-st .tl-note{color:var(--mut,#857d6a);font-weight:400;letter-spacing:0}" +
      "@keyframes tlp{50%{opacity:.35}}" +
      "#ao .tl-st{font-size:11px}#ao .tl-st b{font-weight:700}" +
      "@media(max-width:800px){.tl-st .tl-note{display:inline}}";
    document.head.appendChild(css);

    // ---- built data (prior closes, decimals) from the Terminal data folder, learned after unlock
    let dir = null, BASE = {}, loading = false, loadedAt = 0;
    function findDir() {
      try { const s = sessionStorage.getItem("bba"); if (s && /^[0-9a-f]{16}$/.test(s)) return s; } catch (e) {}
      return null;
    }
    async function getJ(p) { const r = await fetch("d/" + dir + "/" + p + "?v=" + Math.floor(Date.now() / 120000), { cache: "no-store" }); if (!r.ok) throw new Error("x"); return r.json(); }
    async function loadBase() {
      if (loading) return; loading = true;
      try {
        const [q, x, u] = await Promise.all([getJ("q.json"), getJ("x.json").catch(() => null), getJ("u.json").catch(() => null)]);
        const B = {};
        const add = (D, extra) => {
          if (!D || !D.meta) return;
          D.meta.forEach(m => {
            const v = (D.q || {})[m.k]; if (!v || B[m.k]) return;
            B[m.k] = { prev: num(v.prev) && v.prev > 0 ? v.prev : null, last: num(v.last) ? v.last : null, d1: num(v.d1) ? v.d1 : null, dec: Number.isInteger(m.dec) ? m.dec : 2, kind: m.kind || "px", x: !!extra };
          });
        };
        add(q, false); add(x, true); add(u, true);
        BASE = B; loadedAt = Date.now();
        tag(); applyAll(false);
      } catch (e) {}
      loading = false;
    }

    // Terminal key -> relay key. Gold futures show as GOLD on the Terminal; relay keys are canonical (ES, NQ, GC, BTC, SPX...).
    const TO_RELAY = { GOLD: "GC" };
    const ALIAS = { "/ES": "ES", "ES=F": "ES", ES1: "ES", "/NQ": "NQ", "NQ=F": "NQ", NQ1: "NQ", "/GC": "GC", "GC=F": "GC", GOLD: "GC",
      "BTC-USD": "BTC", BTCUSD: "BTC", "^GSPC": "SPX", GSPC: "SPX", "IWM": "IWM" };
    const relayOf = k => { if (!k) return null; k = String(k).trim().toUpperCase(); if (TO_RELAY[k]) return TO_RELAY[k]; if (ALIAS[k]) return ALIAS[k]; return k.replace(/^\//, "").replace(/=F$/, ""); };
    // Relay keys that must never match a same-named stock row (ES.US is a stock, not /ES).
    const NO_EXTRA = new Set(["ES"]);

    // ---- tagging: mark rows with data-sym / data-prev-close / data-dec, and remember their built cells
    const ORIG = new WeakMap(); // cell -> built innerHTML
    function prevFor(k, b) {
      if (b && b.prev) return b.prev;
      if (b && num(b.last) && num(b.d1) && b.d1 > -100) return b.last / (1 + b.d1 / 100);
      return null;
    }
    function setTag(el, sym, k, b, prev) {
      if (el.getAttribute("data-sym") !== sym) el.setAttribute("data-sym", sym);
      const pc = prev.toFixed(6).replace(/0+$/, "").replace(/\.$/, "");
      if (el.getAttribute("data-prev-close") !== pc) el.setAttribute("data-prev-close", pc);
      const d = String(b ? b.dec : 2); if (el.getAttribute("data-dec") !== d) el.setAttribute("data-dec", d);
      if (el.getAttribute("data-tk") !== k) el.setAttribute("data-tk", k);
    }
    function eligible(k, b) { return b && b.kind !== "yld" && !(b.x && NO_EXTRA.has(relayOf(k))); }
    function tagTable(tb, sel) {
      tb.querySelectorAll(sel).forEach(r => {
        const k = r.dataset.k, b = BASE[k]; if (!eligible(k, b)) return;
        const c = r.children; if (c.length < 3) return;
        const prev = prevFor(k, b); if (!prev) return;
        setTag(r, relayOf(k), k, b, prev);
        r.setAttribute("data-tl", "row");
      });
    }
    function tag() {
      if (!Object.keys(BASE).length) return;
      const mon = document.querySelector("#mon tbody"); if (mon) tagTable(mon, "tr.r[data-k]");
      const wl = document.querySelector("#wl"); if (wl) tagTable(wl, "tr.r[data-k]");
      const mv = document.querySelector("#mvc"); if (mv) tagTable(mv, "tr.r[data-k]");
      document.querySelectorAll("#vv table").forEach(t => {
        const th = [...t.querySelectorAll("thead th")].map(x => x.textContent.trim().toUpperCase());
        if (th[1] === "LAST" && th[2] === "1D") tagTable(t, "tbody tr.r[data-k]");
      });
      document.querySelectorAll("#scc .r[data-k]").forEach(el => {
        const k = el.dataset.k, b = BASE[k]; if (!eligible(k, b)) return;
        const prev = prevFor(k, b); if (!prev) return;
        setTag(el, relayOf(k), k, b, prev); el.setAttribute("data-tl", "sec");
      });
      document.querySelectorAll("#tape .i[data-k]").forEach(el => {
        const k = el.dataset.k, b = BASE[k]; if (!eligible(k, b)) return;
        const prev = prevFor(k, b); if (!prev) return;
        setTag(el, relayOf(k), k, b, prev); el.setAttribute("data-tl", "tape");
      });
      const st = document.querySelector("#sts");
      if (st) {
        const on = document.querySelector('#mon tr.r.on[data-k]') || document.querySelector('#wl tr.r.on[data-k]');
        const k = on ? on.dataset.k : null, b = k ? BASE[k] : null, box = st.firstElementChild;
        if (box && eligible(k, b)) {
          const prev = prevFor(k, b), v = box.querySelector(".v"), x = box.querySelector(".x");
          if (prev && v && x) { setTag(box, relayOf(k), k, b, prev); box.setAttribute("data-tl", "stat"); }
        } else if (box && box.hasAttribute("data-tl")) { restoreEl(box); ["data-tl", "data-sym", "data-prev-close", "data-dec", "data-tk"].forEach(a => box.removeAttribute(a)); }
      }
    }

    // ---- live state
    const S = {};           // relay sym -> { p, t, k }
    let mode = "live", ws = null, tries = 0, retryT = 0, lastMsg = 0, connected = false, shown = false;
    const PREV = {};        // relay sym -> last applied price (for flash direction)

    function anyFresh() {
      if (!connected || Date.now() - lastMsg > FRESH) return false;
      for (const s in S) if (S[s].k !== "last" && Date.now() - (S[s].rx || 0) <= FRESH) return true;
      return false;
    }

    function flash(el, up) {
      if (!el) return;
      el.classList.remove("tl-fu", "tl-fd"); void el.offsetWidth; el.classList.add(up ? "tl-fu" : "tl-fd");
    }
    function keep(cell) { if (cell && !ORIG.has(cell)) ORIG.set(cell, cell.innerHTML); }
    // Compare without the transient flash classes, so a repaint never cuts a running flash short.
    const bare = h => h.replace(/ tl-f[ud]/g, "");
    function put(cell, html) { if (cell && bare(cell.innerHTML) !== html) cell.innerHTML = html; }

    function paint(el, doFlash) {
      const sym = el.getAttribute("data-sym"), v = S[sym]; if (!v || !num(v.p)) return;
      // Never overwrite fresher built futures/index snapshots with stale relay "last" prints (fixes LAST vs chart Last mismatch).
      if (v.k === "last") return;
      const prev = parseFloat(el.getAttribute("data-prev-close")); if (!(prev > 0)) return;
      const d = parseInt(el.getAttribute("data-dec"), 10) || 0;
      const d1 = (v.p / prev - 1) * 100, isInd = v.k === "indicative", live = true;
      const badge = isInd ? '<span class="tl-ind">IND</span>' : "";
      const kind = el.getAttribute("data-tl");
      let pxEl = null, pcEl = null;
      if (kind === "row") {
        const a = el.children[1], b = el.children[2]; if (!a || !b) return;
        keep(a); keep(b);
        put(a, '<span class="tl-px">' + px(v.p, d) + "</span>" + badge);
        put(b, '<span class="' + cls(d1) + '">' + pctTxt(d1) + "</span>");
        pxEl = a.firstElementChild;
      } else if (kind === "tape") {
        keep(el);
        const b = el.querySelector("b"), sd = el.querySelector(".sd");
        const th = (b ? b.outerHTML : "") + '<span class="tl-px">' + px(v.p, d) + '</span> <span class="' + cls(d1) + '">' + pctTxt(d1) + "</span>" + badge;
        if (bare(el.innerHTML) !== th) el.innerHTML = th;
        pxEl = el.querySelector(".tl-px");
      } else if (kind === "stat") {
        const a = el.querySelector(".v"), b = el.querySelector(".x"); if (!a || !b) return;
        keep(a); keep(b);
        put(a, '<span class="tl-px">' + px(v.p, d) + "</span>" + (isInd ? '<span class="tl-ind">INDICATIVE</span>' : ""));
        put(b, "1D " + '<span class="' + cls(d1) + '">' + pctTxt(d1) + "</span>");
        pxEl = a.firstElementChild;
      }
      else if (kind === "sec") {
        const chgEl = el.lastElementChild;
        if (chgEl) {
          keep(chgEl);
          put(chgEl, '<span class="' + cls(d1) + '">' + pctTxt(d1) + "</span>");
        }
      }
      el.setAttribute("data-tl-k", v.k || "");
      const was = PREV[sym];
      if (doFlash && live && num(was) && was !== v.p) {
        const up = v.p > was;
        if (kind === "row" || kind === "sec" || kind === "stat") {
          el.classList.remove("tl-rfu", "tl-rfd"); void el.offsetWidth; el.classList.add(up ? "tl-rfu" : "tl-rfd");
        } else {
          flash(pxEl, up);
        }
      }
    }

    function restoreEl(el) {
      const kind = el.getAttribute("data-tl");
      if (kind === "tape") { if (ORIG.has(el)) { el.innerHTML = ORIG.get(el); ORIG.delete(el); } }
      else if (kind === "row") { [el.children[1], el.children[2]].forEach(c => { if (c && ORIG.has(c)) { c.innerHTML = ORIG.get(c); ORIG.delete(c); } }); }
      else if (kind === "stat") { [el.querySelector(".v"), el.querySelector(".x")].forEach(c => { if (c && ORIG.has(c)) { c.innerHTML = ORIG.get(c); ORIG.delete(c); } }); }
      el.removeAttribute("data-tl-k");
    }

    function tagged() { return document.querySelectorAll("[data-tl][data-sym]"); }

    function applyAll(doFlash) {
      const on = anyFresh();
      window.__attacheTermLivePx = on ? S : null;
      if (on) {
        shown = true;
        tagged().forEach(el => { if (S[el.getAttribute("data-sym")]) paint(el, doFlash); });
        for (const s in S) PREV[s] = S[s].p;
      } else if (shown) {
        shown = false;
        tagged().forEach(restoreEl);
        for (const s in PREV) delete PREV[s];
      }
      try { window.dispatchEvent(new CustomEvent("attache:termpx", { detail: on ? S : null })); } catch (e) {}
      status(on);
    }

    // ---- status: header "as of" pill and bottom-left footer line
    const base = { ao: null, ft: null };
    function ptClock(ms) {
      try { return new Date(ms).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", second: "2-digit", timeZone: "America/Los_Angeles" }) + " PT"; } catch (e) { return ""; }
    }
    function status(on) {
      const ao = document.getElementById("ao"), ft = document.querySelector("#app .ft");
      if (ao && base.ao == null && !ao.querySelector(".tl-st") && ao.textContent.trim()) base.ao = ao.innerHTML;
      if (ft && base.ft == null && !ft.querySelector(".tl-st") && ft.textContent.trim()) base.ft = ft.innerHTML;
      let h = null;
      const unlocked = document.body.classList.contains("unl");
      if (!unlocked) return;
      if (on) {
        let t = 0; for (const s in S) if (S[s].k !== "last" && S[s].t > t) t = S[s].t;
        h = '<span class="tl-st tl-on" title="Streamed rows tick live · other rows on the ~10m refresh' + (base.ao && ao ? " · " + base.ao.replace(/"/g, "") : "") + '"><i></i>LIVE · ' + ptClock(Date.now()) + '</span>';
        if (ao && ao.innerHTML !== h) ao.innerHTML = h;
        const f = '<span class="tl-st tl-on"><i></i>LIVE · ' + ptClock(Date.now()) + '</span> <span class="tl-note">· streamed rows (indexes, futures, crypto, large stocks) tick live; rows not streamed, such as VIX, rates, bonds and world indexes, stay on the ~10m refresh. Each panel keeps its own as-of time in PT.</span>';
        if (ft && ft.innerHTML !== f) ft.innerHTML = f;
        return;
      }
      // fallback: built text plus a short note once the stream has been seen
      const seen = lastMsg > 0 || tries > 0;
      if (ao && base.ao != null) { const x = base.ao + (seen ? ' <span class="tl-note">· live stream paused · refresh values</span>' : ""); if (ao.innerHTML !== x) ao.innerHTML = x; }
      if (ft && base.ft != null) { const x = base.ft + (seen ? ' <span class="tl-note">Live stream paused; showing refresh values.</span>' : ""); if (ft.innerHTML !== x) ft.innerHTML = x; }
    }

    // ---- frames
    function take(map, isSnap) {
      if (!map || typeof map !== "object") return;
      const now = Date.now();
      const resolved = window.AttacheIndicative ? window.AttacheIndicative.resolveFrame(map, now) : map;
      for (const [raw, v] of Object.entries(resolved)) {
        if (!v || typeof v !== "object" || !num(v.p) || v.p <= 0) continue;
        if (raw.startsWith("IND:")) continue;
        const s = relayOf(raw);
        const isInd = v.k === "indicative" || v.fc === "indicative" || !!v.ind;
        S[s] = { p: v.p, t: num(v.t) ? v.t : now, k: isInd ? "indicative" : (v.k === "last" ? "last" : (v.k === "derived" ? "derived" : "live")), rx: now };
      }
      lastMsg = now;
    }
    function onMsg(ev) {
      let m; try { m = JSON.parse(typeof ev.data === "string" ? ev.data : ""); } catch (e) { return; }
      if (!m || typeof m !== "object") return;
      if (m.t === "snap" || m.t === "tick" || m.t === "hb") {
        if (typeof m.mode === "string") mode = m.mode;
        take(m.s, m.t !== "tick");
        tag(); applyAll(m.t === "tick");
      }
    }
    function connect() {
      try {
        ws = new WebSocket(WS);
        ws.onopen = () => { tries = 0; connected = true; };
        ws.onmessage = onMsg;
        ws.onclose = () => { ws = null; connected = false; applyAll(false); schedule(); };
        ws.onerror = () => { try { ws && ws.close(); } catch (e) {} };
      } catch (e) { ws = null; schedule(); }
    }
    function schedule() { clearTimeout(retryT); const dly = Math.min(30000, 1000 * Math.pow(2, tries++)) + Math.floor(Math.random() * 500); retryT = setTimeout(connect, dly); }

    // ---- page re-renders: re-tag and re-apply after the Terminal redraws rows
    let pend = 0;
    const mo = new MutationObserver(() => { if (pend) return; pend = setTimeout(() => { pend = 0; boot(); tag(); applyAll(false); }, 60); });
    mo.observe(document.documentElement, { childList: true, subtree: true });

    function boot() {
      const d = findDir();
      if (d && d !== dir) { dir = d; loadBase(); }
      else if (dir && Date.now() - loadedAt > 300000) loadBase();
    }

    boot();
    connect();
    setInterval(() => { boot(); applyAll(false); }, 1000);
    document.addEventListener("visibilitychange", () => { if (!document.hidden) { applyAll(false); if (!ws) { clearTimeout(retryT); tries = 0; connect(); } } });
  } catch (e) {}
})();
