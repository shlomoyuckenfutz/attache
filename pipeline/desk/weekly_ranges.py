"""Attaché weekly ranges: inputs/research/plans/weekly_ranges.json (sibling of manual_levels.json).

  {"schema": 1, "ranges": [{"valid_from": "YYYY-MM-DD", "valid_through": "YYYY-MM-DD",
                            "SPY": {"expected": [lo, hi], "outer": [lo, hi]},
                            "QQQ": {"expected": [lo, hi], "outer": [lo, hi]}}]}

Kept outside <session>.json, so regenerating a session from the nightly draft never drops them. Merged at build time:
  cc_plans              - PLANS SPY and QQQ tabs, plus the /ES and /NQ tabs as converted values
  command_center ladder - ES MAP ladder, SPY values converted with the page's own SPY -> ES conversion
A range shows only when the plan's session is between valid_from and valid_through (inclusive) and the target session
is not after valid_through, so it never shows from the session after valid_through on. Missing file = nothing shown."""
from __future__ import annotations
import html, json
from datetime import date
from pathlib import Path

HERE = Path(__file__).resolve().parent
PATH = HERE.parent / "inputs" / "research" / "plans" / "weekly_ranges.json"
LABELS = (("expected", "Weekly expected range"), ("outer", "Weekly outer band"))
E = lambda s: html.escape(str(s), quote=True)


def load(path: Path | None = None) -> dict:
    try:
        d = json.loads(Path(path or PATH).read_text(encoding="utf-8"))
        return d if isinstance(d, dict) else {}
    except Exception:
        return {}


def _day(x):
    try:
        return date.fromisoformat(str(x)[:10])
    except Exception:
        return None


def active(session, target=None, data: dict | None = None) -> dict | None:
    """The range entry valid for plan session 'session', or None. 'target' is the target session right now."""
    s = _day(session)
    if s is None:
        return None
    d = load() if data is None else data
    for r in d.get("ranges") or []:
        a, b = _day(r.get("valid_from")), _day(r.get("valid_through"))
        if a is None or b is None or not (a <= s <= b):
            continue
        t = _day(target) if target is not None else None
        if t is not None and t > b:
            continue
        return r
    return None


def pairs(entry: dict, sym: str) -> list:
    """[(key, label, lo, hi)] for one symbol, skipping malformed pairs."""
    out = []
    v = (entry or {}).get(sym) or {}
    for key, lab in LABELS:
        try:
            lo, hi = float(v[key][0]), float(v[key][1])
        except Exception:
            continue
        if lo > hi:
            lo, hi = hi, lo
        out.append((key, lab, lo, hi))
    return out


def nq_per_qqq(inst: dict) -> float | None:
    """QQQ -> NQ ratio from the plan's own paired NQ/QQQ lines (same label on both tabs), median. None if no pair."""
    nq = (inst or {}).get("NQ") or {}
    qq = (inst or {}).get("QQQ") or {}
    by = {}
    for r in qq.get("levels") or []:
        try:
            by.setdefault(str(r.get("label") or "").strip().lower(), []).append(float(r["price"]))
        except Exception:
            pass
    rs = []
    for r in nq.get("levels") or []:
        lab = str(r.get("label") or "").strip().lower()
        if lab and len(by.get(lab, [])) == 1 and by[lab][0]:
            try:
                rs.append(float(r["price"]) / by[lab][0])
            except Exception:
                pass
    if not rs:
        return None
    rs.sort()
    return rs[len(rs) // 2]


def card(rows: list, fmt, until: str = "", stale_ms: int | None = None) -> str:
    """Small PLANS card: rows = [(label, lo, hi, note)]."""
    if not rows:
        return ""
    trs = "".join(f'<tr><td>{E(lab)}</td><td class="r">{E(fmt(lo))}–{E(fmt(hi))}</td>'
                  + (f'<td class="sm mut">{E(note)}</td>' if note else "") + "</tr>" for lab, lo, hi, note in rows)
    st = f' data-stale="{int(stale_ms)}" data-old=""' if stale_ms else ""
    return (f'<div class="card pl-wk"{st}><h3>WEEKLY RANGES{(" · " + E(until)) if until else ""}</h3>'
            f'<table class="kv">{trs}</table></div>')
