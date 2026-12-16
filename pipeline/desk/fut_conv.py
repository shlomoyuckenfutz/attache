"""Futures -> ETF ratios for the standing levels: /NQ per QQQ and /RTY per IWM.

Each ratio is the median of same-minute closes over the latest regular session (9:30-16:00 ET) of free 1-minute bars,
the same approach as live_conv.py's SPX/SPY ratio. Writes inputs/conv_fut_live.json; a pair without enough bars keeps
its last good value, which carries its own session date in its label (never shown as current)."""
import json, os, statistics, sys
from datetime import date
from pathlib import Path

DESK = Path(__file__).resolve().parent
OUT = Path(os.environ.get("ORB_INPUTS", DESK.parent / "inputs")) / "conv_fut_live.json"
PAIRS = {"NQ": ("NQ=F", "QQQ"), "RTY": ("RTY=F", "IWM")}
MIN_BARS = 30


def _dlab(d):
    d = date.fromisoformat(str(d)[:10])
    return f"{d.strftime('%a')} {d.month}/{d.day}"


def ratio(fut: dict, etf: dict):
    """Pure: fut / etf are {"YYYY-MM-DD HH:MM" (ET): close}. -> (median, n, day) over the latest day both share, else None."""
    common = sorted(set(fut) & set(etf))
    if not common:
        return None
    day = common[-1][:10]
    v = [fut[k] / etf[k] for k in common if k[:10] == day and "09:30" <= k[11:16] < "16:00" and fut[k] and etf[k]]
    if len(v) <= MIN_BARS:
        return None
    return statistics.median(v), len(v), day


def _bars(sym):
    import qlib as yf  # free public chart feed (neutral alias)
    d = yf.download(sym, period="5d", interval="1m", prepost=False, progress=False, auto_adjust=False)
    if d is None or not len(d):
        return {}
    c = d["Close"]
    if hasattr(c, "columns"):
        c = c.iloc[:, 0]
    c = c.tz_convert("America/New_York")
    return {t.strftime("%Y-%m-%d %H:%M"): float(v) for t, v in c.items() if v == v}


def main():
    try:
        old = json.loads(OUT.read_text(encoding="utf-8"))
    except Exception:
        old = {}
    out = dict(old)
    for k, (f, e) in PAIRS.items():
        try:
            r = ratio(_bars(f), _bars(e))
        except Exception:
            r = None
        if r:
            out[k] = {"per_etf": round(r[0], 4), "n": r[1], "date": r[2], "label": f"{_dlab(r[2])} regular-session median", "live": True}
        elif k in out:
            out[k] = dict(out[k], live=False, label=out[k].get("label", "").replace(" (last good)", "") + " (last good)")
    if out != old:
        OUT.write_text(json.dumps(out, indent=1) + "\n", encoding="utf-8")
    print(json.dumps(out))


if __name__ == "__main__":
    sys.exit(main())
