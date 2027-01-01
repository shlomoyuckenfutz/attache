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
      ["ES", "NQ", "MES", "MNQ", "SPX", "SPY", "QQQ", "GC", "CL", "BTC"].forEach(rt => {
        const v = (snap.q && snap.q[rt]) || snap[rt.toLowerCase()];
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
      return [...document.querySelectorAll('tr.r[data-k], #tape .i[data-k], #scc .r[data-k]')].filter(el => {
        const rt = RT.rootOf(el.getAttribute("data-k"));
        return rt && rt !== "RTY" && rt !== "VIX";
      });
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
        const micro = false;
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
        const m = stEl.textContent.trim().match(/^\/(ES|NQ|MES|MNQ)\b/);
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
        if (["ES", "NQ", "MES", "MNQ", "SPX", "SPY", "QQQ", "GC", "CL", "BTC"].indexOf(code) < 0) return;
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

    /* ---------- Freshness labels: LIVE only for fresh real-time ticks ---------- */
    const FLBASE = new WeakMap(), FLHTML = new WeakMap();
    const flEsc = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
    const flFull = ms => {
      const p = {};
      new Intl.DateTimeFormat("en-US", { timeZone: "America/Los_Angeles", weekday: "short", month: "numeric", day: "numeric", hour: "numeric", minute: "2-digit" })
        .formatToParts(new Date(ms)).forEach(x => p[x.type] = x.value);
      return p.weekday + " " + p.month + "/" + p.day + " " + p.hour + ":" + p.minute + " " + p.dayPeriod + " PT";
    };
    const flOn = ms => flFull(ms).replace(/^\w+ /, "");
    function flTick(k) {
      if (["ES", "NQ", "MES", "MNQ", "SPX", "SPY", "QQQ", "GC", "CL", "BTC"].indexOf(k) < 0) return null;
      const v = RT.get(k), now = Date.now();
      return v && v.fresh && num(v.p) && num(v.t) && v.t <= now + 60000 ? v : null;
    }
    let ccCardOrig = null;
    function flApply() {
      const els = document.querySelectorAll("[data-fl]");
      els.forEach(el => {
        const ks = (el.getAttribute("data-fl") || "").split(",").filter(Boolean);
        if (!ks.length) return;
        if (!el.hasAttribute("data-fl-base")) el.setAttribute("data-fl-base", el.textContent);
        const base = el.getAttribute("data-fl-base");
        const live = ks.filter(k => flTick(k));
        let out = flEsc(base), color = "#8a93a6", weight = "400";
        const liveHTML = '<span style="color:#3ddc5c;font-weight:700">LIVE</span>';
        if (live.length && live.length === ks.length && !el.hasAttribute("data-fl-times")) {
          out = liveHTML;
          if (el.getAttribute("data-fl-kind") === "chart") {
            /* The panel's chart history comes from the refresh; show the actual real-time price beside LIVE. */
            out += " · " + escLive(live[0]);
          }
          color = "#3ddc5c"; weight = "700";
        } else if (live.length) {
          let times = {};
          try { times = JSON.parse(el.getAttribute("data-fl-times") || "{}"); } catch (e) {}
          if (live.length === ks.length && times._other == null) {
            out = liveHTML; color = "#3ddc5c"; weight = "700";
          } else {
            const rest = ks.filter(k => !live.includes(k));
            let ts = rest.map(k => times[k]).filter(x => x != null);
            if (times._other != null) ts.push(times._other);
            let other = base;
            if (ts.length) {
              if (isON) {
                const oldest = ts.map(x => Number(x)).sort((a, b) => a - b)[0];
                other = "as of " + flOn(oldest * 1000);
              } else {
                const newest = Math.max(...ts.map(Number));
                other = "other quotes as of " + flFull(newest * 1000);
              }
            }
            const names = live.map(k => isON ? "/" + k : k).join(", ");
            out = liveHTML + '<span style="color:#8a93a6;font-weight:400"> ' + flEsc(names) + " · " + flEsc(other) + "</span>";
          }
        }
        const signature = color + "|" + out;
        if (FLHTML.get(el) !== signature || el.innerHTML === "" || (!live.length && el.textContent !== base)) {
          el.innerHTML = out;
          el.style.color = color;
          el.style.fontWeight = weight;
          el.setAttribute("data-fl-state", live.length ? "live" : "asof");
          FLHTML.set(el, signature);
        }
      });

      const card = document.getElementById("cc-es-card");
      if (card) {
        const b = card.querySelector(":scope > b"), i = card.querySelector(":scope > i"), em = card.querySelector(":scope > em");
        if (!b || !i || !em) return;
        if (!ccCardOrig) ccCardOrig = { b: b.textContent, i: i.textContent, ic: i.className, em: em.textContent };
        const v = flTick("ES");
        let next = ccCardOrig;
        if (v) {
          let prev = parseFloat(card.getAttribute("data-prev"));
          const o = ccCardOrig;
          let ins = "", ic = o.ic;
          if (!num(prev)) {
            const old = parseNum(o.b), ch = parseFloat(o.i);
            if (old !== null && isFinite(ch)) prev = old - ch;
          }
          if (num(prev)) {
            const chg = v.p - prev, pct = prev ? chg / prev * 100 : 0;
            ins = (chg >= 0 ? "+" : "") + fmt(chg, 2) + " (" + (pct >= 0 ? "+" : "") + pct.toFixed(2) + "%) on the day";
            ic = chg < 0 ? "dn" : "up";
          } else ins = o.i;
          let range = o.em.split(" · day ")[1] || "";
          const rr = range.split("–").map(parseNum);
          if (rr.length === 2 && rr[0] !== null && rr[1] !== null) range = fmt(Math.min(rr[0], v.p), 2) + "–" + fmt(Math.max(rr[1], v.p), 2);
          next = { b: fmt(v.p, 2), i: ins, ic, em: flFull(v.t) + (range ? " · day " + range : "") };
        }
        if (b.textContent !== next.b) b.textContent = next.b;
        if (i.textContent !== next.i) i.textContent = next.i;
        if (i.className !== next.ic) i.className = next.ic;
        if (em.textContent !== next.em) em.textContent = next.em;
      }
    }
    function escLive(k) { const v = flTick(k); return v ? flEsc(k + " " + fmt(v.p, 2)) : ""; }

    function apply(snap) {
      try { if (isCC) ccApply(snap); } catch (e) {}
      try { termApply(snap); } catch (e) {}
      try { onApply(snap); } catch (e) {}
      try { if (isCC || isTerm || isON) flApply(); } catch (e) {}
    }
    RT.subscribe(apply);
    if (isCC) setInterval(() => { if (ccOn) { ccLast = ""; ccApply(RT.status()); } }, 1000);
    if (isTerm || isON) {
      /* Apply before paint so an older indicative Terminal price does not flash in between. */
      /* childList only, debounced: never observe characterData, or our own text writes re-enter apply. */
      let obsWait = 0;
      new MutationObserver(() => {
        if (obsWait) return;
        obsWait = setTimeout(() => { obsWait = 0; apply(RT.status()); }, 200);
      }).observe(document.body, { childList: true, subtree: true });
      setInterval(() => apply(RT.status()), 2000);
    }
    if (isCC && document.querySelector("[data-fl]")) setInterval(flApply, 1000);
  } catch (e) {}
})();
