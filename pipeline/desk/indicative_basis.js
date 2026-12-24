// Shared 24/7 indicative basis helper for Attaché (Command Center, ES MAP, Terminal, Fatui).
// Outside US equities regular trading hours (6:30 AM - 1:00 PM PT, Mon-Fri, ex holidays), maps
// 24/7 indicative keys (SP500, XYZ100, GOLD, IND:VIX, CL, SILVER, DXY, megacaps) onto canonical
// site tickers using timestamp-matched basis anchors so levels, ORB, VWAP, POC, and RTH H/L
// never corrupt. During RTH, official/primary live streams take precedence; BTC stays 24/7 spot.
(function (root) {
  "use strict";

  const HOLIDAYS = new Set([
    "2026-12-25", "2027-01-01", "2027-01-18", "2027-02-15", "2027-03-26",
    "2027-05-31", "2027-06-18", "2027-07-05", "2027-09-06", "2027-11-25", "2027-12-24",
  ]);
  const EARLY_CLOSE = { "2026-12-24": 600, "2027-11-26": 600 };

  const PT_FMT = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Los_Angeles",
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", weekday: "short", hourCycle: "h23",
  });

  function ptParts(ms) {
    const p = {};
    PT_FMT.formatToParts(new Date(ms)).forEach(x => { p[x.type] = x.value; });
    const wd = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(p.weekday);
    return {
      date: p.year + "-" + p.month + "-" + p.day,
      wd,
      min: ((+p.hour) % 24) * 60 + (+p.minute),
    };
  }

  function isRthPt(ms) {
    const t = typeof ms === "number" && isFinite(ms) ? ms : Date.now();
    const { date, wd, min } = ptParts(t);
    if (wd === 0 || wd === 6 || HOLIDAYS.has(date)) return false;
    const closeMin = EARLY_CLOSE[date] != null ? EARLY_CLOSE[date] : 780;
    return min >= 390 && min < closeMin;
  }

  // Timestamp-matched basis anchors (real print vs indicative key at the same 5m timestamp).
  // Can be refined at runtime via setAnchors({...}).
  const ANCHORS = {
    ES:  { ind: "SP500",  op: "add", offset: 68.20,    dec: 2 },
    SPX: { ind: "SP500",  op: "add", offset: 2.94,     dec: 2 },
    SPY: { ind: "SP500",  op: "div", ratio: 10.041663, dec: 2, rthPrimary: true },
    NQ:  { ind: "XYZ100", op: "add", offset: 300.50,   dec: 2 },
    QQQ: { ind: "XYZ100", op: "div", ratio: 41.114540, dec: 2, rthPrimary: true },
    GC:  { ind: "GOLD",   op: "add", offset: 13.10,    dec: 2 },
  };

  // Direct pass-through indicative keys outside RTH (Terminal / Fatui / Command).
  const PASSTHROUGH = {
    CL: "CL", SILVER: "SI", SI: "SI", EUR: "EUR",
    COPPER: "COPPER", NATGAS: "NATGAS", PLATINUM: "PLATINUM", BRENTOIL: "BRENTOIL",
    JP225: "JP225", KR200: "KR200",
    NVDA: "NVDA", AAPL: "AAPL", MSFT: "MSFT", GOOGL: "GOOGL", AMZN: "AMZN",
    META: "META", TSLA: "TSLA", AMD: "AMD", AVGO: "AVGO", PLTR: "PLTR", COIN: "COIN", MU: "MU", SOXL: "SOXL", TLT: "TLT",
  };

  const num = x => typeof x === "number" && isFinite(x);
  const roundTo = (v, d) => { const f = Math.pow(10, d == null ? 2 : d); return Math.round(v * f) / f; };

  function setAnchors(overrides) {
    if (!overrides || typeof overrides !== "object") return;
    Object.keys(overrides).forEach(k => {
      const key = String(k).toUpperCase().replace(/^\//, "");
      if (ANCHORS[key] && overrides[k] && typeof overrides[k] === "object") {
        Object.assign(ANCHORS[key], overrides[k]);
      }
    });
  }

  function applyBasis(siteSym, rawPx) {
    const key = String(siteSym || "").toUpperCase().replace(/^\//, "");
    const a = ANCHORS[key];
    if (!num(rawPx) || rawPx <= 0) return null;
    if (!a) return roundTo(rawPx, 2);
    if (a.op === "add") return roundTo(rawPx + a.offset, a.dec);
    if (a.op === "div") return a.ratio > 0 ? roundTo(rawPx / a.ratio, a.dec) : null;
    return roundTo(rawPx, a.dec);
  }

  function projectBar(siteSym, bar) {
    if (!bar) return null;
    const isArr = Array.isArray(bar);
    const t = isArr ? +bar[0] : +bar.t;
    const o = applyBasis(siteSym, isArr ? +bar[1] : +bar.o);
    const h = applyBasis(siteSym, isArr ? +bar[2] : +bar.h);
    const l = applyBasis(siteSym, isArr ? +bar[3] : +bar.l);
    const c = applyBasis(siteSym, isArr ? +bar[4] : +bar.c);
    if (!num(t) || !num(o) || !num(h) || !num(l) || !num(c)) return null;
    return { t, o, h, l, c, v: 0, r: Math.max(0, h - l), ind: true };
  }

  function getIndEntry(rawMap, indKey) {
    if (!rawMap || typeof rawMap !== "object") return null;
    return rawMap[indKey] || rawMap["IND:" + indKey] || null;
  }

  // Given a raw relay frame map { KEY: { p, t, k, fc?, ... } }, returns a new map enriched
  // with basis-adjusted post-RTH indicative entries tagged { p, t, k: "indicative", fc: "indicative", ind: true, src }.
  // Never overwrites a live primary quote during RTH or BTC 24/7 spot.
  function resolveFrame(rawMap, now, opts) {
    const out = {};
    if (!rawMap || typeof rawMap !== "object") return out;
    const tsNow = num(now) ? now : Date.now();
    const rth = opts && typeof opts.rth === "boolean" ? opts.rth : isRthPt(tsNow);
    const staleMs = (opts && num(opts.staleMs)) ? opts.staleMs : 120000;

    // Copy original entries first
    Object.keys(rawMap).forEach(k => { out[k] = rawMap[k]; });

    // During RTH, official primary quotes own equities/index futures; do not overlay indicative proxies.
    if (rth) return out;

    const isUsableInd = (v, minTs) => {
      if (!v || !num(v.p) || v.p <= 0) return false;
      const vt = num(v.t) ? v.t : 0;
      if (minTs && vt <= minTs) return false;
      if (v.k === "indicative") return true;
      return vt > 1000 && (tsNow - vt) <= staleMs;
    };

    // 1. Anchored basis mappings (ES, SPX, SPY, NQ, QQQ, GC, VIX)
    Object.keys(ANCHORS).forEach(siteSym => {
      const a = ANCHORS[siteSym];
      const existing = out[siteSym];
      if (existing && existing.k === "live") return; // never override a live primary stream
      const iv = getIndEntry(rawMap, a.ind);
      if (!isUsableInd(iv, a.minTs || 1000)) return;
      const mapped = applyBasis(siteSym, iv.p);
      if (!num(mapped)) return;
      out[siteSym] = {
        p: mapped,
        t: num(iv.t) && iv.t > 1000 ? iv.t : tsNow,
        k: "indicative",
        fc: "indicative",
        ind: true,
        src: a.ind,
      };
    });

    // 2. Direct pass-throughs (CL, SILVER/SI, DXY, megacaps) outside RTH
    Object.keys(PASSTHROUGH).forEach(indKey => {
      const siteSym = PASSTHROUGH[indKey];
      const existing = out[siteSym];
      if (existing && existing.k === "live") return;
      const iv = getIndEntry(rawMap, indKey);
      if (!isUsableInd(iv, 1000)) return;
      out[siteSym] = {
        p: iv.p,
        t: num(iv.t) && iv.t > 1000 ? iv.t : tsNow,
        k: "indicative",
        fc: "indicative",
        ind: true,
        src: indKey,
      };
    });

    return out;
  }

  const api = {
    ANCHORS,
    PASSTHROUGH,
    isRthPt,
    ptParts,
    setAnchors,
    applyBasis,
    projectBar,
    resolveFrame,
  };

  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.AttacheIndicative = api;
})(typeof window !== "undefined" ? window : globalThis);
