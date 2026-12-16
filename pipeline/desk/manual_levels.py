"""Attaché manual levels: inputs/research/plans/manual_levels.json, keyed by session date, then symbol.

  {"schema": 1, "sessions": {"YYYY-MM-DD": {"SPY": [{"price": 711.40, "major": false}, ...]}}}

Merged at build time, so regenerating <session>.json from a nightly draft never drops them:
  cc_plans   - PLANS tab for that symbol and session (dedupe 0.15 SPY; a matching level keeps its own tag)
  plan_parse - same merge when it writes <session>.json (render-time merge dedupes again, so no doubles)
  command_center.ladder_rows - ES MAP ladder, SPY prices converted with the page's own SPY -> ES conversion
A missing or malformed file changes nothing."""
from __future__ import annotations
import json
from pathlib import Path

HERE = Path(__file__).resolve().parent
PATH = HERE.parent / "inputs" / "research" / "plans" / "manual_levels.json"
TOL = {"SPY": 0.15, "QQQ": 0.15, "ES": 1.5, "SPX": 1.5}
LABEL = "Attaché level"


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
            out.append({"price": float(r["price"]), "major": bool(r.get("major", False)), "label": str(r.get("label") or LABEL)})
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


def merge_plan(levels: list, session, sym: str, spot=None, data: dict | None = None) -> list:
    """PLANS-tab levels for one symbol with the session's manual levels folded in. Returns a new list, sorted high to low.
    Existing levels are never changed; a manual level within tol of one is skipped (the existing tag stays)."""
    out = [dict(r) for r in levels or []]
    tol = TOL.get(sym, 0.15)
    for m in entries(session, sym, data):
        if match(m["price"], out, tol) is not None:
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
