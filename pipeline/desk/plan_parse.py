#!/usr/bin/env python3
"""plan_parse.py - turn the desk's nightly multi-instrument plan draft (markdown) into the Command Center plans hand-off.

    plan_parse.py <plan.md> [--date YYYY-MM-DD] [--out pipeline/inputs/research/plans]

Writes <out>/<session_date>.json next to the research hand-off (inputs/research/YYYY-MM-DD.json). The Command Center
Plans view reads the newest file dated for the current or next session; older files render as "Last updated".

Instruments: ES, SPX, SPY, NQ, QQQ, VIX, GC (gold), BTC. A dual line "NQ 26,138.00 (QQQ 629.77)" feeds both NQ and QQQ.
Major / minor, first match wins:
  1. the draft's own words: "major" or "key" -> major, "minor" -> minor
  2. zones; prior-day and week highs, lows and closes; the call wall, put wall and gamma flip; and any level named in
     the bull path, the bear path or the gameplan -> major (this also keeps every path level out of the drop-down)
  3. everything else -> minor
  A level the research hand-off flags minor stays minor unless rule 1 or 2 makes it major.
  "Unknown counts as major" applies only where the draft gives no structure at all for that instrument (no words,
  zones, reference lines, walls or paths).
The draft's title line, emoji and any author text are dropped; only levels, paths, walls and notes are kept."""
from __future__ import annotations
import argparse, json, re, sys
from datetime import date, datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

PT = ZoneInfo("America/Los_Angeles")
HERE = Path(__file__).resolve().parent
INP = HERE.parent / "inputs"
ORDER = ["ES", "SPX", "SPY", "NQ", "QQQ", "VIX", "GC", "BTC"]
NAMES = {"ES": "/ES", "SPX": "SPX", "SPY": "SPY", "NQ": "/NQ", "QQQ": "QQQ", "VIX": "VIX", "GC": "Gold (/GC)", "BTC": "BTC"}
TOL = {"ES": 1.5, "SPX": 1.5, "SPY": 0.15, "NQ": 6.0, "QQQ": 0.15, "VIX": 0.05, "GC": 1.0, "BTC": 25.0}
_SPECIAL = re.compile(r"^(?:(?:mon|tues|wednes|thurs|fri)day (?:high|low|close)|week (?:high|low)|(?:monday|tuesday|wednesday|thursday|friday) high, week high)$", re.I)
NUM = r"\d[\d,]*(?:\.\d+)?"
DASH = r"\s*[\u2013\u2014-]\s*"


def section_keys(head: str):
    h = re.sub(r"[^A-Za-z/ ]", " ", head).upper()
    toks = set(h.replace("/", " ").split())
    if "NQ" in toks and "QQQ" in toks: return ["NQ", "QQQ"]
    for k, words in (("ES", {"ES"}), ("SPX", {"SPX"}), ("SPY", {"SPY"}), ("NQ", {"NQ"}), ("QQQ", {"QQQ"}), ("VIX", {"VIX"}),
                     ("GC", {"GC", "GOLD"}), ("BTC", {"BTC", "BITCOIN"})):
        if toks & words: return [k]
    return []


def num(s: str) -> float:
    return float(s.replace(",", ""))


def span(txt: str):
    """'6958-6960' -> (6958, 6960); '6849-54' -> (6849, 6854); '7010' -> (7010, None)."""
    m = re.fullmatch(rf"\s*({NUM}){DASH}({NUM})\s*", txt)
    if not m: return num(txt.strip()), None
    a, z = m.group(1).replace(",", ""), m.group(2).replace(",", "")
    lo = float(a)
    if "." not in z and "." not in a and len(z) < len(a):  # shorthand: 6849-54
        z = a[:len(a) - len(z)] + z
    hi = float(z)
    if hi < lo: lo, hi = hi, lo
    return lo, (hi if hi != lo else None)


def word_flag(label: str):
    l = label.lower()
    if re.search(r"\b(major|key)\b", l): return True
    if re.search(r"\bminor\b", l): return False
    return None


def is_special(label: str) -> bool:
    return any(_SPECIAL.match(x.strip()) for x in re.split(r",\s*", label) if x.strip()) or bool(re.search(r"\bweek (?:high|low)\b", label, re.I))


def research_flag(key: str, lo: float, hi, research: dict):
    rows = ((research or {}).get("levels") or {}).get(key) or []
    best = None
    for it in rows:
        if it.get("stale") or it.get("derived") or it.get("major") is None: continue
        try: p = float(it.get("price"))
        except Exception: continue
        z = it.get("zone") or []
        zlo, zhi = (min(map(float, z)), max(map(float, z))) if len(z) == 2 else (p, p)
        mid = lo if hi is None else (lo + hi) / 2
        d = 0.0 if zlo - 1e-9 <= mid <= zhi + 1e-9 else min(abs(mid - zlo), abs(mid - zhi))
        if d <= TOL.get(key, 0) and (best is None or d < best[0]): best = (d, bool(it["major"]))
    return None if best is None else best[1]


def classify(key, lo, hi, label, research):
    """Provisional tag from the draft's words, zones and reference lines; retag() finishes the job."""
    w = word_flag(label)
    if w is not None: return w, "plan"
    if hi is not None: return True, "zone"
    if is_special(label): return True, "reference line"
    return None, "later"


def clean_label(label: str) -> str:
    return re.sub(r"\s+", " ", label).strip(" .;")


def parse_walls(line: str):
    """'Call wall 700 · Put wall 680 · GEX flip 719.23 (- gamma)' (and the dual NQ (QQQ) form) -> {key: {...}}."""
    out = {}
    for part in re.split(r"\s*\u00b7\s*", line):
        m = re.search(r"(call wall|put wall|gex flip|flip)\s+(?:NQ\s+)?(" + NUM + r")(?:\s*\(QQQ\s+(" + NUM + r")\))?", part, re.I)
        if not m: continue
        kind = {"call wall": "call", "put wall": "put"}.get(m.group(1).lower(), "flip")
        g = re.search(r"\(([+\-\u2212])\s*gamma\)", part)
        primary = num(m.group(2))
        out.setdefault("_main", {})[kind] = primary
        if m.group(3): out.setdefault("QQQ", {})[kind] = num(m.group(3))
        if g and kind == "flip":
            sign = "negative" if g.group(1) in "-\u2212" else "positive"
            out.setdefault("_main", {})["gamma"] = sign
            if m.group(3): out.setdefault("QQQ", {})["gamma"] = sign
    return out


def parse_items(body: str):
    """Bullet body '6975 · 6988 – lost supports' or 'NQ 26,138.00 (QQQ 629.77) – label' -> [(key_or_None, lo, hi, label)]."""
    m = re.match(r"^(.*?[\d)])\s*[\u2013\u2014]\s*(.+)$", body) or re.match(r"^(.*?[\d)])\s+-\s+(.+)$", body)
    if not m: return []
    nums, label = m.group(1).strip(), clean_label(m.group(2))
    d = re.fullmatch(rf"NQ\s+({NUM})(?:{DASH}({NUM}))?\s*\(QQQ\s+({NUM})(?:{DASH}({NUM}))?\)", nums)
    if d:
        nlo, nhi = span(d.group(1) + ("-" + d.group(2) if d.group(2) else ""))
        qlo, qhi = span(d.group(3) + ("-" + d.group(4) if d.group(4) else ""))
        return [("NQ", nlo, nhi, label), ("QQQ", qlo, qhi, label)]
    out = []
    for piece in re.split(r"\s*\u00b7\s*", nums):
        if re.fullmatch(rf"{NUM}(?:{DASH}{NUM})?", piece.strip()):
            lo, hi = span(piece)
            out.append((None, lo, hi, label))
    return out


def parse_inline(body: str):
    """VIX style '25.57 Tuesday high · 26.53 Thursday high' -> [(None, lo, hi, label)]."""
    out = []
    for piece in re.split(r"\s*\u00b7\s*", body):
        m = re.match(rf"^\s*({NUM}(?:{DASH}{NUM})?)\s+(.+)$", piece)
        if m:
            lo, hi = span(m.group(1))
            out.append((None, lo, hi, clean_label(m.group(2))))
    return out


def split_bias(text: str):
    """Sentences that name an instrument go to it; the rest go to ES (the desk's anchor)."""
    out = {}
    for s in [x.strip() for x in re.split(r"(?<=[.;])\s+", text) if x.strip()]:
        s2 = s.rstrip(";").strip()
        hit = [k for k in ("BTC", "GC", "VIX", "NQ", "QQQ", "SPY", "SPX") if re.search(rf"(?<![A-Za-z]){k}(?![A-Za-z])", s2) or (k == "GC" and re.search(r"\bgold\b", s2, re.I))]
        for k in (hit or ["ES"]):
            out.setdefault(k, []).append(s2[0].upper() + s2[1:].rstrip("."))
    return {k: ". ".join(v) + "." for k, v in out.items()}


# ------------------------------------------------------------------ Bull vs Bear
_BB_HEAD = re.compile(r"^[^A-Za-z0-9/\n]*bull\s+vs\.?\s+bear(?=$|[\s:*_)\]#\u2013\u2014-])(.*)$", re.I)
_BB_LABEL = re.compile(r"^(?P<pre>[^A-Za-z0-9/\n]*?)(?P<lab>bull|bear|verdict)(?P<mid>[*_`]*)\s*[:\uFF1A](?P<rest>.*)$", re.I)
_BB_ES = re.compile(r"/ES\s*[:@]?\s*\$?\s*((?:\d{1,3}(?:,\d{3})+(?![\d,])|\d+)(?:\.\d+)?)", re.I)


def _bb_head(line: str):
    """(True, as_of) for a Bull vs Bear heading; (False, None) otherwise."""
    m = _BB_HEAD.match(line.strip().lstrip("\ufeff"))
    if not m: return False, None
    tail = re.sub(r"[*_`]", "", m.group(1)).strip()
    tail = re.sub(r"\s+#+$", "", tail).strip()
    if not tail.strip(":："): return True, None
    a = re.fullmatch(r":?\s*\(?\s*as\s+of\s*:?\s*(.*?)\s*\)?\s*:?", tail, re.I)
    if not a: return False, None
    value = a.group(1).strip()
    dt = re.search(r"\d{4}-\d{2}-\d{2}\s+\d{1,2}:\d{2}(?:\s+PT\b)?", value, re.I)
    return True, (dt.group(0) if dt else (value or None))


def _bb_label(line: str):
    m = _BB_LABEL.match(line.strip())
    if not m: return None
    rest = m.group("rest")
    pre = m.group("pre").rstrip()
    if not m.group("mid"):
        for mark in ("**", "__", "*", "_", "`"):
            if pre.endswith(mark) and rest.startswith(mark):
                rest = rest[len(mark):]
                break
    return m.group("lab").lower(), rest.strip()


def _bb_end(line: str) -> bool:
    if line.startswith("=====") or line.startswith("<!--") or re.match(r"^#{1,6}\s+", line): return True
    if re.fullmatch(r"-{3,}|\*{3,}|_{3,}", line): return True
    bold = re.fullmatch(r"\*\*(.+?)\*\*", line)
    if bold: return True
    plain = re.sub(r"^[^A-Za-z0-9/]+", "", line).replace("**", "")
    if re.match(r"^(?:bias(?:\s*:)|(?:events|gameplan)\b(?:\s*\([^)]*\))?\s*(?::|$)|(?:bull|bear)\s+path\s*:)", plain, re.I):
        return True
    # Instrument-level lists resume the ordinary plan.
    if re.match(r"^(?:above|below)\s*(?::|$)", plain, re.I): return True
    if line.startswith("\u2022") and parse_items(line.lstrip("\u2022 ").strip()): return True
    return False


def _bb_hard_end(line: str) -> bool:
    if line.startswith("=====") or line.startswith("<!--") or re.match(r"^#{1,6}\s+", line): return True
    if re.fullmatch(r"-{3,}|\*{3,}|_{3,}", line): return True
    bold = re.fullmatch(r"\*\*(.+?)\*\*", line)
    return bool(bold and section_keys(bold.group(1)))


def extract_bull_bear(text: str):
    """Remove Bull vs Bear blocks and return (first parsed block or None, remaining draft)."""
    lines = text.splitlines()
    kept, found = [], None
    i = 0
    removed = False
    while i < len(lines):
        is_head, as_of = _bb_head(lines[i])
        if not is_head:
            kept.append(lines[i]); i += 1
            continue
        removed = True
        i += 1
        fields = {"bull": [], "bear": [], "verdict": []}
        current = None
        while i < len(lines):
            line = lines[i].strip()
            if not line:
                i += 1
                continue
            if _bb_head(line)[0]: break
            lab = _bb_label(line)
            if lab:
                current = lab[0]
                if lab[1]: fields[current].append(lab[1])
                i += 1
                continue
            if _bb_end(line):
                # Bull/Bear text continues to the next label unless a new section has started.
                continuation = False
                if current in ("bull", "bear") and not _bb_hard_end(line):
                    for nxt in lines[i + 1:]:
                        nxt = nxt.strip()
                        if not nxt: continue
                        if _bb_head(nxt)[0] or _bb_hard_end(nxt): break
                        if _bb_label(nxt):
                            continuation = True
                            break
                if not continuation: break
            if current == "verdict" and fields["verdict"]:
                so_far = " ".join(fields["verdict"])
                # The verdict ends the block; allow only its pivot on a separate following line.
                if _BB_ES.search(so_far) or not _BB_ES.search(line):
                    break
            if current is None:
                break
            fields[current].append(line)
            i += 1
        verdict_text = " ".join(fields["verdict"])
        vm = re.search(r"\b(bullish|bearish|bull|bear|neutral)\b", verdict_text, re.I)
        verdict = None
        if vm:
            verdict = {"bullish": "bull", "bearish": "bear"}.get(vm.group(1).lower(), vm.group(1).lower())
        pm = _BB_ES.search(verdict_text)
        block = {"as_of_pt": as_of, "bull": " ".join(fields["bull"]), "bear": " ".join(fields["bear"]),
                 "verdict": verdict, "es_pivot": float(pm.group(1).replace(",", "")) if pm else None}
        if found is None: found = block
    return found, ("\n".join(kept) if removed else text)




def parse(text: str, session_date: str, research: dict | None = None) -> dict:
    bull_bear, text = extract_bull_bear(text)
    inst = {k: {"name": NAMES[k], "levels": [], "bull": "", "bear": "", "walls": {}, "ref_spot": None, "notes": []} for k in ORDER}
    seen = set()
    cur, side, bias, gameplan = [], None, "", ""
    for raw in text.splitlines():
        line = raw.strip()
        if not line: continue
        if re.match(r"^\W*gameplan\b", re.sub(r"^[^A-Za-z]+", "", line), re.I):
            gameplan = line.split(":", 1)[1] if ":" in line else ""
        if line.startswith("=====") or re.match(r"^\W*(events|gameplan)\b", re.sub(r"^[^A-Za-z]+", "", line), re.I) and not line.startswith("\u2022"):
            if re.match(r"^\W*(events|gameplan)", re.sub(r"^[^A-Za-z]+", "", line), re.I): cur = []
            side = None
            continue
        m = re.match(r"^\*\*(.+?)\*\*$", line)
        if m:
            cur, side = section_keys(m.group(1)), None
            seen.update(cur)
            continue
        if re.match(r"^bias\s*:", line, re.I):
            bias = line.split(":", 1)[1].strip(); continue
        if not cur: continue
        plain = re.sub(r"^[^\w\u2022/]+", "", line)
        ma = re.match(r"^(above|below)\b\s*:?\s*(.*)$", plain, re.I)
        if ma:
            side = "resistance" if ma.group(1).lower() == "above" else "support"
            if ma.group(2).strip():
                for _, lo, hi, lab in parse_inline(ma.group(2)):
                    for k in cur: _add(inst, k, lo, hi, lab, side, research)
            continue
        mp = re.match(r"^(bull|bear) path\s*:\s*(.+)$", plain, re.I)
        if mp:
            for k in cur: inst[k][mp.group(1).lower()] = clean_label(mp.group(2))
            continue
        if re.search(r"\b(call wall|put wall|gex flip)\b", plain, re.I):
            w = parse_walls(plain)
            for k in cur: inst[k]["walls"].update(w.get(k) or w.get("_main") or {})
            continue
        ms = re.match(rf"^spot\s+({NUM})\b", plain, re.I)
        if ms:
            for k in cur: inst[k]["ref_spot"] = num(ms.group(1))
            continue
        if line.startswith("\u2022") and side:
            for key, lo, hi, lab in parse_items(line.lstrip("\u2022 ").strip()):
                for k in ([key] if key else cur):
                    if k in cur: _add(inst, k, lo, hi, lab, side, research)
            continue
        for k in cur: inst[k]["notes"].append(clean_label(plain))
    if inst["QQQ"]["levels"] and inst["NQ"]["levels"]:
        inst["QQQ"]["bull"] = qqq_path(inst["QQQ"]["bull"], inst["NQ"]["levels"], inst["QQQ"]["levels"])
        inst["QQQ"]["bear"] = qqq_path(inst["QQQ"]["bear"], inst["NQ"]["levels"], inst["QQQ"]["levels"])
    for k in ("ES", "SPY", "QQQ"):
        if k in seen: merge_research(inst[k], k, research)
    for k in ORDER:
        if k in seen or inst[k]["levels"]: retag(k, inst[k], research, gameplan, prior_weekday(session_date))
    bsplit = split_bias(bias) if bias else {}
    out = {}
    for k in ORDER:
        v = inst[k]
        if k not in seen and not v["levels"]: continue
        v["bias"] = bsplit.get(k, "")
        v["levels"].sort(key=lambda r: -r["price"])
        out[k] = v
    plan = {"schema": 1, "session_date": session_date, "kind": "desk plan", "instruments": out}
    if bull_bear is not None: plan["bull_bear"] = bull_bear
    return plan


def qqq_path(path: str, nq_levels, qqq_levels) -> str:
    """A shared /NQ · QQQ path is written in NQ points; restate it in QQQ prices using the draft's own dual lines.
    If any number has no QQQ twin, keep the NQ numbers and say so."""
    if not path: return path
    pairs = {round(a["price"], 2): b["price"] for a, b in zip(nq_levels, qqq_levels)}  # appended in draft order, pairwise
    ok = True
    def sub(m):
        nonlocal ok
        x = round(num(m.group(0)), 2)
        if x in pairs: return f"{pairs[x]:.2f}"
        ok = False
        return m.group(0)
    out = re.sub(r"\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?", sub, path)
    return out if ok else "/NQ: " + path


_DAYN = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"]
_HL = r"(?:high|low)s?\b"
PATH_NUM = r"(?:\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)"



def prior_weekday(session_date):
    """Weekday name of the session before the plan's session (weekends skipped)."""
    try:
        d = date.fromisoformat(str(session_date)[:10]) - timedelta(days=1)
    except Exception:
        return None
    while d.weekday() >= 5: d -= timedelta(days=1)
    return _DAYN[d.weekday()]


def is_reference(label: str, prior_day) -> bool:
    """Prior-day high or low, or a week high or low. 'Tuesday post-close high' counts as Tuesday's high."""
    l = label.lower()
    if re.search(r"\bweek(?:ly)?\b[^,;]*\b" + _HL, l): return True
    if re.search(r"\b(?:prior[- ]day|previous[- ]day|yesterday'?s?)\b[^,;]*\b" + _HL, l): return True
    if prior_day:
        for part in re.split(r",\s*", l):
            if re.search(r"\b" + prior_day + r"\b", part) and re.search(r"\b" + _HL, part): return True
            if re.search(r"\b" + prior_day + r"\b", l) and re.search(r"\b" + _HL, part) and not re.search(r"\b(?:" + "|".join(_DAYN) + r")\b", part):
                return True
    return False


def path_numbers(text: str):
    """Numbers (and zone ends) named in a path or the gameplan. Shorthand zones '6849-54' give both ends."""
    out = []
    s = str(text or "")
    for m in re.finditer(PATH_NUM + r"(?:\s*[-\u2013\u2014]\s*(\d+(?:\.\d+)?))?", s):
        a = num(m.group(0).split("-")[0].split("\u2013")[0].split("\u2014")[0].strip())
        out.append(a)
        if m.group(1):
            z = m.group(1)
            head = m.group(0).split("-")[0].split("\u2013")[0].split("\u2014")[0].strip().replace(",", "")
            if "." not in z and "." not in head and len(z) < len(head):
                z = head[:len(head) - len(z)] + z
            out.append(float(z))
    return out


def near_level(r, xs, tol):
    lo, hi = r["price"], r.get("hi") if r.get("hi") is not None else r["price"]
    return any(lo - tol <= x <= hi + tol for x in xs)


def retag(key, v, research, gameplan="", prior_day=None):
    """Final major / minor tags for one instrument (see the module doc for the rule)."""
    levels = v["levels"]
    tol = TOL.get(key, 0)
    walls = [float(v["walls"][w]) for w in ("call", "put", "flip") if isinstance((v.get("walls") or {}).get(w), (int, float))]
    named = path_numbers(v.get("bull")) + path_numbers(v.get("bear")) + path_numbers(gameplan)
    structured = bool(walls or v.get("bull") or v.get("bear")) or any(
        word_flag(r["label"]) is not None or r.get("hi") is not None or is_reference(r["label"], prior_day) for r in levels)
    for r in levels:
        if r.get("major_by") == "research" and r.get("major") is False and word_flag(r["label"]) is None:
            r["major"], r["major_by"] = False, "research"   # the hand-off's own minor flag
            if near_level(r, named, tol): r["major"], r["major_by"] = True, "path"
            continue
        w = word_flag(r["label"])
        if w is not None:
            r["major"], r["major_by"] = w, "plan"
            if not w and near_level(r, named, tol): r["major"], r["major_by"] = True, "path"  # never hide a path level
            continue
        if r.get("hi") is not None:
            r["major"], r["major_by"] = True, "zone"; continue
        if is_reference(r["label"], prior_day):
            r["major"], r["major_by"] = True, "reference line"; continue
        if near_level(r, walls, tol):
            r["major"], r["major_by"] = True, "wall"; continue
        if near_level(r, named, tol):
            r["major"], r["major_by"] = True, "path"; continue
        if not structured:
            r["major"], r["major_by"] = True, "default"; continue
        r["major"], r["major_by"] = False, "other"


def merge_research(v, key, research):
    """Fold the research hand-off's other flagged levels for the same session into the tab, keeping their own major flag.
    The draft lists the levels the desk leads with; the hand-off carries the finer ladder, so this is where most minors come from."""
    have = [(r["price"], r["hi"]) for r in v["levels"]]
    if not have: return
    span_lo, span_hi = min(a for a, _ in have), max((b or a) for a, b in have)
    tol = TOL.get(key, 0)
    for it in ((research or {}).get("levels") or {}).get(key) or []:
        if it.get("stale") or it.get("derived") or not str(it.get("type", "")).startswith(("resistance", "support")): continue
        try: p = float(it["price"])
        except Exception: continue
        z = it.get("zone") or []
        lo, hi = (min(map(float, z)), max(map(float, z))) if len(z) == 2 else (p, None)
        if any((a - tol <= lo <= (b if b is not None else a) + tol) or (hi is not None and lo - tol <= a <= hi + tol) for a, b in have): continue
        lab = clean_label(re.split(r"[;(]", str(it.get("label") or ""))[0]) or it["type"]
        m = it.get("major")
        if m is None: continue  # only flagged rows; an unflagged hand-off row would land as major and crowd the tab
        major = bool(m)
        if not (span_lo - tol <= lo <= span_hi + tol): continue  # rows far outside the plan's range stay on the full ES map
        v["levels"].append({"price": lo, "hi": hi if hi != lo else None, "label": lab, "side": "resistance" if it["type"].startswith("resistance") else "support",
                            "major": major, "major_by": "research"})
        have.append((lo, hi))


def _add(inst, k, lo, hi, label, side, research):
    major, why = classify(k, lo, hi, label, research)
    inst[k]["levels"].append({"price": lo, "hi": hi, "label": label, "side": side, "major": major, "major_by": why})



# ------------------------------------------------------------------ name scrub
_HANDLE = re.compile(r"(?<![\w@])@[A-Za-z0-9_.]{2,}")
_CHAT = re.compile(r"\bdiscord\b", re.I)



_ATTRIB_PAREN = re.compile(r"\s*[\(\[]\s*(?:(?:via|per)\b|@)[^)\]]*[\)\]]", re.I)
_ATTRIB_PHRASE = re.compile(r"\s*(?:[,\u00b7;\-]\s*)?\b(?:via|per)\s+@?[^\s,;:()\[\]]+", re.I)
_ORPHAN_ATTRIB = re.compile(r"\s*(?:[,\u00b7;\-]\s*)?\b(?:via|per)\b(?=\s*(?:$|[,;:()\[\]]))", re.I)
_POSSESSIVE = re.compile(r"(?<![\w'])['\u2019]s\b")


def strip_attribution(s: str) -> str:
    """Drop whole attribution phrases: '(via X)', '[per X]', '(@X on ...)', 'via X', 'per X', 'per X on Y',
    and any 'via' / 'per' left standing alone once a name was removed."""
    if not s: return s
    s = _ATTRIB_PAREN.sub("", s)
    s = _ATTRIB_PHRASE.sub("", s)
    return s


def tidy(s: str) -> str:
    s = _ORPHAN_ATTRIB.sub("", s)
    s = _POSSESSIVE.sub("", s)
    s = re.sub(r"\s+\b(?:on|from|by)\b\s*(?=$|[,;:.)\]])", "", s, flags=re.I)  # dangling connector after a removed name
    s = re.sub(r"\(\s*(?:on|from|by|at)?\s*\)|\[\s*\]", "", s)
    s = re.sub(r"\s+([,;:.])", r"\1", s)
    s = re.sub(r"([,;:\u00b7])(?:\s*[,;:\u00b7])+", r"\1", s)
    s = re.sub(r"^[\s,;:\-\u2013\u00b7]+|[\s,;:\-\u2013\u00b7]+$", "", s)
    return re.sub(r"\s{2,}", " ", s).strip()


def _guard():
    try:
        sys.path.insert(0, str(HERE))
        import name_guard
        return name_guard
    except Exception:
        return None


def scrub_text(s: str) -> str:
    """Remove @handles, the chat-platform word, and every banned name (plain list when readable, salted hashes
    otherwise, via name_guard). Never logs what was removed."""
    if not s: return s
    s = strip_attribution(s)
    s = _HANDLE.sub("", s)
    s = _CHAT.sub("", s)
    g = _guard()
    if g is not None and g.hit(s):
        if g.CFG:
            s = g.strip(s, "")
        else:  # hashed mode: drop the token windows whose hash is banned
            toks = re.split(r"([^A-Za-z0-9]+)", s)
            words = [i for i, x in enumerate(toks) if x and re.match(r"[A-Za-z0-9]+$", x)]
            drop = set()
            for a in range(len(words)):
                for b in range(a, min(a + 3, len(words))):
                    acc = "".join(toks[words[k]].lower() for k in range(a, b + 1))
                    if len(acc) >= 4 and g._h(acc) in (g.HSET or set()):
                        drop.update(words[k] for k in range(a, b + 1))
            toks = [x for i, x in enumerate(toks) if i not in drop]
            s = "".join(toks)
    return tidy(s)


def scrub_plan(plan: dict) -> dict:
    for v in (plan.get("instruments") or {}).values():
        for r in v.get("levels") or []:
            r["label"] = scrub_text(r.get("label") or "")
        for f in ("bull", "bear", "bias"):
            if v.get(f): v[f] = scrub_text(v[f])
        v["notes"] = [x for x in (scrub_text(n) for n in v.get("notes") or []) if x]
    bb = plan.get("bull_bear")
    if isinstance(bb, dict):
        for f in ("bull", "bear"):
            if bb.get(f): bb[f] = scrub_text(bb[f])
    return plan


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("md")
    ap.add_argument("--date")
    ap.add_argument("--out", default=str(INP / "research" / "plans"))
    a = ap.parse_args(argv)
    p = Path(a.md)
    text = p.read_text(encoding="utf-8")
    d = a.date or (re.search(r"(\d{4}-\d{2}-\d{2})", p.name) or [None, None])[1]
    if not d: sys.exit("plan_parse: no session date (pass --date)")
    date.fromisoformat(d)
    research = None
    try:
        research = json.loads((INP / "research" / f"{d}.json").read_text(encoding="utf-8"))
        if str(research.get("session_date", d))[:10] != d: research = None
    except Exception:
        research = None
    # Extract before per-line scrubbing, which strips a trailing colon from a standalone label.
    bull_bear, text = extract_bull_bear(text)
    text = "\n".join(scrub_text(ln) if ln.strip() else ln for ln in text.splitlines())
    plan = parse(text, d, research)
    if bull_bear is not None: plan["bull_bear"] = bull_bear
    plan = scrub_plan(plan)
    try:  # Attaché manual levels for this session (manual_levels.json); cc_plans merges again at render, deduped
        import manual_levels as ML
        md = ML.load()
        for k, v in plan["instruments"].items():
            if v.get("levels") and ML.entries(d, k, md):
                v["levels"] = ML.merge_plan(v["levels"], d, k, v.get("ref_spot"), md)
    except Exception:
        pass
    plan["generated_at"] = datetime.fromtimestamp(p.stat().st_mtime, PT).isoformat(timespec="seconds")
    out = Path(a.out) / f"{d}.json"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(plan, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
    n = {k: (sum(r["major"] for r in v["levels"]), sum(not r["major"] for r in v["levels"])) for k, v in plan["instruments"].items()}
    print("plan_parse:", out, " ".join(f"{k} {a}/{b}" for k, (a, b) in n.items()))


if __name__ == "__main__":
    main()
