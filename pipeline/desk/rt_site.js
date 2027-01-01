/* Site overlay: apply the shared real-time quotes to displayed prices.
   LIVE only when the shared client marks the quote fresh (feed=stream and age about 20s or less).
   Otherwise the Schwab last is shown with "as of <time> PT". RTY stays hidden.
   Rendering is coalesced, DOM writes happen only when the text changed, and this file never observes
   its own mutations. The Dec 31 overlay froze pages because a MutationObserver on characterData
   re-entered apply() after apply() wrote textContent. */
(() => {
  try {
    if (window.__attacheRtSite) return;
    window.__attacheRtSite = true;
    const LABELS = { ES: "/ES", NQ: "/NQ", MES: "/MES", MNQ: "/MNQ", SPX: "SPX", SPY: "SPY", QQQ: "QQQ", GC: "/GC", CL: "/CL", BTC: "BTC" };
    const ORDER = ["ES", "NQ", "MES", "MNQ", "SPX", "SPY", "QQQ", "GC", "CL", "BTC"];
    const MIN_MS = 250;
    const fmt = (x, d) => x.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
    const dec = s => (s === "BTC" ? 0 : 2);
    function clock(ms) {
      try { return new Date(ms).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: "America/Los_Angeles" }) + " PT"; }
      catch (e) { return ""; }
    }
    function quote(sym) {
      const RT = window.AttacheFuturesRT;
      if (!RT || !RT.get) return null;
      return RT.get(sym);
    }
    function statusText(v) {
      if (!v) return "";
      if (v.fresh) return "LIVE";
      return "as of " + clock(v.t);
    }
    function setText(el, txt) { if (el && el.textContent !== txt) el.textContent = txt; }
    function setHTML(el, html) { if (el && el.innerHTML !== html) el.innerHTML = html; }

    function ensureStrip() {
      if (document.getElementById("tabLive")) return null;
      const existing = document.getElementById("rtSite");
      if (existing) return existing;
      const path = location.pathname;
      const want = /\/(fatui|darkpool|gammamap|exposure|indicators|terminal|overnight|command|live-trades)(\/|$)/.test(path)
        || /\/(fatui|darkpool|gammamap|exposure|indicators|terminal|overnight|command|live-trades)$/.test(path);
      if (!want) return null;
      const el = document.createElement("div");
      el.id = "rtSite";
      el.setAttribute("role", "status");
      el.style.cssText = "display:flex;flex-wrap:wrap;gap:6px 8px;align-items:center;margin:8px 10px;padding:6px 10px;border:1px solid #3a2c00;border-left:3px solid #ffb000;background:#0b0a06;color:#e6e0cc;font:12px/1.4 'IBM Plex Mono',ui-monospace,monospace;max-width:100%;box-sizing:border-box";
      el.innerHTML = '<span class="rt-h" style="color:#857d6a;font-weight:700;letter-spacing:.12em;font-size:10.5px">PRICES</span>' +
        ORDER.map(k => '<span class="rt-c" data-k="' + k + '" style="display:inline-flex;gap:5px;align-items:baseline;padding:2px 7px;border:1px solid #232323;border-radius:4px;white-space:nowrap"><span style="color:#ffb000;font-weight:700">' + LABELS[k] + '</span><span class="rt-p">—</span><span class="rt-s" style="font-size:9px;color:#857d6a"></span></span>').join("");
      const nav = document.getElementById("ub");
      if (nav && nav.parentNode) nav.parentNode.insertBefore(el, nav.nextSibling);
      else {
        const main = document.querySelector("main") || document.body;
        main.insertBefore(el, main.firstChild);
      }
      return el;
    }
    function paintStrip(el) {
      if (!el) return;
      ORDER.forEach(k => {
        const cell = el.querySelector('[data-k="' + k + '"]');
        if (!cell) return;
        const v = quote(k);
        const p = cell.querySelector(".rt-p");
        const s = cell.querySelector(".rt-s");
        if (!v || !isFinite(v.p)) return;
        setText(p, fmt(v.p, dec(k)));
        if (s) {
          const st = statusText(v);
          s.hidden = false;
          setText(s, st);
          const color = v.fresh ? "#3ddc5c" : "#857d6a";
          if (s.style.color !== color) s.style.color = color;
        }
      });
    }
    function paintTabLive() {
      const el = document.getElementById("tabLive");
      if (!el) return;
      const map = { ES: "ES", NQ: "NQ", SPY: "SPY", QQQ: "QQQ", GC: "GC", BTC: "BTC", SPX: "SPX", CL: "CL" };
      let anyFresh = false;
      Object.keys(map).forEach(k => {
        const cell = el.querySelector('.tl-c[data-k="' + k + '"]');
        if (!cell) return;
        const v = quote(map[k]);
        if (!v || !isFinite(v.p)) return;
        const p = cell.querySelector(".tl-p");
        const tag = cell.querySelector(".tl-k");
        const d = k === "BTC" ? 0 : (k === "GC" ? 1 : 2);
        setText(p, fmt(v.p, d));
        if (tag) {
          tag.hidden = false;
          const st = v.fresh ? "LIVE" : ("as of " + clock(v.t));
          if (tag.className !== "tl-k") tag.className = "tl-k";
          setText(tag, st);
          const color = v.fresh ? "#3ddc5c" : "#857d6a";
          if (tag.style.color !== color) tag.style.color = color;
        }
        if (v.fresh) anyFresh = true;
      });
      if (el.classList.contains("on") !== anyFresh) el.classList.toggle("on", anyFresh);
    }
    function paintLiveTrades() {
      document.querySelectorAll(".ltb-q").forEach(card => {
        const name = (card.querySelector(".ins") || {}).textContent || "";
        const raw = name.replace("/", "").trim().toUpperCase();
        const key = ({ MES: "MES", MNQ: "MNQ", ES: "ES", NQ: "NQ", SPX: "SPX", SPY: "SPY", QQQ: "QQQ", GC: "GC", CL: "CL", BTC: "BTC" })[raw] || null;
        if (!key) return;
        const v = quote(key);
        if (!v || !isFinite(v.p)) return;
        const px = card.querySelector(".ltb-qp");
        const tm = card.querySelector(".ltb-qt");
        const pill = card.querySelector(".ltb-lv");
        setText(px, fmt(v.p, key === "BTC" ? 0 : 2));
        if (v.fresh) {
          card.classList.remove("st");
          if (!pill) {
            const hd = card.querySelector(".ltb-qh");
            if (hd) hd.insertAdjacentHTML("beforeend", '<span class="ltb-pill ltb-lv">LIVE</span>');
          }
          setText(tm, clock(v.t));
        } else {
          card.classList.add("st");
          if (pill) pill.remove();
          setText(tm, "as of " + clock(v.t));
        }
        card.setAttribute("data-rt", "1");
      });
    }
    function paintFatui() {
      document.querySelectorAll("button").forEach(btn => {
        const t = (btn.textContent || "").trim();
        const m = t.match(/^(ES|NQ|SPY|QQQ|GOLD|WTI|BTC|SPX|CL)\b/);
        if (!m) return;
        const key = m[1] === "GOLD" ? "GC" : m[1] === "WTI" ? "CL" : m[1];
        const v = quote(key);
        if (!v || !isFinite(v.p)) return;
        const price = fmt(v.p, 2);
        const next = t.replace(/^(ES|NQ|SPY|QQQ|GOLD|WTI|BTC|SPX|CL)\s+[0-9,]+\.?[0-9]*/, m[1] + " " + price);
        if (next !== t && btn.childNodes.length <= 3) setText(btn, next);
      });
    }
    function paintSpotText() {
      const path = location.pathname;
      if (/darkpool/.test(path)) {
        const v = quote("SPY");
        if (!v || !isFinite(v.p)) return;
        document.querySelectorAll(".dh").forEach(el => {
          if (!/DARK POOL POSITION/.test(el.textContent || "")) return;
          const b = el.querySelector("b[style]");
          if (b) setText(b, fmt(v.p, 2));
          let tag = el.querySelector(".rt-asof");
          if (!tag) { tag = document.createElement("span"); tag.className = "rt-asof"; tag.style.marginLeft = "6px"; el.appendChild(tag); }
          setText(tag, statusText(v));
          const color = v.fresh ? "#3ddc5c" : "#857d6a";
          if (tag.style.color !== color) tag.style.color = color;
        });
      }
      if (/exposure/.test(path)) {
        const head = document.querySelector(".ant-head");
        if (head) {
          const label = (head.textContent || "").split("·")[0] || "";
          const sym = /QQQ/.test(label) ? "QQQ" : /SPX/.test(label) ? "SPX" : /SPY/.test(label) ? "SPY" : null;
          const v = sym && quote(sym);
          if (v && isFinite(v.p)) {
            let tag = document.getElementById("rtHeatSpot");
            if (!tag) { tag = document.createElement("span"); tag.id = "rtHeatSpot"; tag.style.marginLeft = "8px"; head.appendChild(tag); }
            setText(tag, sym + " " + fmt(v.p, 2) + " · " + statusText(v));
            const color = v.fresh ? "#3ddc5c" : "#857d6a";
            if (tag.style.color !== color) tag.style.color = color;
          }
        }
      }
    }
    function paintTerminalRows() {
      if (!/terminal/.test(location.pathname)) return;
      document.querySelectorAll("tr.r[data-k], #tape .i[data-k], #scc .r[data-k]").forEach(el => {
        const RT = window.AttacheFuturesRT;
        const rt = RT && RT.rootOf ? RT.rootOf(el.getAttribute("data-k")) : null;
        if (!rt || rt === "RTY" || rt === "VIX") return;
        const v = quote(rt);
        if (!v || !isFinite(v.p)) return;
        const tape = el.matches("#tape .i");
        const d = rt === "BTC" ? 0 : 2;
        const txt = fmt(v.p, d);
        if (tape) {
          const node = el.querySelector(".tl-px");
          if (node) setText(node, txt);
        } else {
          const pxEl = el.children[1] || null;
          if (!pxEl) return;
          const cur = pxEl.textContent.trim();
          if (cur.replace(/[^0-9.]/g, "") !== txt.replace(/,/g, "")) setText(pxEl, txt);
        }
      });
    }
    function paintOvernight() {
      if (!/overnight/.test(location.pathname)) return;
      document.querySelectorAll("table tbody tr").forEach(tr => {
        const c0 = tr.children[0];
        if (!c0 || tr.children.length < 5) return;
        const code = c0.textContent.trim().toUpperCase();
        if (["ES", "NQ", "MES", "MNQ", "SPX", "SPY", "QQQ", "GC", "CL", "BTC"].indexOf(code) < 0) return;
        const v = quote(code);
        if (!v || !isFinite(v.p)) return;
        const last = tr.children[2];
        if (!last) return;
        setText(last, fmt(v.p, code === "BTC" ? 0 : 2));
        const asof = tr.children[tr.children.length - 1];
        if (asof && asof.classList.contains("m")) setText(asof, v.fresh ? "LIVE" : ("as of " + clock(v.t)));
      });
      document.querySelectorAll("tr.px").forEach(tr => {
        const td = tr.children[0];
        if (!td) return;
        const table = tr.closest("table");
        const head = table && table.querySelector("th");
        const code = head ? head.textContent.trim().toUpperCase() : "";
        if (["ES", "NQ", "BTC", "GC", "CL", "SPX", "SPY", "QQQ"].indexOf(code) < 0) return;
        const v = quote(code);
        if (!v || !isFinite(v.p)) return;
        setText(td, fmt(v.p, code === "BTC" ? 0 : 2));
      });
    }
    function paintGamma() {
      if (!/gammamap/.test(location.pathname)) return;
      document.querySelectorAll("tr.spot").forEach(tr => {
        const box = tr.closest(".tk") || tr.parentElement;
        const h = box && box.querySelector("h2");
        let sym = h ? (h.childNodes[0].textContent || h.textContent || "").trim().split(/\s+/)[0].toUpperCase() : "";
        if (sym === "NDX") sym = "NQ";
        if (["ES", "NQ", "SPX", "SPY", "QQQ"].indexOf(sym) < 0) return;
        const v = quote(sym);
        if (!v || !isFinite(v.p)) return;
        let tag = tr.querySelector(".rt-live");
        if (!tag) {
          tag = document.createElement("span");
          tag.className = "rt-live";
          tag.style.marginLeft = "8px";
          const cell = tr.children[1] || tr.children[0];
          if (cell) cell.appendChild(tag);
        }
        setText(tag, sym + " " + fmt(v.p, 2) + " · " + statusText(v));
        const color = v.fresh ? "#3ddc5c" : "#857d6a";
        if (tag.style.color !== color) tag.style.color = color;
      });
    }
    function paintHeat() {
      if (!/exposure/.test(location.pathname)) return;
      const lbl = document.getElementById("hmRangeLbl");
      if (!lbl) return;
      const head = document.querySelector(".ant-head");
      const label = ((head && head.textContent) || "") + " " + (lbl.textContent || "");
      const sym = /QQQ/.test(label) ? "QQQ" : /SPX/.test(label) ? "SPX" : "SPY";
      const v = quote(sym);
      if (!v || !isFinite(v.p)) return;
      const txt = lbl.textContent || "";
      if (/^Spot /.test(txt)) setText(lbl, txt.replace(/^Spot [0-9,.]+/, "Spot " + fmt(v.p, 2)));
    }
    function paintFatuiQuotes() {
      if (!/fatui/.test(location.pathname)) return;
      document.querySelectorAll("#quoteLeft, #quoteRight, .quote").forEach(box => {
        const t = box.textContent || "";
        const m = t.match(/\b(SPY|QQQ|SPX|ES|NQ|GOLD|WTI|BTC|CL)\b/);
        if (!m) return;
        const key = m[1] === "GOLD" ? "GC" : m[1] === "WTI" ? "CL" : m[1];
        const v = quote(key);
        if (!v || !isFinite(v.p)) return;
        const priceNode = [...box.querySelectorAll("*")].find(n => n.children.length === 0 && /^[0-9,]+\.[0-9]+$/.test((n.textContent || "").trim()));
        if (priceNode) setText(priceNode, fmt(v.p, 2));
      });
      const ind = document.querySelector(".fc-indicative");
      if (ind) {
        const v = quote("ES");
        if (v && v.fresh) setText(ind, "LIVE");
      }
    }
    function paintPositions() {
      /* Open-position P/L is owned by live_trades_board.js via AttacheFuturesRT.subscribe.
         This painter only refreshes the mark if a card is present and the board has not claimed it. */
      if (!/live-trades/.test(location.pathname)) return;
      document.querySelectorAll(".pc[data-id]").forEach(card => {
        if (card.getAttribute("data-rt-board") === "1") return;
        const ins = ((card.querySelector(".ins") || {}).textContent || "").toUpperCase();
        let key = null;
        if (/\bMNQ\b|\/MNQ/.test(ins)) key = "MNQ";
        else if (/\bMES\b|\/MES/.test(ins)) key = "MES";
        else if (/\bNQ\b|\/NQ/.test(ins)) key = "NQ";
        else if (/\bES\b|\/ES/.test(ins)) key = "ES";
        else if (/\bSPX\b/.test(ins)) key = "SPX";
        else if (/\bSPY\b/.test(ins)) key = "SPY";
        else if (/\bQQQ\b/.test(ins)) key = "QQQ";
        if (!key) return;
        const v = quote(key);
        if (!v || !isFinite(v.p)) return;
        const mark = card.querySelector('[data-pc="mark"]');
        setText(mark, fmt(v.p, 2));
      });
    }

    function apply() {
      if (document.hidden) return;
      try { paintTabLive(); } catch (e) {}
      try { paintStrip(ensureStrip()); } catch (e) {}
      try { paintLiveTrades(); } catch (e) {}
      try { paintFatui(); } catch (e) {}
      try { paintSpotText(); } catch (e) {}
      try { paintTerminalRows(); } catch (e) {}
      try { paintOvernight(); } catch (e) {}
      try { paintGamma(); } catch (e) {}
      try { paintHeat(); } catch (e) {}
      try { paintFatuiQuotes(); } catch (e) {}
      try { paintPositions(); } catch (e) {}
    }

    let queued = 0, lastApply = 0, timer = 0;
    function schedule() {
      if (document.hidden || queued) return;
      queued = 1;
      const wait = Math.max(0, MIN_MS - (Date.now() - lastApply));
      timer = setTimeout(() => {
        queued = 0;
        lastApply = Date.now();
        apply();
      }, wait);
    }
    function boot() {
      const RT = window.AttacheFuturesRT;
      if (RT && RT.subscribe) RT.subscribe(schedule);
      apply();
      setInterval(schedule, 1000);
      document.addEventListener("visibilitychange", () => { if (!document.hidden) schedule(); });
    }
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
    else boot();
  } catch (e) {}
})();
