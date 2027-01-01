#!/usr/bin/env python3
"""Cadence gate for attache-refresh (ATT-48).

Runs in its own tiny job BEFORE the refresh job checks out the repo, so a skipped run costs seconds.

  * Manual workflow_dispatch: always proceed. Manual = started by a person (actor is not github-actions[bot])
    and inputs.source != "backup". The backup watchdog dispatches as github-actions[bot], including the watchdog
    already running with the old workflow, which cannot pass the source input.
  * CME equity futures open: proceed, unless a refresh that did real work STARTED less than
    OPEN_GAP_MIN minutes ago (runs take several minutes, so this spaces starts about 10 min apart
    instead of letting queued runs start back to back).
  * CME equity futures closed (daily 2-3 PM PT halt, Fri 2 PM PT - Sun 3 PM PT, CME holidays such as
    Fri Jan 1, 2027): proceed only if the last refresh that did real work started >= CLOSED_GAP_MIN
    minutes ago, i.e. about hourly. Hourly still covers the nightly Research plan and evening rebuilds.

"Did real work" = the run's "Class-A refresh" step succeeded, so runs skipped by this gate do not count.
The futures calendar is copied from pipeline/desk/futures_fallback.py (is_futures_open / CME_HOLIDAYS);
keep the two in sync. On any API error the gate proceeds (fail open), so a GitHub hiccup never stops refreshes.

Env: GH_TOKEN, REPO, EVENT_NAME, DISPATCH_SOURCE, GATE_NOW (optional ISO time for tests), DRY_RUN.
Writes proceed=true|false to GITHUB_OUTPUT when set.
"""
import json, os, subprocess, sys
from datetime import date, datetime, timezone
from zoneinfo import ZoneInfo

PT = ZoneInfo("America/Los_Angeles")
CME_HOLIDAYS = {  # same list as pipeline/desk/futures_fallback.py
    date(2026, 1, 1), date(2026, 4, 3), date(2026, 12, 25),
    date(2027, 1, 1), date(2027, 3, 26), date(2027, 12, 24), date(2027, 12, 25),
}
ACTOR = os.environ.get("GATE_ACTOR", "")
OPEN_GAP_MIN = 9
CLOSED_GAP_MIN = 55


def is_futures_open(dt_pt):
    dt_pt = dt_pt.astimezone(PT)
    if dt_pt.date() in CME_HOLIDAYS:
        return False
    wd, hr = dt_pt.weekday(), dt_pt.hour
    if wd == 5:
        return False
    if wd == 6:
        return hr >= 15
    if wd == 4:
        return hr < 14
    return not (14 <= hr < 15)


def gh_json(args):
    out = subprocess.run(["gh", *args], check=True, capture_output=True, text=True, timeout=60).stdout
    return json.loads(out or "null")


def last_real_refresh_start(repo, self_id):
    runs = gh_json(["run", "list", "-R", repo, "--workflow", "attache-refresh.yml", "--limit", "15",
                    "--json", "databaseId,status,conclusion,startedAt"]) or []
    for r in runs:
        if str(r["databaseId"]) == str(self_id) or r.get("status") != "completed" or r.get("conclusion") != "success":
            continue
        jobs = (gh_json(["run", "view", str(r["databaseId"]), "-R", repo, "--json", "jobs"]) or {}).get("jobs", [])
        for j in jobs:
            for s in j.get("steps", []):
                if s.get("name") == "Class-A refresh" and s.get("conclusion") == "success":
                    st = j.get("startedAt") or r.get("startedAt")
                    return datetime.fromisoformat(st.replace("Z", "+00:00"))
    return None


def decide(now, event, source, last_start):
    if event == "workflow_dispatch" and (source or "manual") != "backup" and ACTOR != "github-actions[bot]":
        return True, "manual dispatch: gate bypassed"
    is_open = is_futures_open(now)
    gap = OPEN_GAP_MIN if is_open else CLOSED_GAP_MIN
    state = "futures open" if is_open else "futures closed"
    if last_start is None:
        return True, f"{state}: no recent real refresh found"
    age = (now - last_start).total_seconds() / 60
    ok = age >= gap
    return ok, f"{state}: last real refresh started {age:.1f} min ago, minimum gap {gap} min -> {'proceed' if ok else 'skip'}"


def main():
    now_s = os.environ.get("GATE_NOW")
    now = datetime.fromisoformat(now_s).astimezone(timezone.utc) if now_s else datetime.now(timezone.utc)
    event = os.environ.get("EVENT_NAME", "schedule")
    source = os.environ.get("DISPATCH_SOURCE", "")
    manual = event == "workflow_dispatch" and (source or "manual") != "backup" and ACTOR != "github-actions[bot]"
    last = None
    if not manual:
        if os.environ.get("GATE_LAST_START"):
            last = datetime.fromisoformat(os.environ["GATE_LAST_START"].replace("Z", "+00:00"))
        else:
            try:
                last = last_real_refresh_start(os.environ["REPO"], os.environ.get("GITHUB_RUN_ID", ""))
            except Exception as e:  # fail open
                print(f"gate: could not read recent runs ({e}); proceeding")
                last = None
                ok, why = True, "api error"
                return finish(ok, why, now)
    ok, why = decide(now, event, source, last)
    return finish(ok, why, now)


def finish(ok, why, now):
    print(f"gate @ {now.astimezone(PT):%a %Y-%m-%d %H:%M} PT: {why}")
    out = os.environ.get("GITHUB_OUTPUT")
    if out:
        with open(out, "a") as f:
            f.write("proceed=%s\n" % ('true' if ok else 'false'))
    return 0


if __name__ == "__main__":
    sys.exit(main())
