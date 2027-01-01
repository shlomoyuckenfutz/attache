"""SPX 0DTE First Look panel for /gammamap/index.html.
Reads es_levels/free_gex/spx_0dte.json and renders Attaché-styled stat tiles,
level chips, horizontal GEX-by-strike bar chart, semicircle gauge, and net GEX curve.
No external fetches, no pollers, no MutationObserver, no vendor/source names."""
from __future__ import annotations
import html, json, math
from pathlib import Path

HERE = Path(__file__).resolve().parent
DATA_PATH = HERE / "es_levels" / "free_gex" / "spx_0dte.json"
E = html.escape

PANEL_CSS = """<style id="g0dte-css">
.g0-wrap{border:1px solid #2b2416;background:linear-gradient(180deg,#0e0d09,#060606);border-radius:8px;padding:14px;margin:10px 0 18px}
.g0-hd{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;margin-bottom:12px;border-bottom:1px solid #232323;padding-bottom:8px}
.g0-title{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.g0-title h2{margin:0;font-size:14px;letter-spacing:.14em;color:#ffb000;text-transform:uppercase}
.g0-pill{display:inline-block;padding:2px 8px;border-radius:4px;font-size:11px;font-weight:700;letter-spacing:.06em;border:1px solid #a87400;background:#1a1200;color:#ffb000}
.g0-asof{font-size:11px;color:#b8b09c;padding:2px 8px;border:1px solid #333;border-radius:4px;background:#0a0a0a;font-variant-numeric:tabular-nums}
.g0-asof.muted{color:#857d6a;border-color:#262626;background:#070707;opacity:.85}
.g0-tiles{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;margin-bottom:12px}
.g0-tile{border:1px solid #232323;background:#0a0a0a;border-radius:6px;padding:10px 12px}
.g0-tile .k{font-size:10.5px;color:#857d6a;letter-spacing:.1em;text-transform:uppercase;margin-bottom:3px}
.g0-tile .v{font-size:22px;font-weight:700;color:#e6e0cc;font-variant-numeric:tabular-nums;line-height:1.15}
.g0-tile .v.pos{color:#3ddc5c}
.g0-tile .v.neg{color:#ff4d4d}
.g0-tile .s{font-size:11px;color:#857d6a;margin-top:3px;font-variant-numeric:tabular-nums}
.g0-grid{display:grid;grid-template-columns:270px minmax(0,1fr);gap:12px;margin-bottom:12px;align-items:stretch}
.g0-grid2{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.25fr);gap:12px;align-items:stretch}
.g0-card{border:1px solid #232323;background:#080808;border-radius:6px;padding:10px 12px;display:flex;flex-direction:column;min-width:0}
.g0-card h3{margin:0 0 8px;font-size:11.5px;letter-spacing:.12em;color:#ffb000;text-transform:uppercase;display:flex;justify-content:space-between;align-items:center;gap:6px}
.g0-card h3 small{color:#857d6a;font-weight:400;letter-spacing:0;text-transform:none;font-size:10.5px}
.g0-chips{display:flex;flex-direction:column;gap:6px;flex:1;justify-content:flex-start}
@media(min-width:861px){.g0-chips .g0-chip{flex:1 1 0}}
.g0-chip{display:grid;grid-template-columns:minmax(0,1fr) auto auto;gap:8px;align-items:center;padding:6px 8px;border:1px solid #232323;border-left:3px solid var(--c,#857d6a);border-radius:4px;background:#0d0d0d;font-size:11.5px;font-variant-numeric:tabular-nums}
.g0-chip.spot{background:#191408;border-color:#a87400;border-left-color:#ffb000}
.g0-chip .nm{color:#cfc8b4;font-weight:600;display:flex;align-items:center;gap:5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.g0-chip .soft{font-size:9px;font-weight:700;padding:1px 4px;border-radius:3px;border:1px solid #a87400;color:#ffb000;background:#1a1200;letter-spacing:.05em}
.g0-chip .px{font-weight:700;color:#e6e0cc}
.g0-chip .pt{font-size:10.5px;color:#857d6a;min-width:44px;text-align:right}
.g0-chip .pt.up{color:#3ddc5c}
.g0-chip .pt.dn{color:#ff4d4d}
.g0-svg{width:100%;height:auto;display:block}
.g0-foot{margin-top:8px;font-size:10.5px;color:#857d6a;display:flex;flex-wrap:wrap;justify-content:space-between;gap:6px}
@media(max-width:860px){.g0-grid,.g0-grid2{grid-template-columns:minmax(0,1fr)}}
@media(max-width:480px){.g0-wrap{padding:10px}.g0-tiles{grid-template-columns:minmax(0,1fr)}.g0-tile .v{font-size:19px}}
</style>"""

def _fmt_px(v):
    if v is None: return "—"
    return f"{v:,.0f}" if abs(v - round(v)) < 0.05 else f"{v:,.2f}"

def _fmt_pts(v):
    if v is None: return "—", ""
    if abs(v) < 0.05: return "spot", ""
    s = f"+{v:.1f}" if v > 0 else f"−{abs(v):.1f}"
    return s, ("up" if v > 0 else "dn")

def _fmt_usd_short(v):
    a = abs(v)
    s = "-" if v < 0 else ("+" if v > 0 else "")
    if a >= 1e9: return s + "$" + f"{a/1e9:.1f}B"
    if a >= 1e6: return s + "$" + f"{a/1e6:.0f}M"
    if a >= 1e3: return s + "$" + f"{a/1e3:.0f}K"
    return "$0"

def _render_bars_svg(d):
    strikes = d.get("strikes") or []
    if not strikes: return '<div class="st">awaiting update</div>'
    spot = float(d["spot"])
    lv = d.get("levels") or {}
    rows = sorted(strikes, key=lambda r: -float(r["k"]))
    if len(rows) > 31:
        near = sorted(strikes, key=lambda r: abs(float(r["k"]) - spot))[:31]
        rows = sorted(near, key=lambda r: -float(r["k"]))
    max_v = max([max(abs(r["call"]), abs(r["put"])) for r in rows] + [1e6])
    step = 1e9 if max_v > 6e8 else 5e8 if max_v > 2.5e8 else 2.5e8 if max_v > 1e8 else 1e8
    lim = math.ceil(max_v / step) * step
    W, row_h = 560, 12
    pad_l, pad_r, pad_t, pad_b = 58, 36, 18, 26
    plot_h = len(rows) * row_h
    H = pad_t + plot_h + pad_b
    plot_w = W - pad_l - pad_r
    mid_x = pad_l + plot_w / 2.0
    half_w = plot_w / 2.0
    def x_of(v): return mid_x + max(-1.0, min(1.0, v / lim)) * half_w
    parts = [f'<svg class="g0-svg" viewBox="0 0 {W} {H}" role="img" aria-label="SPX 0DTE GEX by strike">']
    for frac in (-1.0, -0.5, 0.0, 0.5, 1.0):
        gx = mid_x + frac * half_w
        stroke = "#444" if frac == 0 else "#1c1c1c"
        sw = "1.2" if frac == 0 else "1"
        parts.append(f'<line x1="{gx:.1f}" y1="{pad_t}" x2="{gx:.1f}" y2="{pad_t+plot_h}" stroke="{stroke}" stroke-width="{sw}"/>')
        lbl = _fmt_usd_short(frac * lim) if frac != 0 else "$0"
        parts.append(f'<text x="{gx:.1f}" y="{H-7}" fill="#857d6a" font-size="9.5" text-anchor="middle" font-family="IBM Plex Mono,monospace">{E(lbl)}</text>')
    ks = [float(r["k"]) for r in rows]
    for i, r in enumerate(rows):
        y = pad_t + i * row_h
        cy = y + row_h / 2.0
        k = float(r["k"])
        if i % 3 == 0 or i == len(rows) - 1:
            parts.append(f'<text x="{pad_l-6}" y="{cy+3:.1f}" fill="#857d6a" font-size="9" text-anchor="end" font-family="IBM Plex Mono,monospace">{k:,.0f}</text>')
        if r["call"] > 0:
            x2 = x_of(r["call"])
            parts.append(f'<rect x="{mid_x:.1f}" y="{y+1.5:.1f}" width="{max(1.0, x2-mid_x):.1f}" height="{row_h-3:.1f}" fill="#3ddc5c" fill-opacity="0.82" rx="1"/>')
        if r["put"] < 0:
            x1 = x_of(r["put"])
            parts.append(f'<rect x="{x1:.1f}" y="{y+1.5:.1f}" width="{max(1.0, mid_x-x1):.1f}" height="{row_h-3:.1f}" fill="#ff4d4d" fill-opacity="0.82" rx="1"/>')
    def y_for_px(px):
        if not ks or px > ks[0] + 25 or px < ks[-1] - 25: return None
        for i in range(len(ks) - 1):
            if ks[i] >= px >= ks[i + 1]:
                frac = (ks[i] - px) / max(1e-6, ks[i] - ks[i + 1])
                return pad_t + (i + frac + 0.5) * row_h
        return pad_t + (0.5 if px >= ks[0] else len(ks) - 0.5) * row_h
    refs = [
        ("Call wall", (lv.get("call_wall") or {}).get("strike"), "#3ddc5c"),
        ("0DTE switch", (lv.get("switch_0dte") or {}).get("strike"), "#22c7e8"),
        ("SPX", spot, "#ffb000"),
        ("Put wall", (lv.get("put_wall") or {}).get("strike"), "#ff4d4d"),
    ]
    for name, px, col in refs:
        if px is None: continue
        ry = y_for_px(float(px))
        if ry is None: continue
        dash = "" if name == "SPX" else ' stroke-dasharray="4 3"'
        parts.append(f'<line x1="{pad_l}" y1="{ry:.1f}" x2="{W-pad_r}" y2="{ry:.1f}" stroke="{col}" stroke-width="1.2"{dash}/>')
        parts.append(f'<rect x="{W-pad_r-96}" y="{ry-7:.1f}" width="94" height="13" rx="2" fill="#080808" fill-opacity="0.92" stroke="{col}" stroke-width="0.7"/>')
        parts.append(f'<text x="{W-pad_r-49}" y="{ry+2.5:.1f}" fill="{col}" font-size="8.5" font-weight="700" text-anchor="middle" font-family="IBM Plex Mono,monospace">{E(name)} {float(px):,.0f}</text>')
    parts.append(f'<text x="{pad_l+4}" y="11" fill="#ff4d4d" font-size="9" font-weight="700" font-family="IBM Plex Mono,monospace">◀ PUT GEX</text>')
    parts.append(f'<text x="{W-pad_r-4}" y="11" fill="#3ddc5c" font-size="9" font-weight="700" text-anchor="end" font-family="IBM Plex Mono,monospace">CALL GEX ▶</text>')
    parts.append("</svg>")
    return "".join(parts)

def _render_gauge_svg(d):
    spot = float(d["spot"])
    lv = d.get("levels") or {}
    pts = []
    for key, lab, col in (("put_2nd","P2","#ff4d4d"),("put_wall","PW","#ff6b4d"),("switch_0dte","SW","#22c7e8"),("call_2nd","C2","#9be86a"),("call_wall","CW","#3ddc5c")):
        v = (lv.get(key) or {}).get("strike")
        if v is not None: pts.append((float(v), lab, col))
    lo = min([p[0] for p in pts] + [spot - 30])
    hi = max([p[0] for p in pts] + [spot + 30])
    pad = max(10.0, (hi - lo) * 0.12)
    lo -= pad; hi += pad
    W, H = 360, 215
    cx, cy, r = 180.0, 168.0, 118.0
    def ang(px):
        t = max(0.0, min(1.0, (px - lo) / max(1e-6, hi - lo)))
        return math.pi * (1.0 - t)
    def xy(a, rad): return cx + rad * math.cos(a), cy - rad * math.sin(a)
    parts = [
        f'<svg class="g0-svg" id="g0-gauge-svg" viewBox="0 0 {W} {H}" data-lo="{lo:.2f}" data-hi="{hi:.2f}" role="img" aria-label="SPX 0DTE regime gauge">',
        '<defs><linearGradient id="g0-arc-grad" x1="0%" y1="0%" x2="100%" y2="0%"><stop offset="0%" stop-color="#ff4d4d"/><stop offset="45%" stop-color="#ffb000"/><stop offset="100%" stop-color="#3ddc5c"/></linearGradient></defs>',
        f'<path d="M {cx-r:.1f} {cy:.1f} A {r:.1f} {r:.1f} 0 0 1 {cx+r:.1f} {cy:.1f}" fill="none" stroke="#1b1b1b" stroke-width="18" stroke-linecap="round"/>',
        f'<path d="M {cx-r:.1f} {cy:.1f} A {r:.1f} {r:.1f} 0 0 1 {cx+r:.1f} {cy:.1f}" fill="none" stroke="url(#g0-arc-grad)" stroke-width="12" stroke-linecap="round" opacity="0.9"/>',
    ]
    for px, lab, col in pts:
        a = ang(px)
        x1, y1 = xy(a, r - 9); x2, y2 = xy(a, r + 9); lx, ly = xy(a, r + 23)
        parts.append(f'<line x1="{x1:.1f}" y1="{y1:.1f}" x2="{x2:.1f}" y2="{y2:.1f}" stroke="{col}" stroke-width="2"/>')
        parts.append(f'<text x="{lx:.1f}" y="{ly:.1f}" fill="{col}" font-size="9" font-weight="700" text-anchor="middle" font-family="IBM Plex Mono,monospace">{E(lab)}</text>')
        parts.append(f'<text x="{lx:.1f}" y="{ly+10:.1f}" fill="#857d6a" font-size="8" text-anchor="middle" font-family="IBM Plex Mono,monospace">{px:,.0f}</text>')
    sa = ang(spot); nx, ny = xy(sa, r - 18)
    parts.append(f'<line id="g0-needle" x1="{cx:.1f}" y1="{cy:.1f}" x2="{nx:.1f}" y2="{ny:.1f}" stroke="#ffb000" stroke-width="3" stroke-linecap="round"/>')
    parts.append(f'<circle cx="{cx:.1f}" cy="{cy:.1f}" r="6" fill="#ffb000" stroke="#000" stroke-width="2"/>')
    parts.append(f'<text id="g0-gauge-spot" x="{cx:.1f}" y="{cy+26:.1f}" fill="#e6e0cc" font-size="14" font-weight="700" text-anchor="middle" font-family="IBM Plex Mono,monospace">SPX {spot:,.2f}</text>')
    parts.append(f'<text x="{cx:.1f}" y="{cy+40:.1f}" fill="#857d6a" font-size="9.5" text-anchor="middle" font-family="IBM Plex Mono,monospace">{E(d.get("regime",""))} GAMMA · {E(d.get("net_gex_fmt",""))}</text>')
    parts.append("</svg>")
    return "".join(parts)

def _render_curve_svg(d):
    curve = d.get("curve") or []
    if len(curve) < 2: return '<div class="st">awaiting update</div>'
    spot = float(d["spot"]); lv = d.get("levels") or {}
    xs = [float(p["x"]) for p in curve]; ys = [float(p["y"]) for p in curve]
    x_min, x_max = min(xs), max(xs)
    y_abs = max([abs(y) for y in ys] + [1e6])
    y_min, y_max = -y_abs * 1.12, y_abs * 1.12
    W, H = 460, 215; pad_l, pad_r, pad_t, pad_b = 54, 14, 16, 28
    pw, ph = W - pad_l - pad_r, H - pad_t - pad_b
    def sx(x): return pad_l + ((x - x_min) / max(1e-6, x_max - x_min)) * pw
    def sy(y): return pad_t + (1.0 - (y - y_min) / max(1e-6, y_max - y_min)) * ph
    y0 = sy(0.0)
    pts_str = " ".join(f"{sx(x):.1f},{sy(y):.1f}" for x, y in zip(xs, ys))
    area_str = f"{sx(xs[0]):.1f},{y0:.1f} " + pts_str + f" {sx(xs[-1]):.1f},{y0:.1f}"
    spot_y = ys[len(ys) // 2]
    for i in range(len(xs) - 1):
        if xs[i] <= spot <= xs[i + 1]:
            t = (spot - xs[i]) / max(1e-6, xs[i + 1] - xs[i])
            spot_y = ys[i] + t * (ys[i + 1] - ys[i]); break
    parts = [
        f'<svg class="g0-svg" viewBox="0 0 {W} {H}" role="img" aria-label="0DTE net GEX by price curve">',
        '<defs>'
        f'<clipPath id="g0-pos-clip"><rect x="{pad_l}" y="{pad_t}" width="{pw}" height="{max(0, y0-pad_t):.1f}"/></clipPath>'
        f'<clipPath id="g0-neg-clip"><rect x="{pad_l}" y="{y0:.1f}" width="{pw}" height="{max(0, pad_t+ph-y0):.1f}"/></clipPath>'
        '</defs>',
    ]
    for frac in (-1.0, -0.5, 0.0, 0.5, 1.0):
        yv = frac * y_abs; gy = sy(yv)
        st = "#4a4a4a" if frac == 0 else "#1c1c1c"; sw = "1.2" if frac == 0 else "1"
        parts.append(f'<line x1="{pad_l}" y1="{gy:.1f}" x2="{W-pad_r}" y2="{gy:.1f}" stroke="{st}" stroke-width="{sw}"/>')
        lbl = _fmt_usd_short(yv) if frac != 0 else "$0"
        parts.append(f'<text x="{pad_l-6}" y="{gy+3:.1f}" fill="#857d6a" font-size="8.5" text-anchor="end" font-family="IBM Plex Mono,monospace">{E(lbl)}</text>')
    for i in range(5):
        xv = x_min + i * (x_max - x_min) / 4.0; gx = sx(xv)
        parts.append(f'<text x="{gx:.1f}" y="{H-8}" fill="#857d6a" font-size="9" text-anchor="middle" font-family="IBM Plex Mono,monospace">{xv:,.0f}</text>')
    parts.append(f'<polygon points="{area_str}" fill="#3ddc5c" fill-opacity="0.18" clip-path="url(#g0-pos-clip)"/>')
    parts.append(f'<polygon points="{area_str}" fill="#ff4d4d" fill-opacity="0.18" clip-path="url(#g0-neg-clip)"/>')
    parts.append(f'<polyline points="{pts_str}" fill="none" stroke="#e6e0cc" stroke-width="1.8" stroke-linejoin="round"/>')
    for lab, px, col in (("PW",(lv.get("put_wall") or {}).get("strike"),"#ff4d4d"),("SW",(lv.get("switch_0dte") or {}).get("strike"),"#22c7e8"),("CW",(lv.get("call_wall") or {}).get("strike"),"#3ddc5c")):
        if px is None: continue
        gx = sx(float(px))
        if pad_l <= gx <= W - pad_r:
            parts.append(f'<line x1="{gx:.1f}" y1="{pad_t}" x2="{gx:.1f}" y2="{pad_t+ph}" stroke="{col}" stroke-width="1.1" stroke-dasharray="3 3"/>')
            parts.append(f'<text x="{gx:.1f}" y="{pad_t+9}" fill="{col}" font-size="8.5" font-weight="700" text-anchor="middle" font-family="IBM Plex Mono,monospace">{E(lab)}</text>')
    spx_x, spx_y = sx(spot), sy(spot_y)
    parts.append(f'<line x1="{spx_x:.1f}" y1="{pad_t}" x2="{spx_x:.1f}" y2="{pad_t+ph}" stroke="#ffb000" stroke-width="1" stroke-opacity="0.6"/>')
    parts.append(f'<circle cx="{spx_x:.1f}" cy="{spx_y:.1f}" r="5" fill="#ffb000" stroke="#000" stroke-width="1.5"/>')
    parts.append("</svg>")
    return "".join(parts)

def render_0dte_panel(path=None):
    p = Path(path or DATA_PATH)
    if not p.exists(): return ""
    try: d = json.loads(p.read_text(encoding="utf-8"))
    except Exception: return ""
    if not isinstance(d, dict) or not d.get("spot"): return ""
    spot = float(d["spot"]); lv = d.get("levels") or {}
    net_gex = float(d.get("net_gex") or 0.0)
    net_cls = "pos" if net_gex >= 0 else "neg"
    as_of_hm = d.get("as_of_hm") or d.get("as_of_pt") or ""
    stale_cls = " muted" if d.get("stale") else ""
    try:
        from datetime import datetime, timezone
        ts = datetime.fromisoformat(str(d.get("as_of_utc") or "").replace("Z", "+00:00"))
        if (datetime.now(timezone.utc) - ts).total_seconds() > 20 * 60:
            stale_cls = " muted"
    except Exception:
        stale_cls = " muted"
    chip_items = []
    def add_chip(key, label, col, is_spot=False):
        if is_spot:
            chip_items.append((spot, "spot", label, col, spot, 0.0, False)); return
        item = lv.get(key)
        if item and item.get("strike") is not None:
            chip_items.append((float(item["strike"]), key, label, col, float(item["strike"]), float(item["pts"]), bool(item.get("soft"))))
    add_chip("call_wall", "Call wall", "#3ddc5c")
    add_chip("call_2nd", "Call 2nd", "#7fe08e")
    add_chip("spot", "SPX spot", "#ffb000", is_spot=True)
    add_chip("put_wall", "Put wall", "#ff4d4d")
    add_chip("switch_0dte", "Switch 0DTE", "#22c7e8")
    add_chip("switch_all", "Switch all exp", "#a06ae0")
    add_chip("put_2nd", "Put 2nd", "#ff8066")
    chip_items.sort(key=lambda x: -x[0])
    chips_html = []
    for _, key, label, col, px, pts, soft in chip_items:
        pt_s, pt_c = _fmt_pts(pts)
        soft_tag = '<span class="soft">SOFT</span>' if soft else ""
        cls = "g0-chip spot" if key == "spot" else "g0-chip"
        chips_html.append(
            f'<div class="{cls}" data-k="{key}" data-px="{px:.2f}" style="--c:{col}">'
            f'<span class="nm">{E(label)}{soft_tag}</span>'
            f'<span class="px">{_fmt_px(px)}</span>'
            f'<span class="pt {pt_c}">{E(pt_s)}</span></div>'
        )
    payload = json.dumps({"spot": spot, "as_of_utc": d.get("as_of_utc") or "", "stale": bool(d.get("stale")), "spx_basis": d.get("spx_basis")}, ensure_ascii=False).replace("</", "<\\/")
    js = (
        '<script>(()=>{const cfg=' + payload + ';'
        'const asofEl=document.getElementById("g0-asof");'
        'try{const now=new Date(),pt=new Intl.DateTimeFormat("en-US",{timeZone:"America/Los_Angeles",weekday:"short",hour:"2-digit",minute:"2-digit",hour12:false}).formatToParts(now);'
        'const wd=(pt.find(x=>x.type==="weekday")||{}).value||"",hh=+(pt.find(x=>x.type==="hour")||{}).value||0,mm=+(pt.find(x=>x.type==="minute")||{}).value||0;'
        'const mins=hh*60+mm,inRth=!["Sat","Sun"].includes(wd)&&mins>=390&&mins<=785,ts=cfg.as_of_utc?Date.parse(cfg.as_of_utc):0;'
        'if(asofEl&&(cfg.stale||!ts||(Date.now()-ts)>20*60*1000))asofEl.classList.add("muted");}catch(e){}'
        'const RT=window.AttacheFuturesRT;'
        'if(RT&&typeof RT.subscribe==="function"){RT.subscribe(snap=>{'
        'const q=snap&&(snap.spx||snap.SPX);if(!q||!q.fresh||typeof q.p!=="number"||!isFinite(q.p))return;'
        'const sp=q.p,sv=document.getElementById("g0-spot-val"),gs=document.getElementById("g0-gauge-spot");'
        'if(sv)sv.textContent=sp.toLocaleString("en-US",{minimumFractionDigits:2,maximumFractionDigits:2});'
        'if(gs)gs.textContent="SPX "+sp.toLocaleString("en-US",{minimumFractionDigits:2,maximumFractionDigits:2});'
        'const gsvg=document.getElementById("g0-gauge-svg"),ndl=document.getElementById("g0-needle");'
        'if(gsvg&&ndl){const lo=+gsvg.dataset.lo,hi=+gsvg.dataset.hi,t=Math.max(0,Math.min(1,(sp-lo)/Math.max(1e-6,hi-lo)));'
        'const a=Math.PI*(1-t),nx=180+100*Math.cos(a),ny=168-100*Math.sin(a);ndl.setAttribute("x2",nx.toFixed(1));ndl.setAttribute("y2",ny.toFixed(1));}'
        'document.querySelectorAll("#g0dte .g0-chip").forEach(el=>{'
        'const k=el.dataset.k,px=+el.dataset.px,ptEl=el.querySelector(".pt");'
        'if(k==="spot"){const pxEl=el.querySelector(".px");if(pxEl)pxEl.textContent=sp.toLocaleString("en-US",{minimumFractionDigits:2,maximumFractionDigits:2});return;}'
        'if(!ptEl||!isFinite(px))return;const diff=px-sp;'
        'ptEl.textContent=Math.abs(diff)<0.05?"spot":(diff>0?"+"+diff.toFixed(1):"\u2212"+Math.abs(diff).toFixed(1));'
        'ptEl.className="pt "+(diff>0?"up":diff<0?"dn":"");});});}'
        '})()</script>'
    )
    return (
        f'{PANEL_CSS}<section class="g0-wrap" id="g0dte">'
        f'<div class="g0-hd"><div class="g0-title"><h2>SPX 0DTE FIRST LOOK</h2><span class="g0-pill">{E(d.get("expiry_label",""))}</span></div>'
        f'<span class="g0-asof{stale_cls}" id="g0-asof">as of {E(as_of_hm)}</span></div>'
        f'<div class="g0-tiles">'
        f'<div class="g0-tile"><div class="k">SPX Price</div><div class="v" id="g0-spot-val">{spot:,.2f}</div><div class="s">{E(d.get("chg",""))}</div></div>'
        f'<div class="g0-tile"><div class="k">0DTE Net GEX / 1%</div><div class="v {net_cls}">{E(d.get("net_gex_fmt",""))}</div><div class="s">{E(d.get("regime",""))} GAMMA · {E(d.get("expiry",""))}</div></div>'
        f'</div>'
        f'<div class="g0-grid">'
        f'<div class="g0-card"><h3>Key Levels <small>pts vs spot</small></h3><div class="g0-chips">{"".join(chips_html)}</div></div>'
        f'<div class="g0-card"><h3>0DTE GEX by Strike <small>calls right · puts left</small></h3>{_render_bars_svg(d)}</div>'
        f'</div>'
        f'<div class="g0-grid2">'
        f'<div class="g0-card"><h3>Spot vs 0DTE Walls <small>put 2nd → call wall</small></h3>{_render_gauge_svg(d)}</div>'
        f'<div class="g0-card"><h3>0DTE Net GEX by Price <small>±4% spot · $ per 1% move</small></h3>{_render_curve_svg(d)}</div>'
        f'</div>'
        f'<div class="g0-foot"><span>Open interest updates once daily overnight; walls shift with spot and gamma.</span><span>Expiry: {E(d.get("expiry",""))}</span></div>'
        f'</section>{js}'
    )
