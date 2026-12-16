"""Prediction-market and calendar view files for Attaché Terminal (keyless public endpoints; no names written)."""
from __future__ import annotations
import json, re, time, urllib.request
from datetime import date, datetime, timedelta, timezone

CAL_BUDGET_S = 60  # wall-clock cap for the calendar pull (the source can stall for minutes)
UA = {"User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/120 Safari/537.36", "Accept": "application/json"}


def _get(url, timeout=40):
    req = urllib.request.Request(url, headers=UA)
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.loads(r.read())


def _f(v, d=None):
    try:
        x = float(v)
        return x if x == x else d
    except Exception:
        return d


# ---------------------------------------------------------------- PRED
THEMES = [
    ("Central banks", r"\bfed\b|fomc|interest rate|rate cut|rate hike|\bbps\b|powell|warsh|ecb|bank of england|\bboj\b|bank of japan|central bank"),
    ("Economy", r"recession|\bcpi\b|inflation|\bgdp\b|unemployment|jobs report|payroll|jobless|economy|\bpce\b|debt ceiling|shutdown"),
    ("Tariffs and trade", r"tariff|trade deal|trade war|import|export ban|sanction"),
    ("Commodities", r"\boil\b|crude|\bgold\b|silver|opec|natural gas|copper|wheat"),
    ("Crypto", r"bitcoin|\bbtc\b|ethereum|\beth\b|crypto|solana|\bsol\b|satoshi|xrp|stablecoin|microstrategy|coi\x6ebase"),
    ("Tech and AI", r"\bai\b|openai|anthropic|nvidia|apple|tesla|spacex|google|microsoft|meta\b|amazon|chatgpt|gpt|ipo|market cap|largest company"),
    ("Geopolitics", r"war\b|ceasefire|invade|invasion|military|russia|ukraine|china|taiwan|iran|israel|gaza|nato|north korea|strike|blockade|missile|nuclear|peace deal|troops"),
]
EXCLUDE = r"\bvs\.?\b|nfl|nba|mlb|nhl|premier league|champions league|super bowl|world cup|ufc|tennis|golf|grammy|oscar|box office|album|song|tweets|mention|say .* during|election|primary|nominee|senate|governor|mayor|president of|presidential"
THEME_ASSETS = {"Central banks": ["TLT", "IWM", "KRE", "DXY"], "Economy": ["SPX", "IWM", "US10Y", "DXY"],
                "Tariffs and trade": ["SPX", "EEM", "DXY", "USDMXN"], "Commodities": ["WTI", "GOLD", "XLE", "COPPER"],
                "Crypto": ["BTC", "ETH", "COIN", "MSTR"], "Tech and AI": ["NDX", "SMH", "IGV", "XLK"],
                "Geopolitics": ["WTI", "GOLD", "ITA", "VIX"]}


def theme_of(text):
    t = text.lower()
    if re.search(EXCLUDE, t):
        return None
    for name, rx in THEMES:
        if re.search(rx, t):
            return name
    return None


def pred(prev=None):
    ms = []
    for off in range(0, 1200, 100):
        try:
            page = _get(f"https://3e85f9.feed.invalid/markets?closed=false&limit=100&order=volume24hr&ascending=false&offset={off}")
        except Exception:
            break
        if not page:
            break
        ms.extend(page)
        time.sleep(0.2)
    if not ms:
        return None
    ev = {}
    for m in ms:
        if m.get("sportsMarketType") or not m.get("active") or m.get("closed"):
            continue
        e = (m.get("events") or [{}])[0]
        title = e.get("title") or m.get("question") or ""
        th = theme_of(title + " " + (m.get("question") or ""))
        if not th:
            continue
        try:
            prices = [float(x) for x in json.loads(m.get("outcomePrices") or "[]")]
            outs = json.loads(m.get("outcomes") or "[]")
            toks = json.loads(m.get("clobTokenIds") or "[]")
        except Exception:
            continue
        if not prices:
            continue
        yes = prices[0]
        key = e.get("id") or m.get("id")
        E = ev.setdefault(key, {"id": str(key), "t": title, "theme": th, "end": (e.get("endDate") or m.get("endDate") or "")[:10],
                               "v24": 0.0, "outs": []})
        E["v24"] += _f(m.get("volume24hr"), 0)
        lab = m.get("groupItemTitle") or (outs[0] if outs else "Yes")
        E["outs"].append({"n": lab, "p": round(yes * 100, 1), "d1": round(_f(m.get("oneDayPriceChange"), 0) * 100, 1),
                          "w1": round(_f(m.get("oneWeekPriceChange"), 0) * 100, 1), "end": (m.get("endDate") or "")[:10],
                          "q": m.get("question") or "", "tok": toks[0] if toks else None, "v24": round(_f(m.get("volume24hr"), 0))})
    events = []
    for E in ev.values():
        E["outs"].sort(key=lambda o: -o["p"])
        lead = E["outs"][0]
        events.append({"id": E["id"], "t": E["t"], "theme": E["theme"], "end": E["end"], "v24": round(E["v24"]),
                       "lead": lead["n"] if len(E["outs"]) > 1 else "Yes", "p": lead["p"], "d1": lead["d1"], "w1": lead["w1"],
                       "outs": [{k: o[k] for k in ("n", "p", "d1", "w1", "v24")} for o in E["outs"][:8]],
                       "_toks": [o["tok"] for o in E["outs"][:3] if o["tok"]], "_names": [o["n"] for o in E["outs"][:3]]})
    events.sort(key=lambda e: -e["v24"])
    # price history for the most active events (top outcome lines)
    hist = {}
    prevh = (prev or {}).get("hist") or {}
    for e in events[:24]:
        lines = []
        for tok, nm in zip(e["_toks"], e["_names"]):
            try:
                h = _get(f"https://661a4d.feed.invalid/prices-history?market={tok}&interval=max&fidelity=1440").get("history") or []
            except Exception:
                h = []
            if len(h) > 3:
                lines.append({"n": nm, "pts": [[datetime.fromtimestamp(x["t"], timezone.utc).strftime("%Y-%m-%d"), round(x["p"] * 100, 1)] for x in h][-240:]})
            time.sleep(0.1)
        if lines:
            hist[e["id"]] = lines
        elif e["id"] in prevh:
            hist[e["id"]] = prevh[e["id"]]
    for e in events:
        e.pop("_toks", None); e.pop("_names", None)
    # Fed path: one row per upcoming meeting
    fed = []
    for e in events:
        mm = re.match(r"fed decision in (\w+)", e["t"].lower())
        if mm:
            fed.append({"m": mm.group(1).title(), "end": e["end"], "outs": e["outs"][:5]})
    fed.sort(key=lambda x: x["end"])
    movers = sorted([dict(t=e["t"], theme=e["theme"], lead=e["lead"], p=e["p"], d1=e["d1"], id=e["id"]) for e in events if e["d1"]],
                    key=lambda x: -abs(x["d1"]))[:12]
    soon = sorted([dict(t=e["t"], theme=e["theme"], lead=e["lead"], p=e["p"], end=e["end"], id=e["id"]) for e in events if e["end"]],
                  key=lambda x: x["end"])[:12]
    money = {}
    for e in events:
        money[e["theme"]] = money.get(e["theme"], 0) + e["v24"]
    return {"events": events[:160], "hist": hist, "fed": fed[:6], "movers": movers, "soon": soon,
            "money": sorted([[k, round(v)] for k, v in money.items()], key=lambda x: -x[1]), "assets": THEME_ASSETS,
            "themes": [t for t, _ in THEMES]}


# ---------------------------------------------------------------- CAL
NQ = "https://f3352b.feed.invalid/api"


def _cap(s):
    try:
        return float(str(s).replace("$", "").replace(",", "")) if s not in (None, "", "N/A") else 0.0
    except Exception:
        return 0.0


def _cal_day(ds):
    """One weekday's earnings, dividends and splits (12s per request)."""
    day = {}
    ok = False
    try:
        j = _get(f"{NQ}/calendar/earnings?date={ds}", timeout=12)
        rows = ((j.get("data") or {}).get("rows")) or []
        er = [{"s": r.get("symbol"), "n": (r.get("name") or "")[:40], "t": {"time-pre-market": "pre", "time-after-hours": "post"}.get(r.get("time"), ""),
               "cap": _cap(r.get("marketCap")), "eps": r.get("epsForecast") or ""} for r in rows if r.get("symbol")]
        er.sort(key=lambda r: -r["cap"])
        day["e_n"] = len(er)
        day["e"] = er[:40]
        ok = True
    except Exception:
        pass
    try:
        j = _get(f"{NQ}/calendar/dividends?date={ds}", timeout=12)
        rows = (((j.get("data") or {}).get("calendar") or {}).get("rows")) or []
        dv = [{"s": r.get("symbol"), "n": (r.get("companyName") or "")[:40], "amt": r.get("dividend_Rate"), "pay": r.get("payment_Date")} for r in rows if r.get("symbol")]
        day["d_n"] = len(dv)
        day["d"] = dv[:25]
    except Exception:
        pass
    try:
        j = _get(f"{NQ}/calendar/splits?date={ds}", timeout=12)
        rows = ((j.get("data") or {}).get("rows")) or []
        sp = [{"s": r.get("symbol"), "n": (r.get("name") or "")[:40], "r": r.get("ratio"), "eff": r.get("executionDate")} for r in rows if r.get("symbol")]
        sp = [x for x in sp if x["eff"] and _mdy(x["eff"]) == ds]
        if sp:
            day["s"] = sp
    except Exception:
        pass
    return ds, day, ok


# US releases worth a row on the terminal calendar (the source lists every sub-series; keep the market movers)
ECON_KEEP = re.compile(r"(?i)\b(cpi|ppi|pce|gdp|nonfarm|payrolls|unemployment rate|jobless claims|retail sales|ism|s&p global (manufacturing|services) pmi|"
                       r"industrial production|housing starts|existing home sales|new home sales|pending home sales|michigan consumer sentiment|"
                       r"empire state|philadelphia fed manufacturing|durable goods|jolts|fomc|fed chair|interest rate decision|crude oil inventories|"
                       r"consumer confidence|adp)\b")
ECON_HI = re.compile(r"(?i)\b(cpi|pce|gdp|nonfarm|payrolls|fomc|interest rate decision|fed chair|retail sales|ppi)\b")
ECON_DATE_SHIFT = 1  # the source files a day's releases under the following date (checked 2026-12-15: ?date=12-16 returns Tue 12/15)


def _tkey(pt):
    m = re.match(r"(\d+):(\d+) (AM|PM)", pt or "")
    return ((int(m.group(1)) % 12) + (12 if m.group(3) == "PM" else 0)) * 60 + int(m.group(2)) if m else 9999


def econ(start, days=14):
    """US economic releases per weekday from start, times converted ET -> PT. Returns [] when the source gives nothing."""
    out, seen = [], set()
    days_l = [start + timedelta(days=i) for i in range(days) if (start + timedelta(days=i)).weekday() < 5]
    def one(d):
        try:
            j = _get(f"{NQ}/calendar/economicevents?date={(d + timedelta(days=ECON_DATE_SHIFT)).isoformat()}", timeout=12)
            return d, ((j.get("data") or {}).get("rows")) or []
        except Exception:
            return d, None
    from concurrent.futures import ThreadPoolExecutor
    with ThreadPoolExecutor(max_workers=6) as ex:
        res = list(ex.map(one, days_l))
    for d, rows in res:
        for r in rows or []:
            if "united states" not in str(r.get("country") or "").lower():
                continue
            nm = re.sub(r"\s+", " ", str(r.get("eventName") or "")).strip()
            if not nm or not ECON_KEEP.search(nm):
                continue
            base = re.sub(r"(?i)\s*\((mom|yoy|qoq)\)|\s+(mom|yoy|qoq)$", "", nm)
            k = (d.isoformat(), base.lower())
            if k in seen:
                continue
            seen.add(k)
            pt = ""
            m = re.match(r"^(\d{1,2}):(\d{2})$", str(r.get("gmt") or "").strip())
            if m:
                h = (int(m.group(1)) - 3) % 24
                pt = f"{(h % 12) or 12}:{m.group(2)} {'AM' if h < 12 else 'PM'} PT"
            det = []
            for lab, f in (("actual", "actual"), ("consensus", "consensus"), ("prior", "previous")):
                v = re.sub(r"&nbsp;|\s", "", str(r.get(f) or ""))
                if v:
                    det.append(f"{lab} {v}")
            out.append({"date": d.isoformat(), "pt": pt, "name": base, "detail": " · ".join(det), "hi": bool(ECON_HI.search(base))})
    def _key(c):
        m = re.match(r"(\d+):(\d+) (AM|PM)", c["pt"] or "")
        t = ((int(m.group(1)) % 12) + (12 if m.group(3) == "PM" else 0)) * 60 + int(m.group(2)) if m else 9999
        return (c["date"], t)
    return sorted(out, key=_key)


def cal(start, days=42):
    """Earnings, dividends and splits per weekday from start; IPOs for this and next month.
    Days are pulled in parallel inside CAL_BUDGET_S. A slow source returns the days it finished (nearest first) instead of nothing."""
    from concurrent.futures import ThreadPoolExecutor, wait, FIRST_COMPLETED
    out = {"days": {}, "ipos": []}
    deadline = time.time() + CAL_BUDGET_S
    wd = [(start + timedelta(days=i)).isoformat() for i in range(days) if (start + timedelta(days=i)).weekday() < 5]
    ok = 0
    ex = ThreadPoolExecutor(max_workers=8)
    try:
        pend = {ex.submit(_cal_day, ds) for ds in wd}
        while pend and time.time() < deadline:
            done, pend = wait(pend, timeout=max(0.1, deadline - time.time()), return_when=FIRST_COMPLETED)
            for f in done:
                ds, day, good = f.result()
                if day:
                    out["days"][ds] = day
                ok += good
        for mo in {start.strftime("%Y-%m"), (start.replace(day=28) + timedelta(days=5)).strftime("%Y-%m")}:
            if time.time() > deadline:
                break
            try:
                j = _get(f"{NQ}/ipo/calendar?date={mo}", timeout=12)
                data = j.get("data") or {}
                for kind in ("upcoming", "priced"):
                    blk = data.get(kind) or {}
                    rows = (blk.get("upcomingTable") or blk).get("rows") if isinstance(blk, dict) else None
                    for r in rows or []:
                        dt = r.get("expectedPriceDate") or r.get("pricedDate")
                        out["ipos"].append({"s": r.get("proposedTickerSymbol"), "n": (r.get("companyName") or "")[:40], "d": _mdy(dt) if dt else None,
                                            "px": r.get("proposedSharePrice"), "x": r.get("proposedExchange"), "kind": kind})
            except Exception:
                pass
    finally:
        ex.shutdown(wait=False, cancel_futures=True)
    # keep a partial pull only if it reaches at least the current week (the first five weekdays)
    if not ok or not all(ds in out["days"] for ds in wd[:5]):
        return None
    out["days"] = dict(sorted(out["days"].items()))
    out["partial"] = len(out["days"]) < len(wd)
    return out


def _mdy(s):
    try:
        return datetime.strptime(s.strip(), "%m/%d/%Y").date().isoformat()
    except Exception:
        return None
