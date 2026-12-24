// Live signal client (Command Center). Reads the live signal stream and, only while a fresh signal is
// arriving, shows the live bias / score / regime strip, live SPY and QQQ opening-range status and level-touch
// alerts, and broadcasts updates to the interactive chart. With no signal, a null signal, a signal older than
// 90 s, or no connection, the page goes back to exactly the values built by the 5-minute refresh. Silent on any failure.
(() => {
  try {
    const hero = document.getElementById("now");
    const pill = hero && hero.querySelector(".h-bias .pill");
    if (!hero || !pill || !window.WebSocket) return;
    const FRESH = 90000;
    const WS = "wss://attache-tick.shlomoyuckenfutz.workers.dev/v1/ws";
    const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
    const num = x => typeof x === "number" && isFinite(x);
    const fmt = (x, d = 2) => num(x) ? x.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d }) : "—";
    const BIAS = { BULLISH: "up", BEARISH: "dn", NEUTRAL: "mut" };
    const ORB = { above: ["ABOVE RANGE", "up"], below: ["BELOW RANGE", "dn"], inside: ["INSIDE RANGE", "amb"], forming: ["FORMING", "mut"] };
    const SESS = { rth: "regular session", pre: "pre-market", post: "after hours", overnight: "overnight" };
    const basePill = { html: pill.innerHTML, cls: pill.className };
    let sig = null, live = false, strip = null, ws = null, tries = 0, retryT = 0;
    let prev = null; // last rendered score and level prices, for the tick flash

    function emit(type, s, raw) {
      try {
        window.__attacheSig = s || null;
        window.dispatchEvent(new CustomEvent("attache:sig", { detail: { type, sig: s || null, raw: raw || null } }));
      } catch (e) {}
    }

    const css = document.createElement("style");
    css.textContent = "#sigLive{margin:8px 0 2px;padding:7px 10px;border:1px solid #3a2c00;border-left:3px solid var(--amb,#ffb000);background:#0b0a06;font-size:12px}" +
      "#sigLive .sl-r{display:flex;flex-wrap:wrap;align-items:center;gap:6px 14px}" +
      "#sigLive .sl-live{display:inline-flex;align-items:center;gap:5px;color:var(--up,#3ddc5c);font-weight:700;letter-spacing:.12em;font-size:10.5px}" +
      "#sigLive .sl-live i{width:7px;height:7px;border-radius:50%;background:var(--up,#3ddc5c);box-shadow:0 0 6px var(--up,#3ddc5c);animation:slp 1.6s ease-in-out infinite}" +
      "@keyframes slp{50%{opacity:.35}}" +
      "#sigLive .sl-k{color:var(--mut,#857d6a);font-size:10.5px;letter-spacing:.1em;margin-right:5px}" +
      "#sigLive .sl-b{font-weight:700;letter-spacing:.06em}#sigLive .up{color:var(--up,#3ddc5c)}#sigLive .dn{color:var(--dn,#ff4d4d)}#sigLive .mut{color:var(--txt,#e6e0cc)}#sigLive .amb{color:var(--amb,#ffb000)}" +
      "#sigLive .sl-g{position:relative;display:inline-block;width:120px;height:6px;background:linear-gradient(90deg,rgba(255,77,77,.55),#2a2a2a 50%,rgba(61,220,92,.55));border-radius:3px;vertical-align:middle}" +
      "#sigLive .sl-g b{position:absolute;top:-3px;width:3px;height:12px;background:#fff;border-radius:1px;transform:translateX(-50%)}" +
      "#sigLive .sl-g em{position:absolute;left:50%;top:-2px;width:1px;height:10px;background:#666}" +
      "#sigLive .sl-lv{color:var(--txt,#e6e0cc)}#sigLive .sl-lv b{font-weight:700}" +
      "#sigLive .sl-a{margin-top:6px;display:flex;flex-direction:column;gap:3px;border-top:1px dashed #2a240f;padding-top:5px}" +
      "#sigLive .sl-al{display:flex;gap:8px;align-items:baseline;flex-wrap:wrap}#sigLive .sl-al time{color:var(--mut,#857d6a);font-size:10.5px;min-width:62px}" +
      "#sigLive .sl-al .sl-s{color:var(--amb,#ffb000);font-weight:700;min-width:34px}" +
      ".sig-orb{display:flex;flex-wrap:wrap;gap:4px 8px;align-items:center;margin:4px 0 2px;font-size:11px}.sig-orb .sl-live{color:var(--up,#3ddc5c);font-weight:700;letter-spacing:.1em;font-size:10px}" +
      ".sig-orb .bd.up{color:var(--up,#3ddc5c);border-color:var(--up,#3ddc5c)}.sig-orb .bd.dn{color:var(--dn,#ff4d4d);border-color:var(--dn,#ff4d4d)}.sig-orb .bd.amb{color:var(--amb,#ffb000);border-color:var(--amb,#ffb000)}" +
      "#sigLive .sl-last{margin-left:4px;padding:0 4px;border:1px solid #333;border-radius:3px;color:var(--mut,#857d6a);font-size:10px;letter-spacing:.06em}" +
      "#sigLive .sl-px{padding:0 2px;border-radius:2px}" +
      "#sigLive .sl-fu{animation:slfu .5s ease-out}#sigLive .sl-fd{animation:slfd .5s ease-out}" +
      "@keyframes slfu{0%{background:rgba(61,220,92,.5);color:#fff}100%{background:transparent}}" +
      "@keyframes slfd{0%{background:rgba(255,77,77,.5);color:#fff}100%{background:transparent}}" +
      "@media(max-width:700px){#sigLive .sl-g{width:90px}}";
    document.head.appendChild(css);

    function ptTime(ms) {
      try { return new Date(ms).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: "America/Los_Angeles" }) + " PT"; } catch (e) { return ""; }
    }
    function fresh(s) { return !!(s && typeof s === "object" && s.v === 1 && num(s.ts) && Date.now() - s.ts <= FRESH && s.ts - Date.now() < FRESH); }

    function levelBits(L, sym) {
      const l = L && L[sym]; if (!l || !num(l.p)) return "";
      const parts = [];
      if (num(l.res)) parts.push("res <b>" + fmt(l.res) + "</b>" + (num(l.dist_res) ? " (" + fmt(Math.abs(l.dist_res)) + " away)" : ""));
      if (num(l.sup)) parts.push("sup <b>" + fmt(l.sup) + "</b>" + (num(l.dist_sup) ? " (" + fmt(Math.abs(l.dist_sup)) + " away)" : ""));
      if (!parts.length) return "";
      const last = l.k === "last";
      return '<span class="sl-lv"><span class="sl-k">' + (sym === "ES" ? "/ES" : sym) + ' <span class="sl-px" data-px="' + sym + '">' + fmt(l.p) + "</span>" + (last ? '<span class="sl-last">last</span>' : "") + "</span>" + parts.join(" · ") + "</span>";
    }

    function renderStrip(s) {
      if (!strip) { strip = document.createElement("div"); strip.id = "sigLive"; strip.setAttribute("aria-live", "polite"); const h1 = hero.querySelector("h1"); hero.insertBefore(strip, h1 || null); }
      const bias = BIAS[s.bias] ? s.bias : null;
      let h = '<div class="sl-r"><span class="sl-live"><i></i>LIVE</span>';
      if (bias) h += '<span><span class="sl-k">BIAS</span><span class="sl-b ' + BIAS[bias] + '">' + bias + "</span></span>";
      if (num(s.score)) {
        const sc = Math.max(-100, Math.min(100, s.score));
        h += '<span><span class="sl-k">SCORE</span><b class="sl-px" data-px="score">' + (s.score > 0 ? "+" : s.score < 0 ? "−" : "") + Math.abs(Math.round(s.score)) + '</b> <span class="sl-g"><em></em><b style="left:' + ((sc + 100) / 2) + '%"></b></span></span>';
      }
      if (typeof s.regime === "string" && s.regime.trim()) h += '<span><span class="sl-k">REGIME</span>' + esc(s.regime.trim().slice(0, 40)) + "</span>";
      if (SESS[s.session]) h += '<span class="sl-k">' + SESS[s.session] + "</span>";
      h += levelBits(s.levels, "ES") + levelBits(s.levels, "SPY") + "</div>";
      const al = (Array.isArray(s.alerts) ? s.alerts : []).filter(a => a && typeof a.msg === "string" && a.msg.trim()).slice(0, 5);
      if (al.length) {
        h += '<div class="sl-a">' + al.map(a => '<div class="sl-al">' + (num(a.ts) ? "<time>" + ptTime(a.ts) + "</time>" : "") +
          (a.sym ? '<span class="sl-s">' + esc(String(a.sym).replace(/^ES$/, "/ES").replace(/^NQ$/, "/NQ").slice(0, 6)) + "</span>" : "") +
          "<span>" + esc(a.msg.trim().slice(0, 160)) + "</span></div>").join("") + "</div>";
      }
      if (strip.innerHTML !== h) strip.innerHTML = h;
      flash(s);
      if (bias) { pill.textContent = bias; pill.className = "pill " + BIAS[bias]; }
    }

    // Tick flash: green when a live value moves up, red when it moves down, fading back over ~0.5 s.
    // Level prices tagged "last" are not ticking, so they never flash. Re-rendering restarts the animation cleanly.
    function flash(s) {
      const cur = { score: num(s.score) ? s.score : null, px: {} };
      const L = s.levels || {};
      ["ES", "SPY"].forEach(sym => { const l = L[sym]; if (l && num(l.p)) cur.px[sym] = { p: l.p, last: l.k === "last" }; });
      if (prev && strip) {
        const mark = (sel, a, b) => {
          if (!num(a) || !num(b) || a === b) return;
          const el = strip.querySelector(sel); if (!el) return;
          el.classList.remove("sl-fu", "sl-fd"); void el.offsetWidth;
          el.classList.add(b > a ? "sl-fu" : "sl-fd");
        };
        mark('[data-px="score"]', prev.score, cur.score);
        ["ES", "SPY"].forEach(sym => {
          const a = prev.px[sym], b = cur.px[sym];
          if (a && b && !b.last) mark('[data-px="' + sym + '"]', a.p, b.p);
        });
      }
      prev = cur;
    }

    function renderOrb(s) {
      [["SPY", "spy"], ["QQQ", "qqq"]].forEach(([id, k]) => {
        const card = document.getElementById("orb" + id), o = s.orb && s.orb[k];
        if (!card) return;
        let row = card.querySelector(".sig-orb");
        if (!o || !(num(o.hi) || num(o.lo) || ORB[o.state])) { if (row) row.remove(); return; }
        if (!row) { row = document.createElement("div"); row.className = "sig-orb"; const ph = card.querySelector(".ph"); if (ph && ph.nextSibling) card.insertBefore(row, ph.nextSibling); else card.appendChild(row); }
        const st = ORB[o.state];
        row.innerHTML = '<span class="sl-live">LIVE</span>' + (st ? '<span class="bd ' + st[1] + '">' + st[0] + "</span>" : "") +
          (num(o.hi) ? '<span class="bd bn">OR H ' + fmt(o.hi) + "</span>" : "") + (num(o.lo) ? '<span class="bd bn">OR L ' + fmt(o.lo) + "</span>" : "");
      });
    }

    function clearOrb() { document.querySelectorAll("#z-orb .sig-orb").forEach(e => e.remove()); }

    function restore() {
      if (!live && !strip && !document.querySelector("#z-orb .sig-orb")) { live = false; return; }
      live = false;
      prev = null;
      if (strip) { strip.remove(); strip = null; }
      clearOrb();
      pill.innerHTML = basePill.html; pill.className = basePill.cls;
      document.documentElement.removeAttribute("data-sig-live");
      emit("clear", null, null);
    }

    function apply(evType, raw) {
      if (fresh(sig)) {
        live = true;
        renderStrip(sig); renderOrb(sig);
        document.documentElement.setAttribute("data-sig-live", "1");
        emit(evType || "sig", sig, raw);
      } else restore();
    }

    function take(s, evType, raw) { sig = (s && typeof s === "object") ? s : null; apply(evType, raw); }

    function onMsg(ev) {
      let m; try { m = JSON.parse(typeof ev.data === "string" ? ev.data : ""); } catch (e) { return; }
      if (!m || typeof m !== "object") return;
      if (m.s && typeof m.s === "object" && window.AttacheIndicative) {
        m = Object.assign({}, m, { s: window.AttacheIndicative.resolveFrame(m.s, Date.now()) });
      }
      if (m.t === "sig") take(m.d, "sig", m);
      else if (m.t === "snap" || m.t === "hb") { take(m.signal, m.t, m); emit("px", fresh(sig) ? sig : null, m); }
      else if (m.t === "tick") emit("tick", fresh(sig) ? sig : null, m);
    }

    function connect() {
      try {
        ws = new WebSocket(WS);
        ws.onopen = () => { tries = 0; };
        ws.onmessage = onMsg;
        ws.onclose = () => { ws = null; sig = null; apply("clear", null); schedule(); };
      } catch (e) { ws = null; schedule(); }
    }
    function schedule() { clearTimeout(retryT); const d = Math.min(30000, 1000 * Math.pow(2, tries++)) + Math.floor(Math.random() * 500); retryT = setTimeout(connect, d); }

    connect();
    setInterval(() => apply("check", null), 5000);
    document.addEventListener("visibilitychange", () => { if (!document.hidden) { apply("vis", null); if (!ws) { clearTimeout(retryT); tries = 0; connect(); } } });
  } catch (e) {}
})();
