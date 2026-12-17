"""Terminal CRYPTO tab extra panels (12/16): sentiment dial, dominance and ETH/BTC tiles, funding and open
interest, weekend gap, session ranges, BTC vs index correlation.

Free keyless public feeds only. Hosts are neutral placeholders (*.feed.invalid) that boot/sitecustomize.py maps at run
time. Every block carries its own as-of epoch ("ts"); the page shows a block as awaiting update once it is older than
its limit (LIMIT_H, same numbers as CX_LIM in terminal/index.html), so stale data never reads as current. A feed that
fails leaves the last good block in place with its old as-of, never a fresh stamp on old numbers."""
from __future__ import annotations

import json
import math
import sys
import time
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

PT = ZoneInfo("America/Los_Angeles")
UA = {"User-Agent": "Mozilla/5.0 (X11; Linux x86_64) attache-terminal", "Accept": "application/json"}
LIMIT_H = {"fg": 36, "dom": 3, "eb": 3, "fund": 2, "gap": 3, "sess": 2, "corr": 120}
MAX_BARS = 900          # hard cap on bars scanned per series
MAX_HIST = 360          # dominance and open-interest snapshots kept
MAX_WEEKENDS = 4

U = {
    "fg": "https://338ece.feed.invalid/fng/?limit=31",
    "dom": "https://167ce4.feed.invalid/v1/global",
    "dom2": "https://758a60.feed.invalid/api/global/",
    "eb_d": "https://7c41d2.feed.invalid/products/ETH-BTC/candles?granularity=86400",
    "eb_t": "https://7c41d2.feed.invalid/products/ETH-BTC/ticker",
    "pf_t": "https://4807e0.feed.invalid/derivatives/api/v3/tickers",
    "pf_h": "https://4807e0.feed.invalid/derivatives/api/v4/historicalfundingrates?symbol=PF_XBTUSD",
    "pf_he": "https://4807e0.feed.invalid/derivatives/api/v4/historicalfundingrates?symbol=PF_ETHUSD",
    "dv_b": "https://e90a6b.feed.invalid/api/v2/public/ticker?instrument_name=BTC-PERPETUAL",
    "dv_e": "https://e90a6b.feed.invalid/api/v2/public/ticker?instrument_name=ETH-PERPETUAL",
    "sw_fb": "https://61e3be.feed.invalid/api/v5/public/funding-rate?instId=BTC-USDT-SWAP",
    "sw_fe": "https://61e3be.feed.invalid/api/v5/public/funding-rate?instId=ETH-USDT-SWAP",
    "sw_ob": "https://61e3be.feed.invalid/api/v5/public/open-interest?instType=SWAP&instId=BTC-USDT-SWAP",
    "sw_oe": "https://61e3be.feed.invalid/api/v5/public/open-interest?instType=SWAP&instId=ETH-USDT-SWAP",
    "h1": "https://854a30.feed.invalid/0/public/OHLC?pair=XBTUSD&interval=60",
    "m15": "https://854a30.feed.invalid/0/public/OHLC?pair=XBTUSD&interval=15",
    "h1b": "https://7c41d2.feed.invalid/products/BTC-USD/candles?granularity=3600",
    "m15b": "https://7c41d2.feed.invalid/products/BTC-USD/candles?granularity=900",
}
# how often each feed group is read (seconds); everything else is read on every refresh
EVERY = {"fg": 30 * 60, "dom": 10 * 60, "eb": 10 * 60, "fut": 15 * 60}
# session windows in PT (minutes from midnight); start > end crosses midnight is not used, Asia ends at 24:00
SESSIONS = [("asia", "Asia", 15 * 60, 24 * 60), ("lon", "London", 0, 6 * 60 + 30), ("ny", "New York", 6 * 60 + 30, 13 * 60)]


def rnd(v, d=4):
    try:
        if v is None or not math.isfinite(float(v)):
            return None
        return round(float(v), d)
    except (TypeError, ValueError):
        return None


def get(url, timeout=12):
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read().decode("utf-8"))


def fetch_all(keys):
    out = {}

    def one(k):
        try:
            return k, get(U[k])
        except Exception as e:  # noqa: BLE001
            print(f"WARN crypto feed {k}: {type(e).__name__}", file=sys.stderr)
            return k, None

    with ThreadPoolExecutor(max_workers=8) as ex:
        for k, v in ex.map(one, keys):
            out[k] = v
    return out


def label(v):
    v = float(v)
    return "Extreme fear" if v < 25 else "Fear" if v < 45 else "Neutral" if v <= 55 else "Greed" if v <= 75 else "Extreme greed"


# ---------------------------------------------------------------- 1. sentiment dial
def sentiment(raw):
    d = (raw or {}).get("data") or []
    vals = []
    for x in d[:31]:
        try:
            vals.append((int(x["timestamp"]), int(x["value"])))
        except (KeyError, TypeError, ValueError):
            continue
    if not vals or not 0 <= vals[0][1] <= 100:
        return None
    pick = lambda i: vals[i][1] if len(vals) > i else None  # noqa: E731
    return {"ts": vals[0][0], "v": vals[0][1], "c": label(vals[0][1]), "y": pick(1), "w": pick(7),
            "m": pick(30), "h": [v for _, v in reversed(vals)]}


# ---------------------------------------------------------------- 2. dominance + ETH/BTC
def dominance(raw, raw2, prev, now):
    v, ts, alt = None, None, False
    if raw and raw.get("bitcoin_dominance_percentage") is not None:
        v, ts = rnd(raw["bitcoin_dominance_percentage"], 2), int(raw.get("last_updated") or now)
    elif raw2:
        try:
            v, ts, alt = rnd(raw2[0]["btc_d"], 2), int(now), True
        except (KeyError, IndexError, TypeError):
            v = None
    if v is None or not 20 <= v <= 90:
        return None
    hist = [list(x) for x in ((prev or {}).get("h") or []) if isinstance(x, list) and len(x) == 2][-MAX_HIST:]
    if not alt:  # history only from the primary feed, so the line never jumps between methods
        if not hist or ts - hist[-1][0] >= 2 * 3600:
            hist.append([ts, v])
        else:
            hist[-1] = [hist[-1][0], v]
    hist = hist[-MAX_HIST:]
    old = [x for x in hist if ts - x[0] >= 22 * 3600]
    d1 = rnd(v - old[-1][1], 2) if old and ts - old[-1][0] <= 30 * 3600 else None
    return {"ts": ts, "v": v, "d1": d1, "h": hist}


def ethbtc(daily, tick, now):
    rows = []
    for c in (daily or [])[:MAX_BARS]:
        try:
            rows.append((int(c[0]), float(c[4])))
        except (TypeError, ValueError, IndexError):
            continue
    rows.sort()
    if len(rows) < 3:
        return None
    try:
        last = float(tick["price"])
        tt = str(tick.get("time") or "")
        ts = int(datetime.fromisoformat(tt[:19] + "+00:00").timestamp()) if len(tt) >= 19 else int(now)
    except Exception:  # noqa: BLE001
        last, ts = rows[-1][1], rows[-1][0]
    today = rows[-1][0]
    closes = [c for t, c in rows if t < today]  # completed UTC days
    if not closes:
        return None
    d1 = rnd((last / closes[-1] - 1) * 100, 2)
    m1 = rnd((last / closes[-30] - 1) * 100, 2) if len(closes) >= 30 else None
    h = [rnd(c, 6) for c in closes[-89:]] + [rnd(last, 6)]
    return {"ts": ts, "v": rnd(last, 6), "d1": d1, "m1": m1, "h": h}


# ---------------------------------------------------------------- 3. funding + open interest
def _f(x):
    try:
        v = float(x)
        return v if math.isfinite(v) else None
    except (TypeError, ValueError):
        return None


def funding(R, prev, now):
    tick = {t.get("symbol"): t for t in ((R.get("pf_t") or {}).get("tickers") or [])}
    out = {"ts": int(now)}
    any_ok = False
    for coin, pf, dv, swf, swo, ph in (("btc", "PF_XBTUSD", "dv_b", "sw_fb", "sw_ob", "pf_h"),
                                       ("eth", "PF_ETHUSD", "dv_e", "sw_fe", "sw_oe", "pf_he")):
        f8, oi = [], []
        t = tick.get(pf) or {}
        mk, fr, oc = _f(t.get("markPrice")), _f(t.get("fundingRate")), _f(t.get("openInterest"))
        if mk and fr is not None:
            f8.append(fr / mk * 8)                     # hourly absolute rate -> 8-hour relative
        if mk and oc is not None:
            oi.append(oc * mk)
        d = (R.get(dv) or {}).get("result") or {}
        if _f(d.get("funding_8h")) is not None:
            f8.append(_f(d.get("funding_8h")))
        if _f(d.get("open_interest")) is not None:
            oi.append(_f(d.get("open_interest")))      # quoted in USD
        s = ((R.get(swf) or {}).get("data") or [{}])[0]
        sr, ft, nt = _f(s.get("fundingRate")), _f(s.get("fundingTime")), _f(s.get("nextFundingTime"))
        if sr is not None:
            hrs = (nt - ft) / 3.6e6 if ft and nt and nt > ft else 8.0
            f8.append(sr * 8 / max(1.0, min(24.0, hrs)))
        so = ((R.get(swo) or {}).get("data") or [{}])[0]
        if _f(so.get("oiUsd")) is not None:
            oi.append(_f(so.get("oiUsd")))
        if not f8 and not oi:
            continue
        any_ok = True
        rate = sum(f8) / len(f8) * 100 if f8 else None
        tot = sum(oi) if oi else None
        hist = [x for x in ((prev or {}).get(coin) or {}).get("oih") or [] if isinstance(x, list) and len(x) == 3][-MAX_HIST:]
        if tot is not None:
            if not hist or now - hist[-1][0] >= 3600:
                hist.append([int(now), round(tot), len(oi)])
            elif hist[-1][2] == len(oi):
                hist[-1] = [hist[-1][0], round(tot), len(oi)]
        hist = hist[-MAX_HIST:]
        base = [x for x in hist if 20 * 3600 <= now - x[0] <= 28 * 3600 and x[2] == len(oi)]
        oi_d1 = rnd((tot / base[0][1] - 1) * 100, 2) if tot and base and base[0][1] else None
        # 30-day funding line: daily mean of the hourly relative rate, as 8-hour %
        fh = []
        rates = ((R.get(ph) or {}).get("rates") or [])[-24 * 31:]
        byday = {}
        for x in rates[:24 * 31]:
            try:
                dd = str(x["timestamp"])[:10]
                byday.setdefault(dd, []).append(float(x["relativeFundingRate"]) * 8 * 100)
            except (KeyError, TypeError, ValueError):
                continue
        for dd in sorted(byday)[-30:]:
            fh.append(rnd(sum(byday[dd]) / len(byday[dd]), 5))
        if not fh:
            fh = ((prev or {}).get(coin) or {}).get("fh") or []
        out[coin] = {"f8": rnd(rate, 5), "ann": rnd(rate * 3 * 365, 2) if rate is not None else None,
                     "n": max(len(f8), len(oi)), "oi": round(tot) if tot else None, "oid": oi_d1, "oih": hist, "fh": fh}
    return out if any_ok else None


# ---------------------------------------------------------------- bars
def bars_a(raw):
    """[[t,o,h,l,c]] ascending from the first feed's OHLC result."""
    res = (raw or {}).get("result") or {}
    for k, v in res.items():
        if k != "last" and isinstance(v, list):
            out = []
            for b in v[-MAX_BARS:]:
                try:
                    out.append([int(b[0]), float(b[1]), float(b[2]), float(b[3]), float(b[4])])
                except (TypeError, ValueError, IndexError):
                    continue
            return out
    return []


def bars_b(raw):
    """[[t,o,h,l,c]] ascending from the second feed ([t, low, high, open, close, vol], newest first)."""
    out = []
    for b in (raw or [])[:MAX_BARS]:
        try:
            out.append([int(b[0]), float(b[3]), float(b[2]), float(b[1]), float(b[4])])
        except (TypeError, ValueError, IndexError):
            continue
    out.sort()
    return out


def at_pt(d, minutes):
    """Epoch of a PT wall-clock time on date d (minutes from midnight; 1440 = next midnight). DST-safe."""
    return int((datetime(d.year, d.month, d.day, tzinfo=PT) + timedelta(minutes=minutes)).timestamp())


# ---------------------------------------------------------------- 4. weekend gap
def weekend_rows(bars, step, now):
    """Friday 2 PM PT close vs Sunday 3 PM PT open, for the last few weekends (latest first)."""
    if len(bars) < 10:
        return []
    today = datetime.fromtimestamp(now, PT).date()
    fri = today - timedelta(days=(today.weekday() - 4) % 7)
    rows = []
    for i in range(MAX_WEEKENDS + 1):
        f = fri - timedelta(days=7 * i)
        fc = at_pt(f, 14 * 60)
        so = at_pt(f + timedelta(days=2), 15 * 60)
        if fc > now:
            continue
        pre = [b for b in bars if fc - 3 * 3600 <= b[0] < fc]
        if not pre:
            continue
        close = pre[-1][4]
        wk = [b for b in bars if fc <= b[0] < so]
        r = {"f": f.isoformat(), "c": rnd(close, 2), "whi": rnd(max([b[2] for b in wk] or [close]), 2),
             "wlo": rnd(min([b[3] for b in wk] or [close]), 2)}
        if now < so:
            last = bars[-1][4]
            r.update({"st": "live", "last": rnd(last, 2), "pct": rnd((last / close - 1) * 100, 2)})
            rows.append(r)
            continue
        post = [b for b in bars if so <= b[0] < so + 3 * 3600]
        if not post:
            continue
        op = post[0][1]
        gap = op - close
        r.update({"o": rnd(op, 2), "gap": rnd(gap, 2), "pct": rnd((op / close - 1) * 100, 2), "st": "open", "fill": None})
        if gap == 0:
            r["st"], r["fill"] = "filled", post[0][0]
        else:
            for b in [b for b in bars if b[0] >= post[0][0]][:MAX_BARS]:
                if (gap > 0 and b[3] <= close) or (gap < 0 and b[2] >= close):
                    r["st"], r["fill"] = "filled", b[0]
                    break
        rows.append(r)
        if len(rows) >= MAX_WEEKENDS:
            break
    return rows


# ---------------------------------------------------------------- 5. session ranges
def sessions(bars, now):
    if len(bars) < 8:
        return None
    step = 900
    today = datetime.fromtimestamp(now, PT).date()
    out = []
    for key, name, a, b in SESSIONS:
        inst = []
        for back in range(4):
            d = today - timedelta(days=back)
            s, e = at_pt(d, a), at_pt(d, b)
            if s > now:
                continue
            seg = [x for x in bars if s <= x[0] < e]
            if not seg:
                continue
            hi, lo = max(x[2] for x in seg), min(x[3] for x in seg)
            inst.append({"d": d.isoformat(), "s": s, "e": e, "hi": rnd(hi, 2), "lo": rnd(lo, 2), "rg": rnd(hi - lo, 2),
                         "rp": rnd((hi - lo) / lo * 100, 2) if lo else None, "live": bool(now < e)})
            if len(inst) >= 2:
                break
        out.append({"k": key, "n": name, "a": a, "b": b, "i": inst})
    last = bars[-1]
    return {"ts": min(int(now), last[0] + step), "last": rnd(last[4], 2), "rows": out}


# ---------------------------------------------------------------- 6. correlation strip
def corr_series(H, other, keep=60):
    b = {d: c for d, c, *_ in (H.get("BTC") or []) if c}
    o = [(d, c) for d, c, *_ in (H.get(other) or []) if c and d in b][-(keep + 61):]
    if len(o) < 25:
        return None
    rb = [math.log(b[o[i][0]] / b[o[i - 1][0]]) for i in range(1, len(o))]
    ro = [math.log(o[i][1] / o[i - 1][1]) for i in range(1, len(o))]

    def cor(x, y):
        n = len(x)
        mx, my = sum(x) / n, sum(y) / n
        sxy = sum((x[i] - mx) * (y[i] - my) for i in range(n))
        sxx = sum((v - mx) ** 2 for v in x)
        syy = sum((v - my) ** 2 for v in y)
        return sxy / math.sqrt(sxx * syy) if sxx > 0 and syy > 0 else None

    def roll(w):
        s = []
        for i in range(max(w, len(rb) - keep), len(rb) + 1):
            if i - w < 0:
                continue
            s.append(rnd(cor(rb[i - w:i], ro[i - w:i]), 3))
        return s

    s20, s60 = roll(20), roll(60) if len(rb) >= 60 else []
    return {"r20": s20[-1] if s20 else None, "r60": s60[-1] if s60 else None, "s20": s20[-keep:], "s60": s60[-keep:],
            "d": o[-1][0]}


def correlation(H):
    out = {}
    for k, other in (("nq", "NQ"), ("spx", "SPX")):
        c = corr_series(H, other)
        if c:
            out[k] = c
    if not out:
        return None
    last = max(v["d"] for v in out.values())
    y, m, d = (int(x) for x in last.split("-"))
    out["ts"] = int(datetime(y, m, d, 13, 0, tzinfo=PT).timestamp())
    return out


# ---------------------------------------------------------------- build
# ---------------------------------------------------------------- 7-9. CRYPTO additions (Everett 12/16):
# BTC level ladder (levels set Dec 3-4, 2026), alt watchlist (ZEC, SUPER, PONS), funding + open interest for
# XRP, ZEC, SUPER and PONS (extends the funding panel). Free keyless feeds, neutral placeholder hosts.
U.update({
    "hl": "https://9a4e17.feed.invalid/info",
    "cgm": "https://3f8c2a.feed.invalid/api/v3/coins/markets?vs_currency=usd&ids=zcash,superfarm,pons&price_change_percentage=24h,7d",
    "cb_t": "https://7c41d2.feed.invalid/products/BTC-USD/ticker",
    "cb_h": "https://7c41d2.feed.invalid/products/BTC-USD/candles?granularity=3600",
})
LIMIT_H.update({"lad": 2, "alt": 3, "fundx": 2})
LADDER_LEVELS = [64560, 62323, 60940, 59822, 58704, 57112, 55084, 50729, 49228, 39752]
LADDER_SINCE = 1796317740          # Dec 3, 2026 9:09 AM PT, when the first of these levels was posted
LADDER_SET = "Dec 3-4, 2026"
MAX_LADDER = 16                    # hard cap on ladder rows
MAX_CHUNKS = 12                    # hard cap on hourly-candle requests (300 bars each)
ALT_IDS = [("ZEC", "zcash", "Zcash"), ("SUPER", "superfarm", "SuperVerse"), ("PONS", "pons", "Pons")]
FUNDX_COINS = ["XRP", "ZEC", "SUPER", "PONS"]


def post(url, body, timeout=12):
    req = urllib.request.Request(url, data=json.dumps(body).encode("utf-8"),
                                 headers={**UA, "Content-Type": "application/json"}, method="POST")
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read().decode("utf-8"))


def _iso(ts):
    return datetime.fromtimestamp(int(ts), timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def hourly_since(start, now):
    """Hourly BTC bars [t, low, high] from start to now, in chunks of at most 300 bars. None on failure."""
    out = []
    t = int(start) // 3600 * 3600
    for _ in range(MAX_CHUNKS):
        if t > now:
            break
        e = min(int(now), t + 299 * 3600)
        try:
            rows = get(U["cb_h"] + "&start=" + _iso(t) + "&end=" + _iso(e))
        except Exception as ex:  # noqa: BLE001
            print(f"WARN crypto ladder bars: {type(ex).__name__}", file=sys.stderr)
            return None
        for r in (rows if isinstance(rows, list) else [])[:300]:
            try:
                out.append([int(r[0]), float(r[1]), float(r[2])])
            except (TypeError, ValueError, IndexError):
                continue
        t = e + 3600
        if e >= now:
            break
    return out


def ladder(prev, now):
    """BTC level ladder. Range since the levels were set only ever grows, so a failed bar read keeps the
    stored range (and its first-hit times); the spot keeps its own as-of."""
    prev = prev or {}
    try:
        tk = get(U["cb_t"])
        spot = _f(tk.get("price"))
    except Exception as ex:  # noqa: BLE001
        print(f"WARN crypto ladder spot: {type(ex).__name__}", file=sys.stderr)
        spot = None
    if not spot or spot <= 0:
        return prev or None
    lo, hi = _f(prev.get("lo")), _f(prev.get("hi"))
    hits = dict(prev.get("hits") or {})
    rng_ts = prev.get("rng_ts")
    bars = hourly_since(LADDER_SINCE, now)
    if bars:
        use = [b for b in bars[:MAX_BARS * 4] if b[0] + 3600 > LADDER_SINCE]
        if use:
            blo, bhi = min(b[1] for b in use), max(b[2] for b in use)
            lo = blo if lo is None else min(lo, blo)
            hi = bhi if hi is None else max(hi, bhi)
            for L in LADDER_LEVELS[:MAX_LADDER]:
                k = str(L)
                if k not in hits:
                    f = [b[0] for b in use if b[1] <= L <= b[2]]
                    if f:
                        hits[k] = min(f)
            rng_ts = int(now)
    lo = min(lo, spot) if lo is not None else spot
    hi = max(hi, spot) if hi is not None else spot
    rows = []
    for L in LADDER_LEVELS[:MAX_LADDER]:
        k = str(L)
        hit = k in hits or lo <= L <= hi
        rows.append({"l": L, "hit": bool(hit), "at": hits.get(k)})
    return {"ts": int(now), "set": LADDER_SET, "since": LADDER_SINCE, "spot": rnd(spot, 2),
            "lo": rnd(lo, 2), "hi": rnd(hi, 2), "rng_ts": rng_ts, "hits": hits, "rows": rows}


def alt_watch(now):
    try:
        raw = get(U["cgm"])
    except Exception as ex:  # noqa: BLE001
        print(f"WARN crypto alt watchlist: {type(ex).__name__}", file=sys.stderr)
        return None
    by = {c.get("id"): c for c in (raw if isinstance(raw, list) else [])[:50]}
    rows = []
    for sym, cid, name in ALT_IDS:
        c = by.get(cid)
        if not c or _f(c.get("current_price")) is None:
            continue
        rows.append({"k": sym, "n": name, "px": rnd(c.get("current_price"), 6),
                     "d1": rnd(c.get("price_change_percentage_24h_in_currency"), 2),
                     "w1": rnd(c.get("price_change_percentage_7d_in_currency"), 2),
                     "mc": round(_f(c.get("market_cap"))) if _f(c.get("market_cap")) else None})
    return {"ts": int(now), "rows": rows} if rows else None


def funding_extra(now):
    """Funding (hourly rate shown as 8-hour %) and open interest (USD) for XRP, ZEC, SUPER, PONS."""
    try:
        raw = post(U["hl"], {"type": "metaAndAssetCtxs"})
        uni, ctx = raw[0]["universe"], raw[1]
    except Exception as ex:  # noqa: BLE001
        print(f"WARN crypto funding extra: {type(ex).__name__}", file=sys.stderr)
        return None
    rows = []
    for u, x in list(zip(uni, ctx))[:1000]:
        nm = (u or {}).get("name")
        if nm not in FUNDX_COINS or (u or {}).get("isDelisted"):
            continue
        fr, oi, mk = _f(x.get("funding")), _f(x.get("openInterest")), _f(x.get("markPx"))
        rows.append({"k": nm, "f1": rnd(fr * 100, 5) if fr is not None else None,
                     "f8": rnd(fr * 8 * 100, 5) if fr is not None else None,
                     "ann": rnd(fr * 24 * 365 * 100, 2) if fr is not None else None,
                     "oi": round(oi * mk) if oi is not None and mk else None, "mark": rnd(mk, 6)})
    rows.sort(key=lambda r: FUNDX_COINS.index(r["k"]))
    return {"ts": int(now), "rows": rows} if rows else None


def build(prev, H, batch=None, now=None):
    """The "cx" block of v_cry.json. prev is the last good block (or {})."""
    now = int(now or time.time())
    prev = prev or {}
    ck = dict(prev.get("ck") or {})
    due = lambda g: now - int(ck.get(g) or 0) >= EVERY[g]  # noqa: E731
    keys = ["pf_t", "pf_h", "pf_he", "dv_b", "dv_e", "sw_fb", "sw_fe", "sw_ob", "sw_oe", "h1", "m15"]
    if due("fg"):
        keys.append("fg")
    if due("dom"):
        keys += ["dom", "dom2"]
    if due("eb"):
        keys += ["eb_d", "eb_t"]
    R = fetch_all(keys)
    if not bars_a(R.get("h1")):
        R.update(fetch_all(["h1b"]))
    if not bars_a(R.get("m15")):
        R.update(fetch_all(["m15b"]))
    out = {"ck": ck}

    def keep(name, val, group=None):
        if val:
            out[name] = val
            if group:
                ck[group] = now
        elif prev.get(name):
            out[name] = prev[name]

    keep("fg", sentiment(R.get("fg")) if "fg" in R else None, "fg")
    keep("dom", dominance(R.get("dom"), R.get("dom2"), prev.get("dom"), now) if "dom" in R else None, "dom")
    keep("eb", ethbtc(R.get("eb_d"), R.get("eb_t") or {}, now) if "eb_d" in R else None, "eb")
    keep("fund", funding(R, prev.get("fund"), now))
    h1 = bars_a(R.get("h1")) or bars_b(R.get("h1b"))
    m15 = bars_a(R.get("m15")) or bars_b(R.get("m15b"))
    gap = None
    if h1:
        gap = {"ts": min(now, h1[-1][0] + 3600), "spot": weekend_rows(h1, 3600, now)}
        fut = None
        if batch and due("fut"):
            try:
                fr = (batch(["BTC=F"], "1mo", "1h") or {}).get("BTC=F") or []
                fb = [[int(b[0]), float(b[1]), float(b[2]), float(b[3]), float(b[4])] for b in fr[-MAX_BARS:]]
                if fb:
                    fut = {"ts": min(now, fb[-1][0] + 3600), "rows": weekend_rows(fb, 3600, now)}
                    ck["fut"] = now
            except Exception as e:  # noqa: BLE001
                print(f"WARN crypto futures bars: {type(e).__name__}", file=sys.stderr)
        if fut is None and (prev.get("gap") or {}).get("fut"):
            fut = prev["gap"]["fut"]
        if fut:
            gap["fut"] = fut
        if not gap["spot"]:
            gap = None
    keep("gap", gap)
    keep("sess", sessions(m15, now) if m15 else None)
    keep("corr", correlation(H or {}))
    # CRYPTO additions (12/16): level ladder, alt watchlist, funding + open interest for four more coins
    lad = ladder(prev.get("lad"), now)
    if lad:
        out["lad"] = lad
    elif prev.get("lad"):
        out["lad"] = prev["lad"]
    keep("alt", alt_watch(now))
    keep("fundx", funding_extra(now))
    return out
