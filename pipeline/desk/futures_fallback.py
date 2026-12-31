"""Free continuous front-month futures 1m/5m bar fallback and CME futures market-hours stale checks.

Used when the primary chart feed returns empty, missing-timestamp, or stale bars for ES/NQ futures.
Never fabricates prices or relabels cash/ETF proxies as futures. No vendor names in code or output."""
from __future__ import annotations

import json, math, re, time, urllib.request
from datetime import date, datetime, timezone
from zoneinfo import ZoneInfo

PT = ZoneInfo("America/Los_Angeles")
HOST = "https://4f9e2b.feed.invalid"
UA = {"User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36",
      "Accept": "application/json"}

# Continuous front-month futures symbols -> (upstream symbol, expected instrument name pattern)
SYMBOLS = {
    "ES=F": ("@SP.1", re.compile(r"S&P 500 Fut", re.I)),
    "ES":   ("@SP.1", re.compile(r"S&P 500 Fut", re.I)),
    "NQ=F": ("@ND.1", re.compile(r"Nasdaq 100 Fut", re.I)),
    "NQ":   ("@ND.1", re.compile(r"Nasdaq 100 Fut", re.I)),
}

# Full CME equity-index futures market closure dates (PT calendar date)
CME_HOLIDAYS = {
    date(2026, 1, 1),   # New Year's Day
    date(2026, 4, 3),   # Good Friday
    date(2026, 12, 25), # Christmas Day
    date(2027, 1, 1),   # New Year's Day
    date(2027, 3, 26),  # Good Friday
    date(2027, 12, 24), # Christmas Observed
    date(2027, 12, 25), # Christmas Day
}

STALE_OPEN_SEC = 20 * 60        # 20 minutes during active Globex / RTH futures trading
STALE_CLOSED_SEC = 4 * 86400    # 4 days safety ceiling during closed periods


def is_futures_open(dt_pt=None) -> bool:
    """True during CME equity-index futures trading hours (PT).

    Closed Fri 2:00 PM PT -> Sun 3:00 PM PT, daily 2:00 PM -> 3:00 PM PT maintenance break,
    and full CME holidays (including Jan 1, 2027).
    """
    if dt_pt is None:
        dt_pt = datetime.now(PT)
    elif dt_pt.tzinfo is None:
        dt_pt = dt_pt.replace(tzinfo=PT)
    else:
        dt_pt = dt_pt.astimezone(PT)
    if dt_pt.date() in CME_HOLIDAYS:
        return False
    wd = dt_pt.weekday()  # Mon=0 .. Sun=6
    hr = dt_pt.hour
    if wd == 5:  # Saturday
        return False
    if wd == 6:  # Sunday: opens 3:00 PM PT
        return hr >= 15
    if wd == 4:  # Friday: closes 2:00 PM PT
        return hr < 14
    # Mon-Thu: closed 2:00 PM - 3:00 PM PT
    return not (14 <= hr < 15)


def is_futures_stale(last_ts_sec, now_sec=None, max_age_sec=STALE_OPEN_SEC) -> bool:
    """True when a futures bar/quote timestamp is stale for the current market state.

    During open futures hours: stale if older than max_age_sec (default 20 minutes).
    During closed hours (weekends, daily 2-3 PM PT break, CME holidays): not marked stale
    unless older than 4 days.
    """
    if last_ts_sec is None:
        return True
    try:
        ts = float(last_ts_sec)
    except (TypeError, ValueError):
        return True
    if not math.isfinite(ts) or ts <= 0:
        return True
    now = time.time() if now_sec is None else float(now_sec)
    now_pt = datetime.fromtimestamp(now, PT)
    age = now - ts
    if not is_futures_open(now_pt):
        return age > STALE_CLOSED_SEC
    return age > max_age_sec


def pt_label(ts_sec) -> str:
    """Format epoch seconds as a concise PT timestamp, e.g. '12/30 3:57 PM PT'."""
    if ts_sec is None:
        return ""
    try:
        t = datetime.fromtimestamp(float(ts_sec), PT)
    except Exception:
        return ""
    h = t.hour % 12 or 12
    ap = "PM" if t.hour >= 12 else "AM"
    return f"{t.month}/{t.day} {h}:{t.minute:02d} {ap} PT"


def _num(v):
    if v is None or isinstance(v, bool):
        return None
    if isinstance(v, str) and not v.strip():
        return None
    try:
        x = float(v)
    except (TypeError, ValueError):
        return None
    return x if math.isfinite(x) else None


def parse_bars_payload(payload, sym, now_ms=None):
    """Pure parser for fallback chart JSON -> sorted deduped [[t_ms, o, h, l, c, v], ...].

    Validates companyName against the expected futures contract pattern and rejects
    empty, malformed, NaN, inverted-OHLC, or future-dated bars.
    """
    cfg = SYMBOLS.get(sym)
    if not cfg or not isinstance(payload, dict):
        return []
    _, name_re = cfg
    bd = payload.get("barData")
    if not isinstance(bd, dict):
        return []
    if not name_re.search(str(bd.get("companyName") or "")):
        return []
    raw_bars = bd.get("priceBars")
    if not isinstance(raw_bars, list):
        return []
    cap_ms = (int(time.time() * 1000) if now_ms is None else int(now_ms)) + 120_000
    by_ts = {}
    for b in raw_bars:
        if not isinstance(b, dict):
            continue
        ts = _num(b.get("tradeTimeinMills"))
        o = _num(b.get("open"))
        h = _num(b.get("high"))
        l = _num(b.get("low"))
        c = _num(b.get("close"))
        if ts is None or ts <= 0 or ts > cap_ms:
            continue
        if None in (o, h, l, c) or min(o, h, l, c) <= 0:
            continue
        if h < l or o > h or o < l or c > h or c < l:
            continue
        v = _num(b.get("volume"))
        v = 0 if (v is None or v < 0) else (int(v) if v == int(v) else round(v, 2))
        tms = int(ts) - int(ts) % 60000
        by_ts[tms] = [tms, round(o, 2), round(h, 2), round(l, 2), round(c, 2), v]
    return [by_ts[k] for k in sorted(by_ts)]


def parse_chart_v8_closes(payload):
    """Pure, crash-safe parser for v8 chart JSON -> sorted [(ts_sec, close), ...].

    Returns [] on empty, missing-timestamp, or malformed responses instead of raising.
    """
    if not isinstance(payload, dict):
        return []
    chart = payload.get("chart")
    if not isinstance(chart, dict):
        return []
    results = chart.get("result")
    if not isinstance(results, list) or not results or not isinstance(results[0], dict):
        return []
    r0 = results[0]
    ts_list = r0.get("timestamp")
    ind = r0.get("indicators")
    if not isinstance(ts_list, list) or not ts_list or not isinstance(ind, dict):
        return []
    quote = ind.get("quote")
    if not isinstance(quote, list) or not quote or not isinstance(quote[0], dict):
        return []
    closes = quote[0].get("close")
    if not isinstance(closes, list):
        return []
    out = {}
    for t, c in zip(ts_list, closes):
        tn, cn = _num(t), _num(c)
        if tn is None or cn is None or tn <= 0 or cn <= 0:
            continue
        out[int(tn)] = cn
    return [(k, out[k]) for k in sorted(out)]


def _aggregate_5m(rows_1m):
    """Pure: aggregate 1m [t_ms, o, h, l, c, v] rows into 5m buckets."""
    buckets = {}
    for r in rows_1m:
        b = r[0] - r[0] % 300_000
        cur = buckets.get(b)
        if cur is None:
            buckets[b] = [b, r[1], r[2], r[3], r[4], r[5]]
        else:
            cur[2] = max(cur[2], r[2])
            cur[3] = min(cur[3], r[3])
            cur[4] = r[4]
            cur[5] += r[5]
    return [buckets[k] for k in sorted(buckets)]


def fetch_bars(sym, span="1D", now_ms=None, timeout=15):
    """Fetch 1m ('1D') or 5m ('5D') continuous futures bars for ES/NQ. Returns [] on any error."""
    cfg = SYMBOLS.get(sym)
    if not cfg:
        return []
    upstream, _ = cfg
    enc = urllib.request.quote(upstream, safe="")
    url = f"{HOST}/harmony/app/charts/{span}.json?symbol={enc}"
    try:
        req = urllib.request.Request(url, headers=UA)
        with urllib.request.urlopen(req, timeout=timeout) as r:
            if getattr(r, "status", 200) != 200:
                return []
            payload = json.loads(r.read().decode("utf-8"))
        return parse_bars_payload(payload, sym, now_ms=now_ms)
    except Exception:
        return []


def fetch_1m_rows(sym, now_ms=None, timeout=15):
    """Fetch 1-minute futures rows [[t_ms, o, h, l, c, v], ...]."""
    return fetch_bars(sym, "1D", now_ms=now_ms, timeout=timeout)


def fetch_5m_rows(sym, now_ms=None, timeout=15):
    """Fetch 5-minute futures rows [[t_ms, o, h, l, c, v], ...], merging latest 1m bars if newer."""
    rows5 = fetch_bars(sym, "5D", now_ms=now_ms, timeout=timeout)
    rows1 = fetch_bars(sym, "1D", now_ms=now_ms, timeout=timeout)
    if rows1:
        agg = _aggregate_5m(rows1)
        by_ts = {r[0]: r for r in rows5}
        for r in agg:
            by_ts[r[0]] = r
        rows5 = [by_ts[k] for k in sorted(by_ts)]
    return rows5


def fetch_5m_bars_sec(sym, now_ms=None, timeout=15):
    """Fetch 5-minute futures bars as [[t_sec, o, h, l, c], ...] for Terminal."""
    return [[r[0] // 1000, r[1], r[2], r[3], r[4]] for r in fetch_5m_rows(sym, now_ms=now_ms, timeout=timeout)]


def fetch_5m_df(sym, now_ms=None, timeout=15):
    """Fetch 5-minute futures bars as a UTC-indexed pandas DataFrame (Open/High/Low/Close/Volume)."""
    import pandas as pd
    rows = fetch_5m_rows(sym, now_ms=now_ms, timeout=timeout)
    if not rows:
        return pd.DataFrame(columns=["Open", "High", "Low", "Close", "Volume"])
    idx = pd.to_datetime([r[0] for r in rows], unit="ms", utc=True)
    return pd.DataFrame(
        {"Open": [r[1] for r in rows], "High": [r[2] for r in rows],
         "Low": [r[3] for r in rows], "Close": [r[4] for r in rows],
         "Volume": [r[5] for r in rows]},
        index=idx,
    )
