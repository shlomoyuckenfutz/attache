#!/usr/bin/env python3
"""Convert posted ES levels (+ pinned Iron Ladder) to SPY only. Free delayed data only.
SPY = ES * factor, factor = SPY_close / ES_close at a synchronized timestamp (last 5m bar ending <= 16:00 ET of latest session)."""
import json, sys
from pathlib import Path
from datetime import datetime
import numpy as np, pandas as pd, qlib as yf
HERE = Path(__file__).resolve().parent
if str(HERE.parent) not in sys.path:
    sys.path.insert(0, str(HERE.parent))
import futures_fallback as ff
LEVELS_A = HERE.parent / "xnews/levels_a/levels_a.json"
PINS = HERE / "manual_overrides.json"
OUT = HERE / "es_conversions.json"
SYMS = ["ES=F", "SPY"]

def _fa_5m(sym):
    """Fallback: public free feed v8 chart API (5m, 5d, prepost). Crash-safe on empty/timestamp-less responses."""
    import requests
    try:
        resp = requests.get(f"https://2d45ab.feed.invalid/v8/finance/chart/{sym}",
                            params={"range": "5d", "interval": "5m", "includePrePost": "true"},
                            headers={"User-Agent": "Mozilla/5.0"}, timeout=20).json()
    except Exception:
        return pd.Series(dtype="float64")
    pairs = ff.parse_chart_v8_closes(resp)
    if not pairs:
        return pd.Series(dtype="float64")
    idx = pd.to_datetime([t for t, _ in pairs], unit="s", utc=True)
    return pd.Series([c for _, c in pairs], index=idx, dtype="float64")


def _es_alt_5m():
    """Continuous front-month futures 5m close series fallback."""
    df = ff.fetch_5m_df("ES=F")
    if df is None or df.empty or "Close" not in df:
        return pd.Series(dtype="float64")
    return df["Close"].astype("float64")

def _frame():
    import time, tempfile
    try: yf.set_tz_cache_location(tempfile.mkdtemp(prefix="yfc_"))  # avoid shared sqlite 'database is locked'
    except Exception: pass
    df, feed = None, None
    for attempt in range(3):
        try:
            d = yf.download(SYMS, period="5d", interval="5m", progress=False, auto_adjust=False, prepost=True, threads=False)["Close"]
            if not d.empty and d["SPY"].notna().any() and d["ES=F"].notna().any():
                df, feed = d, "qlib"
                break
        except Exception as e:
            print(f"convert_es: qlib attempt {attempt+1} failed: {e}", file=sys.stderr)
        time.sleep(3 * (attempt + 1))
    if df is None:
        print("convert_es: qlib empty after retries -> chart API fallback", file=sys.stderr)
        df, feed = pd.DataFrame({s: _fa_5m(s) for s in SYMS}), "chart_api"
    es_ok = "ES=F" in df and df["ES=F"].dropna().size > 0
    es_stale = (not es_ok) or ff.is_futures_stale(df["ES=F"].dropna().index[-1].timestamp())
    if es_stale:
        alt = _es_alt_5m()
        if not alt.empty:
            spy_s = df["SPY"].dropna() if "SPY" in df else _fa_5m("SPY")
            df = pd.DataFrame({"ES=F": alt, "SPY": spy_s})
            feed = "futures_fallback"
    return df, feed

def sync_prices():
    df, feed = _frame()
    df.index = df.index.tz_convert("America/New_York")
    day = df["SPY"].dropna().index[-1].date()
    d = df[df.index.date == day]
    cut = d[d.index.strftime("%H:%M") <= "15:55"].dropna(subset=["SPY", "ES=F"])
    if cut.empty:
        raise RuntimeError("convert_es: no synchronized SPY/ES 5m bar")
    row = cut.iloc[-1]  # bar 15:55-16:00 -> close = 16:00 ET print
    ts = row.name + pd.Timedelta(minutes=5)
    p = {s: float(row[s]) for s in SYMS if pd.notna(row[s])}
    return ts, p, feed

def main():
    try:
        ts, p, feed = sync_prices()
    except Exception as e:
        print(f"convert_es: {e}; keeping last good output marked stale", file=sys.stderr)
        if OUT.exists():
            try:
                prev = json.loads(OUT.read_text(encoding="utf-8"))
                prev["stale"] = True
                OUT.write_text(json.dumps(prev, indent=1), encoding="utf-8")
            except Exception:
                pass
        return
    es, spy = p["ES=F"], p["SPY"]
    k = spy / es
    def conv(L):
        return {"es": L, "es_pct": round((L / es - 1) * 100, 3), "spy": round(L * k, 2)}
    M = json.load(open(LEVELS_A)); lat = M["latest"]
    mlev = sorted(set(lat["supports"] + lat["resistances"] + lat["key_levels"]), reverse=True)
    res = {"generated_pt": datetime.now(__import__("zoneinfo").ZoneInfo("America/Los_Angeles")).strftime("%Y-%m-%d %H:%M PT"), "sync_timestamp_et": str(ts),
           "prices": p, "feed": feed, "factors": {"spy_per_es": k, "es_per_spy": 1 / k},
           "method": __doc__.strip(),
           "levels_a": {"date": lat["date"], "levels": [dict(conv(L), role=("S" if L in lat["supports"] else "") + ("R" if L in lat["resistances"] else "") + ("K" if L in lat["key_levels"] else "")) for L in mlev]}}
    if PINS.exists():
        pin = json.load(open(PINS))["pinned"]
        res["iron_ladder"] = [dict(conv(L), role=r) for r in ("resistance", "support") for L in sorted(pin[r], reverse=True)]
    json.dump(res, open(OUT, "w"), indent=1)
    print(json.dumps({k2: res[k2] for k2 in ("sync_timestamp_et", "prices", "factors")}, indent=1))
    for name in ("levels_a", "iron_ladder"):
        rows = res[name]["levels"] if name == "levels_a" else res.get(name, [])
        print(f"\n{name}\n  ES     role  %ES     SPY")
        for r in rows: print(f"  {r['es']:<6} {r['role']:<10} {r['es_pct']:+.2f}  {r['spy']:.2f}")
if __name__ == "__main__": main()
