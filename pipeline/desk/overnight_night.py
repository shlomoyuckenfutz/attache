#!/usr/bin/env python3
"""ATTACHÉ OVERNIGHT night plan panel (top of the Overnight page): bias, major levels with bias side and reaction
path, minor levels in a drop-down. Built by build_overnight.py on every refresh.

Inputs
  pipeline/inputs/overnight_lean.json          Attaché lean for one session (/ES, exact prices; wins any close level)
  pipeline/inputs/research/YYYY-MM-DD.json     Research sweep hand-off for the session (levels ES/NQ/SPY/QQQ with
                                              type, label, reaction, major; bias; plan)
  pipeline/inputs/research/plans/YYYY-MM-DD.json  Research desk plan (instruments ES/NQ/... with levels, bull/bear, bias)
  pipeline/inputs/spy_dark_pool.json           dark pool lines (used only when confirmed through the prior session)
The session is the trading day that the overnight session belongs to (the Globex open at 15:00 PT starts the next
trading day). A slot with nothing dated for that session renders as waiting; older sessions are never shown."""
import json, os, re
from datetime import date, datetime, timedelta
from pathlib import Path
from html import escape as e
from zoneinfo import ZoneInfo

R = Path(__file__).resolve().parent
INP = Path(os.environ.get("ORB_INPUTS", R.parent / "inputs"))
PT = ZoneInfo("America/Los_Angeles")
WINDOW = 100.0  # sweep levels within 100 /ES pts of the lean's range sit in the main lists; farther ones fold below
TOL = {"ES": 1.5, "NQ": 6.0, "SPY": 0.15, "QQQ": 0.15, "SPX": 1.5}


def _j(p):
    try:
        return json.loads(Path(p).read_text(encoding="utf-8"))
    except Exception:
        return None


def _next_wd(d):
    d = d + timedelta(days=1)
    while d.weekday() >= 5:
        d += timedelta(days=1)
    return d


def _prev_wd(d):
    d = d - timedelta(days=1)
    while d.weekday() >= 5:
        d -= timedelta(days=1)
    return d


PREP_HOUR = 13  # from 1:00 PM PT the page carries the upcoming overnight session (opens 3:00 PM PT)


def session_for(now=None):
    """Trading day the overnight plan on the page is for. From 13:00 PT on a weekday the page switches to the session
    that opens at 15:00 PT (the next trading day) and keeps it until 13:00 PT the next weekday. Weekends carry Monday."""
    now = now or datetime.now(PT)
    d = now.date()
    if d.weekday() >= 5:
        return _next_wd(d)
    if now.hour < PREP_HOUR:
        return d if d.weekday() < 5 else _next_wd(d)
    return _next_wd(d)


def _dl(d):
    d = date.fromisoformat(str(d)[:10])
    return f"{d.strftime('%a')} {d.month}/{d.day}"


def conv():
    import sys
    sys.path.insert(0, str(R))
    import live_conv
    return live_conv.load(save=False)


def _num(v):
    try:
        return float(v)
    except Exception:
        return None


def research_levels(sess):
    """Research sweep levels for the session, per instrument, or None when no hand-off dated for it exists."""
    out, bias, paths, found, notes = {}, {}, {}, [], {}
    s = sess.isoformat()
    a = _j(INP / "research" / f"{s}.json")
    if a and str(a.get("session_date", ""))[:10] == s and not a.get("stale"):
        found.append(f"research/{s}.json")
        for sym, lv in (a.get("levels") or {}).items():
            for l in lv or []:
                p = _num(l.get("price"))
                if p is None or l.get("stale"):
                    continue
                z = l.get("zone") or []
                out.setdefault(sym, []).append({
                    "price": p, "hi": _num(z[1]) if len(z) == 2 else None, "side": l.get("type") or "",
                    "label": l.get("label") or "", "reaction": l.get("reaction") or "",
                    "major": bool(l.get("major")), "src": "sweep"})
        b = a.get("bias") or {}
        if b.get("summary"):
            bias["ES"] = b["summary"]
        pl = a.get("plan") or {}
        if pl.get("direction") and "ES" not in bias:
            bias["ES"] = pl["direction"]
        if pl.get("bull_path") or pl.get("bear_path"):
            bp = pl.get("bull_path")
            paths["ES"] = {"bull": " → ".join(bp) if isinstance(bp, list) else (bp or ""),
                           "bear": pl.get("bear_path") if isinstance(pl.get("bear_path"), str) else " → ".join(pl.get("bear_path") or [])}
    p = _j(INP / "research" / "plans" / f"{s}.json")
    if p and str(p.get("session_date", ""))[:10] == s:
        found.append(f"research/plans/{s}.json")
        for sym, ins in (p.get("instruments") or {}).items():
            for l in ins.get("levels") or []:
                pr = _num(l.get("price"))
                if pr is None:
                    continue
                rows = out.setdefault(sym, [])
                if any(abs(r["price"] - pr) < 1e-9 for r in rows):
                    continue
                rows.append({"price": pr, "hi": _num(l.get("hi")), "side": l.get("side") or "",
                             "label": l.get("label") or "", "reaction": l.get("reaction") or "",
                             "major": bool(l.get("major")), "src": "plan"})
            if ins.get("bias") and sym not in bias:
                bias[sym] = ins["bias"]
            if (ins.get("bull") or ins.get("bear")) and sym not in paths:
                paths[sym] = {"bull": ins.get("bull") or "", "bear": ins.get("bear") or ""}
            for n in ins.get("notes") or []:
                if str(n).lower().startswith("overnight"):
                    notes.setdefault(sym, str(n))
    for k in list(bias):
        if k != "ES":
            bias.pop(k)  # the Overnight page carries /ES and /NQ only
    for k in list(paths):
        if k not in ("ES", "NQ"):
            paths.pop(k)
    if not found:
        return None
    return {"levels": out, "bias": bias, "paths": paths, "files": found, "notes": notes}


def dark_pool(sess):
    """Dark pool lines only when confirmed through the session before the overnight session's prior day, else None."""
    d = _j(INP / "spy_dark_pool.json")
    if not d:
        return None
    conf = sorted((d.get("confirmed") or {}).keys())
    last = conf[-1] if conf else str(d.get("updated") or "")[:10]
    need = _prev_wd(sess).isoformat()  # prior trading day's close
    if not last or last < need:
        return {"waiting": True, "last": last}
    c = conv()
    import sys
    sys.path.insert(0, str(R))
    import live_conv
    rows = []
    for l in d.get("levels") or []:
        spy = _num(l.get("spy"))
        if spy is None:
            continue
        rows.append({"spy": spy, "es": round(live_conv.es_of_spy(spy, c), 2), "spx": round(live_conv.spx_of_spy(spy, c), 2),
                     "major": (l.get("tier") == "major"), "note": l.get("note") or "", "status": l.get("status") or ""})
    return {"waiting": False, "last": last, "rows": rows}


def merge(lean_rows, feed_rows, tol, yields=None):
    """Lean prices stay exact. A feed level within tol (or inside a lean zone) is folded into the lean level.
    yields maps a feed price to the lean price it gives way to (e.g. 7010 -> 7016), whatever the distance."""
    out = [dict(r, lean=True, folded=[]) for r in lean_rows]
    extra = []
    yields = {float(k): float(v) for k, v in (yields or {}).items()}
    for f in feed_rows:
        hit = None
        y = next((v for k, v in yields.items() if abs(k - f["price"]) < 1e-6), None)
        if y is not None:
            hit = next((r for r in out if abs(r["price"] - y) < 1e-6), None)
        for r in out if hit is None else []:
            lo, hi = r["price"], r.get("hi") or r["price"]
            if lo - tol <= f["price"] <= hi + tol:
                hit = r
                break
        if hit is not None:
            hit["folded"].append(f["price"])
        else:
            extra.append(dict(f, lean=False, folded=[]))
    return out, extra


def _fp(v, d=2):
    return f"{v:,.{d}f}"


def _lean_fp(v):
    """Attaché lean prices as given: whole numbers without decimals."""
    return f"{v:,.0f}" if float(v).is_integer() else f"{v:,.2f}"


REACT = {"hold-below": "holds below", "reclaim-above": "reclaim above", "reject": "rejection", "close-above": "close above",
         "back-above": "back above", "back-test-then-reject": "back-test then rejection", "reclaim-and-hold": "reclaim and hold",
         "wait-flush-reclaim": "wait for a flush and reclaim"}


def human_reaction(x):
    """'hold-below-short / reclaim-above-long' -> 'Holds below: short · Reclaim above: long'."""
    x = str(x or "").strip()
    if not x or not re.fullmatch(r"[a-z\-]+(\s*/\s*[a-z\-]+)*", x):
        return x
    out = []
    for part in [q.strip() for q in x.split("/") if q.strip()]:
        m = re.match(r"^(.*?)-(long|short)(-lower-odds)?$", part)
        if not m:
            out.append(part.replace("-", " "))
            continue
        verb = REACT.get(m.group(1), m.group(1).replace("-", " "))
        out.append(f"{verb[:1].upper()}{verb[1:]}: {m.group(2)}" + (" (lower odds)" if m.group(3) else ""))
    return " · ".join(out)


def _lvl(v, hi=None):
    return _fp(v) + (f"–{_fp(hi)}" if hi else "")


SIDE_TXT = {"support": "SUPPORT", "resistance": "RESISTANCE", "gatekeeper": "GATEKEEPER", "pivot": "PIVOT"}


def _side(s):
    return SIDE_TXT.get(str(s).lower(), str(s).upper() or "—")


def _table(rows, c, sym="ES"):
    import sys
    sys.path.insert(0, str(R))
    import live_conv
    es = sym == "ES"
    h = [f'<table class="nl"><tr><th class="n">/{sym}</th>' + ('<th class="n">SPX</th>' if es else "") +
         '<th>SIDE</th><th>LEVEL</th><th>REACTION ON TOUCH</th></tr>']
    for r in rows:
        tag = ' <span class="tg out">ATTACHÉ LEAN</span>' if r.get("lean") else ""
        role = r.get("role") or r.get("label") or ""
        if r.get("supporting") and "supporting" not in role.lower():
            role = "Supporting · " + role
        react = r.get("reaction") or ""
        if not r.get("lean") and not react:
            react = default_reaction(r)
        if not r.get("lean"):
            react = human_reaction(react)
        hi = r.get("hi")
        fmt = _lean_fp if r.get("lean") else _fp
        px = f'<td class="n b">{fmt(r["price"]) + ("–" + fmt(hi) if hi else "")}</td>'
        spx = ""
        if es:
            spx = f'<td class="n">{_fp(live_conv.spx_of_es(r["price"], c))}' + (f'–{_fp(live_conv.spx_of_es(hi, c))}' if hi else "") + '</td>'
        side = str(r.get("side") or "").lower()
        h.append(f'<tr>{px}{spx}<td><span class="sd {e(side)}">{e(_side(side))}</span></td>'
                 f'<td class="wr">{e(role)}{tag}</td><td class="wr">{e(react) or "—"}</td></tr>')
    h.append("</table>")
    return "".join(h)


CSS = """
.np{border:1px solid var(--amb2);background:#070707;padding:8px 10px;margin-bottom:10px;color:var(--txt)}
.np h2{margin:0 0 6px}.np .bias{font-size:13px;color:#fff;border-left:3px solid var(--amb);padding:4px 8px;margin:4px 0 6px;background:#0d0a00;white-space:normal}
.np .path{color:var(--amb);font-weight:700;margin:2px 0 6px}.np h3{font-size:11px;letter-spacing:2px;color:var(--amb);margin:8px 0 3px;border-bottom:1px solid var(--amb2)}
.np table.nl{width:100%;border-collapse:collapse}.np table.nl td,.np table.nl th{padding:3px 6px;border-bottom:1px solid #141414;vertical-align:top}
.np td.wr{white-space:normal}.np .sd{font-size:10px;font-weight:700;padding:0 4px;color:#000;background:var(--mut)}
.np .sd.support{background:var(--up)}.np .sd.resistance{background:var(--dn)}.np .sd.gatekeeper{background:var(--amb)}
.np details.minor{margin-top:6px;border:1px solid var(--ln2);padding:4px 8px}.np details.minor summary{cursor:pointer;color:var(--amb);font-weight:700;letter-spacing:1px}
.np .wait{color:var(--amb);border:1px dashed var(--amb2);padding:4px 8px;margin:4px 0;white-space:normal}
.np .cols{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}.np .cols>div{min-width:0;overflow-x:auto}
@media(max-width:900px){.np .cols{grid-template-columns:minmax(0,1fr)}}
"""


def _standing(sym, c):
    """Attaché standing levels block for one futures symbol (manual_levels.json "standing"); never breaks the page."""
    try:
        import sys
        sys.path.insert(0, str(R))
        import manual_levels as ML
        # Overnight keeps the BTC LEVELS table but not the BTC broadening-formation chart (Everett 12/16);
        # Command Center STANDING LEVELS still shows the chart.
        return ML.standing_block(sym, ML.board_quote(sym), c, ML.fut_conv(), show_chart=False)
    except Exception:
        return ""


def _yield_standing(rows, sym):
    try:
        import sys
        sys.path.insert(0, str(R))
        import manual_levels as ML
        return ML.drop_yielded(rows, sym)
    except Exception:
        return rows


def build(now=None):
    sess = session_for(now)
    c = conv()
    lean = _j(INP / "overnight_lean.json") or {}
    lean_ok = str(lean.get("session", ""))[:10] == sess.isoformat()
    res = research_levels(sess)
    parts = [f'<section class="np"><h2>TONIGHT\'S OVERNIGHT PLAN · {_dl(sess).upper()} SESSION <span class="m" style="letter-spacing:0;font-weight:400">· opens 3:00 PM PT {_dl(_prev_wd(sess))}</span></h2>']

    ymap = {float(k): float(v) for k, v in ((lean.get("yields") or {}) if lean_ok else {}).items()}

    def yielded(txt):
        for k, v in ymap.items():
            txt = re.sub(r"(?<![\d,.])" + re.escape(f"{k:.0f}") + r"(?!\d|[.,]\d)", f"{v:.0f}", txt)
        return txt

    # ---- bias
    parts.append('<h3>BIAS</h3>')
    if lean_ok and lean.get("bias"):
        parts.append(f'<div class="bias"><b>ATTACHÉ LEAN · /ES</b><br>{e(lean["bias"])}</div>')
    if res and res["bias"]:
        for sym, b in res["bias"].items():
            parts.append(f'<div class="bias"><b>PLAN BIAS · /{e(sym)}</b><br>{e(yielded(b))}</div>')
    if not (lean_ok and lean.get("bias")) and not (res and res["bias"]):
        parts.append(f'<div class="wait">Waiting for tonight\'s plan and bias ({_dl(sess)} session).</div>')
    if lean_ok and lean.get("path"):
        pth = " → ".join(_fp(x, 0) for x in lean["path"])
        parts.append(f'<div class="path">REACTION PATH · /ES: {pth}</div>')
    if res:
        for sym, p in res["paths"].items():
            bits = []
            if p.get("bull"): bits.append(f'<span class="up">BULL</span> {e(yielded(p["bull"]))}')
            if p.get("bear"): bits.append(f'<span class="dn">BEAR</span> {e(yielded(p["bear"]))}')
            if bits:
                parts.append(f'<div class="q"><i>/{e(sym)} PLAN PATHS</i> ' + " · ".join(bits) + '</div>')

    # ---- /ES levels
    lean_rows = []
    if lean_ok:
        for l in lean.get("levels") or []:
            lean_rows.append({"price": float(l["es"]), "hi": _num(l.get("hi")), "side": l.get("side"), "role": l.get("role"),
                              "reaction": l.get("reaction"), "major": bool(l.get("major"))})
    feed_es = _yield_standing(list(((res or {}).get("levels") or {}).get("ES") or []), "ES")  # standing prices win
    kept, extra = merge(lean_rows, feed_es, TOL["ES"], lean.get("yields") if lean_ok else None)
    dd = {float(x) for x in ((lean.get("dropdown") or []) if lean_ok else [])}
    for r in extra:
        if any(abs(r["price"] - x) < 1e-6 for x in dd):
            r["major"] = False
            r["supporting"] = True
    win = None
    if lean_rows:
        lp = [r["price"] for r in lean_rows]
        win = (min(lp) - WINDOW, max(lp) + WINDOW)
    far = [r for r in extra if win and not (win[0] <= r["price"] <= win[1])]
    near = [r for r in extra if r not in far]
    # with an Attaché lean for the session, the lean levels are the majors; plan levels support them in the drop-down
    if lean_rows:
        for r in near:
            if r.get("major"):
                r["supporting"] = True
        majors = sorted(kept, key=lambda r: -r["price"])
        majors = [r for r in majors if r.get("major")]
        minors = sorted([r for r in kept if not r.get("major")] + near, key=lambda r: -r["price"])
    else:
        majors = sorted([r for r in kept + near if r.get("major")], key=lambda r: -r["price"])
        minors = sorted([r for r in kept + near if not r.get("major")], key=lambda r: -r["price"])
    far_major = sorted([r for r in far if r.get("major")], key=lambda r: -r["price"])
    far_minor = sorted([r for r in far if not r.get("major")], key=lambda r: -r["price"])
    parts.append('<h3>/ES LEVELS · MAJOR</h3>')
    parts.append(_table(majors, c) if majors else f'<div class="wait">Waiting for tonight\'s /ES levels ({_dl(sess)} session).</div>')
    if res is None:
        wait_note = f'<div class="wait">Waiting for tonight\'s plan levels from the {_dl(sess)} plan; more minor levels will be added here when it lands.</div>'
    else:
        wait_note = ""
    far_html = ""
    if far_major or far_minor:
        far_html = (f'<details class="minor"><summary>PLAN LEVELS FARTHER FROM PRICE ({len(far_major) + len(far_minor)})</summary>'
                    + (('<div class="m">MAJOR</div>' + _table(far_major, c)) if far_major else "")
                    + (('<div class="m">MINOR</div>' + _table(far_minor, c)) if far_minor else "") + '</details>')
    # resistance / support listing (lean), so 7058 is plainly listed as resistance
    if lean_ok:
        rr = sorted([r for r in lean_rows if r["side"] in ("resistance",)], key=lambda r: -r["price"])
        ss = sorted([r for r in lean_rows if r["side"] in ("support",)], key=lambda r: -r["price"])
        gg = [r for r in lean_rows if r["side"] == "gatekeeper"]
        def li(rs):
            return " · ".join(f'<b>{_fp(r["price"], 0)}</b> <span class="m">(SPX {_fp(c_spx(r["price"], c))}{", minor" if not r["major"] else ", major"})</span>' for r in rs) or "—"
        parts.append('<div class="cols" style="margin-top:6px"><div><h3>RESISTANCE · ATTACHÉ LEAN</h3><div>' + li(rr) + '</div></div>'
                     '<div><h3>SUPPORT · ATTACHÉ LEAN</h3><div>' + li(ss) + '</div>'
                     + ('<div style="margin-top:3px"><span class="sd gatekeeper">GATEKEEPER</span> ' + " · ".join(f'<b>{_fp(r["price"],0)}</b> <span class="m">(SPX {_fp(c_spx(r["price"], c))})</span>' for r in gg) + '</div>' if gg else "")
                     + '</div></div>')

    minor_html = (f'<details class="minor"><summary>MINOR &amp; SUPPORTING LEVELS · /ES ({len(minors)})</summary>'
                  + (_table(minors, c) if minors else "") + wait_note + '</details>')
    parts.append(minor_html)
    parts.append(far_html)
    parts.append(_standing("ES", c))  # standing /ES levels sit alongside tonight's path, never replace it

    # ---- /NQ
    parts.append('<h3>/NQ LEVELS</h3>')
    nq = _yield_standing([dict(r) for r in (((res or {}).get("levels") or {}).get("NQ") or [])], "NQ")
    nq_note = ((res or {}).get("notes") or {}).get("NQ", "")
    for r in nq:
        if not r.get("reaction"):
            r["reaction"] = nq_reaction(r["price"], nq_note)
    if nq:
        nm = sorted([r for r in nq if r.get("major")], key=lambda r: -r["price"])
        nn = sorted([r for r in nq if not r.get("major")], key=lambda r: -r["price"])
        parts.append('<div class="m">MAJOR</div>' + _table([dict(r, lean=False) for r in nm], c, "NQ"))
        if nn:
            parts.append(f'<details class="minor"><summary>MINOR LEVELS · /NQ ({len(nn)})</summary>' + _table([dict(r, lean=False) for r in nn], c, "NQ") + '</details>')
    else:
        parts.append(f'<div class="wait">Waiting for tonight\'s /NQ overnight levels ({_dl(sess)} session).</div>')
    parts.append(_standing("NQ", c))

    # ---- /RTY and /CL standing levels
    for sym, h in (("RTY", "/RTY LEVELS · RUSSELL"), ("CL", "/CL LEVELS · CRUDE")):
        blk = _standing(sym, c)
        if blk:
            parts.append(f'<h3>{h}</h3>' + blk)

    # ---- BTC standing levels
    blk = _standing("BTC", c)
    if blk:
        parts.append('<h3>BTC LEVELS</h3>' + blk)

    # ---- sweep plan
    parts.append(f'<h3>{_dl(sess).upper()} PLAN</h3>')
    if res:
        parts.append(f'<div class="m">{_dl(sess)} plan loaded.</div>' + "".join(f'<div class="q"><i>/{e(k)} OVERNIGHT</i> {e(yielded(v))}</div>' for k, v in (res.get("notes") or {}).items() if k in ("ES", "NQ")))
    else:
        parts.append(f'<div class="wait">Waiting for tonight\'s plan ({_dl(sess)} session).</div>')

    # ---- dark pool
    parts.append('<h3>DARK POOL LEVELS</h3>')
    dp = dark_pool(sess)
    if dp and not dp["waiting"]:
        rows = sorted(dp["rows"], key=lambda r: -r["spy"])
        mj = [r for r in rows if r["major"]]
        mn = [r for r in rows if not r["major"]]
        def dpt(rs):
            return ('<table class="nl"><tr><th class="n">SPY</th><th class="n">SPX</th><th class="n">/ES</th><th>NOTE</th></tr>'
                    + "".join(f'<tr><td class="n b">{_fp(r["spy"])}</td><td class="n">{_fp(r["spx"])}</td><td class="n">{_fp(r["es"])}</td><td class="wr">{e(r["note"])}</td></tr>' for r in rs) + '</table>')
        parts.append(f'<div class="m">Lines confirmed through {_dl(dp["last"])} close.</div>' + dpt(mj))
        if mn:
            parts.append(f'<details class="minor"><summary>MINOR DARK POOL LEVELS ({len(mn)})</summary>{dpt(mn)}</details>')
    else:
        last = (dp or {}).get("last")
        parts.append(f'<div class="wait">Waiting for tonight\'s dark pool levels ({_dl(sess)} session)'
                     + (f'; the current line list is confirmed only through {_dl(last)} close and is not shown as tonight\'s.' if last else '.') + '</div>')

    parts.append(f'<div class="m" style="margin-top:6px">SPX = /ES − {c["es_minus_spx"]:.2f}; SPX = SPY × {c["spx_per_spy"]:.4f} ({e(c.get("label", ""))}). Attaché lean prices are exact.</div>')
    parts.append('</section>')
    try:
        import manual_levels as ML
        css = CSS + ML.STANDING_CSS
    except Exception:
        css = CSS
    return "".join(parts), css


NQ_REACTIONS = {
    26646.25: "Key level. A first touch is likely to stall; only a hold above opens fresh highs, a rejection sends it back to 26,451.",
    26451.00: "Buyers favored while held. A loss of 26,451 opens 26,062.",
    26062.00: "Next support below 26,451.",
}


def nq_reaction(price, note):
    for k, v in NQ_REACTIONS.items():
        if abs(k - price) < 0.01:
            return v
    return ""


def default_reaction(r):
    side = str(r.get("side") or "").lower()
    lab = str(r.get("label") or "").lower()
    if abs(r["price"] - 6958.0) < 0.01 and not r.get("lean"):
        return "Major floor: bulls must hold. Losing 6958 hands the night to sellers."
    if abs(r["price"] - 6987.0) < 0.01 and not r.get("lean"):
        return "Support shelf: buyers favored while above. A fast break waits for a dip under 6987 and a reclaim before buying."
    if "lose" in lab or "loss" in lab:
        return "Watch for a loss on a break."
    if side == "resistance":
        return "Resistance: rejection keeps price below; a hold above opens the next level up."
    if side == "support":
        return "Support: a hold keeps the bid; a loss opens the next level down."
    if side == "pivot":
        return "Pivot: hold above favors buyers, loss favors sellers."
    return ""


def c_spx(es, c):
    import sys
    sys.path.insert(0, str(R))
    import live_conv
    return live_conv.spx_of_es(es, c)
