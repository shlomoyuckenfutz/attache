"""Command Center PLANS view: one tab per instrument (/ES, SPX, SPY, /NQ, QQQ, VIX, Gold, BTC), majors first.

Inputs (read-only here):
  inputs/research/plans/YYYY-MM-DD.json   desk plan hand-off written by plan_parse.py (levels with major flags, paths, walls)
  es_levels/plan_quotes.json              last prices + live BTC options walls written by plan_quotes.py each refresh
Staleness, decided here and re-checked in the browser every minute (data-stale = epoch ms):
  - a plan is current only for its own session, until that session's close (+5 min); after that it reads "Last updated <date>"
  - a price is current until it is more than GRACE minutes old *while its market is open*; a closed market keeps its
    last print current until GRACE minutes after the next open. Older prints read "Last updated <time>", muted.
  - an instrument with no plan reads "awaiting update"."""
from __future__ import annotations
import html, json, os
from datetime import date, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

import auto_session as A
import market_calendar as MC

DESK = Path(__file__).resolve().parent
PT = ZoneInfo("America/Los_Angeles")
E = lambda s: html.escape(str(s), quote=True)
ORDER = [("ES", "/ES"), ("SPX", "SPX"), ("SPY", "SPY"), ("NQ", "/NQ"), ("QQQ", "QQQ"), ("VIX", "VIX"), ("GC", "Gold (/GC)"), ("BTC", "BTC")]
FUT = {"ES", "NQ", "GC"}
GRACE = 45  # minutes
DEC = {"ES": 2, "NQ": 2, "SPX": 2, "SPY": 2, "QQQ": 2, "VIX": 2, "GC": 1, "BTC": 0}
DDEC = {"ES": 1, "NQ": 1, "SPX": 1, "SPY": 2, "QQQ": 2, "VIX": 2, "GC": 1, "BTC": 0}


# ------------------------------------------------------------------ calendar
def session_close(d: date) -> datetime:
    """Regular-session close in PT (+5 min, matching auto_session's 1:05 PM roll)."""
    return datetime(d.year, d.month, d.day, tzinfo=PT) + timedelta(minutes=MC.close_minute(d) - 180 + 5)


def session_open(d: date) -> datetime:
    """Regular-session open, 6:30 AM PT, on the session date d."""
    return datetime(d.year, d.month, d.day, 6, 30, tzinfo=PT)


def target_session(now: datetime) -> date:
    d = now.date()
    return d if A.is_td(d) and now < session_close(d) else A.next_td(d)


def is_open(key: str, t: datetime) -> bool:
    t = t.astimezone(PT)
    d, m, wd = t.date(), t.hour * 60 + t.minute, t.weekday()
    if key == "BTC":
        return True
    if key in FUT:  # Sun 3 PM PT to Fri 2 PM PT, daily 2-3 PM PT halt, closed on exchange holidays
        if wd == 5 or (wd == 6 and m < 900) or (wd == 4 and m >= 840) or (wd < 5 and 840 <= m < 900):
            return False
        return d not in A.HOLIDAYS
    if not A.is_td(d):
        return False
    close = MC.close_minute(d) - 180
    lo, hi = (60, close + 240) if key in ("SPY", "QQQ") else (390, close + (15 if key == "VIX" else 0))
    return lo <= m < hi


def price_stale_at(key: str, t_quote: datetime) -> datetime:
    """First open-market minute at least GRACE minutes after the print."""
    t = (t_quote.astimezone(PT) + timedelta(minutes=GRACE)).replace(second=0, microsecond=0)
    for _ in range(60 * 24 * 7):
        if is_open(key, t):
            return t
        t += timedelta(minutes=1)
    return t


def _file_day(p: Path):
    """(session date, parsed json or None). The session date inside the JSON wins; the file name is only a fallback."""
    try:
        d = json.loads(p.read_text(encoding="utf-8"))
    except Exception:
        d = None
    if isinstance(d, dict):
        try:
            return date.fromisoformat(str(d.get("session_date"))[:10]), d
        except Exception:
            pass
    try:
        return date.fromisoformat(p.stem), (d if isinstance(d, dict) else None)
    except ValueError:
        return None, None


def pick_plan(dir_: Path, now: datetime):
    """Newest hand-off whose session is on or before the target session; else one posted early for the session after it.
    The session comes from the JSON's session_date (file name only when that is missing)."""
    tgt = target_session(now)
    files = {}
    for p in sorted(Path(dir_).glob("????-??-??.json")):
        dd, data = _file_day(p)
        if dd is None or data is None:
            continue
        if dd not in files or p.stem == dd.isoformat():
            files[dd] = data
    nxt = A.next_td(tgt)
    past = [d for d in files if d <= tgt]          # the target session, else the newest earlier plan
    ahead = [d for d in files if d > nxt]          # two or more sessions ahead: shown only as "Last updated"
    if past: d = max(past)
    elif nxt in files: d = nxt                    # posted early for the session after the target
    else: d = min(ahead) if ahead else None
    if d is None:
        return None, None
    return files[d], d


def plan_current(plan_day: date, now: datetime) -> bool:
    """Current when the plan is for the target session (today until its close, otherwise the next trading day)
    or for the session after the target session, and only until the plan's own session closes.
    A plan two or more sessions ahead of the target is shown as "Last updated", never as current."""
    if plan_day is None: return False
    tgt = target_session(now)
    return plan_day in (tgt, A.next_td(tgt)) and now < session_close(plan_day)


def plan_phase(plan_day: date, now: datetime) -> str:
    """Where the plan's own session stands against now (PT), judged by the plan's session date:
    'upcoming' before 6:30 AM PT on the plan's session date (tonight's / next plan, not traded yet),
    'live' from 6:30 AM PT on the plan's session date until that session closes,
    'traded' after the plan's session closes (or on a later day),
    'ahead' for a plan two or more sessions ahead that has not traded (shown as "Last updated")."""
    if plan_day is None:
        return "none"
    if now >= session_close(plan_day):
        return "traded"
    if not plan_current(plan_day, now):
        return "ahead"
    return "upcoming" if now < session_open(plan_day) else "live"


def plan_label(plan_day: date, now: datetime) -> str:
    ph = plan_phase(plan_day, now)
    if ph == "upcoming":
        tonight = " (tonight's plan)" if now.astimezone(PT).date() < plan_day else ""
        return f"Plan for {dlab(plan_day)} · upcoming{tonight}"
    if ph == "live":
        return f"Plan for {dlab(plan_day)}"
    return f"Last updated {dlab(plan_day)}"


# ------------------------------------------------------------------ formatting
def fmt(key, x):
    if x is None:
        return "—"
    nd = DEC.get(key, 2)
    if key in ("ES", "NQ") and float(x).is_integer():
        nd = 0
    return f"{float(x):,.{nd}f}"


def lvl_txt(key, r):
    if key == "BTC":  # whole BTC levels stay whole; a standing price like 47,613.26 keeps its cents
        b = lambda x: f"{float(x):,.0f}" if float(x).is_integer() else f"{float(x):,.2f}"
        return b(r["price"]) + (f"–{b(r['hi'])}" if r.get("hi") else "")
    return fmt(key, r["price"]) + (f"–{fmt(key, r['hi'])}" if r.get("hi") else "")


def dlab(d: date):
    return f"{d:%a} {d.month}/{d.day}"


def tlab(t: datetime):
    t = t.astimezone(PT)
    return f"{t:%a} {t.month}/{t.day} {t:%-I:%M %p} PT"


def ms(t: datetime):
    return int(t.timestamp() * 1000)


# ------------------------------------------------------------------ html
def _rows(key, rs, last):
    out = []
    for r in rs:
        dist = ""
        if last is not None:
            ref = r["price"] if not r.get("hi") or last < r["price"] else (r["hi"] if last > r["hi"] else last)
            dv = ref - last
            dist = f'{dv:+,.{DDEC.get(key, 2)}f}'
        cls = "kR" if r["side"] == "resistance" else "kS"
        hi = f' data-hi="{r["hi"]}"' if r.get("hi") else ""
        out.append(f'<tr class="{cls}" data-p="{r["price"]}"{hi}><td class="lv">{E(lvl_txt(key, r))}</td><td>{E(r.get("label") or "")}</td>'
                   f'<td class="r pl-dist {"up" if dist.startswith("+") else "dn"}">{dist}</td></tr>')
    return "".join(out)


def _split(levels):
    res = sorted([r for r in levels if r["side"] == "resistance"], key=lambda r: r["price"])
    sup = sorted([r for r in levels if r["side"] != "resistance"], key=lambda r: -r["price"])
    return res, sup


def _tbl(key, rs, last, empty):
    if not rs:
        return f'<p class="sm mut">{E(empty)}</p>'
    return f'<div class="ux-tw"><table class="t pl-t"><tbody>{_rows(key, rs, last)}</tbody></table></div>'


def panel(key, name, plan, plan_day, q, walls_live, now, weekly=""):
    cur = plan_current(plan_day, now) if plan else False
    phase = plan_phase(plan_day, now) if plan else "none"
    # price line
    last = None
    if q and q.get("last") is not None and q.get("t"):
        tq = datetime.fromtimestamp(int(q["t"]), PT)
        sa = price_stale_at(key, tq)
        con = f'{q["contract"]} · ' if q.get("contract") and q["contract"] not in ("spot",) else ("spot · " if q.get("contract") == "spot" else "")
        old_txt = f'Last updated {E(tlab(tq))} · {E(fmt(key, q["last"]))}'
        if now < sa:
            last = float(q["last"])
            px = (f'<span class="pl-px" data-stale="{ms(sa)}" data-old="{E(old_txt)}">Last <b>{E(fmt(key, q["last"]))}</b>'
                  f' <small>{E(con)}as of {E(tlab(tq))}</small></span>')
        else:
            px = f'<span class="pl-px old">{old_txt}</span>'
    else:
        px = '<span class="pl-px old">Price not posted yet</span>'
    qt = int(q["t"]) * 1000 if q and q.get("t") else 0
    head = f'<div class="pl-h"><b class="pl-n">{E(name)}</b>{px}<span class="pl-live" data-qt="{qt}" hidden></span>'
    if not plan:
        return (f'<div class="pl-p" data-k="{key}" id="pl-{key}" role="tabpanel" hidden>{head}</div>'
                f'<p class="pl-none">awaiting update</p></div>')
    pl_sa = session_close(plan_day)
    pd_old = f"Last updated {dlab(plan_day)}"
    if phase == "upcoming":
        # not traded yet: the browser switches to the live label at 6:30 AM PT on the plan's session date
        head += (f'<span class="pl-d" data-open="{ms(session_open(plan_day))}" data-live="Plan for {E(dlab(plan_day))}"'
                 f' data-stale="{ms(pl_sa)}" data-old="{E(pd_old)}">{E(plan_label(plan_day, now))}</span>')
    elif cur:
        head += f'<span class="pl-d" data-stale="{ms(pl_sa)}" data-old="{E(pd_old)}">Plan for {E(dlab(plan_day))}</span>'
    else:
        head += f'<span class="pl-d old">{E(pd_old)}</span>'
    head += "</div>"
    traded_txt = (f"{pd_old} · that session has traded and the next plan is not posted yet. "
                  f"Shown for reference, not as the current read.")
    if phase == "ahead":
        oldn = (f'<div class="oldn pl-oldn">{E(pd_old)} · this plan is for a later session. '
                f'Shown for reference, not as the current read.</div>')
    elif phase == "upcoming":
        # not traded yet (before 6:30 AM PT on the plan's session date): the note reads upcoming, never traded.
        tonight = " (tonight's plan)" if now.astimezone(PT).date() < plan_day else ""
        oldn = (f'<div class="oldn pl-oldn">Plan for {E(dlab(plan_day))} · upcoming{E(tonight)}. This session has not traded yet.</div>')
    else:
        oldn = f'<div class="oldn pl-oldn">{E(traded_txt)}</div>'
    levels = plan.get("levels") or []
    maj = [r for r in levels if r.get("major", True)]
    mnr = [r for r in levels if not r.get("major", True)]
    mres, msup = _split(maj)
    nres, nsup = _split(mnr)
    body = ""
    if plan.get("bias"):
        body += f'<p class="pl-b">{E(plan["bias"])}</p>'
    if weekly:
        body += weekly
    body += (f'<div class="two pl-lv"><div class="card"><h3>RESISTANCES · MAJOR ({len(mres)})</h3>{_tbl(key, mres, last, "No major resistance in this plan.")}</div>'
             f'<div class="card"><h3>SUPPORTS · MAJOR ({len(msup)})</h3>{_tbl(key, msup, last, "No major support in this plan.")}</div></div>')
    if mnr:
        body += (f'<details class="card esmn pl-mn"><summary>Minor levels ({len(mnr)})</summary><div class="esmn-c">'
                 f'<div><h4>Resistances ({len(nres)})</h4>{_tbl(key, nres, last, "None")}</div>'
                 f'<div><h4>Supports ({len(nsup)})</h4>{_tbl(key, nsup, last, "None")}</div></div></details>')
    else:
        body += '<p class="sm mut pl-nomn">Every level in this plan is major; no minor levels to fold away.</p>'
    bull, bear, notes = plan.get("bull") or "", plan.get("bear") or "", plan.get("notes") or []
    cards = ""
    if bull or bear:
        cards += (f'<div class="card sc upb"><h3>BULL PATH</h3><p class="sm">{E(bull) or "Not posted in this plan."}</p></div>'
                  f'<div class="card sc dnb"><h3>BEAR PATH</h3><p class="sm">{E(bear) or "Not posted in this plan."}</p></div>')
    if notes:
        cards += f'<div class="card sc"><h3>READ</h3><ul class="pr">{"".join(f"<li>{E(n)}</li>" for n in notes)}</ul></div>'
    if not cards:
        cards = '<div class="card sc"><h3>PATHS</h3><p class="sm mut">Paths not posted in this plan.</p></div>'
    w = plan.get("walls") or {}
    wrows = "".join(f'<tr><td>{lab}</td><td>{E(fmt(key, w[k]))}{(" · " + E(w["gamma"]) + " gamma") if k == "flip" and w.get("gamma") else ""}</td></tr>'
                    for k, lab in (("call", "Call wall"), ("put", "Put wall"), ("flip", "Gamma flip")) if w.get(k) is not None)
    wcard = (f'<div class="card"><h3>WALLS · FROM THE PLAN</h3><table class="kv">{wrows}</table></div>' if wrows else
             '<div class="card"><h3>WALLS</h3><p class="sm mut">Walls not posted for this instrument.'
             + (' <a href="../gammamap/">Gamma Map →</a>' if key in ("ES", "SPX") else "") + "</p></div>")
    if key == "BTC" and walls_live and walls_live.get("t"):
        tw = datetime.fromtimestamp(int(walls_live["t"]), PT)
        sa = price_stale_at("BTC", tw) + timedelta(minutes=75)  # options board: allow two hours before it reads as old
        rr = (f'<tr><td>Call wall</td><td>{E(fmt("BTC", walls_live["call"]))} <em>OI {walls_live["call_oi"]:,.0f}</em></td></tr>'
              f'<tr><td>Put wall</td><td>{E(fmt("BTC", walls_live["put"]))} <em>OI {walls_live["put_oi"]:,.0f}</em></td></tr>')
        if now < sa:
            wcard += (f'<div class="card pl-lw" data-stale="{ms(sa)}" data-old="{E("Live options walls · last updated " + tlab(tw))}">'
                      f'<h3>LIVE OPTIONS WALLS · NEXT {walls_live.get("days", 35)} DAYS</h3><table class="kv">{rr}</table>'
                      f'<p class="cf">Largest open interest by strike · as of {E(tlab(tw))}</p></div>')
        else:
            wcard += f'<div class="card pl-lw old"><h3>LIVE OPTIONS WALLS</h3><p class="sm mut">Last updated {E(tlab(tw))}</p></div>'
    body += f'<div class="three pl-pw">{cards}{wcard}</div>'
    if key == "ES":
        body += '<p class="lg"><a href="#ladder">ES MAP ↓</a> full ladder with gamma, expected range and dark pool lines</p>'
    return (f'<div class="pl-p{"" if cur else " old"}" data-k="{key}" id="pl-{key}" role="tabpanel" hidden>{head}{oldn}'
            f'<div class="pl-body">{map_cols(key, body)}</div></div>')



# ------------------------------------------------------------------ PLANS map (right column of every tab)
MAP_TITLE = {"ES": "ES MAP", "SPX": "SPX MAP", "SPY": "SPY MAP", "NQ": "NQ MAP", "QQQ": "QQQ MAP", "VIX": "VIX MAP", "GC": "GOLD MAP", "BTC": "BTC MAP"}
MAP_SYM = {"ES": "ES", "SPX": "SPX", "SPY": "SPY", "NQ": "NQ", "QQQ": "QQQ", "VIX": "VIX", "GC": "GOLD", "BTC": "BTC"}
MAP_UNIT = {"ES": "ES points", "SPX": "SPX points", "SPY": "SPY dollars", "NQ": "NQ points", "QQQ": "QQQ dollars",
            "VIX": "VIX points", "GC": "gold dollars", "BTC": "BTC dollars"}
MAP_WIN = {"VIX": 0.35, "BTC": 0.12, "GC": 0.06}  # share of price kept around the last print; the rest default to 4.5%
# Right-column PLANS chart switch (ATT-30 hotfix, Everett 12/16): off = each PLANS tab shows its plan info only, one
# column, no chart, no map data, no map script. ES MAP below is separate and unaffected. Set True to bring the chart back.
PLANS_MAP_ENABLED = False
ORB_KEYS = {"SPX", "SPY", "QQQ"}  # cash instruments: 1-minute regular-session bars already pulled by the ORB step
# /ES is a futures contract like /NQ and /GC: its tab draws the current futures session (3:00 PM PT open) from plan_bars,
# so all futures tabs show the same session at the same moment. The ORB regular-session bars are only its fallback.
FUT_ORB_FALLBACK = {"ES"}
FIT_MIN = 120  # PLANS x-axis: never narrower than 2 hours of minutes (just after the 3:00 PM PT futures open)
ET = ZoneInfo("America/New_York")


def map_cols(key, body):
    """Two columns inside a PLANS tab: the plan info on the left, the instrument's map on the right (stacked on narrow screens)."""
    if not PLANS_MAP_ENABLED:
        return f'<div class="pl-info">{body}</div>'
    return (f'<div class="pl-cols"><div class="pl-info">{body}</div>'
            f'<div class="card pl-map" data-k="{key}"><h3 class="pl-mt">{E(MAP_TITLE.get(key, key + " MAP"))}</h3>'
            f'<p class="lg pl-ms">one ladder · plan + standing + walls + expected range + dark pool, all in {E(MAP_UNIT.get(key, "points"))}</p>'
            f'<label class="esc-tg"><input type="checkbox" class="esc-minor"> Show minor levels</label>'
            f'<div class="esc" style="aspect-ratio:560/520"><canvas role="img" aria-label="{E(MAP_SYM.get(key, key))} price line with this plan&#39;s levels"></canvas>'
            f'<button type="button" class="esc-more esc-up" hidden></button><button type="button" class="esc-more esc-dn" hidden></button></div>'
            f'<div class="lg esc-key pl-key"></div></div></div>')


def series(key, orb, pbars):
    """-> {"bars", "t0", "nb", "stamp"} for the latest free 1-minute session of this instrument, else None (flat line)."""
    if key in ORB_KEYS or (key in FUT_ORB_FALLBACK and not ((pbars or {}).get(key) or {}).get("bars")):
        o = ((orb or {}).get("orb") or {}).get(key) or {}
        if o.get("bars") and o.get("date"):
            t = datetime.fromisoformat(o["date"]).replace(hour=9, minute=30, tzinfo=ET).astimezone(PT)
            return {"bars": [[b[0], b[2], b[3], b[4]] for b in o["bars"]], "t0": t.hour * 60 + t.minute, "nb": 390,
                    "stamp": dlab(date.fromisoformat(o["date"])) + " session · 1-min"}
        return None
    v = (pbars or {}).get(key) or {}
    if not v.get("bars"):
        return None
    step = f'{v.get("step", 1)}-min'
    if key == "BTC":
        end = datetime.fromtimestamp(int(v.get("last_t") or v["start"]), PT)
        stamp = f"24 hours to {end:%a} {end.month}/{end.day} {end:%-I:%M %p} · {step}"
    else:
        stamp = dlab(date.fromisoformat(v["date"])) + " session · " + step
    return {"bars": v["bars"], "t0": int(v["t0"]), "nb": int(v["nb"]), "stamp": stamp}


def map_data(key, plan, plan_day, now, q, ser, extra=None):
    """Everything one PLANS chart draws, in the instrument's own units: price line (or a flat line at the last print when no
    free 1-minute series is on hand), the tab's levels (major and minor), the plan's walls, and the page's extra lines
    (gamma walls, flip, expected range, dark pool) passed in by the Command Center builder."""
    extra = extra or {}
    bars = (ser or {}).get("bars") or []
    px = None
    if q and q.get("last") is not None:
        px = float(q["last"])
    elif bars:
        px = float(bars[-1][3])
    elif plan and plan.get("ref_spot"):
        px = float(plan["ref_spot"])
    levels = (plan or {}).get("levels") or []
    if px is None:
        ps = sorted(r["price"] for r in levels if r.get("price") is not None)
        px = ps[len(ps) // 2] if ps else None
    if px is None:
        return None
    w = MAP_WIN.get(key, 0.045)
    lo, hi = px * (1 - w), px * (1 + w)
    lv = []
    for r in levels:
        if r.get("price") is None:
            continue
        lab = str(r.get("label") or "plan level")
        for p, note in ((r["price"], lab), (r.get("hi"), lab + " (zone top)")):
            if p is None or not (lo <= float(p) <= hi):
                continue
            d = {"p": float(p), "t": "PLAN", "n": note[:140]}
            if not r.get("major", True):
                d["m"] = 0
            lv.append(d)
    wl = (plan or {}).get("walls") or {}
    for k, t, nm in (("call", "CALL W", "call wall"), ("put", "PUT W", "put wall"), ("flip", "FLIP", "gamma flip")):
        if wl.get(k) is not None and lo <= float(wl[k]) <= hi:
            lv.append({"p": float(wl[k]), "t": t, "n": f"Plan {nm}."})
    for d in extra.get("lv") or []:
        if lo <= d["p"] <= hi and not any(x["t"] == d["t"] and abs(x["p"] - d["p"]) < px * 1e-4 for x in lv):
            lv.append(dict(d))
    cur = plan_current(plan_day, now) if (plan and plan_day) else True
    stale_q = ""
    if q and q.get("t"):
        tq = datetime.fromtimestamp(int(q["t"]), PT)
        stale_q = f"last {tq:%a} {tq.month}/{tq.day} {tq:%-I:%M %p} PT (delayed)"
    out = {"sym": MAP_SYM.get(key, key), "px": round(px, 4), "quote": stale_q, "lv": lv,
           "mg": round(px * 0.0003, 6), "em": extra.get("em"), "day": None,
           "plan": "" if cur else ("plan from " + dlab(plan_day) if plan_day else "plan from an earlier session")}
    if bars:
        out.update(bars=bars, t0=ser["t0"], nb=fit_nb(bars), stamp=ser["stamp"])
    else:
        out.update(bars=[], t0=0, nb=0, stamp="", flat=1)
    out["day"] = nearest_majors(lv, px, bars, extra.get("em"))
    return out


def fit_nb(bars):
    """PLANS x-axis, one rule for every tab: span the traded minutes (not the whole session ahead), at least FIT_MIN
    minutes wide, plus a small right pad (3%, at least 5 minutes). The renderer spaces bars over max(nb, bar count)."""
    last = max(int(b[0]) for b in bars) + 1
    return max(last + max(5, -(-last * 3 // 100)), FIT_MIN)


def nearest_majors(lv, px, bars=None, em=None):
    """PLANS y-range, one rule for every tab: the nearest major level below price and the nearest major above always
    show as lines, with headroom so their tags clear the chart edge and the "N more" chips (6% of the chart's span past
    each one, on top of the renderer's own 7% pad). Returns [low, high] for the renderer's zoom (None when a side has
    no major level); levels beyond them keep their "N more" chips."""
    maj = [d["p"] for d in lv if d.get("m") != 0]
    below = max((p for p in maj if p < px), default=None)
    above = min((p for p in maj if p > px), default=None)
    vals = [px] + [v for v in (below, above) if v is not None]
    for b in bars or []:
        vals += [float(b[1]), float(b[2])]
    if em:
        vals += [float(v) for v in em[:2] if isinstance(v, (int, float))]
    pad = (max(vals) - min(vals)) * 0.06
    return [None if below is None else round(below - pad, 6), None if above is None else round(above + pad, 6)]


def load_series(inputs_dir: Path, bars_path: Path | None = None):
    try:
        orb = json.loads((Path(inputs_dir) / "orb" / "orb_status.json").read_text(encoding="utf-8"))
    except Exception:
        orb = {}
    try:
        pb = json.loads(Path(bars_path or DESK / "es_levels" / "plan_bars.json").read_text(encoding="utf-8"))
    except Exception:
        pb = {}
    return orb, pb


MAP_JS = r"""<script>(()=>{const S=document.getElementById('plans');if(!S||!window.attacheMap||S.dataset.mapWired)return;S.dataset.mapWired='1';let M=null;const made={};let raf=0;
/* the tab swap (button highlight + panel) happens synchronously in the tab script; the chart draws in the next frame, only for the visible tab */
const draw=()=>{raf=0;const p=S.querySelector('.pl-p:not([hidden])');if(!p)return;const k=p.dataset.k,b=p.querySelector('.pl-map');if(!b)return;
if(made[k]){made[k].sync();return}if(!M){try{M=JSON.parse(document.getElementById('cc-plmap').textContent)}catch(e){M={}}}if(!M[k])return;
made[k]=attacheMap(b.querySelector('.esc'),M[k],b.querySelector('.esc-key'),b.querySelector('.esc-minor'),M[k].sym)};
const go=()=>{if(raf)cancelAnimationFrame(raf);raf=requestAnimationFrame(draw)};
S.addEventListener('click',e=>{if(e.target.closest&&e.target.closest('.pl-tab'))go()});go()})()""" + "<" + "/script>"

JS = r"""<script>(()=>{const S=document.getElementById('plans');if(!S)return;const T=[...S.querySelectorAll('.pl-tab')],P=[...S.querySelectorAll('.pl-p')];
const show=k=>{T.forEach(t=>{const on=t.dataset.k===k;t.classList.toggle('on',on);t.setAttribute('aria-selected',on?'true':'false')});P.forEach(p=>{p.hidden=p.dataset.k!==k});try{localStorage.setItem('attache.cc.plan',k)}catch(e){}};
T.forEach(t=>t.addEventListener('click',()=>show(t.dataset.k)));let k0=null;try{k0=localStorage.getItem('attache.cc.plan')}catch(e){}
const h=location.hash.match(/^#plan-(\w+)$/i);if(h)k0=h[1].toUpperCase();show(k0&&T.some(t=>t.dataset.k===k0)?k0:T[0].dataset.k);
const age=()=>{const n=Date.now();S.querySelectorAll('[data-open]').forEach(e=>{if(e.classList.contains('old')||n<+e.dataset.open||n>=+e.dataset.stale)return;e.textContent=e.dataset.live;e.removeAttribute('data-open')});S.querySelectorAll('[data-stale]').forEach(e=>{if(e.classList.contains('old')||n<+e.dataset.stale)return;e.classList.add('old');
const p=e.closest('.pl-p');if(e.classList.contains('pl-lw')){e.innerHTML='<p class="sm mut"></p>';e.firstChild.textContent=e.dataset.old}else e.textContent=e.dataset.old;
if(e.classList.contains('pl-wk')){e.hidden=true;return}if(p&&e.classList.contains('pl-d'))p.classList.add('old');if(p&&e.classList.contains('pl-px')&&!p.classList.contains('pl-live-on'))p.querySelectorAll('.pl-dist').forEach(d=>{d.textContent=''})})};age();setInterval(age,60000)})()""" + "<" + "/script>"

LIVE_JS = r"""<script>(()=>{const S=document.getElementById('plans');if(!S||S.dataset.liveWired)return;S.dataset.liveWired='1';
const st=document.createElement('style');
st.textContent='.pl-p.pl-live-on .pl-px{display:none}'+
'.pl-live{display:inline-flex;flex-wrap:wrap;align-items:baseline;gap:4px 8px;font-variant-numeric:tabular-nums}'+
'.pl-live[hidden]{display:none}'+
'.pl-lpx{font-size:14px;font-weight:700;color:var(--txt,#e6e0cc);padding:0 3px;border-radius:2px}'+
'.pl-fu{animation:plfu .55s ease-out}.pl-fd{animation:plfd .55s ease-out}'+
'@keyframes plfu{0%{background:rgba(61,220,92,.35);color:#7dff9f}100%{background:transparent}}'+
'@keyframes plfd{0%{background:rgba(255,77,77,.35);color:#ff9a9a}100%{background:transparent}}'+
'.pl-lst{font-size:10.5px;letter-spacing:.06em;color:var(--mut,#857d6a)}'+
'.pl-lst.live{color:var(--up,#3ddc5c);font-weight:700}'+
'.pl-lst.live i{display:inline-block;width:6px;height:6px;border-radius:50%;background:var(--up,#3ddc5c);margin-right:4px;vertical-align:1px;animation:plp 1.6s ease-in-out infinite}'+
'.pl-lst.derived{color:var(--amb,#ffb000);font-weight:700}'+
'@keyframes plp{50%{opacity:.3}}'+
'.pl-near{font-size:11px;color:var(--mut,#857d6a)}.pl-near b{color:var(--amb,#ffb000);font-weight:600}'+
'.pl-t tr.pl-hit td{background:rgba(255,176,0,.14)}'+
'.pl-dist{white-space:nowrap}.pl-dist small{opacity:.75;font-size:10px}.pl-lst.ind{color:var(--amb,#ffb000);font-weight:700}';
document.head.appendChild(st);
const DEC={ES:2,NQ:2,SPX:2,SPY:2,QQQ:2,VIX:2,GC:1,BTC:0};
const DDEC={ES:1,NQ:1,SPX:1,SPY:2,QQQ:2,VIX:2,GC:1,BTC:0};
const TOL={ES:1.5,NQ:6,SPX:1.5,SPY:.15,QQQ:.15,VIX:.1,GC:2,BTC:60};
const FRESH=30000;
const num=x=>typeof x==='number'&&isFinite(x);
const norm=k=>{k=String(k||'').trim().toUpperCase().replace(/^\//,'').replace(/=F$/,'');if(k==='GOLD')return'GC';if(k==='BTC-USD'||k==='BTCUSD')return'BTC';if(k==='^GSPC'||k==='GSPC')return'SPX';return k};
const fmt=(x,d)=>x.toLocaleString('en-US',{minimumFractionDigits:d,maximumFractionDigits:d});
const tlab=ms=>{try{return new Intl.DateTimeFormat('en-US',{timeZone:'America/Los_Angeles',weekday:'short',month:'numeric',day:'numeric',hour:'numeric',minute:'2-digit'}).format(new Date(ms)).replace(',','')+' PT'}catch(e){return''}};
const Q={},PREV={},ORIG=new WeakMap();
function restorePanel(p){
  p.classList.remove('pl-live-on');
  const el=p.querySelector('.pl-live');if(el)el.hidden=true;
  p.querySelectorAll('tr[data-p]').forEach(tr=>{
    tr.classList.remove('pl-hit');
    const dc=tr.querySelector('.pl-dist');
    if(dc&&ORIG.has(dc)){const o=ORIG.get(dc);dc.innerHTML=o.h;dc.className=o.c;ORIG.delete(dc)}
  });
}
function paintPanel(p,doFlash){
  const k=p.dataset.k,v=Q[k];if(!v||!num(v.p))return;
  const el=p.querySelector('.pl-live');if(!el)return;
  const now=Date.now(),isInd=(v.k==='indicative'||v.fc==='indicative'),isLive=(v.k==='live'||v.k==='derived'||isInd)&&(now-v.rx<=FRESH);
  const qt=+(el.dataset.qt||0);
  if(!isLive&&!(num(v.t)&&v.t>qt)){if(p.classList.contains('pl-live-on'))restorePanel(p);return}
  p.classList.add('pl-live-on');el.hidden=false;
  const dec=DEC[k]??2,ddec=DDEC[k]??2,tol=TOL[k]??1;
  let lpx=el.querySelector('.pl-lpx'),lst=el.querySelector('.pl-lst'),near=el.querySelector('.pl-near');
  if(!lpx){
    lpx=document.createElement('b');lpx.className='pl-lpx';
    lst=document.createElement('span');lst.className='pl-lst';
    near=document.createElement('span');near.className='pl-near';
    el.replaceChildren(lpx,lst,near);
  }
  const pxTxt=fmt(v.p,dec);
  if(lpx.textContent!==pxTxt){
    lpx.textContent=pxTxt;
    if(doFlash&&isLive&&num(PREV[k])&&PREV[k]!==v.p){
      lpx.classList.remove('pl-fu','pl-fd');void lpx.offsetWidth;
      lpx.classList.add(v.p>PREV[k]?'pl-fu':'pl-fd');
    }
  }
  const stCls=isLive?(isInd?'ind':(v.k==='derived'?'derived':'live')):'last';
  const stHtml=isLive?(isInd?'INDICATIVE':(v.k==='derived'?'LIVE · derived':'<i></i>LIVE')):('last · '+tlab(v.t||now));
  if(lst.className!=='pl-lst '+stCls)lst.className='pl-lst '+stCls;
  if(lst.innerHTML!==stHtml)lst.innerHTML=stHtml;
  let best=null;
  p.querySelectorAll('tr[data-p]').forEach(tr=>{
    const lp=parseFloat(tr.dataset.p),hi=tr.dataset.hi?parseFloat(tr.dataset.hi):null;
    if(!num(lp))return;
    const inside=num(hi)&&v.p>=lp&&v.p<=hi;
    const ref=inside?v.p:(!num(hi)||v.p<lp?lp:(v.p>hi?hi:v.p));
    const dv=ref-v.p,pct=v.p?(dv/v.p)*100:0;
    const dc=tr.querySelector('.pl-dist');
    if(dc){
      if(!ORIG.has(dc))ORIG.set(dc,{h:dc.innerHTML,c:dc.className});
      const sgn=dv>=0?'+':'-';
      const h=sgn+fmt(Math.abs(dv),ddec)+' <small>('+sgn+Math.abs(pct).toFixed(2)+'%)</small>';
      if(dc.innerHTML!==h)dc.innerHTML=h;
      dc.className='r pl-dist '+(dv>=0?'up':'dn');
    }
    const hit=inside||Math.abs(dv)<=tol;
    tr.classList.toggle('pl-hit',hit);
    const ad=Math.abs(dv);
    if(!best||ad<best.ad)best={ad,dv,pct,inside,txt:(tr.querySelector('.lv')||{}).textContent||''};
  });
  if(best&&best.txt){
    const sgn=best.dv>=0?'+':'-';
    const nh=best.inside?('inside <b>'+best.txt+'</b>'):(best.ad<=tol?('at <b>'+best.txt+'</b>'):('nearest <b>'+sgn+fmt(Math.abs(best.dv),ddec)+' ('+sgn+Math.abs(best.pct).toFixed(2)+'%)</b> to '+best.txt));
    if(near.innerHTML!==nh)near.innerHTML=nh;
  }else if(near.innerHTML)near.innerHTML='';
}
function paintAll(doFlash){
  S.querySelectorAll('.pl-p[data-k]').forEach(p=>paintPanel(p,doFlash));
  for(const k in Q)PREV[k]=Q[k].p;
}
function onSig(ev){
  try{
    const d=(ev&&ev.detail)||{},raw=d.raw;
    if((d.type==='px'||d.type==='tick')&&raw&&raw.s&&typeof raw.s==='object'){
      const now=Date.now();
      for(const[rk,v]of Object.entries(raw.s)){
        if(!v||typeof v!=='object'||!num(v.p)||v.p<=0)continue;
        if(String(rk).startsWith('IND:'))continue;
        const k=norm(rk);if(!(k in DEC))continue;
        const isInd=(v.k==='indicative'||v.fc==='indicative'||!!v.ind);
        Q[k]={p:v.p,t:num(v.t)?v.t:now,k:isInd?'indicative':(v.k==='last'?'last':(v.k==='derived'?'derived':'live')),fc:isInd?'indicative':'',rx:now};
      }
      paintAll(d.type==='tick');
    }
  }catch(e){}
}
window.addEventListener('attache:sig',onSig);
setInterval(()=>paintAll(false),5000);
})()""" + "<" + "/script>"

JS = JS + LIVE_JS

if PLANS_MAP_ENABLED:
    JS = JS + MAP_JS

# ------------------------------------------------------------------ standing levels on the PLANS tabs
PLANS_STANDING_TOL = {"BTC": 50.0, "SPX": 1.5, "SPY": 0.15}
FAR_BELOW = 0.25  # BTC bear path: standing downside levels more than 25% under spot are far targets, left folded


def _standing_label(m):
    return "Attaché level" + (f" · {m['tag']}" if m.get("tag") else "")


def merge_plans_standing(levels, st, sym, spot, near_below=1, tol=None):
    """PLANS-tab merge of standing levels for BTC / SPX / SPY (same rules as the /ES and /NQ merge):
    a single-price plan level within tol moves to the standing price and keeps its own label; a session high/low keeps
    its own line and the standing level is listed next to it. Otherwise the standing level is added, major when within
    reach of price (nearest above, nearest near_below below, or within 2.5%), else folded as minor."""
    import manual_levels as ML
    out = [dict(r) for r in levels or []]
    if not st:
        return out
    near, _ = ML.split_near(st, spot)
    nid = {r["price"] for r in near}
    if spot is not None and near_below > 1:
        dn = sorted([r["price"] for r in st if r["price"] < float(spot)], reverse=True)
        nid |= set(dn[:near_below])
    tol = PLANS_STANDING_TOL.get(sym, 0.0) if tol is None else tol
    for m in st:
        hit = ML.match(m["price"], [r for r in out if not ML.is_price_action(r)
                                    and r.get("major_by") not in ("manual", "standing")], tol)
        if hit is not None:
            if not ML._is_zone(hit):
                hit["price"] = m["price"]
            continue
        if any(r.get("major_by") == "standing" and abs(float(r["price"]) - m["price"]) <= tol + 1e-9 for r in out):
            continue
        side = ("resistance" if m["price"] >= float(spot) else "support") if spot is not None else "resistance"
        out.append({"price": m["price"], "hi": None, "label": _standing_label(m), "side": side,
                    "major": m["price"] in nid, "major_by": "standing"})
    # standing levels that moved an existing plan level still carry their tag
    tags = {m["price"]: m.get("tag") for m in st if m.get("tag")}
    for r in out:
        t = tags.get(float(r["price"]))
        if t and r.get("label") == "Attaché level":
            r["label"] = f"Attaché level · {t}"
    out.sort(key=lambda r: -float(r["price"]))
    return out


def btc_bear_path(levels, spot):
    """BTC bear path from the supports under spot, in price order downward: standing downside levels plus the plan's
    own supports. Standing levels more than FAR_BELOW under spot (far downside / final targets) stay folded."""
    if spot is None:
        return ""
    spot = float(spot)
    pts = []
    for r in levels or []:
        if r.get("side") == "resistance":
            continue
        p = float(r["price"])
        if p >= spot:
            continue
        if r.get("major_by") == "standing" and (spot - p) > spot * FAR_BELOW:
            continue
        if p not in pts:
            pts.append(p)
    pts.sort(reverse=True)
    if not pts:
        return ""
    f = [fmt("BTC", p) for p in pts]
    if len(f) == 1:
        return f"lose {f[0]}"
    return f"lose {f[0]}, then " + (", ".join(f[1:-1]) + " and " + f[-1] if len(f) > 2 else f[1])


def add_standing_plans(inst, quotes):
    """Standing levels (manual_levels.json "standing", no expiry) onto the matching PLANS tabs:
    BTC exact; SPX and SPY from the standing /ES set through the live /ES -> SPX -> SPY conversion."""
    import manual_levels as ML
    inst = dict(inst)

    def spot_of(k, v):
        q = quotes.get(k) or {}
        return float(q["last"]) if q.get("last") is not None else v.get("ref_spot")

    v = inst.get("BTC")
    if v and ML.standing("BTC"):
        sp = spot_of("BTC", v)
        lv = merge_plans_standing(v.get("levels") or [], ML.standing("BTC"), "BTC", sp, near_below=2)
        nv = {**v, "levels": lv}
        if "no marked support below" in str(v.get("bear") or "").lower() or not v.get("bear"):
            bp = btc_bear_path(lv, sp)
            if bp:
                nv["bear"] = bp
        inst["BTC"] = nv
    es = ML.standing("ES")
    if es:
        try:
            import live_conv as LC
            c = LC.load(save=False)
        except Exception:
            c = None
        if c and c.get("es_minus_spx") is not None and c.get("spx_per_spy"):
            for k, fn in (("SPX", LC.spx_of_es), ("SPY", LC.spy_of_es)):
                v = inst.get(k)
                if not v:
                    continue
                st = [{**m, "price": round(fn(m["price"], c), 2)} for m in es]
                inst[k] = {**v, "levels": merge_plans_standing(v.get("levels") or [], st, k, spot_of(k, v))}
    return inst


def section(inputs_dir: Path, now: datetime | None = None, quotes_path: Path | None = None, es_of_spy=None,
            map_extra=None, bars_path: Path | None = None):
    """es_of_spy: the Command Center page's own SPY -> ES conversion (command_center.Ctx.es_of_spy), for the /ES tab."""
    """-> (section html, freshness label, 'ok'|'old'). The tab script (JS) goes at the end of the page, with the other scripts."""
    now = now or datetime.now(PT)
    plan, pday = pick_plan(Path(inputs_dir) / "research" / "plans", now)
    try:
        qd = json.loads(Path(quotes_path or DESK / "es_levels" / "plan_quotes.json").read_text(encoding="utf-8"))
    except Exception:
        qd = {}
    quotes = qd.get("quotes") or {}
    inst = (plan or {}).get("instruments") or {}
    if plan:  # Attaché manual levels for this plan's session (manual_levels.json), deduped; never breaks the page
        try:
            import manual_levels as ML
            md = ML.load()
            inst = dict(inst)
            for k in list(((md.get("sessions") or {}).get(pday.isoformat()) or {})):
                v = inst.get(k)
                if not v or not v.get("levels"):
                    continue
                q = quotes.get(k) or {}
                spot = float(q["last"]) if q.get("last") is not None else v.get("ref_spot")
                inst[k] = {**v, "levels": ML.merge_plan(v["levels"], pday, k, spot, md)}
        except Exception:
            pass
    if plan:  # Attaché standing levels (manual_levels.json "standing", no expiry): /ES, /NQ exact; QQQ from the live /NQ ratio
        try:
            import manual_levels as ML
            inst = dict(inst)
            for k in ("ES", "NQ"):
                v = inst.get(k)
                if not v:
                    continue
                q = quotes.get(k) or {}
                spot = float(q["last"]) if q.get("last") is not None else v.get("ref_spot")
                inst[k] = {**v, "levels": ML.merge_standing_plan(v.get("levels") or [], k, spot)}
            v, r = inst.get("QQQ"), (ML.fut_conv().get("NQ") or {}).get("per_etf")
            if v and r:
                q = quotes.get("QQQ") or {}
                spot = float(q["last"]) if q.get("last") is not None else v.get("ref_spot")
                qd_ = {"standing": {"QQQ": [{"price": round(x["price"] / float(r), 2), "major": True} for x in ML.standing("NQ")]}}
                inst["QQQ"] = {**v, "levels": ML.merge_standing_plan(v.get("levels") or [], "QQQ", spot, qd_)}
        except Exception:
            pass
    if plan:  # standing BTC levels on the BTC tab; standing /ES levels converted onto the SPX and SPY tabs
        try:
            inst = add_standing_plans(inst, quotes)
        except Exception:
            pass
    wk = {}
    if plan:  # Attaché weekly ranges (weekly_ranges.json): only for plan sessions inside valid_from..valid_through
        try:
            import weekly_ranges as WR
            ent = WR.active(pday, target_session(now))
            if ent:
                vt = date.fromisoformat(str(ent["valid_through"])[:10])
                until, sms = f"through {dlab(vt)}", ms(session_close(vt))
                base = {"SPY": "SPY", "QQQ": "QQQ", "ES": "SPY", "NQ": "QQQ"}
                nqk = WR.nq_per_qqq(inst)
                for k, src in base.items():
                    conv, note = (lambda x: x), ""
                    if k == "ES":
                        if es_of_spy is None:
                            continue
                        conv, note = es_of_spy, "SPY "
                    elif k == "NQ":
                        if not nqk:
                            continue
                        conv, note = (lambda x, r=nqk: x * r), "QQQ "
                    rows = [(lab, conv(lo), conv(hi), f"{note}{lo:.2f}–{hi:.2f}" if note else "")
                            for _, lab, lo, hi in WR.pairs(ent, src)]
                    wk[k] = WR.card(rows, lambda x, kk=k: fmt(kk, round(x, 2)), until, sms)
        except Exception:
            wk = {}
    cur = plan_current(pday, now) if plan else False
    tabs = "".join(f'<button type="button" class="pl-tab" role="tab" data-k="{k}" aria-controls="pl-{k}">{E(n)}</button>' for k, n in ORDER)
    panels = "".join(panel(k, n, inst.get(k), pday, quotes.get(k), qd.get("btc_walls"), now, wk.get(k, "")) for k, n in ORDER)
    maps = {}
    try:  # right-column map per tab: the tab's own levels on its free 1-minute line (flat at the last print without one)
        orb, pb = load_series(inputs_dir, bars_path) if PLANS_MAP_ENABLED else ({}, {})
        for k, _ in (ORDER if PLANS_MAP_ENABLED else ()):
            if inst.get(k):
                d = map_data(k, inst.get(k), pday, now, quotes.get(k), series(k, orb, pb), (map_extra or {}).get(k))
                if d:
                    maps[k] = d
    except Exception:
        maps = {}
    map_tag = ('<script id="cc-plmap" type="application/json">' + json.dumps(maps, ensure_ascii=False, separators=(",", ":")).replace("</", "<\\/")
               + "<" + "/script>")
    if not PLANS_MAP_ENABLED:
        map_tag = ""
    lab = plan_label(pday, now) if plan else "awaiting update"
    phase = plan_phase(pday, now) if plan else "none"
    if phase == "upcoming":
        asof = (f'<span class="asof" data-open="{ms(session_open(pday))}" data-live="{E("Plan for " + dlab(pday))}"'
                f' data-stale="{ms(session_close(pday))}" data-old="{E("Last updated " + dlab(pday))}">{E(lab)}</span>')
    elif cur:
        asof = (f'<span class="asof" data-stale="{ms(session_close(pday))}"'
                f' data-old="{E("Last updated " + dlab(pday))}">{E(lab)}</span>')
    else:
        asof = f'<span class="asof{"" if cur else " old"}">{E(lab)}</span>'
    sub = "/ES · SPX · SPY · /NQ · QQQ · VIX · Gold · BTC · major levels first, minors folded away"
    html_ = (f'<section class="z" id="plans"><div class="zh"><b>PLANS</b><small>{E(sub)}</small>'
             f'{asof}</div>'
             f'<div class="pl-tabs" role="tablist" aria-label="Instrument plans">{tabs}</div>{panels}{map_tag}</section>')
    return html_, lab, ("ok" if cur else "old")
