// Attaché Daily / Weekly live price strip. One live-stream connection per tab.
// Shows /ES, /NQ, SPY, QQQ, /GC and BTC at the top of the plan. Post-RTH prices mapped from the
// 24/7 indicative basis (indicative_basis.js) are labeled INDICATIVE; a quote tagged "last" is labeled LAST.
// The strip never writes into the plan: every official close printed on the page stays exactly as built.
// Pauses (closes the connection) while the tab is hidden and reconnects when it is shown again.
(() => {
  try {
    if (!window.WebSocket || window.__attacheTabLive) return;
    window.__attacheTabLive = true;
    const WS = "wss://attache-tick.shlomoyuckenfutz.workers.dev/v1/ws";
    const FRESH = 90000;
    const SYMS = [["ES", "/ES", 2], ["NQ", "/NQ", 2], ["MES", "/MES", 2], ["MNQ", "/MNQ", 2], ["SPY", "SPY", 2], ["QQQ", "QQQ", 2], ["GC", "/GC", 1], ["CL", "/CL", 2], ["BTC", "BTC", 0]];
    const num = x => typeof x === "number" && isFinite(x);
    const S = {}, PREV = {};
    let ws = null, tries = 0, retryT = 0, lastMsg = 0, paused = false, strip = null;

    const css = document.createElement("style");
    css.id = "tabLiveCss";
    css.textContent =
      "#tabLive{display:flex;flex-wrap:wrap;align-items:center;gap:6px 8px;margin:8px 10px;padding:6px 10px;border:1px solid #3a2c00;border-left:3px solid #ffb000;background:#0b0a06;font:12px/1.4 'IBM Plex Mono',ui-monospace,monospace;color:#e6e0cc;max-width:100%;box-sizing:border-box}" +
      "#tabLive .tl-h{display:inline-flex;align-items:center;gap:5px;font-weight:700;letter-spacing:.12em;font-size:10.5px;color:#857d6a;margin-right:4px}" +
      "#tabLive .tl-h i{width:7px;height:7px;border-radius:50%;background:#666;flex:none}" +
      "#tabLive.on .tl-h{color:#3ddc5c}#tabLive.on .tl-h i{background:#3ddc5c;box-shadow:0 0 6px #3ddc5c;animation:tlvP 1.6s ease-in-out infinite}" +
      "@keyframes tlvP{50%{opacity:.35}}" +
      "#tabLive .tl-c{display:inline-flex;align-items:baseline;gap:5px;padding:2px 7px;border:1px solid #232323;border-radius:4px;background:#050505;white-space:nowrap}" +
      "#tabLive .tl-s{color:#ffb000;font-weight:700}" +
      "#tabLive .tl-p{font-weight:700;border-radius:2px;padding:0 2px;font-variant-numeric:tabular-nums}" +
      "#tabLive .tl-k{font-size:9px;letter-spacing:.06em;padding:0 3px;border:1px solid #333;border-radius:3px;color:#857d6a}" +
      "#tabLive .tl-k.ind{border-color:rgba(255,176,0,.55);background:rgba(255,176,0,.14);color:#ffb000;font-weight:700}" +
      "#tabLive .tl-n{flex-basis:100%;color:#857d6a;font-size:10.5px}" +
      "#tabLive .tl-fu{animation:tlvU .75s ease-out}#tabLive .tl-fd{animation:tlvD .75s ease-out}" +
      "@keyframes tlvU{0%{background-color:#1658b8;color:#fff}100%{background-color:transparent}}" +
      "@keyframes tlvD{0%{background-color:#c8232c;color:#fff}100%{background-color:transparent}}" +
      "@media(max-width:700px){#tabLive{margin:8px 6px;padding:6px 8px;gap:5px 6px}#tabLive .tl-c{padding:2px 5px}}";
    document.head.appendChild(css);

    function mount() {
      if (strip && strip.isConnected) return strip;
      strip = document.getElementById("tabLive");
      if (strip) return strip;
      strip = document.createElement("div");
      strip.id = "tabLive";
      strip.setAttribute("role", "status");
      strip.setAttribute("aria-live", "off");
      strip.innerHTML = '<span class="tl-h"><i></i><span class="tl-ht">LIVE PRICES</span></span>' +
        SYMS.map(([k, lab]) => '<span class="tl-c" data-k="' + k + '"><span class="tl-s">' + lab + '</span><span class="tl-p">\u2014</span><span class="tl-k" hidden></span></span>').join("") +
        '<span class="tl-n">Live strip only. Every close printed in the plan below is the official close.</span>';
      const main = document.querySelector("main");
      if (main) main.insertBefore(strip, main.firstChild);
      else document.body.appendChild(strip);
      return strip;
    }

    function ptClock(ms) {
      try { return new Date(ms).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: "America/Los_Angeles" }) + " PT"; } catch (e) { return ""; }
    }

    function take(map) {
      if (!map || typeof map !== "object") return;
      const now = Date.now();
      const r = window.AttacheIndicative ? window.AttacheIndicative.resolveFrame(map, now) : map;
      for (const [k, v] of Object.entries(r)) {
        if (!v || typeof v !== "object" || !num(v.p) || v.p <= 0) continue;
        if (k.startsWith("IND:")) continue;
        const ind = v.k === "indicative" || v.fc === "indicative" || !!v.ind;
        S[k] = { p: v.p, t: num(v.t) ? v.t : now, k: ind ? "indicative" : (v.k === "last" ? "last" : "live"), rx: now };
      }
      lastMsg = now;
    }

    function render(flash) {
      const el = mount();
      const now = Date.now();
      let any = false, newest = 0;
      for (const [k, , d] of SYMS) {
        const cell = el.querySelector('.tl-c[data-k="' + k + '"]');
        if (!cell) continue;
        const p = cell.querySelector(".tl-p"), tag = cell.querySelector(".tl-k");
        let v = S[k], rv = null;
        try { const RT = window.AttacheFuturesRT; rv = RT && RT.get ? RT.get(k) : null; } catch (e) {}
        if (rv && typeof rv.p === "number" && isFinite(rv.p) && rv.p > 0) {
          v = { p: rv.p, t: rv.t, k: rv.fresh ? "live" : "asof", rx: now, fresh: !!rv.fresh };
        }
        const ok = v && !paused && (v.k === "asof" || v.k !== "live" || now - v.rx <= FRESH) && ((v.k === "asof" || (v.k === "live" && rv)) ? true : now - lastMsg <= FRESH);
        if (!ok) {
          if (p.textContent !== "\u2014") p.textContent = "\u2014";
          tag.hidden = true;
          delete PREV[k];
          continue;
        }
        any = true;
        if (v.t > newest && v.k !== "last") newest = v.t;
        const txt = v.p.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
        const prev = PREV[k];
        if (p.textContent !== txt) p.textContent = txt;
        if (flash && num(prev) && prev !== v.p) {
          p.classList.remove("tl-fu", "tl-fd");
          void p.offsetWidth;
          p.classList.add(v.p > prev ? "tl-fu" : "tl-fd");
        }
        PREV[k] = v.p;
        if (v.k === "indicative") { if (tag.hidden) tag.hidden = false; if (tag.className !== "tl-k ind") tag.className = "tl-k ind"; if (tag.textContent !== "INDICATIVE") tag.textContent = "INDICATIVE"; }
        else if (v.k === "last") { const lt = "LAST" + (v.t > 1e12 ? " " + ptClock(v.t) : ""); if (tag.hidden) tag.hidden = false; if (tag.className !== "tl-k") tag.className = "tl-k"; if (tag.textContent !== lt) tag.textContent = lt; }
        else if (v.k === "asof") { const at = "as of " + ptClock(v.t); if (tag.hidden) tag.hidden = false; if (tag.className !== "tl-k") tag.className = "tl-k"; if (tag.textContent !== at) tag.textContent = at; if (tag.style.color !== "rgb(133, 125, 106)") tag.style.color = "rgb(133, 125, 106)"; }
        else if (rv && rv.fresh) { if (tag.hidden) tag.hidden = false; if (tag.className !== "tl-k") tag.className = "tl-k"; if (tag.textContent !== "LIVE") tag.textContent = "LIVE"; if (tag.style.color !== "rgb(61, 220, 92)") tag.style.color = "rgb(61, 220, 92)"; }
        else if (!tag.hidden) tag.hidden = true;
      }
      el.classList.toggle("on", any);
      const h = el.querySelector(".tl-ht");
      const ht = paused ? "LIVE PRICES \u00b7 PAUSED" : any ? "LIVE PRICES" + (newest ? " \u00b7 " + ptClock(newest) : "") : "LIVE PRICES \u00b7 WAITING";
      if (h && h.textContent !== ht) h.textContent = ht;
    }

    function onMsg(ev) {
      let m; try { m = JSON.parse(typeof ev.data === "string" ? ev.data : ""); } catch (e) { return; }
      if (!m || typeof m !== "object") return;
      if ((m.t === "snap" || m.t === "tick" || m.t === "hb") && m.s) { take(m.s); render(m.t === "tick"); }
    }
    function connect() {
      if (paused || ws || document.hidden) return;
      try {
        ws = new WebSocket(WS);
        ws.onopen = () => { tries = 0; };
        ws.onmessage = onMsg;
        ws.onclose = () => { ws = null; render(false); schedule(); };
        ws.onerror = () => { try { ws && ws.close(); } catch (e) {} };
      } catch (e) { ws = null; schedule(); }
    }
    function schedule() {
      clearTimeout(retryT);
      if (paused || document.hidden) return;
      const d = Math.min(30000, 1000 * Math.pow(2, tries++)) + Math.floor(Math.random() * 500);
      retryT = setTimeout(connect, d);
    }
    function pause() {
      paused = true;
      clearTimeout(retryT);
      const w = ws; ws = null;
      if (w) { try { w.onclose = null; w.close(); } catch (e) {} }
      render(false);
    }
    function resume() {
      paused = false;
      tries = 0;
      connect();
      render(false);
    }
    document.addEventListener("visibilitychange", () => { if (document.hidden) pause(); else resume(); });
    window.addEventListener("pagehide", pause);
    window.addEventListener("pageshow", () => { if (!document.hidden) resume(); });

    let rafId = 0;
    function scheduleRender(flash) {
      if (rafId || document.hidden) return;
      rafId = requestAnimationFrame(() => { rafId = 0; render(!!flash); });
    }
    mount();
    function bootRT() {
      try {
        if (window.AttacheFuturesRT && window.AttacheFuturesRT.subscribe) {
          window.AttacheFuturesRT.subscribe(() => scheduleRender(false));
          scheduleRender(false);
          return true;
        }
      } catch (e) {}
      return false;
    }
    function startFallback() {
      if (!bootRT()) {
        setTimeout(() => {
          if (!bootRT()) {
            if (document.hidden) pause(); else connect();
            setInterval(() => { if (!document.hidden) scheduleRender(false); }, 5000);
          }
        }, 250);
      }
    }
    if (!bootRT()) {
      if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", startFallback, { once: true });
      else startFallback();
    }
    window.__attacheTabLiveState = () => ({ open: !!ws && ws.readyState === 1, paused, conns: window.__attacheTabLiveConns || 0 });
  } catch (e) {}
})();
