#!/usr/bin/env python3
"""ATTACHÉ DAILY + WEEKLY PLAN vs ACTUAL charts.
Weekly layout + actual 30m overlay. Prior-week amber; plan-week past days white;
event/today cyan. Free free_data 30m (cleaned of seam/garbage-wick artifacts).
Plan paths drawn ONLY on day columns with no actual bars (Everett: lines off candles).
Level / zone fills stay; FOMC/event marker = edge ticks only.
Archives under daily/charts/YYYY-MM-DD/. Also writes weekly/charts/ (+ prior/ + plan/).
Fails loudly if any chart cannot build (no silent stale PNGs).
"""
import os, sys, shutil, datetime as dt, json, urllib.request
from collections import Counter
from pathlib import Path
import matplotlib; matplotlib.use("Agg")
import matplotlib.pyplot as plt
import pandas as pd
from zoneinfo import ZoneInfo

PT = ZoneInfo("America/Los_Angeles")
HERE = Path(__file__).resolve().parent
SITE = HERE
OUT = str(SITE / "daily" / "charts")
os.makedirs(OUT, exist_ok=True)

R, S, P = "#ff6b6b", "#4ade80", "#ffb000"
TODAY_UP, TODAY_DN = "#22d3ee", "#0891b2"
ACTUAL_UP, ACTUAL_DN = "#f5f5f5", "#b0b0b0"
BULL_ZONE_C, BEAR_ZONE_C = "#4ade80", "#ff6b6b"
COL = {"R": R, "S": S, "P": P}

# SPY Dark Pool levels (purple edge ticks only — no lines through candles)
def _load_dp():
    """Return SPY dark-pool prices as floats.

    data/spy_dark_pool.json stores objects {{"spy": float, ...}};
    es_levels/darkpool_levels.json stores bare floats. Chart code needs floats.
    """
    import json
    from pathlib import Path as _P
    for cand in (_P(__file__).resolve().parent.parent.parent / "data" / "spy_dark_pool.json",
                 _P(__file__).resolve().parent / "es_levels" / "darkpool_levels.json"):
        if not cand.exists():
            continue
        d = json.loads(cand.read_text())
        out = []
        for lv in (d.get("levels") or []):
            if isinstance(lv, (int, float)):
                out.append(float(lv))
            elif isinstance(lv, dict) and lv.get("spy") is not None:
                out.append(float(lv["spy"]))
            else:
                raise TypeError(f"dark-pool level must be float or {{'spy': float}}, got {type(lv).__name__}: {lv!r}")
        return out
    return []
DARK_POOL_SPY = _load_dp()
DP_COLOR = "#c084fc"
def _load_dp_convert():
    """SPY->SPX factor and ES-SPX basis from data/spy_dark_pool.json (same numbers as the Dark Pool tables)."""
    import json
    from pathlib import Path as _P
    f = _P(__file__).resolve().parent.parent.parent / "data" / "spy_dark_pool.json"
    c = json.loads(f.read_text()).get("convert", {}) if f.exists() else {}
    if c.get("spx_per_spy"):  # live converter block (live_conv.py): same numbers as the Command Center
        return 1 / float(c["spx_per_spy"]), float(c.get("es_minus_spx", 34.5))
    return float(c.get("spy_per_spx", 0.0997)), float(c.get("es_minus_spx", 34.5))
SPY_PER_SPX, ES_MINUS_SPX = _load_dp_convert()

# ── Week of Nov 30 (last week) — PLAN vs ACTUAL (published 7327 / 7408–7420 plan) ──
PRIOR_WEEK = [dt.date(2026, 11, 30), dt.date(2026, 12, 1), dt.date(2026, 12, 2),
              dt.date(2026, 12, 3), dt.date(2026, 12, 4)]
PRIOR_ZONES = {
  "spy": {"bull": (738.45, 741.32), "bear": (736.96, 733.6),
          "bull_lab": "reclaim 738.45–739.65 (ES 7408–7420) → 741.32 / 741.26, then hold 739.65 (ES 7420)", "bear_lab": "lose 738.45 → 737.64, 736.75 / 736.96, then 733.60"},
  "es":  {"bull": (7408.0, 7438.0), "bear": (7393.0, 7363.0),
          "bull_lab": "reclaim 7408, break and hold 7420 → 7438.25 / 7430, then 7500 (Santa rally)", "bear_lab": "stay under 7408 → 7393, 7390, then 7362–65; 7327 still the line"},
  "qqq": None,
  "nq":  None,
}
PRIOR_SPEC = {
 "es": dict(sym="ES=F", title="/ES  ·  week of Nov 30 (plan vs actual)", fut=True, lv=[
   (7540,"R","7540 Santa rally target 2 · not reached"),(7500,"R","7500 Santa rally target 1 · not reached"),
   (7438,"R","7438.25 Wed high"),(7432,"R","7432.25 Thu high"),(7428,"R","7428.25 Tue high"),
   (7420,"R","7420 gatekeeper · tagged Tue/Wed/Thu, never held on a close"),(7408,"P","7408 gatekeeper · lost Friday"),
   (7393,"S","7393 Wed low"),(7384,"S","7384 Fri high"),(7363,"S","7362–65"),
   (7327,"S","7327 major support · held Mon, lost Fri close 7303"),
   (7315,"S","7314.50 Mon low · Thu overnight 7315.50"),(7303,"S","7303 Fri close"),
   (7278,"S","7278.25 Fri regular-session low"),(7217,"S","7211–23 · 7214 gap · not reached in regular hours")],
   zones=[], bull=[7408,7420,7438,7500], bear=[7408,7393,7363,7327]),
 "nq": dict(sym="NQ=F", title="/NQ  ·  week of Nov 30 (levels · no paths)", fut=True, lv=[
   (27792.75,"R","27792.75 Thu high"),(27613.25,"R","27613.25 Tue high"),(27553,"R","27553 Wed high"),
   (27306.75,"R","27306.75 Fri high"),(26924.50,"P","26924.50 Fri close"),
   (26818.75,"S","26818.75 Fri low"),(26893,"S","26892.75 Mon low")],
   zones=[], bull=[], bear=[]),
 "spy": dict(sym="SPY", title="SPY  ·  week of Nov 30 (plan vs actual)", fut=False, lv=[
   (747.64,"R","747.64 (ES 7500) · not reached"),(741.32,"R","741.32 Wed high"),(740.74,"R","740.74 Thu high"),
   (739.65,"R","739.65 (ES 7420 gatekeeper) · tagged, not held"),(738.45,"P","738.45 (ES 7408 gatekeeper)"),
   (736.20,"S","736.20 Fri high"),(733.60,"S","733.60 200-day · lost Friday"),
   (730.37,"S","730.37 (ES 7327) · lost Friday"),(728.08,"S","728.08 Fri close"),(725.67,"S","725.67 Fri low")],
   zones=[], bull=[738.45,739.65,741.32,747.64], bear=[738.45,737.64,736.75,733.60]),
 "qqq": dict(sym="QQQ", title="QQQ  ·  week of Nov 30 (levels · no paths)", fut=False, lv=[
   (675.47,"R","675.47 Thu high"),(671.01,"R","671.01 Tue high"),(669.61,"R","669.61 Wed high"),
   (663.93,"R","663.93 Fri high"),(654.41,"P","654.41 Fri close"),
   (652.06,"S","652.06 Fri low"),(653.39,"S","653.39 Mon low")],
   zones=[], bull=[], bear=[]),
}
PRIOR_EVENT = {  # Fri: jobs report 5:30 AM PT — edge ticks only
  "day": dt.date(2026, 12, 4),
  "label": "Jobs report Fri 5:30 AM PT",
  "frac_fut": 0.6, "frac_cash": 0.05,
}
PRIOR_DAY_NOTES = {
  0: "month-end",
  1: "ISM·JOLTS",
  2: "ADP",
  3: "claims·ISM",
  4: "NFP",
}


# ── Week of Dec 7 (this week: FOMC Wednesday, CPI Thursday) — forward PLAN ──
# Sourced levels only. Paths start at the Monday decision and move forward only.
PLAN_WEEK_FWD = [dt.date(2026, 12, 7), dt.date(2026, 12, 8), dt.date(2026, 12, 9),
                 dt.date(2026, 12, 10), dt.date(2026, 12, 11)]
FWD_ZONES = {
  "spy": {"bull": (722.32, 729.70), "bear": (722.32, 715.0),
          "bull_lab": "hold 722.32 (ES 7242) → 724.51 (ES 7264), then 729.70 (ES 7316)", "bear_lab": "lose 722.32 → 720.42 / 719.12, then 715"},
  "es":  {"bull": (7242.0, 7316.0), "bear": (7242.0, 7172.0),
          "bull_lab": "hold 7242 → 7264, then 7290 / 7316", "bear_lab": "lose 7242 → 7223 / 7210, then 7172 / 7155"},
  "qqq": None,
  "nq":  None,
}
FWD_SPEC = {
 "es": dict(sym="ES=F", title="/ES  ·  week of Dec 7 (Tue 12/8 close · Wed map)", fut=True, lv=[
   (7397,"R","7397 50% retracement / 200-day area"),(7350,"R","7350 last week's VAL"),
   (7321,"R","7321 this week's line"),(7316,"R","7316 bears control below"),
   (7295,"R","7295 Wed high so far"),(7290,"R","7290"),(7278,"R","7278 Mon gap"),
   (7264,"R","7264 range top"),(7242,"P","7242 Wed pivot"),(7223,"S","7223 reclaim trigger"),
   (7210,"S","7210 range floor"),(7200,"S","7200 neg-gamma strike"),(7172,"S","7172 (SPY 715)"),
   (7155,"S","7155"),(7120,"S","7120"),(7080,"S","7080 weekly extreme low")],
   zones=[], bull=[7242,7264,7290,7316,7350], bear=[7242,7223,7210,7200,7172]),
 "nq": dict(sym="NQ=F", title="/NQ  ·  week of Dec 7 (levels · no paths)", fut=True, lv=[
   (26951,"R","26951 Wed high so far"),(26924.50,"R","26924.50 Fri close"),(26821.5,"R","26821.50 Tue high"),
   (26715.75,"P","26715.75 Tue close"),(26482,"S","26482 Tue low"),(26373.5,"S","26373.50 Mon low"),(26236.57,"S","26236.57 (NDX 26200 put wall)")],
   zones=[], bull=[], bear=[]),
 "spy": dict(sym="SPY", title="SPY  ·  week of Dec 7 (Tue 12/8 close · Wed map)", fut=False, lv=[
   (733.09,"R","733.09 (ES 7350)"),(730.19,"R","730.19 (ES 7321)"),(729.70,"R","729.70 (ES 7316)"),
   (727.38,"R","727.38"),(725.56,"R","725.56 · 725.49 dark-pool"),(724.51,"R","724.51 (ES 7264)"),
   (724.36,"S","724.36 Tue close"),(723.59,"P","723.59 pivot · 723.61 dark-pool"),
   (722.32,"P","722.32 (ES 7242)"),(719.71,"S","719.71 · 719.36 Tue low"),
   (716.65,"S","716.65"),(715,"S","715 put wall · re-evaluate"),(702,"S","702"),(695,"S","695 higher low")],
   zones=[], bull=[722.32,724.51,729.70,733.09], bear=[722.32,719.71,715,702]),
 "qqq": dict(sym="QQQ", title="QQQ  ·  week of Dec 7 (levels · no paths)", fut=False, lv=[
   (655.39,"R","655.39 Wed high so far"),(654.41,"R","654.41 Fri close"),(652.18,"R","652.18 Tue high"),(650,"R","650 call wall"),
   (649.73,"P","649.73 Tue close"),(646,"S","646 held"),(643.97,"S","643.97 Tue low"),(640,"S","640 put wall"),
   (636,"S","636–633"),(616,"S","616"),(606,"S","606 double bottom")],
   zones=[], bull=[], bear=[]),
}
FWD_EVENT = {  # Wed: FOMC decision 11:00 AM PT — edge ticks only
  "day": dt.date(2026, 12, 9),
  "label": "FOMC decision Wed 11:00 AM PT",
  "frac_fut": 0.72, "frac_cash": 0.69,
}
FWD_DAY_NOTES = {
  0: "credit",
  1: "FOMC begins",
  2: "FOMC",
  3: "CPI",
  4: "week exp",
}
FWD_BOX = ["bias: range 7210–7264 · Tuesday closed 7262.50 after holding 7225 · 7242 is Wednesday's pivot · bears control under 7316",
           "catalysts: Wed FOMC 11:00 AM PT, presser 11:30 AM PT · Thu CPI 5:30 AM PT · Fri weekly expiration"]


# ── Week specs: when inputs/week_spec.json exists (written by auto_session.py every refresh) it replaces the constants above,
#    so the weekly/daily charts roll to each new week without a hand edit. ──
PRIOR_BOX_TITLE = "Nov 30–Dec 4 · plan vs actual"
FWD_BOX_TITLE = "Dec 7–11 · week plan"
def _apply_week_spec():
    global PRIOR_WEEK, PRIOR_ZONES, PRIOR_SPEC, PRIOR_EVENT, PRIOR_DAY_NOTES, PLAN_WEEK_FWD, FWD_ZONES, FWD_SPEC, FWD_EVENT, FWD_DAY_NOTES, FWD_BOX, PRIOR_BOX_TITLE, FWD_BOX_TITLE
    p = Path(__file__).resolve().parent.parent / "inputs" / "week_spec.json"
    if not p.exists():
        return
    try:
        ws = json.loads(p.read_text(encoding="utf-8"))
    except Exception:
        return
    def _spec(d):
        out = {}
        for k, s in d.items():
            s = dict(s); s["lv"] = [tuple(x) for x in s["lv"]]; out[k] = s
        return out
    def _zones(d):
        out = {}
        for k, z in d.items():
            if z:
                z = dict(z); z["bull"] = tuple(z["bull"]); z["bear"] = tuple(z["bear"])
            out[k] = z
        return out
    def _ev(e):
        e = dict(e); e["day"] = dt.date.fromisoformat(e["day"]); return e
    def _notes(n):
        return {int(k): v for k, v in n.items()}
    pl, pr = ws.get("plan"), ws.get("prior")
    if pl:
        PLAN_WEEK_FWD = [dt.date.fromisoformat(x) for x in pl["week"]]; FWD_SPEC = _spec(pl["spec"]); FWD_ZONES = _zones(pl["zones"])
        FWD_EVENT = _ev(pl["event"]); FWD_DAY_NOTES = _notes(pl["day_notes"]); FWD_BOX = pl["box"]; FWD_BOX_TITLE = pl["box_title"]
    if pr:
        PRIOR_WEEK = [dt.date.fromisoformat(x) for x in pr["week"]]; PRIOR_SPEC = _spec(pr["spec"]); PRIOR_ZONES = _zones(pr["zones"])
        PRIOR_EVENT = _ev(pr["event"]); PRIOR_DAY_NOTES = _notes(pr["day_notes"])
        PRIOR_BOX_TITLE = pr["box_title"].replace("week plan", "plan vs actual")
_apply_week_spec()

def _download(sym):
    """Free free_data 30m with extended hours; clean seam/garbage-wick artifacts."""
    u = (f"https://2d45ab.feed.invalid/v8/finance/chart/{sym}"
         f"?interval=30m&range=15d&includePrePost=true")
    req = urllib.request.Request(u, headers={"User-Agent": "Mozilla/5.0"})
    d = json.loads(urllib.request.urlopen(req, timeout=30).read())
    r = d["chart"]["result"][0]
    ts = r["timestamp"]; q = r["indicators"]["quote"][0]
    rows = []
    for i, t in enumerate(ts):
        if q["close"][i] is None:
            continue
        o, h, l, c = q["open"][i], q["high"][i], q["low"][i], q["close"][i]
        if o is None or h is None or l is None:
            continue
        if o <= 0 or h <= 0 or l <= 0 or c <= 0:
            continue
        rows.append((pd.Timestamp(t, unit="s", tz="UTC").tz_convert(PT), o, h, l, c))
    df = pd.DataFrame(rows, columns=["t", "Open", "High", "Low", "Close"]).set_index("t")
    if df.empty:
        raise RuntimeError("no bars")
    return _clean_bars(df.dropna())


def _clean_bars(df):
    """Root-cause fix for the Friday full-height glitch wick.

    free_data 30m sometimes emits a session-seam bar (esp. futures around cash settle)
    with Open=High=previousClose and Low near the true session low — a vertical
    spike through the whole chart. Also stamps garbage extended-hours Lows far
    below the body while O/H/C stay real (SPY AH). Drop / repair those here so
    nothing downstream draws the stray line.
    """
    if df.empty or len(df) < 5:
        return df
    df = df.copy()
    rng = (df.High - df.Low).astype(float)
    med = float(rng.median())
    if not med or med != med:
        return df
    rmed = rng.rolling(24, min_periods=6).median().fillna(med)
    body_lo = df[["Open", "Close"]].min(axis=1)
    body_hi = df[["Open", "Close"]].max(axis=1)
    lower = body_lo - df.Low
    upper = df.High - body_hi
    prev_c = df.Close.shift(1)
    open_jump = (df.Open - prev_c).abs()

    # Wick clamps are for extended-hours / seam artifacts only.
    # Never rewrite a regular-session high or low (Wed 11/25 6:45 AM PT ES 6982.50
    # is a real flush, not a garbage wick).
    mins = df.index.hour * 60 + df.index.minute
    rth = (mins >= 6 * 60 + 30) & (mins < 13 * 60)
    # Early-close sessions (stocks close 10:00 AM PT): bars after the early close are extended hours.
    # Fri 11/27 SPY 11:00/11:30 AM PT bars stamped a 694.23 low around a 728-729 body.
    _days = df.index.strftime("%Y-%m-%d")
    early = _days.isin(["2026-11-27", "2026-12-24"])
    rth = rth & ~(early & (mins >= 10 * 60 + 15))

    # Garbage AH/reference low: huge lower wick, almost no upper wick
    bad_low = (~rth) & (lower > 3.5 * rmed) & (lower > 6 * (upper + 1e-9))
    # Session-seam / settle spike: open jumps to prior close area, range enormous
    bad_seam = prev_c.notna() & (open_jump > 5 * rmed) & (rng > 6 * rmed)
    # Classic free_data artifact: Open==High far above Close with huge range
    bad_settle = (df.Open == df.High) & ((df.Open - df.Close).abs() > 5 * rmed) & (rng > 6 * rmed)

    # Garbage print on both sides (e.g. SPY after-hours bar 746.69 / 691.53 around a 735-736 body):
    # range > 10x local median with both wicks huge -> clamp the wicks to the body.
    bad_both = (~rth) & (rng > 10 * rmed) & (lower > 3.5 * rmed) & (upper > 3.5 * rmed)
    if bad_both.any():
        df.loc[bad_both, "Low"] = body_lo[bad_both]
        df.loc[bad_both, "High"] = body_hi[bad_both]
    # Mirror of bad_low: garbage high far above the body with almost no lower wick
    bad_high = (~rth) & (upper > 3.5 * rmed) & (upper > 6 * (lower + 1e-9)) & (rng > 10 * rmed)
    if bad_high.any():
        df.loc[bad_high, "High"] = body_hi[bad_high]
    # Garbage extended-hours low under a real after-hours high (e.g. SPY 11/17 AH bar 734.27/739.73/713.10/732.80):
    # the lower wick is far beyond the local range and well over twice the upper wick -> clamp the low to the body.
    bad_low2 = (~rth) & (lower > 8 * rmed) & (lower > 2 * upper) & ~bad_both
    bad_low = bad_low | bad_low2
    n_repair = int((bad_low | bad_both | bad_high).sum())
    n_drop = int((bad_seam | bad_settle).sum())
    if n_repair:
        df.loc[bad_low, "Low"] = body_lo[bad_low]
    drop = bad_seam | bad_settle
    if drop.any():
        df = df.loc[~drop]
    if n_repair or n_drop:
        print(f"  clean_bars: repaired {n_repair} garbage lows, dropped {n_drop} seam/settle spikes")
    return df


def _scorecard(actual_df, key, sp, zones, event_day):
    z = zones[key]
    b_lo, b_hi = z["bull"]
    e_hi, e_lo = z["bear"]
    if actual_df is None or actual_df.empty:
        return None
    hi = float(actual_df.High.max())
    lo = float(actual_df.Low.min())
    last = float(actual_df.Close.iloc[-1])
    p1 = "HIT" if hi >= b_lo else "MISSED"
    p2 = "HIT" if lo <= e_hi else "MISSED"
    # per-day summary
    days = []
    for d, g in actual_df.groupby(actual_df.index.date):
        days.append({
            "date": d.isoformat(),
            "hi": round(float(g.High.max()), 2),
            "lo": round(float(g.Low.min()), 2),
            "last": round(float(g.Close.iloc[-1]), 2),
            "event": (d == event_day),
        })
    bull_hit = sum(1 for y in sp["bull"] if hi >= y)
    bear_hit = sum(1 for y in sp["bear"] if lo <= y)
    path = ("BULL" if bull_hit > bear_hit and bull_hit > 0
            else ("BEAR" if bear_hit > bull_hit and bear_hit > 0 else "CHOP / MIXED"))
    return dict(high=hi, low=lo, last=last, path=path,
                phase1=p1, phase1_zone=list(z["bull"]), phase1_high=hi,
                phase2=p2, phase2_zone=list(z["bear"]),
                days=days, n_bars=len(actual_df))



def _place_edge_labels(ax, labels, *, xe, D, lo, hi):
    """Right-edge labels: merge near-dupes, drop levels inside zones, min-gap + leaders."""
    if not labels:
        return
    rng = max(hi - lo, 1e-9)
    merge_eps = rng * 0.022  # ~2.2% of range — merge 7665/7677-class neighbors
    min_gap = rng * 0.052    # comfortable monospace line height

    items = sorted(labels, key=lambda d: -d["y"])

    # Zone bands (for swallowing levels that sit inside)
    zone_bands = []
    for lab in items:
        if "tick_a" in lab and "tick_b" in lab:
            zone_bands.append((min(lab["tick_a"], lab["tick_b"]) - merge_eps,
                               max(lab["tick_a"], lab["tick_b"]) + merge_eps,
                               lab))
    filtered = []
    for lab in items:
        if lab.get("kind") == "lv":
            if any(a <= lab["y"] <= b for a, b, _ in zone_bands):
                continue
        filtered.append(lab)
    items = filtered

    def _band(lab):
        if "tick_a" in lab and "tick_b" in lab:
            return min(lab["tick_a"], lab["tick_b"]), max(lab["tick_a"], lab["tick_b"])
        return lab["y"], lab["y"]

    def _bands_overlap(a, b):
        a0, a1 = _band(a); b0, b1 = _band(b)
        a_thin = (a1 - a0) < 1e-9
        b_thin = (b1 - b0) < 1e-9
        # Thin vs thin: only merge if midpoints within merge_eps (no double-expand).
        if a_thin and b_thin:
            return abs(a["y"] - b["y"]) <= merge_eps
        # Thin vs zone: expand the thin side so a level inside/near a zone merges.
        if a_thin:
            a0 -= merge_eps; a1 += merge_eps
        if b_thin:
            b0 -= merge_eps; b1 += merge_eps
        return not (a1 < b0 or b1 < a0)

    def _merge_text(prev, lab):
        a, b = prev["text"].strip(), lab["text"].strip()
        score = lambda s: (sum(ch.isdigit() for ch in s), len(s))
        if score(b) > score(a):
            # Keep a short price tag from the loser so 7626 doesn't vanish under 7616.
            loser = a
            prev["text"] = lab["text"]; prev["color"] = lab["color"]
            if "tick_k" in lab: prev["tick_k"] = lab["tick_k"]
            # extract leading price token from loser
            tok = loser.split()[0] if loser.split() else ""
            if tok and tok[0].isdigit() and tok not in prev["text"]:
                prev["text"] = prev["text"].rstrip() + f" · {tok}"
        elif b.lower() not in a.lower() and a.lower() not in b.lower():
            # keep the more specific (has numbers) as primary; append other tag
            tag = b if score(a) >= score(b) else a
            primary = a if score(a) >= score(b) else b
            # strip shared tokens from tag
            for tok in primary.replace("–", " ").replace("-", " ").split():
                if len(tok) > 1:
                    tag = tag.replace(tok, "")
            tag = " ".join(tag.split())
            if tag:
                prev["text"] = " " + primary + " · " + tag
                if score(b) > score(a):
                    prev["color"] = lab["color"]
        # union bands
        if "tick_a" in lab or "tick_a" in prev:
            a0, a1 = _band(prev); b0, b1 = _band(lab)
            prev["tick_a"], prev["tick_b"] = min(a0, b0), max(a1, b1)
            prev["y"] = (prev["tick_a"] + prev["tick_b"]) / 2
        else:
            prev["y"] = (prev["y"] + lab["y"]) / 2

    # Merge near-duplicate OR overlapping-band labels
    merged = []
    for lab in items:
        hit = None
        for prev in merged:
            if abs(prev["y"] - lab["y"]) <= merge_eps or _bands_overlap(prev, lab):
                hit = prev; break
        if hit is not None:
            _merge_text(hit, lab)
            continue
        merged.append(dict(lab))
    # Cap merged label width so a dense cluster can't squeeze the plot (keep the first tokens).
    for m in merged:
        t = m["text"]
        if len(t) > 64:
            cut = t[:64].rsplit(" · ", 1)[0]
            m["text"] = cut + " · …"

    margin = rng * 0.025
    y_bot, y_top = lo + margin, hi - margin
    placed = []
    for m in merged:
        true = float(m["y"])
        placed.append({**m, "true": true, "y": min(max(true, y_bot), y_top)})

    # Sort low→high; two-pass separation; if overflow, even pack biased to true
    placed.sort(key=lambda d: d["true"])
    n = len(placed)
    if n == 0:
        return
    ys = [p["y"] for p in placed]
    for i in range(1, n):
        ys[i] = max(ys[i], ys[i - 1] + min_gap)
    for i in range(n - 2, -1, -1):
        ys[i] = min(ys[i], ys[i + 1] - min_gap)
    # If packed outside [y_bot, y_top], evenly distribute
    if ys[0] < y_bot - 1e-9 or ys[-1] > y_top + 1e-9 or (n > 1 and (ys[-1] - ys[0]) < (n - 1) * min_gap - 1e-9):
        span = y_top - y_bot
        need = (n - 1) * min_gap
        if need <= span or n == 1:
            # place with gaps, anchored so mean(true) ≈ mean(ys)
            base = [y_bot + i * min_gap for i in range(n)]
            # shift pack to minimize distance to true, clamped
            ideal_shift = sum(p["true"] - base[i] for i, p in enumerate(placed)) / n
            lo_shift = y_bot - base[0]
            hi_shift = y_top - base[-1]
            shift = min(max(ideal_shift, lo_shift), hi_shift)
            ys = [b + shift for b in base]
        else:
            # too many labels — equal spacing across full span
            ys = [y_bot + span * (i / (n - 1)) for i in range(n)]
    for i, p in enumerate(placed):
        p["y"] = ys[i]

    tick_x0 = xe - D * 0.18
    for p in placed:
        true_y, lab_y = p["true"], p["y"]
        col = p["color"]
        ax.plot([tick_x0, xe], [true_y, true_y], color=col,
                lw=1.25 if p.get("tick_k") == "P" else 0.85,
                solid_capstyle="butt", zorder=2, alpha=0.95)
        if abs(lab_y - true_y) > rng * 0.006:
            ax.plot([xe, xe + D * 0.10], [true_y, lab_y], color=col, lw=0.7,
                    alpha=0.8, solid_capstyle="round", zorder=3)
            tx = xe + D * 0.10
        else:
            tx = xe
        ax.text(tx, lab_y, p["text"], color=col,
                fontsize=7.0 if not p.get("bold") else 7.4,
                va="center", ha="left", family="monospace",
                weight="bold" if p.get("bold") else "normal", zorder=4,
                clip_on=False)



def chart(key, sp, plan_week, zones, event, out_path, day_notes=None,
          mode="actual", box_title=None, frozen_sc=None):
    raw = _download(sp["sym"])
    plan_start, plan_end = plan_week[0], plan_week[-1]
    event_day = event["day"]

    hist = raw[raw.index.date < plan_start]
    if not hist.empty:
        days = sorted(set(hist.index.date))
        keep_n = 5 if sp["fut"] else 4
        keep = days[-keep_n:]
        hist = hist[[d in keep for d in hist.index.date]]
    if hist.empty:
        hist = raw.iloc[:1]

    actual = raw[(raw.index.date >= plan_start) & (raw.index.date <= plan_end)]
    if not sp["fut"] and not actual.empty:
        # Premarket always dropped. Keep RTH + after-hours on every plan-week day
        # so evening-session updates show on THIS WEEK · PLAN (and daily scorecards).
        mask = []
        for ts in actual.index:
            hm = ts.hour * 60 + ts.minute
            if hm < 6 * 60 + 30:
                mask.append(False)
            else:
                mask.append(True)
        actual = actual.loc[mask]

    n = len(hist)
    D = 26 if sp["fut"] else 16
    fig, ax = plt.subplots(figsize=(11, 6.2), dpi=110)
    fig.patch.set_facecolor("#0b0b0d"); ax.set_facecolor("#111114")

    for i, (o, h, l, c) in enumerate(zip(hist.Open, hist.High, hist.Low, hist.Close)):
        col = "#ffb000" if c >= o else "#8a5a00"
        ax.vlines(i, l, h, color=col, lw=0.8)
        ax.add_patch(plt.Rectangle((i - 0.35, min(o, c)), 0.7, max(abs(c - o), 1e-6), color=col))

    last = float(hist.Close.iloc[-1])
    x0 = n - 1
    ND = len(plan_week)  # trading days in the plan week (holiday weeks have fewer columns)
    xe = n + ND * D

    z = zones.get(key)  # None = no verified map this week: candles only
    ys = list(hist.Low) + list(hist.High) + list(sp["bull"]) + list(sp["bear"])
    if z:
        ys += [z["bull"][0], z["bull"][1], z["bear"][0], z["bear"][1]]
    if not actual.empty:
        ys += list(actual.Low) + list(actual.High)
    lo, hi = min(ys), max(ys)
    pad = (hi - lo) * 0.06
    lo -= pad; hi += pad

    # Zones (fills only — labels go through collision placer below)
    if z:
        ax.fill_between([-1, xe], z["bull"][0], z["bull"][1], color=BULL_ZONE_C, alpha=0.18, lw=0, zorder=1)
        ax.fill_between([-1, xe], min(z["bear"]), max(z["bear"]), color=BEAR_ZONE_C, alpha=0.18, lw=0, zorder=1)
    for a, b, k_, _t in sp["zones"]:
        ax.fill_between([-1, xe], a, b, color=COL[k_], alpha=0.10, lw=0)

    # Collect right-edge labels (primary bull/bear as bands + SPEC zones + levels).
    edge_labels = []
    if z:
      b0, b1 = z["bull"][0], z["bull"][1]
      e0, e1 = min(z["bear"]), max(z["bear"])
      edge_labels.append({
        "y": (b0 + b1) / 2, "color": BULL_ZONE_C,
        "text": f" {min(b0,b1):g}–{max(b0,b1):g} {z.get('bull_lab', 'bull zone')}",
        "bold": True, "kind": "zone", "tick_a": b0, "tick_b": b1, "tick_k": "S",
      })
      edge_labels.append({
        "y": (e0 + e1) / 2, "color": BEAR_ZONE_C,
        "text": f" {e0:g}–{e1:g} {z.get('bear_lab', 'bear zone')}",
        "bold": True, "kind": "zone", "tick_a": e0, "tick_b": e1, "tick_k": "R",
      })
    for a, b, k_, lab in sp["zones"]:
        edge_labels.append({
            "y": (a + b) / 2, "color": COL[k_],
            "text": f" {a:g}–{b:g} {lab}", "bold": True, "kind": "zone",
            "tick_a": a, "tick_b": b, "tick_k": k_,
        })
    for y, k_, lab in sp["lv"]:
        if lo <= y <= hi:
            edge_labels.append({
                "y": float(y), "color": COL[k_],
                "text": f" {y:g} {lab}", "bold": False, "kind": "lv", "tick_k": k_,
            })
    # Dark Pool: purple right-edge ticks only (no full-width lines through candles)
    if key == "spy":
        for y in DARK_POOL_SPY:
            if lo <= y <= hi:
                edge_labels.append({
                    "y": float(y), "color": DP_COLOR,
                    "text": f" {y:g} Dark Pool", "bold": False, "kind": "lv", "tick_k": "P",
                })
    elif key == "es":
        for spy in DARK_POOL_SPY:
            y = round(spy / SPY_PER_SPX + ES_MINUS_SPX, 2)
            if lo <= y <= hi:
                edge_labels.append({
                    "y": float(y), "color": DP_COLOR,
                    "text": f" {y:g} Dark Pool", "bold": False, "kind": "lv", "tick_k": "P",
                })
    _place_edge_labels(ax, edge_labels, xe=xe, D=D, lo=lo, hi=hi)

    # Day columns
    ax.axvline(n - 0.5, color="#555", lw=0.8)
    day_names = [d.strftime("%a").upper() for d in plan_week]
    for i, dname in enumerate(day_names):
        ax.axvline(n + i * D, color="#2a2a2e", lw=0.7)
        note = (day_notes or {}).get(i, "")
        label = dname if not note else f"{dname}\n{note}"
        ax.text(n + i * D + D / 2, hi, label, color="#9a8a60", fontsize=7.5 if note else 8,
                ha="center", va="top", family="monospace")

    # Event marker — edge ticks only (never a full-height line through candles)
    if event_day in plan_week:
        di = plan_week.index(event_day)
        frac = event["frac_fut"] if sp["fut"] else event["frac_cash"]
        xf = n + di * D + frac * D
        tick = (hi - lo) * 0.035
        ax.plot([xf, xf], [hi - tick, hi], color="#c084fc", lw=1.6, solid_capstyle="butt",
                clip_on=False, zorder=8)
        ax.plot([xf, xf], [lo, lo + tick], color="#c084fc", lw=1.6, solid_capstyle="butt",
                clip_on=False, zorder=8)
        ax.text(xf, hi + (hi - lo) * 0.012, event["label"], color="#c084fc", fontsize=8,
                ha="center", va="bottom", family="monospace", clip_on=False)

    # Actual candles + per-day labels
    by_day = {i: [] for i in range(ND)}
    if not actual.empty:
        for ts, row in actual.iterrows():
            d = ts.date()
            if d not in plan_week:
                continue
            by_day[plan_week.index(d)].append((ts, row))

    days_with_actual = set()
    for di, rows in by_day.items():
        if not rows:
            continue
        days_with_actual.add(di)
        is_event = plan_week[di] == event_day
        for j, (ts, row) in enumerate(rows):
            x = n + di * D + (j + 0.5) * (D / max(len(rows), 1))
            o, h, l, c = float(row.Open), float(row.High), float(row.Low), float(row.Close)
            if is_event:
                col = TODAY_UP if c >= o else TODAY_DN
            else:
                col = ACTUAL_UP if c >= o else ACTUAL_DN
            w = max(0.35, 0.7 * (D / max(len(rows), 1)) * 0.85)
            ax.vlines(x, l, h, color=col, lw=0.9, zorder=5)
            ax.add_patch(plt.Rectangle((x - w / 2, min(o, c)), w, max(abs(c - o), 1e-6),
                                       color=col, ec="#ffffff" if not is_event else TODAY_UP,
                                       lw=0.35, zorder=5))
        # Day hi / lo / close label (clean, above or below the day's range)
        day_hi = max(float(r.High) for _, r in rows)
        day_lo = min(float(r.Low) for _, r in rows)
        day_last = float(rows[-1][1].Close)
        x_mid = n + di * D + D / 2
        tag = f"{day_names[di]} hi {day_hi:g}  lo {day_lo:g}  c {day_last:g}"
        # Park day stats at the floor of the plot, staggered slightly per day so
        # neighboring boxes never stack on top of each other.
        y_lab = lo + (hi - lo) * (0.012 + 0.018 * (di % 2))
        ax.text(x_mid, y_lab, tag, color="#c8c0a8", fontsize=6.0, ha="center", va="bottom",
                family="monospace", zorder=6,
                bbox=dict(boxstyle="round,pad=0.12", fc="#0b0b0d", ec="#333", alpha=0.88))

        if is_event and rows:
            day_df = pd.DataFrame(
                [{"Open": r.Open, "High": r.High, "Low": r.Low, "Close": r.Close} for _, r in rows],
                index=[t for t, _ in rows])
            hi_row = day_df.High.idxmax()
            hi_px = float(day_df.High.max())
            last_px = float(day_df.Close.iloc[-1])
            j_hi = list(day_df.index).index(hi_row)
            x_hi = n + di * D + (j_hi + 0.5) * (D / max(len(rows), 1))
            ax.annotate(f"session high {hi_px:g}", xy=(x_hi, hi_px),
                        xytext=(x_hi + 1.2, hi_px + (hi - lo) * 0.03),
                        color=TODAY_UP, fontsize=7, family="monospace",
                        arrowprops=dict(arrowstyle="->", color=TODAY_UP, lw=0.8))
        # Friday selloff callout on last day with actuals if down hard
        if di == 4 and rows:
            day_hi = max(float(r.High) for _, r in rows)
            day_lo = min(float(r.Low) for _, r in rows)
            day_last = float(rows[-1][1].Close)
            if day_last < day_hi - (hi - lo) * 0.08:
                ax.annotate(f"Fri selloff → {day_last:g}",
                            xy=(n + di * D + D * 0.85, day_last),
                            xytext=(n + di * D + D * 0.35, day_lo - (hi - lo) * 0.08),
                            color=BEAR_ZONE_C, fontsize=7, family="monospace",
                            arrowprops=dict(arrowstyle="->", color=BEAR_ZONE_C, lw=0.8))

    # Plan paths — ONLY across day columns that have NO actual bars (lines off candles).
    # X must be strictly increasing (charts never move backward in time). Same target
    # levels, same order, same day-slot assignments — only frac within a day is monotonic.
    empty_days = [i for i in range(ND) if i not in days_with_actual]
    if empty_days:
        # Anchor price = last actual close (or hist last), but X starts inside the
        # first EMPTY day column — never on a candle (Everett: lines off candles).
        if days_with_actual:
            last_di = max(days_with_actual)
            last_rows = by_day[last_di]
            anchor_px = float(last_rows[-1][1].Close)
        else:
            anchor_px = last
        anchor_x = n + empty_days[0] * D + 0.08 * D
        for path, c, lab in ((sp["bull"], S, "bull path"), (sp["bear"], R, "bear path")):
            if not path:
                continue
            slots = empty_days
            # Day assignment (unchanged): proportional index into empty slots
            day_for = []
            for i in range(len(path)):
                if len(slots) == 1:
                    day_for.append(slots[0])
                else:
                    idx = min(int(i * len(slots) / max(len(path), 1)), len(slots) - 1)
                    day_for.append(slots[idx])
            counts = Counter(day_for)
            seen = Counter()
            xs = [anchor_x]
            ys = [anchor_px]
            prev_x = anchor_x
            for i, px in enumerate(path):
                di = day_for[i]
                local = seen[di]
                seen[di] += 1
                n_local = counts[di]
                if len(slots) == 1:
                    frac = (i + 1) / (len(path) + 0.5)
                elif n_local == 1:
                    frac = 0.55
                else:
                    # strictly increasing within the assigned day (no modulo wrap)
                    frac = 0.2 + 0.6 * (local / (n_local - 1))
                x = n + di * D + frac * D
                if x <= prev_x:
                    x = prev_x + max(0.25, D * 0.04)
                xs.append(x)
                ys.append(px)
                prev_x = x
            ax.plot(xs, ys, color=c, ls="--", lw=1.8, marker="o", ms=3.5, label=lab, zorder=3)
    else:
        # Fully mapped week — no path lines through candles; show legend stubs only
        ax.plot([], [], color=S, ls="--", lw=1.8, label="bull path (done)")
        ax.plot([], [], color=R, ls="--", lw=1.8, label="bear path (done)")

    ax.plot([], [], color=ACTUAL_UP, lw=2, label="plan-week actual")
    ax.plot([], [], color=TODAY_UP, lw=2, label="event day")
    ax.plot([], [], color="#ffb000", lw=2, label="prior week")

    sc = None
    if not actual.empty and z and sp["bull"] and sp["bear"]:
        # frozen_sc: keep the last published scorecard (forecast zones are never graded before they trade)
        sc = frozen_sc or _scorecard(actual, key, sp, zones, event_day)
        if sc:
            day_lines = []
            for d in sc["days"]:
                mark = " ★" if d["event"] else ""
                day_lines.append(
                    f"{d['date'][5:]}{mark}  hi {d['hi']:g}  lo {d['lo']:g}  c {d['last']:g}")
            title = box_title or ("PLAN vs ACTUAL" if mode == "actual" else "WEEK PLAN")
            box = (f"{title}\n"
                   f"bull zone {sc['phase1_zone'][0]:g}–{sc['phase1_zone'][1]:g}: {sc['phase1']} "
                   f"(hi {sc['phase1_high']:g})\n"
                   f"bear zone {sc['phase2_zone'][0]:g}–{sc['phase2_zone'][1]:g}: {sc['phase2']} "
                   f"(lo {sc['low']:g})\n"
                   + "\n".join(day_lines) +
                   f"\npath={sc['path']}  last={sc['last']:g}")
            ax.text(0.01, 0.02, box, transform=ax.transAxes, color="#e6e0cc", fontsize=6.5,
                    family="monospace", va="bottom", ha="left",
                    bbox=dict(boxstyle="round,pad=0.35", fc="#1a1400", ec="#a87400", alpha=0.92))
    elif mode == "plan":
        box = (box_title or "WEEK PLAN") + "\n"
        box += FWD_BOX[0] + "\n"
        if sp["bull"] and sp["bear"]:
            box += f"bull path → {sp['bull'][-1]:g}  ·  bear path → {sp['bear'][-1]:g}\n"
        else:
            box += "levels: awaiting update (no verified map for this week)\n"
        box += FWD_BOX[1]
        ax.text(0.01, 0.02, box, transform=ax.transAxes, color="#e6e0cc", fontsize=7,
                family="monospace", va="bottom", ha="left",
                bbox=dict(boxstyle="round,pad=0.35", fc="#1a1400", ec="#a87400", alpha=0.92))

    ticks = [i for i in range(1, n) if hist.index[i].date() != hist.index[i - 1].date()] + [0]
    ax.set_xticks(sorted(ticks))
    ax.set_xticklabels([hist.index[i].strftime("%a %m/%d") for i in sorted(ticks)], fontsize=7.5)
    ax.set_xlim(-1, xe + 4 * D * 0.85)
    ax.set_ylim(lo - (hi - lo) * 0.04, hi + (hi - lo) * 0.08)
    for s_ in ax.spines.values():
        s_.set_color("#333")
    ax.tick_params(colors="#9a8a60", labelsize=7.5)
    ax.grid(color="#1d1d21", lw=0.5)

    title = sp["title"] + "  ·  PLAN vs ACTUAL  ·  30m bars (PT)"
    ax.text(0.99, 0.98, "PLAN vs ACTUAL" if mode == "actual" else "WEEK PLAN",
            transform=ax.transAxes, color=P, fontsize=9,
            family="monospace", va="top", ha="right", weight="bold")
    ax.set_title(title, color="#ffb000", fontsize=10, loc="left", family="monospace")
    ax.legend(loc="upper left", fontsize=7, facecolor="#111114", edgecolor="#333", labelcolor="#ddd")
    fig.tight_layout()
    os.makedirs(os.path.dirname(out_path) or ".", exist_ok=True)
    fig.savefig(out_path, facecolor=fig.get_facecolor())
    plt.close(fig)
    return out_path, sc


def _snap_paths_to_zones(spec, zones):
    for k, sp in spec.items():
        z = zones.get(k)
        if not z or not sp["bull"] or not sp["bear"]:
            continue
        sp["bull"] = list(sp["bull"])
        sp["bear"] = list(sp["bear"])
        mid_b = (z["bull"][0] + z["bull"][1]) / 2
        mid_e = (z["bear"][0] + z["bear"][1]) / 2
        sp["bull"][-1] = mid_b
        sp["bear"][-1] = mid_e


def main():
    _snap_paths_to_zones(PRIOR_SPEC, PRIOR_ZONES)
    # Forward paths end on sourced targets (not snapped to zone midpoints).

    arch_date = dt.date(2026, 11, 10)
    # Bot input first (build_daily copies it to daily/ only after charts run), so a new
    # session never overwrites the previous session's archive folder.
    plan_json = next((c for c in (HERE.parent / "inputs" / "plan.json", SITE / "daily" / "plan.json") if c.exists()),
                     SITE / "daily" / "plan.json")
    if plan_json.exists():
        try:
            arch_date = dt.date.fromisoformat(json.loads(plan_json.read_text())["date"])
        except Exception:
            pass
    arch = Path(OUT) / arch_date.isoformat()
    arch.mkdir(parents=True, exist_ok=True)

    wdir = SITE / "weekly" / "charts"
    prior_dir = wdir / "prior"
    plan_dir = wdir / "plan"
    for d in (wdir, prior_dir, plan_dir):
        d.mkdir(parents=True, exist_ok=True)

    scores = {}
    failures = []
    # 1) Last week PLAN vs ACTUAL (Nov 30–Dec 4)
    print("=== PRIOR WEEK PLAN vs ACTUAL ===")
    for k, sp in PRIOR_SPEC.items():
        try:
            p, sc = chart(k, sp, PRIOR_WEEK, PRIOR_ZONES, PRIOR_EVENT,
                          out_path=str(prior_dir / f"{k}.png"),
                          day_notes=PRIOR_DAY_NOTES,
                          mode="actual",
                          box_title=PRIOR_BOX_TITLE)
            print("prior", p)
            shutil.copy(p, wdir / f"{k}.png")  # default weekly charts = last week actual
            if sc:
                scores[k] = sc
        except Exception as e:
            msg = f"prior FAILED {k}: {e}"
            print(msg, flush=True)
            failures.append(msg)

    # 2) This week PLAN (Dec 7–11) — forward paths on empty days
    print("=== FORWARD WEEK PLAN ===")
    fwd_scores = {}
    # FREEZE_SCORECARD=1: re-draw levels/paths but keep the published plan-week scorecard as-is
    frozen = {}
    if os.environ.get("FREEZE_SCORECARD") == "1":
        try:
            frozen = json.loads((SITE / "daily" / "scorecard.json").read_text(encoding="utf-8")).get("symbols_plan") or {}
        except (OSError, ValueError):
            frozen = {}
    for k, sp in FWD_SPEC.items():
        try:
            p, sc = chart(k, sp, PLAN_WEEK_FWD, FWD_ZONES, FWD_EVENT,
                          out_path=str(plan_dir / f"{k}.png"),
                          day_notes=FWD_DAY_NOTES,
                          mode="plan",
                          box_title=FWD_BOX_TITLE,
                          frozen_sc=frozen.get(k))
            print("plan", p)
            shutil.copy(p, Path(OUT) / f"{k}.png")  # daily page = this week's chart (new candles)
            shutil.copy(p, arch / f"{k}.png")
            if sc:
                fwd_scores[k] = sc
        except Exception as e:
            msg = f"plan FAILED {k}: {e}"
            print(msg, flush=True)
            failures.append(msg)

    (SITE / "daily" / "scorecard.json").write_text(json.dumps({
        "date": arch_date.isoformat(),
        "prior_week": [d.isoformat() for d in PRIOR_WEEK],
        "plan_week": [d.isoformat() for d in PLAN_WEEK_FWD],
        "have_actual": bool(scores),
        "symbols_prior": scores,
        "symbols_plan": fwd_scores,
        "note": "Prior week = PLAN vs ACTUAL (cleaned free bars). Plan week = forward paths.",
    }, indent=2), encoding="utf-8")
    try:
        (Path(__file__).resolve().parent.parent / "cache").mkdir(parents=True, exist_ok=True); Path(__file__).resolve().parent.parent.joinpath("cache/fomc_zone_status.json").write_text(
            json.dumps({"prior": scores, "plan": fwd_scores}, indent=2))
    except Exception:
        pass
    print("daily/weekly charts ->", OUT, "archive", arch)
    print("weekly/charts (prior actual) + weekly/charts/plan (Dec 7 forward)")
    if failures:
        print("ERROR: chart build failed for:", "; ".join(failures), flush=True)
        raise SystemExit(1)


if __name__ == "__main__":
    main()
