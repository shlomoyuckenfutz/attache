"""Extra symbols and the VOL / CORR / CRYPTO view files for Attaché Terminal (free delayed data only).

Extra symbols come from terminal_lists/*.json. They are quoted in x.json (hidden from the monitor, searchable in the command
bar) and get s_<KEY>.json chart files. No vendor or source names are written.
"""
from __future__ import annotations
import json, math, time
from datetime import datetime, timedelta, date
from pathlib import Path

HERE = Path(__file__).resolve().parent
LISTS = HERE / "terminal_lists"


def load_extras(main_keys):
    rows, seen = [], set(main_keys)
    for f in sorted(LISTS.glob("*.json")):
        try:
            doc = json.loads(f.read_text())
        except Exception:
            continue
        for name, lst in doc.items():
            if name.startswith("_") or not isinstance(lst, list):
                continue
            for r in lst:
                if not isinstance(r, list) or len(r) < 5:
                    continue
                k, sym, n, g, dec = r[:5]
                if k in seen or not sym:
                    continue
                seen.add(k)
                rows.append((k, sym, n, g, int(dec)))
    return rows


def rnd(v, d=2):
    try:
        if v is None or v != v:
            return None
        return round(float(v), d)
    except Exception:
        return None


def rets(rows, yld=False):
    out = {}
    for a, b in zip(rows, rows[1:]):
        if a[1] and b[1]:
            out[b[0]] = (b[1] - a[1]) if yld else (b[1] / a[1] - 1)
    return out


def corr_of(a, b):
    n = len(a)
    if n < 10:
        return None
    ma, mb = sum(a) / n, sum(b) / n
    sab = sum((x - ma) * (y - mb) for x, y in zip(a, b))
    saa = sum((x - ma) ** 2 for x in a)
    sbb = sum((y - mb) ** 2 for y in b)
    return sab / math.sqrt(saa * sbb) if saa > 0 and sbb > 0 else None


def pctl(hist, v):
    h = [x for x in hist if x is not None]
    if not h or v is None:
        return None
    return round(100 * sum(1 for x in h if x <= v) / len(h))


def zsc(hist, v):
    h = [x for x in hist if x is not None]
    if len(h) < 20 or v is None:
        return None
    m = sum(h) / len(h)
    sd = math.sqrt(sum((x - m) ** 2 for x in h) / (len(h) - 1))
    return rnd((v - m) / sd, 2) if sd > 0 else None


# ---------------------------------------------------------------- VOL
VOL_GROUPS = [("S&P 500", ["VIX1D", "VIX9D", "VIX", "VIX3M", "VIX6M", "VIX1Y", "VVIX", "SKEW"]),
              ("Equities", ["VXN", "VXD"]), ("Rates", ["MOVE"]), ("Commodities", ["OVX", "GVZ", "VXSLV"])]
CURVE = [("1D", "VIX1D"), ("9D", "VIX9D"), ("30D", "VIX"), ("3M", "VIX3M"), ("6M", "VIX6M"), ("1Y", "VIX1Y")]


def vol(H, vix_max, spx_max):
    """H: key -> [(date, close, vol)] (2y). vix_max / spx_max: [(date, close)] full history."""
    out = {"rows": [], "groups": [[g, ks] for g, ks in VOL_GROUPS]}
    for g, ks in VOL_GROUPS:
        for k in ks:
            c = [(d, v) for d, v, *_ in (H.get(k) or []) if v]
            if len(c) < 30:
                continue
            vals = [v for _, v in c]
            yr = vals[-252:]
            out["rows"].append({"k": k, "g": g, "d": c[-1][0], "last": rnd(vals[-1]),
                                "m1": rnd((vals[-1] / vals[-22] - 1) * 100, 1) if len(vals) > 22 else None,
                                "pct": pctl(yr, vals[-1]), "z": zsc(yr, vals[-1])})
    # term structure today / 1 week / 1 month ago
    bd = {k: dict((d, v) for d, v, *_ in (H.get(k) or [])) for _, k in CURVE}
    dates = sorted(bd.get("VIX", {}))
    curves = {}
    for lab, back in (("now", 0), ("w1", 5), ("m1", 21)):
        if len(dates) > back:
            d = dates[-1 - back]
            pts = [[t, rnd(bd[k].get(d))] for t, k in CURVE if bd[k].get(d)]
            if len(pts) >= 3:
                curves[lab] = {"d": d, "pts": pts}
    out["curve"] = curves
    # ratio histories
    ratios = {}
    for name, a, b in (("VIX / VIX3M", "VIX", "VIX3M"), ("VIX9D / VIX", "VIX9D", "VIX"), ("VIX / VIX6M", "VIX", "VIX6M")):
        A, B = bd.get(a) or dict((d, v) for d, v, *_ in (H.get(a) or [])), bd.get(b) or {}
        cm = sorted(set(A) & set(B))[-252:]
        if len(cm) > 40:
            ser = [[d, rnd(A[d] / B[d], 3)] for d in cm if B[d]]
            run = 0
            for _, v in reversed(ser):
                if v < 1:
                    run += 1
                else:
                    break
            ratios[name] = {"s": ser, "pct": pctl([x[1] for x in ser], ser[-1][1]), "contango_run": run}
    out["ratios"] = ratios
    # implied vs realized (S&P 500)
    spx = [(d, v) for d, v, *_ in (H.get("SPX") or []) if v]
    vix = dict((d, v) for d, v, *_ in (H.get("VIX") or []) if v)
    rv = []
    for i in range(21, len(spx)):
        lr = [math.log(spx[j][1] / spx[j - 1][1]) for j in range(i - 19, i + 1)]
        m = sum(lr) / len(lr)
        sd = math.sqrt(sum((x - m) ** 2 for x in lr) / (len(lr) - 1)) * math.sqrt(252) * 100
        d = spx[i][0]
        if d in vix:
            rv.append([d, rnd(vix[d], 2), rnd(sd, 2)])
    out["ivrv"] = rv[-252:]
    # VIX by month since 1990 vs this year
    if vix_max:
        cy = vix_max[-1][0][:4]
        bym, cur = {}, {}
        for d, v in vix_max:
            m = int(d[5:7])
            (cur if d[:4] == cy else bym).setdefault(m, []).append(v)
        out["bymonth"] = {"since": vix_max[0][0][:4], "year": cy,
                          "avg": [rnd(sum(bym[m]) / len(bym[m]), 1) if bym.get(m) else None for m in range(1, 13)],
                          "cur": [rnd(sum(cur[m]) / len(cur[m]), 1) if cur.get(m) else None for m in range(1, 13)]}
        # spikes: first close above 30 after 60+ sessions without one
        sp = dict(spx_max or [])
        sdates = sorted(sp)
        sidx = {d: i for i, d in enumerate(sdates)}
        eps, last_above = [], -999
        for i, (d, v) in enumerate(vix_max):
            if v > 30:
                if i - last_above > 60:
                    eps.append({"start": d, "i": i})
                last_above = i
        rows = []
        for e in eps:
            i0 = e["i"]
            seg = []
            j = i0
            while j < len(vix_max) and (j - i0 < 250):
                seg.append(vix_max[j][1])
                if j > i0 and vix_max[j][1] < 20:
                    break
                j += 1
            above = sum(1 for x in seg if x > 30)
            row = {"start": e["start"], "peak": rnd(max(seg), 1), "days": above}
            d = e["start"]
            if d in sidx:
                k0 = sidx[d]
                p0 = sp[d]
                hi = max(sp[x] for x in sdates[max(0, k0 - 252):k0 + 1])
                row["off_hi"] = rnd((p0 / hi - 1) * 100, 1)
                for lab, n in (("m1", 21), ("m3", 63), ("m6", 126), ("y1", 252)):
                    row[lab] = rnd((sp[sdates[k0 + n]] / p0 - 1) * 100, 1) if k0 + n < len(sdates) else None
            rows.append(row)
        out["spikes"] = list(reversed(rows))
    return out


# ---------------------------------------------------------------- CORR
CORR_PRESETS = {
    "Cross-asset": ["SPY", "QQQ", "IWM", "TLT", "HYG", "GLD", "USO", "UUP", "BTC", "EEM", "XLE", "XLK"],
    "Sectors": ["XLK", "XLC", "XLY", "XLF", "XLV", "XLI", "XLP", "XLE", "XLB", "XLU", "XLRE"],
    "Desk futures": ["ES", "NQ", "RTY", "YM", "ZN", "GOLD", "WTI", "DXY", "BTC", "VIX"],
}
WINDOWS = {"1M": 21, "3M": 63, "6M": 126, "1Y": 252}


def corr(H, yld_keys=()):
    R = {}
    for ks in CORR_PRESETS.values():
        for k in ks:
            if k not in R and H.get(k):
                R[k] = rets([(d, v) for d, v, *_ in H[k] if v], k in yld_keys)
    out = {"presets": {}}
    for name, ks in CORR_PRESETS.items():
        ks = [k for k in ks if R.get(k)]
        common = sorted(set.intersection(*[set(R[k]) for k in ks])) if ks else []
        if len(ks) < 3 or len(common) < 30:
            continue
        P = {"keys": ks, "n_sessions": len(common), "asof": common[-1], "m": {}}
        for w, n in WINDOWS.items():
            ds = common[-n:]
            M = []
            for a in ks:
                M.append([rnd(corr_of([R[a][d] for d in ds], [R[b][d] for d in ds]), 2) if a != b else 1.0 for b in ks])
            P["m"][w] = M
        # average pairwise correlation over time (63-session window, every 5 sessions)
        def avgc(end):
            ds = common[max(0, end - 63):end]
            v = []
            for i, a in enumerate(ks):
                for b in ks[i + 1:]:
                    c = corr_of([R[a][d] for d in ds], [R[b][d] for d in ds])
                    if c is not None:
                        v.append(c)
            return sum(v) / len(v) if v else None
        ser = []
        for end in range(63, len(common) + 1, 5):
            ser.append([common[end - 1], rnd(avgc(end), 3)])
        if ser[-1][0] != common[-1]:
            ser.append([common[-1], rnd(avgc(len(common)), 3)])
        P["avg_series"] = ser
        vals = [x[1] for x in ser if x[1] is not None]
        P["avg_longrun"] = rnd(sum(vals) / len(vals), 3) if vals else None
        P["avg_now"] = ser[-1][1]
        P["avg_pct"] = pctl(vals, ser[-1][1])
        out["presets"][name] = P
    return out


# ---------------------------------------------------------------- CRYPTO (long history for drawdowns)
def crypto(btc_max, H, keys):
    out = {"rows": []}
    if btc_max:
        ath = max(btc_max, key=lambda x: x[1])
        out["btc"] = {"ath": rnd(ath[1], 0), "ath_d": ath[0], "dd": rnd((btc_max[-1][1] / ath[1] - 1) * 100, 1), "d": btc_max[-1][0]}
    for k in keys:
        c = [(d, v) for d, v, *_ in (H.get(k) or []) if v]
        if len(c) < 30:
            continue
        vals = [v for _, v in c]
        hi = max(vals[-365:])
        lr = [math.log(vals[i] / vals[i - 1]) for i in range(max(1, len(vals) - 30), len(vals))]
        m = sum(lr) / len(lr)
        rv = math.sqrt(sum((x - m) ** 2 for x in lr) / (len(lr) - 1)) * math.sqrt(365) * 100 if len(lr) > 5 else None
        out["rows"].append({"k": k, "dd1y": rnd((vals[-1] / hi - 1) * 100, 1), "rv30": rnd(rv, 1),
                            "m1": rnd((vals[-1] / vals[-31] - 1) * 100, 2) if len(vals) > 31 else None})
    return out
