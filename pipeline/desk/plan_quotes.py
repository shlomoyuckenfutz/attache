#!/usr/bin/env python3
"""plan_quotes.py - last prices for the Command Center Plans view (8 instruments) plus live BTC options walls.

Runs in refresh.sh (attache-refresh.yml) before command_center.py. Free, delayed public feeds only; feed hosts are the
neutral *.feed.invalid placeholders that the runtime boot maps from the private feed config.
Writes es_levels/plan_quotes.json:
  quotes.<KEY> = {last, t (epoch s of the print), contract}      KEY in ES SPX SPY NQ QQQ VIX GC BTC
  btc_walls    = {t, spot, call, put, call_oi, put_oi, expiries, days}
Never steps back: a symbol that fails, or returns an older print than the file already holds, keeps its last entry
(the page judges age from t, so an old print is shown as "Last updated", never as current).

Never fails the refresh: every request has a short timeout and one attempt, all requests run in parallel, the whole
run has a wall-clock deadline, and any problem (feed down, timeout, bad JSON, missing or unreadable file, bad old
file) leaves the last good data in place and exits 0. The file is replaced atomically."""
from __future__ import annotations
import json, math, os, sys, tempfile, time, urllib.request
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor, wait
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
OUT = HERE / "es_levels" / "plan_quotes.json"
UA = {"User-Agent": "Mozilla/5.0"}
BARS = "https://2d45ab.feed.invalid/v8/finance/chart/{sym}?range=2d&interval=5m&includePrePost=true"
SPOT = "https://7c41d2.feed.invalid/products/BTC-USD/ticker"
OPTS = "https://e90a6b.feed.invalid/api/v2/public/get_book_summary_by_currency?currency=BTC&kind=option"
MON = "FGHJKMNQUVXZ"
MNAME = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
WALL_DAYS = 35
REQ_TIMEOUT = 8      # seconds per request
DEADLINE = 30        # seconds for all requests together


def get_json(url, timeout=REQ_TIMEOUT):
    """One attempt, short timeout. Raises on any failure (callers catch)."""
    with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=timeout) as r:
        return json.loads(r.read())


def quarterly(root, d=None):
    """Equity-index futures front quarter, rolled ~a week before the 3rd-Friday expiry (same roll as es_price)."""
    d = d or date.today()
    for q in (3, 6, 9, 12):
        if d.month < q or (d.month == q and d.day < 12):
            return f"{root}{MON[q - 1]}{str(d.year)[2:]}.CME", f"{MNAME[q - 1]} '{str(d.year)[2:]}"
    return f"{root}H{str(d.year + 1)[2:]}.CME", f"Mar '{str(d.year + 1)[2:]}"


def bars_last(sym):
    r = get_json(BARS.format(sym=urllib.request.quote(sym)))["chart"]["result"][0]
    ts, cl = r.get("timestamp") or [], ((r.get("indicators") or {}).get("quote") or [{}])[0].get("close") or []
    for t, c in zip(reversed(ts), reversed(cl)):
        if c is not None and math.isfinite(float(c)):
            return float(c), int(t)
    raise RuntimeError("no bars")


def _first_ok(tries):
    for sym, con in tries:
        try:
            last, t = bars_last(sym)
            return {"last": round(last, 2), "t": t, "contract": con}
        except Exception:
            continue
    return None


def _btc():
    try:
        j = get_json(SPOT)
        s = str(j["time"])
        t = datetime.fromisoformat(s[:26].rstrip("Z") + "+00:00" if "." in s else s.replace("Z", "+00:00"))
        p = float(j["price"])
        if math.isfinite(p) and p > 0:
            return {"last": round(p, 2), "t": int(t.timestamp()), "contract": "spot"}
    except Exception:
        pass
    try:
        last, t = bars_last("BTC-USD")
        return {"last": round(last, 2), "t": t, "contract": "spot"}
    except Exception:
        return None


def _walls():
    try:
        return btc_walls((get_json(OPTS) or {}).get("result") or [])
    except Exception:
        return None


def fetch_all(today=None, deadline=DEADLINE):
    """All feeds in parallel under one wall-clock deadline. Returns ({key: quote}, walls or None)."""
    es, es_c = quarterly("ES", today)
    nq, nq_c = quarterly("NQ", today)
    jobs = {"ES": [(es, es_c), ("ES=F", None)], "SPX": [("^GSPC", None)], "SPY": [("SPY", None)], "NQ": [(nq, nq_c), ("NQ=F", None)],
            "QQQ": [("QQQ", None)], "VIX": [("^VIX", None)], "GC": [("GC=F", "front month")]}
    ex = ThreadPoolExecutor(max_workers=len(jobs) + 2)
    futs = {k: ex.submit(_first_ok, v) for k, v in jobs.items()}
    futs["BTC"] = ex.submit(_btc)
    fw = ex.submit(_walls)
    wait(list(futs.values()) + [fw], timeout=deadline)
    out = {}
    for k, f in futs.items():
        try:
            v = f.result(timeout=0) if f.done() else None
        except Exception:
            v = None
        if v: out[k] = v
    try:
        walls = fw.result(timeout=0) if fw.done() else None
    except Exception:
        walls = None
    ex.shutdown(wait=False, cancel_futures=True)  # a hung request never holds the process past the deadline
    return out, walls


def btc_walls(rows, now=None):
    """Largest open-interest call and put strikes across BTC option expiries in the next WALL_DAYS days."""
    now = now or datetime.now(timezone.utc)
    call, put, exps, spot = defaultdict(float), defaultdict(float), set(), None
    for r in rows:
        try:
            _, ex, k, cp = r["instrument_name"].split("-")
            exd = datetime.strptime(ex, "%d%b%y").date()
        except Exception:
            continue
        if not (now.date() <= exd <= now.date() + timedelta(days=WALL_DAYS)):
            continue
        try:
            oi = float(r.get("open_interest") or 0)
        except Exception:
            continue
        (call if cp == "C" else put)[float(k)] += oi
        exps.add(exd)
        spot = spot or r.get("estimated_delivery_price")
    if not call or not put:
        return None
    c = max(call, key=call.get); p = max(put, key=put.get)
    return {"t": int(now.timestamp()), "spot": spot, "call": c, "put": p, "call_oi": round(call[c], 1), "put_oi": round(put[p], 1),
            "expiries": [min(exps).isoformat(), max(exps).isoformat()], "days": WALL_DAYS}


def valid_quote(v):
    try:
        return isinstance(v, dict) and math.isfinite(float(v["last"])) and int(v["t"]) > 0
    except Exception:
        return False


def load_old(path):
    try:
        d = json.loads(Path(path).read_text(encoding="utf-8"))
        return d if isinstance(d, dict) else {}
    except Exception:
        return {}


def merge(old, new):
    oq = (old or {}).get("quotes")
    q = {k: v for k, v in (oq.items() if isinstance(oq, dict) else []) if valid_quote(v)}
    for k, v in (new.get("quotes") or {}).items():
        if valid_quote(v) and (not q.get(k) or int(v["t"]) >= int(q[k]["t"])):
            q[k] = v
    ow = (old or {}).get("btc_walls")
    w = new.get("btc_walls") or (ow if isinstance(ow, dict) and ow.get("t") else None)
    return {"generated_at": new["generated_at"], "quotes": q, "btc_walls": w}


def write_atomic(path, obj):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(prefix=".plan_quotes.", dir=str(path.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(json.dumps(obj, indent=1) + "\n")
        os.replace(tmp, path)
    except Exception:
        try: os.unlink(tmp)
        except Exception: pass
        raise


def run(out=OUT):
    old = load_old(out)
    try:
        quotes, walls = fetch_all()
    except Exception:
        quotes, walls = {}, None
    res = merge(old, {"generated_at": int(time.time()), "quotes": quotes, "btc_walls": walls})
    if not quotes and not walls and old:
        print("plan_quotes: no fresh data; last file kept")
        return res
    try:
        write_atomic(out, res)
    except Exception as ex:
        print(f"plan_quotes: could not write ({type(ex).__name__}); last file kept")
        return res
    print("plan_quotes:", " ".join(f"{k}={v['last']}" for k, v in res["quotes"].items()), "walls", "yes" if res.get("btc_walls") else "no")
    return res


def main():
    try:
        run()
    except BaseException as ex:  # never fail or stall the refresh
        if isinstance(ex, KeyboardInterrupt):
            pass
        print(f"plan_quotes: skipped ({type(ex).__name__}); last file kept")
    sys.exit(0)


if __name__ == "__main__":
    main()
