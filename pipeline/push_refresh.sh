#!/usr/bin/env bash
# Attaché refresh: commit the refreshed (locked) tree and push it to main without losing anyone else's push.
#
# Why (ATT-29): site pages and pipeline state are AES-256-GCM ciphertext. When a bot push lands on main while a
# refresh run is working, both sides changed the same encrypted pages, and `git pull --rebase` cannot 3-way merge
# ciphertext, so the run died on the conflict (2:13-3:28 PM PT 12/16 failures).
#
# Recovery when the push is rejected because origin/main advanced:
#   1. Try a plain rebase. If it applies cleanly (no shared files), lock, guard and push as before.
#   2. If the rebase conflicts: abort it, drop this run's commit, reset to the latest origin/main (which keeps every
#      bot code/config/input change), unlock, re-run the refresh on top of that tree, lock, run both name guards,
#      commit and push again. Never force-push; never overwrite origin/main.
# Bounded: at most ATTACHE_PUSH_ATTEMPTS pushes (default 4), so at most 3 rebuilds.
set -uo pipefail

ROOT="$(git rev-parse --show-toplevel)"
cd "$ROOT"
REFRESH_CMD="${ATTACHE_REFRESH_CMD:-bash pipeline/refresh.sh}"
LOCK="node pipeline/lock/attache_lock.js"
MAX="${ATTACHE_PUSH_ATTEMPTS:-4}"
BRANCH="${ATTACHE_PUSH_BRANCH:-main}"

git config user.name "${GIT_AUTHOR_NAME:-attache-refresh}"
git config user.email "${GIT_AUTHOR_EMAIL:-attache-refresh@users.noreply.github.com}"

stage() {
  # Never commit runtime secrets or rolling bar cache
  rm -f pipeline/desk/secrets/study_password.txt pipeline/desk/secrets/heat_password.txt
  git add -A
  git reset -q -- pipeline/desk/secrets/study_password.txt pipeline/desk/secrets/heat_password.txt \
                 pipeline/cache \
                 pipeline/desk/equity_orb15/data/*.parquet \
                 pipeline/desk/python/data/*.parquet 2>/dev/null || true
}

lock_and_guard() {
  $LOCK lock || return 1
  $LOCK check || return 1
  python3 pipeline/desk/name_guard.py --public || return 1
  ATTACHE_GUARD_MODE=hashed python3 pipeline/desk/name_guard.py --public || return 1
}

commit_staged() { # message
  stage
  if git diff --cached --quiet; then return 0; fi
  git commit -q -m "$1"
}

rebuild_on_latest() {
  echo "Rebuilding the refresh on top of the latest origin/$BRANCH (keeps every newer push)"
  git fetch -q origin "$BRANCH" || return 1
  git checkout -q -B "$BRANCH" "origin/$BRANCH" || git reset -q --hard "origin/$BRANCH" || return 1
  git reset -q --hard "origin/$BRANCH" || return 1
  $LOCK unlock || return 1
  # shellcheck disable=SC2086
  bash -c "$REFRESH_CMD" || { echo "Refresh rebuild failed" >&2; return 1; }
  lock_and_guard || { echo "Lock or name guard failed after rebuild" >&2; return 1; }
  commit_staged "attache-refresh: class-A update [skip ci]"
}

stage
if git diff --cached --quiet; then
  echo "No site changes to commit"
  exit 0
fi
git commit -q -m "attache-refresh: class-A update [skip ci]"

for i in $(seq 1 "$MAX"); do
  if git push origin "HEAD:$BRANCH"; then
    echo "Pushed on attempt $i"
    exit 0
  fi
  echo "Push rejected (attempt $i) — origin/$BRANCH advanced; integrating and retrying"
  if [ "$i" -ge "$MAX" ]; then break; fi
  git fetch -q origin "$BRANCH" || { sleep $((i * 2)); continue; }
  if git rebase "origin/$BRANCH"; then
    echo "Rebased cleanly onto origin/$BRANCH"
    $LOCK lock || exit 1
    commit_staged "attache-refresh: lock rebased files [skip ci]"
  else
    echo "Rebase conflict (encrypted files changed on both sides) — aborting rebase and rebuilding"
    git rebase --abort 2>/dev/null || true
    rebuild_on_latest || exit 1
  fi
  sleep $((i * 2))
done
echo "Push failed after $MAX attempts" >&2
exit 1
