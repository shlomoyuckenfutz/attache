#!/usr/bin/env python3
"""Dark-pool line list upkeep (SPY). Free data only; non-fatal; keeps the last good list.

  dp_lines.py ingest <payload.json> [...]   merge raw post payloads (JSON with data[] + includes.media[])
                                            into pipeline/inputs/dp_raw.json (id, time, short text, image urls; no
                                            authors or handles kept). Run by the desk sweep that reads the posts.
  dp_lines.py ocr                           read price labels and shaded dark-pool bands from post images not yet in
                                            the OCR cache (needs the free tesseract binary; skipped quietly without it).
  dp_lines.py needs-ocr                     exit 0 when some image is still unread (refresh uses it to decide on
                                            installing the OCR binary), 1 otherwise.
  dp_lines.py update                        ocr + confirm lines + roll spot/conversion; rewrites
                                            pipeline/inputs/spy_dark_pool.json only when every step succeeded.

Rules: a line named in post text or drawn in a post's chart image confirms an existing line (within 0.05).
A price not on the list is added only when a chart image shows it (either right-margin blue labels or shaded
"DARK POOL x.xB" bands >= $1B, kept as minor rows); a text-only new price waits in "pending" (text can carry typos;
the chart is the record). "updated" = the newest day with a confirmation.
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
MIN_BAND_B = 1.0  # $1B+ minor-row preference for shaded "DARK POOL x.xB" bands
TEXT_RE = re.compile(r"\$?(\d{3}(?:\.\d{1,2})?)\s*(?:dark\s*pool|dp)\b|dark\s*pool\s*level\s*(?:of|at)?\s*\$?(\d{3}(?:\.\d{1,2})?)", re.I)
LABEL_RE = re.compile(r"\$?(\d{3}\.\d{1,2})\b")
BAND_RE = re.compile(r"DARK\s*POOL\s*(\d+(?:\.\d+)?)\s*([BM])", re.I)
BAND_B8_RE = re.compile(r"DARK\s*POOL\s*(\d+\.\d)8\b", re.I)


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


def _fit_axis(ticks):
    """Robust linear fit price = a * y + b from (y, price) right-axis ticks. Returns (a, b) or None."""
    import numpy as np
    if len(ticks) < 2:
        return None
    slopes = []
    for i in range(len(ticks)):
        for j in range(i + 1, len(ticks)):
            dy = ticks[j][0] - ticks[i][0]
            if abs(dy) > 15:
                s = (ticks[j][1] - ticks[i][1]) / dy
                if s < 0:  # higher price sits at smaller y
                    slopes.append(s)
    if not slopes:
        return None
    a0 = float(np.median(slopes))
    b0 = float(np.median([v - a0 * y for y, v in ticks]))
    inliers = [(y, v) for y, v in ticks if abs((a0 * y + b0) - v) <= 0.06]
    if len(inliers) < 2:
        return None
    ys_in = np.array([y for y, _ in inliers], dtype=float)
    vs_in = np.array([v for _, v in inliers], dtype=float)
    a, b = np.polyfit(ys_in, vs_in, 1)
    max_err = float(np.max(np.abs(a * ys_in + b - vs_in)))
    if a >= 0 or max_err > 0.05:
        return None
    return float(a), float(b)


def _parse_band_tag(txt):
    """Parse 'DARK POOL 2.5B' or 'DARK POOL 555M' -> (size_b, label) or None."""
    m = BAND_RE.search(txt or "")
    if m:
        val, unit = float(m.group(1)), m.group(2).upper()
        return (val if unit == "B" else val / 1000.0), f"{m.group(1)}{unit}"
    m8 = BAND_B8_RE.search(txt or "")
    if m8:  # small sans-serif 'B' can OCR as '8' (e.g. '1.68' -> '1.6B')
        return float(m8.group(1)), f"{m8.group(1)}B"
    return None


def read_shaded_bands(blob):
    """Read shaded 'DARK POOL x.xB' horizontal bands: detect left teal pills, calibrate right price axis,
    measure gradient-canceled shaded band top/bottom rows, return midpoints + sizes."""
    import numpy as np
    from PIL import Image
    im = Image.open(io.BytesIO(blob)).convert("RGB")
    arr = np.asarray(im)
    h, w, _ = arr.shape
    if w < 400 or h < 200:
        return []

    # 1) Detect bright teal pills on the left side of the plot
    left = arr[:, :int(w * 0.25), :]
    R, G, B = left[:, :, 0].astype(int), left[:, :, 1].astype(int), left[:, :, 2].astype(int)
    teal = (G > 130) & (B > 150) & (G - R > 40) & (B - R > 50)
    ys = np.where(teal.sum(axis=1) >= 25)[0]
    if len(ys) == 0:
        return []
    spans = []
    start = prev = int(ys[0])
    for y in ys[1:]:
        y = int(y)
        if y <= prev + 3:
            prev = y
        else:
            if prev - start >= 6:
                spans.append((start, prev))
            start = prev = y
    if prev - start >= 6:
        spans.append((start, prev))
    if not spans:
        return []

    # 2) Calibrate y -> price from right price axis white tick labels
    ax = arr[:, int(w * 0.925):, :]
    axR, axG, axB = ax[:, :, 0].astype(int), ax[:, :, 1].astype(int), ax[:, :, 2].astype(int)
    mx = np.maximum(np.maximum(axR, axG), axB)
    mn = np.minimum(np.minimum(axR, axG), axB)
    white_txt = (mn > 125) & ((mx - mn) < 55)
    white_txt[(mn > 150).mean(axis=1) > 0.45, :] = False  # drop solid white callout boxes
    ax_im = Image.fromarray(np.where(white_txt, 0, 255).astype(np.uint8), mode="L")
    scale = 3
    ax_im = ax_im.resize((ax_im.width * scale, ax_im.height * scale), Image.LANCZOS)
    with tempfile.NamedTemporaryFile(suffix=".png") as f:
        ax_im.save(f.name)
        tsv = subprocess.run(["tesseract", f.name, "stdout", "--psm", "11",
                              "-c", "tessedit_char_whitelist=0123456789.", "tsv"],
                             capture_output=True, text=True, timeout=60).stdout
    ticks = []
    for line in tsv.splitlines()[1:]:
        cols = line.split("\t")
        if len(cols) < 12:
            continue
        m = re.fullmatch(r"(\d{3,4}\.\d{2})", cols[11].strip())
        if m:
            yc = (int(cols[7]) + int(cols[9]) / 2.0) / scale
            ticks.append((yc, float(m.group(1))))
    fit = _fit_axis(ticks)
    if fit is None:
        return []
    a, b = fit

    # 3) Gradient-canceled shaded band profile: plot interior vs unshaded left margin
    mid = arr[:, int(w * 0.18):int(w * 0.74), :]
    mgn = arr[:, int(w * 0.055):int(w * 0.09), :]

    def row_med(sub):
        sR, sG, sB = sub[:, :, 0], sub[:, :, 1], sub[:, :, 2]
        msk = (sR < 55) & (sG < 115) & (sB > sG) & (sB > 25)
        rb = np.full(h, np.nan)
        rg = np.full(h, np.nan)
        for y in range(h):
            m = msk[y]
            if m.sum() >= 10:
                rb[y] = np.median(sB[y, m])
                rg[y] = np.median(sG[y, m])
        return rg, rb

    in_g, in_b = row_med(mid)
    mg_g, mg_b = row_med(mgn)
    valid_mg = ~np.isnan(mg_b)
    if valid_mg.sum() < 20:
        return []
    ys_all = np.arange(h)
    mg_b = np.interp(ys_all, ys_all[valid_mg], mg_b[valid_mg])
    mg_g = np.interp(ys_all, ys_all[valid_mg], mg_g[valid_mg])
    diff_b = in_b - mg_b
    diff_g = in_g - mg_g
    is_band = (~np.isnan(diff_b)) & (diff_b >= 7.0) & (diff_g >= 5.0)
    b_teal = ((mid[:, :, 1].astype(int) - mg_g[:, None] >= 22)
              & (mid[:, :, 2].astype(int) - mg_b[:, None] >= 26)
              & (mid[:, :, 0] < 55))
    is_border = b_teal.mean(axis=1) >= 0.45

    # 4) OCR each teal pill and measure its shaded band top/bottom rows
    out = []
    for idx, (y0, y1) in enumerate(spans):
        xs = np.where(teal[y0:y1 + 1].any(axis=0))[0]
        if len(xs) == 0:
            continue
        x0, x1 = max(0, int(xs.min()) - 2), min(left.shape[1], int(xs.max()) + 2)
        crop = left[max(0, y0 - 2):min(h, y1 + 3), x0:x1]
        cr = crop[:, :, 0].astype(float)
        lo, hi = np.percentile(cr, 15), np.percentile(cr, 99)
        if hi - lo < 20:
            continue
        norm = np.clip((cr - lo) / (hi - lo) * 255.0, 0, 255)
        pim = Image.fromarray((255 - norm).astype(np.uint8), mode="L")
        pim = pim.resize((pim.width * 4, pim.height * 4), Image.BICUBIC)
        pa = np.asarray(pim)
        pim = Image.fromarray(np.where(pa < 130, 0, 255).astype(np.uint8), mode="L")
        with tempfile.NamedTemporaryFile(suffix=".png") as f:
            pim.save(f.name)
            txt = subprocess.run(["tesseract", f.name, "stdout", "--psm", "7",
                                  "-c", "tessedit_char_whitelist=DARKPOLBM0123456789. "],
                                 capture_output=True, text=True, timeout=60).stdout.strip()
        parsed = _parse_band_tag(txt)
        if parsed is None:
            continue
        size_b, size_lbl = parsed

        yc_p = (y0 + y1) // 2
        has_prev = idx > 0 and (y0 - spans[idx - 1][1]) < 40
        has_next = idx + 1 < len(spans) and (spans[idx + 1][0] - y1) < 40
        min_y = (spans[idx - 1][1] + y0) // 2 if has_prev else 0
        max_y = (y1 + spans[idx + 1][0]) // 2 if has_next else h - 1
        bt = yc_p
        while bt > min_y:
            if has_prev and is_border[bt] and bt < y0:
                break
            if is_band[bt - 1]:
                bt -= 1
            elif bt - 2 >= min_y and is_band[bt - 2]:
                bt -= 2
            elif bt - 3 >= min_y and is_band[bt - 3]:
                bt -= 3
            else:
                break
        bb = yc_p
        while bb < max_y:
            if has_next and is_border[bb] and bb > y1:
                break
            if is_band[bb + 1]:
                bb += 1
            elif bb + 2 <= max_y and is_band[bb + 2]:
                bb += 2
            elif bb + 3 <= max_y and is_band[bb + 3]:
                bb += 3
            else:
                break
        if bb - bt < 3:
            bt, bb = y0, y1
        ym = (bt + bb) / 2.0
        pt = round(float(a * bt + b), 2)
        pb = round(float(a * bb + b), 2)
        pm = round(float(a * ym + b), 2)
        out.append({"spy": pm, "top": pt, "bot": pb, "size_b": round(size_b, 4), "size": size_lbl})
    out.sort(key=lambda x: -float(x["spy"]))
    return out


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
            blob = fetch_img(u)
            entry = {"levels": read_labels(blob), "read": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%MZ")}
            bands = read_shaded_bands(blob)
            if bands:
                entry["bands"] = bands
            cache[img_key(u)] = entry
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
    chart_new = {}  # price -> (first day, optional band dict), from chart images only
    pending = {}
    ok = lambda v: spot_ref is None or abs(v / spot_ref - 1) <= 0.12
    for p in raw.get("posts", []):
        day = et_day(p["at"])
        txt = [float(a or b) for a, b in TEXT_RE.findall(p.get("text", ""))]
        img = []
        bands = []
        for u in p.get("images", []):
            rec = cache.get(img_key(u)) or {}
            lv = rec.get("levels") or []
            if len(lv) >= 2:  # a chart of lines, not a stray number
                img += lv
            for b in rec.get("bands") or []:
                if float(b.get("size_b") or 0) >= MIN_BAND_B and b.get("spy") is not None:
                    bands.append(b)
        for v in [v for v in txt + img if ok(v)]:
            m = near(v, listed)
            if m is not None:
                seen.setdefault(m, set()).add(day)
            elif near(v, superseded) is not None:
                continue
            elif v in img:
                chart_new.setdefault(round(v, 2), (day, None))
            else:
                pending.setdefault(round(v, 2), day)
        for b in bands:
            v = round(float(b["spy"]), 2)
            if not ok(v):
                continue
            m = near(v, listed)
            if m is not None:
                seen.setdefault(m, set()).add(day)
            elif near(v, superseded) is not None:
                continue
            else:
                # merge nearby new band reads across multiple intraday charts into one candidate
                ex = near(v, list(chart_new.keys()))
                if ex is not None:
                    prev_day, prev_b = chart_new[ex]
                    if prev_b is None or float(b.get("size_b") or 0) > float(prev_b.get("size_b") or 0):
                        chart_new[ex] = (min(prev_day, day), b)
                else:
                    chart_new[v] = (day, b)
    added = []
    for v, (day, band) in sorted(chart_new.items()):
        if near(v, listed) is None:
            if band and band.get("size"):
                rng = f" ({float(band['bot']):.2f}–{float(band['top']):.2f})" if band.get("bot") and band.get("top") else ""
                note_txt = f"${band['size']} dark pool zone{rng}, first drawn {md(day)}"
            else:
                note_txt = f"new line, first drawn {md(day)}"
            dp["levels"].append({"spy": v, "status": "current", "color": "purple", "source_date": day,
                                 "note": note_txt, "tier": "minor"})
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
