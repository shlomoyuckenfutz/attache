"""Attaché manual levels: inputs/research/plans/manual_levels.json, keyed by session date, then symbol.

  {"schema": 1, "sessions": {"YYYY-MM-DD": {"SPY": [{"price": 711.40, "major": false}, ...]}}}

Merged at build time, so regenerating <session>.json from a nightly draft never drops them:
  cc_plans   - PLANS tab for that symbol and session (0.15 SPY match: the existing level moves to the manual price and
               keeps its own tag and label; otherwise the manual level is added)
  spy_major  - tag a manual SPY level carries on the ES MAP ladder: the matched SPY plan level's tag, else its own
  plan_parse - same merge when it writes <session>.json (render-time merge dedupes again, so no doubles)
  command_center.ladder_rows - ES MAP ladder, SPY prices converted with the page's own SPY -> ES conversion
A missing or malformed file changes nothing."""
from __future__ import annotations
import json
import re
from pathlib import Path

HERE = Path(__file__).resolve().parent
PATH = HERE.parent / "inputs" / "research" / "plans" / "manual_levels.json"
TOL = {"SPY": 0.15, "QQQ": 0.15, "ES": 1.5, "SPX": 1.5}
LABEL = "Attaché level"
# price-action reference lines (a session / week / overnight high, low or close): a manual level never takes their label
# and never moves their price; it is listed on its own line next to them.
PA_RE = re.compile(r"\b(high|low|close|settle)\b", re.I)


def is_price_action(r: dict) -> bool:
    return bool(PA_RE.search(str(r.get("label") or "")))
DP_LABEL = "Attaché dark pool line"


def load(path: Path | None = None) -> dict:
    try:
        d = json.loads(Path(path or PATH).read_text(encoding="utf-8"))
        return d if isinstance(d, dict) else {}
    except Exception:
        return {}


def entries(session, sym: str, data: dict | None = None) -> list:
    d = load() if data is None else data
    rows = (((d.get("sessions") or {}).get(str(session)[:10]) or {}).get(sym) or [])
    out = []
    for r in rows:
        try:
            dp = bool(r.get("dp", False))
            out.append({"price": float(r["price"]), "major": bool(r.get("major", False)),
                        "label": str(r.get("label") or (DP_LABEL if dp else LABEL)), "dp": dp})
        except Exception:
            continue
    return out


def _dist(p: float, r: dict) -> float:
    lo = float(r["price"])
    hi = float(r["hi"]) if r.get("hi") is not None else lo
    if lo > hi: lo, hi = hi, lo
    return 0.0 if lo <= p <= hi else min(abs(p - lo), abs(p - hi))


def match(p: float, levels: list, tol: float):
    """Nearest existing level within tol (a zone matches anywhere inside it or within tol of its edges), else None."""
    best = None
    for r in levels or []:
        try:
            d = _dist(p, r)
        except Exception:
            continue
        if d <= tol + 1e-9 and (best is None or d < best[0]):
            best = (d, r)
    return best[1] if best else None


def _is_zone(r: dict) -> bool:
    return r.get("hi") is not None and float(r["hi"]) != float(r["price"])


def merge_plan(levels: list, session, sym: str, spot=None, data: dict | None = None) -> list:
    """PLANS-tab levels for one symbol with the session's manual levels folded in. Returns a new list, sorted high to low.
    A manual level within tol of an existing single-price level moves that level to the manual price; the existing level
    keeps its tag, label and side. A manual level inside (or within tol of) a zone leaves the zone as it is. Otherwise the
    manual level is added with its own tag."""
    out = [dict(r) for r in levels or []]
    tol = TOL.get(sym, 0.15)
    for m in entries(session, sym, data):
        hit = match(m["price"], [r for r in out if not is_price_action(r) and r.get("major_by") != "manual"], tol)
        if hit is not None:
            if not _is_zone(hit):
                hit["price"] = m["price"]
            continue
        if any(r.get("major_by") == "manual" and abs(float(r["price"]) - m["price"]) <= tol + 1e-9 for r in out):
            continue
        if spot is not None:
            side = "resistance" if m["price"] >= spot else "support"
        else:  # no price: follow the side of the nearest existing level
            near = min(out, key=lambda r: _dist(m["price"], r), default=None)
            side = (near or {}).get("side") or "resistance"
        out.append({"price": m["price"], "hi": None, "label": m["label"], "side": side,
                    "major": m["major"], "major_by": "manual"})
    out.sort(key=lambda r: -float(r["price"]))
    return out


def spy_plan_levels(session) -> list:
    """SPY levels from the plans hand-off <session>.json (empty when missing)."""
    try:
        d = json.loads((PATH.parent / f"{str(session)[:10]}.json").read_text(encoding="utf-8"))
        return ((d.get("instruments") or {}).get("SPY") or {}).get("levels") or []
    except Exception:
        return []


def spy_major(m: dict, session, plan_levels: list | None = None) -> bool:
    """Major flag for a manual SPY level on the ES ladder: the tag of the SPY plan level it matches within 0.15
    (kept when that level was moved to the manual price), otherwise the manual level's own tag."""
    lv = spy_plan_levels(session) if plan_levels is None else plan_levels
    hit = match(m["price"], [r for r in lv or [] if r.get("major_by") != "manual"], TOL["SPY"])
    if hit is not None:
        return bool(hit.get("major", True))
    return bool(m["major"])


def dp_entries(data: dict | None = None) -> list:
    """All manual dark pool lines (entries flagged "dp": true, symbol SPY) across sessions, one per price."""
    d = load() if data is None else data
    out = {}
    for sess in (d.get("sessions") or {}):
        for e in entries(sess, "SPY", d):
            if e["dp"]:
                out.setdefault(round(e["price"], 2), e)
    return [out[k] for k in sorted(out, reverse=True)]
