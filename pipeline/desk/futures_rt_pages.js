/* Page widgets for the shared real-time futures ticks (futures_rt.js). No connection of its own.
   Command Center: chart last candle + ES MAP follow /ES and /NQ ticks through the page's existing live-update event.
   Terminal: FUT (and other tagged) ES / NQ rows. Overnight: /ES and /NQ strip cards and board rows.
   While ticks are fresh, prices follow them; otherwise every widget goes back to what the page already shows. */
(() => {
  try {
    const RT = window.AttacheFuturesRT;
    if (!RT || window.__attacheFuturesRTPages) return;
    window.__attacheFuturesRTPages = true;
    const num = x => typeof x === "number" && isFinite(x);
    const ptClock = ms => { try { return new Date(ms).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: "America/Los_Angeles" }) + " PT"; } catch (e) { return ""; } };
    const fmt = (x, d) => x.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
    const sg = (x, d) => (x > 0 ? "+" : x < 0 ? "-" : "") + fmt(Math.abs(x), d);
    const clsOf = x => (x > 0 ? "up" : x < 0 ? "dn" : "fl");
    const decOf = s => { const m = String(s).replace(/[^0-9.]/g, "").split("."); return m[1] ? m[1].length : 0; };
    const parseNum = s => { const n = parseFloat(String(s).replace(/[^0-9.\-]/g, "")); return isFinite(n) ? n : null; };

    /* ---------- Command Center: charts + ES MAP ---------- */
    const isCC = !!document.getElementById("cc-chart") || !!document.getElementById("cc-esmap");
    let ccOn = false, ccSigAt = 0, ccLast = "";
    function ccDispatch(type, raw) {
      window.dispatchEvent(new CustomEvent("attache:sig", { detail: { type, sig: null, raw: raw || null, futrt: true } }));
    }
    function ccApply(snap) {
      const s = {};
      ["ES", "NQ"].forEach(rt => {
        const v = snap[rt.toLowerCase()];
        /* Stamp with now: the post-RTH indicative stream stamps its own ticks later than the exchange time,
           and ES MAP ignores a tick older than the last one it applied. */
        if (v && v.fresh) s[rt] = { p: v.p, t: Date.now(), k: "live" };
      });
      const key = JSON.stringify(s);
      if (Object.keys(s).length) {
        ccOn = true;
        if (key !== ccLast) { ccLast = key; ccDispatch("tick", { s, ts: Date.now() }); }
      } else if (ccOn) {
        ccOn = false; ccLast = "";
        /* hand back to the page's own live stream if it spoke recently, else restore the built values */
        ccDispatch(Date.now() - ccSigAt < 90000 ? "futrt-release" : "clear", null);
      }
    }
    if (isCC) {
      window.addEventListener("attache:sig", ev => {
        const d = ev && ev.detail;
        if (!d || d.futrt) return;
        ccSigAt = Date.now();
        if (ccOn) setTimeout(() => { if (ccOn) { ccLast = ""; ccApply(RT.status()); } }, 0);
      }, true);
    }

    /* ---------- Terminal rows ---------- */
    const isTerm = !!document.querySelector('[data-v="FUT"]');
    const TORIG = new WeakMap();
    const tPrev = {};
    function termRows() {
      return [...document.querySelectorAll('tr.r[data-k="ES"], tr.r[data-k="NQ"], tr.r[data-k="MES"], tr.r[data-k="MNQ"], #tape .i[data-k="ES"], #tape .i[data-k="NQ"], #scc .r[data-k="ES"], #scc .r[data-k="NQ"]')];
    }
    function termRestore(el) {
      const o = TORIG.get(el); if (!o) return;
      if (o.tape) { if (el.innerHTML !== o.html) el.innerHTML = o.html; }
      else o.cells.forEach(([c, h]) => { if (c && c.innerHTML !== h) c.innerHTML = h; });
      TORIG.delete(el); el.removeAttribute("data-rt");
    }
    function termApply(snap) {
      if (!isTerm) return;
      termRows().forEach(el => {
        const k = el.getAttribute("data-k"), rt = RT.rootOf(k);
        const v = rt && snap[rt.toLowerCase()];
        const tape = el.matches("#tape .i");
        if (!v || !v.fresh) { termRestore(el); return; }
        const micro = /^M/.test(String(k).toUpperCase());
        if (micro) return; /* MES/MNQ rows are not listed on the Terminal; never relabel */
        if (tape) {
          if (!TORIG.has(el)) TORIG.set(el, { tape: true, html: el.innerHTML });
          const pxEl = el.querySelector(".tl-px") || null;
          return;
        }
        const cells = el.children; if (cells.length < 3) return;
        const pc = cells[1], cc = cells[2];
        if (!TORIG.has(el)) TORIG.set(el, { cells: [[pc, pc.innerHTML], [cc, cc.innerHTML]] });
        const o = TORIG.get(el);
        const baseLast = parseNum(o.cells[0][1].replace(/<[^>]*>/g, ""));
        const basePct = parseNum(o.cells[1][1].replace(/<[^>]*>/g, ""));
        const d = decOf(o.cells[0][1].replace(/<[^>]*>/g, "")) || 2;
        const prev = baseLast !== null && basePct !== null && basePct > -100 ? baseLast / (1 + basePct / 100) : null;
        const txt = fmt(v.p, d);
        const cur = pc.textContent.trim();
        if (cur !== txt) {
          pc.innerHTML = '<span class="tl-px">' + txt + "</span>";
          if (prev) { const d1 = (v.p / prev - 1) * 100; cc.innerHTML = '<span class="' + (d1 > 0 ? "up" : d1 < 0 ? "dn" : "mut") + '">' + (d1 > 0 ? "+" : d1 < 0 ? "\u2212" : "") + Math.abs(d1).toFixed(2) + "%</span>"; }
          const was = tPrev[k];
          if (num(was) && was !== v.p) { el.classList.remove("tl-rfu", "tl-rfd"); void el.offsetWidth; el.classList.add(v.p > was ? "tl-rfu" : "tl-rfd"); }
        }
        tPrev[k] = v.p;
        el.setAttribute("data-rt", "1");
      });
    }

    /* ---------- Overnight ---------- */
    const isON = /OVERNIGHT/.test(document.title) && !!document.querySelector(".strip .sc");
    const OORIG = new WeakMap();
    function remember(el) { if (!OORIG.has(el)) OORIG.set(el, el.innerHTML); return OORIG.get(el); }
    function restoreHTML(el) { if (OORIG.has(el)) { if (el.innerHTML !== OORIG.get(el)) el.innerHTML = OORIG.get(el); OORIG.delete(el); } }
    function onApply(snap) {
      if (!isON) return;
      document.querySelectorAll(".strip .sc").forEach(sc => {
        const stEl = sc.querySelector(".st"); if (!stEl) return;
        const m = stEl.textContent.trim().match(/^\/(ES|NQ)\b/);
        if (!m || /OVERNIGHT/.test(stEl.textContent)) return;
        const v = snap[m[1].toLowerCase()];
        const b = stEl.querySelector("b"), tm = stEl.querySelector("span.m");
        if (!v || !v.fresh) { restoreHTML(stEl); return; }
        remember(stEl);
        if (b && b.textContent !== fmt(v.p, 2)) b.textContent = fmt(v.p, 2);
        if (tm) { const t = ptClock(v.t); if (tm.textContent !== t) tm.textContent = t; }
      });
      document.querySelectorAll("table tbody tr").forEach(tr => {
        const c0 = tr.children[0]; if (!c0 || tr.children.length < 9) return;
        const code = c0.textContent.trim();
        if (code !== "ES" && code !== "NQ") return;
        const v = snap[code.toLowerCase()];
        const tds = tr.children;
        if (!v || !v.fresh) { [tds[2], tds[3], tds[4], tds[8]].forEach(restoreHTML); tr.removeAttribute("data-rt"); return; }
        const o2 = remember(tds[2]), o3 = remember(tds[3]), o4 = remember(tds[4]), o8 = remember(tds[8]);
        const baseLast = parseNum(o2), baseChg = parseNum(o3);
        const d = decOf(o2);
        const txt = fmt(v.p, d);
        if (tds[2].textContent !== txt) tds[2].textContent = txt;
        if (baseLast !== null && baseChg !== null) {
          const prevClose = baseLast - baseChg;
          const chg = v.p - prevClose;
          const c3 = sg(chg, d); if (tds[3].textContent !== c3) tds[3].textContent = c3;
          tds[3].className = "n " + clsOf(chg);
          if (prevClose) { const pc = chg / prevClose * 100; const c4 = sg(pc, 2) + "%"; if (tds[4].textContent !== c4) tds[4].textContent = c4; tds[4].className = "n " + clsOf(pc); }
        }
        const t = (() => { try { const p = {}; new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", month: "2-digit", day: "2-digit", hour: "numeric", minute: "2-digit" }).formatToParts(new Date(v.t)).forEach(x => p[x.type] = x.value); return p.month + "/" + p.day + " " + p.hour + ":" + p.minute + " PT"; } catch (e) { return ""; } })();
        if (tds[8].textContent !== t) tds[8].textContent = t;
        tr.setAttribute("data-rt", "1");
      });
    }

    function apply(snap) {
      try { if (isCC) ccApply(snap); } catch (e) {}
      try { termApply(snap); } catch (e) {}
      try { onApply(snap); } catch (e) {}
    }
    RT.subscribe(apply);
    if (isCC) setInterval(() => { if (ccOn) { ccLast = ""; ccApply(RT.status()); } }, 1000);
    if (isTerm || isON) {
      /* Apply before paint. A delayed reapply let the indicative Terminal price flash in between. */
      let busy = false;
      new MutationObserver(() => {
        if (busy) return;
        busy = true;
        try { apply(RT.status()); } finally { busy = false; }
      }).observe(document.body, { childList: true, subtree: true, characterData: true });
      setInterval(() => apply(RT.status()), 2000);
    }
  } catch (e) {}
})();
