#!/usr/bin/env python3
"""Push Attaché's existing GEX snapshot to the Attaché trades ledger (POST /admin/gex).

Source: the free GEX read written earlier in the same refresh (es_levels/free_gex/latest.json) plus the
Gamma Map board basis (inputs/positioning/board.json, ES_minus_SPX). Levels are the near-expiry set
(tick.<SYM>.all), the same set the Gamma Map board shows.

Mapping to the ledger's instruments (/MES, /MNQ, SPX, QQQ):
  SPX   <- SPX levels as computed
  QQQ   <- QQQ levels as computed
  /MES  <- SPX levels + the Gamma Map ES basis (MES quotes at the /ES price)
  /MNQ  <- never sent: Attaché has no NDX/NQ GEX read, and nothing is invented

Honesty rules: a symbol whose kept read is older than MAX_AGE_H hours, or dated before the previous
weekday, or flagged kept-from-previous while undated, is skipped. Missing / non-finite / non-positive
levels are left out. Nothing is sent when no instrument qualifies.

Safety: the token is read from env ATTACHE_TRADES_ADMIN_TOKEN and never printed. If it is unset the
script logs one skip line and exits 0. Network / HTTP problems log the status code only and exit 0,
so the refresh never fails because of this step. Runs after the refresh has unlocked the tree and
before it locks again, so it reads plain JSON and writes nothing to the repo.

usage: gex_push.py [--dry-run] [--root REPO_ROOT] [--url URL]
"""
import argparse, json, math, os, sys, urllib.error, urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

PT = ZoneInfo("America/Los_Angeles")
DEFAULT_URL = "https://attache-trades-webhook.shlomoyuckenfutz.workers.dev/admin/gex"
TOKEN_ENV = "ATTACHE_TRADES_ADMIN_TOKEN"
TIMEOUT_S = 10
MAX_AGE_H = 30.0
LEVELS = (("gamma_magnet", "magnet"), ("call_wall", "call_wall"), ("put_wall", "put_wall"), ("flip", "flip"))
TAG = "gex_push:"


def log(msg):
    print(f"{TAG} {msg}", flush=True)


def _load(p):
    try:
        d = json.loads(Path(p).read_text(encoding="utf-8"))
    except Exception:
        return None
    if not isinstance(d, dict) or "ct" in d and "iv" in d:  # still locked: unreadable
        return None
    return d


def _num(v):
    if isinstance(v, bool) or v is None:
        return None
    try:
        x = float(v)
    except (TypeError, ValueError):
        return None
    return x if math.isfinite(x) and x > 0 else None


def _src_time(tick):
    s = tick.get("src_ts_utc")
    if not isinstance(s, str):
        return None
    try:
        return datetime.strptime(s.strip(), "%Y-%m-%d %H:%M:%S").replace(tzinfo=timezone.utc)
    except ValueError:
        return None


def _prev_weekday(d):
    d = d - timedelta(days=1)
    while d.weekday() >= 5:
        d -= timedelta(days=1)
    return d


def freshness(tick, now):
    """(ok, note). Fresh reads pass. Kept (stale-flagged) reads pass only if dated within MAX_AGE_H
    and not older than the previous weekday."""
    src = _src_time(tick)
    if not tick.get("stale"):
        return True, "fresh"
    if src is None:
        return False, "kept read without a timestamp"
    age_h = (now - src).total_seconds() / 3600.0
    src_day = src.astimezone(PT).date()
    today = now.astimezone(PT).date()
    if age_h > MAX_AGE_H or src_day < _prev_weekday(today):
        return False, f"kept read too old ({src.astimezone(PT):%Y-%m-%d %H:%M} PT)"
    return True, f"kept read from {src.astimezone(PT):%Y-%m-%d %H:%M} PT"


def _levels(block, shift=0.0):
    out = {}
    for dst, src in LEVELS:
        x = _num((block or {}).get(src))
        if x is not None:
            out[dst] = round(x + shift, 2)
    return out


def build(root, now=None):
    """Return (payloads, notes). payloads: list of dicts ready for POST /admin/gex."""
    now = now or datetime.now(timezone.utc)
    root = Path(root)
    gx = _load(root / "pipeline/desk/es_levels/free_gex/latest.json")
    board = _load(root / "pipeline/inputs/positioning/board.json") or {}
    payloads, notes = [], []
    if gx is None:
        return [], ["GEX snapshot missing, unreadable or locked"]
    ticks = gx.get("tick") or {}

    def add(inst, sym, shift=0.0):
        t = ticks.get(sym)
        if not isinstance(t, dict):
            notes.append(f"{inst}: no {sym} read, skipped")
            return
        ok, why = freshness(t, now)
        if not ok:
            notes.append(f"{inst}: {why}, skipped")
            return
        lv = _levels(t.get("all"), shift)
        if not lv:
            notes.append(f"{inst}: no usable levels, skipped")
            return
        payloads.append({"instrument": inst, **lv})
        notes.append(f"{inst}: from {sym}{' + ES basis %.2f' % shift if shift else ''} ({why})")

    add("SPX", "SPX")
    add("QQQ", "QQQ")
    basis = _num_signed((board.get("basis") or {}).get("ES_minus_SPX"))
    if basis is None or abs(basis) >= 200:
        notes.append("/MES: no usable ES basis, skipped")
    else:
        add("/MES", "SPX", basis)
    notes.append("/MNQ: no NDX/NQ GEX read in Attaché, skipped")
    return payloads, notes


def _num_signed(v):
    if isinstance(v, bool) or v is None:
        return None
    try:
        x = float(v)
    except (TypeError, ValueError):
        return None
    return x if math.isfinite(x) else None


def post(url, payload, token, opener=None):
    """POST one payload. Returns HTTP status (int) or None on a network problem."""
    body = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(url, data=body, method="POST", headers={
        "Content-Type": "application/json",
        "Authorization": "Bearer " + token,
        "User-Agent": "attache-gex-push",
    })
    try:
        with (opener or urllib.request.urlopen)(req, timeout=TIMEOUT_S) as r:
            return int(getattr(r, "status", 0) or r.getcode())
    except urllib.error.HTTPError as e:
        return int(e.code)
    except Exception:
        return None


def main(argv=None, opener=None, now=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--root", default=str(Path(__file__).resolve().parents[2]))
    ap.add_argument("--url", default=os.environ.get("ATTACHE_TRADES_GEX_URL") or DEFAULT_URL)
    a = ap.parse_args(argv)
    token = (os.environ.get(TOKEN_ENV) or "").strip()
    try:
        payloads, notes = build(a.root, now)
        for n in notes:
            log(n)
        if a.dry_run:
            log(f"dry-run: target {a.url}; auth configured: {bool(token)}; {len(payloads)} payload(s); nothing sent")
            for p in payloads:
                print(json.dumps(p, sort_keys=False))
            return 0
        if not token:
            log("token unset, skipping")
            return 0
        if not payloads:
            log("nothing to send")
            return 0
        for p in payloads:
            st = post(a.url, p, token, opener)
            if st is None:
                log(f"{p['instrument']}: no response (network), skipped")
            elif 200 <= st < 300:
                log(f"{p['instrument']}: sent, HTTP {st}")
            else:
                log(f"{p['instrument']}: HTTP {st}, skipped")
    except Exception:  # never abort the refresh
        log("skipped (unexpected problem)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
