"""Attaché Terminal: monitor quotes, chart series, desk side panels and view data (free delayed data only).

Writes <site>/terminal/d/<DIR>/q.json (monitor + panels), s_<KEY>.json (chart series per symbol) and
v_<view>.json for the BRDTH, SENT, GRPS, SEAS, MACRO, CREDIT, FUT and GLOBAL views.
DIR is derived from the page passcode hash, so the page only learns the path after unlock.
Every quote carries its own as-of (epoch seconds); the page renders PT and labels anything stale with its date.
No vendor, source or handle names are written to the output. Missing values become "awaiting update" on the page.

Refresh tiers (state in <DIR>/t.json):
  every run          quotes, 5-minute bars, monitor, desk panels, world sessions
  daily after close  breadth, sentiment, groups, seasonality, credit, curves (first run after 1:15 PM PT each day,
                     or when a file is missing)
  on release         weekly positioning report and official macro releases: checked when the last check is older than
                     6 hours; files rewrite only with newer data
A failed fetch never blanks a panel: the last good file stays in place with its own as-of.

usage: python3 terminal_build.py [SITE_ROOT]
"""
from __future__ import annotations
import json, math, os, re, sys, time, io, csv
from datetime import datetime, timedelta, timezone, date
from pathlib import Path
from zoneinfo import ZoneInfo

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
SITE = Path(sys.argv[1] if len(sys.argv) > 1 else os.environ.get("ORB_SITE", HERE.parents[1]))
OUT = SITE / "terminal" / "d" / "2fc7a03231e3b043"
PT = ZoneInfo("America/Los_Angeles")

from terminal_universe import CATALOG, SECTORS, INDUSTRY, MEGA, WORLD, INTRADAY, GROUP_ORDER  # noqa: E402
import terminal_calc as C  # noqa: E402

SYMS = CATALOG

import name_guard as NG  # private vendor list
import live_conv  # noqa: E402  one SPY/SPX/ES converter for every page
import futures_fallback as ff  # noqa: E402
SCRUB = re.compile(r"(?i)" + NG.extra("terminal_scrub") + r"|fred\b|\biex\b|free[ _]?feed|free read|paper|\berror\b|orb ?(5|30)\b")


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
    import qlib as yf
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
    r = requests.get(f"https://2ab1aa.feed.invalid/graph/fredgraph.csv?id=DGS2&cosd={start}", timeout=30)
    rows = []
    for row in csv.reader(io.StringIO(r.text)):
        if len(row) == 2 and re.fullmatch(r"\d{4}-\d{2}-\d{2}", row[0]):
            v = rnd(row[1])
            if v is not None:
                rows.append([row[0], v, v, v, v])
    return rows


def day_epoch(ds, hour=13):
    d = datetime.strptime(ds, "%Y-%m-%d").replace(hour=hour, tzinfo=PT)
    return min(int(d.timestamp()), int(time.time()))  # a session still trading abroad is stamped "now", never in the future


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
    LC = live_conv.load(save=False)  # same live basis / ratio as the Command Center
    es_spx = LC["es_minus_spx"]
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
        if sym == "SPX":
            return rnd(live_conv.spx_of_es(px, LC), 2)
        if sym == "SPY":
            return rnd(live_conv.spy_of_es(px, LC), 2)
        return None

    out = {"basis": {"es_spx": es_spx, "nq_ndx": nq_ndx, "spy_per_es": rnd(spy_per_es, 6), "spx_per_spy": LC["spx_per_spy"]}, "fam": {}}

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
                if re.match(r"^(SPX|SPY|QQQ|NQ|VIX)\b", str(l.get("note") or "")):
                    continue  # the plan also carries SPX / SPY / QQQ / NQ / VIX rows in their own units; only ES-point rows convert here
                px = from_es(float(l["price"]), fam)
                if px is None:
                    continue
                note = clean(re.sub(r"\s*\(SPX [^)]*\)\s*\.?$", "", l.get("note") or ""))
                note = re.sub(r"^ES [\d.,]+\s*", "", note)
                f["plan"].append({"px": px, "es": l["price"], "role": role(l.get("note")), "note": note, **({"major": False} if l.get("major") is False else {})})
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


# ---------------------------------------------------------------- feeds (batched)
def _frame_rows(df, intraday):
    out = []
    if df is None or not len(df):
        return out
    for ts, r in df.iterrows():
        o, h, l, c = (rnd(r.get(x)) for x in ("Open", "High", "Low", "Close"))
        if c is None:
            continue
        v = r.get("Volume")
        v = int(v) if v is not None and v == v else 0
        if intraday:
            out.append([int(ts.timestamp()), o or c, h or c, l or c, c])
        else:
            out.append([ts.strftime("%Y-%m-%d"), o or c, h or c, l or c, c, v])
    if not intraday:
        for r in out:
            r[2], r[3] = max(r[1:5]), min(r[1:5])
    return out


def batch(symbols, period, interval):
    import warnings
    warnings.filterwarnings("ignore")
    import qlib as yf
    res = {}
    syms = [s for s in dict.fromkeys(symbols) if s]
    for i in range(0, len(syms), 60):
        chunk = syms[i:i + 60]
        try:
            df = yf.download(chunk, period=period, interval=interval, auto_adjust=False, progress=False,
                             group_by="ticker", threads=True)
        except Exception as e:
            print(f"WARN batch {interval}: {type(e).__name__}", file=sys.stderr)
            continue
        for s in chunk:
            try:
                sub = df[s].dropna(how="all")
            except Exception:
                continue
            rows = _frame_rows(sub, interval != "1d")
            if rows:
                res[s] = rows
    # batches sometimes drop symbols silently: retry the missing ones once in small chunks
    missing = [s for s in syms if s not in res]
    for i in range(0, len(missing), 12):
        chunk = missing[i:i + 12]
        try:
            df = yf.download(chunk, period=period, interval=interval, auto_adjust=False, progress=False,
                             group_by="ticker", threads=False)
        except Exception:
            continue
        for s in chunk:
            try:
                sub = df[s].dropna(how="all")
            except Exception:
                continue
            rows = _frame_rows(sub, interval != "1d")
            if rows:
                res[s] = rows
    return res


# ---------------------------------------------------------------- tier state + last-good helpers
def tload(name):
    return jload(OUT / name)


def twrite(name, doc):
    txt = json.dumps(doc, separators=(",", ":"), ensure_ascii=False)
    bad = SCRUB.search(txt)
    if bad:
        print(f"WARN {name}: blocked word {bad.group(0)!r}; kept last good file", file=sys.stderr)
        return False
    (OUT / name).write_text(txt, encoding="utf-8")
    return True


def due_daily(state, key, now):
    """First run after 1:15 PM PT each weekday (or any time the file is missing / older than 30 h)."""
    last = state.get(key, 0)
    if not (OUT / f"v_{key}.json").exists() or time.time() - last > 30 * 3600:
        return True
    ld = datetime.fromtimestamp(last, PT)
    after_close = now.hour * 60 + now.minute >= 13 * 60 + 15
    return after_close and (ld.date() < now.date() or ld.hour * 60 + ld.minute < 13 * 60 + 15)


def due_release(state, key, hours=6):
    return not (OUT / f"v_{key}.json").exists() or time.time() - state.get(key, 0) > hours * 3600


# ---------------------------------------------------------------- world sessions
def session_status(tz, o, c, now_utc):
    z = ZoneInfo(tz)
    loc = now_utc.astimezone(z)
    oh, om = map(int, o.split(":")); ch, cm = map(int, c.split(":"))
    op = loc.replace(hour=oh, minute=om, second=0, microsecond=0)
    cl = loc.replace(hour=ch, minute=cm, second=0, microsecond=0)
    is_open = loc.weekday() < 5 and op <= loc < cl
    return {"open": is_open, "o_pt": op.astimezone(PT).strftime("%-I:%M %p"), "c_pt": cl.astimezone(PT).strftime("%-I:%M %p"),
            "o_utc": int(op.timestamp()), "c_utc": int(cl.timestamp())}


# ---------------------------------------------------------------- ideas (Attaché's own plan, levels, gamma, dark pool)
def ideas(P, quotes):
    plan = P.get("plan") or {}
    fam = P.get("fam") or {}
    es = fam.get("ES") or {}
    out = []
    spot = (quotes.get("ES") or {}).get("last")
    lv = es.get("plan") or []
    piv = next((l for l in lv if l["role"] == "pivot"), None)
    above = sorted([l for l in lv if spot and l["px"] > spot and l is not piv and l["role"] == "res"], key=lambda l: l["px"])
    below = sorted([l for l in lv if spot and l["px"] < spot and l is not piv and l["role"] == "sup"], key=lambda l: -l["px"])
    g = (es.get("gamma") or [None])[0] or {}
    dps = [d for d in es.get("dp") or [] if d.get("tier") == "major"]

    def confl(px, tol=4.0):
        tags = []
        for k, lab in (("call", "call wall"), ("put", "put wall"), ("flip", "gamma flip"), ("magnet", "gamma magnet")):
            v = g.get(k)
            if isinstance(v, (int, float)) and abs(v - px) <= tol:
                tags.append(lab)
        for d in dps:
            if abs(d["px"] - px) <= tol:
                tags.append(f"dark pool {d['px']:.0f}")
                break
        e = (es.get("em") or {}).get("day") or {}
        for k, lab in (("hi", "expected-move high"), ("lo", "expected-move low")):
            v = e.get(k)
            if isinstance(v, (int, float)) and abs(v - px) <= tol:
                tags.append(lab)
        return tags

    asof = plan.get("asof")
    sess = plan.get("session")
    if plan.get("bull"):
        trig = above[0] if above else None
        out.append({"side": "long", "sym": "ES", "title": "Bull path", "trigger": trig["px"] if trig else None,
                    "trigger_note": trig["note"] if trig else None, "inval": piv["px"] if piv else None,
                    "targets": [l["px"] for l in above[1:4]], "text": plan.get("bull"), "asof": asof, "session": sess,
                    "confl": confl(trig["px"]) if trig else []})
    if plan.get("bear"):
        trig = piv or (below[0] if below else None)
        out.append({"side": "short", "sym": "ES", "title": "Bear path", "trigger": trig["px"] if trig else None,
                    "trigger_note": trig["note"] if trig else None, "inval": above[0]["px"] if above else None,
                    "targets": [l["px"] for l in below[:3]], "text": plan.get("bear"), "asof": asof, "session": sess,
                    "confl": confl(trig["px"]) if trig else []})
    if plan.get("neutral"):
        out.append({"side": "neutral", "sym": "ES", "title": "Two-way / neutral", "trigger": piv["px"] if piv else None,
                    "trigger_note": piv["note"] if piv else None, "inval": None, "targets": [], "text": plan.get("neutral"),
                    "asof": asof, "session": sess, "confl": confl(piv["px"]) if piv else []})
    # level-confluence cards: every plan level with at least one gamma / dark pool / expected-move match
    conf = []
    for l in lv:
        t = confl(l["px"])
        if t:
            conf.append({"px": l["px"], "role": l["role"], "note": l["note"], "tags": t,
                         "dist": rnd(l["px"] - spot, 2) if spot else None})
    return {"cards": out, "confluence": sorted(conf, key=lambda c: abs(c["dist"] or 1e9))[:10], "asof": asof, "session": sess,
            "bias": plan.get("bias"), "headline": plan.get("headline")}


# ---------------------------------------------------------------- main
LIVE_A, LIVE_B = "<!--terminal-live-->", "<!--/terminal-live-->"


def quote_labels(html):
    """Migrate the retained Terminal template to freshness-driven labels. Idempotent."""
    if "function stampOf(keys)" not in html:
        return html
    helper = r"""function freshLabel(k,q,older){
  if(!q||!q.ts)return "awaiting update";
  const text=older?String(older).replace(/<[^>]*>/g,""):"as of "+pt(q.ts);
  const ks=(k==="ES"||k==="NQ")?k:"";
  return '<span data-fl="'+ks+'" data-fl-kind="chart" data-fl-base="'+esc(text)+'" style="color:#8a93a6;font-weight:400;letter-spacing:normal">'+esc(text)+"</span>";
}
function mutedStamp(text){return '<span data-fl="" style="color:#8a93a6;font-weight:400;letter-spacing:normal">'+esc(text)+"</span>"}
function stampOf(keys){
  const ks=[...new Set(keys)].filter(k=>Q.q[k]&&Q.q[k].ts);
  if(!ks.length)return "awaiting update";
  const text="Quotes as of "+pt(Math.max(...ks.map(k=>Q.q[k].ts)));
  const live=ks.filter(k=>k==="ES"||k==="NQ"),times={};
  live.forEach(k=>{times[k]=Q.q[k].ts});
  const other=ks.filter(k=>!live.includes(k));
  if(other.length)times._other=Math.max(...other.map(k=>Q.q[k].ts));
  return '<span data-fl="'+live.join(",")+'" data-fl-kind="group" data-fl-base="'+esc(text)+'" data-fl-times="'+esc(JSON.stringify(times))+'" style="color:#8a93a6;font-weight:400;letter-spacing:normal">'+esc(text)+"</span>";
}
"""
    lines = html.splitlines(keepends=True)
    for i, line in enumerate(lines):
        if line.startswith("function stampOf(keys)") and " · delayed" in line:
            lines[i] = helper
            continue
        for m in list(re.finditer(r'"As of "\+pt\((q|q0|Q\.q\[k\])\.ts\)\+" · delayed"', line))[::-1]:
            obj = m.group(1)
            prefix = line[:m.start()]
            conds = {
                "q": [r"isStale\(q\)\?", r"\bstale\?", r"\bold\?"],
                "q0": [r"isStale\(q0\)\?"],
                "Q.q[k]": [r"isStale\(Q\.q\[k\]\)\?"],
            }[obj]
            starts = [x for pat in conds for x in re.finditer(pat, prefix)]
            if not starts:
                raise ValueError("Terminal quote label has no condition")
            start = max(starts, key=lambda x: x.start())
            old = prefix[start.end():]
            if not old.endswith(":"):
                raise ValueError("Unexpected Terminal quote label")
            old = old[:-1]
            key = "SEL" if '$("#chst").innerHTML' in line else "k"
            old_plain = old
            replacement = f"freshLabel({key},{obj},{start.group(0)}({old_plain}):null)"
            line = line[:start.start()] + replacement + line[m.end():]
        lines[i] = line
    html = "".join(lines)
    html = html.replace('$("#wmst").textContent=stampOf(', '$("#wmst").innerHTML=stampOf(')
    html = html.replace('?"As of "+genPT(gen)+" · delayed"', '?mutedStamp("as of "+genPT(gen))')
    html = html.replace('"Session so far · as of "+genPT(D.gen)+" · delayed"', 'mutedStamp("Session so far · as of "+genPT(D.gen))')
    html = html.replace('<div class="ft">Delayed quotes. Every panel', '<div class="ft">Every panel')
    html = html.replace("Fewer than two listed months have a delayed price for this contract.",
                        "Fewer than two listed months have a price for this contract.")
    return html


def inject_live():
    """Inline terminal_live.js (live tick client) into terminal/index.html between markers. Idempotent:
    replaces the previous block, otherwise inserts before the closing body tag. Also migrates the retained quote labels."""
    page, src = SITE / "terminal" / "index.html", HERE / "terminal_live.js"
    basis_src = HERE / "indicative_basis.js"
    if not page.exists() or not src.exists():
        return
    try:
        html, js = page.read_text(encoding="utf-8"), src.read_text(encoding="utf-8").strip()
        basis_js = basis_src.read_text(encoding="utf-8").strip() if basis_src.exists() else ""
        rt_js = ""
        for _n in ("futures_rt.js", "futures_rt_pages.js", "rt_site.js"):  # shared real-time quotes (frontend only)
            _f = HERE / _n
            if _f.exists():
                rt_js += "<script>\n" + _f.read_text(encoding="utf-8").strip() + "\n</script>\n"
    except Exception as e:
        print(f"WARN terminal_live: {type(e).__name__}", file=sys.stderr); return
    if "attache-lock" in html[:200]:
        print("WARN terminal_live: page is locked; skipped", file=sys.stderr); return
    try:
        html = quote_labels(html)
    except Exception as e:
        print(f"WARN terminal quote labels: {type(e).__name__}", file=sys.stderr)
    block = LIVE_A + ("<script>\n" + basis_js + "\n</script>\n" if basis_js else "") + "<script>\n" + js + "\n</script>\n" + rt_js + LIVE_B
    if LIVE_A in html and LIVE_B in html:
        a, b = html.index(LIVE_A), html.index(LIVE_B) + len(LIVE_B)
        out = html[:a] + block + html[b:]
    elif "</body></html>" in html:
        out = html.replace("</body></html>", block + "\n</body></html>", 1)
    else:
        print("WARN terminal_live: no insertion point", file=sys.stderr); return
    if out != html:
        page.write_text(out, encoding="utf-8")
        print("terminal_live: injected into terminal/index.html")


def main():
    inject_live()
    OUT.mkdir(parents=True, exist_ok=True)
    gen = int(time.time())
    now = datetime.now(PT)
    state = tload("t.json") or {}
    old_q = tload("q.json") or {}
    old_quotes = old_q.get("q") or {}

    feed_of = {k: s for k, s, *_ in SYMS if s}
    daily_raw = batch(list(feed_of.values()), "2y", "1d")
    intra_raw = batch([feed_of[k] for k in INTRADAY if k in feed_of], "5d", "5m")
    for _fsym in ("ES=F", "NQ=F"):
        _cur = intra_raw.get(_fsym) or []
        if not _cur or ff.is_futures_stale(_cur[-1][0], now_sec=gen):
            _alt = ff.fetch_5m_bars_sec(_fsym, now_ms=gen * 1000)
            if _alt and (not _cur or _alt[-1][0] > _cur[-1][0]):
                intra_raw[_fsym] = _alt

    H = {}  # key -> [(date, close, volume)]
    quotes, meta, dropped = {}, [], []
    for key, sym, name, group, kind, dec, clock in SYMS:
        daily = intra = None
        if key == "US2Y":
            try:
                daily = fetch_2y()
            except Exception:
                daily = None
            if daily:
                od = jload(HERE / "es_levels" / "overnight_details.json") or {}
                y = (od.get("yields") or {}).get("2Y") or {}
                m = re.match(r"(\d{2})/(\d{2}) D", str(y.get("asof") or ""))
                if m and isinstance(y.get("last"), (int, float)):
                    ds = f"{now.year}-{m.group(1)}-{m.group(2)}"
                    if ds > daily[-1][0] and ds <= now.strftime("%Y-%m-%d"):
                        v = y["last"]; daily.append([ds, v, v, v, v])
                daily = [r + [0] for r in daily]
        else:
            daily = daily_raw.get(sym)
            intra = intra_raw.get(sym) if key in INTRADAY else None
        sfile = OUT / f"s_{key}.json"
        if daily:
            # the feed sometimes withholds the latest close after publishing it: keep newer rows we already had
            prevs = jload(sfile) or {}
            newer = [r for r in (prevs.get("d") or []) if r[0] > daily[-1][0]]
            if newer:
                daily = daily + [list(r[:5]) + [0] for r in newer]
            series = {"k": key, "d": [r[:5] for r in daily[-520:]], "i": intra or []}
            sfile.write_text(json.dumps(series, separators=(",", ":")), encoding="utf-8")
        else:
            prev = jload(sfile)  # last good
            if prev and prev.get("d"):
                daily = [r + [0] for r in prev["d"]]
                intra = prev.get("i") or []
        if not daily:
            if key in old_quotes:
                quotes[key] = old_quotes[key]
                meta.append({"k": key, "n": name, "g": group, "kind": kind, "dec": dec, "clock": clock})
            else:
                dropped.append(key)
            continue
        H[key] = [(r[0], r[4], r[5] if len(r) > 5 else 0) for r in daily]
        st = stats(key, kind, [r[:5] for r in daily], intra, None)
        if st:
            quotes[key] = st
            meta.append({"k": key, "n": name, "g": group, "kind": kind, "dec": dec, "clock": clock})
        else:
            dropped.append(key)

    fresh = {}
    for m in meta:
        q = quotes.get(m["k"])
        if q:
            fresh[m["clock"]] = max(fresh.get(m["clock"], 0), q["ts"])
    fut_keys = {k for k, sym, *_ in SYMS if sym and sym.endswith("=F")}
    for m in meta:
        q = quotes.get(m["k"])
        if not q:
            continue
        if m["k"] in fut_keys:
            q["stale"] = ff.is_futures_stale(q["ts"], now_sec=gen)
            continue
        ref = fresh.get(m["clock"], q["ts"]) if m["clock"] not in ("daily", "world") else q["ts"]
        lim = 4 * 86400 if m["clock"] == "world" else 30 * 3600
        q["stale"] = bool(ref - q["ts"] > lim or gen - q["ts"] > 4 * 86400)
    order = {g: i for i, g in enumerate(GROUP_ORDER)}
    meta.sort(key=lambda m: order.get(m["g"], 99))

    P = panels(quotes)
    now_utc = datetime.now(timezone.utc)
    world = []
    for k, s, n, reg, tz, o, c in WORLD:
        q = quotes.get(k)
        if not q:
            continue
        world.append({"k": k, "n": n, "reg": reg, "tz": tz, "o": o, "c": c})
    doc = {"gen": gen, "meta": meta, "q": quotes, "p": P, "world": world, "ideas": ideas(P, quotes),
           "tiers": {}}
    built = []

    # ---- daily after the close: breadth, sentiment, groups, seasonality
    if due_daily(state, "brd", now):
        try:
            mega = batch(MEGA, "2y", "1d")
            HB = dict(H)
            for s, rows in mega.items():
                HB[s] = [(r[0], r[4], r[5]) for r in rows]
            brd = C.breadth(HB, MEGA, SECTORS)
            if brd and twrite("v_brd.json", {"gen": gen, **brd}):
                state["brd"] = gen; built.append("brd")
            snt = C.sentiment(H, brd)
            if snt.get("components") and twrite("v_sent.json", {"gen": gen, **snt}):
                state["sent"] = gen; built.append("sent")
        except Exception as e:
            print(f"WARN breadth: {type(e).__name__}: {e}", file=sys.stderr)
    if due_daily(state, "grp", now):
        try:
            g = C.groups(H, SECTORS, INDUSTRY)
            if g["rows"] and twrite("v_grp.json", {"gen": gen, **g}):
                state["grp"] = gen; built.append("grp")
        except Exception as e:
            print(f"WARN groups: {type(e).__name__}", file=sys.stderr)
    if due_daily(state, "seas", now):
        try:
            keys = ["SPX", "NDX", "DJI", "RUT", "SPY", "QQQ", "IWM", "ES", "NQ", "YM", "RTY", "GOLD", "SILVER", "COPPER", "WTI",
                    "BRENT", "NG", "CORN", "WHEAT", "SOY", "COFFEE", "SUGAR", "COCOA", "CATTLE", "HOGS", "DXY", "EURUSD", "USDJPY",
                    "US10Y", "ZN", "ZB", "BTC", "VIX", "TLT", "HYG"] + [k for k, _ in SECTORS] + [k for k, _ in INDUSTRY]
            long = batch([feed_of[k] for k in keys if k in feed_of], "20y", "1d")
            HL = {k: [(r[0], r[4], r[5]) for r in long.get(feed_of[k], [])] for k in keys if k in feed_of}
            s = C.seasonality(HL, keys)
            if s and twrite("v_seas.json", {"gen": gen, "k": s}):
                state["seas"] = gen; built.append("seas")
        except Exception as e:
            print(f"WARN seasonality: {type(e).__name__}", file=sys.stderr)

    # ---- official series: curves + credit (daily) and macro releases (on release)
    if due_release(state, "mac") or due_daily(state, "cr", now):
        try:
            start = (now - timedelta(days=365 * 6)).strftime("%Y-%m-%d")
            F = {}
            for sid in ("DGS3MO", "DGS2", "DGS5", "DGS10", "DGS30", "BAMLH0A0HYM2", "BAMLC0A0CM", "CPIAUCSL", "PCEPILFE",
                        "PAYEMS", "UNRATE", "DFF"):
                try:
                    F[sid] = C.fred(sid, start)
                except Exception:
                    F[sid] = []
                time.sleep(0.2)
            mac = C.macro(H, F)
            mac["cal"] = P.get("cal")
            if mac.get("curves") and twrite("v_mac.json", {"gen": gen, **mac}):
                state["mac"] = gen; built.append("mac")
            cr = C.credit(H, F)
            if (cr.get("hy") or cr.get("etfs")) and twrite("v_cr.json", {"gen": gen, **cr}):
                state["cr"] = gen; built.append("cr")
        except Exception as e:
            print(f"WARN macro/credit: {type(e).__name__}", file=sys.stderr)

    # ---- futures: term structure (daily) + positioning (on release)
    if due_daily(state, "fut", now) or due_release(state, "fut", 6):
        try:
            prev = tload("v_fut.json") or {}
            curves = C.fetch_curves(now.date(), prev.get("curves")) or prev.get("curves") or {}
            cot = prev.get("cot") or {}
            last_cot = max([v.get("asof") or "" for v in cot.values()] or [""])
            if not cot or time.time() - state.get("cot", 0) > 6 * 3600:
                fresh_cot = C.cot_history([now.year - 2, now.year - 1, now.year])
                if fresh_cot and max(v.get("asof") or "" for v in fresh_cot.values()) >= last_cot:
                    cot = fresh_cot
                state["cot"] = gen
            specs = {k: dict(zip(("tick", "tickv", "size", "unit", "hours", "exch"), v)) for k, v in C.SPECS.items()}
            past = dict(prev.get("past") or {})
            for root, cv in (curves or {}).items():
                if not cv:
                    continue
                d0 = max(c.get("d") or "" for c in cv)
                snaps = [x for x in (past.get(root) or []) if x.get("d") != d0]
                snaps.append({"d": d0, "c": [[c["m"], c["px"]] for c in cv]})
                past[root] = sorted(snaps, key=lambda x: x["d"])[-30:]
            if (curves or cot) and twrite("v_fut.json", {"gen": gen, "curves": curves, "cot": cot, "specs": specs, "past": past}):
                state["fut"] = gen; built.append("fut")
        except Exception as e:
            print(f"WARN futures: {type(e).__name__}", file=sys.stderr)

    # ---- extra symbols for the views (hidden from the monitor, searchable): quotes about hourly
    try:
        import terminal_extra as X
        EX = X.load_extras([k for k, *_ in SYMS])
        xold = tload("x.json") or {}
        xq = dict(xold.get("q") or {})
        fetched = False
        if EX and (time.time() - state.get("xq", 0) > 50 * 60 or not xold.get("q")):
            raw = batch([sx for _, sx, *_ in EX], "2y", "1d")
            fetched = bool(raw)
            for k, sx, n, g, dec in EX:
                daily = raw.get(sx)
                sfile = OUT / f"s_{k}.json"
                prevs = jload(sfile) or {}
                if daily:
                    newer = [r for r in (prevs.get("d") or []) if r[0] > daily[-1][0]]
                    if newer:
                        daily = daily + [list(r[:5]) + [0] for r in newer]
                    pd_ = prevs.get("d") or []
                    stale_file = not pd_ or pd_[-1][0] != daily[-1][0] or (pd_[-1][4] != daily[-1][4] and time.time() - sfile.stat().st_mtime > 3 * 3600)
                    if stale_file:
                        sfile.write_text(json.dumps({"k": k, "d": [r[:5] for r in daily[-520:]], "i": []}, separators=(",", ":")), encoding="utf-8")
                    st = stats(k, "px", [r[:5] for r in daily], None, None)
                    if st:
                        xq[k] = st
                if k not in H:
                    rows = daily or [list(r) + [0] for r in (prevs.get("d") or [])]
                    if rows:
                        H[k] = [(r[0], r[4], r[5] if len(r) > 5 else 0) for r in rows]
            if fetched:
                state["xq"] = gen
        else:
            for k, *_ in EX:
                if k not in H:
                    prevs = jload(OUT / f"s_{k}.json") or {}
                    if prevs.get("d"):
                        H[k] = [(r[0], r[4], 0) for r in prevs["d"]]
        keys = {k for k, *_ in EX}
        xq = {k: v for k, v in xq.items() if k in keys}
        fresh_x = max([v["ts"] for v in xq.values()] or [0])
        for v in xq.values():
            v["stale"] = bool(fresh_x - v["ts"] > 30 * 3600 or gen - v["ts"] > 4 * 86400)
        xmeta = [{"k": k, "n": n, "g": g, "kind": "px", "dec": dec, "clock": "daily", "x": 1} for k, sx, n, g, dec in EX if k in xq]
        if xq:
            twrite("x.json", {"gen": gen, "meta": xmeta, "q": xq})
        # VOL / CORR / CRYPTO view files after the close
        if due_daily(state, "vol", now):
            longs = batch(["^VIX", "^GSPC", "BTC-USD"], "max", "1d")
            vm = [(r[0], r[4]) for r in longs.get("^VIX", [])]
            sm = [(r[0], r[4]) for r in longs.get("^GSPC", [])]
            bm = [(r[0], r[4]) for r in longs.get("BTC-USD", [])]
            v = X.vol(H, vm, sm)
            if v.get("rows") and twrite("v_vol.json", {"gen": gen, **v}):
                state["vol"] = gen; built.append("vol")
            c = X.corr(H)
            if c.get("presets") and twrite("v_corr.json", {"gen": gen, **c}):
                state["corr"] = gen; built.append("corr")
        # CRYPTO trades around the clock: rebuild its view file on every run, so its as-of is this run
        ck = [row[0] for row in SYMS if row[3] == "Crypto"] + [k for k, sx, n, g, dec in EX if g.startswith("Crypto")]
        bmc = [(r[0], r[4]) for r in batch(["BTC-USD"], "max", "1d").get("BTC-USD", [])]
        cy = X.crypto(bmc, H, ck)
        if "btc" not in cy:
            prev_cy = jload(OUT / "v_cry.json") or {}
            if prev_cy.get("btc"):
                cy["btc"] = prev_cy["btc"]
        try:  # BTC weekly broadening-formation chart data for the Terminal CRYPTO tab (Everett 12/16). Data only:
            # the page draws it lazily, the first time the CRYPTO tab is opened.
            import btc_chart as BC
            import manual_levels as ML
            bars = [b[:5] for b in BC.load_bars() if b[0] >= BC.START]
            form = BC.load_formation()
            if bars and form:
                bq = ML.board_quote("BTC")
                stored = BC.load_bars()
                cy["btc_chart"] = {
                    "bars": bars,
                    "form": {k: form.get(k) for k in ("upper", "lower", "set", "label")},
                    "levels": [{"p": r["price"], "t": r.get("tag") or ""} for r in ML.standing("BTC")],
                    "spot": bq["last"] if bq else None,
                    "bars_asof": (json.loads(BC.BARS.read_text(encoding="utf-8")) or {}).get("asof"),
                    "through": stored[-1][0] if stored else bars[-1][0],
                }
            else:
                prev_c = (jload(OUT / "v_cry.json") or {}).get("btc_chart")
                if prev_c:
                    cy["btc_chart"] = prev_c
        except Exception as e:
            print(f"WARN btc chart data: {type(e).__name__}: {e}", file=sys.stderr)
            prev_c = (jload(OUT / "v_cry.json") or {}).get("btc_chart")
            if prev_c:
                cy["btc_chart"] = prev_c
        try:  # extra CRYPTO panels (12/16): sentiment, dominance and ETH/BTC, funding and open interest,
            # weekend gap, session ranges, correlation. Free keyless feeds; each block keeps its own as-of.
            import terminal_crypto as TCX
            cy["cx"] = TCX.build((jload(OUT / "v_cry.json") or {}).get("cx") or {}, H, batch)
        except Exception as e:
            print(f"WARN crypto panels: {type(e).__name__}: {e}", file=sys.stderr)
            prev_x = (jload(OUT / "v_cry.json") or {}).get("cx")
            if prev_x:
                cy["cx"] = prev_x
        if cy.get("rows") and twrite("v_cry.json", {"gen": gen, **cy}):
            state["cry"] = gen; built.append("cry")
    except Exception as e:
        print(f"WARN extras: {type(e).__name__}: {e}", file=sys.stderr)

    # ---- stock and ETF universe: MAP, INDMAP, MOST every refresh (about hourly); INDDATA, BRKOUT, ETF, SHORT daily; CMDTY on release
    try:
        import terminal_univ as UV
        import terminal_extra as X2
        cat_sx = {sx: k for k, sx, *_ in SYMS}
        ex_sx = {sx: k for k, sx, *_ in X2.load_extras([k for k, *_ in SYMS])}
        try:
            import site_sanitize as SS
            _nm = re.compile("(?i)" + "|".join(re.escape(n) for n in SS.NAMES if len(n) >= 4))
        except Exception:
            _nm = None
        _bad = re.compile(SCRUB.pattern + (("|" + _nm.pattern[4:]) if _nm else ""))
        stocks, etfs, ai, km, own = UV.load(cat_sx, ex_sx, _bad)
        tick = list(km)
        uday = due_daily(state, "ind", now)
        uquick = time.time() - state.get("uq", 0) > 50 * 60 or not (OUT / "v_map.json").exists()
        if uday or uquick:
            if uday:
                raw = batch([t for t in tick if t in stocks], "2y", "1d")
                raw.update(batch([t for t in tick if t in etfs and t not in stocks], "4y", "1d"))
            else:
                raw = batch(tick, "5d", "1d")
            Hs = {}
            for t in tick:
                k = km[t]
                sfile = OUT / f"s_{k}.json"
                prevs = jload(sfile) or {}
                hist = [list(r) for r in (prevs.get("d") or [])]
                rows = UV.merge(hist, raw.get(t)) if not uday else UV.merge([r for r in hist if raw.get(t) and r[0] > raw[t][-1][0]], raw.get(t)) or hist
                if not rows:
                    continue
                Hs[t] = rows
                if uday and t in own and raw.get(t):
                    keep = [r[:6] for r in rows[-300:]]
                    pd_ = prevs.get("d") or []
                    if not pd_ or pd_[-1][:5] != keep[-1][:5] or len(pd_[-1]) < 6:
                        sfile.write_text(json.dumps({"k": k, "d": keep, "i": []}, separators=(",", ":")), encoding="utf-8")
            if len(Hs) > 0.8 * len(tick):
                if uday:
                    ref = {t: {"av": round(UV.avgvol(r, 20, False) or 0)} for t, r in Hs.items() if UV.avgvol(r, 20, False)}
                    twrite("u_ref.json", {"gen": gen, "r": ref})
                else:
                    ref = (tload("u_ref.json") or {}).get("r") or {}
                spy_rows = Hs.get("SPY") or []
                mp, im, mo = UV.quick_views(Hs, stocks, etfs, ai, km, ref, spy_rows)
                if mp["rows"] and twrite("v_map.json", {"gen": gen, **mp}):
                    built.append("map")
                if im["tiers"] and twrite("v_imap.json", {"gen": gen, **im}):
                    built.append("imap")
                if mo["rows"] and twrite("v_most.json", {"gen": gen, **mo}):
                    built.append("most")
                umeta, uq = [], {}
                for t in own:
                    rows = Hs.get(t)
                    if not rows:
                        continue
                    st = stats(km[t], "px", [r[:5] for r in rows], None, None)
                    if not st:
                        continue
                    st["stale"] = bool(gen - st["ts"] > 4 * 86400)
                    uq[km[t]] = st
                    s_ = stocks.get(t)
                    g = s_["sec"] if s_ else "ETF · " + etfs[t]["th"]
                    umeta.append({"k": km[t], "n": (s_ or etfs[t])["n"], "g": g, "kind": "px", "dec": 2, "clock": "daily", "x": 1, "u": 1, "t": t})
                twrite("u.json", {"gen": gen, "meta": umeta, "q": uq})
                state["uq"] = gen
                if uday and spy_rows:
                    ind = UV.ind_data(Hs, stocks, km, spy_rows)
                    if ind["rows"] and twrite("v_ind.json", {"gen": gen, **ind}):
                        built.append("ind")
                    bk = UV.breakouts(Hs, stocks, km, spy_rows)
                    if bk["events"] and twrite("v_brk.json", {"gen": gen, **bk}):
                        built.append("brk")
                    ev = UV.etf_view(Hs, etfs, km)
                    if ev["rows"] and twrite("v_etf.json", {"gen": gen, **ev}):
                        built.append("etf")
                    sv, got = UV.short_view(tload("v_short.json"), {t: km[t] for t in tick}, [r[0] for r in spy_rows])
                    if sv["days"] and (got or not (OUT / "v_short.json").exists()) and twrite("v_short.json", {"gen": gen, **sv}):
                        built.append("short")
                    state["ind"] = gen
                    try:
                        fxl = json.loads((HERE / "terminal_lists" / "fx.json").read_text())["fx"]
                        fg = []
                        for r_ in fxl:
                            k_ = cat_sx.get(r_[1]) or r_[0]
                            if not fg or fg[-1][0] != r_[3]:
                                fg.append((r_[3], []))
                            fg[-1][1].append(k_)
                        fxv = UV.fx_view(H, fg)
                        if fxv["rows"] and twrite("v_fx.json", {"gen": gen, **fxv}):
                            built.append("fx")
                    except Exception as e:
                        print(f"WARN fx: {type(e).__name__}: {e}", file=sys.stderr)
        if due_release(state, "cmd", UV.cmd_hours(tload("v_cmd.json"))):
            cm = UV.cmdty_view()
            if cm["rows"]:
                def ser(k):
                    return {r[0]: r[1] for r in (H.get(k) or [])}
                w_, rb, ho = ser("WTI"), ser("RBOB"), ser("HO")
                cm["crack"] = [[d, round((2 * rb[d] * 42 + ho[d] * 42 - 3 * w_[d]) / 3, 2)] for d in sorted(w_) if d in rb and d in ho][-260:]
                if twrite("v_cmd.json", {"gen": gen, **cm}):
                    state["cmd"] = gen; built.append("cmd")
    except Exception as e:
        import traceback; traceback.print_exc()
        print(f"WARN universe: {type(e).__name__}: {e}", file=sys.stderr)

    # Save the monitor quotes before the calendar pull, so a slow source there cannot cost this run's quotes.
    for k in ("brd", "sent", "grp", "seas", "mac", "cr", "fut", "vol", "corr", "cry", "pred", "cal", "ind", "uq", "cmd"):
        if state.get(k):
            doc["tiers"][k] = state[k]
    doc["dropped"] = dropped
    _txt = json.dumps(doc, separators=(",", ":"), ensure_ascii=False)
    if not SCRUB.search(_txt):
        (OUT / "q.json").write_text(_txt, encoding="utf-8")
        (OUT / "t.json").write_text(json.dumps(state), encoding="utf-8")

    # ---- prediction markets (about every 40 minutes) and the calendar (daily)
    def clean_rows(rows, fields):
        bad = re.compile(SCRUB.pattern + r"|" + NG.extra("terminal_rows") + r"|\bpoly\b", re.I)
        return [r for r in rows if not any(bad.search(str(r.get(f) or "")) for f in fields)]
    try:
        import terminal_pc as PC
        if due_release(state, "pred", 0.66):
            pv = tload("v_pred.json") or {}
            pr = PC.pred(pv)
            if pr and pr.get("events"):
                pr["events"] = clean_rows(pr["events"], ("t", "lead"))
                for e in pr["events"]:
                    e["outs"] = clean_rows(e["outs"], ("n",))
                keep = {e["id"] for e in pr["events"]}
                pr["hist"] = {k: v for k, v in pr["hist"].items() if k in keep}
                pr["movers"] = [m for m in pr["movers"] if m["id"] in keep]
                pr["soon"] = [m for m in pr["soon"] if m["id"] in keep]
                if twrite("v_pred.json", {"gen": gen, **pr}):
                    state["pred"] = gen; built.append("pred")
        if due_daily(state, "cal", now):
            cl = PC.cal(now.date() - timedelta(days=now.weekday()), 49)
            if cl:
                for dd in cl["days"].values():
                    for f in ("e", "d", "s"):
                        if f in dd:
                            dd[f] = clean_rows(dd[f], ("n", "s"))
                cl["ipos"] = clean_rows(cl["ipos"], ("n", "s"))
                try:
                    ev = PC.econ(now.date() - timedelta(days=now.weekday()), 12)
                except Exception:
                    ev = []
                have = {(e.get("date"), str(e.get("name") or "").lower()) for e in ev}
                cl["econ"] = sorted(ev + [c for c in (P.get("cal") or []) if (c.get("date"), str(c.get("name") or "").lower()) not in have],
                                    key=lambda c: (c.get("date") or "", PC._tkey(c.get("pt"))))
                if twrite("v_cal.json", {"gen": gen, **cl}):
                    state["cal"] = gen; built.append("cal")
    except Exception as e:
        print(f"WARN pred/cal: {type(e).__name__}: {e}", file=sys.stderr)

    for k in ("brd", "sent", "grp", "seas", "mac", "cr", "fut", "vol", "corr", "cry", "pred", "cal", "ind", "uq", "cmd"):
        if state.get(k):
            doc["tiers"][k] = state[k]
    doc["dropped"] = dropped
    txt = json.dumps(doc, separators=(",", ":"), ensure_ascii=False)
    bad = SCRUB.search(txt)
    if bad:
        raise SystemExit(f"blocked word in output: {bad.group(0)!r}")
    (OUT / "q.json").write_text(txt, encoding="utf-8")
    (OUT / "t.json").write_text(json.dumps(state), encoding="utf-8")
    print(f"terminal_build: {len(quotes)}/{len(SYMS)} quotes, built {built or 'none'}, dropped {dropped} -> {OUT.relative_to(SITE)}")


if __name__ == "__main__":
    main()
