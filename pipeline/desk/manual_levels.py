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



# ---------------------------------------------------------------- standing levels (no session, no expiry)
# manual_levels.json "standing": {"ES": [{"price": 7187, "major": true}, ...], "NQ": [...], "RTY": [...], "CL": [...], "BTC": [...]}
# An entry may carry "tag" ("downside target", "final level"), shown after the label.
# Kept until replaced by hand. Exact prices, labeled "Attaché level", never a price-action label. Where a feed or plan
# level sits within STANDING_TOL of one, the standing price wins (the feed row yields to it).
STANDING_TOL = {"ES": 1.5, "NQ": 6.0, "RTY": 1.0, "CL": 0.10, "QQQ": 0.15, "BTC": 50.0}
STANDING_BAND = 0.025  # "within reach": within 2.5% of price, plus always the nearest level above and below
ETF = {"NQ": "QQQ", "RTY": "IWM"}
BOARD = HERE / "es_levels" / "overnight.json"
FUT_CONV = HERE.parent / "inputs" / "conv_fut_live.json"
NAMES = {"ES": "/ES", "NQ": "/NQ", "RTY": "/RTY (Russell)", "CL": "/CL (crude)", "BTC": "BTC"}
DEC = {"ES": 2, "NQ": 2, "RTY": 1, "CL": 2}


def standing(sym: str, data: dict | None = None) -> list:
    """Standing levels for a futures symbol, high to low, each {"price", "major", "label", "standing": True}."""
    d = load() if data is None else data
    out = []
    for r in ((d.get("standing") or {}).get(sym) or []):
        try:
            out.append({"price": float(r["price"]), "major": bool(r.get("major", True)), "label": LABEL, "standing": True,
                        "tag": str(r.get("tag") or "")})
        except Exception:
            continue
    out.sort(key=lambda r: -r["price"])
    return out


def split_near(levels: list, spot, band: float = STANDING_BAND):
    """-> (near, far), both high to low. near = levels within band of spot plus the nearest one above and below.
    With no price, every level counts as near (nothing is hidden on a guess)."""
    lv = sorted(levels, key=lambda r: -float(r["price"]))
    if spot is None:
        return lv, []
    spot = float(spot)
    up = [r for r in lv if r["price"] >= spot]
    dn = [r for r in lv if r["price"] < spot]
    keep = {id(r) for r in lv if abs(r["price"] - spot) <= spot * band}
    if up:
        keep.add(id(up[-1]))
    if dn:
        keep.add(id(dn[0]))
    return [r for r in lv if id(r) in keep], [r for r in lv if id(r) not in keep]


def standing_hit(price, sym: str, data: dict | None = None, label: str = ""):
    """The standing price a feed / plan level yields to (within STANDING_TOL), else None. Price-action lines
    (a session high, low, close or settle) never yield: they keep their own real price and line."""
    if label and PA_RE.search(str(label)):
        return None
    try:
        p = float(price)
    except Exception:
        return None
    tol = STANDING_TOL.get(sym, 0.0)
    best = None
    for s in standing(sym, data):
        d = abs(s["price"] - p)
        if d <= tol + 1e-9 and (best is None or d < best[0]):
            best = (d, s["price"])
    return best[1] if best else None


def drop_yielded(rows: list, sym: str, key: str = "price", label_key: str = "label", data: dict | None = None) -> list:
    """Feed / plan rows minus the ones that yield to a standing level (the standing line carries that price)."""
    return [r for r in rows or [] if standing_hit(r.get(key), sym, data, str(r.get(label_key) or r.get("note") or r.get("role") or "")) is None]


def merge_standing_plan(levels: list, sym: str, spot=None, data: dict | None = None) -> list:
    """PLANS-tab merge: a single-price plan level within tol moves to the standing price and keeps its own tag;
    otherwise the standing level is added (major when within reach of price, else folded as minor)."""
    out = [dict(r) for r in levels or []]
    st = standing(sym, data)
    near, _ = split_near(st, spot)
    nid = {r["price"] for r in near}
    tol = STANDING_TOL.get(sym, 0.0)
    for m in st:
        hit = match(m["price"], [r for r in out if not is_price_action(r) and r.get("major_by") not in ("manual", "standing")], tol)
        if hit is not None:
            if not _is_zone(hit):
                hit["price"] = m["price"]
            continue
        side = ("resistance" if m["price"] >= float(spot) else "support") if spot is not None else "resistance"
        out.append({"price": m["price"], "hi": None, "label": LABEL, "side": side,
                    "major": m["price"] in nid, "major_by": "standing"})
    out.sort(key=lambda r: -float(r["price"]))
    return out


def board_quote(sym: str, path: Path | None = None):
    """Live futures quote from the refresh run's cross-asset board (es_levels/overnight.json): {"last", "asof", "stale"}
    or None. asof is the board's own stamp ("MM/DD HH:MM" ET)."""
    try:
        d = json.loads(Path(path or BOARD).read_text(encoding="utf-8"))
    except Exception:
        return None
    for g in d.get("groups") or []:
        for r in g.get("rows") or []:
            if r.get("code") == sym and (r.get("q") or {}).get("last") is not None:
                q = r["q"]
                return {"last": float(q["last"]), "asof": str(q.get("asof") or ""), "stale": bool(q.get("stale"))}
    return None


def asof_pt(asof_et: str) -> str:
    """'12/16 16:50' (ET) -> '12/16 1:50 PM PT'."""
    try:
        from datetime import datetime
        from zoneinfo import ZoneInfo
        md, hm = asof_et.split()
        mo, dy = (int(x) for x in md.split("/"))
        h, mi = (int(x) for x in hm.split(":"))
        now = datetime.now(ZoneInfo("America/New_York"))
        t = datetime(now.year - (1 if mo > now.month else 0), mo, dy, h, mi, tzinfo=ZoneInfo("America/New_York"))
        return t.astimezone(ZoneInfo("America/Los_Angeles")).strftime("%-m/%-d %-I:%M %p PT")
    except Exception:
        return asof_et


def fut_conv(path: Path | None = None) -> dict:
    """Futures -> ETF ratios (inputs/conv_fut_live.json, written by fut_conv.py each refresh): {"NQ": {"per_etf", "label"}, ...}."""
    try:
        d = json.loads(Path(path or FUT_CONV).read_text(encoding="utf-8"))
        return d if isinstance(d, dict) else {}
    except Exception:
        return {}


def etf_of(sym: str, price: float, fc: dict | None):
    r = ((fc or {}).get(sym) or {}).get("per_etf")
    return price / float(r) if r else None


STANDING_CSS = (".stl{margin:8px 0;border:1px solid var(--ln2,#333);padding:6px 8px}.stl h4{margin:0 0 4px;font-size:12px;letter-spacing:1px;color:var(--amb,#f5a623)}"
                ".stl h4 small{color:var(--mut,#999);font-weight:400;letter-spacing:0;margin-left:6px}.stl table{border-collapse:collapse;width:100%;font-size:12px}"
                ".stl th,.stl td{padding:2px 6px;text-align:right;border-bottom:1px solid var(--ln2,#2a2a2a)}.stl th:nth-child(2),.stl td:nth-child(2){text-align:left}"
                ".stl tr.px td{color:var(--txt,#fff);font-weight:700;background:rgba(255,255,255,.05)}.stl .up{color:#e5534b}.stl .dn{color:#3fb950}"
                ".stl .btcchart{margin:4px 0 6px}.stl details{margin-top:4px}.stl summary{cursor:pointer;color:var(--amb,#f5a623);font-size:11px}.stl .nt{color:var(--mut,#999);font-size:11px;margin-top:3px}")


def _f(v, d):
    return f"{v:,.{d}f}"


def _exact(v):
    return f"{v:,.0f}" if float(v).is_integer() else f"{v:,.2f}"


def _btc_chart(levels, spot) -> str:
    """BTC weekly chart (broadening formation + these standing levels) above the BTC table; never breaks the block."""
    try:
        import btc_chart
        return btc_chart.chart_html(levels, spot)
    except Exception:
        return ""


def standing_block(sym: str, quote=None, conv: dict | None = None, fc: dict | None = None, data: dict | None = None,
                   title: str | None = None, show_chart: bool = True) -> str:
    """Compact standing-levels table: levels within reach first (with a price row), farther ones in a drop-down.
    /ES adds SPX and SPY (conv = live_conv dict); /NQ adds QQQ and /RTY adds IWM when a live ratio exists (fc).
    BTC carries the weekly broadening-formation chart above its table unless show_chart=False (Overnight: table only)."""
    import html as _h
    st = standing(sym, data)
    if not st:
        return ""
    spot = quote["last"] if quote else None
    near, far = split_near(st, spot)
    d = DEC.get(sym, 2)
    cols = []
    if sym == "ES" and conv:
        cols = [("SPX", lambda p: p - conv["es_minus_spx"], 2), ("SPY", lambda p: (p - conv["es_minus_spx"]) / conv["spx_per_spy"], 2)]
    elif sym in ETF and ((fc or {}).get(sym) or {}).get("per_etf"):
        cols = [(ETF[sym], lambda p, s=sym: etf_of(s, p, fc), 2)]
    head = (f'<tr><th>{_h.escape(NAMES.get(sym, sym).split()[0])}</th><th>LEVEL</th>' + "".join(f"<th>{c[0]}≈</th>" for c in cols)
            + ('<th>VS PRICE</th>' if spot is not None else "") + '</tr>')

    def tr(r):
        side = ("resistance" if r["price"] >= spot else "support") if spot is not None else ""
        cls = "up" if side == "resistance" else "dn" if side == "support" else ""
        return (f'<tr><td><b>{_f(r["price"], 2) if sym == "BTC" else _exact(r["price"])}</b></td><td>{_h.escape(LABEL)}'
                + (f' · <i>{_h.escape(r["tag"])}</i>' if r.get("tag") else "")
                + (f' · <span class="{cls}">{side}</span>' if side else "") + '</td>'
                + "".join(f'<td>{_f(fn(r["price"]), dd)}</td>' for _, fn, dd in cols)
                + (f'<td class="{cls}">{r["price"] - spot:+,.{d}f}</td>' if spot is not None else "") + '</tr>')

    def tbl(rs, px_row):
        body, done = [], not px_row
        for r in rs:
            if not done and r["price"] < spot:
                body.append(f'<tr class="px"><td>{_f(spot, d)}</td><td>last</td>' + "<td></td>" * len(cols) + '<td></td></tr>')
                done = True
            body.append(tr(r))
        if not done:
            body.append(f'<tr class="px"><td>{_f(spot, d)}</td><td>last</td>' + "<td></td>" * len(cols) + '<td></td></tr>')
        return f'<table>{head}{"".join(body)}</table>'

    if quote:
        sub = f'last {_f(spot, d)} · {asof_pt(quote["asof"])}' + (" · quote delayed" if quote.get("stale") else "")
    else:
        sub = "no live price right now · levels shown without one"
    notes = []
    if sym == "ES" and conv:
        notes.append(f'SPX = /ES − {conv["es_minus_spx"]:.2f}; SPY = SPX ÷ {conv["spx_per_spy"]:.4f} ({conv.get("label", "")}).')
    elif cols:
        x = fc[sym]
        notes.append(f'{ETF[sym]} = {NAMES[sym].split()[0]} ÷ {x["per_etf"]:.4f} ({x.get("label", "")}).')
    elif sym in ETF:
        notes.append(f'{ETF[sym]} equivalents awaiting a live ratio.')
    out = [f'<div class="stl" id="stl-{sym.lower()}"><h4>ATTACHÉ STANDING LEVELS · {_h.escape(NAMES.get(sym, sym))}<small>{_h.escape(sub)}</small></h4>',
           _btc_chart(st, spot) if sym == "BTC" and show_chart else "", tbl(near, spot is not None)]
    if far:
        out.append(f'<details><summary>Farther from price ({len(far)})</summary>{tbl(far, False)}</details>')
    out.append('<div class="nt">Standing levels: exact prices, kept until replaced.' + (" " + _h.escape(" ".join(notes)) if notes else "") + '</div></div>')
    return "".join(out)

