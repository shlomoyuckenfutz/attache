"""Computed views for Attaché Terminal: breadth, sentiment, groups, seasonality, macro, credit, futures.

Pure functions over daily series ({key: [(date, close, volume), ...]}) plus free official series
(Treasury yields, credit spreads, macro releases, weekly positioning reports). No vendor names are written.
"""
from __future__ import annotations
import csv, io, math, re, zipfile
from datetime import date, timedelta


def rnd(v, d=2):
    try:
        v = float(v)
    except Exception:
        return None
    return round(v, d) if math.isfinite(v) else None


def closes(series):
    return [(r[0], r[1]) for r in series if r[1] is not None]


def by_date(series):
    return {d: c for d, c in closes(series)}


def pct(a, b):
    if a in (None, 0) or b is None:
        return None
    return (b / a - 1) * 100


def ret_back(cl, days):
    if len(cl) < 2:
        return None
    last_d, last_c = cl[-1]
    cut = (date.fromisoformat(last_d) - timedelta(days=days)).isoformat()
    base = [c for d, c in cl if d <= cut]
    return pct(base[-1], last_c) if base else None


def ret_ytd(cl):
    if not cl:
        return None
    y = cl[-1][0][:4]
    base = [c for d, c in cl if d < f"{y}-01-01"]
    return pct(base[-1], cl[-1][1]) if base else None


def sma(vals, n):
    out = [None] * len(vals)
    s = 0.0
    for i, v in enumerate(vals):
        s += v
        if i >= n:
            s -= vals[i - n]
        if i >= n - 1:
            out[i] = s / n
    return out


def percentile(hist, v):
    h = [x for x in hist if x is not None]
    if not h or v is None:
        return None
    return round(100 * sum(1 for x in h if x <= v) / len(h))


def ema(vals, n):
    k = 2 / (n + 1)
    out, e = [], None
    for v in vals:
        e = v if e is None else v * k + e * (1 - k)
        out.append(e)
    return out


# ---------------------------------------------------------------- breadth
def breadth(H, universe, sectors):
    stocks = [k for k in universe if len(H.get(k) or []) > 260]
    if len(stocks) < 10:
        return None
    cal = [r[0] for r in H.get("SPY", [])]
    sma_by, hist_close = {}, {}
    for k in stocks:
        cl = [r[1] for r in H[k]]
        ds = [r[0] for r in H[k]]
        s20, s50, s200 = sma(cl, 20), sma(cl, 50), sma(cl, 200)
        sma_by[k] = {d: (cl[i], s20[i], s50[i], s200[i]) for i, d in enumerate(ds)}
        hist_close[k] = list(zip(ds, cl))
    days = cal[-260:]
    hist = []
    prev_close = {}
    for d in days:
        a20 = a50 = a200 = n20 = n50 = n200 = adv = dec = nh = nl = 0
        for k in stocks:
            row = sma_by[k].get(d)
            if not row:
                continue
            c, m20, m50, m200 = row
            if m20 is not None:
                n20 += 1; a20 += c > m20
            if m50 is not None:
                n50 += 1; a50 += c > m50
            if m200 is not None:
                n200 += 1; a200 += c > m200
            p = prev_close.get(k)
            if p is not None:
                adv += c > p; dec += c < p
            prev_close[k] = c
            win = [x for dd, x in hist_close[k] if dd <= d][-252:]
            if len(win) >= 200:
                nh += c >= max(win); nl += c <= min(win)
        hist.append({"d": d, "a20": rnd(100 * a20 / n20, 1) if n20 else None, "a50": rnd(100 * a50 / n50, 1) if n50 else None,
                     "a200": rnd(100 * a200 / n200, 1) if n200 else None, "adv": adv, "dec": dec, "nh": nh, "nl": nl,
                     "n": max(n20, n50, n200)})
    net = [h["adv"] - h["dec"] for h in hist]
    adl, s = [], 0
    for x in net:
        s += x; adl.append(s)
    e19, e39 = ema(net, 19), ema(net, 39)
    for i, h in enumerate(hist):
        h["adl"] = adl[i]; h["mcc"] = rnd(e19[i] - e39[i], 1)

    def dist(key):
        rows = H.get(key) or []
        out, ftd = [], None
        for i in range(1, len(rows)):
            d, c, v = rows[i][0], rows[i][1], rows[i][2]
            pc, pv = rows[i - 1][1], rows[i - 1][2]
            if pc and v and pv and v > pv:
                if c / pc - 1 <= -0.002:
                    out.append(d)
                if c / pc - 1 >= 0.0125 and i >= len(rows) - 10:
                    ftd = d
        last25 = {r[0] for r in rows[-25:]}
        days_ = [x for x in out if x in last25]
        return {"count": len(days_), "days": days_[-8:], "ftd": ftd}

    def direction(dd):
        c = dd["count"]
        if c >= 6:
            return "Correction"
        if c >= 4:
            return "Uptrend under pressure"
        return "Confirmed uptrend"

    spy_dd, qqq_dd = dist("SPY"), dist("QQQ")
    sec = []
    for k, n in sectors:
        rows = H.get(k) or []
        if len(rows) < 60:
            continue
        cl = [r[1] for r in rows]
        m20 = sma(cl, 20)[-1]
        m50 = sma(cl, 50)[-1]
        m200 = sma(cl, 200)[-1] if len(cl) >= 200 else None
        sec.append({"k": k, "n": n, "a20": cl[-1] > m20 if m20 else None, "a50": cl[-1] > m50 if m50 else None,
                    "a200": cl[-1] > m200 if m200 else None, "d1": rnd(pct(cl[-2], cl[-1]), 2) if len(cl) > 1 else None})
    last = hist[-1] if hist else {}
    return {"universe_n": len(stocks), "asof": last.get("d"), "hist": hist[-250:],
            "direction": [{"k": "SPY", "n": "S&P 500", **spy_dd, "dir": direction(spy_dd)},
                          {"k": "QQQ", "n": "Nasdaq-100", **qqq_dd, "dir": direction(qqq_dd)}],
            "sectors": sec}


# ---------------------------------------------------------------- sentiment
def sentiment(H, brd):
    def cl(k):
        return closes(H.get(k) or [])

    comps = []
    spx = cl("SPX")
    if len(spx) > 200:
        vals = [c for _, c in spx]
        m = sma(vals, 125)
        ratio = [vals[i] / m[i] - 1 for i in range(len(vals)) if m[i]]
        cur = ratio[-1]
        comps.append({"k": "mom", "n": "Market momentum", "score": percentile(ratio[-756:], cur),
                      "read": f"S&P 500 is {'above' if cur >= 0 else 'below'} its 125-day average by {abs(cur) * 100:.1f}%",
                      "asof": spx[-1][0]})
    vix = cl("VIX")
    if len(vix) > 60:
        vals = [c for _, c in vix]
        m = sma(vals, 50)
        ratio = [vals[i] / m[i] - 1 for i in range(len(vals)) if m[i]]
        cur = ratio[-1]
        sc = percentile(ratio[-756:], cur)
        comps.append({"k": "vol", "n": "Volatility", "score": 100 - sc if sc is not None else None,
                      "read": f"VIX {vals[-1]:.2f} is {'above' if cur >= 0 else 'below'} its 50-day average by {abs(cur) * 100:.1f}%",
                      "asof": vix[-1][0]})
    v9, v3 = cl("VIX9D"), cl("VIX3M")
    if vix and v9 and v3:
        dv, d9, d3 = by_date(vix), by_date(v9), by_date(v3)
        common = sorted(set(dv) & set(d9) & set(d3))
        if len(common) > 60:
            term = [(d9[d] / dv[d] + dv[d] / d3[d]) / 2 for d in common]
            sc = percentile(term[-756:], term[-1])
            shape = "backwardation (near-term fear)" if d9[common[-1]] > dv[common[-1]] else "contango (calm)"
            comps.append({"k": "term", "n": "Volatility term structure", "score": 100 - sc if sc is not None else None,
                          "read": f"9-day {d9[common[-1]]:.2f} · 30-day {dv[common[-1]]:.2f} · 3-month {d3[common[-1]]:.2f}: {shape}",
                          "asof": common[-1]})

    def spread(a, b, n=20):
        ma, mb = by_date(cl(a)), by_date(cl(b))
        common = sorted(set(ma) & set(mb))
        if len(common) <= n + 20:
            return None, None
        diff = [pct(ma[common[i - n]], ma[common[i]]) - pct(mb[common[i - n]], mb[common[i]]) for i in range(n, len(common))]
        return diff, common[-1]

    diff, d = spread("SPY", "TLT")
    if diff:
        comps.append({"k": "safe", "n": "Safe-haven demand", "score": percentile(diff[-756:], diff[-1]),
                      "read": (f"Stocks beat long bonds by {diff[-1]:.1f} pts over 20 days" if diff[-1] >= 0
                               else f"Long bonds beat stocks by {-diff[-1]:.1f} pts over 20 days"), "asof": d})
    diff, d = spread("HYG", "IEF")
    if diff:
        comps.append({"k": "junk", "n": "Junk-bond demand", "score": percentile(diff[-756:], diff[-1]),
                      "read": (f"High-yield beat Treasuries by {diff[-1]:.1f} pts over 20 days" if diff[-1] >= 0
                               else f"Treasuries beat high-yield by {-diff[-1]:.1f} pts over 20 days"), "asof": d})
    if brd and brd.get("hist"):
        h = [x["a50"] for x in brd["hist"] if x.get("a50") is not None]
        if h:
            comps.append({"k": "brd", "n": "Market breadth", "score": round(h[-1]),
                          "read": f"{h[-1]:.0f}% of the {brd['universe_n']}-stock basket is above its 50-day average",
                          "asof": brd.get("asof")})

    def pser(pairs, invert=False, days=260):
        out = {}
        vals = [v for _, v in pairs]
        for i in range(max(0, len(pairs) - days), len(pairs)):
            sc = percentile(vals[max(0, i - 755):i + 1], vals[i])
            if sc is not None:
                out[pairs[i][0]] = 100 - sc if invert else sc
        return out

    hs = []
    try:
        if len(spx) > 200:
            vals = [c for _, c in spx]; m = sma(vals, 125)
            hs.append(pser([(spx[i][0], vals[i] / m[i] - 1) for i in range(len(vals)) if m[i]]))
        if len(vix) > 60:
            vals = [c for _, c in vix]; m = sma(vals, 50)
            hs.append(pser([(vix[i][0], vals[i] / m[i] - 1) for i in range(len(vals)) if m[i]], True))
        if vix and v9 and v3:
            dv, d9, d3 = by_date(vix), by_date(v9), by_date(v3)
            cm = sorted(set(dv) & set(d9) & set(d3))
            hs.append(pser([(d, (d9[d] / dv[d] + dv[d] / d3[d]) / 2) for d in cm], True))
        for a, b in (("SPY", "TLT"), ("HYG", "IEF")):
            ma, mb = by_date(cl(a)), by_date(cl(b)); cm = sorted(set(ma) & set(mb))
            if len(cm) > 60:
                hs.append(pser([(cm[i], pct(ma[cm[i - 20]], ma[cm[i]]) - pct(mb[cm[i - 20]], mb[cm[i]])) for i in range(20, len(cm))]))
        if brd and brd.get("hist"):
            hs.append({x["d"]: round(x["a50"]) for x in brd["hist"] if x.get("a50") is not None})
    except Exception:
        hs = []
    hist = []
    for d, px in spx[-260:]:
        v = [h[d] for h in hs if d in h]
        if len(v) >= 4:
            hist.append([d, round(sum(v) / len(v)), rnd(px, 2)])

    def zone(s):
        if s is None:
            return None
        return "Extreme fear" if s < 25 else "Fear" if s < 45 else "Neutral" if s <= 55 else "Greed" if s <= 75 else "Extreme greed"

    for c in comps:
        c["zone"] = zone(c.get("score"))
    scores = [c["score"] for c in comps if c.get("score") is not None]
    comp = round(sum(scores) / len(scores)) if scores else None
    return {"score": comp, "zone": zone(comp), "components": comps, "hist": hist}


# ---------------------------------------------------------------- groups
def groups(H, sector_list, industry_list):
    spy = closes(H.get("SPY") or [])
    sm = by_date(spy)
    out = []
    for grp, lst in (("Sector", sector_list), ("Industry", industry_list)):
        for k, n in lst:
            c = closes(H.get(k) or [])
            if len(c) < 30:
                continue
            row = {"k": k, "n": n, "grp": grp, "last": rnd(c[-1][1], 2), "d": c[-1][0],
                   "d1": rnd(pct(c[-2][1], c[-1][1]), 2), "w1": rnd(ret_back(c, 7), 2), "m1": rnd(ret_back(c, 30), 2),
                   "m3": rnd(ret_back(c, 91), 2), "ytd": rnd(ret_ytd(c), 2)}
            for f, days in (("rs1m", 30), ("rs3m", 91)):
                a, b = ret_back(c, days), ret_back(spy, days)
                row[f] = rnd(a - b, 2) if a is not None and b is not None else None
            ratio = [(d, v / sm[d]) for d, v in c if d in sm and sm[d]][-130:]
            if ratio:
                b0 = ratio[0][1]
                row["rsline"] = [[d, rnd(v / b0 * 100, 2)] for d, v in ratio]
            vals = [x[1] for x in c]
            m50 = sma(vals, 50)[-1]
            row["a50"] = vals[-1] > m50 if m50 else None
            out.append(row)
    ranked = sorted([r for r in out if r.get("rs3m") is not None], key=lambda r: -r["rs3m"])
    for i, r in enumerate(ranked):
        r["rank"] = i + 1
    return {"rows": out, "n": len(out)}


# ---------------------------------------------------------------- seasonality
SEAS_QUICK = {"SPY", "QQQ", "IWM", "GOLD", "WTI", "BTC", "SPX", "NDX"}


def seasonality(H, keys):
    out = {}
    for k in keys:
        c = closes(H.get(k) or [])
        if len(c) < 260 * 3:
            continue
        me = {}
        for d, v in c:
            me[(int(d[:4]), int(d[5:7]))] = v
        months = sorted(me)
        mret = {}
        for i in range(1, len(months)):
            y, m = months[i]
            r = pct(me[months[i - 1]], me[(y, m)])
            if r is not None:
                mret.setdefault(m, []).append((y, r))
        cur_year = int(c[-1][0][:4])
        mon = []
        for m in range(1, 13):
            hist = [r for y, r in mret.get(m, []) if y < cur_year]
            this = [r for y, r in mret.get(m, []) if y == cur_year]
            mon.append({"m": m, "avg": rnd(sum(hist) / len(hist), 2) if hist else None,
                        "hit": round(100 * sum(1 for r in hist if r > 0) / len(hist)) if hist else None,
                        "n": len(hist), "cur": rnd(this[0], 2) if this else None})
        years = sorted({int(d[:4]) for d, _ in c})
        paths = {}
        for y in years:
            yc = [v for d, v in c if d[:4] == str(y)]
            first_day = next((d for d, _ in c if d[:4] == str(y)), None)
            # only index years whose history starts at the year's first sessions
            if len(yc) > 20 and yc[0] and first_day and first_day[5:] <= "01-10":
                paths[y] = [v / yc[0] * 100 for v in yc]
        past = [y for y in years if y < cur_year and y in paths]
        avg_path = []
        if past:
            for i in range(253):
                vals = [paths[y][i] for y in past if i < len(paths[y])]
                if len(vals) < max(1, len(past) // 2):
                    break
                avg_path.append(rnd(sum(vals) / len(vals), 2))
        dom = {i: [] for i in range(1, 32)}
        wom = {i: [] for i in range(1, 54)}
        for i in range(1, len(c)):
            r = pct(c[i - 1][1], c[i][1])
            if r is None:
                continue
            dom[int(c[i][0][8:10])].append(r)
            wom[date.fromisoformat(c[i][0]).isocalendar()[1]].append(r)
        grid = {}
        for m in range(1, 13):
            for y, r in mret.get(m, []):
                if y >= cur_year - 15:
                    grid.setdefault(str(y), [None] * 12)[m - 1] = rnd(r, 2)
        hasav = [x for x in mon if x["avg"] is not None]
        best = max(hasav, key=lambda x: x["avg"])["m"] if hasav else None
        worst = min(hasav, key=lambda x: x["avg"])["m"] if hasav else None
        ypaths = {}
        if k in SEAS_QUICK:
            for y in [y for y in past][-12:]:
                ypaths[str(y)] = [rnd(x, 1) for x in paths[y]]
        out[k] = {"from": c[0][0], "to": c[-1][0], "years": len(past), "cur_year": cur_year,
                  "grid": grid, "best": best, "worst": worst, "ypaths": ypaths,
                  "months": mon, "avg_path": avg_path,
                  "cur_path": [rnd(x, 2) for x in paths.get(cur_year, [])],
                  "dom": [{"d": i, "avg": rnd(sum(v) / len(v), 3) if v else None} for i, v in dom.items()],
                  "woy": [{"w": i, "avg": rnd(sum(v) / len(v), 3) if v else None,
                           "hit": round(100 * sum(1 for r in v if r > 0) / len(v)) if v else None} for i, v in wom.items()]}
    return out


# ---------------------------------------------------------------- official series
def fred(sid, start):
    import requests
    r = requests.get(f"https://2ab1aa.feed.invalid/graph/fredgraph.csv?id={sid}&cosd={start}", timeout=40)
    rows = []
    for row in csv.reader(io.StringIO(r.text)):
        if len(row) == 2 and re.fullmatch(r"\d{4}-\d{2}-\d{2}", row[0]):
            v = rnd(row[1], 4)
            if v is not None:
                rows.append([row[0], v])
    return rows


def corr(a, b):
    n = len(a)
    if n < 5:
        return None
    ma, mb = sum(a) / n, sum(b) / n
    va = sum((x - ma) ** 2 for x in a)
    vb = sum((x - mb) ** 2 for x in b)
    if va <= 0 or vb <= 0:
        return None
    return sum((x - ma) * (y - mb) for x, y in zip(a, b)) / math.sqrt(va * vb)


def macro(H, F):
    curve_ids = [("3M", "DGS3MO"), ("2Y", "DGS2"), ("5Y", "DGS5"), ("10Y", "DGS10"), ("30Y", "DGS30")]
    maps = {lab: dict(F.get(sid) or []) for lab, sid in curve_ids}
    alld = sorted(set.intersection(*[set(m) for m in maps.values()])) if all(maps.values()) else []

    def snap(target):
        ds = [d for d in alld if d <= target]
        if not ds:
            return None
        d = ds[-1]
        return {"d": d, "pts": [[lab, maps[lab][d]] for lab, _ in curve_ids]}

    last = alld[-1] if alld else None
    curves = {}
    if last:
        ld = date.fromisoformat(last)
        curves = {"now": snap(last), "w1": snap((ld - timedelta(days=7)).isoformat()),
                  "m1": snap((ld - timedelta(days=30)).isoformat()), "y1": snap((ld - timedelta(days=365)).isoformat())}
    s2s10 = [[d, rnd(maps["10Y"][d] - maps["2Y"][d], 3)] for d in alld][-260:]
    s3m10 = [[d, rnd(maps["10Y"][d] - maps["3M"][d], 3)] for d in alld][-260:]
    keys = [("SPX", "S&P 500"), ("NDX", "Nasdaq-100"), ("RUT", "Russell 2000"), ("US10Y", "10Y yield"), ("DXY", "Dollar"),
            ("EURUSD", "EUR/USD"), ("USDJPY", "USD/JPY"), ("WTI", "WTI"), ("GOLD", "Gold"), ("BTC", "Bitcoin"), ("VIX", "VIX"),
            ("HYG", "High yield")]
    cm = {k: by_date(closes(H.get(k) or [])) for k, _ in keys}
    ks = [k for k, _ in keys if len(cm[k]) > 70]

    def aligned(n):
        common = None
        for k in ks:
            s = set(cm[k])
            common = s if common is None else common & s
        common = sorted(common or [])[-(n + 1):]
        return {k: [pct(cm[k][common[i - 1]], cm[k][common[i]]) or 0 for i in range(1, len(common))] for k in ks}

    r20, r60 = aligned(20), aligned(60)
    M20 = [[rnd(corr(r20[a], r20[b]), 2) for b in ks] for a in ks]
    M60 = [[rnd(corr(r60[a], r60[b]), 2) for b in ks] for a in ks]

    def yoy(rows):
        m = dict(rows)
        out = []
        for d, v in rows:
            p = m.get(f"{int(d[:4]) - 1}-{d[5:]}")
            if p:
                out.append([d, rnd((v / p - 1) * 100, 2)])
        return out

    cpi = yoy(F.get("CPIAUCSL") or [])
    core = yoy(F.get("PCEPILFE") or [])
    pay = F.get("PAYEMS") or []
    pay_chg = [[pay[i][0], rnd(pay[i][1] - pay[i - 1][1], 0)] for i in range(1, len(pay))]
    un = F.get("UNRATE") or []
    ff = F.get("DFF") or []
    tiles = []
    for lab, rows, unit in (("CPI y/y", cpi, "%"), ("Core PCE y/y", core, "%"), ("Unemployment rate", un, "%"),
                            ("Nonfarm payrolls, monthly change", pay_chg, "k"), ("Fed funds (effective)", ff, "%")):
        if rows:
            tiles.append({"n": lab, "d": rows[-1][0], "v": rows[-1][1], "prev": rows[-2][1] if len(rows) > 1 else None, "u": unit})
    return {"curves": curves, "curve_asof": last, "s2s10": s2s10, "s3m10": s3m10,
            "corr": {"keys": [[k, n] for k, n in keys if k in ks], "m20": M20, "m60": M60},
            "tiles": tiles, "cpi_hist": cpi[-120:], "un_hist": un[-120:], "pay_hist": pay_chg[-120:]}


def credit(H, F):
    def stat(rows):
        if not rows:
            return None
        win = rows[-252 * 5:]
        wv = [v for _, v in win]
        last = rows[-1]
        back = lambda n: rows[-1 - n][1] if len(rows) > n else None
        return {"d": last[0], "v": last[1], "w1": rnd((last[1] - back(5)) * 100, 0) if back(5) is not None else None,
                "m1": rnd((last[1] - back(21)) * 100, 0) if back(21) is not None else None,
                "pct5y": percentile(wv, last[1]), "lo": min(wv), "hi": max(wv),
                "avg": rnd(sum(wv) / len(wv), 2), "hist": win[-756:]}

    etfs = []
    for k, n in (("HYG", "High-yield bonds"), ("JNK", "High-yield bonds (JNK)"), ("LQD", "Investment-grade bonds"),
                 ("IEF", "7-10Y Treasuries"), ("TLT", "20Y+ Treasuries"), ("BKLN", "Senior loans"), ("EMB", "EM dollar bonds")):
        c = closes(H.get(k) or [])
        if len(c) > 2:
            etfs.append({"k": k, "n": n, "last": rnd(c[-1][1]), "d": c[-1][0], "d1": rnd(pct(c[-2][1], c[-1][1]), 2),
                         "w1": rnd(ret_back(c, 7), 2), "m1": rnd(ret_back(c, 30), 2), "ytd": rnd(ret_ytd(c), 2)})

    def ratio(a, b):
        ma, mb = by_date(closes(H.get(a) or [])), by_date(closes(H.get(b) or []))
        common = sorted(set(ma) & set(mb))[-260:]
        return [[d, rnd(ma[d] / mb[d], 4)] for d in common if mb[d]]

    hys, igs = stat(F.get("BAMLH0A0HYM2") or []), stat(F.get("BAMLC0A0CM") or [])
    read = []
    if hys:
        p = hys["pct5y"]
        tone = "calm" if p < 30 else "normal" if p < 70 else "elevated" if p < 90 else "stressed"
        read.append(f"High-yield spreads are {hys['v']:.2f}%, in the {p}th percentile of the last 5 years: {tone}.")
        if hys["m1"] is not None:
            read.append(f"They {'widened' if hys['m1'] > 0 else 'tightened'} {abs(hys['m1']):.0f} bp over the last month.")
    if igs:
        read.append(f"Investment-grade spreads are {igs['v']:.2f}% ({igs['pct5y']}th percentile).")
    return {"hy": hys, "ig": igs, "etfs": etfs, "hyg_ief": ratio("HYG", "IEF"), "lqd_ief": ratio("LQD", "IEF"), "read": read}


# ---------------------------------------------------------------- futures: curve, positioning, specs
MONTHS = "FGHJKMNQUVXZ"
EXCH = {"ES": "CME", "NQ": "CME", "RTY": "CME", "YM": "CBT", "ZT": "CBT", "ZF": "CBT", "ZN": "CBT", "TN": "CBT", "ZB": "CBT",
        "UB": "CBT", "ZQ": "CBT", "CL": "NYM", "BZ": "NYM", "NG": "NYM", "RB": "NYM", "HO": "NYM", "GC": "CMX", "SI": "CMX",
        "HG": "CMX", "PL": "NYM", "PA": "NYM", "ZC": "CBT", "ZS": "CBT", "ZW": "CBT", "ZL": "CBT", "ZM": "CBT", "KC": "NYB",
        "SB": "NYB", "CC": "NYB", "CT": "NYB", "LE": "CME", "HE": "CME", "GF": "CME", "6E": "CME", "6J": "CME", "6B": "CME",
        "6A": "CME", "6C": "CME", "BTC": "CME"}
SPECS = {
    "ES": ("0.25", "$12.50", "$50 × index", "index pts", "Sun–Fri 6:00 PM–5:00 PM", "CME"),
    "NQ": ("0.25", "$5.00", "$20 × index", "index pts", "Sun–Fri 6:00 PM–5:00 PM", "CME"),
    "RTY": ("0.10", "$5.00", "$50 × index", "index pts", "Sun–Fri 6:00 PM–5:00 PM", "CME"),
    "YM": ("1", "$5.00", "$5 × index", "index pts", "Sun–Fri 6:00 PM–5:00 PM", "CBOT"),
    "ZT": ("1/8 of 1/32", "$15.625", "$200,000 face", "pts of par", "Sun–Fri 6:00 PM–5:00 PM", "CBOT"),
    "ZF": ("1/4 of 1/32", "$7.8125", "$100,000 face", "pts of par", "Sun–Fri 6:00 PM–5:00 PM", "CBOT"),
    "ZN": ("1/2 of 1/32", "$15.625", "$100,000 face", "pts of par", "Sun–Fri 6:00 PM–5:00 PM", "CBOT"),
    "TN": ("1/2 of 1/32", "$15.625", "$100,000 face", "pts of par", "Sun–Fri 6:00 PM–5:00 PM", "CBOT"),
    "ZB": ("1/32", "$31.25", "$100,000 face", "pts of par", "Sun–Fri 6:00 PM–5:00 PM", "CBOT"),
    "UB": ("1/32", "$31.25", "$100,000 face", "pts of par", "Sun–Fri 6:00 PM–5:00 PM", "CBOT"),
    "ZQ": ("0.0025", "$10.4175", "$5,000,000", "100 − rate", "Sun–Fri 6:00 PM–5:00 PM", "CBOT"),
    "CL": ("0.01", "$10.00", "1,000 barrels", "USD/barrel", "Sun–Fri 6:00 PM–5:00 PM", "NYMEX"),
    "BZ": ("0.01", "$10.00", "1,000 barrels", "USD/barrel", "Sun–Fri 6:00 PM–5:00 PM", "NYMEX"),
    "NG": ("0.001", "$10.00", "10,000 MMBtu", "USD/MMBtu", "Sun–Fri 6:00 PM–5:00 PM", "NYMEX"),
    "RB": ("0.0001", "$4.20", "42,000 gallons", "USD/gallon", "Sun–Fri 6:00 PM–5:00 PM", "NYMEX"),
    "HO": ("0.0001", "$4.20", "42,000 gallons", "USD/gallon", "Sun–Fri 6:00 PM–5:00 PM", "NYMEX"),
    "GC": ("0.10", "$10.00", "100 troy oz", "USD/oz", "Sun–Fri 6:00 PM–5:00 PM", "COMEX"),
    "SI": ("0.005", "$25.00", "5,000 troy oz", "USD/oz", "Sun–Fri 6:00 PM–5:00 PM", "COMEX"),
    "HG": ("0.0005", "$12.50", "25,000 lb", "USD/lb", "Sun–Fri 6:00 PM–5:00 PM", "COMEX"),
    "PL": ("0.10", "$5.00", "50 troy oz", "USD/oz", "Sun–Fri 6:00 PM–5:00 PM", "NYMEX"),
    "PA": ("0.50", "$50.00", "100 troy oz", "USD/oz", "Sun–Fri 6:00 PM–5:00 PM", "NYMEX"),
    "ZC": ("0.25", "$12.50", "5,000 bushels", "cents/bushel", "Sun–Fri 8:00 PM–8:45 AM, 9:30 AM–2:20 PM", "CBOT"),
    "ZW": ("0.25", "$12.50", "5,000 bushels", "cents/bushel", "Sun–Fri 8:00 PM–8:45 AM, 9:30 AM–2:20 PM", "CBOT"),
    "ZS": ("0.25", "$12.50", "5,000 bushels", "cents/bushel", "Sun–Fri 8:00 PM–8:45 AM, 9:30 AM–2:20 PM", "CBOT"),
    "KC": ("0.05", "$18.75", "37,500 lb", "cents/lb", "Mon–Fri 4:15 AM–1:30 PM", "ICE"),
    "SB": ("0.01", "$11.20", "112,000 lb", "cents/lb", "Mon–Fri 3:30 AM–1:00 PM", "ICE"),
    "CC": ("1", "$10.00", "10 metric tons", "USD/ton", "Mon–Fri 4:45 AM–1:30 PM", "ICE"),
    "CT": ("0.01", "$5.00", "50,000 lb", "cents/lb", "Mon–Fri 9:00 PM–2:20 PM", "ICE"),
    "LE": ("0.025", "$10.00", "40,000 lb", "cents/lb", "Mon–Fri 9:30 AM–2:05 PM", "CME"),
    "HE": ("0.025", "$10.00", "40,000 lb", "cents/lb", "Mon–Fri 9:30 AM–2:05 PM", "CME"),
    "6E": ("0.00005", "$6.25", "€125,000", "USD/EUR", "Sun–Fri 6:00 PM–5:00 PM", "CME"),
    "6J": ("0.0000005", "$6.25", "¥12,500,000", "USD/JPY", "Sun–Fri 6:00 PM–5:00 PM", "CME"),
    "6B": ("0.0001", "$6.25", "£62,500", "USD/GBP", "Sun–Fri 6:00 PM–5:00 PM", "CME"),
    "BTC": ("5", "$25.00", "5 bitcoin", "USD/BTC", "Sun–Fri 6:00 PM–5:00 PM", "CME"),
}


def contract_symbols(root, today):
    ex = EXCH.get(root)
    if not ex:
        return []
    out = []
    y, m = today.year, today.month
    for i in range(0, 15):
        mm = (m - 1 + i) % 12
        yy = y + (m - 1 + i) // 12
        out.append((f"{root}{MONTHS[mm]}{yy % 100:02d}.{ex}", f"{MONTHS[mm]}{yy % 100:02d}", yy, mm + 1))
    return out


def fetch_curves(today, prev=None):
    """Listed contract months per root. The batch download silently drops symbols now and then, so roots with
    fewer than 4 months get a one-by-one retry, and months seen in the last good file (within 6 days) are kept."""
    import warnings
    warnings.filterwarnings("ignore")
    import qlib as yf
    allsyms, owner = [], {}
    for root in EXCH:
        for s_, lab, yy, mm in contract_symbols(root, today):
            allsyms.append(s_); owner[s_] = (root, lab, yy, mm)
    curves = {}

    def add(sym, close, d):
        root, lab, yy, mm = owner[sym]
        curves.setdefault(root, {})[lab] = {"m": lab, "y": yy, "mo": mm, "px": rnd(close, 4), "d": d}

    try:
        df = yf.download(allsyms, period="5d", interval="1d", auto_adjust=False, progress=False, group_by="ticker", threads=True)
        for s_ in allsyms:
            try:
                c = df[s_]["Close"].dropna()
            except Exception:
                continue
            if len(c):
                add(s_, float(c.iloc[-1]), str(c.index[-1].date()))
    except Exception:
        pass
    for root in EXCH:
        if len(curves.get(root, {})) >= 4:
            continue
        for s_ in [x for x in allsyms if owner[x][0] == root][:13]:
            if owner[s_][1] in curves.get(root, {}):
                continue
            try:
                h = yf.Ticker(s_).history(period="5d", auto_adjust=False)
                if len(h):
                    add(s_, float(h["Close"].dropna().iloc[-1]), str(h.index[-1].date()))
            except Exception:
                pass
    out = {}
    cutoff = (today - timedelta(days=6)).isoformat()
    for root in EXCH:
        d = dict(curves.get(root, {}))
        for x in ((prev or {}).get(root) or []):
            if x["m"] not in d and x.get("d", "") >= cutoff:
                d[x["m"]] = x
        rows = sorted(d.values(), key=lambda x: (x["y"], x["mo"]))
        if rows:
            out[root] = rows[:8]
    return out


WANT_FIN = {"ES": "E-MINI S&P 500 - CHICAGO MERCANTILE EXCHANGE", "NQ": "NASDAQ-100 Consolidated - CHICAGO MERCANTILE EXCHANGE",
            "RTY": "RUSSELL E-MINI - CHICAGO MERCANTILE EXCHANGE", "ZN": "UST 10Y NOTE - CHICAGO BOARD OF TRADE",
            "ZB": "UST BOND - CHICAGO BOARD OF TRADE", "ZT": "UST 2Y NOTE - CHICAGO BOARD OF TRADE",
            "ZF": "UST 5Y NOTE - CHICAGO BOARD OF TRADE", "6E": "EURO FX - CHICAGO MERCANTILE EXCHANGE",
            "6J": "JAPANESE YEN - CHICAGO MERCANTILE EXCHANGE", "6B": "BRITISH POUND - CHICAGO MERCANTILE EXCHANGE",
            "6A": "AUSTRALIAN DOLLAR - CHICAGO MERCANTILE EXCHANGE", "6C": "CANADIAN DOLLAR - CHICAGO MERCANTILE EXCHANGE",
            "BTC": "BITCOIN - CHICAGO MERCANTILE EXCHANGE"}
WANT_DIS = {"CL": "WTI-PHYSICAL - NEW YORK MERCANTILE EXCHANGE", "NG": "NAT GAS NYME - NEW YORK MERCANTILE EXCHANGE",
            "GC": "GOLD - COMMODITY EXCHANGE INC.", "SI": "SILVER - COMMODITY EXCHANGE INC.",
            "HG": "COPPER- #1 - COMMODITY EXCHANGE INC.", "PL": "PLATINUM - NEW YORK MERCANTILE EXCHANGE",
            "PA": "PALLADIUM - NEW YORK MERCANTILE EXCHANGE", "ZC": "CORN - CHICAGO BOARD OF TRADE",
            "ZS": "SOYBEANS - CHICAGO BOARD OF TRADE", "ZW": "WHEAT-SRW - CHICAGO BOARD OF TRADE",
            "ZL": "SOYBEAN OIL - CHICAGO BOARD OF TRADE", "ZM": "SOYBEAN MEAL - CHICAGO BOARD OF TRADE",
            "KC": "COFFEE C - ICE FUTURES U.S.", "SB": "SUGAR NO. 11 - ICE FUTURES U.S.",
            "CC": "COCOA - ICE FUTURES U.S.", "CT": "COTTON NO. 2 - ICE FUTURES U.S.",
            "LE": "LIVE CATTLE - CHICAGO MERCANTILE EXCHANGE", "HE": "LEAN HOGS - CHICAGO MERCANTILE EXCHANGE",
            "GF": "FEEDER CATTLE - CHICAGO MERCANTILE EXCHANGE"}


def cot_history(years):
    import requests
    data = {}

    def load(url, want, spec_l, spec_s, hed_l, hed_s):
        try:
            r = requests.get(url, timeout=120, headers={"User-Agent": "Mozilla/5.0"})
        except Exception:
            return
        if r.status_code != 200:
            return
        if url.endswith(".zip"):
            z = zipfile.ZipFile(io.BytesIO(r.content))
            text = z.read(z.namelist()[0]).decode("latin-1")
        else:
            text = r.content.decode("latin-1")
        rev = {v: k for k, v in want.items()}
        for row in csv.reader(io.StringIO(text)):
            if len(row) < 20:
                continue
            k = rev.get(row[0].strip())
            if not k or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", row[2]):
                continue
            try:
                sl, ss = float(row[spec_l]), float(row[spec_s])
                hl, hs = float(row[hed_l]), float(row[hed_s])
                oi = float(row[7])
            except ValueError:
                continue
            data.setdefault(k, {})[row[2]] = {"spec": sl - ss, "hedge": hl - hs, "oi": oi}

    for y in years:
        load(f"https://105f58.feed.invalid/files/dea/history/fut_fin_txt_{y}.zip", WANT_FIN, 14, 15, 11, 12)
        load(f"https://105f58.feed.invalid/files/dea/history/fut_disagg_txt_{y}.zip", WANT_DIS, 13, 14, 8, 9)
    load("https://105f58.feed.invalid/dea/newcot/FinFutWk.txt", WANT_FIN, 14, 15, 11, 12)
    load("https://105f58.feed.invalid/dea/newcot/f_disagg.txt", WANT_DIS, 13, 14, 8, 9)
    out = {}
    for k, m in data.items():
        ds = sorted(m)[-160:]
        hist = [[d, round(m[d]["spec"]), round(m[d]["hedge"]), round(m[d]["oi"])] for d in ds]
        specs = [h[1] for h in hist]
        fin = k in WANT_FIN
        out[k] = {"kind": "leveraged funds" if fin else "managed money",
                  "hedge_kind": "asset managers" if fin else "producers / merchants",
                  "hist": hist, "pct": percentile(specs, specs[-1]) if specs else None, "asof": ds[-1] if ds else None}
    return out
