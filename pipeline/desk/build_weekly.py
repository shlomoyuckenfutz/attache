#!/usr/bin/env python3
"""ATTACHÉ WEEKLY PLAN page. Source of truth: newest /workspace/plans/yuckenfutz-weekly-YYYY-MM-DD.txt (plain-text plan
written in Everett's format); a copy is kept in weekly/plan.txt so a missing plans dir never blanks the page.
  build_weekly.py                 -> weekly/index.html
  build_weekly.py --patch-desk F  -> insert/refresh the WEEKLY PLAN summary card at the top of the desk page F
Plan only. Sources are never named in the plan; site_sanitize + the publish scrub still run after this."""
import os
import re, sys, html, shutil
from pathlib import Path
R = Path(__file__).resolve().parent; W = R / "weekly"; W.mkdir(exist_ok=True)
import dark_pool_html as _dp
MK = "<!--WEEKLYCARD-->"


def _tab_live_block():
    """Live price strip (/ES /NQ SPY QQQ /GC BTC) at the top of the plan. Inlined so the refresh keeps it
    without any extra copy step. Never touches the official closes printed in the plan."""
    here = Path(__file__).resolve().parent
    parts = []
    for name in ("indicative_basis.js", "tab_live.js"):
        f = here / name
        if f.exists():
            parts.append("<script>\n" + f.read_text(encoding="utf-8").strip() + "\n</script>")
    if len(parts) < 2:
        return ""
    return "<!--TABLIVE-->" + "\n".join(parts) + "<!--/TABLIVE-->"

def src():
    c = sorted((Path(__file__).resolve().parent.parent / "inputs" / "plans").glob("yuckenfutz-weekly-*.txt"))
    if c: shutil.copy(c[-1], W / "plan.txt")
    return (W / "plan.txt").read_text(encoding="utf-8")

def esc(s):
    s = html.escape(s)
    s = re.sub(r"(?<![\w.,])(~?(?:\d{1,3}(?:,\d{3})+|\d{2,})(?:\.\d+)?)(?![\w,])", r"<b>\1</b>", s)  # numbers pop like the desk
    s = s.replace("→", '<span class="ar">→</span>')
    return s

def parse(t):
    L = [l.rstrip() for l in t.splitlines()]
    title = L[0]; head = []; secs = []; cur = None
    for l in L[1:]:
        if not l.strip(): continue
        tkr = re.match(r"^(/ES|/NQ|SPY|QQQ|SPX)\b", l) is not None and len(l) < 100 and not l.endswith(".")
        if cur is not None and l.startswith("SPX (") and ":" in l:
            cur["blocks"].append({"sub": "SPX", "items": ["- " + l.split(":", 1)[0][4:].strip("() ") + ": " + l.split(":", 1)[1].strip()]}); continue
        if not tkr and re.fullmatch(r"[A-Z][A-Z /&,.\-]+( \([^)]*\))?", l.strip()) and not l.startswith("-"):
            cur = {"h": l.strip(), "blocks": []}; secs.append(cur); continue
        if cur is None: head.append(l); continue
        if tkr:   # ticker sub-header: "/ES", "SPY (spot 759.97)"
            cur["blocks"].append({"sub": l.strip(), "items": []}); continue
        if not cur["blocks"] or "sub" not in cur["blocks"][-1] and l[:2] not in ("- ",) and not re.match(r"\d+\. ", l):
            cur["blocks"].append({"p": l}); continue
        b = cur["blocks"][-1]
        if "items" not in b: b = {"items": []}; cur["blocks"].append(b)
        b["items"].append(l)
    return title, head, secs

def item(l):
    k = ""
    m = re.match(r"^- ([A-Za-z/ ]{3,28}): (.*)$", l)
    if m:
        lab = m.group(1); cls = "res" if lab.lower().startswith("res") else "sup" if lab.lower().startswith("sup") else "piv" if lab.lower().startswith("piv") else ""
        return f'<li class="{cls}"><span class="lb">{html.escape(lab)}</span><span class="vv">{esc(m.group(2))}</span></li>'
    m = re.match(r"^(\d+)\. (.*)$", l)
    if m: return f'<li class="nb"><span class="n">{m.group(1)}</span><span class="vv">{esc(m.group(2))}</span></li>'
    return f'<li><span class="vv">{esc(l[2:] if l.startswith("- ") else l)}</span></li>'

CSS = """<style>
:root{--bg:#000;--ln:#232323;--ln2:#333;--amb:#ffb000;--amb2:#a87400;--txt:#e6e0cc;--mut:#857d6a;--up:#3ddc5c;--dn:#ff4d4d;--cy:#22c7e8}
*{box-sizing:border-box}body{margin:0;background:#000;color:var(--txt);font:13px/1.55 'IBM Plex Mono',ui-monospace,Menlo,Consolas,monospace;font-variant-numeric:tabular-nums}
main{max-width:1100px;margin:0 auto;padding:10px 12px 40px}h1{color:var(--amb);font-size:16px;letter-spacing:.12em;margin:8px 0 4px}
.hd{color:var(--mut);font-size:12px;margin:0 0 10px}.hd div{margin:2px 0}.hd b{color:var(--txt)}
.toc{display:flex;flex-wrap:wrap;gap:4px;margin:0 0 10px}.toc a{color:var(--amb);border:1px solid var(--ln2);border-radius:6px;padding:4px 9px;font-size:11px;text-decoration:none}.toc a:hover{background:var(--amb);color:#000}
.sec{border:1px solid var(--ln2);border-radius:6px;background:#070707;margin:0 0 10px;padding:8px 12px}
.sec>h2{color:#000;background:var(--amb);display:inline-block;font-size:11px;letter-spacing:.15em;padding:1px 8px;margin:0 0 6px}
.sec p{margin:4px 0}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:8px}
.tk{border:1px solid var(--ln);border-radius:6px;padding:6px 10px;background:#030303}.wk-key-grid{grid-template-columns:repeat(2,minmax(0,1fr))}.wk-key-grid h3{border-bottom:1px solid var(--ln);padding-bottom:3px}@media(max-width:700px){.wk-key-grid{grid-template-columns:1fr}}.tk h3{color:var(--amb);font-size:13px;margin:0 0 4px}
ul{list-style:none;margin:0;padding:0}li{display:flex;gap:8px;padding:3px 0;border-bottom:1px dotted #1c1c1c}li:last-child{border:0}
.lb{flex:0 0 92px;color:var(--mut);font-size:11px;text-transform:uppercase;padding-top:1px}.vv{flex:1;min-width:0;overflow-wrap:anywhere}
li.res .lb{color:var(--dn)}li.sup .lb{color:var(--up)}li.piv .lb{color:var(--amb)}.n{flex:0 0 22px;color:#000;background:var(--amb2);border-radius:4px;text-align:center;font-weight:700;height:20px}
b{color:var(--amb);font-weight:600}.ar{color:var(--cy)}.ft{color:var(--mut);font-size:11px;margin-top:12px}
@media(max-width:700px){body{font-size:13.5px}.grid{grid-template-columns:1fr}.lb{flex-basis:76px}.sec{padding:8px}}
.chg{display:grid;grid-template-columns:1fr 1fr;gap:10px}.ch{margin:0}.ch img{width:100%;height:auto;display:block;border:1px solid #333;border-radius:4px}.ch figcaption{color:#9a8a60;font-size:11px;margin-top:3px}
@media(max-width:700px){.chg{grid-template-columns:1fr}}
</style>"""
CSS = CSS[:-8] + _dp.CSS + "</style>"  # inject DP table styles before </style>

def group_key_levels(secs):
    """Render heading-style key levels under the instrument they belong to.
    Only the presentation changes; the saved weekly plan and parser stay as written."""
    labels = {"RESISTANCE": "res", "PIVOT": "piv", "SUPPORT": "sup"}
    out = []
    n = 0
    while n < len(secs):
        s = secs[n]
        n += 1
        if (not s["h"].startswith("KEY LEVELS") or n >= len(secs)
                or secs[n]["h"] not in labels or not s["blocks"]
                or "sub" not in s["blocks"][-1] or s["blocks"][-1].get("items")):
            out.append(s)
            continue
        end = n
        while end < len(secs) and secs[end]["h"] in labels:
            end += 1
        group = secs[n:end]
        # The new format ends each instrument block with that instrument's heading only.
        valid = all(
            not b.get("items")
            for z in [s] + group for b in z["blocks"] if "sub" in b
        )
        if not valid:
            out.append(s)
            continue

        def text(b):
            if "p" in b:
                return esc(b["p"])
            return "<br>".join(esc(x[2:] if x.startswith("- ") else x) for x in b.get("items", []))

        intro = []
        cards = []
        current = None
        valid = True

        def start(b):
            nonlocal current
            current = {"sub": b["sub"], "rows": []}
            cards.append(current)

        for b in s["blocks"]:
            if "sub" in b:
                start(b)
            elif current is None:
                intro.append(f"<p>{text(b)}</p>")
            else:
                valid = False

        seen = set()
        for z in group:
            values = []

            def add_row(z=z):
                nonlocal values, valid
                if current is None:
                    valid = False
                    return
                label = z["h"]
                anchor = ""
                key = label.lower()
                if key not in seen:
                    seen.add(key)
                    anchor = f' id="{key}"'
                value = "<br>".join(values) if values else "—"
                current["rows"].append(
                    f'<li class="{labels[label]}"{anchor}><span class="lb">{html.escape(label.title())}</span>'
                    f'<span class="vv">{value}</span></li>')
                values = []

            pending = True
            for b in z["blocks"]:
                if "sub" in b:
                    if pending:
                        add_row()
                        pending = False
                        start(b)
                    else:
                        # Two instrument headings without an intervening level: keep the original layout.
                        valid = False
                        start(b)
                elif pending:
                    values.append(text(b))
                else:
                    valid = False
            if pending:
                add_row()

        if not valid:
            out.append(s)
            continue
        rendered = "".join(intro) + '<div class="grid wk-key-grid">' + "".join(
            f'<div class="tk"><h3>{html.escape(c["sub"])}</h3><ul>' + "".join(c["rows"]) + "</ul></div>"
            for c in cards) + "</div>"
        out.append({**s, "grouped_key_levels": rendered})
        n = end
    return out


def page(t):
    title, head, secs = parse(t)
    secs = group_key_levels(secs)
    ids = [re.sub(r"[^a-z0-9]+", "-", s["h"].lower()).strip("-") for s in secs]
    out = [f'<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
           f'<title>ATTACHÉ | WEEKLY PLAN</title><link rel="icon" href="data:,">'
           f'<link href="https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400;600;700&display=swap" rel="stylesheet">{CSS}</head><body><main>',
           f'<h1>{html.escape(title)}</h1><div class="hd">' + "".join(f"<div>{esc(h)}</div>" for h in head) + "</div>",
           '<nav class="toc">' + "".join(f'<a href="#{i}">{html.escape(s["h"])}</a>' for i, s in zip(ids, secs)) + '<a href="#spy-dark-pool-levels" style="border-color:#a855f7;color:#c084fc">SPY Dark Pool levels</a>' + "</nav>"]
    for i, s in zip(ids, secs):
        subs = [b for b in s["blocks"] if "sub" in b]
        o = [f'<section class="sec" id="{i}"><h2>{html.escape(s["h"])}</h2>']
        if "grouped_key_levels" in s:
            o.extend([s["grouped_key_levels"], "</section>"])
            out.append("".join(o))
            out.append(_dp.section_html())
            out.append(charts_html())
            continue
        if subs: o.append('<div class="grid">')
        for b in s["blocks"]:
            if "p" in b: o.append(f"<p>{esc(b['p'])}</p>")
            elif "sub" in b: o.append(f'<div class="tk"><h3>{html.escape(b["sub"])}</h3><ul>' + "".join(item(x) for x in b["items"]) + "</ul></div>")
            else: o.append("<ul>" + "".join(item(x) for x in b["items"]) + "</ul>")
        if subs: o.append("</div>")
        o.append("</section>"); out.append("".join(o))
        if s["h"].startswith("KEY LEVELS"):
            out.append(_dp.section_html())
            out.append(charts_html())
    out.append(_tab_live_block())
    out.append('<div class="ft">Plan only. Not investment advice. Levels are plan levels, not live data.</div></main></body></html>')
    res = "".join(out)
    try:
        import json as _json
        bl = _json.loads((R.parent / "inputs" / "plans" / "weekly_blurbs.json").read_text(encoding="utf-8"))
        for sid, key in (("plan-charts", "prior"), ("plan-forward", "plan")):
            if bl.get(key):
                res = re.sub(r'(<section class="sec" id="' + sid + r'"><h2>[^<]*</h2>)<p>.*?</p>', lambda m: m.group(1) + "<p>" + bl[key] + "</p>", res, count=1, flags=re.S)
    except Exception:
        pass
    return res, title, secs

CH = [("es", "/ES"), ("nq", "/NQ"), ("spy", "SPY"), ("qqq", "QQQ")]
def _figs(d, href_prefix, have):
    v = int(max(os.path.getmtime(os.path.join(d, k + ".png")) for k, _ in have))
    return "".join(
        f'<figure class="ch"><a href="{href_prefix}/{k}.png?v={v}">'
        f'<img src="{href_prefix}/{k}.png?v={v}" alt="{n} weekly chart" loading="lazy"></a>'
        f'<figcaption>{n}</figcaption></figure>'
        for k, n in have)

def charts_html():
    base = os.path.join(os.path.dirname(os.path.abspath(__file__)), "weekly", "charts")
    prior = os.path.join(base, "prior")
    plan = os.path.join(base, "plan")
    # prefer prior/ subdir; fall back to top-level weekly/charts/*.png
    prior_dir = prior if os.path.isdir(prior) else base
    have_prior = [(k, n) for k, n in CH if os.path.exists(os.path.join(prior_dir, k + ".png"))]
    have_plan = [(k, n) for k, n in CH if os.path.exists(os.path.join(plan, k + ".png"))]
    if not have_prior and not have_plan:
        return ""
    out = []
    if have_prior:
        href = "charts/prior" if prior_dir == prior else "charts"
        figs = _figs(prior_dir, href, have_prior)
        out.append(
            '<section class="sec" id="plan-charts"><h2>LAST WEEK · PLAN vs ACTUAL</h2>'
            '<p>Week of <b>Nov 30–Dec 4</b> (jobs report Fri 5:30 AM PT): the plan levels published for that week (7327 major support, 7408–7420 gatekeeper, 7420 hold = Santa rally) against the completed 30m candles. '
            '7327 held Monday (low 7314.50, recovered) and was lost Friday (regular-session low 7278.25, close 7303). '
            '7408–7420 was tagged Tuesday, Wednesday and Thursday (highs 7428.25 / 7438.25 / 7432.25) and never held on a close. The Santa-rally path did not trigger. Friday\'s jobs report (payrolls −6,000) flushed the week back to the starting line. '
            'Amber = week before; white = that week\'s actual 30m. Green/red bands = plan bull / bear zones. Levels as right-edge ticks. Each day labeled hi / lo / close. Tap a chart to enlarge.</p>'
            f'<div class="chg">{figs}</div></section>')
    if have_plan:
        figs = _figs(plan, "charts/plan", have_plan)
        out.append(
            '<section class="sec" id="plan-forward"><h2>THIS WEEK · PLAN</h2>'
            '<p>Week of <b>Dec 7–11</b> (FOMC Wed 11:00 AM PT · CPI Thu 5:30 AM PT) — update Wed 12/9 morning, Tuesday result plus Wednesday map. 7321 is the line this week. Tuesday held 7225 (low 7212.75), reclaimed 7242 and 7264 intraday and closed ES 7262.50; Monday\'s 7278 gap was not filled. '
            'Wednesday\'s pivot is 7242: hold it and 7264 (range top) comes back, then 7272 / 7290 / 7295; lose it and 7233 / 7223, then 7210, are next, with 7200 and 7172 below. Bears keep control under 7316. '
            'Most of Wednesday\'s action comes after the 11:00 AM PT decision; size down into it. '
            'Amber = prior week actual; white = this week\'s actual 30m so far; empty day columns show the <b>bull (green) and bear (red) paths</b> forward only — no lines through candles. Nasdaq charts show levels only. Tap a chart to enlarge.</p>'
            f'<div class="chg">{figs}</div></section>')
    return "".join(out)

def card(title, secs):
    bias = next((s for s in secs if s["h"].startswith("BIAS")), None)
    p = next((b["p"] for b in (bias or {"blocks": []})["blocks"] if "p" in b), "")
    p = (p[:260].rsplit(" ", 1)[0] + "…") if len(p) > 260 else p
    return (f'{MK}<a href="../weekly/" style="display:block;margin:8px 10px;padding:8px 12px;border:1px solid #a87400;border-radius:6px;background:#0b0800;'
            f'color:#e6e0cc;text-decoration:none;font:12px/1.5 \'IBM Plex Mono\',ui-monospace,monospace"><span style="color:#000;background:#ffb000;'
            f'padding:1px 8px;font-weight:700;letter-spacing:.15em;font-size:11px">WEEKLY PLAN</span> <b style="color:#ffb000">{html.escape(title.split("—")[-1].strip())}</b>'
            f'<div style="margin-top:4px">{html.escape(p)}</div><div style="color:#22c7e8;margin-top:4px">Open full plan: levels, scenarios, day by day, triggers →</div></a>{MK}')

if __name__ == "__main__":
    # Charts are built by refresh.sh via make_daily_charts.py (must succeed there).
    # Do not invoke a missing make_weekly_charts.py or swallow chart errors here.
    h, title, secs = page(src()); (W / "index.html").write_text(h, encoding="utf-8"); print("weekly ->", W / "index.html", len(secs), "sections")
    if len(sys.argv) > 2 and sys.argv[1] == "--patch-desk":
        f = Path(sys.argv[2]); s = f.read_text(); s = re.sub(re.escape(MK) + ".*?" + re.escape(MK), "", s, flags=re.S)
        m = re.search(r"<body[^>]*>", s); c = card(title, secs)
        s = s[:m.end()] + c + s[m.end():] if m else c + s
        f.write_text(s); print("weekly card ->", f)
