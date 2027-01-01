#!/usr/bin/env bash
# Attaché class-A refresh for GitHub Actions (and local dry-runs).
# Reads bot inputs from pipeline/inputs/, writes live site pages at repo root.
set -euo pipefail

PIPE="$(cd "$(dirname "$0")" && pwd)"
export ORB_ROOT="$(cd "$PIPE/.." && pwd)"
export ORB_DESK="$PIPE/desk"
export ORB_SITE="$ORB_ROOT"
export ORB_INPUTS="$PIPE/inputs"
export ORB_CACHE="$PIPE/cache"
export SITE="$ORB_SITE"
mkdir -p "$ORB_CACHE" "$ORB_DESK/equity_orb15/data" "$ORB_DESK/secrets"

# Runtime boot: neutral feed names -> private feed config (pipeline/private/feeds.json, readable once unlocked)
export PYTHONPATH="$ORB_DESK/boot${PYTHONPATH:+:$PYTHONPATH}"

# Write study password file for encrypt scripts (never echo the value)
if [ -n "${ATOUCHE_STUDY_PASSWORD:-}" ]; then
  printf '%s' "$ATOUCHE_STUDY_PASSWORD" > "$ORB_DESK/secrets/study_password.txt"
  chmod 600 "$ORB_DESK/secrets/study_password.txt"
fi
if [ -n "${ATOUCHE_HEAT_PASSWORD:-}" ]; then
  printf '%s' "$ATOUCHE_HEAT_PASSWORD" > "$ORB_DESK/secrets/heat_password.txt"
  chmod 600 "$ORB_DESK/secrets/heat_password.txt"
fi

cd "$ORB_DESK"
bash "$PIPE/sync_inputs.sh"

run() { # label command...
  local label="$1"; shift
  echo "==> $label"
  if ! "$@"; then
    echo "WARN: $label failed (non-fatal)" >&2
    return 0
  fi
}

# 1) Rolling bars (bars feed)
run "bars_rolling" python3 equity_orb15/bars_rolling.py SPY QQQ

# 1b) Intraday ORB15 + hourly breaks inputs from free 1m bars (never older than what is already there)
run "orb_live" python3 orb_live.py

# 1c) Journal Log tab -> inputs/journal/v2_log.json (public CSV view; sheet id from secret; never shrinks)
run "journal_export" python3 journal_export.py

# 2) First blade calc (uses bars)
run "first_blade" python3 first_blade.py

# 3) X-levels rebuild (needs levels_raw from bot + bars)
run "build_xlevels" bash -c 'cd xnews && timeout 120 python3 build_xlevels.py'
# 3b) newswire.json from bot-written newswire_raw.json; strip any leftover command ticker (section retired)
run "newswire_fetch" bash -c 'cd xnews && python3 newswire_fetch.py'
run "patch_newswire" python3 patch_newswire.py "$ORB_SITE"

# 4) ES conversions (levels_a levels from inputs)
run "convert_es" bash -c 'cd es_levels && timeout 120 python3 convert_es.py'

# 5) Free GEX (options feed public)
run "free_gex" bash -c 'timeout 120 python3 free_gex.py'

# 6) Implied move
run "calc_im" bash -c 'cd xnews/implied_move && python3 calc_im.py'

# 7) Overnight board + details (qlib)
run "overnight_fetch" bash -c 'cd es_levels && python3 overnight_fetch.py'
run "overnight_details" bash -c 'cd es_levels && python3 overnight_details.py'
# /NQ per QQQ and /RTY per IWM (same-minute regular-session median) for the Attaché standing levels; keeps last good on a miss
run "fut_conv" bash -c 'timeout -k 5 90 python3 fut_conv.py || true'
# BTC weekly bars for the Attaché BTC chart (broadening formation + standing levels); merge by week, keeps last good on a miss
run "btc_weekly" bash -c 'timeout -k 5 60 python3 btc_chart.py fetch || true'

# 8) Night ledger parse (from ledger md inputs)
run "ledger_parse" bash -c 'cd xnews/ledger && python3 ledger_parse.py'

# 9) HEAT / exposure data (options feed + bars feed bars) — no git push
run "exposure_collector" env PUSH=0 python3 scripts/exposure_collector.py

# 9b) AUTO SESSION: rebuild the plan inputs (daily plan, addenda, command sweep, gamma board, week spec, new weekly plan) from free data.
#     Replaces the hand-written sweep inputs that went stale after 12/9. Never aborts the refresh; a failure leaves the last inputs.
run "auto_session" python3 auto_session.py
# 9c) DARK POOL lines: confirm/add lines from the sweep's post reads (pipeline/inputs/dp_raw.json: text + chart-image OCR),
#     roll spot and SPX/ES columns to the newest close. Non-fatal, timeout, keeps the last good list. The free OCR
#     binary is installed on the runner only when a new image is waiting.
run "dp_lines" bash -c 'if ! command -v tesseract >/dev/null && python3 dp_lines.py needs-ocr && [ "$GITHUB_ACTIONS" = true ]; then
    timeout -k 5 150 bash -c "sudo -n apt-get update -qq >/dev/null 2>&1; sudo -n apt-get install -y -qq tesseract-ocr >/dev/null 2>&1" || true; fi
  timeout -k 5 180 python3 dp_lines.py update || true'
# 9d) DARK POOL 4H ladder bars: append every completed RTH 4H SPY candle after the last stored one (free 30m bars).
#     Non-fatal, timeout; a failed or empty pull keeps the last good bars, and bars never move backwards.
run "dp_bars" bash -c 'timeout -k 5 90 python3 dp_bars.py || true'
bash "$PIPE/sync_inputs.sh"

# 10) Daily/weekly charts (free feed) — FATAL if any symbol fails (no silent stale PNGs)
echo "==> make_daily_charts"
python3 make_daily_charts.py

# 11) Build HTML pages
mkdir -p overnight weekly/charts/prior weekly/charts/plan daily/charts

run "build_overnight" python3 build_overnight.py
run "build_weekly" python3 build_weekly.py
run "build_daily" python3 build_daily.py
mkdir -p "$ORB_SITE/gammamap" "$ORB_SITE/live-trades"
run "gamma_board" python3 gamma_board.py --patch-daily daily/index.html --patch-weekly weekly/index.html \
  --page "$ORB_SITE/gammamap/index.html"
# 11a) GEX snapshot -> Attaché trades ledger (POST /admin/gex). Reads the plain free GEX read + Gamma Map basis written
#      above. Token comes from the workflow env (ATTACHE_TRADES_ADMIN_TOKEN); unset = one skip line. Never aborts the refresh,
#      never prints the token, writes nothing to the repo.
run "gex_push" bash -c 'timeout -k 5 60 python3 gex_push.py || true'
run "plan_addenda" python3 plan_addenda.py --daily daily/index.html --weekly weekly/index.html
run "live_trades" python3 live_trades.py "$ORB_SITE/live-trades/index.html"

# 11b) Bias gauge data (feeds the Command Center bias chip)
run "bias_gauge" python3 bias_gauge.py
# 11b1) Bias-gauge flip auto-posts disabled 2026-12-23 (drafts only; manual approval required before posting).
#       Keep bias_flip_post.py intact for --dry-run drafts.
if [ "${BIAS_FLIP_AUTOPOST:-0}" = "1" ]; then
  run "bias_flip_post" bash -c 'timeout -k 5 45 python3 bias_flip_post.py || true'
fi
# 11b2) PLANS view prices (Command Center): last prints for /ES SPX SPY /NQ QQQ VIX /GC BTC and live BTC options walls.
#       Free public feeds via neutral hosts; never steps back, and the page judges every print's age, so a feed hiccup shows
#       "Last updated", never a stale price as current. Levels come from inputs/research/plans/YYYY-MM-DD.json (plan_parse.py).
run "plan_quotes" bash -c 'timeout -k 5 45 python3 plan_quotes.py || true'
# 11b3) PLANS charts: free 1-minute series for /NQ, VIX, /GC, BTC (es_levels/plan_bars.json; /ES SPX SPY QQQ come from the ORB
#       step). Latest session with enough bars; a miss or an older pull keeps the last good entry with its own date.
run "plan_bars" bash -c 'timeout -k 5 90 python3 plan_bars.py fetch || true'
# 11b4) COMMAND CENTER companion feed: full-session 1m OHLCV (real volume) for /ES /NQ SPY QQQ plus basis anchors,
#       command/data/cc_bars_full.json. Additive; reuses the futures pull from plan_bars (scratch cache). Non-fatal; a miss
#       keeps the last good symbol or file, and the chart falls back to its embedded data when the file is absent.
timeout -k 5 90 python3 cc_bars_full.py "$ORB_SITE/command/data/cc_bars_full.json" || true
# 11c) COMMAND CENTER: rebuild the whole /command/ page from data every run (layout lives in command_center.py;
#      the legacy Command patchers no longer touch the page, and their data files stay where they are)
run "command_center" python3 command_center.py "$ORB_SITE/command/index.html"
# 11d) ORB STATUS section on Command: same ORB15 builder as before, now patching the Command Center page
run "orb_status" python3 orb_status.py "$ORB_SITE/command/index.html"

# Publish the current daily plan next to the Daily page. build_daily writes pipeline/desk/daily/plan.json;
# the site copy daily/plan.json is what terminal_build reads first, and it went stale at 12/9 without this copy.
# Done before terminal_build so the Terminal picks up the current plan in the same run.
[ -f daily/plan.json ] && cp -a daily/plan.json "$ORB_SITE/daily/plan.json"

# 11e) Attaché Terminal (passcode-gated): monitor quotes, chart series, desk side panels. Free delayed data;
#      non-fatal, so a feed hiccup leaves the last file in place with its own dated stamps.
if [ -z "${SKIP_TERMINAL:-}" ]; then run "terminal_build" bash -c 'timeout 600 python3 terminal_build.py "$ORB_SITE"'; fi

# 12) Copy pages into site root
mkdir -p "$ORB_SITE/overnight" "$ORB_SITE/weekly/charts/prior" "$ORB_SITE/weekly/charts/plan" \
         "$ORB_SITE/daily/charts" "$ORB_SITE/darkpool" "$ORB_SITE/exposure" "$ORB_SITE/study"
[ -f overnight/index.html ] && cp -a overnight/index.html "$ORB_SITE/overnight/index.html"
[ -f weekly/index.html ] && cp -a weekly/index.html "$ORB_SITE/weekly/index.html"
[ -f daily/index.html ] && cp -a daily/index.html "$ORB_SITE/daily/index.html"
# charts
cp -a weekly/charts/*.png "$ORB_SITE/weekly/charts/" 2>/dev/null || true
cp -a weekly/charts/prior/. "$ORB_SITE/weekly/charts/prior/" 2>/dev/null || true
cp -a weekly/charts/plan/. "$ORB_SITE/weekly/charts/plan/" 2>/dev/null || true
cp -a daily/charts/. "$ORB_SITE/daily/charts/" 2>/dev/null || true

# 13) UI shell on live pages
run "ui_shell" python3 ui_shell.py \
  "command=$ORB_SITE/command/index.html" \
  "overnight=$ORB_SITE/overnight/index.html" \
  "weekly=$ORB_SITE/weekly/index.html" \
  "daily=$ORB_SITE/daily/index.html" \
  "gammamap=$ORB_SITE/gammamap/index.html" \
  "livetrades=$ORB_SITE/live-trades/index.html" \
  "terminal=$ORB_SITE/terminal/index.html" \
  "indicators=$ORB_SITE/indicators/index.html" \
  "fatui=$ORB_SITE/fatui/index.html"

# 13b) Study cheat sheets (VIX history tables + delta sheet patched into study_plain)
run "vix_cheatsheet" bash -c 'timeout 60 python3 vix_cheatsheet.py || true'
run "study_cheatsheets" python3 study_cheatsheets.py

# 14) Study re-encrypt (nav shell may change; payload from study_plain)
if [ -f study_src/study_plain.html ]; then
  cp study_src/study_plain.html /tmp/study_plain_ui.html
  python3 ui_shell.py study=/tmp/study_plain_ui.html || true
  mkdir -p "$ORB_SITE/study"
  cp /tmp/study_plain_ui.html "$ORB_SITE/study/index.html"
  rm -f /tmp/study_plain_ui.html
fi

# 15) Exposure HEAT — plain unlocked (never re-encrypt)
if [ -f exposure_src/exposure_live_plain.html ]; then
  cp exposure_src/exposure_live_plain.html /tmp/exposure_live_ui.html
  python3 ui_shell.py exposure=/tmp/exposure_live_ui.html || true
  mkdir -p "$ORB_SITE/exposure"
  cp /tmp/exposure_live_ui.html "$ORB_SITE/exposure/index.html"
  rm -f /tmp/exposure_live_ui.html
fi

# 16) Darkpool LIVE — plain unlocked (never re-encrypt)
if [ -f darkpool_src/darkpool_live_plain.html ]; then
  cp darkpool_src/darkpool_live_plain.html /tmp/darkpool_live_ui.html
  python3 ui_shell.py darkpool=/tmp/darkpool_live_ui.html || true
  cp /tmp/darkpool_live_ui.html "$ORB_SITE/darkpool/index.html"
  rm -f /tmp/darkpool_live_ui.html
fi

# 16b) Manual text overrides from /edit/ (content/overrides.json). Runs after every rebuild so a page the
#      builders just rewrote still shows Everett's locked text. Never writes content/overrides.json.
run "apply_overrides" python3 apply_overrides.py "$ORB_SITE"

# 17) Sanitize (no trader/source names, no fb/fa, no ORB5/ORB30)
PAGES=("$ORB_SITE/command/index.html")
for p in overnight weekly daily darkpool gammamap exposure live-trades; do
  [ -f "$ORB_SITE/$p/index.html" ] && PAGES+=("$ORB_SITE/$p/index.html")
done
run "site_sanitize" python3 site_sanitize.py "${PAGES[@]}"

# Extra scrub: strip visible 'paper' word from unlocked pages (keep encrypt payloads alone)
python3 - <<'PY'
import re, sys
from pathlib import Path
site = Path(__import__('os').environ['ORB_SITE'])
# unlocked pages only
files = [site/'command/index.html', site/'overnight/index.html', site/'weekly/index.html',
         site/'daily/index.html', site/'darkpool/index.html', site/'gammamap/index.html', site/'exposure/index.html', site/'live-trades/index.html', site/'index.html']
rx = re.compile(r'(?i)\bpaper(?:\s+trading)?\b')
orb = re.compile(r'(?i)\bORB\s*(?:5|30)\b')
for f in files:
    if not f.exists(): continue
    t = f.read_text(encoding='utf-8')
    n = rx.sub('', t)
    n = orb.sub('', n)
    n = re.sub(r'  +', ' ', n)
    if n != t:
        f.write_text(n, encoding='utf-8')
        print('scrubbed', f)
PY

# Abort publish if a source, account or vendor name reached a page (private list; see name_guard.py)
python3 name_guard.py --pages "${PAGES[@]}"

echo "refresh complete"
