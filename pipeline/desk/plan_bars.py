"""PLANS chart series: free 1-minute bars for the futures, VIX and BTC PLANS tabs (/ES, /NQ, VIX, /GC, BTC); SPX, SPY and QQQ
use the ORB regular-session bars.

Writes pipeline/desk/es_levels/plan_bars.json: per instrument the latest session's bars as [minute index, high, low, close]
from the session start (PT), with t0 (session start, PT minutes of day), nb (session length in minutes), the session start
time and a day label. Futures sessions run 3:00 PM PT to 2:00 PM PT; VIX is the 6:30 AM-1:15 PM PT session; BTC is the
last 24 hours. A session with fewer than MIN_BARS bars falls back to the previous one. A failed or empty pull, or a pull
older than what is stored, keeps the last good entry (it carries its own date, never shown as current).
usage: plan_bars.py [fetch]"""
import json, os, sys
from datetime import datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

DESK = Path(__file__).resolve().parent
OUT = DESK / "es_levels" / "plan_bars.json"
PT = ZoneInfo("America/Los_Angeles")
SYMS = {"ES": ("ES=F", "fut"), "NQ": ("NQ=F", "fut"), "VIX": ("^VIX", "rth"), "GC": ("GC=F", "fut"), "BTC": ("BTC-USD", "24h")}
MIN_BARS = 30


def _start(kind, t):
    """Session start (PT, aware) of a bar at t (PT)."""
    if kind == "fut":
        s = t.replace(hour=15, minute=0, second=0, microsecond=0)
        return s if t >= s else s - timedelta(days=1)
    if kind == "rth":
        return t.replace(hour=6, minute=30, second=0, microsecond=0)
    return None


def session(kind, pts, step=1):
    """Pure. pts: sorted [(t PT aware, high, low, close)]. -> dict for the latest session with enough bars, else None."""
    pts = [p for p in pts if p[1] == p[1] and p[2] == p[2] and p[3] == p[3]]
    if not pts:
        return None
    nb = {"fut": 1380, "rth": 405, "24h": 1440}[kind]
    if kind == "24h":
        s = (pts[-1][0] - timedelta(minutes=nb - step)).replace(second=0, microsecond=0)
        groups = [(s, [p for p in pts if p[0] >= s])]
    else:
        g = {}
        for p in pts:
            s = _start(kind, p[0])
            if kind == "rth" and not (s <= p[0] < s + timedelta(minutes=nb)):
                continue
            g.setdefault(s, []).append(p)
        groups = sorted(g.items())
    for s, ps in reversed(groups):
        if len(ps) * step < MIN_BARS:
            continue
        bars, seen = [], set()
        for t, h, l, c in ps:
            i = int((t - s).total_seconds() // 60)
            if 0 <= i < nb and i not in seen:
                seen.add(i)
                bars.append([i, round(float(h), 2), round(float(l), 2), round(float(c), 2)])
        if len(bars) * step < MIN_BARS:
            continue
        day = (s + timedelta(hours=9)).date() if kind == "fut" else s.date()  # a futures session is named for the day it trades into
        return {"start": int(s.timestamp()), "t0": s.hour * 60 + s.minute, "nb": nb, "step": step,
                "date": day.isoformat(), "last_t": int(ps[-1][0].timestamp()), "bars": bars}
    return None


def merge(old, new):
    """Pure: keep the last good entry when the new one is missing or older."""
    if not new:
        return old
    if old and old.get("start", 0) > new.get("start", 0):
        return old
    if old and old.get("start") == new.get("start") and old.get("last_t", 0) > new.get("last_t", 0):
        return old
    return new


def _pull(sym, interval):
    import qlib as yf  # free public chart feed (neutral alias)
    d = yf.download(sym, period="5d", interval=interval, prepost=True, progress=False, auto_adjust=False)
    if d is None or not len(d):
        return []
    col = lambda k: d[k].iloc[:, 0] if hasattr(d[k], "columns") else d[k]
    h, l, c = col("High"), col("Low"), col("Close")
    idx = c.index.tz_convert(PT) if c.index.tz is not None else c.index.tz_localize("UTC").tz_convert(PT)
    return [(t.to_pydatetime(), float(a), float(b), float(z)) for t, a, b, z in zip(idx, h.values, l.values, c.values)]


def fetch():
    try:
        old = json.loads(OUT.read_text(encoding="utf-8"))
    except Exception:
        old = {}
    out = dict(old)
    for k, (sym, kind) in SYMS.items():
        new = None
        for interval, step in (("1m", 1), ("5m", 5)):
            try:
                new = session(kind, _pull(sym, interval), step)
            except Exception:
                new = None
            if new:
                break
        m = merge(old.get(k), new)
        if m:
            out[k] = m
    if out != old:
        out["generated_at"] = int(datetime.now(PT).timestamp())
        OUT.write_text(json.dumps(out, separators=(",", ":")) + "\n", encoding="utf-8")
    print(json.dumps({k: (v.get("date"), len(v.get("bars") or []), v.get("step")) for k, v in out.items() if isinstance(v, dict)}))
    return 0


if __name__ == "__main__":
    sys.exit(fetch())
