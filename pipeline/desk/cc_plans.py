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
        out.append(f'<tr class="{cls}"><td class="lv">{E(lvl_txt(key, r))}</td><td>{E(r.get("label") or "")}</td>'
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
    head = f'<div class="pl-h"><b class="pl-n">{E(name)}</b>{px}'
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
    if phase == "ahead":
        oldn = (f'<div class="oldn pl-oldn">{E(pd_old)} · this plan is for a later session. '
                f'Shown for reference, not as the current read.</div>')
    else:
        oldn = (f'<div class="oldn pl-oldn">{E(pd_old)} · that session has traded and the next plan is not posted yet. '
                f'Shown for reference, not as the current read.</div>')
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
            f'<div class="pl-body">{body}</div></div>')


JS = r"""<script>(()=>{const S=document.getElementById('plans');if(!S)return;const T=[...S.querySelectorAll('.pl-tab')],P=[...S.querySelectorAll('.pl-p')];
const show=k=>{T.forEach(t=>{const on=t.dataset.k===k;t.classList.toggle('on',on);t.setAttribute('aria-selected',on?'true':'false')});P.forEach(p=>{p.hidden=p.dataset.k!==k});try{localStorage.setItem('attache.cc.plan',k)}catch(e){}};
T.forEach(t=>t.addEventListener('click',()=>show(t.dataset.k)));let k0=null;try{k0=localStorage.getItem('attache.cc.plan')}catch(e){}
const h=location.hash.match(/^#plan-(\w+)$/i);if(h)k0=h[1].toUpperCase();show(k0&&T.some(t=>t.dataset.k===k0)?k0:T[0].dataset.k);
const age=()=>{const n=Date.now();S.querySelectorAll('[data-open]').forEach(e=>{if(e.classList.contains('old')||n<+e.dataset.open||n>=+e.dataset.stale)return;e.textContent=e.dataset.live;e.removeAttribute('data-open')});S.querySelectorAll('[data-stale]').forEach(e=>{if(e.classList.contains('old')||n<+e.dataset.stale)return;e.classList.add('old');
const p=e.closest('.pl-p');if(e.classList.contains('pl-lw')){e.innerHTML='<p class="sm mut"></p>';e.firstChild.textContent=e.dataset.old}else e.textContent=e.dataset.old;
if(e.classList.contains('pl-wk')){e.hidden=true;return}if(p&&e.classList.contains('pl-d'))p.classList.add('old');if(p&&e.classList.contains('pl-px'))p.querySelectorAll('.pl-dist').forEach(d=>{d.textContent=''})})};age();setInterval(age,60000)})()""" + "<" + "/script>"


def section(inputs_dir: Path, now: datetime | None = None, quotes_path: Path | None = None, es_of_spy=None):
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
             f'<div class="pl-tabs" role="tablist" aria-label="Instrument plans">{tabs}</div>{panels}</section>')
    return html_, lab, ("ok" if cur else "old")
