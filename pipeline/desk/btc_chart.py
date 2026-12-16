"""btc_chart.py - Attaché BTC weekly chart: weekly candles, the "Broadening formation" trendlines and the BTC standing levels,
as one inline SVG (no image files, so it is locked inside the page that carries it).

  python3 btc_chart.py fetch   # refresh step: free weekly BTC-USD bars -> inputs/btc_weekly.json (merge, keeps last good)
  python3 btc_chart.py fit     # print the formation anchors fitted from the stored bars (the stored set is not rewritten)

Formation anchors live in inputs/research/plans/btc_formation.json (set 12/16 from the weekly chart, kept until replaced).
Both lines start at the wide-range red week after the drop off the top: the upper line from its high through the highest
weekly high since, the lower line from its low through the lowest weekly low up to that swing high. The chart runs out to
where the lower line reaches its projection; the upper line's farther projection is noted at its end.
"""
from __future__ import annotations

import html as _h
import json
import sys
import time
import urllib.request
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
BARS = HERE.parent / "inputs" / "btc_weekly.json"
FORMATION = HERE.parent / "inputs" / "research" / "plans" / "btc_formation.json"
URL = "https://2d45ab.feed.invalid/v8/finance/chart/BTC-USD?range=2y&interval=1wk&includePrePost=false"
UA = {"User-Agent": "Mozilla/5.0"}
LABEL = "Broadening formation"
START = "2025-09-01"   # first candle drawn (before the top)
W, H = 780, 520
PAD_L, PAD_R, PAD_T, PAD_B = 8, 132, 14, 30
Y_LO, Y_HI = 32000.0, 130000.0
SHORT = {"downside target": "target", "final level": "final"}  # chart tags; the table carries the full tag


# ---------------------------------------------------------------- data
def fetch() -> list:
    last = None
    for i in range(3):
        try:
            r = json.loads(urllib.request.urlopen(urllib.request.Request(URL, headers=UA), timeout=25).read())["chart"]["result"][0]
            q = r["indicators"]["quote"][0]
            out = []
            for k, t in enumerate(r["timestamp"]):
                o, hi, lo, c = q["open"][k], q["high"][k], q["low"][k], q["close"][k]
                if None in (o, hi, lo, c):
                    continue
                d = datetime.fromtimestamp(t, timezone.utc).date()
                wk = (d - timedelta(days=d.weekday())).isoformat()  # week of Monday (a live partial week folds in)
                if out and out[-1][0] == wk:
                    p = out[-1]
                    out[-1] = [wk, p[1], max(p[2], round(hi, 2)), min(p[3], round(lo, 2)), round(c, 2)]
                else:
                    out.append([wk, round(o, 2), round(hi, 2), round(lo, 2), round(c, 2)])
            if len(out) < 20:
                raise RuntimeError("short history")
            return out
        except Exception as ex:  # noqa: BLE001
            last = ex
            time.sleep(2 + 2 * i)
    raise RuntimeError(f"weekly bars: {last}")


def load_bars(path: Path | None = None) -> list:
    try:
        d = json.loads(Path(path or BARS).read_text(encoding="utf-8"))
        return [list(b) for b in d.get("bars") or []]
    except Exception:
        return []


def merge(old: list, new: list) -> list:
    """Week-keyed merge: new bars replace the same week, old weeks are kept, the set never shrinks."""
    by = {b[0]: b for b in old}
    for b in new:
        by[b[0]] = b
    return [by[k] for k in sorted(by)]


def save_bars(bars: list, path: Path | None = None) -> None:
    p = Path(path or BARS)
    p.write_text(json.dumps({"symbol": "BTC-USD", "interval": "1wk",
                             "asof": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"), "bars": bars},
                            separators=(",", ":")) + "\n", encoding="utf-8")


def load_formation(path: Path | None = None) -> dict | None:
    try:
        return json.loads(Path(path or FORMATION).read_text(encoding="utf-8"))
    except Exception:
        return None


# ---------------------------------------------------------------- geometry
def _d(s) -> date:
    return s if isinstance(s, date) else date.fromisoformat(str(s)[:10])


def fit(bars: list, start_week: str) -> dict:
    """Anchors from weekly bars: start week high/low, highest high after it, lowest low between them."""
    i0 = next(i for i, b in enumerate(bars) if b[0] == start_week)
    s = bars[i0]
    after = bars[i0 + 1:]
    ub = max(after, key=lambda b: b[2])
    lb = min([b for b in after if b[0] <= ub[0]], key=lambda b: b[3])
    return {"upper": {"a": {"week": s[0], "price": s[2]}, "b": {"week": ub[0], "price": ub[2]}},
            "lower": {"a": {"week": s[0], "price": s[3]}, "b": {"week": lb[0], "price": lb[3]}}}


def line_at(ln: dict, when) -> float:
    a, b = ln["a"], ln["b"]
    da, db = _d(a["week"]), _d(b["week"])
    slope = (b["price"] - a["price"]) / (db - da).days
    return a["price"] + slope * (_d(when) - da).days


def reach_date(ln: dict, target: float) -> date:
    """Date the projected line reaches target."""
    a, b = ln["a"], ln["b"]
    da, db = _d(a["week"]), _d(b["week"])
    slope = (b["price"] - a["price"]) / (db - da).days
    return da + timedelta(days=round((target - a["price"]) / slope))


# ---------------------------------------------------------------- render
def _fmt(v: float) -> str:
    return f"{v:,.0f}" if float(v).is_integer() else f"{v:,.2f}"


def svg(bars: list, levels: list, form: dict | None, spot=None) -> str:
    """Inline SVG: weekly candles from START, formation lines to their projections, standing levels as horizontal lines."""
    bars = [b for b in bars if b[0] >= START]
    if not bars:
        return ""
    x0 = _d(bars[0][0])
    x1 = _d(bars[-1][0]) + timedelta(days=42)
    ends = {}
    if form:
        for k in ("upper", "lower"):
            ln = form.get(k) or {}
            if ln.get("proj"):
                ends[k] = reach_date(ln, float(ln["proj"]))
        if ends.get("lower"):  # right edge: where the lower line reaches its projection; a farther upper target is noted
            x1 = max(x1, ends["lower"] + timedelta(days=14))
    span = (x1 - x0).days
    pw, ph = W - PAD_L - PAD_R, H - PAD_T - PAD_B
    cw = max(2.0, pw * 7 / span * 0.62)

    def X(dd) -> float:
        return PAD_L + pw * ((_d(dd) - x0).days + 3.5) / span

    def Y(p) -> float:
        return PAD_T + ph * (Y_HI - float(p)) / (Y_HI - Y_LO)

    o = [f'<svg class="btcw" viewBox="0 0 {W} {H}" xmlns="http://www.w3.org/2000/svg" role="img" '
         f'aria-label="BTC weekly chart with {LABEL.lower()} and Attaché standing levels" '
         f'font-family="monospace" font-size="10" style="width:100%;height:auto;display:block">'
         f'<rect width="{W}" height="{H}" fill="#0d0f12"/>']
    for p in range(40000, 130001, 10000):
        o.append(f'<line x1="{PAD_L}" x2="{W - PAD_R}" y1="{Y(p):.1f}" y2="{Y(p):.1f}" stroke="#1f242b"/>'
                 f'<text x="{PAD_L + 2}" y="{Y(p) - 2:.1f}" fill="#555">{p // 1000}k</text>')
    m = None
    for b in bars:  # month ticks
        d = _d(b[0])
        if d.month != m and d.month in (1, 4, 7, 10):
            o.append(f'<text x="{X(d):.1f}" y="{H - 10}" fill="#666" text-anchor="middle">{d.strftime("%b %y")}</text>')
        m = d.month
    for b in bars:
        _, op, hi, lo, cl = b
        col = "#3fb950" if cl >= op else "#e5534b"
        x = X(b[0])
        o.append(f'<line x1="{x:.1f}" x2="{x:.1f}" y1="{Y(hi):.1f}" y2="{Y(lo):.1f}" stroke="{col}"/>'
                 f'<rect x="{x - cw / 2:.1f}" y="{Y(max(op, cl)):.1f}" width="{cw:.1f}" height="{max(1.0, abs(Y(op) - Y(cl))):.1f}" fill="{col}"/>')
    # standing levels
    lab_y = []
    below = []
    for r in sorted(levels, key=lambda r: -r["price"]):
        p = r["price"]
        tag = r.get("tag") or ""
        if p < Y_LO or p > Y_HI:
            below.append(r)
            continue
        side_up = spot is not None and p >= float(spot)
        col = "#e5534b" if side_up else "#3fb950" if spot is not None else "#c9a227"
        dash = ' stroke-dasharray="2 3"' if tag else ""
        y = Y(p)
        o.append(f'<line class="lvl" data-p="{p}" x1="{PAD_L}" x2="{W - PAD_R}" y1="{y:.1f}" y2="{y:.1f}" stroke="{col}" stroke-opacity=".75"{dash}/>')
        ty = y + 3
        for u in lab_y:
            if abs(ty - u) < 11:
                ty = u + 11
        lab_y.append(ty)
        t = _fmt(p) + (" · " + SHORT.get(tag, tag) if tag else "")
        o.append(f'<text x="{W - PAD_R + 4}" y="{ty:.1f}" fill="{col}">{_h.escape(t)}</text>')
    if below:
        t = "below chart: " + " · ".join(_fmt(r["price"]) + (f" {r['tag']}" if r.get("tag") else "") for r in below)
        o.append(f'<text x="{PAD_L + 30}" y="{H - PAD_B + 6:.1f}" fill="#3fb950">↓ {_h.escape(t)}</text>')
    # formation
    if form:
        for k, col in (("upper", "#f5a623"), ("lower", "#f5a623")):
            ln = form.get(k) or {}
            if not ln.get("a"):
                continue
            a, b = ln["a"], ln["b"]
            end = min(ends.get(k) or x1, x1)
            pe = line_at(ln, end)
            far = ends.get(k) and ends[k] > x1
            o.append(f'<line class="bf" x1="{X(a["week"]):.1f}" y1="{Y(a["price"]):.1f}" x2="{X(b["week"]):.1f}" y2="{Y(b["price"]):.1f}" stroke="{col}" stroke-width="1.6"/>'
                     f'<line class="bf" x1="{X(b["week"]):.1f}" y1="{Y(b["price"]):.1f}" x2="{X(end):.1f}" y2="{Y(pe):.1f}" stroke="{col}" stroke-width="1.4" stroke-dasharray="6 4"/>'
                     f'<circle cx="{X(a["week"]):.1f}" cy="{Y(a["price"]):.1f}" r="2.5" fill="{col}"/><circle cx="{X(b["week"]):.1f}" cy="{Y(b["price"]):.1f}" r="2.5" fill="{col}"/>'
                     f'<text x="{X(end):.1f}" y="{Y(pe) + (-5 if k == "upper" else 12):.1f}" fill="{col}" text-anchor="end">{_fmt(round(pe))}'
                     + (f' → {_fmt(float(ln["proj"]))} ~{ends[k].strftime("%b %y")}' if far else "") + '</text>')
        u = form["upper"]
        lw = form["lower"]
        mid = _d(lw["a"]["week"]) + (_d(lw["b"]["week"]) - _d(lw["a"]["week"])) / 2
        o.append(f'<text x="{X(mid):.1f}" y="{Y(line_at(lw, mid)) + 16:.1f}" fill="#f5a623" font-size="12" font-weight="700" text-anchor="middle">{LABEL}</text>')
    if spot is not None:
        y = Y(spot)
        o.append(f'<line x1="{PAD_L}" x2="{W - PAD_R}" y1="{y:.1f}" y2="{y:.1f}" stroke="#fff" stroke-opacity=".5" stroke-dasharray="1 2"/>'
                 f'<rect x="{W - PAD_R - 62}" y="{y - 7:.1f}" width="60" height="13" fill="#fff"/>'
                 f'<text x="{W - PAD_R - 32}" y="{y + 3:.1f}" fill="#000" text-anchor="middle">{float(spot):,.0f}</text>')
    o.append("</svg>")
    return "".join(o)


def chart_html(levels: list, spot=None, bars: list | None = None, form: dict | None = None) -> str:
    """Chart block for the BTC standing-levels section; empty when no bars are stored (never breaks the page)."""
    bars = load_bars() if bars is None else bars
    form = load_formation() if form is None else form
    s = svg(bars, levels, form, spot)
    if not s:
        return ""
    thru = _d(bars[-1][0])
    cap = (f"BTC weekly · candles through the week of {thru.month}/{thru.day}"
           + (f" · {LABEL.lower()} set {_d(form['set']).month}/{_d(form['set']).day}, lines projected" if form and form.get("set") else ""))
    return f'<div class="btcchart" id="btc-chart">{s}<div class="nt">{_h.escape(cap)}</div></div>'


def main(argv) -> int:
    cmd = argv[1] if len(argv) > 1 else "fetch"
    if cmd == "fetch":
        old = load_bars()
        try:
            new = fetch()
        except Exception as ex:  # noqa: BLE001
            print(f"btc_chart: fetch failed, keeping {len(old)} stored weeks ({ex})")
            return 0
        bars = merge(old, new)
        save_bars(bars)
        print(f"btc_chart: {len(bars)} weeks through {bars[-1][0]}")
        return 0
    if cmd == "fit":
        f = load_formation() or {}
        start = ((f.get("upper") or {}).get("a") or {}).get("week")
        print(json.dumps(fit(load_bars(), start), indent=1))
        return 0
    print(__doc__)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv))
