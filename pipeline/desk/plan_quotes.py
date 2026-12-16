#!/usr/bin/env python3
"""plan_quotes.py - last prices for the Command Center Plans view (8 instruments) plus live BTC options walls.

Runs in refresh.sh (attache-refresh.yml) before command_center.py. Free, delayed public feeds only; feed hosts are the
neutral *.feed.invalid placeholders that the runtime boot maps from the private feed config.
Writes es_levels/plan_quotes.json:
  quotes.<KEY> = {last, t (epoch s of the print), contract}      KEY in ES SPX SPY NQ QQQ VIX GC BTC
  btc_walls    = {t, spot, call, put, call_oi, put_oi, expiries, days}
Never steps back: a symbol that fails, or returns an older print than the file already holds, keeps its last entry
(the page judges age from t, so an old print is shown as "Last updated", never as current). Non-fatal by design."""
from __future__ import annotations
import json, sys, time, urllib.request
from collections import defaultdict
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


def get_json(url, timeout=20):
    last = None
    for i in range(2):
        try:
            return json.loads(urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=timeout).read())
        except Exception as ex:
            last = ex; time.sleep(1 + i)
    raise RuntimeError(str(last))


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
        if c is not None:
            return float(c), int(t)
    raise RuntimeError("no bars")


def fetch_quotes(today=None):
    es, es_c = quarterly("ES", today)
    nq, nq_c = quarterly("NQ", today)
    plan = {"ES": [(es, es_c), ("ES=F", None)], "SPX": [("^GSPC", None)], "SPY": [("SPY", None)], "NQ": [(nq, nq_c), ("NQ=F", None)],
            "QQQ": [("QQQ", None)], "VIX": [("^VIX", None)], "GC": [("GC=F", "front month")]}
    out = {}
    for k, tries in plan.items():
        for sym, con in tries:
            try:
                last, t = bars_last(sym)
                out[k] = {"last": round(last, 2), "t": t, "contract": con}
                break
            except Exception:
                continue
    try:
        j = get_json(SPOT)
        t = datetime.fromisoformat(j["time"][:26].rstrip("Z") + "+00:00" if "." in j["time"] else j["time"].replace("Z", "+00:00"))
        out["BTC"] = {"last": round(float(j["price"]), 2), "t": int(t.timestamp()), "contract": "spot"}
    except Exception:
        try:
            last, t = bars_last("BTC-USD")
            out["BTC"] = {"last": round(last, 2), "t": t, "contract": "spot"}
        except Exception:
            pass
    return out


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
        oi = float(r.get("open_interest") or 0)
        (call if cp == "C" else put)[float(k)] += oi
        exps.add(exd)
        spot = spot or r.get("estimated_delivery_price")
    if not call or not put:
        return None
    c = max(call, key=call.get); p = max(put, key=put.get)
    return {"t": int(now.timestamp()), "spot": spot, "call": c, "put": p, "call_oi": round(call[c], 1), "put_oi": round(put[p], 1),
            "expiries": [min(exps).isoformat(), max(exps).isoformat()], "days": WALL_DAYS}


def merge(old, new):
    q = dict((old or {}).get("quotes") or {})
    for k, v in (new.get("quotes") or {}).items():
        if not q.get(k) or int(v["t"]) >= int(q[k].get("t") or 0):
            q[k] = v
    w = new.get("btc_walls") or (old or {}).get("btc_walls")
    return {"generated_at": new["generated_at"], "quotes": q, "btc_walls": w}


def main():
    try:
        old = json.loads(OUT.read_text(encoding="utf-8"))
    except Exception:
        old = {}
    new = {"generated_at": int(time.time()), "quotes": fetch_quotes()}
    try:
        new["btc_walls"] = btc_walls(get_json(OPTS, timeout=30).get("result") or [])
    except Exception:
        new["btc_walls"] = None
    res = merge(old, new)
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(res, indent=1) + "\n", encoding="utf-8")
    print("plan_quotes:", " ".join(f"{k}={v['last']}" for k, v in res["quotes"].items()), "walls", "yes" if res.get("btc_walls") else "no")


if __name__ == "__main__":
    main()
