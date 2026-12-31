#!/usr/bin/env python3
"""Build the dedicated black-and-amber Attaché terminal page.

Single easily renameable config constants at the top:
  DESK_TITLE   — public display title
  DESK_SLUG    — output directory slug (<SITE>/<DESK_SLUG>/index.html)
  PERP_WS_MODE — "hold" | "proxy" | "direct" | "off"

usage: python3 pipeline/desk/desk_build.py [SITE_ROOT]
"""
from __future__ import annotations

import json
import sys
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

# ---- Single renameable config constants ----
DESK_TITLE = "Attaché Fatui"
DESK_SLUG = "fatui"
PERP_WS_MODE = "proxy"  # "hold" | "proxy" | "direct" | "off"
DATA_BASE = "../terminal/d/2fc7a03231e3b043"

HERE = Path(__file__).resolve().parent
PT = ZoneInfo("America/Los_Angeles")


NAV_H_JS = """<script id="ubh">(()=>{const ub=document.getElementById('ub');if(!ub)return;const set=()=>document.body.style.setProperty('--ub-h',ub.offsetHeight+'px');set();if(window.ResizeObserver)new ResizeObserver(set).observe(ub);addEventListener('resize',set)})()</script>"""


def _add_nav_height_sync(out_file: Path) -> None:
    """Expose the shared nav height as --ub-h so the sticky command bar pins just below it."""
    s = out_file.read_text(encoding="utf-8")
    if 'id="ubh"' in s:
        return
    s = s.replace("</body>", NAV_H_JS + "\n</body>", 1)
    out_file.write_text(s, encoding="utf-8")


def build(site_root: Path) -> Path:
    css = (HERE / "desk_style.css").read_text(encoding="utf-8")
    adapters_js = (HERE / "desk_adapters.js").read_text(encoding="utf-8")
    app_js = (HERE / "desk_app.js").read_text(encoding="utf-8")
    built_pt = datetime.now(PT).strftime("%Y-%m-%d %-I:%M %p PT")

    cfg = {
        "title": DESK_TITLE,
        "slug": DESK_SLUG,
        "perpWsMode": PERP_WS_MODE,
        "dataBase": DATA_BASE,
        "builtPt": built_pt,
    }
    cfg_json = json.dumps(cfg, ensure_ascii=False)

    html = f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<title>{DESK_TITLE} — Attaché</title>
<link rel="icon" href="data:,">
<style>
{css}
</style>
</head>
<body>
<header class="bar" aria-label="Command bar">
  <button id="btnBack" class="nav-btn" type="button" title="Back">&lt;</button>
  <button id="btnFwd" class="nav-btn" type="button" title="Forward">&gt;</button>
  <select id="symSel" class="sel" aria-label="Select symbol"></select>
  <select id="viewSel" class="sel" aria-label="Select view">
    <option value="summary">1) Summary</option>
    <option value="heatmap">2) Heatmap</option>
    <option value="movers">3) Movers</option>
    <option value="replay">4) Replay</option>
    <option value="news">5) News</option>
    <option value="check">6) Market Check</option>
    <option value="analyst">7) Analyst</option>
  </select>
  <form id="cmd" autocomplete="off">
    <input id="cmdInput" type="text" placeholder="Type ticker, row #, or HELP" aria-label="Terminal command">
    <button type="submit">&lt;GO&gt;</button>
  </form>
  <div class="bar-right">
    <span id="brandTag" class="brand-tag">{DESK_TITLE.upper()}</span>
    <button id="helpBtn" type="button">Help</button>
  </div>
</header>

<div id="clkStrip" class="clk" aria-label="Global market clocks"></div>

<main>
  <!-- Left Column: Quote + Market Monitor + Navy Chart -->
  <section class="win left" aria-label="Market Monitor and Chart">
    <div id="quoteLeft" class="quote"></div>
    <div class="red">
      <span id="secLeft" class="sec">SPY</span>
      <button id="resetBtn" type="button">96) Reset</button>
      <button id="alertBtn" type="button">97) Alerts</button>
      <span class="ttl">Market Monitor</span>
    </div>
    <div id="monTabs" class="tabs" role="tablist">
      <button type="button" role="tab" data-mon="stocks" aria-selected="true">Stocks</button>
      <button type="button" role="tab" data-mon="indices" aria-selected="false">Indices &amp; Oil</button>
      <button type="button" role="tab" data-mon="crypto" aria-selected="false">Crypto</button>
      <button type="button" role="tab" data-mon="overnight" aria-selected="false">Overnight</button>
      <button type="button" role="tab" data-mon="watchlist" aria-selected="false">Watchlist</button>
    </div>
    <form id="wlBar" class="wl-bar" autocomplete="off" hidden>
      <input id="wlInput" type="text" maxlength="12" placeholder="Add symbol (e.g. NVDA, BTC)" aria-label="Add watchlist symbol">
      <button type="submit">+ Watch</button>
      <button type="button" id="wlCur">+ Current</button>
      <span id="wlNote" class="mut"></span>
    </form>
    <div class="mon-wrap">
      <table class="t mon">
        <thead>
          <tr>
            <th class="l">Description</th>
            <th>Last</th>
            <th>Chg 24h</th>
            <th>% 24h</th>
            <th class="col-m tc">Time</th>
            <th class="col-m">Bid</th>
            <th class="col-m">Ask</th>
            <th id="monExtraHdr" class="col-m">Value</th>
          </tr>
        </thead>
        <tbody id="monBody"></tbody>
      </table>
    </div>
    <div class="chart-box">
      <div id="tfBar" class="flt">
        <span id="chSymLabel" class="ch-sym">SPY</span>
        <button type="button" data-tf="1H" aria-pressed="false">1H</button>
        <button type="button" data-tf="1D" aria-pressed="true">1D</button>
        <button type="button" data-tf="1W" aria-pressed="false">1W</button>
        <button type="button" data-tf="1M" aria-pressed="false">1M</button>
        <button type="button" data-tf="300D" aria-pressed="false">300D</button>
        <span id="tfBadge" class="fc fc-delayed" hidden></span>
        <span id="volBadge" class="fc fc-partial" hidden>PARTIAL VENUE VOLUME</span>
        <span class="ch-type">
          <button type="button" data-ct="line" aria-pressed="true">Line</button>
          <button type="button" data-ct="candle" aria-pressed="false">Candle</button>
        </span>
      </div>
      <div class="cv">
        <canvas id="mainChart"></canvas>
        <div id="chartLeg" class="leg" hidden></div>
      </div>
    </div>
  </section>

  <!-- Right Column: Quote + Price & Volume Dashboard (6 Tabs) -->
  <section class="win right" aria-label="Price and Volume Dashboard">
    <div id="quoteRight" class="quote"></div>
    <div class="red">
      <span id="secRight" class="sec">SPY</span>
      <button id="helpBtn2" type="button">98) Help</button>
      <button id="sndBtn" type="button" aria-pressed="false">99) Sound off</button>
      <span class="ttl">Price and Volume Dashboard</span>
    </div>
    <div id="rightTabs" class="tabs" role="tablist">
      <button type="button" role="tab" data-tab="summary" aria-selected="true">1) Summary</button>
      <button type="button" role="tab" data-tab="heatmap" aria-selected="false">2) Heatmap</button>
      <button type="button" role="tab" data-tab="movers" aria-selected="false">3) Movers</button>
      <button type="button" role="tab" data-tab="replay" aria-selected="false">4) Replay</button>
      <button type="button" role="tab" data-tab="news" aria-selected="false">5) News</button>
      <button type="button" role="tab" data-tab="check" aria-selected="false">6) Market Check</button>
      <button type="button" role="tab" data-tab="analyst" aria-selected="false">7) Analyst</button>
    </div>

    <!-- 1) Summary -->
    <div class="pg" data-pane="summary">
      <div class="calc-wrap">
        <table class="t">
          <thead>
            <tr>
              <th class="l">Calculation</th>
              <th>VWAP / Avg</th>
              <th>Volume</th>
              <th>$ Value</th>
              <th>Trades</th>
              <th>Avg Size</th>
              <th>Range</th>
            </tr>
          </thead>
          <tbody id="calcBody"></tbody>
        </table>
      </div>
      <div class="two">
        <div class="cell">
          <h2>
            <span id="vapTitle">Price Profile, 24h</span>
            <small><i class="k y"></i>up<i class="k b"></i>down<i class="k r"></i>POC</small>
          </h2>
          <div class="cv"><canvas id="vapChart"></canvas></div>
        </div>
        <div class="cell">
          <h2><span>Order Book</span><small id="obHdr">Adapter ready</small></h2>
          <div id="obBody" class="fill"></div>
        </div>
        <div class="cell">
          <h2><span>Trades, Live</span><small class="tl-live-tag"><i class="tl-chk" aria-hidden="true"></i>live</small></h2>
          <div id="tradesLive" class="fill"></div>
        </div>
        <div class="cell">
          <h2><span>Top Trades</span><small>session movers</small></h2>
          <div id="tradesTop" class="fill"></div>
        </div>
      </div>
    </div>

    <!-- 2) Heatmap -->
    <div class="pg" data-pane="heatmap" hidden>
      <div id="heatGrid"></div>
    </div>

    <!-- 3) Movers -->
    <div id="mvPane" class="pg" data-pane="movers" hidden>
      <div class="mv-grid">
        <div class="mv-box">
          <h3>Top Gainers</h3>
          <div class="fill">
            <table class="t"><thead><tr><th class="l">Symbol</th><th>Last</th><th>%</th></tr></thead><tbody id="mvGain"></tbody></table>
          </div>
        </div>
        <div class="mv-box">
          <h3>Top Losers</h3>
          <div class="fill">
            <table class="t"><thead><tr><th class="l">Symbol</th><th>Last</th><th>%</th></tr></thead><tbody id="mvLose"></tbody></table>
          </div>
        </div>
      </div>
    </div>

    <!-- 4) Replay: client-side strategy replay on real historical bars -->
    <div class="pg" data-pane="replay" hidden>
      <div class="rp-head">
        <b id="rpSym">SPY</b>
        <span class="fc fc-delayed">REPLAY · HISTORICAL</span>
        <span id="rpFeed" class="fc fc-asof">awaiting data</span>
        <span id="rpSpan" class="mut"></span>
      </div>
      <form id="rpForm" class="rp-form" autocomplete="off">
        <label>Rule <select id="rpRule">
          <option value="sma">SMA Crossover</option>
          <option value="rsi">RSI Mean Reversion</option>
          <option value="brk">Breakout (N-bar high/low)</option>
        </select></label>
        <label>Bars <select id="rpSrc">
          <option value="daily">Daily</option>
          <option value="5m">5-minute</option>
        </select></label>
        <label class="rp-p" data-for="sma">Fast <input id="rpFast" type="number" min="2" max="100" value="10"></label>
        <label class="rp-p" data-for="sma">Slow <input id="rpSlow" type="number" min="3" max="250" value="30"></label>
        <label class="rp-p" data-for="rsi">RSI len <input id="rpRsiLen" type="number" min="2" max="50" value="14"></label>
        <label class="rp-p" data-for="rsi">Buy below <input id="rpRsiLo" type="number" min="1" max="50" value="30"></label>
        <label class="rp-p" data-for="rsi">Sell above <input id="rpRsiHi" type="number" min="50" max="99" value="55"></label>
        <label class="rp-p" data-for="brk">Entry N <input id="rpBrkN" type="number" min="2" max="120" value="20"></label>
        <label class="rp-p" data-for="brk">Exit N <input id="rpBrkX" type="number" min="2" max="120" value="10"></label>
        <label>Fees (bps) <input id="rpFee" type="number" min="0" max="200" step="0.5" value="1"></label>
        <label>Slippage (bps) <input id="rpSlip" type="number" min="0" max="200" step="0.5" value="2"></label>
        <label>Start $ <input id="rpCash" type="number" min="100" max="100000000" step="100" value="10000"></label>
        <button type="submit" class="rp-run">Run Replay</button>
      </form>
      <div id="repCards" class="rep-grid"></div>
      <div class="cv rp-cv"><canvas id="repChart"></canvas></div>
      <div id="rpLog" class="rp-log"></div>
      <details class="rp-stats"><summary>1Y historical stats (real daily closes)</summary><div id="rpStats" class="rep-grid"></div></details>
    </div>

    <!-- 5) News -->
    <div class="pg" data-pane="news" hidden>
      <div id="newsSlots" class="news-cards"></div>
    </div>

    <!-- 7) Analyst Desk -->
    <div class="pg" data-pane="analyst" hidden>
      <div class="rp-head">
        <b id="anSym">SPY</b>
        <span class="fc fc-delayed">ANALYST DESK · RULE-BASED · $0</span>
        <span id="anFeed" class="fc fc-asof">awaiting data</span>
        <span id="anAsOf" class="mut"></span>
        <span id="anTilt" class="an-tilt"></span>
      </div>
      <div id="anCards" class="an-grid"></div>
      <p class="an-note mut">Deterministic rules over numbers already shown on this screen. Not advice, no orders are placed.</p>
    </div>

    <!-- 6) Market Check -->
    <div class="pg" data-pane="check" hidden>
      <div class="mc-head">
        <span id="mcScore" class="mc-score">--</span>
        <span id="mcLabel" class="mc-label">LOADING</span>
      </div>
      <div class="mc-meter"><div id="mcPin" class="mc-pin" style="left:50%"></div></div>
      <div id="mcRows" class="mc-rows"></div>
    </div>
  </section>
</main>

<div class="tape" aria-label="Price tape"><div id="tapeInner" class="tape-inner"></div></div>
<div id="alertStrip" class="al" aria-label="Live move alerts"><b>ALERT</b><span class="al-sub">Loading...</span></div>
<div id="newsBar" class="news-bar" aria-label="Headlines strip"></div>

<footer class="ft">
  <span class="ft-brand">ATTACHÉ <em id="ftTitle">{DESK_TITLE}</em></span>
  <span>Feed badges: <span class="fc fc-partial">PARTIAL SLICE</span> live stream &middot; <span class="fc fc-asof">as of &lt;time&gt; PT</span> refresh &middot; <span class="fc fc-indicative">INDICATIVE</span> after-hours proxy (never replaces official RTH quotes)</span>
  <span id="ftBuilt" class="ft-meta">{built_pt}</span>
</footer>

<dialog id="helpDlg" aria-label="Command help">
  <div class="red">
    <span class="sec">HELP</span>
    <span class="ttl">{DESK_TITLE} Commands</span>
    <button id="helpClose" type="button">Close</button>
  </div>
  <table class="t hp">
    <tbody>
      <tr><td class="w">Ticker (e.g. SPY, NVDA, ES, BTC)</td><td>Select symbol in chart and dashboard</td></tr>
      <tr><td class="w">Row number (1, 2, 3...)</td><td>Select that numbered row in Market Monitor</td></tr>
      <tr><td class="w">WATCH ADD &lt;SYM&gt; / WATCH RM &lt;SYM&gt; / WATCH</td><td>Add or remove a Watchlist symbol · open the Watchlist</td></tr>
      <tr><td class="w">ANALYST</td><td>Open the Analyst Desk (Bull / Bear / Risk)</td></tr>
      <tr><td class="w">SUM / HEAT / MOV / REPLAY / NEWS / CHECK</td><td>Switch right-hand dashboard tab</td></tr>
      <tr><td class="w">SP500 / XYZ100 / IND:GOLD / IND:CL</td><td>Select overnight indicative proxy row</td></tr>
      <tr><td class="w">96 / 97 / 98 / 99</td><td>Reset · Alerts info · Help · Sound toggle</td></tr>
      <tr><td class="w">/ key</td><td>Focus the orange &lt;GO&gt; command bar</td></tr>
    </tbody>
  </table>
</dialog>

<div id="toast" role="status" aria-live="polite"></div>

<script>window.__DESK_CFG__ = Object.assign({cfg_json}, window.__DESK_CFG__ || {{}});</script>
<script>
{adapters_js}
</script>
<script>
{app_js}
</script>
</body>
</html>
"""
    out_dir = site_root / DESK_SLUG
    out_dir.mkdir(parents=True, exist_ok=True)
    out_file = out_dir / "index.html"
    out_file.write_text(html, encoding="utf-8")
    # Shared site top nav (#ub): bake it into every build so a rebuild never drops it again.
    if str(HERE) not in sys.path:
        sys.path.insert(0, str(HERE))
    import ui_shell
    ui_shell.inject("fatui", str(out_file))
    _add_nav_height_sync(out_file)
    print(f"desk_build: wrote {out_file} ({len(html):,} bytes, title={DESK_TITLE!r}, slug={DESK_SLUG!r}, perp={PERP_WS_MODE!r})")
    return out_file


if __name__ == "__main__":
    root = Path(sys.argv[1]) if len(sys.argv) > 1 else HERE.parents[1]
    build(root)
