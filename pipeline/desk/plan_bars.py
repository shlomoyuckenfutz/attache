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
if str(DESK) not in sys.path:
    sys.path.insert(0, str(DESK))
import futures_fallback as ff
OUT = DESK / "es_levels" / "plan_bars.json"
PT = ZoneInfo("America/Los_Angeles")
SYMS = {"ES": ("ES=F", "fut"), "NQ": ("NQ=F", "fut"), "VIX": ("^VIX", "rth"), "GC": ("GC=F", "fut"), "BTC": ("BTC-USD", "24h")}
MIN_BARS = 30
# Scratch cache (never committed) of the raw full-session 1m OHLCV already pulled here for ES=F / NQ=F, so the Command
# Center companion feed (cc_bars_full.py) needs no second futures pull in the same refresh. Best effort only.
FULL_CACHE = Path(os.environ.get("CC_FUTURES_CACHE", "/tmp/cc_futures_1m_cache.json"))
FULL_SYMS = {"ES=F": "ES", "NQ=F": "NQ"}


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
    if sym in FULL_SYMS and interval == "1m":
        _cache_full(FULL_SYMS[sym], d, idx)
    return [(t.to_pydatetime(), float(a), float(b), float(z)) for t, a, b, z in zip(idx, h.values, l.values, c.values)]


def _cache_rows(key, rows):
    """Best effort: store [t_ms, o, h, l, c, v] rows for key in FULL_CACHE. Never raises."""
    try:
        if not rows:
            return
        try:
            cache = json.loads(FULL_CACHE.read_text(encoding="utf-8"))
            if not isinstance(cache, dict):
                cache = {}
        except Exception:
            cache = {}
        cache.setdefault("symbols", {})[key] = rows
        cache["saved_ms"] = int(datetime.now(PT).timestamp() * 1000)
        tmp = FULL_CACHE.with_suffix(".tmp")
        tmp.write_text(json.dumps(cache, separators=(",", ":")), encoding="utf-8")
        os.replace(tmp, FULL_CACHE)
    except Exception:
        pass


def _pull_fallback(sym):
    rows = ff.fetch_1m_rows(sym)
    if not rows:
        return []
    if sym in FULL_SYMS:
        _cache_rows(FULL_SYMS[sym], rows)
    return [(datetime.fromtimestamp(r[0] / 1000, PT), float(r[2]), float(r[3]), float(r[4])) for r in rows]


def _cache_full(key, d, idx):
    """Best effort: store [t_ms, o, h, l, c, v] rows (real volume, 0 when missing) for key in FULL_CACHE. Never raises."""
    try:
        col = lambda k: d[k].iloc[:, 0] if hasattr(d[k], "columns") else d[k]
        o, h, l, c, v = (col(k).values for k in ("Open", "High", "Low", "Close", "Volume"))
        rows = []
        for t, a, b, e, z, q in zip(idx, o, h, l, c, v):
            a, b, e, z = float(a), float(b), float(e), float(z)
            if not all(x == x for x in (a, b, e, z)) or z <= 0:
                continue
            q = float(q)
            q = 0.0 if q != q or q < 0 else q
            ms = int(t.timestamp() * 1000)
            rows.append([ms - ms % 60000, round(a, 2), round(b, 2), round(e, 2), round(z, 2), int(q) if q == int(q) else round(q, 2)])
        if not rows:
            return
        try:
            cache = json.loads(FULL_CACHE.read_text(encoding="utf-8"))
            if not isinstance(cache, dict):
                cache = {}
        except Exception:
            cache = {}
        cache.setdefault("symbols", {})[key] = rows
        cache["saved_ms"] = int(datetime.now(PT).timestamp() * 1000)
        tmp = FULL_CACHE.with_suffix(".tmp")
        tmp.write_text(json.dumps(cache, separators=(",", ":")), encoding="utf-8")
        os.replace(tmp, FULL_CACHE)
    except Exception:
        pass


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
        if kind == "fut" and sym in ff.SYMBOLS and (not new or ff.is_futures_stale(new.get("last_t"))):
            try:
                alt = session(kind, _pull_fallback(sym), 1)
            except Exception:
                alt = None
            if alt and (not new or alt.get("last_t", 0) > new.get("last_t", 0)):
                new = alt
        m = merge(old.get(k), new)
        if m:
            if kind == "fut":
                m = dict(m, stale=ff.is_futures_stale(m.get("last_t")), asof_pt=ff.pt_label(m.get("last_t")))
            out[k] = m
    if out != old:
        out["generated_at"] = int(datetime.now(PT).timestamp())
        OUT.write_text(json.dumps(out, separators=(",", ":")) + "\n", encoding="utf-8")
    print(json.dumps({k: (v.get("date"), len(v.get("bars") or []), v.get("step")) for k, v in out.items() if isinstance(v, dict)}))
    return 0


if __name__ == "__main__":
    sys.exit(fetch())
