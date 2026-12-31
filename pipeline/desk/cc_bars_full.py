"""Command Center companion feed: full-session 1-minute OHLCV bars for /ES, /NQ, SPY and QQQ, plus basis anchors.

Writes command/data/cc_bars_full.json (schema attache.cc_bars_full.v1), an additive file read by the Command Center
chart; when it is absent or malformed the chart keeps using its embedded data. The legacy PLANS series
(es_levels/plan_bars.json) and the embedded chart data are never touched here.

Futures: the raw 5d 1m prepost pull already done by plan_bars.py is reused from a scratch cache
(/tmp/cc_futures_1m_cache.json, never committed) when it is fresh; otherwise one fallback pull per symbol.
Bars run from the prior Globex open (15:00 PT) through the latest delayed bar, and reach further back when that
window holds fewer than MIN_FUT_BARS bars (Sunday open, holidays). Equities: latest 2 trading days, prepost.
Volume is the real bar volume, 0 when the feed reports 0 or nothing (never the bar range).
basis_anchors: median of the latest overlapping 1-hour closes against the tick relay's hourly candles.
Every symbol and the anchors keep their last good value when an upstream call fails. Written atomically.
usage: cc_bars_full.py [OUT_PATH]"""
import json, math, os, statistics, sys, time, urllib.request
from datetime import datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

DESK = Path(__file__).resolve().parent
if str(DESK) not in sys.path:
    sys.path.insert(0, str(DESK))
import futures_fallback as ff
ROOT = DESK.parent.parent
PT = ZoneInfo("America/Los_Angeles")
SCHEMA = "attache.cc_bars_full.v1"
OUT_DEFAULT = ROOT / "command" / "data" / "cc_bars_full.json"
CACHE = Path(os.environ.get("CC_FUTURES_CACHE", "/tmp/cc_futures_1m_cache.json"))
CACHE_MAX_AGE_MS = 30 * 60000
RELAY = "https://attache-tick.shlomoyuckenfutz.workers.dev/v1/candles"
RELAY_HEADERS = {"Origin": "https://shlomoyuckenfutz.github.io",
                 "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36",
                 "Accept": "application/json"}
HOUR = 3600000
MIN_FUT_BARS = 450
ANCHOR_MAX, ANCHOR_MIN = 50, 10
SYMS = {  # key: (feed symbol, futures?)
    "ES": ("ES=F", True), "NQ": ("NQ=F", True), "SPY": ("SPY", False), "QQQ": ("QQQ", False)}
ANCHOR_IND = {"ES": "SP500", "NQ": "XYZ100", "SPY": "SP500", "QQQ": "XYZ100"}


def pt_str(ms):
    return datetime.fromtimestamp(ms / 1000, PT).strftime("%Y-%m-%d %H:%M PT")


def _num(x):
    try:
        x = float(x)
    except Exception:
        return None
    return x if math.isfinite(x) else None


def clean_rows(rows):
    """Pure. Normalise [t_ms, o, h, l, c, v] rows: minute-aligned, sorted, de-duplicated, v >= 0 (0 when missing)."""
    out = {}
    for r in rows or []:
        try:
            t = int(r[0])
        except Exception:
            continue
        o, h, l, c = (_num(x) for x in r[1:5])
        if None in (o, h, l, c) or c <= 0:
            continue
        v = _num(r[5]) if len(r) > 5 else None
        v = 0.0 if v is None or v < 0 else v
        t -= t % 60000
        out[t] = [t, round(o, 2), round(h, 2), round(l, 2), round(c, 2), int(v) if v == int(v) else round(v, 2)]
    return [out[t] for t in sorted(out)]


def globex_opens(first_ms, last_ms):
    """Pure. Globex opens (15:00 PT, Sunday-Thursday) between first and last bar, ascending epoch ms."""
    d = datetime.fromtimestamp(first_ms / 1000, PT).replace(hour=15, minute=0, second=0, microsecond=0) - timedelta(days=1)
    end = datetime.fromtimestamp(last_ms / 1000, PT)
    opens = []
    while d <= end:
        if d.weekday() in (6, 0, 1, 2, 3):  # Sun..Thu
            ms = int(d.timestamp() * 1000)
            if first_ms - 86400000 <= ms <= last_ms:
                opens.append(ms)
        d = (d + timedelta(days=1)).replace(hour=15, minute=0)
    return opens


def futures_window(rows, min_bars=MIN_FUT_BARS):
    """Pure. Rows from the prior Globex open (one before the current session open); reach further back while the
    window holds fewer than min_bars bars. -> rows."""
    rows = clean_rows(rows)
    if not rows:
        return []
    opens = globex_opens(rows[0][0], rows[-1][0])
    if not opens:
        return rows
    # current session open = latest open at/before the last bar; prior open = the one before it
    k = len(opens) - 1
    start_i = max(0, k - 1)
    while start_i > 0 and sum(1 for r in rows if r[0] >= opens[start_i]) < min_bars:
        start_i -= 1
    start = opens[start_i]
    win = [r for r in rows if r[0] >= start]
    if len(win) < min_bars and start_i == 0:
        return rows  # nothing earlier to reach back to: keep everything pulled
    return win


SCRUB_THR = 0.004          # 0.4%: above the largest normal 1m excursion seen (RTH max ~0.32%), below the
SCRUB_NEIGHBORS = 5        # smallest bad print (~0.40%); see scrub_bad_prints
SCRUB_NEAR_MS = 30 * 60000  # neighbours must be within 30 min, so session gaps never skew the median
SCRUB_MIN_NEIGHBORS = 3


def scrub_bad_prints(bars, thr=SCRUB_THR):
    """Pure. Repair isolated bad prints in equity 1m bars outside the regular session.

    Extended-hours bars (pre/post market) sometimes carry a stray print far from the surrounding
    price: a one-sided wick, an open or close sitting at the bad price, or a whole bar parked there.
    Regular-session bars are never touched. For each extended-hours bar, the reference is the median
    close of up to SCRUB_NEIGHBORS bars on each side that lie within SCRUB_NEAR_MS (at least
    SCRUB_MIN_NEIGHBORS needed, otherwise the bar is kept as is). When both sides exist but their
    medians disagree by more than thr, the level itself moved (a real step) and the bar is kept.
    When the low or high sits more than thr away from that reference:
      - open and close both near the reference: the stray extreme is a wick; pull it back to the body.
      - one of open/close near the reference: the other is the bad print; replace it with the good one,
        then pull any stray extreme back to the repaired body.
      - neither near the reference: the whole bar is bad; drop it.
    -> (bars, repaired_count, dropped_count). Idempotent; output keeps the OHLC invariants,
    sorted unique minute timestamps, and the original volume."""
    rows = [list(r) for r in bars or []]
    n = len(rows)
    out, repaired, dropped = [], 0, 0
    for i, r in enumerate(rows):
        t, o, h, l, c = r[0], r[1], r[2], r[3], r[4]
        if _in_rth(datetime.fromtimestamp(t / 1000, PT)):
            out.append(r)
            continue
        near = lambda j: abs(rows[j][0] - t) <= SCRUB_NEAR_MS
        left = [rows[j][4] for j in range(max(0, i - SCRUB_NEIGHBORS), i) if near(j)]
        right = [rows[j][4] for j in range(i + 1, min(n, i + SCRUB_NEIGHBORS + 1)) if near(j)]
        nb = left + right
        if len(nb) < SCRUB_MIN_NEIGHBORS:
            out.append(r)
            continue
        if left and right and abs(statistics.median(left) - statistics.median(right)) / statistics.median(nb) > thr:
            out.append(r)  # the price level itself moved between the two sides: a real step, not a stray print
            continue
        m = statistics.median(nb)
        lo_bad = l < m * (1 - thr)
        hi_bad = h > m * (1 + thr)
        if not (lo_bad or hi_bad):
            out.append(r)
            continue
        o_ok = abs(o - m) / m <= thr
        c_ok = abs(c - m) / m <= thr
        if not o_ok and not c_ok:
            dropped += 1
            continue
        no = o if o_ok else c
        nc = c if c_ok else o
        nh = max(no, nc) if hi_bad else max(h, no, nc)
        nl = min(no, nc) if lo_bad else min(l, no, nc)
        fixed = [t, round(no, 2), round(nh, 2), round(nl, 2), round(nc, 2)] + r[5:]
        if fixed[1:5] != [o, h, l, c]:
            repaired += 1
        out.append(fixed)
    return out, repaired, dropped


def scrub_note(repaired, dropped):
    n = repaired + dropped
    return f"; scrubbed {n} bad print{'s' if n != 1 else ''} (repaired {repaired}, dropped {dropped})" if n else ""


def equity_window(rows, days=2):
    """Pure. Latest `days` trading days (dates holding regular-session bars), all pre/post bars of those dates."""
    rows = clean_rows(rows)
    by_day = {}
    for r in rows:
        t = datetime.fromtimestamp(r[0] / 1000, PT)
        by_day.setdefault(t.date(), []).append(r)
    rth_days = [d for d, rs in by_day.items()
                if d.weekday() < 5 and any(_in_rth(datetime.fromtimestamp(r[0] / 1000, PT)) for r in rs)]
    keep = set(sorted(rth_days)[-days:])
    if not keep:
        keep = set(sorted(by_day)[-days:])
    return [r for r in rows if datetime.fromtimestamp(r[0] / 1000, PT).date() in keep]


def _in_rth(t):
    m = t.hour * 60 + t.minute
    return t.weekday() < 5 and 390 <= m < 780  # 06:30-13:00 PT


def rth_start_ms(rows):
    """Pure. Latest regular-session 06:30 PT open that has actual regular-session bars at/after it."""
    days = sorted({datetime.fromtimestamp(r[0] / 1000, PT).date() for r in rows
                   if _in_rth(datetime.fromtimestamp(r[0] / 1000, PT))})
    if not days:
        return None
    d = days[-1]
    return int(datetime(d.year, d.month, d.day, 6, 30, tzinfo=PT).timestamp() * 1000)


def atr_daily(daily, n=14):
    """Pure. Wilder daily ATR(n) from [(high, low, close)] ascending. -> float or None."""
    rows = [(h, l, c) for h, l, c in daily if None not in (_num(h), _num(l), _num(c))]
    if len(rows) < n + 1:
        return None
    trs = []
    for i in range(1, len(rows)):
        h, l, _ = rows[i]
        pc = rows[i - 1][2]
        trs.append(max(h - l, abs(h - pc), abs(l - pc)))
    atr = sum(trs[:n]) / n
    for tr in trs[n:]:
        atr = (atr * (n - 1) + tr) / n
    return round(atr, 2) if atr > 0 else None


def hourly_closes(rows):
    """Pure. 1m rows -> {hour_ms: close of last 1m bar in that hour}."""
    out = {}
    for r in sorted(rows, key=lambda r: r[0]):
        out[r[0] - r[0] % HOUR] = r[4]
    return out


def _hour_in_rth(h_ms):
    t = datetime.fromtimestamp(h_ms / 1000, PT)
    m = t.hour * 60 + t.minute
    return t.weekday() < 5 and 360 <= m <= 720  # hours starting 06:00 (holds 06:30-06:59) through 12:00 PT


def anchor(sym, rows, relay_hourly, rth_only=None):
    """Pure. -> anchor dict or None. Latest <= 50 overlapping hourly closes, median; None when < 10 overlaps."""
    real = hourly_closes(rows)
    ind = {}
    for b in relay_hourly or []:
        try:
            t = int(b["t"] if isinstance(b, dict) else b[0])
            c = _num(b["c"] if isinstance(b, dict) else b[4])
        except Exception:
            continue
        if c and c > 0:
            t = t * 1000 if t < 1e12 else t
            ind[t - t % HOUR] = c
    common = sorted(set(real) & set(ind))
    if rth_only:
        common = [h for h in common if _hour_in_rth(h)]
    common = common[-ANCHOR_MAX:]
    if len(common) < ANCHOR_MIN:
        return None
    fut = sym in ("ES", "NQ")
    if fut:
        val = round(statistics.median(real[h] - ind[h] for h in common), 2)
    else:
        val = round(statistics.median(ind[h] / real[h] for h in common), 6)
    a = {"ind": ANCHOR_IND[sym], "op": "add" if fut else "div"}
    a["offset" if fut else "ratio"] = val
    a["dec"] = 2
    a["n"] = len(common)
    a["matched_ms"] = common[-1]
    if not fut:
        a["rthPrimary"] = bool(rth_only)
    return a


def build_anchor(sym, rows, relay_hourly):
    """Equities: regular-session hours only when >= 10 overlap, else every overlapping hour."""
    if sym in ("SPY", "QQQ"):
        a = anchor(sym, rows, relay_hourly, rth_only=True)
        if a:
            return a
        return anchor(sym, rows, relay_hourly, rth_only=False)
    return anchor(sym, rows, relay_hourly)


# ---------- upstream ----------

def _download(sym, period, interval):
    import qlib as yf  # free public chart feed (neutral alias)
    return yf.download(sym, period=period, interval=interval, prepost=True, progress=False, auto_adjust=False)


def frame_rows(d):
    if d is None or not len(d):
        return []
    col = lambda k: d[k].iloc[:, 0] if hasattr(d[k], "columns") else d[k]
    o, h, l, c = col("Open"), col("High"), col("Low"), col("Close")
    try:
        v = list(col("Volume").values)
    except Exception:
        v = [0] * len(c)
    idx = c.index.tz_convert(PT) if c.index.tz is not None else c.index.tz_localize("UTC").tz_convert(PT)
    return clean_rows([[int(t.timestamp() * 1000), a, b, e, z, q] for t, a, b, e, z, q in zip(idx, o.values, h.values, l.values, c.values, v)])


def cached_futures(now_ms):
    try:
        c = json.loads(CACHE.read_text(encoding="utf-8"))
        if now_ms - int(c.get("saved_ms", 0)) > CACHE_MAX_AGE_MS:
            return {}
        return {k: clean_rows(v) for k, v in (c.get("symbols") or {}).items() if v}
    except Exception:
        return {}


def relay_hourly(ind):
    # tf=1W returns hourly candles on the relay; tf=1H returns 1-minute candles.
    req = urllib.request.Request(f"{RELAY}?sym={ind}&tf=1W", headers=RELAY_HEADERS)
    with urllib.request.urlopen(req, timeout=20) as r:
        j = json.loads(r.read().decode("utf-8"))
    bars = j.get("bars") if isinstance(j, dict) else j
    return bars if isinstance(bars, list) else []


def daily_atr(feed_sym):
    try:
        d = _download(feed_sym, "3mo", "1d")
        if d is None or not len(d):
            return None
        col = lambda k: d[k].iloc[:, 0] if hasattr(d[k], "columns") else d[k]
        rows = list(zip(col("High").values, col("Low").values, col("Close").values))
        # drop today's still-forming daily bar
        last = d.index[-1]
        last = last.tz_convert(PT) if last.tzinfo is not None else last
        if last.date() == datetime.now(PT).date():
            rows = rows[:-1]
        return atr_daily([(float(a), float(b), float(c)) for a, b, c in rows])
    except Exception:
        return None


def load_prior(out):
    try:
        j = json.loads(Path(out).read_text(encoding="utf-8"))
        return j if isinstance(j, dict) and j.get("schema") == SCHEMA else {}
    except Exception:
        return {}


def build(out, now_ms=None, fetch_1m=None, fetch_relay=None, fetch_atr=None, fetch_fut_fallback=None):
    now_ms = now_ms or int(time.time() * 1000)
    fetch_1m = fetch_1m or (lambda s: frame_rows(_download(s, "5d", "1m")))
    fetch_fut_fallback = fetch_fut_fallback or (lambda s: ff.fetch_1m_rows(s, now_ms=now_ms))
    fetch_relay = fetch_relay or relay_hourly
    fetch_atr = fetch_atr or daily_atr
    prior = load_prior(out)
    prior_syms = prior.get("symbols") or {}
    cache = cached_futures(now_ms)
    symbols, full_rows, notes = {}, {}, {}
    for key, (feed, fut) in SYMS.items():
        rows, src = [], None
        try:
            if fut and cache.get(key):
                rows, src = cache[key], "cache"
            else:
                rows, src = fetch_1m(feed), "pull"
        except Exception as e:
            rows, src = [], "fail:" + type(e).__name__
        if fut and feed in ff.SYMBOLS:
            last_s = (rows[-1][0] / 1000) if rows else None
            if not rows or ff.is_futures_stale(last_s, now_ms / 1000):
                try:
                    alt = clean_rows(fetch_fut_fallback(feed))
                except Exception:
                    alt = []
                if alt and (not rows or alt[-1][0] > rows[-1][0]):
                    rows, src = alt, "fallback"
        win = futures_window(rows) if fut else equity_window(rows)
        scrubbed = ""
        if not fut:  # equities: scrub stray extended-hours prints from fresh pulls
            win, rep, drp = scrub_bad_prints(win)
            scrubbed = scrub_note(rep, drp)
        if len(win) >= 10:
            full_rows[key] = clean_rows(rows) if fut else scrub_bad_prints(clean_rows(rows))[0]
            rs = rth_start_ms(win)
            ent = {"sym": key, "h24": fut, "delayed_min": 10 if fut else 0}
            if rs:
                ent["rth_start_pt"] = pt_str(rs)
                ent["rth_start_ms"] = rs
            ent["session_start_pt"] = pt_str(win[0][0])
            a = fetch_atr(feed)
            a = round(float(a), 2) if a else a
            if a:
                ent["atr_d"] = a
            elif isinstance(prior_syms.get(key), dict) and prior_syms[key].get("atr_d"):
                ent["atr_d"] = prior_syms[key]["atr_d"]
            ent["last_bar_ms"] = win[-1][0]
            ent["last_bar_pt"] = pt_str(win[-1][0])
            if fut:
                ent["stale"] = ff.is_futures_stale(win[-1][0] / 1000, now_ms / 1000)
            ent["bars"] = win
            symbols[key] = ent
            notes[key] = f"{src} {len(win)}{scrubbed}"
        elif isinstance(prior_syms.get(key), dict) and prior_syms[key].get("bars"):
            kept = prior_syms[key]
            if not fut and isinstance(kept.get("bars"), list):
                # a retained prior copy can still carry bad prints: scrub it too
                kb, rep, drp = scrub_bad_prints(kept["bars"])
                if rep or drp:
                    kept = dict(kept, bars=kb)
                scrubbed = scrub_note(rep, drp)
            if fut and isinstance(kept.get("bars"), list) and kept["bars"]:
                lt_ms = kept["bars"][-1][0]
                kept = dict(kept, last_bar_ms=lt_ms, last_bar_pt=pt_str(lt_ms), stale=ff.is_futures_stale(lt_ms / 1000, now_ms / 1000))
            symbols[key] = kept
            notes[key] = f"{src} kept-prior{scrubbed}"
        else:
            notes[key] = f"{src} missing"
    anchors = {}
    relay = {}
    for ind in ("SP500", "XYZ100"):
        try:
            relay[ind] = fetch_relay(ind)
        except Exception:
            relay[ind] = None
    prior_anchor = prior.get("basis_anchors") or {}
    for key in SYMS:
        ind = ANCHOR_IND[key]
        a = None
        if relay.get(ind) and key in full_rows:
            try:
                a = build_anchor(key, full_rows[key], relay[ind])
            except Exception:
                a = None
        if a:
            anchors[key] = a
        elif isinstance(prior_anchor.get(key), dict):
            anchors[key] = prior_anchor[key]
    doc = {"schema": SCHEMA, "updated_pt": pt_str(now_ms), "updated_ms": now_ms}
    if anchors:
        doc["basis_anchors"] = anchors
    doc["symbols"] = symbols
    if not symbols:
        print(json.dumps({"cc_bars_full": "no symbols; prior file left as is", "notes": notes}))
        return 1
    out = Path(out)
    out.parent.mkdir(parents=True, exist_ok=True)
    tmp = out.with_name(out.name + ".tmp")
    tmp.write_text(json.dumps(doc, separators=(",", ":")) + "\n", encoding="utf-8")
    os.replace(tmp, out)
    print(json.dumps({"cc_bars_full": notes, "anchors": {k: {kk: vv for kk, vv in v.items() if kk != "ind"} for k, v in anchors.items()}}))
    return 0


if __name__ == "__main__":
    sys.exit(build(sys.argv[1] if len(sys.argv) > 1 else OUT_DEFAULT))
