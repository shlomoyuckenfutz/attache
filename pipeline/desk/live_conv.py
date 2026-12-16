"""One SPY / SPX / ES converter for every Attaché page (Command Center, PLANS, ES ladder, Dark Pool, daily charts,
gamma map, terminal, auto plans).

    SPX = SPY x spx_per_spy          ES = SPX + es_minus_spx

Both numbers are medians over the same-minute bars of the latest regular session in orb/orb_status.json (rebuilt every
refresh run, before any page builder), so they move with the session instead of sitting on an old close. Fallbacks, in
order: the implied-move snapshot's SPX/SPY spots (ratio only), the last good live values (conv_live.json, labeled with
their own date, never as current), the positioning board's close basis, fixed defaults. Manual SPY levels are always
converted from their exact SPY price; nothing here rounds a SPY level."""
import json, os, statistics
from datetime import date, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

DESK = Path(__file__).resolve().parent
INP = Path(os.environ.get("ORB_INPUTS", DESK.parent / "inputs"))
CACHE = INP / "conv_live.json"
PT, ET = ZoneInfo("America/Los_Angeles"), ZoneInfo("America/New_York")
DEFAULT = {"spx_per_spy": 10.0, "es_minus_spx": 0.0}
MIN_BARS = 30


def _j(p):
    try:
        return json.loads(Path(p).read_text(encoding="utf-8"))
    except Exception:
        return None


def _dlab(d):
    d = date.fromisoformat(str(d)[:10])
    return f"{d.strftime('%a')} {d.month}/{d.day}"


def _pt_time(day, hhmm_et):
    try:
        h, m = (int(x) for x in str(hhmm_et).split(":")[:2])
        t = datetime.fromisoformat(str(day)[:10]).replace(hour=h, minute=m, tzinfo=ET).astimezone(PT)
        return t.strftime("%-I:%M %p PT")
    except Exception:
        return ""


def _median_pair(a, b, fn):
    if not (a and b) or not a.get("bars") or not b.get("bars") or a.get("date") != b.get("date"):
        return None, 0
    m = {x[0]: x[4] for x in b["bars"] if x[4]}
    v = [fn(x[4], m[x[0]]) for x in a["bars"] if x[0] in m and x[4]]
    return (statistics.median(v), len(v)) if len(v) > MIN_BARS else (None, len(v))


def compute(orb, im=None, board=None, cache=None):
    """Pure: returns the conversion dict from already-loaded inputs (see module doc for the fallback order)."""
    o = (orb or {}).get("orb") or {}
    day = (o.get("SPX") or {}).get("date")
    basis, nb = _median_pair(o.get("ES"), o.get("SPX"), lambda es, spx: es - spx)
    ratio, nr = _median_pair(o.get("SPX"), o.get("SPY"), lambda spx, spy: spx / spy)
    thru = _pt_time((orb or {}).get("asof") or day, (orb or {}).get("asof_t")) if day else ""
    live_lab = f"{_dlab(day)} regular-session median" + (f" thru {thru}" if thru else "") if day else ""
    out = {"date": day, "live": bool(basis is not None and ratio is not None)}
    cache = cache or {}
    if ratio is None:
        s = ((im or {}).get("symbols") or {})
        spx, spy = (s.get("SPX") or {}).get("spot"), (s.get("SPY") or {}).get("spot")
        im_day = str((im or {}).get("session_for") or (im or {}).get("date") or "")[:10]
        if spx and spy and day and im_day >= str(day):
            ratio, out["ratio_src"] = spx / spy, f"{_dlab(im_day)} options snapshot"
    if ratio is None and cache.get("spx_per_spy"):
        ratio, out["ratio_src"] = cache["spx_per_spy"], f"{cache.get('label', 'last good')} (last good)"
    cl = (board or {}).get("close") or {}
    if ratio is None and cl.get("SPX") and cl.get("SPY"):
        ratio, out["ratio_src"] = cl["SPX"] / cl["SPY"], f"{board.get('asof_label', 'last close')}"
    if basis is None and cache.get("es_minus_spx") is not None:
        basis, out["basis_src"] = cache["es_minus_spx"], f"{cache.get('label', 'last good')} (last good)"
    bb = ((board or {}).get("basis") or {}).get("ES_minus_SPX")
    if basis is None and isinstance(bb, (int, float)) and abs(bb) < 200:
        basis, out["basis_src"] = bb, f"{board.get('asof_label', 'last posted')} basis"
    if ratio is None:
        ratio, out["ratio_src"] = DEFAULT["spx_per_spy"], "default"
    if basis is None:
        basis, out["basis_src"] = DEFAULT["es_minus_spx"], "default"
    out.setdefault("ratio_src", live_lab)
    out.setdefault("basis_src", live_lab)
    out.update(spx_per_spy=round(ratio, 6), spy_per_spx=round(1 / ratio, 6), es_minus_spx=round(basis, 2), n=min(nb, nr) if out["live"] else 0,
               label=live_lab if out["live"] else out["basis_src"])
    return out


def cached():
    """Last good live values (conv_live.json), or {}."""
    return _j(CACHE) or {}


def load(save=True):
    """Current conversion for this refresh run. Saves conv_live.json as the last good values when the run is live."""
    c = compute(_j(INP / "orb" / "orb_status.json"), _j(DESK / "xnews" / "implied_move" / "implied_move.json"),
                _j(INP / "positioning" / "board.json"), _j(CACHE))
    if save and c["live"]:
        try:
            CACHE.write_text(json.dumps({k: c[k] for k in ("spx_per_spy", "spy_per_spx", "es_minus_spx", "date", "label", "n")}, indent=1), encoding="utf-8")
        except OSError:
            pass
    return c


def spx_of_spy(spy, c):
    return spy * c["spx_per_spy"]


def es_of_spx(spx, c):
    return spx + c["es_minus_spx"]


def es_of_spy(spy, c):
    return spy * c["spx_per_spy"] + c["es_minus_spx"]


def spy_of_es(es, c):
    return (es - c["es_minus_spx"]) / c["spx_per_spy"]


def spx_of_es(es, c):
    return es - c["es_minus_spx"]


def convert_block(c, closes=None, prior=None):
    """The 'convert' block stored in spy_dark_pool.json (read by the Dark Pool page, daily charts and plan builders)."""
    b = {"spy_per_spx": c["spy_per_spx"], "spx_per_spy": c["spx_per_spy"], "es_minus_spx": c["es_minus_spx"], "asof": c.get("date") or "",
         "label": c["label"], "live": c["live"],
         "note": f"SPX = SPY × {c['spx_per_spy']:.4f}; ES = SPX + {c['es_minus_spx']:.2f} ({c['label']}). Same conversion as the Command Center."}
    if closes:
        b["closes"] = closes
    if prior:
        b["prior"] = prior
    return b


def apply_dp(dp, c):
    """Rewrite SPX / ES columns of every dark-pool level and row from the exact SPY price."""
    for l in dp.get("levels") or []:
        spx = round(spx_of_spy(float(l["spy"]), c), 2)
        l["spx"], l["es"] = spx, round(es_of_spy(float(l["spy"]), c), 2)
    for r in dp.get("rows") or []:
        if r.get("spy") is not None:
            r["spx"], r["es"] = round(spx_of_spy(float(r["spy"]), c), 2), round(es_of_spy(float(r["spy"]), c), 2)
    return dp


if __name__ == "__main__":
    print(json.dumps(load(save=False)))
