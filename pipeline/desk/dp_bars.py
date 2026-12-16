#!/usr/bin/env python3
"""Dark Pool Price Ladder: roll the baked SPY 4H candles (bars.candles) forward. Free data only; non-fatal.

The 4H candles were only ever refreshed by hand sweeps; the last one was the Mon 11/30 close sweep, so the ladder
stayed at 11/30 while dp_lines kept the lines and spot current. This step runs every refresh and appends every
completed RTH 4H bucket after the last stored candle.

Buckets (ET): 09:30-13:30 and 13:30-16:00; on early-close days only 09:30-13:00. A bucket counts as completed once
its end has passed and the pull holds a bar in its last 30 minutes.
Rules: only candles strictly newer than the last stored candle are added; stored candles are never changed or
dropped. A failed or empty pull, or nothing new, leaves the file untouched. Exit code is always 0.
"""
import json, logging, os, sys, tempfile
from datetime import datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

DESK = Path(__file__).resolve().parent
INP = Path(os.environ.get("ORB_INPUTS") or DESK.parent / "inputs")
DP = INP / "spy_dark_pool.json"
SITE_DP = DESK.parent.parent / "data" / "spy_dark_pool.json"
ET = ZoneInfo("America/New_York")
sys.path.insert(0, str(DESK))
try:
    from market_calendar import EARLY_CLOSE
except Exception:
    EARLY_CLOSE = frozenset()


def log(msg):
    print(f"dp_bars: {msg}")


def jsave(p, obj):
    p = Path(p)
    fd, tmp = tempfile.mkstemp(dir=str(p.parent), suffix=".tmp")
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        json.dump(obj, f, indent=1, ensure_ascii=False)
        f.write("\n")
    os.replace(tmp, p)


def pull():
    import qlib as yf  # free public chart feed (neutral alias)
    logging.getLogger(yf.__name__).setLevel(logging.CRITICAL)
    h = yf.Ticker("SPY").history(period="60d", interval="30m", prepost=False, auto_adjust=False)
    return h


def buckets(day):
    if day in EARLY_CLOSE:
        return [(570, 780, 750)]  # 09:30-13:00, last 30m bar starts 12:30
    return [(570, 810, 780), (810, 960, 930)]  # 09:30-13:30 (last 13:00), 13:30-16:00 (last 15:30)


def build(h, now):
    h = h.copy()
    h.index = h.index.tz_convert(ET)
    out = []
    for day in sorted({d for d in h.index.date}):
        g = h[h.index.date == day]
        mins = g.index.hour * 60 + g.index.minute
        for start, end, last in buckets(day):
            b = g[(mins >= start) & (mins < end)]
            if not len(b):
                continue
            end_dt = datetime(day.year, day.month, day.day, tzinfo=ET) + timedelta(minutes=end)
            bm = b.index.hour * 60 + b.index.minute
            if now < end_dt or not (bm >= last).any():
                continue  # still forming, or the pull is missing the bucket's tail
            t = datetime(day.year, day.month, day.day, tzinfo=ET) + timedelta(minutes=start)
            out.append({"t": t.isoformat(), "o": round(float(b.Open.iloc[0]), 3), "h": round(float(b.High.max()), 3),
                        "l": round(float(b.Low.min()), 3), "c": round(float(b.Close.iloc[-1]), 3),
                        "v": int(b.Volume.sum()), "_day": day, "_end": end})
    return out


def session_label(c):
    day, end = c["_day"], c["_end"]
    md = f"{day.month}/{day.day}"
    if end in (960,) or (day in EARLY_CLOSE and end == 780):
        return f"through {day.isoformat()} close"
    return f"through {md} 1:30 PM ET"


def main():
    try:
        dp = json.loads(DP.read_text(encoding="utf-8"))
        bars = dp.get("bars") or {}
        stored = bars.get("candles") or []
        if not stored:
            log("no stored candles; leaving file alone"); return 0
        last_t = max(datetime.fromisoformat(c["t"]) for c in stored)
    except Exception as ex:
        log(f"cannot read stored candles ({str(ex)[:80]}); leaving file alone"); return 0
    try:
        h = pull()
    except Exception as ex:
        log(f"pull failed ({str(ex)[:80]}); keeping last good bars"); return 0
    if h is None or not len(h):
        log("pull empty; keeping last good bars"); return 0
    try:
        new = [c for c in build(h, datetime.now(ET)) if datetime.fromisoformat(c["t"]) > last_t]
    except Exception as ex:
        log(f"resample failed ({str(ex)[:80]}); keeping last good bars"); return 0
    if not new:
        log(f"no newer completed 4H bar (last stored {last_t.isoformat()})"); return 0
    new.sort(key=lambda c: datetime.fromisoformat(c["t"]))
    label = session_label(new[-1])
    clean = [{k: v for k, v in c.items() if not k.startswith("_")} for c in new]
    bars["candles"] = stored + clean
    bars["session"] = label
    dp["bars"] = bars
    jsave(DP, dp)
    # keep the site copy in step too (sync_inputs copies inputs -> data later in the run as well)
    try:
        if SITE_DP.exists():
            sd = json.loads(SITE_DP.read_text(encoding="utf-8"))
            sb = sd.get("bars") or {}
            sc = sb.get("candles") or []
            if sc:
                sl = max(datetime.fromisoformat(c["t"]) for c in sc)
                extra = [c for c in clean if datetime.fromisoformat(c["t"]) > sl]
                if extra and sl <= last_t:
                    sb["candles"] = sc + extra
                    if sb["candles"][-1]["t"] == bars["candles"][-1]["t"]:
                        sb["session"] = label
                    sd["bars"] = sb
                    jsave(SITE_DP, sd)
    except Exception as ex:
        log(f"site copy not updated ({str(ex)[:80]}); sync_inputs will copy it")
    log(f"added {len(clean)} completed 4H bar(s); last {clean[-1]['t']} · {label}")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as ex:
        log(f"unexpected ({str(ex)[:80]}); keeping last good bars")
        sys.exit(0)
