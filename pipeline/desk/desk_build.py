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
    </div>
    <div class="mon-wrap">
      <table class="t mon">
        <thead>
          <tr>
            <th class="l">Description</th>
            <th>Last</th>
            <th>Chg</th>
            <th>%</th>
            <th class="col-m">Time</th>
            <th class="col-m">Bid</th>
            <th class="col-m">Ask</th>
            <th class="col-m">52W / 24h</th>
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
              <th>Value</th>
              <th>Bars</th>
              <th>Range</th>
              <th>Std Dev</th>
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
          <h2><span>Trades, Live</span><small>live ticks</small></h2>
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

    <!-- 4) Replay -->
    <div class="pg" data-pane="replay" hidden>
      <div id="repCards" class="rep-grid"></div>
      <div class="cv"><canvas id="repChart"></canvas></div>
    </div>

    <!-- 5) News -->
    <div class="pg" data-pane="news" hidden>
      <div id="newsSlots" class="news-cards"></div>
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
  <span>Feed badges: <span class="fc fc-partial">PARTIAL SLICE</span> live stream &middot; <span class="fc fc-delayed">DELAYED</span> refresh &middot; <span class="fc fc-indicative">INDICATIVE</span> after-hours proxy (never replaces official RTH quotes)</span>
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
    print(f"desk_build: wrote {out_file} ({len(html):,} bytes, title={DESK_TITLE!r}, slug={DESK_SLUG!r}, perp={PERP_WS_MODE!r})")
    return out_file


if __name__ == "__main__":
    root = Path(sys.argv[1]) if len(sys.argv) > 1 else HERE.parents[1]
    build(root)
