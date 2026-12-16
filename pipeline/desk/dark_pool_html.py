"""Render the SPY Dark Pool levels table (purple). Single source: site data/spy_dark_pool.json."""
import json, html
from pathlib import Path

SITE_DATA = Path(__file__).resolve().parent.parent.parent / "data" / "spy_dark_pool.json"  # repo data/
FALLBACK = Path(__file__).resolve().parent / "es_levels" / "darkpool_levels.json"
SPY_PER_SPX = 0.0997
ES_MINUS_SPX = 34.5

def load():
    if SITE_DATA.exists():
        return json.loads(SITE_DATA.read_text())
    cfg = json.loads(FALLBACK.read_text())
    levels = cfg.get("levels", [])
    rows = []
    for spy in levels:
        spx = round(spy / SPY_PER_SPX, 2)
        rows.append({"spy": spy, "spx": spx, "es": round(spx + ES_MINUS_SPX, 2)})
    return {"label": "Dark Pool", "levels": levels, "rows": rows,
            "convert": {"spy_per_spx": SPY_PER_SPX, "es_minus_spx": ES_MINUS_SPX}}

BOARD = Path(__file__).resolve().parent.parent / "inputs" / "positioning" / "board.json"  # current closes, rebuilt every refresh

def current_spy_spot(d):
    """SPY price used to split minor lines into resistances (above) and supports (below).
    spy_dark_pool.json's own spot can be days old, so prefer the positioning board's latest SPY close when that board
    is at least as new as the dark-pool file. Falls back to the file's spot only when no newer close exists."""
    try:
        b = json.loads(BOARD.read_text(encoding="utf-8"))
        spy = (b.get("close") or {}).get("SPY")
        if isinstance(spy, (int, float)) and str(b.get("asof") or "")[:10] >= str(d.get("updated") or "")[:10]:
            return float(spy)
    except Exception:
        pass
    return d.get("spot")


def section_html():
    d = load()
    rows = d.get("rows") or []
    conv = d.get("convert") or {}
    asof = conv.get("asof") or (conv.get("closes") or {}).get("asof")
    basis_lbl = f" ({html.escape(conv['label'])})" if conv.get("label") else (f" ({html.escape(_md(asof))} basis)" if asof else "")
    if not rows and d.get("levels"):
        for spy in d["levels"]:
            spx = round(spy / SPY_PER_SPX, 2)
            rows.append({"spy": spy, "spx": spx, "es": round(spx + ES_MINUS_SPX, 2)})
    def trs(rs):
        return "".join(
            f'<tr><td class="dp-spy">{html.escape(_fmt(r["spy"]))}</td>'
            f'<td>{html.escape(_fmt(r["spx"]))}</td>'
            f'<td>{html.escape(_fmt(r["es"]))}</td></tr>'
            for r in rs
        )
    # majors first: lines tagged minor sit in a collapsed drop-down, resistances and supports apart (no tag = major)
    minors = [r for r in rows if r.get("tier") == "minor"]
    rows = [r for r in rows if r.get("tier") != "minor"]
    tr = trs(rows)
    mn = ""
    # the line list is carried until a new print replaces it; show its own date so it does not read as current
    upd = str(d.get("updated") or "")[:10]
    updated_lbl = ""
    if upd:
        try:
            from datetime import date as _date
            wd = _date.fromisoformat(upd).strftime("%a")
            updated_lbl = f" · lines current through {wd} {html.escape(_md(upd))} close"
            try:  # older than the last close the refresh has: say "as of", never "current"
                last = str((json.loads(BOARD.read_text(encoding="utf-8")) or {}).get("asof") or "")[:10]
            except Exception:
                last = ""
            if last and upd < last:
                updated_lbl = f" · awaiting update · lines as of {wd} {html.escape(_md(upd))} (not confirmed since)"
        except ValueError:
            updated_lbl = f" · lines current through {html.escape(upd)}"
    if minors:
        spot = current_spy_spot(d)
        def tbl(ttl, rs):
            return (f'<div><h4>{ttl} ({len(rs)})</h4><table class="dp-tbl"><thead><tr><th>SPY</th><th>SPX</th><th>ES</th></tr></thead>'
                    f'<tbody>{trs(rs)}</tbody></table></div>') if rs else ""
        up = [r for r in minors if spot is None or r["spy"] > spot]
        dn = [r for r in minors if spot is not None and r["spy"] <= spot]
        mn = f'<details class="mn"><summary>Minor levels ({len(minors)}){updated_lbl}</summary>{tbl("Resistances", up)}{tbl("Supports", dn)}</details>'
    return (
        '<section class="sec" id="spy-dark-pool-levels">'
        '<h2 style="background:#a855f7;color:#fff">SPY Dark Pool levels' + (html.escape(updated_lbl) if "awaiting update" in updated_lbl else "") + '</h2>'
        '<p>Purple <b style="color:#c084fc">Dark Pool</b> set on SPY. '
        + (f'SPX = SPY × <b>{conv["spx_per_spy"]:.4f}</b>' if conv.get("spx_per_spy") else f'SPX = SPY ÷ <b>{_g(conv.get("spy_per_spx", SPY_PER_SPX))}</b>') +
        f' · ES = SPX + <b>{_g(conv.get("es_minus_spx", ES_MINUS_SPX))}</b>{basis_lbl}. '
        '</p>'
        '<div class="dp-wrap"><table class="dp-tbl">'
        '<thead><tr><th>SPY</th><th>SPX</th><th>ES</th></tr></thead>'
        f'<tbody>{tr}</tbody></table></div>{mn}</section>'
    )

def _g(x):
    return html.escape(f"{float(x):g}")

def _md(iso):
    try:
        y, m, dd = str(iso).split("-")
        return f"{int(m)}/{int(dd)}"
    except ValueError:
        return str(iso)

def _fmt(x):
    try:
        return f"{float(x):.2f}"
    except (TypeError, ValueError):
        return str(x)

CSS = """
.dp-wrap{overflow:auto;margin:4px 0 2px}
.dp-tbl{border-collapse:collapse;width:100%;max-width:420px;font-variant-numeric:tabular-nums}
.dp-tbl th,.dp-tbl td{border:1px solid #333;padding:4px 10px;text-align:right}
.dp-tbl th{color:#c084fc;background:#1a1024;font-size:11px;letter-spacing:.08em;text-align:center}
.dp-tbl td{color:#e6e0cc}
.dp-tbl td.dp-spy{color:#c084fc;font-weight:600}
.dp-tbl tr:nth-child(even) td{background:#0c0812}
.mn{margin-top:6px;border-top:1px dashed #333}.mn>summary{cursor:pointer;color:#ffb000;font-size:11px;letter-spacing:.06em;padding:8px 0;min-height:36px;list-style:none}.mn>summary::-webkit-details-marker{display:none}.mn>summary::before{content:'▸ ';color:#a87400}.mn[open]>summary::before{content:'▾ '}.mn h4{color:#857d6a;font-size:10px;letter-spacing:.12em;text-transform:uppercase;margin:6px 0 2px}
"""
