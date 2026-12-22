"""Attaché bias-gauge flip posts to the desk's plan channel (Everett 12/16).

Runs after bias_gauge.py in pipeline/refresh.sh (non-fatal). Posts only when the freshly built gauge label is
BULLISH or BEARISH and differs from the last POSTED label (pipeline/inputs/bias_flip_state.json), on weekdays
6:30 AM-1:00 PM PT, and only when the gauge reading is fresh. Flips into NEUTRAL never post.

Usage: python3 bias_flip_post.py [--dry-run] [--label BULLISH|BEARISH|NEUTRAL] [--now ISO] [--gauge PATH] [--state PATH]
  --dry-run  print the message for the current gauge (or the --label override) and the decision; posts nothing,
             writes nothing, never contacts the channel.
The channel token is read from PLAN_BOT_TOKEN (mapped from the repo secret in the workflow) and is never printed; logs carry only the HTTP status and message id.
"""
import argparse, hashlib, json, os, re, sys, urllib.error, urllib.request
from datetime import datetime, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

HERE = Path(__file__).resolve().parent
GAUGE = HERE / "es_levels" / "bias_gauge.json"
STATE = HERE.parent / "inputs" / "bias_flip_state.json"
PENDING = HERE.parent / "cache" / "bias_flip_pending.json"
CHANNEL = "1581119835247616051"
PT = ZoneInfo("America/Los_Angeles")
HEAD = "ATTACHÉ BIAS →"
STALE_MIN = 30
DIRECTIONAL = ("BULLISH", "BEARISH")
INTERNAL = re.compile(r"(?i)first blade|\bFB\b|riptide|gauntlet|blast radius|iron ladder|\bpaper\b|\berror\b")


def log(msg):
    print("bias_flip: " + msg, flush=True)


def _load(p):
    try:
        t = Path(p).read_text(encoding="utf-8")
        if t.lstrip().startswith('{"attache":'):
            return None  # still locked: never act on unreadable state
        return json.loads(t)
    except Exception:
        return None


def fmt_px(x):
    return f"{x:.2f}"


def fmt_es(x):
    """/ES price on a quarter-point tick: whole numbers bare, otherwise two decimals (7416.25, 7416.50)."""
    q = round(float(x) * 4) / 4
    return f"{q:.0f}" if q == int(q) else f"{q:.2f}"


def es_conv():
    """Live SPY -> /ES conversion (live_conv, the same one every Attaché page uses), with its own fallbacks
    (last good values, close basis, fixed defaults). None only if the converter itself cannot be loaded."""
    try:
        sys.path.insert(0, str(HERE))
        import live_conv
        c = live_conv.load(save=False)
        if float(c.get("spx_per_spy") or 0) > 0:
            return c
    except Exception:
        pass
    return None


def to_es(x, c):
    return float(x) * float(c["spx_per_spy"]) + float(c.get("es_minus_spx") or 0)


def _nums(s):
    return [float(n) for n in re.findall(r"\d+(?:\.\d+)?", str(s or ""))]


def levels(g):
    """Key levels carried by the votes: pivot, ORB low/high, overnight low/high, implied low/high, gamma flip."""
    v = {z.get("k"): z for z in g.get("votes") or []}
    L = {}
    m = re.search(r"pivot\s+(\d+(?:\.\d+)?)", str((v.get("FB · SPY") or {}).get("x", "")))
    if m: L["pivot"] = float(m.group(1))
    n = _nums((v.get("ORB15") or {}).get("x", ""))
    if len(n) >= 2: L["orb_lo"], L["orb_hi"] = min(n[:2]), max(n[:2])
    n = _nums((v.get("ON RANGE") or {}).get("x", ""))
    if len(n) >= 2: L["on_lo"], L["on_hi"] = min(n[:2]), max(n[:2])
    n = _nums((v.get("BLAST RADIUS") or {}).get("x", ""))
    if len(n) >= 2: L["im_lo"], L["im_hi"] = min(n[:2]), max(n[:2])
    m = re.search(r"flip\s+(\d+(?:\.\d+)?)", str((v.get("GAMMA FLIP") or {}).get("x", "")))
    if m: L["flip"] = float(m.group(1))
    return L


def phrase(z, L, tag=""):
    """Plain words for one agreeing vote, or None when the vote has no plain mapping."""
    k, up = z.get("k"), z.get("v", 0) > 0
    if k == "ORB15":
        if "confirmed break" not in str(z.get("x", "")):
            return ("trading above" if up else "trading below") + " the 15-min opening range"
        return "broke and held " + ("above" if up else "below") + " the 15-min opening range"
    if k == "VWAP": return ("over" if up else "under") + " VWAP"
    if k == "FB · SPY":
        return ("above" if up else "below") + (f" the {tag}{(fmt_es if tag else fmt_px)(L['pivot'])} pivot" if "pivot" in L else " the pivot")
    if k == "GAMMA FLIP":
        return ("above" if up else "below") + (f" the {tag}{(fmt_es if tag else fmt_px)(L['flip'])} gamma flip" if "flip" in L else " the gamma flip")
    if k == "DEALER DELTA": return "dealer positioning leans " + ("bullish" if up else "bearish")
    if k == "EMA": return "short-term trend " + ("up" if up else "down")
    if k == "ON RANGE": return ("above" if up else "below") + " the overnight range"
    if k == "BLAST RADIUS": return "in the " + ("upper" if up else "lower") + " part of today's implied range"
    return None


def why(g, label, L, tag=""):
    want = 1 if label == "BULLISH" else -1
    agree = [z for z in g.get("votes") or [] if z.get("v") == want]
    agree.sort(key=lambda z: -float(z.get("w") or 0))  # stable: ties keep gauge order
    out = []
    for z in agree:
        p = phrase(z, L, tag)
        if p and p not in out: out.append(p)
        if len(out) == 3: break
    if not out:
        return "several reads lean " + label.lower() + "."
    s = out[0] if len(out) == 1 else ", ".join(out[:-1]) + " and " + out[-1]
    return s[0].upper() + s[1:] + "."


def _uniq(vals, desc):
    out = []
    for x in sorted(vals, reverse=desc):
        if all(abs(x - y) > 0.005 for y in out): out.append(x)
    return out


def rest_of_day(g, label, L, tag=""):
    px = float(g.get("px"))
    allv = list(L.values())
    bull = label == "BULLISH"
    # hold: nearest support(s) under price (pivot / ORB high) for bullish; mirror (pivot / ORB low) for bearish
    hold_keys = ("pivot", "orb_hi") if bull else ("pivot", "orb_lo")
    side = (lambda x: x < px) if bull else (lambda x: x > px)
    holds = _uniq([L[k] for k in hold_keys if k in L and side(L[k])], desc=bull)
    if not holds:  # fall back to the nearest level on that side
        holds = _uniq([x for x in allv if side(x)], desc=bull)[:1]
    holds = holds[:2]
    # targets: next 1-2 levels beyond price in the direction of the label
    beyond = (lambda x: x > px) if bull else (lambda x: x < px)
    tg = _uniq([x for x in allv if beyond(x)], desc=not bull)[:2]
    if holds:
        hs = tag + " / ".join((fmt_es if tag else fmt_px)(x) for x in holds)
        s0 = f"holding {hs} keeps the bullish lean" if bull else f"staying below {hs} keeps the bearish lean"
    else:
        s0 = (f"holding above {tag}{(fmt_es if tag else fmt_px)(px)} keeps the bullish lean" if bull else f"staying below {tag}{(fmt_es if tag else fmt_px)(px)} keeps the bearish lean")
    if len(tg) == 2: s0 += f", with targets at {tag}{(fmt_es if tag else fmt_px)(tg[0])} and then {tag}{(fmt_es if tag else fmt_px)(tg[1])}."
    elif len(tg) == 1: s0 += f", with a target at {tag}{(fmt_es if tag else fmt_px)(tg[0])}."
    else: s0 += "."
    parts = [s0]
    # flips back: losing the farther hold turns it neutral; the next level beyond that is the opposite line
    if holds:
        far = holds[-1]
        opp = None
        pref = "orb_lo" if bull else "orb_hi"
        if pref in L and (L[pref] < far - 0.005 if bull else L[pref] > far + 0.005):
            opp = L[pref]
        else:
            c = [x for x in allv if (x < far - 0.005 if bull else x > far + 0.005)]
            if c: opp = max(c) if bull else min(c)
        if bull:
            s = f"Losing {tag}{(fmt_es if tag else fmt_px)(far)} turns it back to neutral"
            s += f", and {tag}{(fmt_es if tag else fmt_px)(opp)} is the bear line." if opp is not None else "."
        else:
            s = f"Reclaiming {tag}{(fmt_es if tag else fmt_px)(far)} turns it back to neutral"
            s += f", and {tag}{(fmt_es if tag else fmt_px)(opp)} is the bull line." if opp is not None else "."
        parts.append(s)
    return " ".join(parts)


def time_pt(asof):
    m = re.search(r"(\d{1,2}):(\d{2})", str(asof or ""))
    if not m: return ""
    h, mi = int(m.group(1)), m.group(2)
    return f"{h % 12 or 12}:{mi} {'AM' if h < 12 else 'PM'} PT"


def asof_dt(asof, now):
    m = re.match(r"\s*(\d{1,2})-(\d{1,2})\s+(\d{1,2}):(\d{2})", str(asof or ""))
    if not m: return None
    mo, d, h, mi = map(int, m.groups())
    now = now.astimezone(PT)
    try:
        t = datetime(now.year, mo, d, h, mi, tzinfo=PT)
    except ValueError:
        return None
    if (t - now).days > 180: t = t.replace(year=now.year - 1)
    return t


def build_message(g, label=None, conv="auto"):
    """Levels are chosen in SPY terms (as the gauge carries them), then quoted as /ES on the Why and Rest of day lines.
    conv: "auto" loads the live conversion; a dict pins it (tests). If no conversion is available at all, the prices
    stay as the gauge carries them (SPY) and are not labeled /ES, so a SPY number is never shown as /ES."""
    label = (label or g.get("label") or "").upper()
    L = levels(g)
    g = dict(g)
    if conv == "auto":
        conv = es_conv()
    tag = ""
    if conv:
        L = {k: to_es(v, conv) for k, v in L.items()}
        if g.get("px") is not None:
            g["px"] = to_es(g["px"], conv)
        tag = "/ES "
    sc = int(round(float(g.get("score") or 0)))
    line1 = f"**{HEAD} {label} ({sc:+d})** · {time_pt(g.get('asof'))}"
    return "\n".join(["@everyone", line1, "Why: " + why(g, label, L, tag), "Rest of day: " + rest_of_day(g, label, L, tag)])


def content_ok(msg):
    if INTERNAL.search(msg): return False
    try:
        sys.path.insert(0, str(HERE))
        import name_guard
        if name_guard.hit(msg): return False
    except Exception:
        return False  # cannot check: do not post
    return True


def in_window(now):
    now = now.astimezone(PT)
    hm = now.hour * 60 + now.minute
    return now.weekday() < 5 and 6 * 60 + 30 <= hm <= 13 * 60


def decide(g, state, now, label=None):
    """Return (post: bool, reason: str, label: str)."""
    label = (label or (g or {}).get("label") or "").upper()
    if not g: return False, "no gauge", label
    if state is None or not state.get("last_label"):
        return False, "no state", label
    if label not in DIRECTIONAL:
        return False, f"label {label or '?'} is not a directional flip", label
    if label == str(state.get("last_label")).upper():
        return False, f"no flip (last posted {state.get('last_label')})", label
    if not in_window(now):
        return False, "outside RTH window", label
    t = asof_dt(g.get("asof"), now)
    if t is None:
        return False, "gauge asof unreadable", label
    age = (now - t).total_seconds() / 60
    if age > STALE_MIN or age < -STALE_MIN:
        return False, f"gauge stale ({age:.0f} min)", label
    return True, "flip into " + label, label


def nonce_for(label, g):
    return hashlib.sha256(f"{label}|{g.get('asof')}".encode()).hexdigest()[:24]


def headline_label(content):
    m = re.search(re.escape(HEAD) + r"\s*(BULLISH|BEARISH|NEUTRAL)", str(content or ""))
    return m.group(1) if m else None


def _req(method, url, token, body=None, timeout=15):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, method=method)
    req.add_header("Authorization", "Bot " + token)
    req.add_header("User-Agent", "AttacheBot (https://github.com/shlomoyuckenfutz/attache, 1.0)")
    if data is not None: req.add_header("Content-Type", "application/json")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            txt = r.read().decode("utf-8", "replace")
            try: return r.status, json.loads(txt)
            except Exception: return r.status, None
    except urllib.error.HTTPError as e:
        return e.code, None
    except Exception:
        return 0, None


def channel_last(token, api, http=_req):
    """(ok, label, msg, status) of the newest bias post among the channel's last 10 messages."""
    st, msgs = http("GET", f"{api}/channels/{CHANNEL}/messages?limit=10", token)
    if st != 200 or not isinstance(msgs, list):
        return False, None, None, st
    for m in msgs:  # newest first
        lab = headline_label(m.get("content"))
        if lab: return True, lab, m, st
    return True, None, None, st


def save_state(path, st):
    path = Path(path); path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(st, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
    tmp.replace(path)


def run(argv=None, http=_req, now=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--label", choices=["BULLISH", "BEARISH", "NEUTRAL"])
    ap.add_argument("--now")
    ap.add_argument("--gauge", default=str(GAUGE))
    ap.add_argument("--state", default=str(STATE))
    a = ap.parse_args(argv)
    now = datetime.fromisoformat(a.now) if a.now else (now or datetime.now(timezone.utc))
    if now.tzinfo is None: now = now.replace(tzinfo=PT)
    g = _load(a.gauge)
    state = _load(a.state)

    if a.dry_run:
        if not g:
            print("dry-run: gauge unreadable"); return 0
        label = (a.label or g.get("label") or "").upper()
        if label in DIRECTIONAL:
            gg = dict(g)
            sc = float(g.get("score") or 0)
            if a.label and ((a.label == "BEARISH") != (sc < 0)):
                gg["score"] = -abs(sc) if a.label == "BEARISH" else abs(sc)
            msg = build_message(gg, label)
            print(msg)
            print("---")
            print("content check:", "ok" if content_ok(msg) else "FAILED (would skip)")
        ok, reason, _ = decide(g, state, now, a.label)
        print(f"dry-run decision at {now.astimezone(PT):%a %m-%d %H:%M} PT: {'POST' if ok else 'SKIP'} ({reason}); "
              f"last posted {(state or {}).get('last_label')}")
        return 0

    # A post that went out on an earlier run whose state push may have been lost: carry it forward first.
    pend = _load(PENDING)
    if pend and pend.get("last_label") and state is not None:
        if str(state.get("msg_id")) != str(pend.get("msg_id")) and pend.get("posted_at", "") > str(state.get("posted_at", "")):
            save_state(a.state, pend); state = pend
            log("carried forward a posted flip from the local pending record")

    ok, reason, label = decide(g, state, now)
    if not ok:
        log("skip: " + reason); return 0
    msg = build_message(g, label)
    if not content_ok(msg):
        log("skip: message failed the content check"); return 0
    token = os.environ.get("PLAN_BOT_TOKEN", "").strip()
    if not token:
        log("skip: no channel token in this run"); return 0
    api = str(state.get("api") or "").rstrip("/")
    if not api.startswith("https://"):
        log("skip: no channel endpoint in state"); return 0

    # Channel guard: the newest bias post in the channel is the truth about the last posted label.
    got, ch_label, ch_msg, st = channel_last(token, api, http)
    log(f"channel read status={st}")
    if not got:
        log("skip: could not read recent channel messages"); return 0
    if ch_label == label:
        st_new = dict(state)
        st_new.update({"last_label": label, "score": g.get("score"), "asof": g.get("asof"),
                       "msg_id": str((ch_msg or {}).get("id", "")), "recovered": True})
        save_state(a.state, st_new)
        log(f"skip: {label} is already the latest bias post in the channel; state synced"); return 0

    body = {"content": msg, "allowed_mentions": {"parse": ["everyone"]}, "nonce": nonce_for(label, g), "enforce_nonce": True}
    st, resp = http("POST", f"{api}/channels/{CHANNEL}/messages", token, body)
    mid = str((resp or {}).get("id", "")) if isinstance(resp, dict) else ""
    if st not in (200, 201) or not mid:
        log(f"post failed status={st}"); return 0
    new = dict(state)  # keeps the channel endpoint stored in the state
    new.pop("recovered", None)
    new.update({"last_label": label, "score": g.get("score"), "asof": g.get("asof"), "msg_id": mid,
                "posted_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")})
    save_state(a.state, new)
    try:
        Path(PENDING).parent.mkdir(parents=True, exist_ok=True); save_state(PENDING, new)
    except Exception:
        pass
    log(f"posted {label} status={st} id={mid}")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(run())
    except Exception as e:  # never fail the refresh
        log("skipped after an internal problem: " + type(e).__name__)
        sys.exit(0)
