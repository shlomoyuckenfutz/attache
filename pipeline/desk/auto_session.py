#!/usr/bin/env python3
"""auto_session.py - free, mechanical replacement for the hand-written plan inputs.

Runs inside attache-refresh.yml (refresh.sh) before the page builders. From free free feed bars + free_gex output it
rewrites, every run and idempotently:
  inputs/plan.json                      Daily plan for the target session (today until the 1:05 PM PT close, then the next trading day)
  inputs/plans/addenda.json             dated Daily / Weekly add-on rows (render only for their own session / week)
  inputs/command_center/sweep.json      plan / scenarios / reads / vix / events / topics blocks
  inputs/positioning/board.json         gamma map board (walls, flip, net GEX) for the Gamma Map and Command pages
  inputs/week_spec.json                 chart spec for make_daily_charts (rolls prior := plan on a new week)
  inputs/plans/yuckenfutz-weekly-YYYY-MM-DD.txt   new weekly plan, written ONCE when a new week starts, never rewritten
  inputs/plans/weekly_blurbs.json       text for the weekly charts sections
Optional dated hand-offs, each ignored unless dated for the target session (or still inside valid_until):
  inputs/levels_extra.json, inputs/gex_override.json, inputs/events.json, inputs/research/YYYY-MM-DD.json
  inputs/research/plans/YYYY-MM-DD.json   Research desk plan; the Daily plan (and the Gamma Map plan column) carries its levels,
                                          /ES paths and bias when it is dated for the target session (newer than the older hand-off if both exist)
No trader, source or vendor names are ever written. Nothing here places orders."""
from __future__ import annotations
import json, math, re, sys, time, urllib.request
from datetime import date, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

PT = ZoneInfo("America/Los_Angeles")
HERE = Path(__file__).resolve().parent
INP = HERE.parent / "inputs"
UA = {"User-Agent": "Mozilla/5.0"}
HOLIDAYS = {date(2026, 12, 25), date(2027, 1, 1), date(2027, 1, 18), date(2027, 2, 15), date(2027, 3, 26), date(2027, 5, 31),
            date(2027, 6, 18), date(2027, 7, 5), date(2027, 9, 6), date(2027, 11, 25), date(2027, 12, 24)}
TOL = {"ES": 3.0, "SPX": 3.0, "SPY": 0.3, "NQ": 25.0, "QQQ": 0.3, "VIX": 0.15}
DAYN = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]


def jload(p, default=None):
    try:
        return json.loads(Path(p).read_text(encoding="utf-8"))
    except Exception:
        return default


def jsave(p, obj):
    p = Path(p); p.parent.mkdir(parents=True, exist_ok=True)
    tmp = p.with_suffix(p.suffix + ".tmp"); tmp.write_text(json.dumps(obj, indent=1, ensure_ascii=False), encoding="utf-8"); tmp.replace(p)


def is_td(d): return d.weekday() < 5 and d not in HOLIDAYS
def next_td(d):
    d = d + timedelta(1)
    while not is_td(d): d += timedelta(1)
    return d
def prev_td(d):
    d = d - timedelta(1)
    while not is_td(d): d -= timedelta(1)
    return d
def fmt_t(tm):
    try:
        h, m = [int(x) for x in str(tm).split(":")[:2]]
        return f"{(h - 1) % 12 + 1}:{m:02d} {'AM' if h < 12 else 'PM'} PT"
    except Exception:
        return ""
def monday(d): return d - timedelta(d.weekday())
def friday(d): return monday(d) + timedelta(4)
def dl(d): return f"{d.month}/{d.day}"
def dlab(d): return f"{d:%a} {d.month}/{d.day}"
def fp(x, nd=2):
    if x is None: return "—"
    s = f"{x:.{nd}f}"
    return s.rstrip("0").rstrip(".") if "." in s else s
def fmtpx(inst, p):
    return f"{p:.2f}" if inst in ("SPX", "SPY", "QQQ", "VIX", "NQ") else fp(p)
import live_conv  # one SPY/SPX/ES converter for every page (same as the Command Center)
import name_guard as NG  # private banned list (pipeline/private/names.json once the lock is open)
_BAD0 = re.compile(r"ticker|paywall|@\w|https?:", re.I)
class _Bad:
    @staticmethod
    def search(s):
        return bool(s) and (bool(_BAD0.search(s)) or NG.hit(s))
_BAD = _Bad()
def _safe(s):
    return "" if (not s or _BAD.search(s)) else s
_SK = [("support", "base"), ("put", "pt"), ("floor", "base"), ("downside", "lower"), ("shelf", "zone"), ("fdt", "level"), ("long trigger", "trigger")]
def scrub_res(d):
    for a, b in _SK: d = re.sub(a, b, d, flags=re.I)
    return d
def clean(d): return re.sub(r"@@(.*?)@@", "", d).replace("shelf", "zone")

# Major / minor split for every level list on the site. A level is major when the research hand-off flags it
# major (zones always are), or when it is one of the session's own reference lines (day high / low / close,
# week high / low), a wall or the flip. Consumers read the boolean "major"; a row without it counts as major,
# so a view never hides a level it cannot classify.
_SPECIAL = re.compile(r"^(?:(?:mon|tues|wednes|thurs|fri)day (?:high|low|close\b.*)|week (?:high|low))$", re.I)
def research_major(it):
    m = it.get("major")
    if m is not None: return bool(m)
    return bool(it.get("zone")) or "minor" not in str(it.get("label") or "").lower()
def special_desc(desc):
    return any(_SPECIAL.match(x.strip()) for x in clean(desc).split(", "))


def chart(sym, interval, rng, pre):
    url = f"https://2d45ab.feed.invalid/v8/finance/chart/{urllib.request.quote(sym)}?range={rng}&interval={interval}&includePrePost={'true' if pre else 'false'}"
    last = None
    for i in range(3):
        try:
            r = json.loads(urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=25).read())["chart"]["result"][0]
            q = r["indicators"]["quote"][0]
            return [(t, q["open"][i], q["high"][i], q["low"][i], q["close"][i]) for i, t in enumerate(r["timestamp"]) if q["close"][i] is not None], r["meta"]
        except Exception as ex:
            last = ex; time.sleep(2 + 2 * i)
    raise RuntimeError(f"bars {sym}: {last}")


class Series:
    """15m bars keyed by PT date; RTH = 06:30-13:00 PT."""
    def __init__(self, sym, pre=True):
        bars, self.meta = chart(sym, "15m", "30d", pre)
        # drop bad ticks (a bar whose high/low sits >1.5% outside its own open/close)
        tol = 0.08 if sym == '^VIX' else 0.015
        bars = [b for b in bars if b[2] <= max(b[1], b[4]) * (1 + tol) and b[3] >= min(b[1], b[4]) * (1 - tol)]
        self.bars = [(datetime.fromtimestamp(t, PT), o, h, l, c) for t, o, h, l, c in bars]
        daily, _ = chart(sym, "1d", "1mo", False)
        self.dclose = {datetime.fromtimestamp(t, PT).date(): c for t, o, h, l, c in daily}

    def rth(self, day):
        b = [x for x in self.bars if x[0].date() == day and 390 <= x[0].hour * 60 + x[0].minute < 780]
        if not b: return None
        hi = max(b, key=lambda x: x[2]); lo = min(b, key=lambda x: x[3])
        return {"o": b[0][1], "h": hi[2], "l": lo[3], "c": b[-1][4], "hT": hi[0].strftime("%-I:%M"), "lT": lo[0].strftime("%-I:%M")}

    def hl(self, a, z, rth_only=False):
        w = [x for x in self.bars if a <= x[0] < z and (not rth_only or 390 <= x[0].hour * 60 + x[0].minute < 780)]
        return (max(x[2] for x in w), min(x[3] for x in w)) if w else (None, None)

    def post(self, day):
        return self.hl(datetime(day.year, day.month, day.day, 13, 0, tzinfo=PT), datetime(day.year, day.month, day.day, 23, 59, tzinfo=PT))

    def overnight(self, day):
        p = prev_td(day)
        return self.hl(datetime(p.year, p.month, p.day, 13, 0, tzinfo=PT), datetime(day.year, day.month, day.day, 6, 30, tzinfo=PT))


def load_all():
    return {k: Series(sym, pre) for k, sym, pre in (("ES", "ES=F", True), ("NQ", "NQ=F", True), ("SPX", "^GSPC", False), ("SPY", "SPY", True),
                                                    ("QQQ", "QQQ", True), ("VIX", "^VIX", True), ("NDX", "^NDX", False))}


def target(now):
    today = now.date()
    if is_td(today) and now.hour * 60 + now.minute < 13 * 60 + 5:
        return today, True
    return next_td(today), False


def merge(rows, tol):
    return [(p, d) for p, d, _ in merge_src(rows, tol)]

SESSION_HL = re.compile(r"\b(high|low)\b", re.I)
NOT_SESSION = re.compile(r"post-close|after-hours|overnight|pre-?market", re.I)


def _session_hl(d):
    d = str(d)
    return bool(SESSION_HL.search(d)) and not NOT_SESSION.search(d)


def merge_src(rows, tol):
    """Like merge(), but each result also says whether any source level merged into it is major (third element of a row;
    a row without one is not major). The major / minor split uses exactly the levels that were merged, never distance."""
    out = []
    for row in sorted(rows, key=lambda r: r[0]):
        p, d = row[0], row[1]
        fl = bool(row[2]) if len(row) > 2 else False
        if out and abs(p - out[-1][0]) <= tol and not (
                abs(p - out[-1][0]) > 1e-9 and (_session_hl(d) or any(_session_hl(x) for x in out[-1][1]))):
            # a real session high/low keeps its own line and its real price next to a nearby hand-set level
            out[-1][2].append(fl)
            if d not in out[-1][1]: out[-1][1].append(d)
            continue
        out.append((p, [d], [fl]))
    return [(p, ", ".join(ds), any(fs)) for p, ds, fs in out]



def _ts(v):
    try:
        return datetime.fromisoformat(str(v)).timestamp()
    except Exception:
        return None


def desk_plan_for(sess, legacy):
    """Research desk plan inputs/research/plans/<session>.json for the target session, or None.

    Used only when dated for this session. When the older inputs/research/<session>.json hand-off is also
    present, the desk plan wins only if it is newer (generated_at); otherwise the older hand-off stays."""
    p = INP / "research" / "plans" / f"{sess.isoformat()}.json"
    doc = jload(p, None)
    if not isinstance(doc, dict) or not isinstance(doc.get("instruments"), dict):
        return None
    if str(doc.get("session_date", ""))[:10] != sess.isoformat():
        return None
    if legacy:
        a, b = _ts(doc.get("generated_at")), _ts((legacy or {}).get("generated_at"))
        if b is not None and (a is None or a < b):
            return None
    return doc


def _px_txt(k, x):
    return f"{x:,.2f}" if k in ("NQ", "BTC", "GC") else (fp(x) if k == "ES" else f"{x:.2f}")


def desk_plan_rows(doc):
    """Daily key_levels rows from a Research desk plan (same note shape the Daily and Gamma Map already read)."""
    rows = []
    inst = doc.get("instruments") or {}
    for k in ("ES", "SPX", "SPY", "NQ", "QQQ", "VIX"):
        for it in ((inst.get(k) or {}).get("levels") or []):
            try:
                lo = float(it["price"])
                hi = float(it["hi"]) if it.get("hi") not in (None, "") else None
            except (KeyError, TypeError, ValueError):
                continue
            lab = _safe(str(it.get("label") or "").strip())
            if not lab:
                continue
            side = str(it.get("side") or "").lower()
            word = "pivot" if "pivot" in lab.lower() else ("support" if side.startswith("sup") else "resistance")
            shown = _px_txt(k, lo) + (f"-{_px_txt(k, hi)}" if hi and hi != lo else "")
            rows.append({"price": round(lo, 2), "major": bool(it.get("major", True)),
                         "note": f"{k} {shown} {word} — {lab}.", "research_plan": True})
    return rows


def apply_desk_plan(plan, doc):
    """Daily plan carries the Research desk plan: its levels are added to key_levels (duplicates within
    0.01 kept once), and its /ES bull / bear paths and bias lead the Daily paths and bias reason."""
    rows = desk_plan_rows(doc)
    if not rows:
        return plan
    keyl = list(plan.get("key_levels") or [])
    have = {}
    for i, x in enumerate(keyl):
        m = re.match(r"^(/?[A-Z]+)", str(x.get("note") or ""))
        try:
            have.setdefault(((m.group(1).lstrip("/") if m else ""), round(float(x.get("price")), 2)), i)
        except (TypeError, ValueError):
            pass
    added = 0
    for r in rows:
        k = r["note"].split(" ", 1)[0]
        if (k, r["price"]) in have:
            # same price already listed: the Research plan's own label and major flag win
            keyl[have[(k, r["price"])]] = r; added += 1
            continue
        have[(k, r["price"])] = len(keyl)
        keyl.append(r); added += 1
    plan["key_levels"] = keyl
    es = (doc.get("instruments") or {}).get("ES") or {}
    bull, bear = _safe(str(es.get("bull") or "").strip()), _safe(str(es.get("bear") or "").strip())
    path = dict(plan.get("path") or {})
    if bull: path["bull"] = "/ES: " + bull[0].upper() + bull[1:]
    if bear: path["bear"] = "/ES: " + bear[0].upper() + bear[1:]
    plan["path"] = path
    bias_txt = _safe(str(es.get("bias") or "").strip())
    if bias_txt:
        b = dict(plan.get("bias") or {})
        b["reason"] = bias_txt + " " + str(b.get("reason") or "")
        plan["bias"] = b
        plan["overnight_bias"] = b["reason"]
    lss = dict(plan.get("long_story_short") or {})
    if bull: lss["bullish"] = path["bull"]
    if bear: lss["bearish"] = path["bear"]
    if bias_txt: lss["context"] = str(lss.get("context") or "") + " " + bias_txt
    plan["long_story_short"] = lss
    plan["research_plan"] = {"session_date": doc.get("session_date"), "generated_at": doc.get("generated_at"), "levels_added": added}
    return plan

def main():
    now = datetime.now(PT)
    S = load_all()
    sess, live = target(now)
    ref = prev_td(sess)
    wk0 = monday(sess); wk1 = friday(sess)
    rd = {k: S[k].rth(ref) for k in S}
    if rd["ES"] is None or rd["SPX"] is None:
        raise RuntimeError(f"no regular-session bars for {ref}")
    cl = {}
    for k in S:
        c = S[k].dclose.get(ref)
        cl[k] = c if (c is not None and k not in ("ES", "NQ")) else rd[k]["c"]
    basis = cl["ES"] - cl["SPX"]
    spy_per_spx = cl["SPY"] / cl["SPX"]
    nq_per_qqq = cl["NQ"] / cl["QQQ"]
    ndx_c = S["NDX"].dclose.get(ref, rd["NDX"]["c"])
    nq_basis = cl["NQ"] - ndx_c
    refname = DAYN[ref.weekday()]
    prev = prev_td(ref)
    wa = datetime(monday(ref).year, monday(ref).month, monday(ref).day, 0, 0, tzinfo=PT) - timedelta(days=1)
    wz = datetime(ref.year, ref.month, ref.day, 23, 59, tzinfo=PT)
    ext = {k: S[k].hl(wa, wz) for k in S}
    for k in S:  # week HIGH is a regular-session high (Sunday-open spikes are not week highs); week LOW keeps the overnight
        if k != "VIX":
            ext[k] = (S[k].hl(wa, wz, True)[0], ext[k][1])

    research = jload(INP / "research" / f"{sess.isoformat()}.json", None)
    if research and str(research.get("date", sess.isoformat()))[:10] != sess.isoformat(): research = None
    research = research or {}
    try:  # research pins the 1 PM PT cash-close ES print (the free feed's ES close can differ by a tick or two)
        _ps = research["prior_session"]
        if str(_ps.get("date", ""))[:10] == ref.isoformat():
            _c = float(_ps["ES"]["c_rth_1pm_pt"])
            if abs(_c - cl["ES"]) < 5:
                cl["ES"] = _c; basis = cl["ES"] - cl["SPX"]
                rd["ES"]["c"] = _c
    except (KeyError, TypeError, ValueError):
        pass
    # conversions (ES <-> SPX <-> SPY) use the one live converter the Command Center uses; closes stay closes
    LC = live_conv.load()
    basis, spy_per_spx = LC["es_minus_spx"], LC["spy_per_spx"]
    rb = research.get("bias")
    rbias = _safe((rb.get("summary") if isinstance(rb, dict) else rb) or "") if research else ""

    above, below = {}, {}
    settle = None
    for k in ("ES", "SPX", "SPY", "NQ", "QQQ"):
        s = S[k]; r = rd[k]; c = cl[k]
        pa, pb = s.post(ref) if k in ("ES", "NQ", "SPY", "QQQ") else (None, None)
        if k == "ES":
            sb = [x for x in s.bars if x[0].date() == ref and 13 * 60 + 45 <= x[0].hour * 60 + x[0].minute < 14 * 60]
            if sb: settle = sb[-1][4]
        on_h, on_l = s.overnight(ref) if k in ("ES", "NQ") else (None, None)
        wh, wl = ext[k]
        ab, bl = [], []
        pdesc = f"{refname} post-close high" if k in ("ES", "NQ") else f"{refname} after-hours high"
        if pa and pa > c: ab.append((pa, pdesc, False))
        ab.append((r["h"], f"{refname} high", True))
        if wh and wh > r["h"] + TOL[k]: ab.append((wh, "week high", True))
        bl.append((c, f"{refname} close" + (" (1:00 PM PT regular session)" if k in ("ES", "NQ") else ""), True))
        bl.append((r["l"], f"{refname} low" + (", week low" if (wl and abs(wl - r["l"]) <= 1e-6) else ""), True))
        if on_l is not None and on_l < r["l"] - TOL[k]:
            bl.append((on_l, "overnight flush low" + (", week low" if (wl and abs(wl - on_l) < 1e-6) else ""), bool(wl and abs(wl - on_l) < 1e-6)))
        if on_h is not None and on_h > r["h"] + TOL[k]:
            ab.append((on_h, "overnight spike high", False))
        above[k], below[k] = ab, bl

    if settle is not None and abs(settle - cl["ES"]) > TOL["ES"]:
        (above if settle > cl["ES"] else below)["ES"].append((settle, f"{refname} 2:00 PM PT futures settle", False))
    ex = jload(INP / "levels_extra.json", {}) or {}
    exok = bool(ex.get("valid_until")) and date.fromisoformat(ex["valid_until"]) >= sess
    extras = {"above": [], "below": []}
    if exok:
        for e in ex.get("es", []):
            extras[e["side"]].append(e)
    conv = {"ES": lambda x: x, "SPX": lambda x: x - basis, "SPY": lambda x: (x - basis) * spy_per_spx}
    for side, tgt in (("above", above), ("below", below)):
        for e in extras[side]:
            for k in ("ES", "SPX", "SPY"):
                lo = conv[k](e["lo"]); label = e["label"]
                mj = research_major({"major": e.get("major"), "zone": e.get("hi"), "label": label})
                if e.get("hi"):
                    hi = conv[k](e["hi"])
                    rng = f"{fp(lo)}-{str(int(e['hi']))[-2:]}" if k == "ES" else f"{fmtpx(k, lo)}-{fmtpx(k, hi)}"
                    label = f"@@{rng}@@{label}"
                tgt[k].append((lo, label, mj))
    # optional research hand-off (inputs/research/YYYY-MM-DD.json, used only when dated for this session)
    rpaths = {"bull": [], "bear": []}
    vres = {"up": [], "dn": []}
    for it in ((research.get("levels") or {}).get("ES") or []):
        if it.get("stale") or it.get("derived") or str(it.get("type", "")).startswith("prior"): continue
        try:
            z = it.get("zone")
            lo = float(z[0]) if z else float(it["price"]); hi = float(z[1]) if z else None
        except Exception:
            continue
        lab = _safe(str(it.get("label") or "plan level").strip())
        if not lab: continue
        for k in ("ES", "SPX", "SPY"):
            plo = conv[k](lo); l2 = lab
            mj = research_major(it)
            if hi:
                rng = f"{fp(plo)}-{str(int(hi))[-2:]}" if k == "ES" else f"{fmtpx(k, plo)}-{fmtpx(k, conv[k](hi))}"
                l2 = f"@@{rng}@@{lab}"
            (above if plo > cl[k] else below)[k].append((plo, l2, mj))

    gx = jload(HERE / "es_levels" / "free_gex" / "latest.json", {}) or {}
    ov = jload(INP / "gex_override.json", {}) or {}
    ovok = bool(ov.get("valid_until")) and date.fromisoformat(ov["valid_until"]) >= sess
    walls = {}
    for k in ("SPX", "SPY", "QQQ"):
        t = ((gx.get("tick") or {}).get(k) or {}).get("all") or {}
        w = {"cw": t.get("call_wall"), "pw": t.get("put_wall"), "flip": t.get("flip"), "net": t.get("net"), "regime": t.get("regime"), "src": "free_gex"}
        o = (ov.get("walls") or {}).get(k) if ovok else None
        if o: w = {"cw": o["cw"], "pw": o["pw"], "flip": o["flip"], "net": o.get("net"), "regime": "NEG" if (o.get("net") or 0) < 0 else "POS", "src": "override"}
        walls[k] = w

    def wl_of(k):
        w = walls.get("SPX" if k == "ES" else "QQQ" if k == "NQ" else k)
        if not w or w["cw"] is None: return None
        if k == "ES": return dict(w, cw=w["cw"] + basis, pw=w["pw"] + basis, flip=(w["flip"] + basis) if w["flip"] else None)
        if k == "NQ": return dict(w, cw=w["cw"] * nq_per_qqq, pw=w["pw"] * nq_per_qqq, flip=(w["flip"] * nq_per_qqq) if w["flip"] else None)
        return w
    wls = {k: wl_of(k) for k in ("ES", "SPX", "SPY", "NQ", "QQQ")}

    LVS = {k: {"above": merge_src(above[k], TOL[k]), "below": merge_src(below[k], TOL[k])} for k in above}
    LV = {k: {s: [(p, d) for p, d, _ in LVS[k][s]] for s in ("above", "below")} for k in above}
    # major flag of each merged row, keyed by (instrument, side, row price): major when any source level merged into it is major.
    # NQ / QQQ / VIX carry only the session's own reference lines and stay major.
    ROWM = {(k, s, p): (m if k in ("ES", "SPX", "SPY") else True) for k in LVS for s in ("above", "below") for p, d, m in LVS[k][s]}
    v = rd["VIX"]; vc = S["VIX"].dclose.get(ref, v["c"]); vp = S["VIX"].dclose.get(prev)
    von_h, von_l = S["VIX"].overnight(ref)
    vwh, vwl = ext["VIX"]
    vup = [(v["h"], f"{refname} high")]
    if vwh and vwh > v["h"] + 0.05: vup.append((vwh, "week high"))
    if von_h and von_h > v["h"] + 0.05: vup.append((von_h, "overnight spike high"))
    vdn = [(v["l"], f"{refname} low")]
    if vwl and vwl < v["l"] - 0.05: vdn.append((vwl, "week low"))
    vup = merge(vup + vres["up"], TOL["VIX"]); vdn = merge(vdn + vres["dn"], TOL["VIX"])

    def is_major(k, side, p):
        return ROWM.get((k, side, p), True)  # no entry = major: never hide a level we cannot classify

    def key_rows(k):
        rows = []
        for side in ("above", "below"):
            for p, d in LV[k][side]:
                m = re.search(r"@@(.*?)@@", d); desc = clean(d)
                isclose = side == "below" and "close" in desc and abs(p - cl[k]) <= TOL[k] and "low" not in desc and "high" not in desc
                word = "pivot" if isclose else ("resistance" if p > cl[k] + 1e-9 else "support")
                if word == "resistance": desc = scrub_res(desc)
                cs = ""
                if k == "ES": cs = f" (SPX {p - basis:.2f} · SPY {(p - basis) * spy_per_spx:.2f})"
                elif k == "NQ": cs = f" (QQQ {p / nq_per_qqq:.2f})"
                rows.append({"price": round(p, 2), "major": is_major(k, side, p), "note": f"{k} {m.group(1) if m else fmtpx(k, p)} {word} — {desc}{cs}."})
        w = wls.get(k)
        if w:
            for key, nm in (("cw", "call wall"), ("pw", "put wall")):
                if w.get(key) is not None:
                    pos = "resistance" if w[key] > cl[k] else "support"
                    if nm == "put wall": pos = "support"
                    rows.append({"price": round(w[key], 2), "major": True, "note": f"{k} {fmtpx(k, w[key])} {pos} — {nm}."})
            if w.get("flip"): rows.append({"price": round(w["flip"], 2), "major": True, "note": f"{k} {fmtpx(k, w['flip'])} pivot — GEX flip ({'negative' if (w.get('net') or 0) < 0 else 'positive'} gamma below it)."})
        return rows
    keyl = []
    for k in ("ES", "SPX", "SPY", "NQ", "QQQ"): keyl += key_rows(k)
    for p, d in vup: keyl.append({"price": round(p, 2), "major": True, "note": f"VIX {p:.2f} resistance — {d}."})
    keyl.append({"price": round(vc, 2), "major": True, "note": f"VIX {vc:.2f} pivot — {refname} close."})
    for p, d in vdn: keyl.append({"price": round(p, 2), "major": True, "note": f"VIX {p:.2f} support — {d}."})

    es = rd["ES"]; c_es = cl["ES"]
    pxspx = S["SPX"].dclose.get(prev, rd["SPX"]["c"])
    chg = (cl["SPX"] / pxspx - 1) * 100
    r1 = min([p for p, d in LV["ES"]["above"] if "high" in d and "post" not in d and "overnight" not in d and "week" not in d and p > c_es] or [es["h"]])
    s1 = es["l"]
    ovn_low = next(((p, d) for p, d in LV["ES"]["below"] if "overnight" in d), None)
    up_day = cl["SPX"] >= pxspx
    vx_cool = (vp is None) or vc < vp
    if up_day and vx_cool: lean = f"RECOVERY UNCONFIRMED · BUYERS NEED {fp(r1)} BACK"
    elif (not up_day) and not vx_cool: lean = f"BEARS IN CONTROL UNDER {fp(r1)}"
    else: lean = f"TWO-WAY · {fp(s1)} – {fp(r1)}"
    direction = lean
    # Optional dated hand-set overall bias (research hand-off "bias": {"direction": ...}); ignored when absent.
    hb = research.get("bias")
    hand_dir = _safe(str(hb.get("direction") or "").strip()) if isinstance(hb, dict) else ""
    if hand_dir:
        lean = direction = hand_dir
    reason = (f"{refname} ({dl(ref)}): ES {fp(c_es)} at the 1:00 PM PT regular-session close" + (f" (the 2:00 PM PT futures settle was {fp(settle)})" if settle else "") + f" (regular session {fp(es['l'])}–{fp(es['h'])}), SPX {cl['SPX']:.2f} ({chg:+.2f}%), SPY {cl['SPY']:.2f}, QQQ {cl['QQQ']:.2f}, NQ {fp(cl['NQ'])}, VIX {vc:.2f}"
              + (f" ({vc - vp:+.2f} on the day)" if vp else "") + ". "
              + (f"The overnight flush low {fp(ovn_low[0])} is the line to watch; " if ovn_low else "")
              + f"buyers need {fp(r1)} back (the {refname} high) and a loss of {fp(s1)} (the {refname} low) puts the lows back in play. Trade only confirmed holds or reclaims at the levels.")
    if rbias:
        if "1 PM" not in rbias: rbias = re.sub(r"clos(?:ing|e)\s+(?:at\s+)?[\d.]+", "settling at 2:00 PM PT", rbias); rbias = re.sub(r"\s+", " ", rbias).replace(" ,", ",")
        reason = rbias.strip() + " " + reason
    ab_es = sorted((p, d) for p, d in LV["ES"]["above"] if p > r1 + TOL["ES"] and "week" not in d and "overnight" not in d)
    def lab_px(p, d):
        m = re.search(r"@@(.*?)@@", d); return m.group(1) if m else fp(p)
    tgt_up_s = " → ".join(lab_px(p, d) for p, d in ab_es[:3]) or fp(r1)
    tgt_up = ab_es[0][0] if ab_es else r1
    bear_t = [p for p, _ in sorted(LV["ES"]["below"], reverse=True) if p < s1 - TOL["ES"]][:3]
    bull_p = f"Hold {fp(c_es)} → reclaim {fp(r1)} → target {tgt_up_s}. A tag is not a hold; wait out the first 10 minutes."
    bear_p = f"Lose {fp(s1)} → fail the retest → target " + (" then ".join(fp(x) for x in bear_t) if bear_t else "the next support") + "."
    neutral_p = f"Between {fp(s1)} and {fp(r1)} it is two-way: fade the edges, don't chase the middle."

    def wtxt(k):
        w = wls.get(k)
        if not w or w.get("cw") is None: return ""
        reg = "- gamma" if (w.get("net") or 0) < 0 else "+ gamma"
        def f2(x): return f"{x:.2f}" if x is not None else None
        if k == "NQ":
            q = walls.get("QQQ") or {}
            parts = [(f"Call wall {f2(w['cw'])} (QQQ {fp(q.get('cw'))})" if w.get("cw") is not None else None),
                     (f"Put wall {f2(w['pw'])} (QQQ {fp(q.get('pw'))})" if w.get("pw") is not None else None),
                     (f"GEX flip {f2(w['flip'])} (QQQ {fp(q.get('flip'))})" if w.get("flip") is not None else None)]
        else:
            ff = f2 if k == "ES" else fp
            parts = [(f"Call wall {ff(w['cw'])}" if w.get("cw") is not None else None), (f"Put wall {ff(w['pw'])}" if w.get("pw") is not None else None),
                     (f"GEX flip {ff(w['flip'])}" if w.get("flip") is not None else None)]
        return " · ".join(x for x in parts if x) + f" ({reg})"

    revs = research.get("events") or []
    def evs(d):
        out = []
        for e in revs:
            if isinstance(e, dict) and e.get("date") == d.isoformat():
                nm = _safe(str(e.get("name", "")))
                tm = e.get("time_pt")
                if nm: out.append((fmt_t(tm) + " " if tm else "") + nm)
        return out
    evl = evs(sess) + list((jload(INP / "events.json", {}) or {}).get(sess.isoformat()) or [])
    actionable = [f"Levels in play (ES): above {fp(r1)} ({refname} high); below {fp(s1)} ({refname} low). Close {fp(c_es)}.", bull_p, bear_p,
                  f"Dealer gamma (free read, {dlab(ref)} close): " + " | ".join(f"{k} {wtxt(k)}" for k in ("ES", "SPX", "SPY", "NQ", "QQQ") if wtxt(k)) + ".",
                  f"VIX {vc:.2f} ({refname} close" + (f", {vp:.2f} the day before" if vp else "") + f"): under {v['l']:.2f} favors longs; a push back above {v['h']:.2f} signals risk-off."]
    if evl: actionable.append("Events (PT): " + " · ".join(evl))
    actionable.append("Gameplan: wait for the first 10 minutes, trade only confirmed holds or reclaims at the levels, no chasing the middle.")
    asof = f"{now:%a} {now.month}/{now.day} {now:%-I:%M %p} PT"
    head = f"{dlab(sess)} — {fp(r1)} reclaim · {fp(s1)} lose · {lean.lower()}"
    title = f"{sess:%a %b} {sess.day}, {sess.year} — plan from the {dlab(ref)} close: {fp(s1)} support · {fp(r1)} resistance"
    plan = {"date": sess.isoformat(), "asof_pt": asof, "asof": asof, "session": sess.isoformat(), "title": title,
            "bias": {"direction": direction, "reason": reason}, "overnight_bias": reason, "key_levels": keyl,
            "path": {"bull": bull_p, "bear": bear_p, "neutral": neutral_p}, "actionable": actionable,
            "long_story_short": {"for_session": sess.isoformat(), "headline": head, "context": f"Updated {asof}. " + reason,
                                 "friday": f"{refname}: ES {fp(es['o'])} open, {fp(es['h'])} high ({es['hT']} AM PT), {fp(es['l'])} low ({es['lT']} AM PT), {fp(es['c'])} close.",
                                 "levels": "ES above: " + " / ".join(fp(p) for p, _ in LV["ES"]["above"]) + "; below: " + " / ".join(fp(p) for p, _ in LV["ES"]["below"]) + ".",
                                 "bearish": bear_p, "bullish": bull_p, "general": neutral_p},
            "generated_by": "auto_session.py"}
    _legacy = jload(INP / "research" / f"{sess.isoformat()}.json", None)
    _desk = desk_plan_for(sess, _legacy if isinstance(_legacy, dict) else None)
    if _desk:
        plan = apply_desk_plan(plan, _desk)
    jsave(INP / "plan.json", plan)

    ad = jload(INP / "plans" / "addenda.json", {"schema": 1}) or {"schema": 1}
    vol_w = (vc / 100.0) * math.sqrt(5 / 252)
    wk_em = {k: (cl[k] * (1 - vol_w), cl[k] * (1 + vol_w)) for k in ("SPX", "SPY", "QQQ", "ES")}
    day_m = {k: cl[k] * (vc / 100.0) * math.sqrt(1 / 252) for k in ("SPX", "SPY", "QQQ")}
    rows = [
        {"k": "close", "lb": f"{dlab(ref)} close", "t": f"SPX {cl['SPX']:,.2f} ({chg:+.2f}%) · SPY {cl['SPY']:.2f} · QQQ {cl['QQQ']:.2f} · NDX {ndx_c:,.2f} · VIX {vc:.2f} · ES {fp(c_es)} (regular session {fp(es['l'])}–{fp(es['h'])}) · NQ {fp(cl['NQ'])}"},
        {"k": "board", "lb": f"Gamma board ({dlab(ref)} close)", "t": " · ".join(f"{k}: {wtxt(k)}" for k in ("SPX", "SPY", "QQQ") if wtxt(k))},
        {"k": "implied", "lb": "VIX-implied 1-day range", "t": f"SPX {cl['SPX'] - day_m['SPX']:.2f}–{cl['SPX'] + day_m['SPX']:.2f} (±{day_m['SPX'] / cl['SPX'] * 100:.2f}%) · SPY {cl['SPY'] - day_m['SPY']:.2f}–{cl['SPY'] + day_m['SPY']:.2f} · QQQ {cl['QQQ'] - day_m['QQQ']:.2f}–{cl['QQQ'] + day_m['QQQ']:.2f} (VIX {vc:.2f} ÷ √252; not guaranteed limits)"},
        {"k": "dec", "lb": "Decision", "t": f"ES hold {fp(c_es)} → reclaim {fp(r1)} → {tgt_up_s} · lose {fp(s1)} → " + (" → ".join(fp(x) for x in bear_t) if bear_t else "next support") + " · wait out the first 10 minutes"}]
    if evl: rows.append({"k": "macro", "lb": "Events (PT)", "t": " · ".join(evl)})
    ad["daily"] = {"session": sess.isoformat(), "title": f"{refname} close and the board", "rows": rows}

    sw = jload(INP / "command_center" / "sweep.json", {}) or {}
    old_plan = sw.get("plan") or {}
    pp = sw.get("prior_plans") or []
    if old_plan.get("for_session") and old_plan.get("for_session") != sess.isoformat() and old_plan.get("levels"):
        pp = [{"for_session": old_plan["for_session"], "asof_label": old_plan.get("asof_label", ""), "levels": old_plan["levels"]}] + [q for q in pp if q.get("for_session") != old_plan["for_session"]]
    sw["prior_plans"] = pp[:6]
    lv_es = []
    for side in ("above", "below"):
        for p, d in LV["ES"][side]:
            desc = clean(d)
            lv_es.append({"es": round(p, 2), "kind": "T" if ("close" in desc and side == "below") else "L", "label": fp(p), "major": is_major("ES", side, p), "note": desc[0].upper() + desc[1:] + ".", "tags": []})
    w = wls["ES"]
    if w:
        for key, nm in (("cw", "Call wall."), ("pw", "Put wall."), ("flip", "GEX flip.")):
            if w.get(key): lv_es.append({"es": round(w[key], 2), "kind": "L", "label": fp(w[key]), "major": True, "note": nm, "tags": ["gamma"]})
    lv_es.sort(key=lambda x: -x["es"])
    ups = [x["es"] for x in sorted(lv_es, key=lambda x: x["es"]) if x["es"] > c_es][:6]
    dns = [x["es"] for x in sorted(lv_es, key=lambda x: -x["es"]) if x["es"] < c_es][:6]
    sw["plan"] = {"for_session": sess.isoformat(), "asof_label": asof, "bias": direction, "headline": head, "context": reason,
                  "above": {"label": fp(r1), "es": r1, "note": f"{refname} high. Reclaiming it is the first sign the bounce is real.", "then": "then " + " · ".join(fp(x) for x in ups[1:5])},
                  "below": {"label": fp(s1), "es": s1, "note": f"{refname} low. Losing it puts the lows back in play.", "then": "then " + " · ".join(fp(x) for x in dns[1:5])},
                  "levels": lv_es}
    sw["scenarios"] = {"for_session": sess.isoformat(), "asof_label": asof, "cards": [
        {"cls": "upb", "title": f"RECOVERY · hold {fp(c_es)}, reclaim {fp(r1)}", "steps": [bull_p], "targets": ups[:5], "dir": "up", "confirm": f"Confirms: ES accepted back over {fp(r1)} on a close, not a tag."},
        {"cls": "dnb", "title": f"BEAR · lose {fp(s1)}, fail the retest", "steps": [bear_p], "targets": dns[:5], "dir": "down", "confirm": f"Confirms: ES accepted under {fp(s1)} with VIX over {v['h']:.2f}."},
        {"cls": "mid", "title": f"NEUTRAL · {fp(s1)}–{fp(r1)} two-way", "steps": [neutral_p], "targets": [s1, c_es, r1], "dir": "both", "confirm": "Base case until a level is accepted."}]}
    sw["reads"] = {"for_session": sess.isoformat(), "asof_label": f"auto-built from the {dlab(ref)} close · {asof}", "bullets": [
        f"<b>{refname}:</b> ES regular session {fp(es['o'])} open, {fp(es['h'])} high ({es['hT']} AM PT), {fp(es['l'])} low ({es['lT']} AM PT), {fp(es['c'])} close. SPX {cl['SPX']:.2f} ({chg:+.2f}%) · SPY {cl['SPY']:.2f} · QQQ {cl['QQQ']:.2f} · NQ {fp(cl['NQ'])} · VIX {vc:.2f}.",
        "<b>Gamma:</b> " + " | ".join(f"{k} {wtxt(k)}" for k in ("SPX", "SPY", "QQQ") if wtxt(k)) + ".",
        f"<b>VIX:</b> {vc:.2f} close; {v['l']:.2f}–{v['h']:.2f} range ({vwl:.2f}–{vwh:.2f} on the week)."]}
    sw["vix"] = {"asof": ref.isoformat(), "asof_label": f"{dlab(ref)} close", "put_wall": int(math.floor(vwl)) if vwl else 18, "wall": int(math.ceil(vwh)) if vwh else 30,
                 "note": f"{refname} close {vc:.2f} ({v['l']:.2f}–{v['h']:.2f}). Cooling toward {v['l']:.2f} favors longs; a push back above {v['h']:.2f} signals risk-off."}
    sw["events"] = [{"utc": "", "name": e, "pt": dlab(sess)} for e in evl]
    sw["topics"] = {"asof": max(ref, now.date()).isoformat(), "asof_label": f"auto-built from the {dlab(ref)} close · {asof}",
                    "items": build_topics(sess=sess, ref=ref, refname=refname, asof=asof, c_es=c_es, settle=settle, cl=cl, rd=rd, ext=ext, LV=LV, ups=ups, dns=dns,
                                          r1=r1, s1=s1, bull_p=bull_p, bear_p=bear_p, neutral_p=neutral_p, research=research, rbias=rbias, walls=walls, gx=gx,
                                          wk_em=wk_em, day_m=day_m, vc=vc, vp=vp, v=v, vwh=vwh, vwl=vwl, wk_ev={d: evs(d) for d in [monday(sess) + timedelta(i) for i in range(5)]},
                                          basis=basis, spy_per_spx=spy_per_spx, chg=chg, ovok=ovok)}
    sw["gamma"] = {"asof": ref.isoformat(), "asof_label": f"{dlab(ref)} close · free read", "cards": {}}
    jsave(INP / "command_center" / "sweep.json", sw)

    lev = {}
    for k in ("SPX", "SPY", "QQQ"):
        t = ((gx.get("tick") or {}).get(k) or {}); wv = walls[k]; a = t.get("all") or {}
        exps = a.get("exps") or []; key = exps[-1] if exps else sess.isoformat()
        net = wv["net"] or 0
        lev[k] = {key: {"flip": round(wv["flip"], 2) if wv["flip"] else None, "magnet": a.get("magnet") or wv["pw"], "put_wall": wv["pw"], "call_wall": wv["cw"],
                        "net_gex": ("−" if net < 0 else "+") + "$" + f"{abs(net) / 1e9:.1f}B", "regime": wv["regime"] or "NEG"}}
    board = jload(INP / "positioning" / "board.json", {}) or {}
    flow_old = board.get("flow") if board.get("asof") == ref.isoformat() else None
    board = {"schema": 1, "asof": ref.isoformat(), "asof_label": f"{dlab(ref)} close · free options read",
             "note": f"Options positioning from free chains at the {dlab(ref)} close. Descriptive only, not a forecast.",
             "close": {"SPX": cl["SPX"], "SPY": cl["SPY"], "QQQ": cl["QQQ"], "NDX": ndx_c},
             "basis": {"ES_minus_SPX": round(basis, 2), "NQ_minus_NDX": round(nq_basis, 2)},
             "expiries": sorted({e for k in lev for e in lev[k]}), "levels": lev,
             "weekly_em": {"expiry": wk1.isoformat(), "asof_label": f"{dlab(ref)} close (VIX-implied)", "rows": [
                 {"symbol": k, "pct": round(vol_w * 100, 2), "lower": round(wk_em[k][0], 2), "upper": round(wk_em[k][1], 2)} for k in ("SPX", "SPY", "QQQ")]},
             "calendar": [{"date": sess.isoformat(), "utc": "", "pt": "", "name": e, "detail": ""} for e in evl],
             "flow": flow_old or {"scope": f"options tape, {dlab(ref)} close", "net": "", "lean": "", "prints": 0, "calls": "", "puts": "", "put_call": "", "asof_label": f"{dlab(ref)} close", "spy_notable": [], "spy_directional": ""},
             "seasonality": (jload(INP / "positioning" / "board.json", {}) or {}).get("seasonality") or {}}
    jsave(INP / "positioning" / "board.json", board)

    dp = jload(INP / "spy_dark_pool.json", None)
    if isinstance(dp, dict) and isinstance(dp.get("convert"), dict):  # every run: same live conversion as the Command Center
        oc = dp["convert"]
        same_day = str(oc.get("asof") or "")[:10] == str(LC.get("date") or "")
        prior = oc.get("prior") if same_day else {k: oc[k] for k in ("spy_per_spx", "es_minus_spx", "asof", "label", "note") if k in oc}
        dp["convert"] = live_conv.convert_block(LC, closes={"SPY": round(cl["SPY"], 2), "SPX": round(cl["SPX"], 2), "ES": round(c_es, 2),
                                                             "asof": f"{ref.isoformat()} close"}, prior=prior)
        live_conv.apply_dp(dp, LC)
        jsave(INP / "spy_dark_pool.json", dp)

    weekly_auto(S, sess, ref, now, cl, rd, LV, wk_em, vc, vp, v, wls, basis, spy_per_spx, nq_per_qqq, evl, ad, walls, refname, {d: evs(d) for d in [monday(sess) + timedelta(i) for i in range(5)]}, rbias)
    jsave(INP / "plans" / "addenda.json", ad)
    print(f"auto_session: session {sess} ({'live' if live else 'next'}) ref {ref} ES {fp(c_es)} basis {basis:.2f} levels {len(keyl)} research {'yes' if research else 'no'}")


def build_topics(*, sess, ref, refname, asof, c_es, settle, cl, rd, ext, LV, ups, dns, r1, s1, bull_p, bear_p, neutral_p, research, rbias, walls, gx,
                 wk_em, day_m, vc, vp, v, vwh, vwl, wk_ev, basis, spy_per_spx, chg, ovok):
    """Sweep Desk tiles, built mechanically from the refresh's own data. Groups: levels, gamma, flow, macro, swing."""
    D = dlab(ref)
    def pv(i):
        z = i.get("zone")
        if z: return float(z[0])
        return float(str(i["price"]).split("-")[0])
    items = []
    def add(group, name, text, where, status="fresh", minor=None):
        text = re.sub(r"\s+", " ", text).strip()
        if _BAD.search(text) or _BAD.search(name): return
        it = {"group": group, "name": name, "status": status, "text": text, "where": where}
        if minor and (minor.get("supports") or minor.get("resistances")): it["minor"] = minor  # shown in a collapsed "Minor levels" drop-down
        items.append(it)
    def near(k, side, n):
        rows = sorted([x for x in LV[k][side] if abs(x[0] - cl[k]) > 0.02], key=lambda x: abs(x[0] - cl[k]))[:n]
        return sorted([p for p, _ in rows], reverse=(side != "above"))
    def lst(k, xs): return " · ".join(fmtpx(k, x) for x in xs)
    close_es = f"ES {fp(c_es)} at the 1:00 PM PT cash close" + (f" ({fp(settle)} at the 2:00 PM PT futures settle)" if settle else "")

    # ---- LEVELS
    add("levels", "ES levels plan",
        f"{D} {close_es}. Resistance {' · '.join(fp(x) for x in ups[:4])}; support {' · '.join(fp(x) for x in dns[:4])}. Regular session {fp(rd['ES']['l'])}–{fp(rd['ES']['h'])}.", "Plan · Ladder")
    add("levels", "ES auction plan", f"{bull_p} {bear_p}", "Scenarios")
    rl = [it for it in ((research.get("levels") or {}).get("ES") or []) if not it.get("stale") and not it.get("derived") and str(it.get("type", "")).startswith(("resistance", "support"))]
    if rl:
        def zt(it):
            z = it.get("zone")
            return f"{int(z[0])}-{str(int(z[1]))[-2:]}" if z else fp(pv(it))
        def side(ty, major):
            return [zt(i) for i in sorted(rl, key=lambda i: -pv(i)) if i["type"].startswith(ty) and research_major(i) == major]
        rs, sp = side("resistance", True), side("support", True)
        mn = {"resistances": " · ".join(side("resistance", False)), "supports": " · ".join(side("support", False))}
        bs = " ".join(re.split(r"(?<=[.!?])\s+", rbias)[:2]) if rbias else ""
        add("levels", "Research key ES levels", f"Major resistance {' · '.join(rs)}; major support {' · '.join(sp)}. {bs}".strip(), "Plan · Key levels", minor=mn)
    add("levels", "SPY / QQQ pivot grids",
        f"SPY {cl['SPY']:.2f}: above {lst('SPY', near('SPY', 'above', 3))}; below {lst('SPY', near('SPY', 'below', 3))}. QQQ {cl['QQQ']:.2f}: above {lst('QQQ', near('QQQ', 'above', 3))}; below {lst('QQQ', near('QQQ', 'below', 3))}.", "Plan · SPY / QQQ")

    # ---- GAMMA
    tick = gx.get("tick") or {}
    gtime = gx.get("as_of_pt") or D
    def net_s(w):
        n = w.get("net") or 0
        return ("−" if n < 0 else "+") + "$" + f"{abs(n) / 1e9:.1f}B"
    def stale_of(k):
        return bool((tick.get(k) or {}).get("stale")) and not (ovok and k in walls)
    w = walls.get("SPX") or {}
    if w.get("cw") is not None:
        a_ = (tick.get("SPX") or {}).get("all") or {}
        add("gamma", "Dealer gamma board",
            f"SPX call wall {fp(w['cw'])}, put wall {fp(w['pw'])}, flip {fp(w['flip'])}, net {net_s(w)} ({'negative' if (w.get('net') or 0) < 0 else 'positive'} gamma: moves can run)"
            + (f", magnet {fp(a_['magnet'])}" if a_.get("magnet") else "") + f". In ES terms: walls {fp(w['cw'] + basis)} / {fp(w['pw'] + basis)}" + (f", flip {fp(w['flip'] + basis)}" if w.get('flip') is not None else "") + "."
            + (" Hand-set levels." if w.get("src") == "override" else f" Free options read {gtime} PT."), "Gamma Map")
    parts = []
    for k in ("SPY", "QQQ"):
        wk = walls.get(k) or {}
        if wk.get("cw") is not None: parts.append(f"{k} call wall {fp(wk['cw'])}, put wall {fp(wk['pw'])}" + (f", flip {fp(wk['flip'])}" if wk.get('flip') is not None else "") + f", net {net_s(wk)}")
    if parts:
        st = any(stale_of(k) for k in ("SPY", "QQQ"))
        add("gamma", "SPY / QQQ net GEX", "; ".join(parts) + "." + (" Free chain was unavailable at the last pull: these two read from the last good chain, not live." if st else ""),
            "Gamma Map", "quiet" if st else "fresh")
    add("gamma", "Implied move (VIX-based)",
        f"VIX {vc:.2f}: 1-day SPX {cl['SPX'] - day_m['SPX']:.2f}–{cl['SPX'] + day_m['SPX']:.2f} (±{day_m['SPX'] / cl['SPX'] * 100:.2f}%); week to Fri {wk_em['SPX'][0]:.2f}–{wk_em['SPX'][1]:.2f} SPX, SPY {wk_em['SPY'][0]:.2f}–{wk_em['SPY'][1]:.2f}, QQQ {wk_em['QQQ'][0]:.2f}–{wk_em['QQQ'][1]:.2f}. Not guaranteed limits.", "Gamma Map · Expected move")

    # ---- FLOW & DARK POOL
    fl = []
    for k in ("SPX", "SPY", "QQQ"):
        f_ = (tick.get(k) or {}).get("flow") or {}
        if f_.get("net"): fl.append(f"{k} net {f_['net'].replace(' bullish', '').replace(' bearish', '')} ({f_.get('lean', '')}), calls {f_.get('calls', '?')} vs puts {f_.get('puts', '?')}, put/call {f_.get('pc', '?')}")
    if fl: add("flow", "Options flow & reaction levels", f"Free read {gtime} PT. " + "; ".join(fl) + ".", "Flow", "quiet" if any(stale_of(k) for k in ("SPY", "QQQ")) else "fresh")
    dp = jload(INP / "spy_dark_pool.json", {}) or {}
    lv = [x for x in (dp.get("levels") or []) if isinstance(x, dict) and x.get("spy") and abs(x["spy"] / cl["SPY"] - 1) <= 0.012]
    if lv:
        up_ = sorted([x for x in lv if x["spy"] > cl["SPY"]], key=lambda x: x["spy"])[:3]
        dn_ = sorted([x for x in lv if x["spy"] <= cl["SPY"]], key=lambda x: -x["spy"])[:3]
        esq = lambda x: fp(x["spy"] / spy_per_spx + basis)
        fm = lambda xs: " · ".join(f"{x['spy']:.2f} (ES ≈ {esq(x)}{', ' + x['tier'] if x.get('tier') else ''})" for x in xs) or "none inside 1.2%"
        add("flow", "SPY dark-pool lines near price", f"SPY {cl['SPY']:.2f} at the {D} close. Lines above: {fm(up_)}. Below: {fm(dn_)}. Line list last updated {dp.get('updated', 'unknown')}; lines are carried until a new print replaces them.",
            "Dark Pool", "fresh" if str(dp.get("updated", "")) >= (ref - timedelta(days=4)).isoformat() else "quiet")
    orb = jload(INP / "orb" / "orb_status.json", {}) or {}
    oh = orb.get("hourly") or {}
    if oh.get("SPY") and oh.get("QQQ"):
        s0, q0 = oh["SPY"][0], oh["QQQ"][0]
        add("flow", "ORB status", f"{dlab(date.fromisoformat(orb['asof'])) if orb.get('asof') else D} first hour: SPY {s0['L']:.2f}–{s0['H']:.2f}, QQQ {q0['L']:.2f}–{q0['H']:.2f}. Closes SPY {cl['SPY']:.2f}, QQQ {cl['QQQ']:.2f} "
            f"({'above' if cl['SPY'] > s0['H'] else 'below' if cl['SPY'] < s0['L'] else 'inside'} / {'above' if cl['QQQ'] > q0['H'] else 'below' if cl['QQQ'] < q0['L'] else 'inside'} the first-hour range). {DAYN[sess.weekday()]}'s 15-minute range builds from 6:30 AM PT.", "ORB",
            "fresh" if orb.get("asof") == ref.isoformat() else "quiet")

    # ---- MACRO
    add("macro", "VIX", f"{vc:.2f} {D} close" + (f" ({vc - vp:+.2f} on the day)" if vp else "") + f"; day range {v['l']:.2f}–{v['h']:.2f}, week range {vwl:.2f}–{vwh:.2f}. Under {v['l']:.2f} favors longs; back over {v['h']:.2f} is risk-off.", "Plan · VIX")
    ev = [f"{dlab(d)}: " + " · ".join(x) for d, x in sorted(wk_ev.items()) if x]
    if ev: add("macro", "Events this week (PT)", " | ".join(ev), "Weekly · Triggers")
    else: add("macro", "Events this week (PT)", f"No scheduled releases loaded for the week of {dlab(monday(sess))}; check the weekly calendar.", "Weekly · Triggers", "quiet")

    # ---- SWING
    eh, el = ext["ES"]
    pw = {str(i.get("type")): pv(i) for i in ((research.get("levels") or {}).get("ES") or []) if str(i.get("type", "")).startswith("prior_week")}
    whs, wls_ = pw.get("prior_week_high", eh), pw.get("prior_week_low", el)
    pos = (c_es - wls_) / (whs - wls_) * 100 if whs and wls_ and whs > wls_ else None
    if whs and wls_:
        add("swing", "Weekly structure", f"Week of {dlab(monday(ref))}: ES {fp(wls_)}–{fp(whs)}; the cash close {fp(c_es)} sits {pos:.0f}% up that range ({fp(whs - c_es)} under the week high, {fp(c_es - wls_)} over the week low). Week low {fp(wls_)} {'was swept and reclaimed' if el <= wls_ + 3 and c_es > el + 30 else 'is the line that keeps the lows out of play'}.", "Weekly · Key levels")
    sw_ = [(q, [i for i in ((research.get("levels") or {}).get(q) or []) if str(i.get("type", "")).startswith(("support", "resistance"))]) for q in ("SPY", "QQQ")]
    sw_ = [(q, xs) for q, xs in sw_ if xs]
    if sw_:
        txt = []
        asofs = set()
        for q, xs in sw_:
            sup = [fp(pv(i)) if not i.get("zone") else f"{int(i['zone'][0])}-{str(int(i['zone'][1]))[-2:]}" for i in sorted(xs, key=lambda i: -pv(i)) if i["type"].startswith("support")]
            res = [fp(pv(i)) for i in sorted(xs, key=lambda i: pv(i)) if i["type"].startswith("resistance")]
            asofs |= {str(i.get("as_of", "")) for i in xs if i.get("stale")}
            txt.append(f"{q} supports {' · '.join(sup) or 'none'}" + (f"; resistance {' · '.join(res)}" if res else ""))
        stl = sorted(a for a in asofs if a)
        add("swing", "Swing supports & resistance", "; ".join(txt) + "." + (f" Carried from the {dlab(date.fromisoformat(stl[0]))} handoff (not re-verified since)." if stl else ""), "Plan · Swing", "quiet" if stl else "fresh")
    return items


def day_summary(S, d):
    es = S["ES"].rth(d); sp = S["SPX"].rth(d)
    if not es or not sp: return None
    vc = S["VIX"].dclose.get(d); pv = S["SPX"].dclose.get(prev_td(d)); c = S["SPX"].dclose.get(d, sp["c"])
    pct = (c / pv - 1) * 100 if pv else 0
    return f"ES {fp(es['o'])} open, {fp(es['h'])} high ({es['hT']} AM PT), {fp(es['l'])} low ({es['lT']} AM PT), {fp(es['c'])} close · SPX {c:,.2f} ({pct:+.2f}%)" + (f" · VIX {vc:.2f}" if vc else "")


def weekly_auto(S, sess, ref, now, cl, rd, LV, wk_em, vc, vp, v, wls, basis, spy_per_spx, nq_per_qqq, evl, ad, walls, refname, wk_ev, rbias):
    wk0, wk1 = monday(sess), friday(sess)
    spec_p = INP / "week_spec.json"
    spec = jload(spec_p, {}) or {}
    plan_spec = spec.get("plan") or {}
    days = [wk0 + timedelta(i) for i in range(5)]
    if (plan_spec.get("week") or [""])[0] != wk0.isoformat():
        if plan_spec: spec["prior"] = plan_spec
        spec["plan"] = build_plan_spec(sess, ref, days, cl, LV, vc)
        jsave(spec_p, spec)
    wf = INP / "plans" / f"yuckenfutz-weekly-{wk0.isoformat()}.txt"
    if not wf.exists():
        wf.write_text(weekly_text(S, sess, ref, days, cl, rd, LV, wk_em, vc, v, wls, basis, spy_per_spx, evl, walls, wk_ev, rbias), encoding="utf-8")
    rows = []
    for d in [d for d in days if d <= ref and S["ES"].rth(d)]:
        s = day_summary(S, d)
        if s: rows.append({"k": "", "lb": f"{DAYN[d.weekday()][:3]} {dl(d)} result", "t": s})
    rows.append({"k": "", "lb": "Volatility", "t": f"VIX {vc:.2f} at the {dlab(ref)} close" + (f" ({vc - vp:+.2f})" if vp else "") + f" · range {v['l']:.2f}–{v['h']:.2f} · under {v['l']:.2f} favors longs, above {v['h']:.2f} risk-off."})
    rows.append({"k": "", "lb": "Week range", "t": f"VIX-implied to Fri {dl(wk1)} (from the {dlab(ref)} close): " + " · ".join(f"{k} {wk_em[k][0]:,.2f}–{wk_em[k][1]:,.2f}" for k in ("SPX", "SPY", "QQQ")) + " (not guaranteed limits)"})
    if evl: rows.append({"k": "", "lb": f"{dlab(sess)} events (PT)", "t": " · ".join(evl)})
    ad["weekly"] = {"week_start": wk0.isoformat(), "week_end": wk1.isoformat(), "title": "Week data & scorecard", "rows": rows}
    pr = spec.get("prior") or {}
    pdays = [date.fromisoformat(x) for x in (pr.get("week") or [])]
    bl = {"prior": "", "plan": ""}
    a = [S["ES"].rth(d) for d in pdays if S["ES"].rth(d)]
    if a:
        bl["prior"] = (f"Week of <b>{pdays[0]:%b} {pdays[0].day}–{pdays[-1]:%b} {pdays[-1].day}</b>: the plan levels for that week against the completed 30m candles. "
                       f"ES regular sessions ranged {fp(min(x['l'] for x in a))}–{fp(max(x['h'] for x in a))}; the week closed {fp(a[-1]['c'])}. "
                       "Amber = week before; white = that week's actual 30m. Green/red bands = plan bull / bear zones. Levels as right-edge ticks. Tap a chart to enlarge.")
    hi = LV["ES"]["above"][0][0] if LV["ES"]["above"] else 0
    bl["plan"] = (f"Week of <b>{days[0]:%b} {days[0].day}–{days[-1]:%b} {days[-1].day}</b>: levels and bull / bear paths set once from the {dlab(ref)} close (ES {fp(cl['ES'])}). "
                  "Amber = prior week actual; white = this week's actual 30m so far; empty day columns show the bull (green) and bear (red) paths forward only. Tap a chart to enlarge.")
    jsave(INP / "plans" / "weekly_blurbs.json", {"week_start": wk0.isoformat(), **bl})


def build_plan_spec(sess, ref, days, cl, LV, vc):
    def lv(k):
        out = []
        for side, kind in (("above", "R"), ("below", "S")):
            for p, d in LV[k][side]:
                d2 = clean(d)
                out.append([round(p, 2), "P" if ("close" in d2 and side == "below" and abs(p - cl[k]) <= TOL[k]) else kind, f"{fmtpx(k, p)} {d2}"])
        return out
    def paths(k):
        ab = sorted(p for p, _ in LV[k]["above"] if p > cl[k]); bl = sorted((p for p, _ in LV[k]["below"] if p < cl[k]), reverse=True)
        return [round(x, 2) for x in [cl[k]] + ab[:3]], [round(x, 2) for x in [cl[k]] + bl[:3]]
    spec, zones = {}, {}
    for k, key, sym, fut in (("ES", "es", "ES=F", True), ("NQ", "nq", "NQ=F", True), ("SPY", "spy", "SPY", False), ("QQQ", "qqq", "QQQ", False)):
        bull, bear = paths(k) if k in ("ES", "SPY") else ([], [])
        spec[key] = {"sym": sym, "title": f"{'/' if k in ('ES', 'NQ') else ''}{k}  ·  week of {days[0]:%b} {days[0].day} ({dlab(ref)} close)" + ("" if k in ("ES", "SPY") else " (levels · no paths)"),
                     "fut": fut, "lv": lv(k), "zones": [], "bull": bull, "bear": bear}
    for k, key in (("ES", "es"), ("SPY", "spy")):
        ab = sorted(p for p, _ in LV[k]["above"] if p > cl[k]); bl = sorted((p for p, _ in LV[k]["below"] if p < cl[k]), reverse=True)
        if len(ab) >= 2 and len(bl) >= 2:
            zones[key] = {"bull": [round(cl[k], 2), round(ab[1], 2)], "bear": [round(cl[k], 2), round(bl[1], 2)],
                          "bull_lab": f"hold {fmtpx(k, cl[k])} → {fmtpx(k, ab[0])}, then {fmtpx(k, ab[1])}", "bear_lab": f"lose {fmtpx(k, bl[0])} → {fmtpx(k, bl[1])}"}
    zones["qqq"] = None; zones["nq"] = None
    return {"week": [d.isoformat() for d in days], "spec": spec, "zones": zones,
            "event": {"day": days[2].isoformat(), "label": "", "frac_fut": 0.5, "frac_cash": 0.5},
            "day_notes": {str(i): "" for i in range(5)},
            "box_title": f"{days[0]:%b} {days[0].day}–{days[-1]:%b} {days[-1].day} · week plan",
            "box": [f"bias: auto-built from the {dlab(ref)} close · ES {fp(cl['ES'])}", "catalysts: see the Overnight page calendar for scheduled releases"]}


def weekly_text(S, sess, ref, days, cl, rd, LV, wk_em, vc, v, wls, basis, spy_per_spx, evl, walls, wk_ev, rbias):
    wk0, wk1 = days[0], days[-1]
    c_es = cl["ES"]; es = rd["ES"]; rn = DAYN[ref.weekday()]
    pws = [S["ES"].rth(d) for d in [monday(ref) + timedelta(i) for i in range(5)] if S["ES"].rth(d)]
    pw_hi = max(x["h"] for x in pws); pw_lo = min(x["l"] for x in pws); wopen = pws[0]["o"]
    r1 = min([p for p, d in LV["ES"]["above"] if "high" in d and "post" not in d and "overnight" not in d and "week" not in d] or [es["h"]]); s1 = es["l"]
    ab = sorted(p for p, _ in LV["ES"]["above"] if p > c_es); bl = sorted((p for p, _ in LV["ES"]["below"] if p < c_es), reverse=True)
    n = datetime.now(PT)
    def tier(k):
        res = " · ".join(f"{fmtpx(k, p)} ({scrub_res(clean(d)) if p > cl[k] else clean(d)})" for p, d in sorted(LV[k]["above"], reverse=True))
        sup = " · ".join(f"{fmtpx(k, p)} ({clean(d)})" for p, d in LV[k]["below"] if abs(p - cl[k]) > TOL[k])
        return res, f"{fmtpx(k, cl[k])} ({rn} close)", sup
    qx = "quarterly options expiration" if (wk1.month in (3, 6, 9, 12) and 15 <= wk1.day <= 21) else "weekly options expiration"
    L = [f"YUCKENFUTZ TRADEZ — WEEKLY PLAN — {wk0:%a %b} {wk0.day} to {wk1:%a %b} {wk1.day}, {wk1.year} ({qx} Fri {dl(wk1)})",
         f"Plan only — not investment advice · set {n:%a %b} {n.day}, {n:%-I:%M %p} PT from the {dlab(ref)} close; the paths below are set once for the week and only the data rows are updated",
         "",
         f"Weekly expected move to Fri {dl(wk1)} (VIX-implied from the {dlab(ref)} close, VIX {vc:.2f}; not guaranteed limits): " + " · ".join(f"{k} {wk_em[k][0]:,.2f}–{wk_em[k][1]:,.2f} (±{(wk_em[k][1] - wk_em[k][0]) / 2 / cl[k] * 100:.2f}%)" for k in ("SPX", "SPY", "QQQ")) + f" · ES ≈ {wk_em['ES'][0]:,.0f}–{wk_em['ES'][1]:,.0f}.",
         "",
         f"Last week: ES opened the week at {fp(wopen)}, ranged {fp(pw_lo)}–{fp(pw_hi)} in regular hours and closed {fp(c_es)} ({(c_es / wopen - 1) * 100:+.2f}% on the week). The {dlab(ref)} regular session printed {fp(es['l'])}–{fp(es['h'])}. SPX {cl['SPX']:,.2f}, SPY {cl['SPY']:.2f}, QQQ {cl['QQQ']:.2f}, VIX {vc:.2f}.",
         "", "BIAS (WEEK)",
         (rbias + " " if rbias else "") + f"{fp(r1)} is the line this week — the {rn} high. ES closed {fp(c_es)}, {fp(c_es - s1)} points above the {rn} low {fp(s1)}. Short-term lean: recovery unconfirmed — buyers need {fp(r1)} back and held; a loss of {fp(s1)} puts the lower levels in play. Dealer gamma is " + ("negative" if (walls['SPX'].get('net') or 0) < 0 else "positive") + f" (SPX call wall {fp(walls['SPX']['cw'])}, put wall {fp(walls['SPX']['pw'])}, flip {fp(walls['SPX']['flip'])}), so moves can run. SPX = ES − {basis:.2f} and SPY = SPX × {spy_per_spx:.6f} ({rn} close basis).",
         "", "SCENARIOS",
         f"- Bull: Hold {fp(c_es)} and reclaim {fp(r1)} → " + " → ".join(fp(x) for x in ab if x > r1)[:200] + ". A tag is not a hold; a close above is.",
         f"- Bear: Lose {fp(s1)} → " + " → ".join(fp(x) for x in bl[1:4]) + ". Failed retests of the lost level are the entries.",
         f"- Neutral: two-way between {fp(s1)} and {fp(r1)}; fade the edges and don't chase the middle.", "", "KEY LEVELS"]
    for k, name in (("ES", "/ES"), ("SPY", "SPY"), ("SPX", "SPX"), ("NQ", "/NQ"), ("QQQ", "QQQ")):
        res, piv, sup = tier(k)
        L += [name, "RESISTANCE", res, "PIVOT", piv, "SUPPORT", sup, ""]
    L.append("DAY BY DAY")
    for i, d in enumerate(days):
        evs_d = ("; ".join(wk_ev.get(d) or []) + ". ") if wk_ev.get(d) else ""
        L.append(f"- {d:%a %b} {d.day}: " + evs_d + (f"Futures reopen Sunday 3:00 PM PT. First read is where the open sits versus {fp(c_es)}; a hold opens {fp(r1)}, a stay-under opens {fp(s1)}." if i == 0 else (f"{qx.capitalize()}; weekly levels still apply." if i == 4 else "Weekly levels apply; the Daily Plan refreshes the day's map.")))
    L += ["", "TRIGGERS / IF-THEN",
          f"1. Break and hold {fp(r1)} → " + " → ".join(fp(x) for x in ab if x > r1)[:160] + ".",
          f"2. Stay under {fp(r1)} → {fp(c_es)} / {fp(s1)} are the lines; lose {fp(s1)} → " + " → ".join(fp(x) for x in bl[1:3]) + ".",
          f"3. VIX confirmation: below {v['l']:.2f} favors longs; above {v['h']:.2f} reads risk-off.", "",
          "SKIP", "- Don't treat an overnight or intraday tag of a level as a hold.", "- Don't press size into the first 10 minutes or into scheduled data.", "",
          f"WEEK BIAS & VOLATILITY · {wk0:%b} {wk0.day}–{wk1.day}".upper(),
          "BIAS FLIP", f"Cautious below {fp(r1)} for the week · break and hold of {fp(r1)} opens " + " / ".join(fp(x) for x in ab if x > r1)[:80] + f" · below {fp(s1)} the " + " / ".join(fp(x) for x in bl[1:3]) + " ladder is in play.",
          "VOLATILITY", f"VIX {vc:.2f} at the {dlab(ref)} close, range {v['l']:.2f}–{v['h']:.2f}. Strength needs VIX under {v['l']:.2f} with ES back over {fp(r1)}; weakness is a hold below {fp(s1)} with VIX over {v['h']:.2f}.",
          "DATA", " · ".join(f"{d:%a} " + "; ".join(wk_ev[d]) for d in days if wk_ev.get(d)) or f"Scheduled releases: see the Overnight page calendar · {qx} Fri",
          "FED", "FOMC week" if is_fomc_week(wk0) else "No FOMC decision and no CPI scheduled this week",
          "SEASONALITY", f"Week {wk0.isocalendar()[1]} · {wk0:%B} · history, not a forecast",
          "WEEK RANGE", f"Close read to Fri {dl(wk1)}: " + " · ".join(f"{k} {wk_em[k][0]:,.2f}–{wk_em[k][1]:,.2f}" for k in ("SPX", "SPY", "QQQ")) + f" · ES ≈ {wk_em['ES'][0]:,.0f}–{wk_em['ES'][1]:,.0f}"]
    return "\n".join(L) + "\n"


def is_fomc_week(d):
    try:
        sys.path.insert(0, str(HERE))
        from market_calendar import is_fomc_decision_day
        return any(is_fomc_decision_day(d + timedelta(i)) for i in range(5))
    except Exception:
        return False


if __name__ == "__main__":
    try:
        main()
    except Exception as ex:
        import traceback; traceback.print_exc()
        print(f"auto_session: FAILED ({ex}); previous inputs left in place", file=sys.stderr)
        sys.exit(1)
