"""Daily VIX & SPX history cache + VIX Cheat Sheet stats (1990-present).
Fetches free public daily closes via qlib (no keys, works in GitHub Actions).
Caches raw history in es_levels/vix_history.csv and only appends new trading days.
Writes es_levels/vix_cheatsheet.json once per trading day (or on --force).
No vendor or source names are written to any output."""
from __future__ import annotations
import csv, json, math, sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

HERE = Path(__file__).resolve().parent
OUT_DIR = HERE / "es_levels"
OUT_DIR.mkdir(parents=True, exist_ok=True)
HIST_CSV = OUT_DIR / "vix_history.csv"
OUT_JSON = OUT_DIR / "vix_cheatsheet.json"
PT = ZoneInfo("America/Los_Angeles")

BUCKETS = [
    ("under_12", "Under 12", lambda v: v < 12.0),
    ("12_15", "12–15", lambda v: 12.0 <= v < 15.0),
    ("15_20", "15–20", lambda v: 15.0 <= v < 20.0),
    ("20_25", "20–25", lambda v: 20.0 <= v < 25.0),
    ("25_30", "25–30", lambda v: 25.0 <= v < 30.0),
    ("30_40", "30–40", lambda v: 30.0 <= v < 40.0),
    ("40_plus", "40+", lambda v: v >= 40.0),
    ("any", "Any day", lambda v: True),
]


def load_cache() -> dict[str, tuple[float, float]]:
    rows: dict[str, tuple[float, float]] = {}
    if not HIST_CSV.exists():
        return rows
    with HIST_CSV.open("r", encoding="utf-8", newline="") as f:
        for r in csv.DictReader(f):
            try:
                d = r["date"].strip()
                v = float(r["vix"])
                s = float(r["spx"])
                if d and math.isfinite(v) and math.isfinite(s) and v > 0 and s > 0:
                    rows[d] = (v, s)
            except Exception:
                continue
    return rows


def save_cache(rows: dict[str, tuple[float, float]]) -> None:
    tmp = HIST_CSV.with_suffix(".tmp")
    with tmp.open("w", encoding="utf-8", newline="") as f:
        w = csv.writer(f)
        w.writerow(["date", "vix", "spx"])
        for d in sorted(rows):
            v, s = rows[d]
            w.writerow([d, f"{v:.4f}", f"{s:.4f}"])
    tmp.replace(HIST_CSV)


def fetch_append(existing: dict[str, tuple[float, float]]) -> dict[str, tuple[float, float]]:
    import logging, qlib as yf
    logging.getLogger(yf.__name__).setLevel(logging.CRITICAL)
    if existing:
        last_d = max(existing)
        # 10-day overlap to catch any close revision, then append only newer dates
        start_dt = (datetime.strptime(last_d, "%Y-%m-%d") - timedelta(days=10)).strftime("%Y-%m-%d")
    else:
        start_dt = "1990-01-01"

    vdf = yf.Ticker("^VIX").history(start=start_dt, interval="1d", auto_adjust=False)
    sdf = yf.Ticker("^GSPC").history(start=start_dt, interval="1d", auto_adjust=False)
    vmap = {idx.strftime("%Y-%m-%d"): float(val) for idx, val in vdf["Close"].items() if math.isfinite(float(val)) and float(val) > 0}
    smap = {idx.strftime("%Y-%m-%d"): float(val) for idx, val in sdf["Close"].items() if math.isfinite(float(val)) and float(val) > 0}

    merged = dict(existing)
    for d in sorted(set(vmap) & set(smap)):
        merged[d] = (vmap[d], smap[d])
    return merged


def percentile(sorted_vals: list[float], p: float) -> float:
    if not sorted_vals:
        return 0.0
    k = (len(sorted_vals) - 1) * (p / 100.0)
    f = math.floor(k)
    c = math.ceil(k)
    if f == c:
        return sorted_vals[int(k)]
    return sorted_vals[f] * (c - k) + sorted_vals[c] * (k - f)


def median(vals: list[float]) -> float | None:
    if not vals:
        return None
    s = sorted(vals)
    n = len(s)
    return s[n // 2] if n % 2 == 1 else 0.5 * (s[n // 2 - 1] + s[n // 2])


def bucket_of(v: float) -> str:
    for bid, _, fn in BUCKETS[:-1]:
        if fn(v):
            return bid
    return "any"


def compute_stats(rows: dict[str, tuple[float, float]]) -> dict:
    dates = sorted(rows)
    n = len(dates)
    vix = [rows[d][0] for d in dates]
    spx = [rows[d][1] for d in dates]
    years = [d[:4] for d in dates]

    # Daily SPX returns r[i] = (spx[i] / spx[i-1]) - 1 for i >= 1
    daily_ret: list[float | None] = [None] * n
    for i in range(1, n):
        daily_ret[i] = (spx[i] / spx[i - 1]) - 1.0

    # Precompute next-day abs move, next-21d realized vol, 1m/3m/12m SPX forward returns, and 1m VIX
    next_abs = [None] * n
    rv_21 = [None] * n
    fwd_1m = [None] * n
    fwd_3m = [None] * n
    fwd_12m = [None] * n
    vix_1m = [None] * n

    for i in range(n):
        if i + 1 < n and daily_ret[i + 1] is not None:
            next_abs[i] = abs(daily_ret[i + 1]) * 100.0
        if i + 21 < n:
            seg = [daily_ret[j] for j in range(i + 1, i + 22) if daily_ret[j] is not None]
            if len(seg) == 21:
                mean_r = sum(seg) / 21.0
                var = sum((x - mean_r) ** 2 for x in seg) / 20.0
                rv_21[i] = math.sqrt(var * 252.0) * 100.0
            fwd_1m[i] = ((spx[i + 21] / spx[i]) - 1.0) * 100.0
            vix_1m[i] = vix[i + 21]
        if i + 63 < n:
            fwd_3m[i] = ((spx[i + 63] / spx[i]) - 1.0) * 100.0
        if i + 252 < n:
            fwd_12m[i] = ((spx[i + 252] / spx[i]) - 1.0) * 100.0

    vix_sorted = sorted(vix)
    lo_idx = min(range(n), key=lambda i: vix[i])
    hi_idx = max(range(n), key=lambda i: vix[i])

    pcts = [
        {"p": p, "vix": round(percentile(vix_sorted, p), 2)}
        for p in (5, 10, 25, 50, 75, 90, 95, 99)
    ]

    bucket_rows = []
    for bid, label, fn in BUCKETS:
        idxs = [i for i in range(n) if fn(vix[i])]
        cnt = len(idxs)
        na = [next_abs[i] for i in idxs if next_abs[i] is not None]
        rv = [rv_21[i] for i in idxs if rv_21[i] is not None]
        f1 = [fwd_1m[i] for i in idxs if fwd_1m[i] is not None]
        f3 = [fwd_3m[i] for i in idxs if fwd_3m[i] is not None]
        f12 = [fwd_12m[i] for i in idxs if fwd_12m[i] is not None]
        v1 = [(vix_1m[i], vix[i]) for i in idxs if vix_1m[i] is not None]

        bucket_rows.append({
            "id": bid,
            "label": label,
            "days": cnt,
            "share_pct": round(100.0 * cnt / n, 1) if n else 0.0,
            "years_seen": len({years[i] for i in idxs}),
            "next_day_typ_pct": round(median(na), 2) if na else None,
            "move_1pct_pct": round(100.0 * sum(1 for x in na if x >= 1.0) / len(na), 1) if na else None,
            "move_2pct_pct": round(100.0 * sum(1 for x in na if x >= 2.0) / len(na), 1) if na else None,
            "next_mo_rv": round(median(rv), 1) if rv else None,
            "fwd_1m_med": round(median(f1), 2) if f1 else None,
            "fwd_1m_up": round(100.0 * sum(1 for x in f1 if x > 0) / len(f1), 1) if f1 else None,
            "fwd_1m_worst": round(min(f1), 1) if f1 else None,
            "fwd_3m_med": round(median(f3), 2) if f3 else None,
            "fwd_3m_up": round(100.0 * sum(1 for x in f3 if x > 0) / len(f3), 1) if f3 else None,
            "fwd_12m_med": round(median(f12), 2) if f12 else None,
            "fwd_12m_up": round(100.0 * sum(1 for x in f12 if x > 0) / len(f12), 1) if f12 else None,
            "vix_1m_med": round(median([x[0] for x in v1]), 2) if v1 else None,
            "vix_1m_lower_pct": round(100.0 * sum(1 for nxt, cur in v1 if nxt < cur) / len(v1), 1) if v1 else None,
        })

    now_pt = datetime.now(timezone.utc).astimezone(PT)
    last_d = dates[-1]
    last_dt = datetime.strptime(last_d, "%Y-%m-%d")
    first_dt = datetime.strptime(dates[0], "%Y-%m-%d")
    return {
        "as_of_pt": now_pt.strftime("%Y-%m-%d %H:%M"),
        "built_date_pt": now_pt.strftime("%Y-%m-%d"),
        "span_label": f"{first_dt.year}–{last_dt.strftime('%b %Y')}",
        "first_date": dates[0],
        "last_date": last_d,
        "last_date_label": f"{last_dt.strftime('%b')} {last_dt.day}, {last_dt.year}",
        "total_days": n,
        "current_vix": round(vix[-1], 2),
        "current_spx": round(spx[-1], 2),
        "current_bucket": bucket_of(vix[-1]),
        "summary": {
            "median": round(median(vix), 2),
            "average": round(sum(vix) / n, 2),
            "lowest": round(vix[lo_idx], 2),
            "lowest_date": dates[lo_idx],
            "highest": round(vix[hi_idx], 2),
            "highest_date": dates[hi_idx],
        },
        "percentiles": pcts,
        "buckets": bucket_rows,
    }


def main(argv=None) -> int:
    args = argv if argv is not None else sys.argv[1:]
    force = "--force" in args
    now_pt = datetime.now(timezone.utc).astimezone(PT)
    today_pt = now_pt.strftime("%Y-%m-%d")

    # Once-a-day guard: skip network fetch if already built for today after 1:15 PM PT (4:15 PM ET close)
    if not force and OUT_JSON.exists() and HIST_CSV.exists():
        try:
            cur = json.loads(OUT_JSON.read_text(encoding="utf-8"))
            if cur.get("built_date_pt") == today_pt and (now_pt.hour < 13 or (now_pt.hour == 13 and now_pt.minute < 15) or cur.get("last_date") == today_pt):
                print(f"vix_cheatsheet: up to date ({cur.get('last_date')}, VIX {cur.get('current_vix')})")
                return 0
        except Exception:
            pass

    existing = load_cache()
    try:
        merged = fetch_append(existing)
    except Exception as ex:
        if not existing:
            print(f"vix_cheatsheet: fetch failed and no cache: {ex}", file=sys.stderr)
            return 1
        print(f"vix_cheatsheet: fetch skipped ({ex}); using cached {len(existing)} rows", file=sys.stderr)
        merged = existing

    save_cache(merged)
    stats = compute_stats(merged)
    tmp = OUT_JSON.with_suffix(".tmp")
    tmp.write_text(json.dumps(stats, indent=2), encoding="utf-8")
    tmp.replace(OUT_JSON)
    print(f"vix_cheatsheet ok: {stats['total_days']} days ({stats['first_date']}..{stats['last_date']}), VIX={stats['current_vix']} [{stats['current_bucket']}]")
    return 0


if __name__ == "__main__":
    sys.exit(main())
