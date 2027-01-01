/* Site overlay: apply the shared real-time quotes to displayed prices.
   No MutationObserver; batched in requestAnimationFrame; writes DOM only when values change.
   LIVE only when the shared client marks the quote fresh (feed=stream and age about 20s or less).
   Otherwise the price stays, labeled "as of <time> PT". RTY stays hidden. */
(() => {
  try {
    if (window.__attacheRtSite) return;
    window.__attacheRtSite = true;
    const LABELS = { ES: "/ES", NQ: "/NQ", MES: "/MES", MNQ: "/MNQ", SPX: "SPX", SPY: "SPY", QQQ: "QQQ", GC: "/GC", CL: "/CL", BTC: "BTC" };
    const ORDER = ["ES", "NQ", "MES", "MNQ", "SPX", "SPY", "QQQ", "GC", "CL", "BTC"];
    const PATH = location.pathname || "";
    const IS_FATUI = /\/fatui(\/|$)/.test(PATH);
    const IS_DP = /\/darkpool(\/|$)/.test(PATH);
    const IS_HEAT = /\/exposure(\/|$)/.test(PATH);
    const IS_GAMMA = /\/gammamap(\/|$)/.test(PATH);
    const IS_LT = /\/live-trades(\/|$)/.test(PATH);
    const IS_TERM = /\/terminal(\/|$)/.test(PATH);
    const IS_ON = /\/overnight(\/|$)/.test(PATH);
    const WANT_STRIP = /\/(fatui|darkpool|gammamap|exposure|indicators|terminal|overnight|command)(\/|$)/.test(PATH);

    const TMF = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone: "America/Los_Angeles" });
    const fmt = (x, d) => x.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
    const dec = s => (s === "BTC" ? 0 : 2);
    function clock(ms) {
      try { return TMF.format(new Date(ms)) + " PT"; } catch (e) { return ""; }
    }
    function quote(sym) {
      try {
        const RT = window.AttacheFuturesRT;
        return (RT && RT.get) ? RT.get(sym) : null;
      } catch (e) { return null; }
    }
    function statusText(v) {
      if (!v) return "";
      return v.fresh ? "LIVE" : ("as of " + clock(v.t));
    }
    function setText(el, txt) { if (el && el.textContent !== txt) el.textContent = txt; }
    function setColor(el, col) { if (el && el.style.color !== col) el.style.color = col; }

    let stripEl = null;
    let stripCells = null;
    function ensureStrip() {
      if (!WANT_STRIP || document.getElementById("tabLive")) return null;
      if (stripEl && stripEl.isConnected) return stripEl;
      let el = document.getElementById("rtSite");
      if (!el) {
        el = document.createElement("div");
        el.id = "rtSite";
        el.setAttribute("role", "status");
        el.style.cssText = "display:flex;flex-wrap:wrap;gap:6px 8px;align-items:center;margin:8px 10px;padding:6px 10px;border:1px solid #3a2c00;border-left:3px solid #ffb000;background:#0b0a06;color:#e6e0cc;font:12px/1.4 'IBM Plex Mono',ui-monospace,monospace;max-width:100%;box-sizing:border-box";
        el.innerHTML = '<span class="rt-h" style="color:#857d6a;font-weight:700;letter-spacing:.12em;font-size:10.5px">PRICES</span>' +
          ORDER.map(k => '<span class="rt-c" data-k="' + k + '" style="display:inline-flex;gap:5px;align-items:baseline;padding:2px 7px;border:1px solid #232323;border-radius:4px;white-space:nowrap"><span style="color:#ffb000;font-weight:700">' + LABELS[k] + '</span><span class="rt-p">—</span><span class="rt-s" style="font-size:9px;color:#857d6a"></span></span>').join("");
      }
      const nav = document.getElementById("ub");
      if (nav && nav.parentNode) {
        if (el.previousElementSibling !== nav) nav.parentNode.insertBefore(el, nav.nextSibling);
      } else if (!el.isConnected) {
        const main = document.querySelector("main") || document.body;
        main.insertBefore(el, main.firstChild);
      }
      stripEl = el;
      stripCells = {};
      ORDER.forEach(k => {
        const c = el.querySelector('[data-k="' + k + '"]');
        if (c) stripCells[k] = { p: c.querySelector(".rt-p"), s: c.querySelector(".rt-s") };
      });
      return el;
    }

    function paintStrip() {
      const el = ensureStrip();
      if (!el || !stripCells) return;
      for (let i = 0; i < ORDER.length; i++) {
        const k = ORDER[i], cell = stripCells[k];
        if (!cell) continue;
        const v = quote(k);
        if (!v || !isFinite(v.p)) continue;
        setText(cell.p, fmt(v.p, dec(k)));
        if (cell.s) {
          if (cell.s.hidden) cell.s.hidden = false;
          setText(cell.s, statusText(v));
          setColor(cell.s, v.fresh ? "rgb(61, 220, 92)" : "rgb(133, 125, 106)");
        }
      }
    }

    let tabCells = null;
    function paintTabLive() {
      const el = document.getElementById("tabLive");
      if (!el) return;
      const keys = ["ES", "NQ", "MES", "MNQ", "SPY", "QQQ", "GC", "CL", "BTC", "SPX"];
      if (!tabCells || tabCells._el !== el) {
        tabCells = { _el: el };
        keys.forEach(k => {
          const c = el.querySelector('.tl-c[data-k="' + k + '"]');
          if (c) tabCells[k] = { p: c.querySelector(".tl-p"), tag: c.querySelector(".tl-k") };
        });
      }
      let anyFresh = false;
      for (let i = 0; i < keys.length; i++) {
        const k = keys[i], cell = tabCells[k];
        if (!cell) continue;
        const v = quote(k);
        if (!v || !isFinite(v.p)) continue;
        const d = k === "BTC" ? 0 : (k === "GC" ? 1 : 2);
        setText(cell.p, fmt(v.p, d));
        if (cell.tag) {
          if (cell.tag.hidden) cell.tag.hidden = false;
          if (cell.tag.className !== "tl-k") cell.tag.className = "tl-k";
          setText(cell.tag, statusText(v));
          setColor(cell.tag, v.fresh ? "rgb(61, 220, 92)" : "rgb(133, 125, 106)");
        }
        if (v.fresh) anyFresh = true;
      }
      if (el.classList.contains("on") !== anyFresh) el.classList.toggle("on", anyFresh);
    }

    function paintLiveTrades() {
      if (!IS_LT) return;
      const cards = document.querySelectorAll(".ltb-q");
      for (let i = 0; i < cards.length; i++) {
        const card = cards[i];
        const ins = card.querySelector(".ins");
        const sym = ((ins && ins.textContent) || "").replace("/", "").trim().toUpperCase();
        if (sym !== "MES" && sym !== "MNQ" && sym !== "ES" && sym !== "NQ" && sym !== "SPX" && sym !== "SPY" && sym !== "QQQ") continue;
        const v = quote(sym);
        if (!v || !isFinite(v.p)) continue;
        setText(card.querySelector(".ltb-qp"), fmt(v.p, 2));
        const tm = card.querySelector(".ltb-qt");
        const pill = card.querySelector(".ltb-lv");
        if (v.fresh) {
          if (card.classList.contains("st")) card.classList.remove("st");
          if (!pill) {
            const hd = card.querySelector(".ltb-qh");
            if (hd) hd.insertAdjacentHTML("beforeend", '<span class="ltb-pill ltb-lv">LIVE</span>');
          }
          setText(tm, clock(v.t));
        } else {
          if (!card.classList.contains("st")) card.classList.add("st");
          if (pill) pill.remove();
          setText(tm, "as of " + clock(v.t));
        }
      }
    }

    let fatuiFooterCleaned = false;
    function paintFatui() {
      if (!IS_FATUI) return;
      const btns = document.querySelectorAll("button");
      for (let i = 0; i < btns.length; i++) {
        const btn = btns[i];
        const t = (btn.textContent || "").trim();
        const m = t.match(/^(ES|NQ|SPY|QQQ|GOLD|WTI|BTC|SPX|CL)\b/);
        if (!m) continue;
        const key = m[1] === "GOLD" ? "GC" : m[1] === "WTI" ? "CL" : m[1];
        const v = quote(key);
        if (!v || !isFinite(v.p)) continue;
        const next = t.replace(/^(ES|NQ|SPY|QQQ|GOLD|WTI|BTC|SPX|CL)\s+[0-9,]+\.?[0-9]*/, m[1] + " " + fmt(v.p, dec(key)));
        if (next !== t && btn.childNodes.length <= 3) setText(btn, next);
      }
      const boxes = document.querySelectorAll("#quoteLeft, #quoteRight");
      for (let i = 0; i < boxes.length; i++) {
        const box = boxes[i];
        const m = (box.textContent || "").match(/\b(SPY|QQQ|SPX|ES|NQ|GOLD|WTI|BTC|CL)\b/);
        if (!m) continue;
        const key = m[1] === "GOLD" ? "GC" : m[1] === "WTI" ? "CL" : m[1];
        const v = quote(key);
        if (!v || !isFinite(v.p)) continue;
        const nodes = box.querySelectorAll("span, b, strong, div");
        for (let j = 0; j < nodes.length; j++) {
          const n = nodes[j];
          if (n.children.length === 0 && /^[0-9,]+\.[0-9]+$/.test((n.textContent || "").trim())) {
            setText(n, fmt(v.p, 2));
            break;
          }
        }
      }
      if (!fatuiFooterCleaned) {
        const showing = ORDER.some(k => { const v = quote(k); return v && isFinite(v.p) && v.p > 0; });
        if (showing) {
          const inds = document.querySelectorAll("footer .fc-indicative, .ft .fc-indicative");
          if (inds.length) {
            for (let i = 0; i < inds.length; i++) {
              const ind = inds[i];
              const next = ind.nextSibling;
              if (next && next.nodeType === 3) {
                next.nodeValue = next.nodeValue.replace(/^\s*after-hours proxy \(never replaces official RTH quotes\)/, "").replace(/^\s*·\s*real-time prices/, "");
              }
              const prev = ind.previousSibling;
              if (prev && prev.nodeType === 3) prev.nodeValue = prev.nodeValue.replace(/\s*·\s*$/, "");
              ind.remove();
            }
          }
          fatuiFooterCleaned = true;
        }
      }
    }

    function paintDarkPool() {
      if (!IS_DP) return;
      const v = quote("SPY");
      if (!v || !isFinite(v.p)) return;
      const els = document.querySelectorAll(".dh");
      for (let i = 0; i < els.length; i++) {
        const el = els[i];
        if (!/DARK POOL POSITION/.test(el.textContent || "")) continue;
        setText(el.querySelector("b[style]"), fmt(v.p, 2));
        let tag = el.querySelector(".rt-asof");
        if (!tag) { tag = document.createElement("span"); tag.className = "rt-asof"; tag.style.marginLeft = "6px"; el.appendChild(tag); }
        setText(tag, statusText(v));
        setColor(tag, v.fresh ? "rgb(61, 220, 92)" : "rgb(133, 125, 106)");
      }
    }

    function paintHeat() {
      if (!IS_HEAT) return;
      const head = document.querySelector(".ant-head");
      if (head) {
        const label = (head.textContent || "").split("·")[0] || "";
        const sym = /QQQ/.test(label) ? "QQQ" : /SPX/.test(label) ? "SPX" : /SPY/.test(label) ? "SPY" : null;
        const v = sym && quote(sym);
        if (v && isFinite(v.p)) {
          let tag = document.getElementById("rtHeatSpot");
          if (!tag) { tag = document.createElement("span"); tag.id = "rtHeatSpot"; tag.style.marginLeft = "8px"; head.appendChild(tag); }
          setText(tag, sym + " " + fmt(v.p, 2) + " · " + statusText(v));
          setColor(tag, v.fresh ? "rgb(61, 220, 92)" : "rgb(133, 125, 106)");
        }
      }
      const lbl = document.getElementById("hmRangeLbl");
      if (lbl) {
        const on = document.querySelector(".sym-btn.on, .sb.on, button.on");
        const sym = on && /\b(SPY|QQQ|SPX)\b/.test(on.textContent || "") ? (on.textContent.match(/\b(SPY|QQQ|SPX)\b/)[1]) : "SPY";
        const v = quote(sym);
        if (v && isFinite(v.p)) {
          let tag = document.getElementById("rtHeatLbl");
          if (!tag) { tag = document.createElement("span"); tag.id = "rtHeatLbl"; tag.style.marginLeft = "8px"; lbl.appendChild(tag); }
          setText(tag, sym + " " + fmt(v.p, 2) + " · " + statusText(v));
          setColor(tag, v.fresh ? "rgb(61, 220, 92)" : "rgb(133, 125, 106)");
        }
      }
    }

    function paintGamma() {
      if (!IS_GAMMA) return;
      const rows = document.querySelectorAll("tr.spot");
      for (let i = 0; i < rows.length; i++) {
        const tr = rows[i];
        const txt = tr.textContent || "";
        const m = txt.match(/\b(SPX|SPY|QQQ)\b/);
        const sym = m ? m[1] : (/5\d{2}|6\d{2}|7\d{2}/.test(txt) && !/[4-9],\d{3}/.test(txt) ? "SPY" : "SPX");
        const v = quote(sym);
        if (!v || !isFinite(v.p)) continue;
        let tag = tr.querySelector(".rt-live");
        if (!tag) {
          const td = tr.querySelector("td");
          if (td) { tag = document.createElement("span"); tag.className = "rt-live"; tag.style.marginLeft = "8px"; td.appendChild(tag); }
        }
        if (tag) {
          setText(tag, sym + " " + fmt(v.p, 2) + " · " + statusText(v));
          setColor(tag, v.fresh ? "rgb(61, 220, 92)" : "rgb(133, 125, 106)");
        }
      }
    }

    function paintTerminalRows() {
      if (!IS_TERM) return;
      const RT = window.AttacheFuturesRT;
      const rows = document.querySelectorAll("tr.r[data-k], #tape .i[data-k], #scc .r[data-k]");
      for (let i = 0; i < rows.length; i++) {
        const el = rows[i];
        const rt = RT && RT.rootOf ? RT.rootOf(el.getAttribute("data-k")) : null;
        if (!rt || rt === "RTY" || rt === "VIX") continue;
        const v = quote(rt);
        if (!v || !isFinite(v.p)) continue;
        const txt = fmt(v.p, dec(rt));
        if (el.matches("#tape .i")) {
          setText(el.querySelector(".tl-px"), txt);
        } else {
          const pxEl = el.children[1] || null;
          if (!pxEl) continue;
          const cur = (pxEl.textContent || "").trim();
          if (cur.replace(/[^0-9.]/g, "") !== txt.replace(/,/g, "")) setText(pxEl, txt);
        }
      }
    }

    function paintOvernight() {
      if (!IS_ON) return;
      const rows = document.querySelectorAll("table tbody tr");
      for (let i = 0; i < rows.length; i++) {
        const tr = rows[i];
        const c0 = tr.children[0];
        if (!c0 || tr.children.length < 5) continue;
        const code = (c0.textContent || "").trim().toUpperCase();
        if (ORDER.indexOf(code) < 0) continue;
        const v = quote(code);
        if (!v || !isFinite(v.p)) continue;
        setText(tr.children[2], fmt(v.p, dec(code)));
        const asof = tr.children[tr.children.length - 1];
        if (asof && asof.classList.contains("m")) setText(asof, statusText(v));
      }
    }

    function apply() {
      try { paintTabLive(); } catch (e) {}
      try { paintStrip(); } catch (e) {}
      try { paintLiveTrades(); } catch (e) {}
      try { paintFatui(); } catch (e) {}
      try { paintDarkPool(); } catch (e) {}
      try { paintHeat(); } catch (e) {}
      try { paintGamma(); } catch (e) {}
      try { paintTerminalRows(); } catch (e) {}
      try { paintOvernight(); } catch (e) {}
    }

    let rafId = 0;
    function schedule() {
      if (rafId || document.hidden) return;
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        apply();
      });
    }

    function boot() {
      try {
        const RT = window.AttacheFuturesRT;
        if (RT && RT.subscribe) RT.subscribe(schedule);
      } catch (e) {}
      schedule();
      document.addEventListener("visibilitychange", () => { if (!document.hidden) schedule(); });
    }
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot);
    else boot();
  } catch (e) {}
})();
