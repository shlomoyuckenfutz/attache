#!/usr/bin/env python3
"""Dark-pool line list upkeep (SPY). Free data only; non-fatal; keeps the last good list.

  dp_lines.py ingest <payload.json> [...]   merge raw post payloads (JSON with data[] + includes.media[])
                                            into pipeline/inputs/dp_raw.json (id, time, short text, image urls; no
                                            authors or handles kept). Run by the desk sweep that reads the posts.
  dp_lines.py ocr                           read price labels from post images not yet in the OCR cache
                                            (needs the free tesseract binary; skipped quietly without it).
  dp_lines.py needs-ocr                     exit 0 when some image is still unread (refresh uses it to decide on
                                            installing the OCR binary), 1 otherwise.
  dp_lines.py update                        ocr + confirm lines + roll spot/conversion; rewrites
                                            pipeline/inputs/spy_dark_pool.json only when every step succeeded.

Rules: a line named in post text or drawn in a post's chart image confirms an existing line (within 0.05).
A price not on the list is added only when a chart image shows it; a text-only new price waits in "pending"
(text can carry typos; the chart is the record). "updated" = the newest day with a confirmation.
"""
import json, re, sys, os, io, shutil, subprocess, tempfile, urllib.request
from pathlib import Path
from datetime import datetime, date, timezone
from zoneinfo import ZoneInfo
sys.path.insert(0, str(Path(__file__).resolve().parent))
import live_conv  # noqa: E402  one SPY/SPX/ES converter for every page

DESK = Path(__file__).resolve().parent
INP = Path(os.environ.get("ORB_INPUTS") or DESK.parent / "inputs")
DP = INP / "spy_dark_pool.json"
RAW = INP / "dp_raw.json"
OCRC = INP / "dp_ocr.json"
BOARD = INP / "positioning" / "board.json"
ET = ZoneInfo("America/New_York")
TOL = 0.05
TEXT_RE = re.compile(r"\$?(\d{3}(?:\.\d{1,2})?)\s*(?:dark\s*pool|dp)\b|dark\s*pool\s*level\s*(?:of|at)?\s*\$?(\d{3}(?:\.\d{1,2})?)", re.I)
LABEL_RE = re.compile(r"\$?(\d{3}\.\d{1,2})\b")


def jload(p, d=None):
    try:
        return json.loads(Path(p).read_text(encoding="utf-8"))
    except Exception:
        return d


def jsave(p, obj):
    p = Path(p)
    fd, tmp = tempfile.mkstemp(dir=str(p.parent), suffix=".tmp")
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        json.dump(obj, f, indent=1, ensure_ascii=False)
        f.write("\n")
    os.replace(tmp, p)


def et_day(iso):
    return datetime.fromisoformat(iso.replace("Z", "+00:00")).astimezone(ET).date().isoformat()


def md(d):
    x = date.fromisoformat(d)
    return f"{x.strftime('%a')} {x.month}/{x.day}"


# ---------------------------------------------------------------- ingest
def clean_text(t):
    t = re.sub(r"https?://\S+", "", t or "")
    t = re.sub(r"(?<!\w)@\w+", "", t)
    return re.sub(r"\s+", " ", t).strip()[:280]


def ingest(paths):
    raw = jload(RAW, {}) or {}
    posts = {p["id"]: p for p in raw.get("posts", [])}
    n0 = len(posts)
    for path in paths:
        s = Path(path).read_text(encoding="utf-8", errors="replace")
        i = s.find("{")
        try:
            d, _ = json.JSONDecoder().raw_decode(s[i:])
        except Exception:
            print(f"dp_lines: skip unreadable {path}")
            continue
        media = {m.get("media_key"): m.get("url") for m in (d.get("includes") or {}).get("media", []) if m.get("type") == "photo" and m.get("url")}
        for t in d.get("data", []) or []:
            text = t.get("text", "")
            if text.lstrip().startswith("@"):
                continue  # replies to readers carry no levels
            imgs = [media[k] for k in ((t.get("attachments") or {}).get("media_keys") or []) if k in media]
            if not (re.search(r"dark\s*pool", text, re.I) or (re.search(r"\$SPY\b", text) and imgs)):
                continue
            posts[t["id"]] = {"id": t["id"], "at": t["created_at"], "text": clean_text(text), "images": imgs}
    raw = {"schema": 1, "posts": sorted(posts.values(), key=lambda p: p["at"])[-400:]}
    jsave(RAW, raw)
    print(f"dp_lines: ingest {len(posts) - n0} new post(s), {len(posts)} kept")


# ---------------------------------------------------------------- ocr
def img_key(url):
    return url.rsplit("/", 1)[-1].split("?")[0]


def fetch_img(url):
    u = url if "?" in url else url + "?format=png&name=large"
    req = urllib.request.Request(u, headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(req, timeout=20) as r:
        return r.read()


def read_labels(blob):
    """Price labels drawn in a chart's right margin: keep the blue label pixels, drop full-width line rows, OCR."""
    from PIL import Image
    im = Image.open(io.BytesIO(blob)).convert("RGB")
    w, h = im.size
    crop = im.crop((int(w * 0.82), 0, w, h))
    cw, ch = crop.size
    px = crop.load()
    mask = Image.new("L", (cw, ch), 255)
    mp = mask.load()
    for y in range(ch):
        row = [(px[x, y][2] > 140 and px[x, y][2] - px[x, y][0] > 50) for x in range(cw)]
        if sum(row) > 0.5 * cw:
            continue
        for x in range(cw):
            if row[x]:
                mp[x, y] = 0
    mask = mask.resize((cw * 4, ch * 4), Image.LANCZOS)
    with tempfile.NamedTemporaryFile(suffix=".png") as f:
        mask.save(f.name)
        out = subprocess.run(["tesseract", f.name, "-", "--psm", "11", "-c", "tessedit_char_whitelist=$0123456789."],
                             capture_output=True, text=True, timeout=60).stdout
    return sorted({float(m.group(1)) for m in LABEL_RE.finditer(out)}, reverse=True)


def unread():
    cache = jload(OCRC, {}) or {}
    raw = jload(RAW, {}) or {}
    return [u for p in raw.get("posts", []) for u in p.get("images", []) if img_key(u) not in cache]


def ocr():
    todo = unread()
    if not todo:
        return 0
    if not shutil.which("tesseract"):
        print(f"dp_lines: {len(todo)} image(s) unread, OCR binary not present; text path only this run")
        return 0
    cache = jload(OCRC, {}) or {}
    n = 0
    for u in todo:
        try:
            cache[img_key(u)] = {"levels": read_labels(fetch_img(u)), "read": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%MZ")}
            n += 1
        except Exception as e:  # image gone or unreadable: retry next run, never block
            print(f"dp_lines: image skipped ({type(e).__name__})")
    jsave(OCRC, cache)
    print(f"dp_lines: read {n} image(s)")
    return n


# ---------------------------------------------------------------- update
def near(v, xs, tol=TOL):
    best = min(xs, key=lambda x: abs(x - v), default=None)
    return best if best is not None and abs(best - v) <= tol else None


def _cv(conv):
    """The stored convert block as a live_conv dict (multiplier form, so SPY levels convert exactly like the Command Center)."""
    r = conv.get("spx_per_spy") or (1 / conv["spy_per_spx"])
    return {"spx_per_spy": float(r), "es_minus_spx": float(conv["es_minus_spx"])}


def update():
    ocr()
    dp = jload(DP)
    if not isinstance(dp, dict) or not dp.get("levels"):
        print("dp_lines: no line list; nothing to do")
        return
    raw = jload(RAW, {}) or {}
    cache = jload(OCRC, {}) or {}
    board = jload(BOARD, {}) or {}
    conv = dp.get("convert") or {}
    k, basis = conv.get("spy_per_spx"), conv.get("es_minus_spx")
    spot_ref = ((board.get("close") or {}).get("SPY")) or dp.get("spot")
    listed = [float(l["spy"]) for l in dp["levels"]]
    # prices replaced by hand (e.g. a decimal correction): never re-added from post reads
    superseded = [float(x) for x in (dp.get("superseded") or [])]

    seen = {}       # line -> [days]
    chart_new = {}  # price -> first day, from chart images only
    pending = {}
    for p in raw.get("posts", []):
        day = et_day(p["at"])
        txt = [float(a or b) for a, b in TEXT_RE.findall(p.get("text", ""))]
        img = []
        for u in p.get("images", []):
            lv = (cache.get(img_key(u)) or {}).get("levels") or []
            if len(lv) >= 2:  # a chart of lines, not a stray number
                img += lv
        ok = lambda v: spot_ref is None or abs(v / spot_ref - 1) <= 0.12
        for v in [v for v in txt + img if ok(v)]:
            m = near(v, listed)
            if m is not None:
                seen.setdefault(m, set()).add(day)
            elif near(v, superseded) is not None:
                continue
            elif v in img:
                chart_new.setdefault(round(v, 2), day)
            else:
                pending.setdefault(round(v, 2), day)
    added = []
    for v, day in sorted(chart_new.items()):
        if near(v, listed) is None:
            dp["levels"].append({"spy": v, "status": "current", "color": "purple", "source_date": day,
                                 "note": f"new line, first drawn {md(day)}", "tier": "minor"})
            listed.append(v)
            seen.setdefault(v, set()).add(day)
            added.append(v)
    for l in dp["levels"]:
        m = seen.get(float(l["spy"]))
        if m:
            l["last_seen"] = max(m)
    dp["levels"].sort(key=lambda l: -float(l["spy"]))
    days = sorted({d for s in seen.values() for d in s})
    if days and days[-1] > str(dp.get("updated") or ""):
        dp["updated"] = days[-1]
    dp["confirmed"] = {d: sorted({v for v, s in seen.items() if d in s}, reverse=True) for d in days[-30:]}
    dp["pending"] = [{"spy": v, "day": d, "why": "named in text only; no chart shows it"} for v, d in sorted(pending.items()) if near(v, listed) is None]

    # spot follows the newest close the refresh has (never older than what is there)
    bc, ba = (board.get("close") or {}), str(board.get("asof") or "")[:10]
    if bc.get("SPY") and ba and ba >= str(dp.get("spot_asof") or "")[:10]:
        dp["spot"] = round(float(bc["SPY"]), 2)
        dp["spot_asof"] = f"{ba} close"
        dp["spot_note"] = f"{md(ba)} close"
    # SPX / ES columns from the current conversion
    if k and basis is not None:
        rows_by = {round(float(r["spy"]), 2): r for r in dp.get("rows") or []}
        rows = []
        cv = _cv(conv)
        for l in dp["levels"]:
            l["spx"], l["es"] = round(live_conv.spx_of_spy(float(l["spy"]), cv), 2), round(live_conv.es_of_spy(float(l["spy"]), cv), 2)
            r = dict(rows_by.get(round(float(l["spy"]), 2)) or {})
            r.update({kk: l[kk] for kk in ("spy", "status", "color", "source_date", "note", "tier") if kk in l})
            r.update({"spx": l["spx"], "es": l["es"]})
            if l.get("last_seen"):
                r["last_seen"] = l["last_seen"]
            rows.append(r)
        dp["rows"] = rows
        dp["level_prices"] = [float(l["spy"]) for l in dp["levels"]]
    upd = str(dp.get("updated") or "")
    nmaj = sum(1 for l in dp["levels"] if l.get("tier") != "minor")
    note = []
    if dp.get("spot_asof") and k:
        sp = float(dp["spot"])
        spx_c = float(bc["SPX"]) if bc.get("SPX") and ba == dp["spot_asof"][:10] else sp / k
        note.append(f"Spot is the {md(dp['spot_asof'][:10])} close (SPY {sp:.2f}, SPX {spx_c:.2f}). Conversion SPX = SPY × {_cv(conv)['spx_per_spy']:.4f}, ES = SPX + {basis:.2f} ({conv.get('label') or conv.get('asof', '')}).")
    if days:
        note.append(f"Lines confirmed through {md(upd)} close: {len(seen)} lines referenced in desk reads {md(days[0])}–{md(days[-1])}"
                    + (f"; new lines {', '.join(f'{v:.2f}' for v in added)}." if added else "; no new lines."))
    note.append(f"{nmaj} major / {len(dp['levels']) - nmaj} minor. Lines are carried until a new print replaces them.")
    dp["asof_note"] = " ".join(note)
    jsave(DP, dp)
    sweep_card(dp)
    print(f"dp_lines: updated {upd} · confirmed days {len(days)} · lines seen {len(seen)} · added {len(added)} · pending {len(dp['pending'])} · spot {dp.get('spot')} ({dp.get('spot_asof')})")


def sweep_card(dp):
    """Command Center card + ES ladder lines: the lines nearest the newest close, dated by the list's own date."""
    p = INP / "command_center" / "sweep.json"
    sw = jload(p)
    spot, upd = dp.get("spot"), str(dp.get("updated") or "")
    if not isinstance(sw, dict) or not spot or not upd:
        return
    spot, sa = float(spot), str(dp.get("spot_asof") or "")[:10]
    lv = [l for l in dp["levels"] if abs(float(l["spy"]) / spot - 1) <= 0.02]
    up = sorted([l for l in lv if float(l["spy"]) > spot], key=lambda l: float(l["spy"]))[:4]
    dn = sorted([l for l in lv if float(l["spy"]) <= spot], key=lambda l: -float(l["spy"]))[:4]
    def note(l):
        d = float(l["spy"]) - spot
        seen = f"last confirmed {md(l['last_seen'])}" if l.get("last_seen") else f"listed {md(l['source_date'])}" if l.get("source_date") else "carried line"
        return f"{l.get('tier') or 'major'} · {abs(d):.2f} {'above' if d > 0 else 'below'} the {md(sa)} close · {seen}" if sa else f"{l.get('tier') or 'major'} · {seen}"
    lines = [{"spy": float(l["spy"]), "label": f"{float(l['spy']):.2f}", "note": note(l)} for l in sorted(up + dn, key=lambda l: -float(l["spy"]))]
    low = min(float(l["spy"]) for l in dp["levels"])
    tail = f" · close is under the lowest line ({low:.2f})" if spot < low else ""
    # a list last confirmed before the newest close is not current: say it is waiting, with its own date
    if sa and upd[:10] < sa:
        lab = f"awaiting update · lines as of {md(upd)} (not confirmed since){tail}"
    else:
        lab = f"lines current through {md(upd)} close{tail}"
    sw["darkpool"] = {"asof": upd, "asof_label": lab, "lines": lines}
    jsave(p, sw)



# ---------------------------------------------------------------- manual dark pool lines
def merge_manual(dp):
    """Attaché manual dark pool lines (inputs/research/plans/manual_levels.json, SPY entries flagged "dp": true).
    Merged on every run so neither the nightly rebuild nor this step can drop them. A manual line within 0.15 of an
    existing line moves that line to the manual price and keeps its tier; otherwise it is added with its own tier.
    Returns True when the list changed."""
    try:
        sys.path.insert(0, str(DESK))
        import manual_levels as ML
        ms = ML.dp_entries()
    except Exception:
        return False
    if not ms or not isinstance(dp, dict) or not isinstance(dp.get("levels"), list):
        return False
    changed = False
    for m in ms:
        px = round(float(m["price"]), 2)
        lv = dp["levels"]
        near = [l for l in lv if abs(float(l["spy"]) - px) <= 0.15 + 1e-9]
        if near:
            l = min(near, key=lambda l: abs(float(l["spy"]) - px))
            if round(float(l["spy"]), 2) != px:
                l["spy"] = px
                changed = True
            continue
        lv.append({"spy": px, "status": "current", "color": "purple", "note": m["label"],
                   "tier": "major" if m["major"] else "minor", "manual": True})
        changed = True
    if not changed:
        return False
    lv = dp["levels"]
    lv.sort(key=lambda l: -float(l["spy"]))
    conv = dp.get("convert") or {}
    k, basis = conv.get("spy_per_spx"), conv.get("es_minus_spx")
    rows_by = {round(float(r["spy"]), 2): r for r in dp.get("rows") or [] if r.get("spy") is not None}
    rows = []
    for l in lv:
        if k and basis is not None:
            cv = _cv(conv)
            l["spx"] = round(live_conv.spx_of_spy(float(l["spy"]), cv), 2)
            l["es"] = round(live_conv.es_of_spy(float(l["spy"]), cv), 2)
        r = dict(rows_by.get(round(float(l["spy"]), 2)) or {})
        r.update({kk: l[kk] for kk in ("spy", "status", "color", "source_date", "note", "tier", "spx", "es", "last_seen") if kk in l})
        r.setdefault("type", l.get("status", "current"))
        rows.append(r)
    if dp.get("rows") is not None or rows:
        dp["rows"] = rows
    dp["level_prices"] = [float(l["spy"]) for l in lv]
    cl = dp.get("clusters")
    if isinstance(cl, dict) and isinstance(cl.get("zones"), list):
        have = [float(x) for z in cl["zones"] for x in z]
        for m in ms:
            if not any(abs(h - float(m["price"])) <= 0.15 + 1e-9 for h in have):
                cl["zones"].append([round(float(m["price"]), 2)])
                have.append(float(m["price"]))
    return True


def apply_manual():
    """Merge the manual dark pool lines into the stored list (and the Command Center card) even when update() kept the last good list."""
    dp = jload(DP)
    if merge_manual(dp):
        jsave(DP, dp)
        try:
            sweep_card(dp)
        except Exception:
            pass
        print(f"dp_lines: manual dark pool lines merged ({len(dp['levels'])} lines)")


if __name__ == "__main__":
    cmd = sys.argv[1] if len(sys.argv) > 1 else "update"
    if cmd == "ingest":
        ingest(sys.argv[2:])
    elif cmd == "ocr":
        ocr()
    elif cmd == "needs-ocr":
        sys.exit(0 if unread() else 1)
    else:
        try:
            update()
        except Exception as e:  # keep the last good list
            print(f"dp_lines: kept last good list ({type(e).__name__}: {e})")
        try:
            apply_manual()
        except Exception as e:
            print(f"dp_lines: manual dark pool lines not merged ({type(e).__name__})")
