/* Site overlay: apply the shared real-time quotes to displayed prices.
   LIVE only when the shared client marks the quote fresh (feed=stream and age about 20s or less).
   Otherwise the price stays, labeled "as of <time> PT". RTY stays hidden. */
(() => {
  try {
    if (window.__attacheRtSite) return;
    window.__attacheRtSite = true;
    const LABELS = { ES: "/ES", NQ: "/NQ", MES: "/MES", MNQ: "/MNQ", SPX: "SPX", SPY: "SPY", QQQ: "QQQ", GC: "/GC", CL: "/CL", BTC: "BTC" };
    const ORDER = ["ES", "NQ", "MES", "MNQ", "SPX", "SPY", "QQQ", "GC", "CL", "BTC"];
    const fmt = (x, d) => x.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
    const dec = s => (s === "GC" || s === "CL" || s === "BTC" ? (s === "BTC" ? 0 : 2) : 2);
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
    function ensureStrip() {
      if (document.getElementById("tabLive")) return null;
      const existing = document.getElementById("rtSite");
      if (existing) {
        const nav = document.getElementById("ub");
        if (nav && nav.parentNode && existing.previousElementSibling !== nav) nav.parentNode.insertBefore(existing, nav.nextSibling);
        return existing;
      }
      const path = location.pathname;
      const want = /\/(fatui|darkpool|gammamap|exposure|indicators|terminal|overnight|command)\/?/.test(path) || /\/(fatui|darkpool|gammamap|exposure|indicators|terminal|overnight|command)$/.test(path);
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
        const p = cell.querySelector(".rt-p") || cell.querySelector(".tl-p");
        const s = cell.querySelector(".rt-s") || cell.querySelector(".tl-k");
        if (!v || !isFinite(v.p)) return;
        const txt = fmt(v.p, dec(k));
        if (p && p.textContent !== txt) p.textContent = txt;
        if (s) {
          const st = statusText(v);
          s.hidden = false;
          if (s.textContent !== st) s.textContent = st;
          s.style.color = v.fresh ? "#3ddc5c" : "#857d6a";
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
        const txt = fmt(v.p, d);
        if (p && p.textContent !== txt) p.textContent = txt;
        if (tag) {
          tag.hidden = false;
          const st = v.fresh ? "LIVE" : ("as of " + clock(v.t));
          tag.className = "tl-k";
          if (tag.textContent !== st) tag.textContent = st;
          tag.style.color = v.fresh ? "#3ddc5c" : "#857d6a";
        }
        if (v.fresh) anyFresh = true;
      });
      el.classList.toggle("on", anyFresh);
    }
    function paintLiveTrades() {
      document.querySelectorAll(".ltb-q").forEach(card => {
        const name = (card.querySelector(".ins") || {}).textContent || "";
        const sym = name.replace("/", "").trim().toUpperCase();
        const key = sym === "MES" || sym === "MNQ" || sym === "ES" || sym === "NQ" || sym === "SPX" || sym === "SPY" || sym === "QQQ" ? sym : null;
        if (!key) return;
        const v = quote(key);
        if (!v || !isFinite(v.p)) return;
        const px = card.querySelector(".ltb-qp");
        const tm = card.querySelector(".ltb-qt");
        const pill = card.querySelector(".ltb-lv");
        const txt = fmt(v.p, 2);
        if (px && px.textContent !== txt) px.textContent = txt;
        if (v.fresh) {
          card.classList.remove("st");
          if (!pill) {
            const hd = card.querySelector(".ltb-qh");
            if (hd) hd.insertAdjacentHTML("beforeend", '<span class="ltb-pill ltb-lv">LIVE</span>');
          }
          if (tm) tm.textContent = clock(v.t);
        } else {
          card.classList.add("st");
          if (pill) pill.remove();
          if (tm) tm.textContent = "as of " + clock(v.t);
        }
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
        const d = key === "BTC" ? 2 : 2;
        const price = fmt(v.p, d);
        const next = t.replace(/^(ES|NQ|SPY|QQQ|GOLD|WTI|BTC|SPX|CL)\s+[0-9,]+\.?[0-9]*/, m[1] + " " + price);
        if (next !== t && btn.childNodes.length <= 3) btn.textContent = next;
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
          if (b) b.textContent = fmt(v.p, 2);
          let tag = el.querySelector(".rt-asof");
          if (!tag) { tag = document.createElement("span"); tag.className = "rt-asof"; tag.style.marginLeft = "6px"; el.appendChild(tag); }
          tag.textContent = statusText(v);
          tag.style.color = v.fresh ? "#3ddc5c" : "#857d6a";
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
            tag.textContent = sym + " " + fmt(v.p, 2) + " · " + statusText(v);
            tag.style.color = v.fresh ? "#3ddc5c" : "#857d6a";
          }
        }
      }
    }

    function setText(el, txt) { if (el && el.textContent !== txt) el.textContent = txt; }
    function paintTerminalRows() {
      if (!/terminal/.test(location.pathname)) return;
      document.querySelectorAll("tr.r[data-k], #tape .i[data-k], #scc .r[data-k]").forEach(el => {
        const RT = window.AttacheFuturesRT;
        const rt = RT && RT.rootOf ? RT.rootOf(el.getAttribute("data-k")) : null;
        if (!rt || rt === "RTY" || rt === "VIX") return;
        const v = quote(rt);
        if (!v || !isFinite(v.p)) return;
        const tape = el.matches("#tape .i");
        const pxEl = tape ? (el.querySelector(".tl-px") || el) : (el.children[1] || null);
        if (!pxEl) return;
        const d = rt === "BTC" ? 0 : 2;
        const txt = fmt(v.p, d);
        if (tape) {
          const node = el.querySelector(".tl-px");
          if (node) setText(node, txt);
        } else if (pxEl) {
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
        if (["ES","NQ","MES","MNQ","SPX","SPY","QQQ","GC","CL","BTC"].indexOf(code) < 0) return;
        const v = quote(code);
        if (!v || !isFinite(v.p)) return;
        const last = tr.children[2];
        if (!last) return;
        const d = code === "BTC" ? 0 : (code === "CL" ? 2 : 2);
        setText(last, fmt(v.p, d));
        const asof = tr.children[tr.children.length - 1];
        if (asof && asof.classList.contains("m")) setText(asof, v.fresh ? "LIVE" : ("as of " + clock(v.t)));
      });
      document.querySelectorAll("tr.px").forEach(tr => {
        const td = tr.children[0];
        if (!td) return;
        const table = tr.closest("table");
        const head = table && table.querySelector("th");
        const code = head ? head.textContent.trim().toUpperCase() : "";
        if (["ES","NQ","BTC","GC","CL","SPX","SPY","QQQ"].indexOf(code) < 0) return;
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
        tag.textContent = sym + " " + fmt(v.p, 2) + " · " + statusText(v);
        tag.style.color = v.fresh ? "#3ddc5c" : "#857d6a";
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
      if (/^Spot /.test(txt)) {
        const next = txt.replace(/^Spot [0-9,.]+/, "Spot " + fmt(v.p, 2));
        setText(lbl, next);
      }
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
        if (priceNode) setText(priceNode, fmt(v.p, key === "BTC" ? 2 : 2));
      });
      const ind = document.querySelector(".fc-indicative");
      if (ind) {
        const v = quote("ES");
        if (v && v.fresh) {
          ind.textContent = "LIVE";
          const parent = ind.parentNode;
          if (parent && /after-hours proxy/.test(parent.textContent || "")) {
            parent.childNodes.forEach(n => {
              if (n.nodeType === 3 && /after-hours proxy/.test(n.textContent || "")) n.textContent = " · real-time prices";
            });
          }
        }
      }
    }

    function apply() {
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
    }
    function boot() {
      const RT = window.AttacheFuturesRT;
      if (RT && RT.subscribe) RT.subscribe(apply);
      apply();
      setInterval(apply, 1000);
      let busy = false;
      new MutationObserver(() => {
        if (busy) return;
        busy = true;
        try { apply(); } finally { busy = false; }
      }).observe(document.documentElement, { childList: true, subtree: true, characterData: true });
    }
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
    else boot();
  } catch (e) {}
})();
