"""Build and patch the VIX Cheat Sheet and Black-Scholes Delta & Probability Cheat Sheet into Study.
Reads es_levels/vix_cheatsheet.json and es_levels/free_gex/spx_0dte.json.
Patches study_src/study_plain.html between <!--STUDY-CHEATSHEETS--> markers (idempotent).
No source/vendor names and no banned DOM words."""
from __future__ import annotations
import html, json, math, re, sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
VIX_JSON = HERE / "es_levels" / "vix_cheatsheet.json"
GEX_JSON = HERE / "es_levels" / "free_gex" / "spx_0dte.json"
STUDY_PLAIN = HERE / "study_src" / "study_plain.html"
E = html.escape
MARK_S = "<!--STUDY-CHEATSHEETS-->"
MARK_E = "<!--/STUDY-CHEATSHEETS-->"

CS_CSS = """<style id="study-cs-css">
.cs-head{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;margin-bottom:10px}
.cs-head h2{margin:0}
.cs-badge{display:inline-flex;align-items:center;gap:6px;padding:3px 9px;border:1px solid var(--amb2);border-radius:4px;background:#1a1200;color:var(--amb);font-size:11px;font-weight:700;letter-spacing:.04em;font-variant-numeric:tabular-nums}
.cs-badge.mut{border-color:#333;background:#0a0a0a;color:var(--mut);font-weight:600}
.cs-kpis{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px;margin:0 0 12px}
.cs-kpi{border:1px solid var(--ln);background:var(--p);padding:8px 10px;border-radius:4px}
.cs-kpi .k{font-size:10px;color:var(--mut);letter-spacing:.1em;text-transform:uppercase}
.cs-kpi .v{font-size:18px;font-weight:700;color:var(--txt);margin-top:2px;font-variant-numeric:tabular-nums}
.cs-kpi .s{font-size:10px;color:var(--mut);margin-top:2px}
.cs-pcts{display:grid;grid-template-columns:repeat(8,minmax(0,1fr));gap:6px;margin:8px 0 14px}
.cs-pct{border:1px solid var(--ln);background:var(--p);padding:6px 4px;text-align:center;border-radius:4px}
.cs-pct .p{font-size:10px;color:var(--mut)}
.cs-pct .v{font-size:13px;font-weight:700;color:var(--amb);margin-top:2px;font-variant-numeric:tabular-nums}
.cs-pct.here{border-color:var(--amb);background:#1a1200}
.cs-tbl{width:100%;border-collapse:collapse;font-size:11px;min-width:540px;font-variant-numeric:tabular-nums}
.cs-tbl th{background:#16120a;color:var(--amb);padding:5px 7px;border-bottom:1px solid var(--amb2);text-align:right;white-space:nowrap}
.cs-tbl th:first-child,.cs-tbl td:first-child{text-align:left}
.cs-tbl td{border-top:1px solid var(--ln);padding:5px 7px;text-align:right;white-space:nowrap}
.cs-tbl tr.here td{background:#1b1406;color:var(--txt);font-weight:700}
.cs-tbl tr.here td:first-child{border-left:3px solid var(--amb)}
.cs-tbl tr.any td{border-top:1px solid var(--ln2);color:var(--amb);font-weight:600}
.cs-here-tag{display:inline-block;margin-left:6px;padding:1px 5px;border-radius:3px;background:var(--amb);color:#000;font-size:9px;font-weight:700;letter-spacing:.05em;vertical-align:middle}
.cs-iv-bar{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin:0 0 12px}
.cs-iv-btn{background:#0b0b0b;color:var(--mut);border:1px solid var(--ln2);border-radius:4px;padding:4px 10px;font:11px/1.2 inherit;cursor:pointer;font-variant-numeric:tabular-nums}
.cs-iv-btn:hover{border-color:var(--amb2);color:var(--txt)}
.cs-iv-btn.on{background:#1a1200;border-color:var(--amb);color:var(--amb);font-weight:700}
.cs-note{margin-top:8px;font-size:10.5px;color:var(--mut)}
@media(max-width:760px){.cs-kpis{grid-template-columns:repeat(2,minmax(0,1fr))}.cs-pcts{grid-template-columns:repeat(4,minmax(0,1fr))}}
</style>"""

# ---- Black-Scholes exact helpers (r = 0) ----
def norm_cdf(x):
    return 0.5 * (1.0 + math.erf(x / math.sqrt(2.0)))

def norm_inv(p):
    # Acklam rational approximation
    a = [-3.969683028665376e+01, 2.209460984245205e+02, -2.759285104469687e+02, 1.383577518672690e+02, -3.066479806614716e+01, 2.506628277459239e+00]
    b = [-5.447609879822406e+01, 1.615858368580409e+02, -1.556989798598866e+02, 6.680131188771972e+01, -1.328068155288572e+01]
    c = [-7.784894002430293e-03, -3.223964580411365e-01, -2.400758277161838e+00, -2.549732539343734e+00, 4.374664141464968e+00, 2.938163982698783e+00]
    d = [7.784695709041462e-03, 3.224671290700398e-01, 2.445134137142996e+00, 3.754408661907416e+00]
    pl, ph = 0.02425, 1.0 - 0.02425
    if p < pl:
        q = math.sqrt(-2.0 * math.log(p))
        return (((((c[0]*q+c[1])*q+c[2])*q+c[3])*q+c[4])*q+c[5]) / ((((d[0]*q+d[1])*q+d[2])*q+d[3])*q+1.0)
    if p > ph:
        q = math.sqrt(-2.0 * math.log(1.0 - p))
        return -(((((c[0]*q+c[1])*q+c[2])*q+c[3])*q+c[4])*q+c[5]) / ((((d[0]*q+d[1])*q+d[2])*q+d[3])*q+1.0)
    q = p - 0.5; r = q * q
    return (((((a[0]*r+a[1])*r+a[2])*r+a[3])*r+a[4])*r+a[5])*q / (((((b[0]*r+b[1])*r+b[2])*r+b[3])*r+b[4])*r+1.0)

def bs_delta_row(delta_pct, iv_pct, dte=30):
    p = delta_pct / 100.0
    sig = iv_pct / 100.0
    T = dte / 365.0
    srt = sig * math.sqrt(T)
    # Call (OTM, K > S): delta_C = N(d1) = p
    d1_c = norm_inv(p)
    d2_c = d1_c - srt
    ks_c = math.exp(0.5 * sig * sig * T - d1_c * srt)
    call_dist = (ks_c - 1.0) * 100.0
    call_itm = norm_cdf(d2_c) * 100.0
    # Reflection principle for hitting upper barrier K > S with drift mu = -0.5*sig^2
    a_c = math.log(ks_c) / srt
    b_c = -0.5 * srt
    call_touch = (norm_cdf(-a_c + b_c) + (ks_c ** -1.0) * norm_cdf(-a_c - b_c)) * 100.0
    # Put (OTM, K < S): |delta_P| = N(-d1) = p -> d1 = -norm_inv(p)
    d1_p = -norm_inv(p)
    d2_p = d1_p - srt
    ks_p = math.exp(0.5 * sig * sig * T - d1_p * srt)
    put_dist = (1.0 - ks_p) * 100.0
    put_itm = norm_cdf(-d2_p) * 100.0
    a_p = math.log(1.0 / ks_p) / srt
    b_p = 0.5 * srt
    put_touch = (norm_cdf(-a_p - b_p) + (ks_p ** -1.0) * norm_cdf(-a_p + b_p)) * 100.0
    exp_between = max(0.0, 100.0 - put_itm - call_itm)
    either_touch = min(99.9, put_touch + call_touch - (put_touch * call_touch / 100.0))
    return {
        "delta": delta_pct,
        "put_dist": put_dist, "put_itm": put_itm, "put_touch": put_touch,
        "call_dist": call_dist, "call_itm": call_itm, "call_touch": call_touch,
        "exp_between": exp_between, "either_touch": either_touch,
    }

def _sgn(v, d=2):
    if v is None: return "—"
    return (f"+{v:.{d}f}%" if v > 0 else f"−{abs(v):.{d}f}%" if v < 0 else f"{0:.{d}f}%")


def _asof_pt(v):
    raw = str(v.get("as_of_pt") or "")
    try:
        from datetime import datetime
        dt = datetime.strptime(raw, "%Y-%m-%d %H:%M")
        return f"{dt.hour % 12 or 12}:{dt.minute:02d} {'PM' if dt.hour >= 12 else 'AM'} PT"
    except Exception:
        return raw

def render_vix_section(v):
    sm = v["summary"]
    cur_b = v["current_bucket"]
    cur_v = v["current_vix"]
    # Find nearest percentile card to highlight
    pcts = v["percentiles"]
    near_p = min(pcts, key=lambda x: abs(x["vix"] - cur_v))["p"]
    pct_cards = "".join(
        f'<div class="cs-pct{" here" if x["p"]==near_p else ""}"><div class="p">{x["p"]}th</div><div class="v">{x["vix"]:.2f}</div></div>'
        for x in pcts
    )
    t1_rows = []
    t2_rows = []
    t3_rows = []
    for b in v["buckets"]:
        is_here = (b["id"] == cur_b)
        is_any = (b["id"] == "any")
        cls = "here" if is_here else ("any" if is_any else "")
        tag = '<span class="cs-here-tag">YOU ARE HERE</span>' if is_here else ""
        t1_rows.append(
            f'<tr class="{cls}"><td>{E(b["label"])}{tag}</td><td>{b["share_pct"]:.1f}%</td>'
            f'<td>±{b["next_day_typ_pct"]:.2f}%</td><td>{b["move_1pct_pct"]:.1f}%</td>'
            f'<td>{b["move_2pct_pct"]:.1f}%</td><td>{b["next_mo_rv"]:.1f}%</td></tr>'
        )
        c1 = "up" if (b["fwd_1m_med"] or 0) >= 0 else "dn"
        c3 = "up" if (b["fwd_3m_med"] or 0) >= 0 else "dn"
        c12 = "up" if (b["fwd_12m_med"] or 0) >= 0 else "dn"
        t2_rows.append(
            f'<tr class="{cls}"><td>{E(b["label"])}{tag}</td>'
            f'<td class="{c1}">{_sgn(b["fwd_1m_med"])}</td><td>{b["fwd_1m_up"]:.1f}%</td><td class="dn">{_sgn(b["fwd_1m_worst"],1)}</td>'
            f'<td class="{c3}">{_sgn(b["fwd_3m_med"])}</td><td>{b["fwd_3m_up"]:.1f}%</td>'
            f'<td class="{c12}">{_sgn(b["fwd_12m_med"])}</td><td>{b["fwd_12m_up"]:.1f}%</td></tr>'
        )
        t3_rows.append(
            f'<tr class="{cls}"><td>{E(b["label"])}{tag}</td>'
            f'<td>{b["vix_1m_med"]:.2f}</td><td class="{"up" if (b["vix_1m_lower_pct"] or 0)>=50 else ""}">{b["vix_1m_lower_pct"]:.1f}%</td>'
            f'<td>{b["days"]:,}</td><td>{b["years_seen"]}</td></tr>'
        )
    return (
        f'<section class="sec" id="vix-sheet">'
        f'<div class="cs-head"><h2>VIX CHEAT SHEET <span class="pill">{E(v["span_label"])}</span></h2>'
        f'<span class="cs-badge mut" id="cs-vix-asof">VIX {cur_v:.2f} · as of {E(_asof_pt(v))}</span></div>'
        f'<p class="sub">Daily VIX &amp; SPX closes ({v["total_days"]:,} trading days, {E(v["first_date"])} to {E(v["last_date"])}). Updated once daily after the close.</p>'
        f'<div class="cs-kpis">'
        f'<div class="cs-kpi"><div class="k">Median Close</div><div class="v">{sm["median"]:.2f}</div><div class="s">50th percentile</div></div>'
        f'<div class="cs-kpi"><div class="k">Average Close</div><div class="v">{sm["average"]:.2f}</div><div class="s">skewed higher by spikes</div></div>'
        f'<div class="cs-kpi"><div class="k">Lowest Close</div><div class="v up">{sm["lowest"]:.2f}</div><div class="s">{E(sm["lowest_date"])}</div></div>'
        f'<div class="cs-kpi"><div class="k">Highest Close</div><div class="v dn">{sm["highest"]:.2f}</div><div class="s">{E(sm["highest_date"])}</div></div>'
        f'</div>'
        f'<h3>VIX PERCENTILES</h3><div class="cs-pcts">{pct_cards}</div>'
        f'<h3>DAILY REGIME BUCKETS — SPX NEXT-DAY MOVES &amp; REALIZED VOL</h3>'
        f'<div class="ux-tw"><table class="cs-tbl"><thead><tr><th>VIX Bucket</th><th>Share of Days</th><th>SPX Next-Day Typ</th><th>1%+ Move Days</th><th>2%+ Move Days</th><th>Next-Mo Realized Vol</th></tr></thead>'
        f'<tbody>{"".join(t1_rows)}</tbody></table></div>'
        f'<h3>SPX FORWARD RETURNS BY VIX BUCKET</h3>'
        f'<div class="ux-tw"><table class="cs-tbl"><thead><tr><th>VIX Bucket</th><th>1M Median</th><th>1M % Higher</th><th>1M Worst</th><th>3M Median</th><th>3M % Higher</th><th>12M Median</th><th>12M % Higher</th></tr></thead>'
        f'<tbody>{"".join(t2_rows)}</tbody></table></div>'
        f'<h3>VIX 1 MONTH LATER (21 TRADING DAYS)</h3>'
        f'<div class="ux-tw"><table class="cs-tbl"><thead><tr><th>VIX Bucket</th><th>1M Later Median</th><th>% Lower 1M Later</th><th>Trading Days</th><th>Years Seen</th></tr></thead>'
        f'<tbody>{"".join(t3_rows)}</tbody></table></div>'
        f'<p class="cs-note">Historical daily close statistics; not a forecast. Next-month realized vol is annualized 21-session standard deviation of SPX daily returns.</p>'
        f'</section>'
    )

def _valid_iv(x, lo=1.0, hi=150.0):
    if isinstance(x, bool):
        return None
    try:
        v = float(x)
    except (TypeError, ValueError):
        return None
    return v if math.isfinite(v) and lo <= v <= hi else None


def _dated_asof(raw):
    from datetime import datetime
    try:
        dt = datetime.strptime(str(raw or ""), "%Y-%m-%d %H:%M")
        return f"{dt.strftime('%b')} {dt.day}, {dt.hour % 12 or 12}:{dt.minute:02d} {'PM' if dt.hour >= 12 else 'AM'} PT"
    except Exception:
        return ""


def render_delta_section(today_vix, spx_iv30, asof_label):
    deltas = [40, 30, 25, 20, 16, 10, 5]
    today_vix = _valid_iv(today_vix, 1.0, 150.0)
    spx_iv30 = _valid_iv(spx_iv30, 6.0, 150.0)
    default_iv = spx_iv30 or today_vix or 16.0
    rows30 = [bs_delta_row(d, default_iv, 30) for d in deltas]
    t1 = "".join(
        f'<tr><td class="rank">{r["delta"]}Δ</td><td class="dn">−{r["put_dist"]:.1f}%</td><td>{r["put_itm"]:.1f}%</td><td>{r["put_touch"]:.1f}%</td>'
        f'<td class="up">+{r["call_dist"]:.1f}%</td><td>{r["call_itm"]:.1f}%</td><td>{r["call_touch"]:.1f}%</td></tr>'
        for r in rows30
    )
    t2 = "".join(
        f'<tr><td class="rank">{r["delta"]}Δ Strangle</td><td class="dn">−{r["put_dist"]:.1f}%</td><td class="up">+{r["call_dist"]:.1f}%</td>'
        f'<td class="up">{r["exp_between"]:.1f}%</td><td>{r["either_touch"]:.1f}%</td></tr>'
        for r in rows30
    )
    ref_iv = spx_iv30 or today_vix or 16.0
    iv_grid = [15, 20, 30, 50, 80]
    near_iv = min(iv_grid, key=lambda x: abs(x - ref_iv))
    t3_rows = []
    for iv in iv_grid:
        r7 = bs_delta_row(16, iv, 7)
        r30 = bs_delta_row(16, iv, 30)
        r45 = bs_delta_row(16, iv, 45)
        cls = "here" if iv == near_iv else ""
        tag = '<span class="cs-here-tag">NEAR TODAY</span>' if iv == near_iv else ""
        t3_rows.append(
            f'<tr class="{cls}"><td>{iv}% IV{tag}</td>'
            f'<td><span class="dn">−{r7["put_dist"]:.1f}%</span> / <span class="up">+{r7["call_dist"]:.1f}%</span></td>'
            f'<td><span class="dn">−{r30["put_dist"]:.1f}%</span> / <span class="up">+{r30["call_dist"]:.1f}%</span></td>'
            f'<td><span class="dn">−{r45["put_dist"]:.1f}%</span> / <span class="up">+{r45["call_dist"]:.1f}%</span></td></tr>'
        )
    btns = []
    if spx_iv30:
        default_label = f"SPX 30D IV {spx_iv30:.2f}%"
        btns.append(f'<button type="button" class="cs-iv-btn on" data-iv="{spx_iv30:.2f}">{default_label}</button>')
    if today_vix:
        if spx_iv30:
            btns.append(f'<button type="button" class="cs-iv-btn" data-iv="{today_vix:.2f}">Today · VIX {today_vix:.2f}%</button>')
        else:
            default_label = f"VIX-implied {today_vix:.2f}%"
            btns.append(f'<button type="button" class="cs-iv-btn on" data-iv="{today_vix:.2f}" data-kind="VIX-implied">{default_label}</button>')
    if not spx_iv30 and not today_vix:
        default_label = "16% Baseline"
    baseline_on = " on" if not spx_iv30 and not today_vix else ""
    btns.append(f'<button type="button" class="cs-iv-btn{baseline_on}" data-iv="16">16% Baseline</button>')
    default_text = f"{default_iv:.2f}".rstrip("0").rstrip(".") if default_iv % 1 else f"{default_iv:.0f}"
    initial_label = f"30 DTE · {default_text}% IV"
    if today_vix and not spx_iv30:
        initial_label = f"30 DTE · VIX-implied {default_text}% IV"
    for p in (12, 20, 25, 30):
        btns.append(f'<button type="button" class="cs-iv-btn" data-iv="{p}">{p}%</button>')
    js = """<script>(()=>{
const erf=x=>{const s=x<0?-1:1;x=Math.abs(x);const t=1/(1+0.3275911*x);const y=1-(((((1.061405429*t-1.453152027)*t)+1.421413741)*t-0.284496736)*t+0.254829592)*t*Math.exp(-x*x);return s*y;};
const ncdf=x=>0.5*(1+erf(x/Math.SQRT2));
const ninv=p=>{const a=[-39.69683028665376,220.9460984245205,-275.9285104469687,138.357751867269,-30.66479806614716,2.506628277459239],b=[-54.47609879822406,161.5858368580409,-155.6989798598866,66.80131188771972,-13.28068155288572],c=[-0.007784894002430293,-0.3223964580411365,-2.400758277161838,-2.549732539343734,4.374664141464968,2.938163982698783],d=[0.007784695709041462,0.3224671290700398,2.445134137142996,3.754408661907416];
if(p<0.02425){const q=Math.sqrt(-2*Math.log(p));return(((((c[0]*q+c[1])*q+c[2])*q+c[3])*q+c[4])*q+c[5])/((((d[0]*q+d[1])*q+d[2])*q+d[3])*q+1);}
if(p>0.97575){const q=Math.sqrt(-2*Math.log(1-p));return-(((((c[0]*q+c[1])*q+c[2])*q+c[3])*q+c[4])*q+c[5])/((((d[0]*q+d[1])*q+d[2])*q+d[3])*q+1);}
const q=p-0.5,r=q*q;return(((((a[0]*r+a[1])*r+a[2])*r+a[3])*r+a[4])*r+a[5])*q/(((((b[0]*r+b[1])*r+b[2])*r+b[3])*r+b[4])*r+1);};
const calc=(dp,iv,dte)=>{const p=dp/100,sig=iv/100,T=dte/365,srt=sig*Math.sqrt(T);
const d1c=ninv(p),d2c=d1c-srt,ksc=Math.exp(0.5*sig*sig*T-d1c*srt),cd=(ksc-1)*100,ci=ncdf(d2c)*100,ac=Math.log(ksc)/srt,bc=-0.5*srt,ct=(ncdf(-ac+bc)+Math.pow(ksc,-1)*ncdf(-ac-bc))*100;
const d1p=-ninv(p),d2p=d1p-srt,ksp=Math.exp(0.5*sig*sig*T-d1p*srt),pd=(1-ksp)*100,pi=ncdf(-d2p)*100,ap=Math.log(1/ksp)/srt,bp=0.5*srt,pt=(ncdf(-ap-bp)+Math.pow(ksp,-1)*ncdf(-ap+bp))*100;
return{dp,pd,pi,pt,cd,ci,ct,eb:Math.max(0,100-pi-ci),et:Math.min(99.9,pt+ct-(pt*ct/100))};};
const bar=document.getElementById("cs-iv-bar"),tb1=document.getElementById("cs-delta-tb"),tb2=document.getElementById("cs-strang-tb"),lbl=document.getElementById("cs-iv-lbl");
if(!bar||!tb1||!tb2)return;
const render=(iv,prefix)=>{const ds=[40,30,25,20,16,10,5].map(d=>calc(d,iv,30));
if(lbl)lbl.textContent="30 DTE · "+(prefix?prefix+" ":"")+iv.toFixed(iv%1?2:0)+"% IV";
tb1.innerHTML=ds.map(r=>`<tr><td class="rank">${r.dp}Δ</td><td class="dn">−${r.pd.toFixed(1)}%</td><td>${r.pi.toFixed(1)}%</td><td>${r.pt.toFixed(1)}%</td><td class="up">+${r.cd.toFixed(1)}%</td><td>${r.ci.toFixed(1)}%</td><td>${r.ct.toFixed(1)}%</td></tr>`).join("");
tb2.innerHTML=ds.map(r=>`<tr><td class="rank">${r.dp}Δ Strangle</td><td class="dn">−${r.pd.toFixed(1)}%</td><td class="up">+${r.cd.toFixed(1)}%</td><td class="up">${r.eb.toFixed(1)}%</td><td>${r.et.toFixed(1)}%</td></tr>`).join("");};
bar.addEventListener("click",e=>{const b=e.target.closest(".cs-iv-btn");if(!b)return;bar.querySelectorAll(".cs-iv-btn").forEach(x=>x.classList.remove("on"));b.classList.add("on");render(+b.dataset.iv,b.dataset.kind||"");});
})()</script>"""
    return (
        f'<section class="sec" id="delta-sheet">'
        f'<div class="cs-head"><h2>DELTA &amp; PROBABILITY CHEAT SHEET <span class="pill" id="cs-iv-lbl">{E(initial_label)}</span></h2>'
        f'<span class="cs-badge mut" id="cs-delta-asof">Black-Scholes (r = 0) · {"as of " + E(asof_label) if asof_label else "fixed baseline"}</span></div>'
        f'<p class="sub">Exact Black-Scholes strike distances, expire-ITM probabilities, and touch probabilities (~2× delta). Switch IV below to recalculate for today’s vol.</p>'
        f'<div class="cs-iv-bar" id="cs-iv-bar">{"".join(btns)}</div><p class="cs-note" id="cs-iv-default" style="margin:-4px 0 12px">Default: {E(default_label)}</p>'
        f'<h3>30-DAY SINGLE OPTIONS — PUTS &amp; CALLS</h3>'
        f'<div class="ux-tw"><table class="cs-tbl"><thead><tr><th>Delta</th><th>Put Strike Dist</th><th>Put Exp ITM</th><th>Put Touched</th><th>Call Strike Dist</th><th>Call Exp ITM</th><th>Call Touched</th></tr></thead>'
        f'<tbody id="cs-delta-tb">{t1}</tbody></table></div>'
        f'<h3>SELLING BOTH SIDES (30-DAY STRANGLE)</h3>'
        f'<div class="ux-tw"><table class="cs-tbl"><thead><tr><th>Short Strangle</th><th>Put Strike</th><th>Call Strike</th><th>Expires Between</th><th>Either Touched</th></tr></thead>'
        f'<tbody id="cs-strang-tb">{t2}</tbody></table></div>'
        f'<h3>16-DELTA STRIKE DISTANCE BY IV &amp; DTE</h3>'
        f'<div class="ux-tw"><table class="cs-tbl"><thead><tr><th>Implied Vol</th><th>7 DTE (Put / Call)</th><th>30 DTE (Put / Call)</th><th>45 DTE (Put / Call)</th></tr></thead>'
        f'<tbody>{"".join(t3_rows)}</tbody></table></div>'
        f'<p class="cs-note">Touch probability uses the geometric Brownian motion reflection formula; strangle "Either Touched" assumes symmetric lognormal tails.</p>'
        f'</section>{js}'
    )

def resolve_delta_iv(v, g):
    """Choose SPX 30-day IV, otherwise a labeled VIX fallback. Never return an empty IV."""
    v = v if isinstance(v, dict) else {}
    g = g if isinstance(g, dict) else {}
    spx = _valid_iv(g.get("iv30"), 6.0, 150.0)
    vix = _valid_iv(v.get("current_vix"), 1.0, 150.0)
    from datetime import datetime
    def stamp(x):
        try:
            return datetime.strptime(str(x or ""), "%Y-%m-%d %H:%M")
        except Exception:
            return None
    gt = stamp(g.get("iv30_as_of_pt") or g.get("as_of_pt"))
    vt = stamp(v.get("as_of_pt"))
    # If the saved chain is substantially older than the daily VIX close, use the newer VIX.
    if spx and vix:
        last = str(v.get("last_date") or "")
        if gt and last and (datetime.strptime(last, "%Y-%m-%d").date() - gt.date()).days >= 2:
            spx = None
    if spx:
        label = _dated_asof(g.get("iv30_as_of_pt") or g.get("as_of_pt"))
        return spx, vix, label or "recorded snapshot"
    if vix:
        close = v.get("last_date_label")
        return None, vix, (f"{close} close" if close else (_dated_asof(v.get("as_of_pt")) or "recorded snapshot"))
    return None, None, ""


def patch_study(study_path=STUDY_PLAIN):
    v = json.loads(VIX_JSON.read_text(encoding="utf-8"))
    g = {}
    if GEX_JSON.exists():
        try:
            g = json.loads(GEX_JSON.read_text(encoding="utf-8"))
        except Exception:
            g = {}
    spx_iv30, today_vix, delta_asof = resolve_delta_iv(v, g)
    block = MARK_S + CS_CSS + render_vix_section(v) + render_delta_section(today_vix, spx_iv30, delta_asof) + MARK_E
    s = Path(study_path).read_text(encoding="utf-8")
    # Ensure TOC has links for #vix-sheet and #delta-sheet
    if 'href="#vix-sheet"' not in s:
        s = s.replace('<a href="#playbook">Attaché Playbook</a>', '<a href="#playbook">Attaché Playbook</a>\n  <a href="#vix-sheet">VIX Cheat Sheet</a>\n  <a href="#delta-sheet">Delta &amp; Probability</a>', 1)
    if MARK_S in s and MARK_E in s:
        s = re.sub(re.escape(MARK_S) + ".*?" + re.escape(MARK_E), lambda _: block, s, flags=re.S)
    else:
        # Insert right before <section class="sec" id="rank">
        anchor = '<section class="sec" id="rank">'
        if anchor not in s:
            raise RuntimeError("Anchor #rank not found in study_plain.html")
        s = s.replace(anchor, block + "\n\n" + anchor, 1)
    Path(study_path).write_text(s, encoding="utf-8")
    print(f"study_cheatsheets ok: patched {study_path} (VIX {v['current_vix']}, spx_iv30={spx_iv30})")

if __name__ == "__main__":
    patch_study(Path(sys.argv[1]) if len(sys.argv) > 1 else STUDY_PLAIN)
