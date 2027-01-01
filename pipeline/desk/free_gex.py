"""FREE GEX compute: pulls public delayed option chains (greeks + OI, no key, no cost) for SPY/QQQ/SPX,
computes per-strike dealer GEX (call +, put -, gamma*OI*100*spot^2*0.01), zero-gamma flip (BS re-gamma over a spot grid),
call/put walls, magnets, expected-move bands, premium tape + dealer-pressure gauges. Writes es_levels/free_gex/latest.json.
On any failure the previous latest.json is kept (desk_bands then shows it with a STALE tag). Places no orders."""
import time, json, math, re, sys, urllib.request
from datetime import datetime, date, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo
RES = Path(__file__).resolve().parent; OUT = RES / "es_levels" / "free_gex"; OUT.mkdir(parents=True, exist_ok=True)
PT, ET = ZoneInfo("America/Los_Angeles"), ZoneInfo("America/New_York")
URL = "https://cee308.feed.invalid/api/global/delayed_quotes/options/{}.json"
SYM = {"SPY": "SPY", "QQQ": "QQQ", "SPX": "_SPX"}
RX = re.compile(r"^([A-Z]+)(\d{6})([CP])(\d{8})$")

def fetch(t):
    # sweep 2026-10-25: was one 45s try per symbol, run serially (3x45s > the 120s publish timeout, so 10/23 runs were killed
    # before writing anything). Now 2 tries x 20s, and symbols fetch in parallel (see main).
    last = None
    for i in range(2):
        try:
            r = urllib.request.Request(URL.format(SYM[t]), headers={"User-Agent": "Mozilla/5.0"})
            return json.loads(urllib.request.urlopen(r, timeout=20).read())
        except Exception as ex:
            last = ex; time.sleep(2)
    ex = None
    for i in range(4):  # free feed returns empty chains when the three symbols are fetched at once; retry with a pause
        try:  # sweep 2026-11-27: the options feed's delayed-quotes CDN returns 403 to the runners since 11/19; fall back to the free feed's free chains
            return fetch_yf(t)
        except Exception as e:
            ex = e; time.sleep(3 + 4 * i + (2 if t == "QQQ" else 0))
    raise RuntimeError(f"oc: {last}; fa: {ex}")
YF = {"SPY": "SPY", "QQQ": "QQQ", "SPX": "^SPX"}
sys.path.insert(0, str(RES))
from market_calendar import EARLY_CLOSE, close_minute  # noqa: E402  (1:00 PM ET closes, NYSE calendar)
def fetch_yf(t, max_days=35, ysym=None, max_exps=None, only=None):
    """Same shape as the options feed payload (data.current_price + data.options[] with OCC symbols, OI, IV, greeks),
    built from the free feed's free option chains. Greeks are Black-Scholes from the free feed's IV (r=0)."""
    import logging, qlib as yf
    logging.getLogger(yf.__name__).setLevel(logging.CRITICAL)
    tk = yf.Ticker(ysym or YF[t]); h = tk.history(period="5d", interval="1d")
    S = float(h["Close"].iloc[-1]); prev_c = float(h["Close"].iloc[-2]) if len(h) > 1 else S
    today = datetime.now(ET).date(); opts = []; used = 0
    for e in tk.options:
        ex = datetime.strptime(e, "%Y-%m-%d").date()
        if ex < today or (ex - today).days > max_days: continue
        if only is not None and ex not in only: continue
        if max_exps and used >= max_exps: break
        ch = tk.option_chain(e)
        nm = datetime.now(ET).hour * 60 + datetime.now(ET).minute
        if ex == today and nm >= close_minute(today) + 5:
            continue  # today's expiry has settled; free feed keeps stale quotes on it after the close
        used += 1
        T = max((datetime.combine(ex, datetime.min.time(), ET).replace(hour=16) - datetime.now(ET)).total_seconds(), 1800) / (365 * 86400)
        for df, cp in ((ch.calls, "C"), (ch.puts, "P")):
            df = df.fillna({"bid": 0, "ask": 0, "lastPrice": 0, "change": 0, "volume": 0, "openInterest": 0, "impliedVolatility": 0})
            near = df[(df.strike >= 0.95 * S) & (df.strike <= 1.05 * S) & (df.impliedVolatility > 0.01)]
            iv_fill = float(near.impliedVolatility.median()) if len(near) else 0.0  # free feed zeroes IV on some strikes after the close
            for r in df.itertuples():
                K = float(r.strike); iv = float(r.impliedVolatility or 0)
                if iv <= 0.01: iv = iv_fill
                if not (0.7 * S <= K <= 1.3 * S): continue
                g = bs_gamma(S, K, T, iv) if iv > 0.01 else 0.0
                if iv > 0.01:
                    d1 = (math.log(S / K) + 0.5 * iv * iv * T) / (iv * math.sqrt(T)); nd = 0.5 * (1 + math.erf(d1 / math.sqrt(2)))
                    dl = nd if cp == "C" else nd - 1; vg = S * math.exp(-d1 * d1 / 2) / math.sqrt(2 * math.pi) * math.sqrt(T) / 100
                else:
                    dl = vg = 0.0
                oi = r.openInterest if r.openInterest == r.openInterest else 0
                vol = r.volume if r.volume == r.volume else 0
                opts.append({"option": r.contractSymbol, "open_interest": float(oi or 0), "gamma": g, "iv": iv, "volume": float(vol or 0),
                             "delta": dl, "vega": vg, "bid": float(r.bid or 0), "ask": float(r.ask or 0),
                             "last_trade_price": float(r.lastPrice or 0), "change": float(r.change or 0)})
    if not opts: raise RuntimeError("fa: empty chain")
    return {"timestamp": datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M:%S"), "source": "fa",
            "data": {"current_price": S, "price_change": S - prev_c, "price_change_percent": 100 * (S - prev_c) / prev_c, "options": opts}}
def third_friday(y, m):
    d = date(y, m, 15); return d + timedelta((4 - d.weekday()) % 7)
def next_monthly(d):
    tf = third_friday(d.year, d.month)
    if tf >= d: return tf
    y, m = (d.year + 1, 1) if d.month == 12 else (d.year, d.month + 1); return third_friday(y, m)
def bs_gamma(S, K, T, iv):
    if iv <= 0 or T <= 0: return 0.0
    d1 = (math.log(S / K) + 0.5 * iv * iv * T) / (iv * math.sqrt(T)); return math.exp(-d1 * d1 / 2) / (math.sqrt(2 * math.pi) * S * iv * math.sqrt(T))
def fm(v):
    a = abs(v); s = "-" if v < 0 else "+"
    for u, k in ((1e9, "B"), (1e6, "M"), (1e3, "K")):
        if a >= u: return f"{s}${a/u:.1f}{k}"
    return f"{s}${a:.0f}"


def derive_spx_iv30(rows, S, today, now):
    """Return (30-day ATM IV in percent, method), interpolating total variance between expiries.
    Uses reported IV when usable; otherwise inverts the prices in the same fetched chain."""
    def num(x):
        try:
            x = float(x)
            return x if math.isfinite(x) else None
        except (TypeError, ValueError):
            return None
    def med(xs):
        xs = sorted(xs); n = len(xs)
        return xs[n // 2] if n % 2 else (xs[n // 2 - 1] + xs[n // 2]) / 2
    def ncdf(x):
        return 0.5 * (1.0 + math.erf(x / math.sqrt(2.0)))
    S = num(S)
    if not S or S <= 0:
        return None, None
    expiries = {}
    for r in rows:
        dte = (r["ex"] - today).days
        K = num(r.get("K"))
        if 7 <= dte <= 60 and K and K > 0 and abs(K - S) <= 0.012 * S:
            expiries.setdefault(r["ex"], []).append(r)

    def implied(px, K, T, cp):
        intrinsic = max(0.0, S - K if cp == "C" else K - S)
        if px is None or px <= intrinsic + 0.05:
            return None
        def value(sig):
            d1 = (math.log(S / K) + 0.5 * sig * sig * T) / (sig * math.sqrt(T))
            d2 = d1 - sig * math.sqrt(T)
            return S * ncdf(d1) - K * ncdf(d2) if cp == "C" else K * ncdf(-d2) - S * ncdf(-d1)
        lo, hi = 0.06, 1.50
        if px < value(lo) or px > value(hi):
            return None
        for _ in range(32):
            m = (lo + hi) / 2
            if value(m) > px: hi = m
            else: lo = m
        return (lo + hi) / 2

    points = []
    for ex in sorted(expiries):
        rr = expiries[ex]
        close = datetime.combine(ex, datetime.min.time(), ET).replace(hour=16)
        days = (close - now).total_seconds() / 86400
        if days <= 0:
            continue
        # Focus on the three strikes nearest spot on each side (or the six nearest overall).
        strikes = sorted({float(r["K"]) for r in rr}, key=lambda k: (abs(k - S), k))[:6]
        rr = [r for r in rr if float(r["K"]) in strikes]
        reported = [num(r.get("iv")) for r in rr]
        reported = [v for v in reported if v is not None and 0.06 <= v <= 1.50]
        vals, method = reported, "reported"
        if len(vals) < 2:
            vals, method = [], "prices"
            for r in rr:
                bid, ask = num(r.get("bid")), num(r.get("ask"))
                if bid and ask and bid > 0 and ask >= bid:
                    px = (bid + ask) / 2
                else:
                    px = num(r.get("last"))
                    if px is None or px <= 0:
                        px = num(r.get("mid")) if "bid" not in r else None
                iv = implied(px, float(r["K"]), days / 365.0, r["cp"])
                if iv is not None:
                    vals.append(iv)
        if len(vals) >= 2:
            points.append({"days": days, "iv": med(vals), "method": method})

    below = [p for p in points if p["days"] <= 30]
    above = [p for p in points if p["days"] >= 30]
    # Evaluate nearest useful expiries only; if a wide gap exists, let the caller fall back.
    if below and above:
        a, b = below[-1], above[0]
        if a["days"] < 15 or b["days"] > 50:
            return None, None
        if b["days"] == a["days"]:
            iv = a["iv"]
        else:
            w = (30 - a["days"]) / (b["days"] - a["days"])
            variance = a["iv"] ** 2 * a["days"] * (1 - w) + b["iv"] ** 2 * b["days"] * w
            iv = math.sqrt(variance / 30)
        method = "prices" if "prices" in (a["method"], b["method"]) else "reported"
        return round(iv * 100, 2), method
    if points:
        p0 = min(points, key=lambda p: abs(p["days"] - 30))
        if abs(p0["days"] - 30) <= 2:
            return round(p0["iv"] * 100, 2), p0["method"]
    return None, None


def build_spx_0dte(rows, S, e0, today, now, all_flip, spx_basis=None):
    """Build detailed SPX 0DTE (or next-session expiry after close) payload for the Gamma Map 0DTE panel."""
    R = [r for r in rows if r["ex"] == e0 and r["oi"] > 0]
    if not R:
        return None
    def T_ex(ex):
        c = datetime.combine(ex, datetime.min.time(), ET).replace(hour=16)
        return max((c - now).total_seconds(), 1800) / (365 * 86400)
    t0 = T_ex(e0)
    cg, pg, by = {}, {}, {}
    for r in R:
        v = r["g"] * r["oi"] * 100 * S * S * 0.01 * (1 if r["cp"] == "C" else -1)
        by[r["K"]] = by.get(r["K"], 0.0) + v
        if r["cp"] == "C":
            cg[r["K"]] = cg.get(r["K"], 0.0) + v
        else:
            pg[r["K"]] = pg.get(r["K"], 0.0) + v
    net = sum(by.values())
    nb = lambda dct: {k: v for k, v in dct.items() if 0.90 * S <= k <= 1.10 * S}
    # Call walls (at/above spot, sorted descending by call GEX)
    up = sorted(((k, v) for k, v in nb(cg).items() if k >= S and v > 0), key=lambda kv: -kv[1])
    if not up:
        up = sorted(((k, v) for k, v in nb(cg).items() if v > 0), key=lambda kv: -kv[1])
    # Put walls (at/below spot, sorted ascending by put GEX — most negative first)
    dn = sorted(((k, v) for k, v in nb(pg).items() if k <= S and v < 0), key=lambda kv: kv[1])
    if not dn:
        dn = sorted(((k, v) for k, v in nb(pg).items() if v < 0), key=lambda kv: kv[1])
    cw = up[0] if len(up) >= 1 else (None, 0.0)
    cw2 = up[1] if len(up) >= 2 else (None, 0.0)
    pw = dn[0] if len(dn) >= 1 else (None, 0.0)
    pw2 = dn[1] if len(dn) >= 2 else (None, 0.0)
    # Soft flag: put wall is small relative to call wall (<40% of call wall magnitude)
    pw_soft = bool(pw[0] is not None and cw[0] is not None and abs(cw[1]) > 0 and abs(pw[1]) < 0.40 * abs(cw[1]))

    # Net GEX by price curve over +-4% (49 points)
    R_iv = [r for r in R if r["iv"] > 0.01 and 0.85 * S <= r["K"] <= 1.15 * S]
    def prof(x):
        return sum(bs_gamma(x, r["K"], t0, r["iv"]) * r["oi"] * 100 * x * x * 0.01 * (1 if r["cp"] == "C" else -1) for r in R_iv)
    curve = []
    for i in range(49):
        px = S * (0.96 + i * (0.08 / 48.0))
        curve.append({"x": round(px, 2), "y": round(prof(px), 2)})
    # 0DTE zero-gamma flip from curve
    flips = []
    for i in range(len(curve) - 1):
        fa, fb = curve[i]["y"], curve[i + 1]["y"]
        if fa == 0 or (fa < 0) != (fb < 0):
            a, b = curve[i]["x"], curve[i + 1]["x"]
            for _ in range(18):
                mid = (a + b) / 2.0
                fmv = prof(mid)
                if (fmv < 0) == (fa < 0):
                    a, fa = mid, fmv
                else:
                    b = mid
            flips.append((a + b) / 2.0)
    flip0 = round(min(flips, key=lambda x: abs(x - S)), 2) if flips else None

    # Per-strike bars within +-3.2% of spot (kept compact around active strikes)
    lo_k, hi_k = S * 0.968, S * 1.032
    ks = sorted(k for k in set(cg) | set(pg) if lo_k <= k <= hi_k)
    # If too many strikes (>45), tighten window around spot to keep bar chart crisp
    if len(ks) > 45:
        ks = sorted(ks, key=lambda k: abs(k - S))[:45]
        ks.sort()
    strikes = [
        {"k": k, "call": round(cg.get(k, 0.0), 2), "put": round(pg.get(k, 0.0), 2), "net": round(by.get(k, 0.0), 2)}
        for k in ks
    ]

    iv30, iv30_method = None, None
    try:
        iv30, iv30_method = derive_spx_iv30(rows, S, today, now)
    except Exception:
        pass  # Study falls back to a clearly labeled VIX-implied value

    def lvl(k, g=None, soft=False):
        if k is None:
            return None
        d = {"strike": round(float(k), 2), "pts": round(float(k) - S, 1)}
        if g is not None:
            d["gex"] = round(float(g), 2)
            d["gex_fmt"] = fm(g)
        if soft:
            d["soft"] = True
        return d

    is_today = (e0 == today)
    exp_str = f"0DTE · {e0.strftime('%b')} {e0.day}" if is_today else f"Next expiry · {e0.strftime('%b')} {e0.day}"
    return {
        "spot": round(S, 2),
        "spx_basis": spx_basis,
        "expiry": e0.isoformat(),
        "expiry_label": exp_str,
        "is_today": is_today,
        "net_gex": round(net, 2),
        "net_gex_fmt": fm(net),
        "regime": "POS" if net >= 0 else "NEG",
        "iv30": iv30,
        "iv30_method": iv30_method,
        "levels": {
            "call_wall": lvl(cw[0], cw[1]),
            "call_2nd": lvl(cw2[0], cw2[1]),
            "put_wall": lvl(pw[0], pw[1], soft=pw_soft),
            "put_2nd": lvl(pw2[0], pw2[1]),
            "switch_0dte": lvl(flip0),
            "switch_all": lvl(all_flip),
        },
        "strikes": strikes,
        "curve": curve,
    }

def compute(t, now):
    raw = fetch(t); d = raw["data"]; S = float(d["current_price"]); today = now.astimezone(ET).date()
    close_et = datetime.combine(today, datetime.min.time(), ET).replace(hour=16)
    rows = []
    for o in d["options"]:
        m = RX.match(o["option"])
        if not m: continue
        ex = datetime.strptime(m.group(2), "%y%m%d").date()
        if ex < today: continue
        if t == "SPX" and m.group(1) == "SPX" and ex.weekday() == 4: pass  # AM-settled monthly; kept (same strikes)
        rows.append(dict(ex=ex, cp=m.group(3), K=int(m.group(4)) / 1000, oi=float(o.get("open_interest") or 0), g=float(o.get("gamma") or 0),
                         iv=float(o.get("iv") or 0), vol=float(o.get("volume") or 0), dl=float(o.get("delta") or 0), vg=float(o.get("vega") or 0),
                         mid=((o.get("bid") or 0) + (o.get("ask") or 0)) / 2 or float(o.get("last_trade_price") or 0), ch=float(o.get("change") or 0), bid=float(o.get("bid") or 0), ask=float(o.get("ask") or 0), last=float(o.get("last_trade_price") or 0)))
    exps = sorted({r["ex"] for r in rows}); e0 = exps[0]; mon = next_monthly(today)
    fri = today + timedelta((4 - today.weekday()) % 7)
    near = [x for x in exps if x <= max(mon, fri)]
    def T(ex):
        c = datetime.combine(ex, datetime.min.time(), ET).replace(hour=16); return max((c - now).total_seconds(), 1800) / (365 * 86400)
    def level(sel, lab):
        R = [r for r in rows if r["ex"] in sel and r["oi"] > 0]; by = {}; cg = {}; pg = {}
        for r in R:
            v = r["g"] * r["oi"] * 100 * S * S * 0.01 * (1 if r["cp"] == "C" else -1)
            by[r["K"]] = by.get(r["K"], 0) + v
            (cg if r["cp"] == "C" else pg)[r["K"]] = (cg if r["cp"] == "C" else pg).get(r["K"], 0) + v
        net = sum(by.values()); band = {k: v for k, v in by.items() if 0.9 * S <= k <= 1.1 * S}
        def prof(x):
            return sum(bs_gamma(x, r["K"], T(r["ex"]), r["iv"]) * r["oi"] * 100 * x * x * 0.01 * (1 if r["cp"] == "C" else -1) for r in R if r["iv"] > 0 and 0.8 * S <= r["K"] <= 1.2 * S)
        grid = [S * (0.95 + i * 0.0025) for i in range(41)]; pv = [prof(x) for x in grid]; flips = []
        for i in range(40):
            if pv[i] == 0 or (pv[i] < 0) != (pv[i + 1] < 0):
                a, b = grid[i], grid[i + 1]; fa = pv[i]
                for _ in range(18):
                    mid = (a + b) / 2; fmv = prof(mid)
                    if (fmv < 0) == (fa < 0): a, fa = mid, fmv
                    else: b = mid
                flips.append((a + b) / 2)
        flip = min(flips, key=lambda x: abs(x - S)) if flips else None
        nb = lambda dct: {k: v for k, v in dct.items() if 0.9 * S <= k <= 1.1 * S}
        # sweep 2026-11-29: walls sit on their own side of spot (call wall at/above, put wall at/below). Unrestricted,
        # a heavy put strike above spot was published as the put wall over the call wall (QQQ 660 vs 650 on 11/27).
        up = {k: v for k, v in nb(cg).items() if k >= S} or nb(cg)
        dn = {k: v for k, v in nb(pg).items() if k <= S} or nb(pg)
        cw = max(up.items(), key=lambda kv: kv[1])[0] if up else None
        pw = min(dn.items(), key=lambda kv: kv[1])[0] if dn else None
        mag = max(band.items(), key=lambda kv: abs(kv[1]))[0] if band else None
        pos = sorted([kv for kv in band.items() if kv[1] > 0], key=lambda kv: -kv[1])[:5]
        neg = sorted([kv for kv in band.items() if kv[1] < 0], key=lambda kv: kv[1])[:5]
        prof_at = pv[20]
        return {"label": lab, "net": net, "net_gex": fm(net), "regime": "POS" if prof_at >= 0 else "NEG", "flip": round(flip, 2) if flip else None,
                "call_wall": cw, "put_wall": pw, "magnet": mag, "pos": [(k, fm(v)) for k, v in pos], "neg": [(k, fm(v)) for k, v in neg],
                "exps": [x.isoformat() for x in sorted(sel)]}
    zero = level([e0], "0DTE" if e0 == today else e0.strftime("%m/%d")); allx = level(near, "NEAR")
    allx["front_magnet"] = zero["magnet"]
    def straddle(ex):
        R = [r for r in rows if r["ex"] == ex]; ks = sorted({r["K"] for r in R}, key=lambda k: abs(k - S))
        for k in ks[:3]:
            c = [r for r in R if r["K"] == k and r["cp"] == "C"]; p = [r for r in R if r["K"] == k and r["cp"] == "P"]
            if c and p and c[0]["mid"] > 0 and p[0]["mid"] > 0:
                mv = (c[0]["mid"] + p[0]["mid"]) * 0.85; return {"to": ex.strftime("%m/%d"), "pct": round(100 * mv / S, 2), "low": round(S - mv, 2), "high": round(S + mv, 2), "mv": round(mv, 2), "iv": c[0]["iv"]}
        return None
    dayx = [x for x in exps if x >= today][0]; wk = [x for x in exps if x >= fri][0]
    em_d, em_w = straddle(dayx), straddle(wk)
    # premium tape (session volume x mid x 100) + dealer pressure from OI greeks, 0DTE + near
    R = [r for r in rows if r["ex"] in near]
    cp = sum(r["vol"] * r["mid"] * 100 for r in R if r["cp"] == "C"); pp = sum(r["vol"] * r["mid"] * 100 for r in R if r["cp"] == "P")
    bull = sum(r["vol"] * r["mid"] * 100 for r in R if (r["cp"] == "C") == (r["ch"] >= 0)); bear = cp + pp - bull
    netp = bull - bear; lean = "leaning bullish" if netp > 0.05 * (cp + pp) else "leaning bearish" if netp < -0.05 * (cp + pp) else "two-sided"
    big = sorted(R, key=lambda r: -r["vol"] * r["mid"])[:6]
    bigrows = [["", fx(r["K"]), r["ex"].strftime("%m/%d"), "CALL" if r["cp"] == "C" else "PUT", ("bid up" if r["ch"] >= 0 else "offered") + f" · {int(r['vol']):,} ct", fm(r["vol"] * r["mid"] * 100).lstrip("+")] for r in big]
    tot = lambda f_: sum(f_(r) for r in R if r["oi"] > 0)
    dg = tot(lambda r: r["dl"] * r["oi"]) ; dga = tot(lambda r: abs(r["dl"]) * r["oi"]) or 1
    vgc = tot(lambda r: r["vg"] * r["oi"] * (1 if r["cp"] == "C" else -1)); vga = tot(lambda r: r["vg"] * r["oi"]) or 1
    gsum = sum(abs(v) for v in [allx["net"]]); gabs = tot(lambda r: abs(r["g"]) * r["oi"] * 100 * S * S * 0.01) or 1
    g0 = sum(r["g"] * r["oi"] * (1 if r["cp"] == "C" else -1) for r in rows if r["ex"] == e0); g0a = sum(r["g"] * r["oi"] for r in rows if r["ex"] == e0) or 1
    volk = {}
    for r in R: volk[(r["K"], r["cp"])] = volk.get((r["K"], r["cp"]), 0) + r["vol"] - 0 * r["oi"]
    act = sorted(volk.items(), key=lambda kv: -kv[1])[:3]
    rel = sorted(((k, sum(r["vol"] for r in R if (r["K"], r["cp"]) == k) / max(1, sum(r["oi"] for r in R if (r["K"], r["cp"]) == k))) for k in volk if volk[k] > 500), key=lambda kv: -kv[1])
    press = {"gamma_speed": round(allx["net"] / gabs, 2), "vega_range": round(vgc / vga, 2), "delta_lean": round(dg / dga, 2),
             "charm_clock": round(g0 / g0a, 2), "vanna_vol_shift": round(-(d.get("iv30_change") or 0) / max(1, d.get("iv30") or 1) * 5, 2)}
    flow = {"net": fm(netp) + (" bullish" if netp > 0 else " bearish"), "netv": netp, "calls": fm(cp).lstrip("+"), "puts": fm(pp).lstrip("+"),
            "pc": round(pp / cp, 2) if cp else None, "lean": lean, "prints": int(sum(r["vol"] for r in R)), "swept": None, "big": bigrows}
    pr = {"g": {k: max(-1, min(1, v)) for k, v in press.items()},
          "build": ", ".join(f"{fx(k[0])}{k[1]}" for k, _ in rel[:3]), "fade": ", ".join(f"{fx(k[0])}{k[1]}" for k, _ in act[:3])}
    flip = allx["flip"]; read = "BULLISH" if (flip and S > flip and netp >= 0) else "BEARISH" if (flip and S < flip and netp <= 0) else "NEUTRAL"
    zd = build_spx_0dte(rows, S, e0, today, now, allx.get("flip")) if t == "SPX" else None
    return {"spot": S, "chg": f"{d.get('price_change',0):+.2f} ({d.get('price_change_percent',0):+.2f}%)", "src_ts_utc": raw.get("timestamp"),
            "zero": zero, "all": allx, "zero_detail": zd, "em": {"px": S, "read": read, "day": em_d, "week": em_w}, "flow": flow, "press": pr, "_cp": cp, "_pp": pp, "_net": netp}
def fx(v): return f"{v:g}"

def main():
    now = datetime.now(timezone.utc); out = {"ok": {}, "err": {}}
    prev = {}
    try: prev = json.loads((OUT / "latest.json").read_text())
    except Exception: pass
    from concurrent.futures import ThreadPoolExecutor
    with ThreadPoolExecutor(len(SYM)) as ex_:
        fut = {t: ex_.submit(compute, t, now) for t in SYM}
    for t in SYM:
        try: out["ok"][t] = fut[t].result()
        except Exception as ex:
            out["err"][t] = str(ex)[:200]
            if t in (prev.get("tick") or {}): out["ok"][t] = dict(prev["tick"][t], stale=True)
    if not out["ok"]: print("free_gex: no data", out["err"], file=sys.stderr); return 1
    c = json.loads((RES / "es_levels/es_conversions.json").read_text()); f = c["factors"]["spy_per_es"]; esp = (c.get("prices") or {}).get("ES=F")
    spy = out["ok"].get("SPY", {}).get("spot"); spx = out["ok"].get("SPX", {}).get("spot")
    ratio = (spy / esp) if (spy and esp) else f
    ts = [v.get("src_ts_utc") for v in out["ok"].values() if v.get("src_ts_utc") and not v.get("stale")]
    src = datetime.strptime(max(ts), "%Y-%m-%d %H:%M:%S").replace(tzinfo=timezone.utc).astimezone(PT) if ts else None
    res = {"as_of_pt": src.strftime("%Y-%m-%d %H:%M") if src else (prev.get("as_of_pt")), "run_pt": now.astimezone(PT).strftime("%Y-%m-%d %H:%M"),
           "spy_per_es": ratio, "es_ref": esp, "spx_basis": round(esp - spx, 2) if (esp and spx) else None, "tick": out["ok"], "err": out["err"],
           "stale": bool(out["err"]) or not ts}
    tmp = OUT / "latest.tmp"; tmp.write_text(json.dumps(res, default=str)); tmp.replace(OUT / "latest.json")
    # Write standalone SPX 0DTE slice for Gamma Map top panel
    spx_zd = (out["ok"].get("SPX") or {}).get("zero_detail")
    if spx_zd:
        spx_zd = dict(spx_zd)
        spx_zd["spx_basis"] = res["spx_basis"]
        spx_zd["chg"] = out["ok"]["SPX"].get("chg", "")
        spx_zd["as_of_pt"] = res["as_of_pt"]
        spx_zd["as_of_utc"] = (out["ok"]["SPX"].get("src_ts_utc") or "").replace(" ", "T") + "Z" if out["ok"]["SPX"].get("src_ts_utc") else now.strftime("%Y-%m-%dT%H:%M:%SZ")
        if src:
            spx_zd["as_of_hm"] = f"{src.hour % 12 or 12}:{src.minute:02d} {'PM' if src.hour >= 12 else 'AM'} PT"
        else:
            spx_zd["as_of_hm"] = res["as_of_pt"] or ""
        spx_zd["stale"] = bool(out["ok"]["SPX"].get("stale")) or bool(res["stale"])
        tmp0 = OUT / "spx_0dte.tmp"
        tmp0.write_text(json.dumps(spx_zd, default=str))
        tmp0.replace(OUT / "spx_0dte.json")

    print("free_gex ok", res["as_of_pt"], {t: (v["all"]["flip"], v["all"]["call_wall"], v["all"]["put_wall"]) for t, v in out["ok"].items()}, out["err"]); return 0
if __name__ == "__main__": sys.exit(main())
