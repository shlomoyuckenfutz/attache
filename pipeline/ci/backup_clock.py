#!/usr/bin/env python3
"""Backup watchdog helper (ATT-48). Prints: <1 if CME equity futures are open else 0> <age in seconds of the newest
class-A refresh commit on main, 999999 if unknown>. Futures clock matches pipeline/desk/futures_fallback.py."""
import json, os, subprocess
from datetime import datetime, timezone
from zoneinfo import ZoneInfo

PT = ZoneInfo("America/Los_Angeles")
HOL = {"2026-01-01", "2026-04-03", "2026-12-25", "2027-01-01", "2027-03-26", "2027-12-24", "2027-12-25"}


def futures_open(t):
    t = t.astimezone(PT)
    wd = t.weekday()
    if t.date().isoformat() in HOL or wd == 5:
        return False
    if wd == 6:
        return t.hour >= 15
    if wd == 4:
        return t.hour < 14
    return not (14 <= t.hour < 15)


def commit_age():
    try:
        out = subprocess.run(["gh", "api", "repos/%s/commits?sha=main&per_page=30" % os.environ["REPO"]],
                             capture_output=True, text=True, timeout=30, check=True).stdout
        for c in json.loads(out):
            if c["commit"]["message"].startswith("attache-refresh: class-A"):
                d = datetime.fromisoformat(c["commit"]["committer"]["date"].replace("Z", "+00:00"))
                return int((datetime.now(timezone.utc) - d).total_seconds())
    except Exception:
        pass
    return 999999


if __name__ == "__main__":
    print(1 if futures_open(datetime.now(PT)) else 0, commit_age())
