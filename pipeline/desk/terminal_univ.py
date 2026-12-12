"""Stock and ETF universe for the MAP, INDMAP, INDDATA, BRKOUT, ETF, MOST and SHORT views (free delayed data only).

Lists live in terminal_lists/univ/: sp500.json and stocks_x.json (ticker, name, sector, industry, shares),
ai_chain.json (value-chain tiers) and etfs.json (ticker, name, group, theme, asset class, country, sector).
Daily after the close the full history is fetched, s_<key>.json chart files are rewritten and the daily views are
built; between closes only the last few bars are fetched and merged into the saved history for the quick views.
No vendor or source names are written to the output.
"""
from __future__ import annotations
import json, math, re, statistics as stx, time, urllib.request
from zoneinfo import ZoneInfo
from datetime import date, datetime, timedelta
from pathlib import Path

HERE = Path(__file__).resolve().parent
U = HERE / "terminal_lists" / "univ"
UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36"


def r2(v, d=2):
    if v is None or (isinstance(v, float) and (math.isnan(v) or math.isinf(v))):
        return None
    return round(v, d)


def load(catalog_sx, extras_sx, scrub=None):
    """catalog_sx / extras_sx: {feed symbol: key}. Returns (stocks, etfs, ai, keymap ticker->key, own set)."""
    stocks, etfs = {}, {}
    for f in ("sp500.json", "stocks_x.json"):
        doc = json.loads((U / f).read_text())
        for t, n, sec, ind, sh in doc["rows"]:
            ind = re.sub(r"(?i)^paper & plastic packaging products & materials$", "Packaging products & materials", ind)
            if scrub and scrub.search(" ".join([t, n, sec, ind])):
                continue
            stocks.setdefault(t, {"n": n, "sec": sec, "ind": ind, "sh": sh, "sp": f == "sp500.json"})
    for t, n, g, th, ac, ctry, sec in json.loads((U / "etfs.json").read_text())["rows"]:
        if scrub and scrub.search(" ".join([t, n, th])):
            continue
        etfs[t] = {"n": n, "g": g, "th": th, "ac": ac, "c": ctry, "sec": sec}
    ai = json.loads((U / "ai_chain.json").read_text())
    taken = set(catalog_sx.values()) | set(extras_sx.values())
    km, own = {}, set()
    for t in list(stocks) + list(etfs):
        if t in catalog_sx:
            km[t] = catalog_sx[t]
        elif t in extras_sx:
            km[t] = extras_sx[t]
        else:
            k = t if t not in taken else t + ".US"
            km[t] = k
            own.add(t)
    return stocks, etfs, ai, km, own


# ---------------------------------------------------------------- returns and helpers
def closes(rows):
    return [r[4] for r in rows if r[4] is not None]


def ret(c, n):
    if len(c) > n and c[-1 - n]:
        return r2((c[-1] / c[-1 - n] - 1) * 100)
    return None


def ytd(rows):
    if not rows:
        return None
    y = rows[-1][0][:4]
    base = [r[4] for r in rows if r[0] < f"{y}-01-01"]
    return r2((rows[-1][4] / base[-1] - 1) * 100) if base and base[-1] else None


def rvol(c, n=20):
    lr = [math.log(b / a) for a, b in zip(c[-n - 1:-1], c[-n:]) if a and b and a > 0 and b > 0]
    if len(lr) < 10:
        return None
    m = sum(lr) / len(lr)
    return r2(math.sqrt(sum((x - m) ** 2 for x in lr) / (len(lr) - 1)) * math.sqrt(252) * 100, 1)


def sma(c, n):
    return sum(c[-n:]) / n if len(c) >= n else None


def avgvol(rows, n=20, skip_last=True):
    v = [r[5] for r in (rows[:-1] if skip_last else rows)[-n:] if len(r) > 5 and r[5]]
    return sum(v) / len(v) if len(v) >= max(5, n // 2) else None


def merge(hist, fresh):
    """hist rows [d,o,h,l,c,(v)]; fresh rows from the last few days replace or extend by date."""
    if not fresh:
        return hist
    by = {r[0]: list(r) for r in hist}
    for r in fresh:
        by[r[0]] = list(r)
    return [by[d] for d in sorted(by)]


def perf(rows):
    c = closes(rows)
    return {"d1": ret(c, 1), "w1": ret(c, 5), "m1": ret(c, 21), "m3": ret(c, 63), "m6": ret(c, 126),
            "ytd": ytd(rows), "y1": ret(c, 252), "y3": ret(c, 756)}


# ---------------------------------------------------------------- MAP / INDMAP / MOST (every refresh)
def quick_views(H, stocks, etfs, ai, km, ref, spy_rows):
    """H: ticker -> rows (with volume where known). ref: ticker -> {"av": avg volume 20d}."""
    asof = max((r[-1][0] for r in H.values() if r), default=None)
    mrows = []
    for t, s in stocks.items():
        rows = H.get(t)
        if not rows or not s["sp"]:
            continue
        p = perf(rows)
        if p["d1"] is None:
            continue
        cap = s["sh"] * rows[-1][4] if s["sh"] else None
        if not cap:
            continue
        mrows.append([km[t], t, s["sec"], s["ind"], r2(cap / 1e9, 1), p["d1"], p["w1"], p["m1"], p["m3"], p["ytd"], r2(rows[-1][4]), rows[-1][0]])
    tiers = []
    for tier in ai["order"]:
        mem = []
        for t in ai["tiers"][tier]:
            rows = H.get(t)
            s = stocks.get(t)
            if not rows or not s:
                continue
            p = perf(rows)
            if p["d1"] is None:
                continue
            cap = s["sh"] * rows[-1][4] if s["sh"] else None
            mem.append({"k": km[t], "t": t, "n": s["n"], "last": r2(rows[-1][4]), "d1": p["d1"], "w1": p["w1"], "m1": p["m1"], "m3": p["m3"], "ytd": p["ytd"], "cap": r2((cap or 0) / 1e9, 1), "asof": rows[-1][0]})
        if mem:
            mem.sort(key=lambda m: -(m["cap"] or 0))
            tiers.append({"name": tier, "mem": mem})
    # most active
    act = []
    for t, rows in H.items():
        s = stocks.get(t) or etfs.get(t)
        if not s or len(rows) < 2 or len(rows[-1]) < 6 or not rows[-1][5]:
            continue
        v = rows[-1][5]
        av = (ref.get(t) or {}).get("av")
        c = rows[-1][4]
        ch = r2((c / rows[-2][4] - 1) * 100) if rows[-2][4] else None
        act.append({"k": km[t], "t": t, "n": s["n"], "e": int(t in etfs), "sec": s.get("sec") or (etfs[t]["th"] if t in etfs else ""),
                    "last": r2(c), "chg": ch, "v": v, "dv": r2(v * c / 1e6, 1), "rv": r2(v / av, 2) if av else None, "d": rows[-1][0]})
    act = [a for a in act if a["d"] == asof]
    act.sort(key=lambda a: -(a["dv"] or 0))
    secv = {}
    for a in act:
        if a["e"] or not (ref.get(a["t"]) or {}).get("av"):
            continue
        sv = secv.setdefault(a["sec"], [0, 0])
        sv[0] += a["v"]; sv[1] += ref[a["t"]]["av"]
    top = act[:100]
    tot = sum(a["dv"] or 0 for a in act)
    norm = sum((ref.get(a["t"]) or {}).get("av", 0) * (a["last"] or 0) / 1e6 for a in act)
    most = {"asof": asof, "rows": act[:300],
            "sectors": sorted([[k, r2(v[0] / v[1], 2)] for k, v in secv.items() if v[1]], key=lambda x: -x[1]),
            "sum": {"dv": r2(tot, 0), "ratio": r2(tot / norm, 2) if norm else None,
                    "unusual": sum(1 for a in act if (a["rv"] or 0) >= 2 and (a["dv"] or 0) >= 20),
                    "up": sum(1 for a in top if (a["chg"] or 0) > 0), "down": sum(1 for a in top if (a["chg"] or 0) < 0)}}
    return {"asof": asof, "rows": mrows}, {"asof": asof, "tiers": tiers}, most


# ---------------------------------------------------------------- INDDATA (daily)
def ind_data(H, stocks, km, spy_rows):
    spy = closes(spy_rows)
    spy_r = {n: ret(spy, n) for n in (1, 5, 21, 63, 126)}
    groups = {}
    for t, s in stocks.items():
        if not s["sp"] or t not in H or len(H[t]) < 60:
            continue
        groups.setdefault(s["ind"], []).append(t)
    out, members = [], {}

    def stat(ts):
        P = [perf(H[t]) for t in ts]
        def med(key):
            v = [p[key] for p in P if p[key] is not None]
            return r2(stx.median(v)) if v else None
        above50 = [H[t][-1][4] > sma(closes(H[t]), 50) for t in ts if sma(closes(H[t]), 50)]
        above200 = [H[t][-1][4] > sma(closes(H[t]), 200) for t in ts if sma(closes(H[t]), 200)]
        vols = [rvol(closes(H[t])) for t in ts]
        vols = [v for v in vols if v is not None]
        vr = []
        for t in ts:
            av = avgvol(H[t], 50)
            if av and len(H[t][-1]) > 5 and H[t][-1][5]:
                vr.append(H[t][-1][5] / av)
        cap = sum((stocks[t]["sh"] or 0) * H[t][-1][4] for t in ts) / 1e9
        m3, m6 = med("m3"), med("m6")
        return {"n": len(ts), "cap": r2(cap, 1), "d1": med("d1"), "w1": med("w1"), "m1": med("m1"), "m3": m3, "ytd": med("ytd"), "m6": m6,
                "rs3": r2(m3 - spy_r[63], 1) if m3 is not None and spy_r[63] is not None else None,
                "rs6": r2(m6 - spy_r[126], 1) if m6 is not None and spy_r[126] is not None else None,
                "a50": r2(100 * sum(above50) / len(above50), 0) if above50 else None,
                "a200": r2(100 * sum(above200) / len(above200), 0) if above200 else None,
                "vol": r2(stx.median(vols), 1) if vols else None, "vr": r2(stx.median(vr), 2) if vr else None}
    for ind, ts in groups.items():
        st = stat(ts)
        st.update({"ind": ind, "sec": stocks[ts[0]]["sec"]})
        out.append(st)
        mem = []
        for t in ts:
            p = perf(H[t]); c = closes(H[t])
            mem.append({"k": km[t], "t": t, "n": stocks[t]["n"], "cap": r2((stocks[t]["sh"] or 0) * c[-1] / 1e9, 1), "d1": p["d1"], "m1": p["m1"], "m3": p["m3"], "ytd": p["ytd"],
                        "a50": int(bool(sma(c, 50) and c[-1] > sma(c, 50))), "a200": int(bool(sma(c, 200) and c[-1] > sma(c, 200)))})
        members[ind] = sorted(mem, key=lambda m: -(m["cap"] or 0))
    # RS rating 1-99 across industries on a 3M/6M blend
    sc = [(o["ind"], (o["rs3"] or 0) * 0.6 + (o["rs6"] or 0) * 0.4) for o in out]
    sc.sort(key=lambda x: x[1])
    rank = {ind: max(1, min(99, round(100 * (i + 0.5) / len(sc)))) for i, (ind, _) in enumerate(sc)}
    for o in out:
        o["rs"] = rank[o["ind"]]
    secs = {}
    for t, s in stocks.items():
        if s["sp"] and t in H and len(H[t]) >= 60:
            secs.setdefault(s["sec"], []).append(t)
    sec_rows = []
    for sec, ts in secs.items():
        st = stat(ts); st.update({"ind": sec, "sec": sec})
        sec_rows.append(st)
    allst = stat([t for ts in secs.values() for t in ts]); allst.update({"ind": "All S&P 500 members", "sec": ""})
    out.sort(key=lambda o: -(o["cap"] or 0))
    return {"asof": spy_rows[-1][0] if spy_rows else None, "all": allst, "rows": out, "sectors": sorted(sec_rows, key=lambda o: -(o["cap"] or 0)),
            "members": members, "spy": {k: v for k, v in zip(("d1", "w1", "m1", "m3", "m6"), spy_r.values())}}


# ---------------------------------------------------------------- BRKOUT (daily)
def _spark(c, a, b, n=48):
    seg = c[a:b]
    if len(seg) <= n:
        return [r2(x) for x in seg], 1
    step = len(seg) / n
    return [r2(seg[int(i * step)]) for i in range(n)] + [r2(seg[-1])], step


def breakouts(H, stocks, km, spy_rows, months=6):
    spy = {r[0]: r[4] for r in spy_rows}
    events, bases_now, downs = [], [], []
    # RS percentile per date (6M return) for the "RS then" field
    dates = [r[0] for r in spy_rows[-(months * 21 + 60):]]
    six = {}
    for t, rows in H.items():
        if t not in stocks or len(rows) < 260:
            continue
        c = closes(rows)
        d = [r[0] for r in rows]
        six[t] = (d, c)
    rsrank = {}
    pos = {t: {x: j for j, x in enumerate(d)} for t, (d, c) in six.items()}
    for di in range(0, len(dates), 5):
        dd = dates[di]
        vals = []
        for t, (d, c) in six.items():
            i = pos[t].get(dd)
            if i is None:
                continue
            if i >= 126 and c[i - 126]:
                vals.append((t, c[i] / c[i - 126]))
        vals.sort(key=lambda x: x[1])
        for j, (t, _) in enumerate(vals):
            rsrank[(t, dd)] = max(1, min(99, round(100 * (j + 0.5) / len(vals))))
    def rs_at(t, dd):
        best = None
        for di in range(0, len(dates), 5):
            if dates[di] <= dd:
                best = rsrank.get((t, dates[di]), best)
        return best
    start = len(spy_rows) - months * 21
    cut_date = spy_rows[max(0, start)][0]
    for t, (d, c) in six.items():
        rows = H[t]
        hi = [r[2] for r in rows]; lo = [r[3] for r in rows]; vol = [r[5] if len(r) > 5 else 0 for r in rows]
        last_evt = -99
        n = len(rows)
        rel = [s / spy[x] if spy.get(x) else None for x, s in zip(d, c)]
        for i in range(max(260, n - months * 21 - 1), n):
            if d[i] < cut_date:
                continue
            av = sum(vol[i - 50:i]) / 50 if all(vol[i - 50:i]) else None
            rv = vol[i] / av if av else None
            if not rv or rv < 1.5:
                continue
            p20, p50, p252 = max(hi[i - 20:i]), max(hi[i - 50:i]), max(hi[i - 252:i])
            l20, l50 = min(lo[i - 20:i]), min(lo[i - 50:i])
            if c[i] > p20 and i - last_evt > 20:
                # base: longest window ending yesterday whose close range stays within 35% of the high
                Lf = Lg = 0
                df_ = dg = None
                for w in range(15, 200, 5):
                    if i - w < 0:
                        break
                    h, l = max(hi[i - w:i]), min(lo[i - w:i])
                    dp = (h - l) / h * 100
                    if dp <= 15:
                        Lf, df_ = w, dp
                    if dp > 35:
                        break
                    Lg, dg = w, dp
                if Lg < 15:
                    continue
                seg = [max(hi[i - Lg + k * Lg // 3:i - Lg + (k + 1) * Lg // 3]) - min(lo[i - Lg + k * Lg // 3:i - Lg + (k + 1) * Lg // 3]) for k in range(3)]
                if Lf >= 25:
                    bt, L, depth = "Flat base", Lf, df_
                elif Lg >= 25 and seg[0] > seg[1] > seg[2]:
                    bt, L, depth = "Volatility contraction", Lg, dg
                elif c[i] > p252:
                    bt, L, depth = "52-week high", Lg, dg
                elif c[i] > p50:
                    bt, L, depth = "50-day high", Lg, dg
                else:
                    bt, L, depth = "20-day high", Lg, dg
                pivot = max(hi[i - L:i])
                if c[i] <= pivot:
                    continue
                fw = c[i + 1:i + 41]
                r4 = r2((c[i + 20] / c[i] - 1) * 100, 1) if i + 20 < n else None
                r8 = r2((c[i + 40] / c[i] - 1) * 100, 1) if i + 40 < n else None
                mx = r2((max(hi[i + 1:i + 41]) / c[i] - 1) * 100, 1) if i + 1 < n else None
                rsl = rel[i] is not None and all(x is None or rel[i] >= x for x in rel[i - 252:i])
                a = max(0, i - L - 20)
                b = min(n, i + 41)
                sp, step = _spark(c, a, b)
                events.append({"k": km[t], "t": t, "n": stocks[t]["n"], "sec": stocks[t]["sec"], "date": d[i], "bt": bt, "wk": round(L / 5), "depth": r2(depth, 0),
                               "rv": r2(rv, 1), "rsl": int(rsl), "r4": r4, "r8": r8, "max": mx, "sofar": int(i + 40 >= n), "rs": rs_at(t, d[i]),
                               "pivot": r2(pivot), "sp": sp, "bi": round((i - a) / step), "b0": round((i - L - a) / step)})
                last_evt = i
            elif c[i] < l50 and rv >= 2 and i - last_evt > 20:
                bt = "52-week low" if c[i] < min(lo[i - 252:i]) else "50-day low"
                r4 = r2((c[i + 20] / c[i] - 1) * 100, 1) if i + 20 < n else None
                r8 = r2((c[i + 40] / c[i] - 1) * 100, 1) if i + 40 < n else None
                mn = r2((min(lo[i + 1:i + 41]) / c[i] - 1) * 100, 1) if i + 1 < n else None
                a = max(0, i - 60); b = min(n, i + 41)
                sp, step = _spark(c, a, b)
                downs.append({"k": km[t], "t": t, "n": stocks[t]["n"], "sec": stocks[t]["sec"], "date": d[i], "bt": bt, "rv": r2(rv, 1), "r4": r4, "r8": r8, "min": mn,
                              "rs": rs_at(t, d[i]), "sp": sp, "bi": round((i - a) / step)})
                last_evt = i
        # bases today: a tight range of 5+ weeks with the close within 5% of its high and no breakout yet
        i = n
        w = 0
        for ww in range(25, 200, 5):
            h, l = max(hi[i - ww:i - 1]), min(lo[i - ww:i - 1])
            if (h - l) / h * 100 > 25:
                break
            w = ww
        if w >= 25:
            h, l = max(hi[i - w:i - 1]), min(lo[i - w:i - 1])
            dp = (h - l) / h * 100
            if c[-1] >= 0.95 * h and c[-1] <= h:
                seg = [max(hi[i - w + k * w // 3:i - w + (k + 1) * w // 3]) - min(lo[i - w + k * w // 3:i - w + (k + 1) * w // 3]) for k in range(3)]
                bt = "Flat base" if dp <= 15 else ("Volatility contraction" if seg[0] > seg[1] > seg[2] else "Base")
                a = max(0, i - w - 20)
                sp, step = _spark(c, a, i)
                bases_now.append({"k": km[t], "t": t, "n": stocks[t]["n"], "sec": stocks[t]["sec"], "bt": bt, "wk": round(w / 5), "depth": r2(dp, 0), "pivot": r2(h),
                                  "dist": r2((h / c[-1] - 1) * 100, 1), "rs": rs_at(t, d[-1]), "rsl": int(rel[-1] is not None and all(x is None or rel[-1] >= x for x in rel[-252:])),
                                  "sp": sp, "b0": round((i - w - a) / step)})
    def summ(ev):
        done = [e for e in ev if e["r4"] is not None]
        if not done:
            return None
        def avg(k):
            v = [e[k] for e in ev if e[k] is not None]
            return r2(sum(v) / len(v), 1) if v else None
        return {"n": len(ev), "win4": r2(100 * sum(1 for e in done if e["r4"] > 0) / len(done), 0), "r4": avg("r4"), "r8": avg("r8"), "max": avg("max"),
                "med": r2(stx.median([e["max"] for e in ev if e["max"] is not None]), 1) if any(e["max"] is not None for e in ev) else None}
    stats = []
    for bt in ("Flat base", "Volatility contraction", "52-week high", "50-day high", "20-day high"):
        s = summ([e for e in events if e["bt"] == bt])
        if s:
            s["bt"] = bt; stats.append(s)
    alls = summ(events)
    if alls:
        alls["bt"] = "All breakouts"; stats.insert(0, alls)
    months_cut = spy_rows[max(0, len(spy_rows) - 63)][0]
    keep = sorted(events, key=lambda e: -(e["max"] or -99))[:240]
    recent = [e for e in sorted(events, key=lambda e: e["date"], reverse=True) if e not in keep][:80]
    events = keep + recent
    downs = sorted(downs, key=lambda e: e["date"], reverse=True)[:120]
    return {"asof": spy_rows[-1][0], "events": events, "bases": sorted(bases_now, key=lambda b: b["dist"]), "downs": downs, "stats": stats, "cut3": months_cut}


# ---------------------------------------------------------------- ETF finder (daily)
def etf_view(H, etfs, km):
    rows = []
    for t, e in etfs.items():
        r = H.get(t)
        if not r or len(r) < 30:
            continue
        p = perf(r)
        c = closes(r)
        rows.append({"k": km[t], "t": t, "n": e["n"], "g": e["g"], "th": e["th"], "ac": e["ac"], "c": e["c"], "sec": e["sec"], "last": r2(c[-1]),
                     "m1": p["m1"], "m3": p["m3"], "m6": p["m6"], "ytd": p["ytd"], "y1": p["y1"], "y3": p["y3"],
                     "a50": int(bool(sma(c, 50) and c[-1] > sma(c, 50))), "a200": int(bool(sma(c, 200) and c[-1] > sma(c, 200))), "asof": r[-1][0]})
    # momentum: average percentile of 1M / 3M / 6M / 1Y returns
    for key in ("m1", "m3", "m6", "y1"):
        v = sorted([x[key] for x in rows if x[key] is not None])
        for x in rows:
            x["_" + key] = (sum(1 for y in v if y <= x[key]) / len(v) * 100) if x[key] is not None and v else None
    for x in rows:
        ps = [x["_" + k] for k in ("m1", "m3", "m6", "y1") if x["_" + k] is not None]
        x["mom"] = round(sum(ps) / len(ps)) if ps else None
        for k in ("m1", "m3", "m6", "y1"):
            x.pop("_" + k)
    groups = []
    for t, e in etfs.items():
        if e["g"] not in groups:
            groups.append(e["g"])
    return {"asof": max((x["asof"] for x in rows), default=None), "rows": rows, "groups": groups}


# ---------------------------------------------------------------- SHORT (daily): daily short-sale volume
def _get(url, timeout=30):
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read().decode("utf-8", "ignore")


def short_view(prev, tickers, sessions):
    """prev: last v_short doc (keeps history). tickers: ticker -> key. sessions: recent trading dates (ISO), oldest first."""
    days = list((prev or {}).get("days") or [])
    hist = {t: list(v) for t, v in ((prev or {}).get("h") or {}).items()}
    mkt = list((prev or {}).get("mkt") or [])
    vol = dict((prev or {}).get("vol") or {})
    want = [d for d in sessions[-30:] if d not in days]
    got = 0
    for ds in want:
        try:
            txt = _get(f"https://ced04f.feed.invalid/equity/regsho/daily/CNMSshvol{ds.replace('-', '')}.txt")
        except Exception:
            continue
        sv = tv = 0
        day = {}
        for line in txt.splitlines()[1:]:
            p = line.split("|")
            if len(p) < 5 or not p[4].replace(".", "").isdigit():
                continue
            s, t_ = float(p[2]), float(p[4])
            sv += s; tv += t_
            sym = p[1].replace(".", "-")
            if sym in tickers and t_ > 0:
                day[sym] = (round(100 * s / t_, 1), int(t_))
        if tv <= 0 or not day:
            continue
        days.append(ds); got += 1
        mkt.append([ds, round(100 * sv / tv, 2)])
        for t in tickers:
            hist.setdefault(t, [None] * (len(days) - 1))
            hist[t].append(day.get(t, (None, 0))[0])
            if t in day:
                vol[t] = day[t][1]
        for t in hist:
            if len(hist[t]) < len(days):
                hist[t].extend([None] * (len(days) - len(hist[t])))
    order = sorted(range(len(days)), key=lambda i: days[i])[-60:]
    days = [days[i] for i in order]
    hist = {t: [v[i] if i < len(v) else None for i in order] for t, v in hist.items() if t in tickers}
    mkt = sorted({m[0]: m for m in mkt}.values())[-60:]
    return {"days": days, "mkt": mkt, "h": hist, "vol": {t: vol[t] for t in vol if t in tickers}, "keys": {t: tickers[t] for t in hist}}, got


# ---------------------------------------------------------------- CMDTY (weekly releases): official weekly petroleum data
EIA = [("crude", "Commercial crude stocks", "WCESTUS1", "M bbl", "Crude oil"), ("spr", "Strategic reserve", "WCSSTUS1", "M bbl", "Crude oil"),
       ("prod", "Crude production", "WCRFPUS2", "k b/d", "Crude oil"), ("util", "Refinery utilization", "WPULEUS3", "%", "Crude oil"),
       ("imp", "Crude imports", "WCRIMUS2", "k b/d", "Crude oil"), ("exp", "Crude exports", "WCREXUS2", "k b/d", "Crude oil"),
       ("gas", "Gasoline stocks", "WGTSTUS1", "M bbl", "Products"), ("dist", "Distillate stocks", "WDISTUS1", "M bbl", "Products"),
       ("gasd", "Gasoline demand", "WGFUPUS2", "k b/d", "Products"), ("distd", "Distillate demand", "WDIUPUS2", "k b/d", "Products"),
       ("cush", "Cushing crude stocks", "W_EPC0_SAX_YCUOK_MBBL", "M bbl", "Crude oil"), ("ngs", "Natural gas storage", "NW2_EPG0_SWO_R48_BCF", "Bcf", "Natural gas")]


def _eia_series(code):
    base = "https://d3c52f.feed.invalid/dnav/ng/hist/%s" if code.startswith("NW2") else "https://d3c52f.feed.invalid/dnav/pet/hist/LeafHandler.ashx?n=PET&s=%s&f=W"
    html = None
    for attempt in range(3):
        try:
            html = _get(base % (code.lower().replace("_bcf", "_bcfw.htm") if code.startswith("NW2") else code), 45)
            break
        except Exception:
            if attempt == 2:
                raise
            time.sleep(3)
    out = []
    for m in re.finditer(r"<td class='B6'>(?:&nbsp;)*\s*(\d{4})-(\w{3})</td>(.*?)</tr>", html, re.S):
        yr = int(m.group(1))
        cells = re.findall(r"<td class='B5'>([\d/]*)(?:&nbsp;)*</td>\s*<td class='B3'>([\d,.\-]*)(?:&nbsp;)*", m.group(3))
        for md, v in cells:
            if not md or not v or v in ("-", "--"):
                continue
            mm, dd = (int(x) for x in md.split("/"))
            y = yr + 1 if (m.group(2) == "Dec" and mm == 1) else yr
            try:
                out.append([date(y, mm, dd).isoformat(), float(v.replace(",", ""))])
            except ValueError:
                pass
    return sorted(out)


def cmd_hours(prev):
    """Hours between weekly-petroleum checks: 6 normally, every half hour once a Wednesday / Thursday release is due and not yet in."""
    now = datetime.now(ZoneInfo("America/Los_Angeles"))
    if now.weekday() in (2, 3) and (now.hour, now.minute) >= (7, 35):
        exp = (now.date() - timedelta(days=(now.weekday() - 4) % 7 or 7)).isoformat()
        rows = {r["k"]: r["d"] for r in (prev or {}).get("rows", [])}
        need = [k for k, *_ in EIA if (k == "ngs" and now.weekday() == 3 or k != "ngs") and rows.get(k, "") < exp]
        if need:
            return 0.5
    return 6


def cmdty_view():
    series, rows = {}, []
    for key, name, code, unit, grp in EIA:
        try:
            s = _eia_series(code)
        except Exception:
            continue
        if len(s) < 300:
            continue
        s = s[-(52 * 6 + 4):]
        if unit == "M bbl":
            s = [[d, round(v / 1000, 1)] for d, v in s]
        last_d = date.fromisoformat(s[-1][0])
        wk = last_d.isocalendar()[1]
        def same_week(y):
            c = [v for d, v in s if date.fromisoformat(d).year == y and abs(date.fromisoformat(d).isocalendar()[1] - wk) <= 0]
            return c[0] if c else None
        prior = [same_week(last_d.year - i) for i in range(1, 6)]
        prior = [p for p in prior if p is not None]
        avg5 = sum(prior) / len(prior) if prior else None
        lo5, hi5 = (min(prior), max(prior)) if prior else (None, None)
        last, prevv = s[-1][1], s[-2][1]
        vsavg = (last - avg5) if unit == "%" else ((last / avg5 - 1) * 100 if avg5 else None)
        rng = (100 * (last - lo5) / (hi5 - lo5)) if prior and hi5 != lo5 else None
        rows.append({"k": key, "n": name, "u": unit, "g": grp, "d": s[-1][0], "last": last, "wk": r2(last - prevv, 1), "vs5": r2(vsavg, 1), "rng": r2(rng, 0),
                     "ly": same_week(last_d.year - 1)})
        # seasonal frame: by ISO week, this year, last year, 5-year avg / min / max
        by = {}
        for d, v in s:
            dd = date.fromisoformat(d)
            by.setdefault(dd.year, {})[dd.isocalendar()[1]] = v
        y0 = last_d.year
        five = [by.get(y0 - i, {}) for i in range(1, 6)]
        seas = []
        for w in range(1, 53):
            vals = [f[w] for f in five if w in f]
            seas.append([w, by.get(y0, {}).get(w), by.get(y0 - 1, {}).get(w), r2(sum(vals) / len(vals), 1) if vals else None, min(vals) if vals else None, max(vals) if vals else None])
        series[key] = {"s": s[-160:], "seas": seas}
    return {"rows": rows, "series": series, "asof": max((r["d"] for r in rows), default=None)}


# ---------------------------------------------------------------- FX desk (daily)
def fx_view(H, groups):
    """H: key -> [(date, close, vol)]; groups: [(group, [keys])]."""
    out, vols = [], {}
    for g, keys in groups:
        for k in keys:
            rows = H.get(k)
            if not rows or len(rows) < 260:
                continue
            c = [r[1] for r in rows if r[1]]
            d = [r[0] for r in rows if r[1]]
            y = d[-1][:4]
            base = [v for dd, v in zip(d, c) if dd < y + "-01-01"]
            rv = []
            for i in range(22, len(c)):
                lr = [math.log(c[j] / c[j - 1]) for j in range(i - 20, i + 1)]
                m = sum(lr) / len(lr)
                rv.append(math.sqrt(sum((x - m) ** 2 for x in lr) / (len(lr) - 1)) * math.sqrt(252) * 100)
            s50, s200 = sum(c[-50:]) / 50, sum(c[-200:]) / 200
            tr = "UP" if c[-1] > s50 > s200 else ("DOWN" if c[-1] < s50 < s200 else "MIXED")
            med = stx.median(rv) if rv else None
            out.append({"k": k, "g": g, "d": d[-1], "last": c[-1], "d1": r2((c[-1] / c[-2] - 1) * 100), "m3": r2((c[-1] / c[-64] - 1) * 100), "ytd": r2((c[-1] / base[-1] - 1) * 100) if base else None,
                        "rv": r2(rv[-1], 1) if rv else None, "rvm": r2(med, 1), "tr": tr, "s50": r2(s50, 5), "s200": r2(s200, 5),
                        "hi52": max(c[-252:]), "lo52": min(c[-252:])})
            vols[k] = [[dd, r2(v, 2)] for dd, v in zip(d[-len(rv):], rv)][-260:]
    return {"rows": out, "rv": vols, "asof": max((r["d"] for r in out), default=None)}
