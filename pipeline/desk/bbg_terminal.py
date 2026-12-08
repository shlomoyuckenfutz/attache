"""Bloomberg By Attaché: monitor quotes, chart series and desk side panels (free delayed data only).

Writes <site>/bloomberg/d/<DIR>/q.json (monitor + panels) and s_<KEY>.json (chart series per symbol).
DIR is derived from the page passcode hash, so the page only learns the path after unlock.
Every quote carries its own as-of (epoch seconds); the page renders PT and labels anything stale with its date.
No vendor, source or handle names are written to the output. Missing values become "awaiting update" on the page.

usage: python3 bbg_terminal.py [SITE_ROOT]
"""
from __future__ import annotations
import json, math, os, re, sys, time, io, csv
from datetime import datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

HERE = Path(__file__).resolve().parent
SITE = Path(sys.argv[1] if len(sys.argv) > 1 else os.environ.get("ORB_SITE", HERE.parents[1]))
OUT = SITE / "bloomberg" / "d" / "8856ac75088608a9"
PT = ZoneInfo("America/Los_Angeles")

# key, feed symbol, display name, group, kind (px|yld), decimals, clock (rth|24h|daily)
SYMS = [
    ("ES", "ES=F", "S&P 500 E-mini", "Indexes & futures", "px", 2, "24h"),
    ("NQ", "NQ=F", "Nasdaq-100 E-mini", "Indexes & futures", "px", 2, "24h"),
    ("RTY", "RTY=F", "Russell 2000 E-mini", "Indexes & futures", "px", 2, "24h"),
    ("YM", "YM=F", "Dow E-mini", "Indexes & futures", "px", 0, "24h"),
    ("SPX", "^GSPC", "S&P 500 index", "Indexes & futures", "px", 2, "rth"),
    ("SPY", "SPY", "S&P 500 ETF", "Indexes & futures", "px", 2, "rth"),
    ("QQQ", "QQQ", "Nasdaq-100 ETF", "Indexes & futures", "px", 2, "rth"),
    ("IWM", "IWM", "Russell 2000 ETF", "Indexes & futures", "px", 2, "rth"),
    ("VIX", "^VIX", "Volatility index 30d", "Volatility", "px", 2, "rth"),
    ("VIX9D", "^VIX9D", "Volatility index 9d", "Volatility", "px", 2, "rth"),
    ("VVIX", "^VVIX", "Vol of volatility", "Volatility", "px", 2, "rth"),
    ("US2Y", None, "2-year yield", "Rates", "yld", 3, "daily"),
    ("US10Y", "^TNX", "10-year yield", "Rates", "yld", 3, "rth"),
    ("US30Y", "^TYX", "30-year yield", "Rates", "yld", 3, "rth"),
    ("DXY", "DX-Y.NYB", "Dollar index", "FX", "px", 3, "24h"),
    ("USDJPY", "JPY=X", "USD/JPY", "FX", "px", 3, "24h"),
    ("WTI", "CL=F", "WTI crude", "Energy & metals", "px", 2, "24h"),
    ("GOLD", "GC=F", "Gold", "Energy & metals", "px", 1, "24h"),
    ("SILVER", "SI=F", "Silver", "Energy & metals", "px", 3, "24h"),
    ("BTC", "BTC-USD", "Bitcoin", "Crypto", "px", 0, "24h"),
]
SECTORS = [("XLK", "Technology"), ("XLC", "Comm. services"), ("XLY", "Discretionary"), ("XLF", "Financials"),
           ("XLV", "Health care"), ("XLI", "Industrials"), ("XLP", "Staples"), ("XLE", "Energy"),
           ("XLB", "Materials"), ("XLU", "Utilities"), ("XLRE", "Real estate")]
for k, n in SECTORS:
    SYMS.append((k, k, n + " sector", "Sectors", "px", 2, "rth"))
INTRADAY = {"ES", "NQ", "RTY", "YM", "SPX", "SPY", "QQQ", "IWM", "VIX", "VIX9D", "VVIX", "US10Y", "US30Y",
            "DXY", "USDJPY", "WTI", "GOLD", "SILVER", "BTC"}
SCRUB = re.compile(r"(?i)yahoo|yfinance|cboe|alpaca|fred\b|iex|free[ _]?feed|free read|paper|\berror\b|orb ?(5|30)\b")


def clean(s):
    if not isinstance(s, str):
        return s
    s = re.sub(r"(?i)\s*·\s*free read", "", s)
    return SCRUB.sub("", s).replace("  ", " ").strip()


def rnd(v, d=4):
    try:
        v = float(v)
    except Exception:
        return None
    return round(v, d) if math.isfinite(v) else None


def jload(*paths):
    for p in paths:
        try:
            return json.loads(Path(p).read_text(encoding="utf-8"))
        except Exception:
            continue
    return None


# ---------------- quotes ----------------
def fetch_feed(sym, intraday):
    import yfinance as yf
    t = yf.Ticker(sym)
    d = t.history(period="2y", interval="1d", auto_adjust=False)
    i = t.history(period="5d", interval="5m", auto_adjust=False) if intraday else None
    daily = []
    for ts, r in d.iterrows():
        o, h, l, c = (rnd(r[x]) for x in ("Open", "High", "Low", "Close"))
        if c is None:
            continue
        daily.append([ts.strftime("%Y-%m-%d"), o or c, h or c, l or c, c])
    intra = []
    if i is not None:
        for ts, r in i.iterrows():
            o, h, l, c = (rnd(r[x]) for x in ("Open", "High", "Low", "Close"))
            if c is None:
                continue
            intra.append([int(ts.timestamp()), o or c, h or c, l or c, c])
    for r in daily:  # partial-session bars can arrive with an open outside high/low
        r[2], r[3] = max(r[1:5]), min(r[1:5])
    return daily, intra, None


def fetch_2y():
    import requests
    start = (datetime.now(PT) - timedelta(days=760)).strftime("%Y-%m-%d")
    r = requests.get(f"https://fred.stlouisfed.org/graph/fredgraph.csv?id=DGS2&cosd={start}", timeout=30)
    rows = []
    for row in csv.reader(io.StringIO(r.text)):
        if len(row) == 2 and re.fullmatch(r"\d{4}-\d{2}-\d{2}", row[0]):
            v = rnd(row[1])
            if v is not None:
                rows.append([row[0], v, v, v, v])
    return rows


def day_epoch(ds, hour=13):
    d = datetime.strptime(ds, "%Y-%m-%d").replace(hour=hour, tzinfo=PT)
    return int(d.timestamp())


def stats(key, kind, daily, intra, prev_hint):
    if not daily:
        return None
    last_c = daily[-1][4]
    last_ts = day_epoch(daily[-1][0])
    if intra:
        last_c, last_ts = intra[-1][4], intra[-1][0]
    last_day = datetime.fromtimestamp(last_ts, PT).date()
    # prior close = the daily close before the latest daily bar (same basis as the Overnight board)
    prev = daily[-2][4] if len(daily) > 1 else None
    closes = [(r[0], r[4]) for r in daily]

    def back(days):
        cut = (last_day - timedelta(days=days)).isoformat()
        c = [v for d, v in closes if d <= cut]
        return c[-1] if c else None

    ytd_base = [v for d, v in closes if d < f"{last_day.year}-01-01"]
    yr = [r for r in daily if r[0] >= (last_day - timedelta(days=365)).isoformat()]

    def chg(base):
        if base in (None, 0) or last_c is None:
            return None
        return rnd((last_c - base) * 100, 1) if kind == "yld" else rnd((last_c / base - 1) * 100, 2)

    lr = []
    for a, b in zip(closes[-21:-1], closes[-20:]):
        if a[1] and b[1] and a[1] > 0 and b[1] > 0:
            lr.append(math.log(b[1] / a[1]))
    vol = None
    if len(lr) >= 10:
        m = sum(lr) / len(lr)
        vol = rnd(math.sqrt(sum((x - m) ** 2 for x in lr) / (len(lr) - 1)) * math.sqrt(252) * 100, 1)
    ma50 = rnd(sum(c for _, c in closes[-50:]) / min(50, len(closes)), 4) if closes else None
    return {"last": rnd(last_c), "prev": rnd(prev), "ts": last_ts,
            "d1": chg(prev), "w1": chg(back(7)), "m3": chg(back(91)), "ytd": chg(ytd_base[-1] if ytd_base else None),
            "hi52": rnd(max(r[2] for r in yr)) if yr else None, "lo52": rnd(min(r[3] for r in yr)) if yr else None,
            "vol": vol, "ma50": ma50}


# ---------------- desk panels from Attaché's own files ----------------
def panels(quotes):
    desk = HERE
    plan = jload(SITE / "daily" / "plan.json", desk / "daily" / "plan.json") or {}
    board = jload(desk / "xnews" / "positioning" / "board.json", SITE / "pipeline" / "inputs" / "positioning" / "board.json") or {}
    gex = jload(desk / "es_levels" / "free_gex" / "latest.json") or {}
    dp = jload(SITE / "data" / "spy_dark_pool.json") or {}
    ond = jload(desk / "es_levels" / "overnight_details.json") or {}

    basis = (board.get("basis") or {})
    es_spx = basis.get("ES_minus_SPX") if isinstance(basis.get("ES_minus_SPX"), (int, float)) else gex.get("spx_basis")
    nq_ndx = basis.get("NQ_minus_NDX") if isinstance(basis.get("NQ_minus_NDX"), (int, float)) else None
    spy_per_es = gex.get("spy_per_es")
    qqq_per_nq = None
    cl = board.get("close") or {}
    if nq_ndx is not None and cl.get("QQQ") and cl.get("NDX"):
        qqq_per_nq = cl["QQQ"] / (cl["NDX"] + nq_ndx)

    def from_es(px, sym):
        if px is None:
            return None
        if sym == "ES":
            return px
        if sym == "SPX" and es_spx is not None:
            return rnd(px - es_spx, 2)
        if sym == "SPY" and spy_per_es:
            return rnd(px * spy_per_es, 2)
        return None

    out = {"basis": {"es_spx": es_spx, "nq_ndx": nq_ndx, "spy_per_es": rnd(spy_per_es, 6)}, "fam": {}}

    # plan
    bias = (plan.get("bias") or {})
    out["plan"] = {"session": plan.get("session") or plan.get("date"), "asof": clean(plan.get("asof_pt")),
                   "bias": clean(bias.get("direction")), "title": clean(plan.get("title")),
                   "headline": clean((plan.get("long_story_short") or {}).get("headline")),
                   "bull": clean((plan.get("path") or {}).get("bull")), "bear": clean((plan.get("path") or {}).get("bear")),
                   "neutral": clean((plan.get("path") or {}).get("neutral"))}
    kl = [l for l in plan.get("key_levels") or [] if isinstance(l.get("price"), (int, float))]

    def role(note):
        n = (note or "").lower()
        return "pivot" if "pivot" in n else "res" if "resistance" in n else "sup" if "support" in n else "ref"

    exps = board.get("expiries") or []
    blv = board.get("levels") or {}
    em = {s: (gex.get("tick") or {}).get(s, {}).get("em") for s in ("SPY", "QQQ", "SPX")}
    wem = {r.get("symbol"): r for r in (board.get("weekly_em") or {}).get("rows") or []}

    rows_dp = [r for r in dp.get("rows") or dp.get("levels") or [] if r.get("status", "current") == "current"]

    for fam in ("ES", "SPX", "SPY", "NQ", "QQQ"):
        f = {"levels": [], "plan": [], "gamma": [], "dp": [], "em": None}
        spot = (quotes.get(fam) or {}).get("last")
        # plan levels (plan is written in ES points)
        if fam in ("ES", "SPX", "SPY"):
            for l in kl:
                px = from_es(float(l["price"]), fam)
                if px is None:
                    continue
                note = clean(re.sub(r"\s*\(SPX [^)]*\)\s*\.?$", "", l.get("note") or ""))
                note = re.sub(r"^ES [\d.,]+\s*", "", note)
                f["plan"].append({"px": px, "es": l["price"], "role": role(l.get("note")), "note": note})
        # gamma
        src = {"ES": "SPX", "NQ": "NDX"}.get(fam, fam)
        add = es_spx if fam == "ES" else nq_ndx if fam == "NQ" else 0
        for ex in exps[:2]:
            r = (blv.get(src) or {}).get(ex)
            if not isinstance(r, dict) or add is None:
                continue
            def cv(v):
                return rnd(v + add, 2) if isinstance(v, (int, float)) else None
            f["gamma"].append({"exp": ex, "regime": r.get("regime"), "net": clean(r.get("net_gex")),
                               "flip": cv(r.get("flip")), "magnet": cv(r.get("magnet")),
                               "put": cv(r.get("put_wall")), "call": cv(r.get("call_wall"))})
        # expected move
        esrc = {"ES": "SPX"}.get(fam, fam)
        e = em.get(esrc)
        if isinstance(e, dict):
            a = es_spx if fam == "ES" else 0
            dd, ww = e.get("day") or {}, e.get("week") or {}
            f["em"] = {"day": {"to": dd.get("to"), "pct": dd.get("pct"), "lo": rnd((dd.get("low") or 0) + a, 2) if dd.get("low") else None,
                               "hi": rnd((dd.get("high") or 0) + a, 2) if dd.get("high") else None},
                       "week": {"to": ww.get("to"), "pct": ww.get("pct"), "lo": rnd((ww.get("low") or 0) + a, 2) if ww.get("low") else None,
                                "hi": rnd((ww.get("high") or 0) + a, 2) if ww.get("high") else None}}
        # dark pool (SPY lines with SPX / ES equivalents)
        if fam in ("SPY", "SPX", "ES"):
            k = {"SPY": "spy", "SPX": "spx", "ES": "es"}[fam]
            for r in rows_dp:
                v = r.get(k)
                if isinstance(v, (int, float)):
                    f["dp"].append({"px": rnd(v, 2), "tier": r.get("tier") or "minor", "spy": r.get("spy"),
                                    "date": r.get("source_date")})
            if spot:
                f["dp"].sort(key=lambda x: abs(x["px"] - spot))
                f["dp"] = sorted(f["dp"][:12], key=lambda x: -x["px"])
        out["fam"][fam] = f
    out["gamma_asof"] = clean(board.get("asof_label")) or None
    out["em_asof"] = clean(gex.get("as_of_pt"))
    out["dp_asof"] = clean(dp.get("spot_asof") or dp.get("updated"))
    out["dp_spot"] = dp.get("spot")

    # calendar: board events + auctions + expiries
    cal = []
    for c in board.get("calendar") or []:
        cal.append({"date": c.get("date"), "pt": clean(c.get("pt")), "name": clean(c.get("name")), "detail": clean(c.get("detail")),
                    "hi": bool(re.search(r"(?i)fomc|cpi|payroll|pce|gdp", c.get("name") or ""))})
    c2 = (ond.get("cal") or {})
    for a in c2.get("auctions") or []:
        m = re.match(r"\w+ (\d{2})/(\d{2})", a.get("date") or "")
        if m and a.get("time_pt") not in (None, "—"):
            yr = datetime.now(PT).year
            cal.append({"date": f"{yr}-{m.group(1)}-{m.group(2)}", "pt": f"{a['time_pt']} PT", "name": f"{a.get('term')} {a.get('type','').lower()} auction", "detail": "", "hi": False})
    for x in c2.get("expiries") or []:
        m = re.match(r"\w+ (\d{2})/(\d{2})", x.get("date") or "")
        if m:
            yr = datetime.now(PT).year + (1 if int(m.group(1)) < datetime.now(PT).month else 0)
            cal.append({"date": f"{yr}-{m.group(1)}-{m.group(2)}", "pt": "", "name": clean(x.get("what")), "detail": "", "hi": False})
    seen, cal2 = set(), []
    for c in sorted(cal, key=lambda c: (c["date"] or "", c["pt"] or "")):
        k = (c["date"], c["name"])
        if k not in seen and c["date"]:
            seen.add(k); cal2.append(c)
    out["cal"] = cal2[:14]
    out["cal_asof"] = clean(board.get("asof_label"))
    return out


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    gen = int(time.time())
    quotes, meta = {}, []
    for key, sym, name, group, kind, dec, clock in SYMS:
        daily, intra, prev = [], [], None
        try:
            if key == "US2Y":
                daily = fetch_2y()
            else:
                daily, intra, prev = fetch_feed(sym, key in INTRADAY)
        except Exception as e:  # keep going; the page shows "awaiting update"
            print(f"WARN {key}: {type(e).__name__}", file=sys.stderr)
        if key == "US2Y" and daily:
            # same-day official 2Y read from the overnight board, when newer than the history file
            od = jload(HERE / "es_levels" / "overnight_details.json") or {}
            y = (od.get("yields") or {}).get("2Y") or {}
            m = re.match(r"(\d{2})/(\d{2}) D", str(y.get("asof") or ""))
            if m and isinstance(y.get("last"), (int, float)):
                ds = f"{datetime.now(PT).year}-{m.group(1)}-{m.group(2)}"
                if ds > daily[-1][0] and ds <= datetime.now(PT).strftime("%Y-%m-%d"):
                    v = y["last"]; daily.append([ds, v, v, v, v])
        st = stats(key, kind, daily, intra, prev) if daily else None
        meta.append({"k": key, "n": name, "g": group, "kind": kind, "dec": dec, "clock": clock})
        if st:
            quotes[key] = st
        # chart series: daily (13 months + 50 for the average) and 5-minute bars (5 sessions)
        series = {"k": key, "d": daily[-330:], "i": intra}
        (OUT / f"s_{key}.json").write_text(json.dumps(series, separators=(",", ":")), encoding="utf-8")
        time.sleep(0.15)

    # stale flag: more than 30h behind the freshest bar on the same clock, or older than 4 days
    fresh = {}
    for m in meta:
        q = quotes.get(m["k"])
        if q:
            fresh[m["clock"]] = max(fresh.get(m["clock"], 0), q["ts"])
    for m in meta:
        q = quotes.get(m["k"])
        if not q:
            continue
        ref = fresh.get(m["clock"], q["ts"]) if m["clock"] != "daily" else max(fresh.values())
        q["stale"] = bool(ref - q["ts"] > 30 * 3600 or gen - q["ts"] > 4 * 86400)

    doc = {"gen": gen, "meta": meta, "q": quotes, "p": panels(quotes)}
    txt = json.dumps(doc, separators=(",", ":"), ensure_ascii=False)
    bad = SCRUB.search(txt)
    if bad:
        raise SystemExit(f"blocked word in output: {bad.group(0)!r}")
    (OUT / "q.json").write_text(txt, encoding="utf-8")
    print(f"bbg_terminal: {len(quotes)}/{len(meta)} quotes -> {OUT.relative_to(SITE)}")


if __name__ == "__main__":
    main()
