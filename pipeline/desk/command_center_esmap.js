/* ES MAP level table: fill the panel height with rows, "more" at the very bottom (phone: 8 rows, "more" under them). */
(()=>{
const card=document.querySelector('.esr-card');if(!card)return;
const wrap=card.querySelector('.esr'),tb=card.querySelector('.esr-t'),btn=card.querySelector('.esr-more');
const rows=[...tb.tBodies[0].rows];let open=false,lastKey='';
const phone=()=>window.matchMedia('(max-width:900px)').matches;
const lab=n=>open?'less ▲':'more ▼ ('+n+' rows)';
function fit(){
  const ph=phone();
  card.classList.toggle('esr-ph',ph);wrap.classList.remove('esr-fill','esr-scroll');
  rows.forEach(r=>r.classList.remove('esr-h'));
  if(open){if(!ph)wrap.classList.add('esr-scroll');btn.hidden=false;btn.textContent=lab(0);return}
  let shown=rows.length;
  if(ph){shown=Math.min(8,rows.length)}
  else{
    rows.forEach(r=>r.classList.add('esr-h'));shown=0;
    for(let i=0;i<rows.length&&i<2000;i++){
      rows[i].classList.remove('esr-h');
      if(tb.getBoundingClientRect().height>wrap.clientHeight+0.5){rows[i].classList.add('esr-h');break}
      shown=i+1;
    }
    shown=Math.max(shown,1);
    rows.forEach((r,i)=>r.classList.toggle('esr-h',i>=shown));
    wrap.classList.add('esr-fill');
  }
  rows.forEach((r,i)=>r.classList.toggle('esr-h',i>=shown));
  const left=rows.length-shown;
  btn.hidden=left<=0;btn.textContent=lab(left);
}
btn.onclick=()=>{open=!open;fit()};
const key=()=>Math.round(card.getBoundingClientRect().width)+'|'+card.getBoundingClientRect().height+'|'+phone();
let raf=0;const again=()=>{cancelAnimationFrame(raf);raf=requestAnimationFrame(()=>{const k=key();if(k!==lastKey){lastKey=k;fit();lastKey=key()}})};
fit();lastKey=key();
if(window.ResizeObserver)new ResizeObserver(again).observe(card);
window.addEventListener('resize',again);window.addEventListener('load',again);
if(document.fonts&&document.fonts.ready)document.fonts.ready.then(()=>{lastKey='';again()});
})();
/* ES MAP chart: today's ES as a navy area chart, every mapped level at its true price with a right-margin tag, same look as the Terminal ES chart. */
/* One renderer for every map: attacheMap(box, data, key element, minor toggle, symbol). The ES MAP section and each PLANS tab
   chart call it with their own data; returns {sync} so a chart shown later picks up the remembered minor-levels choice. */
window.attacheMap=function(box,ES,keyEl,tg,SYM){
if(!box||!ES)return null;SYM=SYM||'ES';
const cv=box.querySelector('canvas'),bUp=box.querySelector('.esc-up'),bDn=box.querySelector('.esc-dn');
const COL={PIVOT:'#ff9f1a',FLIP:'#36c8e8','CALL W':'#21d158','PUT W':'#ff4a4a',MAGNET:'#e0b84a',DP:'#b07cff','EM HI':'#9a9a9a','EM LO':'#9a9a9a','WK HI':'#7d8799','WK LO':'#7d8799',HOD:'#e6e0cc',LOD:'#e6e0cc'};
const PRI=['PIVOT','PLAN','FLIP','CALL W','PUT W','MAGNET','DP','EM HI','EM LO','WK HI','WK LO','HOD','LOD'];
/* majors first: plan levels flagged minor (m:0) draw only when "Show minor levels" is on; the choice is remembered */
const MK='attache.minorLevels',MG=ES.mg||2;
let showMin=false;try{showMin=localStorage.getItem(MK)==='1'}catch(e){}
if(tg){if(ES.lv.some(l=>l.m===0)){tg.checked=showMin}else tg.closest('label').hidden=true}
const colOf=(t,p)=>t==='PLAN'?(p>ES.px?'#ff6b6b':'#4fd67a'):(COL[t]||'#c9d3e6');
const num=(v,d)=>v.toLocaleString('en-US',{minimumFractionDigits:d==null?(v%1?2:0):d,maximumFractionDigits:d==null?2:d});
const hlab=m=>{const h=Math.floor((m%1440)/60);return (h%12||12)+(h<12?'a':'p')};
const tlab=m=>{m=m%1440;const h=Math.floor(m/60),mm=m%60;return (h%12||12)+':'+String(mm).padStart(2,'0')+(h<12?' AM':' PM')};
const niceStep=r=>{if(!(r>0)||!isFinite(r))return 0;const p=Math.pow(10,Math.floor(Math.log10(r))),f=r/p;return (f<1.5?1:f<3?2:f<7?5:10)*p};
/* merge levels within 2 points into one tag: names joined, the tag sits on the highest-priority member's own price */
function groups(){
  const L=ES.lv.filter(l=>showMin||l.m!==0).sort((a,b)=>b.p-a.p),out=[];
  L.forEach(l=>{const g=out[out.length-1];if(g&&g.anchor-l.p<=MG&&!l.pin&&!g.m.some(x=>x.pin))g.m.push(l);else out.push({anchor:l.p,m:[l]})});
  out.forEach(g=>{
    g.m.sort((a,b)=>PRI.indexOf(a.t)-PRI.indexOf(b.t));
    g.names=[];g.m.forEach(l=>{if(!g.names.includes(l.t))g.names.push(l.t)});
    g.p=g.m[0].p;g.c=colOf(g.m[0].t,g.m[0].p);
    g.note=g.m.map(l=>num(l.p)+' '+l.t+': '+l.n).join('\n');
  });
  return out;
}
let G=groups();
let drawnMin=null;
function paint(){
  const r=cv.getBoundingClientRect(),dpr=window.devicePixelRatio||1;
  /* hidden panel (another PLANS tab is open): nothing to draw; painting a 0-height canvas made the tag cap negative and the drop loop never ended */
  if(r.width<2||r.height<2)return;
  drawnMin=showMin;
  cv.width=Math.round(r.width*dpr);cv.height=Math.round(r.height*dpr);
  const c=cv.getContext('2d');c.setTransform(dpr,0,0,dpr,0,0);
  const W=r.width,H=r.height,narrow=W<520,font=getComputedStyle(document.body).fontFamily;
  const AX=narrow?52:60,GUT=narrow?88:128,PL=4,PT2=narrow?4:6,PB=20;
  const pw=W-AX-PL,bw=pw-GUT,ph=H-PT2-PB,B=ES.bars,n=B.length,IB=ES.indBars||[],ni=IB.length;
  const maxBarIdx=Math.max(ES.nb,n,ni?IB[ni-1][0]+6:0);
  c.fillStyle='#000';c.fillRect(0,0,W,H);
  /* default zoom: the daily expected range plus the day's range around price */
  const px=ES.px;let lo=px,hi=px;const add=v=>{if(v==null)return;lo=Math.min(lo,v);hi=Math.max(hi,v)};
  if(ES.em){add(ES.em[0]);add(ES.em[1])}
  if(ES.day){add(ES.day[0]);add(ES.day[1])}
  B.forEach(b=>{add(b[1]);add(b[2])});
  IB.forEach(b=>{add(b[1]);add(b[2])});
  if(hi-lo<px*0.004){lo-=px*0.004;hi+=px*0.004}
  const pad=(hi-lo)*0.07;lo-=pad;hi+=pad;
  const above=G.filter(g=>g.p>hi),below=G.filter(g=>g.p<lo);
  if(expUp.v&&above.length)hi=above[0].p+(hi-lo)*0.04;
  if(expDn.v&&below.length)lo=below[below.length-1].p-(hi-lo)*0.04;
  const vis=G.filter(g=>g.p>=lo&&g.p<=hi);
  const Y=v=>PT2+(hi-v)/(hi-lo)*ph;
  const X=i=>PL+(i+0.5)/maxBarIdx*bw;
  /* edge tags for levels outside the zoom */
  const bx=PL+bw+6,bwid=GUT-8;
  const edge=(b,cnt,exp,sym,top)=>{if(!cnt){b.hidden=true;return}b.hidden=false;b.textContent=exp?sym+' hide '+cnt:sym+' '+cnt+' more';b.style.left=bx+'px';b.style.width=bwid+'px';b.style[top?'top':'bottom']=(top?PT2:PB)+'px';b.style[top?'bottom':'top']='auto'};
  edge(bUp,above.length,expUp.v,'▲',true);edge(bDn,below.length,expDn.v,'▼',false);
  /* grid + right axis */
  c.font='10px '+font;c.textBaseline='middle';c.setLineDash([1,3]);
  const step=niceStep((hi-lo)/6);
  /* hard limits on every geometry-driven loop: a zero, NaN or vanishing step can never spin */
  if(step>0&&isFinite(step))for(let v=Math.ceil(lo/step)*step,_it=0;v<=hi&&_it<200;v+=step,_it++){const y=Y(v);c.strokeStyle='#1c2230';c.beginPath();c.moveTo(PL,y);c.lineTo(PL+pw,y);c.stroke();c.fillStyle='#7d8799';c.fillText(num(v,step<1?2:0),PL+pw+5,y)}
  c.setLineDash([]);
  /* hour grid + labels (PT) */
  c.textBaseline='alphabetic';c.fillStyle='#7d8799';let lastX=-99;
  for(let i=0,iN=Math.min(maxBarIdx|0,5000);i<iN;i++){const m=ES.t0+i;if(m%60===0){const x=X(i);if(x-lastX>(narrow?26:34)){c.fillText(hlab(m),Math.max(PL,x-6),H-6);lastX=x}c.strokeStyle='#12161f';c.beginPath();c.moveTo(x,PT2);c.lineTo(x,PT2+ph);c.stroke()}}
  /* daily expected range band */
  if(ES.em){const y1=Math.max(PT2,Y(ES.em[1])),y2=Math.min(PT2+ph,Y(ES.em[0]));if(y2>y1){c.fillStyle='rgba(120,160,230,.09)';c.fillRect(PL,y1,bw,y2-y1)}}
  /* faint level lines at true price */
  vis.forEach(g=>g.m.forEach(l=>{const y=Y(l.p);c.strokeStyle=colOf(l.t,l.p);c.globalAlpha=.3;c.lineWidth=(l.t==='PIVOT'||l.t==='PLAN')?1.2:1;c.beginPath();c.moveTo(PL,y);c.lineTo(PL+bw,y);c.stroke()}));
  c.globalAlpha=1;c.lineWidth=1;
  /* area + line */
  if(n){
    const gr=c.createLinearGradient(0,PT2,0,PT2+ph);gr.addColorStop(0,'rgba(38,78,170,.62)');gr.addColorStop(0.6,'rgba(18,38,96,.38)');gr.addColorStop(1,'rgba(6,12,36,.12)');
    c.save();c.beginPath();c.rect(PL,PT2,bw,ph);c.clip();
    c.beginPath();B.forEach((b,i)=>{const x=X(b[0]),y=Y(b[3]);i?c.lineTo(x,y):c.moveTo(x,y)});c.lineTo(X(B[n-1][0]),PT2+ph);c.lineTo(X(B[0][0]),PT2+ph);c.closePath();c.fillStyle=gr;c.fill();
    c.beginPath();B.forEach((b,i)=>{const x=X(b[0]),y=Y(b[3]);i?c.lineTo(x,y):c.moveTo(x,y)});c.strokeStyle='#dfe8ff';c.lineWidth=1.3;c.stroke();c.lineWidth=1;c.restore();
  }else if(ES.flat){c.strokeStyle='#dfe8ff';c.lineWidth=1.3;c.beginPath();c.moveTo(PL,Y(px));c.lineTo(PL+bw,Y(px));c.stroke();c.lineWidth=1}
  /* post-RTH INDICATIVE continuous dashed segment beyond 12:59 PM PT (keeps RTH H/L/Avg untouched) */
  if(ni){
    const xSplit=X(n?B[n-1][0]:389);
    c.save();c.beginPath();c.rect(PL,PT2,bw,ph);c.clip();
    c.fillStyle='rgba(255,176,0,0.055)';c.fillRect(xSplit,PT2,Math.max(0,PL+bw-xSplit),ph);
    c.setLineDash([3,3]);c.strokeStyle='rgba(255,176,0,0.38)';c.beginPath();c.moveTo(xSplit,PT2);c.lineTo(xSplit,PT2+ph);c.stroke();
    c.beginPath();
    if(n){c.moveTo(X(B[n-1][0]),Y(B[n-1][3]));IB.forEach(b=>c.lineTo(X(b[0]),Y(b[3])))}
    else{IB.forEach((b,i)=>{const x=X(b[0]),y=Y(b[3]);i?c.lineTo(x,y):c.moveTo(x,y)})}
    c.strokeStyle='#ffb000';c.lineWidth=1.5;c.setLineDash([4,3]);c.stroke();
    c.setLineDash([]);c.lineWidth=1;c.restore();
  }
  /* last price: dotted guide + white/amber tag in the axis column */
  const yl=Y(px);
  const lastXPos=ni?X(IB[ni-1][0]):(n?X(B[n-1][0]):PL);
  c.strokeStyle=(LV&&LV.ind)?'#ffb000':'#5a6272';c.setLineDash([2,3]);c.beginPath();c.moveTo(lastXPos+3,yl);c.lineTo(PL+pw,yl);c.stroke();c.setLineDash([]);
  /* level tags: de-collided in the right margin with leader ticks */
  const gtop=PT2+(above.length?(narrow?23:22):6),gbot=PT2+ph-(below.length?(narrow?23:22):4);
  let gl=vis.map(g=>({g,y0:Y(g.p),y:Y(g.p)})).sort((a,b)=>a.y-b.y);
  let GH=narrow?9.6:12.5;
  /* crowded zoom: tighten the tag spacing first, then drop the least important tags (their lines stay) */
  if(gl.length>1&&(gl.length-1)*GH>gbot-gtop)GH=Math.max(narrow?8.6:10,(gbot-gtop)/(gl.length-1));
  const cap=Math.floor((gbot-gtop)/GH)+1;
  for(let _it=0;gl.length>Math.max(cap,0)&&gl.length>0&&_it<2000;_it++){let k=0,w=-1;gl.forEach((o,i)=>{const q=PRI.indexOf(o.g.names[0]);if(q>=w){w=q;k=i}});gl.splice(k,1)}
  for(let k=0;k<3;k++){
    for(let i=0;i<gl.length;i++){const mn=i?gl[i-1].y+GH:gtop;if(gl[i].y<mn)gl[i].y=mn}
    for(let i=gl.length-1;i>=0;i--){const mx=i<gl.length-1?gl[i+1].y-GH:gbot;if(gl[i].y>mx)gl[i].y=mx}
  }
  const gx0=PL+bw+3,tx=gx0+7;c.font=(narrow?'8px ':'9.5px ')+font;c.textBaseline='middle';
  HIT.length=0;
  gl.forEach(({g,y0,y})=>{
    let nm=g.names.slice(),t=nm.join('·')+' '+num(g.p);
    for(let _it=0;nm.length>1&&c.measureText(t).width>GUT-12&&_it<50;_it++){nm.pop();t=nm.join('·')+'+'+(g.names.length-nm.length)+' '+num(g.p)}
    c.strokeStyle=g.c;c.globalAlpha=.75;c.beginPath();c.moveTo(gx0-3,y0);c.lineTo(gx0+2,y0);c.lineTo(tx-1,y);c.stroke();c.globalAlpha=1;
    c.fillStyle='#000';c.fillRect(tx-1,y-(narrow?5:6),GUT-9,narrow?10:12);c.fillStyle=g.c;c.fillText(t,tx,y);
    HIT.push({y,x0:tx-1,x1:tx+GUT-9,note:g.note});
  });
  /* axis tag for the last price (white, or amber for post-RTH INDICATIVE) */
  c.font=(narrow?'9.5px ':'10px ')+font;c.fillStyle=(LV&&LV.ind)?'#ffb000':'#f2f2f2';c.fillRect(PL+pw+1,yl-6.5,AX-2,13);
  /* live tick flash: green on an up tick, red on a down tick, fading out over ~0.5 s */
  const mapRT=window.AttacheFuturesRT&&SYM==='ES'&&LV?window.AttacheFuturesRT.get('ES'):null;
  const mapControlled=!!(window.AttacheFuturesRT&&SYM==='ES'&&LV);
  const mapLive=!!(mapControlled&&LV.on&&LV.rt&&!LV.ind&&mapRT&&mapRT.fresh);
  const fa=LV&&(!mapControlled||mapLive)?flashA():0;if(fa>0){c.fillStyle=LV.flash.dir>0?'rgba(61,220,92,'+(0.6*fa).toFixed(3)+')':'rgba(255,77,77,'+(0.6*fa).toFixed(3)+')';c.fillRect(PL+pw+1,yl-6.5,AX-2,13)}
  c.fillStyle='#000';c.fillText(num(px,2),PL+pw+(narrow?2:4),yl);
  if(LV){box.dataset.esmapPx=String(px);box.dataset.esmapY=yl.toFixed(2);box.dataset.esmapState=(mapControlled?mapLive:LV.on)?'live':'static';box.dataset.esmapBars=String(n);box.dataset.esmapLast=n?JSON.stringify(B[n-1]):'';box.dataset.esmapFlash=fa>0?(LV.flash.dir>0?'up':'down'):''}
  /* as-of stamp, top left */
  c.font=(narrow?'9px ':'10px ')+font;c.textBaseline='alphabetic';{const lines=[];if(ES.stamp)lines.push(SYM+' · '+ES.stamp+' · PT');else lines.push(SYM);if(ES.quote){
    let q=ES.quote;
    if(mapControlled){
      const ts=LV.on?(LV.rt?(LV.rtT||LV.quoteT):LV.quoteT):null;
      if(typeof ts==='number'&&isFinite(ts)){
        const tm=new Date(ts).toLocaleTimeString('en-US',{hour:'numeric',minute:'2-digit',timeZone:'America/Los_Angeles'})+' PT';
        q=mapLive?'live '+tm:(LV.ind?'INDICATIVE · ':'')+'as of '+tm;
      }else if(/^quote /i.test(q)){
        q='as of '+q.replace(/^quote /i,'').replace(/ [(]delayed[)]$/,'');
      }else if(/^live /i.test(q)){
        q='as of '+q.replace(/^live /i,'');
      }
    }
    lines.push(q);
    if(mapControlled)box.dataset.esmapLabel=q;
  }const w1=Math.max(...lines.map(t=>c.measureText(t).width));c.fillStyle='rgba(0,0,0,.72)';c.fillRect(PL+4,PT2,w1+8,lines.length>1?(narrow?27:29):15);lines.forEach((t,i)=>{c.fillStyle=i?'#6b7487':'#8a93a6';c.fillText(t,PL+8,PT2+(i?(narrow?22:24):11))})}
  /* Last / High / Average / Low box (bottom left; RTH High/Average/Low strictly from RTH bars B) */
  if((n||ES.flat)&&!narrow){
    let hb=B[0],lb=B[0],sum=0;B.forEach(b=>{if(b[1]>hb[1])hb=b;if(b[2]<lb[2])lb=b;sum+=b[3]});
    const isIndNow=!!(LV&&LV.ind);
    const lastLbl=isIndNow?'Last (IND)':'Last';
    const lastCol=isIndNow?'#ffb000':'#fff';
    const lg=n?[[lastLbl,num(px,2),lastCol,''],['RTH High',num(hb[1],2),'#c9d3e6',tlab(ES.t0+hb[0])],['RTH Avg',num(sum/n,2),'#c9d3e6',''],['RTH Low',num(lb[2],2),'#c9d3e6',tlab(ES.t0+lb[0])]]:[[lastLbl,num(px,2),lastCol,'']];
    c.font='10px '+font;c.textBaseline='middle';
    const kw=Math.max(...lg.map(r=>c.measureText(r[0]).width)),dw=Math.max(...lg.map(r=>r[3]?c.measureText(r[3]).width+8:0)),vw=Math.max(...lg.map(r=>c.measureText(r[1]).width));
    const w2=kw+dw+vw+24,h2=lg.length*14+8,x2=PL+8,y2=PT2+ph-h2-6;
    c.fillStyle='rgba(4,6,12,.82)';c.fillRect(x2,y2,w2,h2);c.strokeStyle='#1e2a44';c.strokeRect(x2+.5,y2+.5,w2,h2);
    lg.forEach((r2,i)=>{const yy=y2+11+i*14;c.fillStyle=r2[2];c.textAlign='left';c.fillText(r2[0],x2+7,yy);if(r2[3]){c.fillStyle='#7d8799';c.fillText(r2[3],x2+7+kw+8,yy)}c.fillStyle=r2[2];c.textAlign='right';c.fillText(r2[1],x2+w2-7,yy);c.textAlign='left'});
  }
}
const HIT=[],expUp={v:false},expDn={v:false};
let LV=null;const FLASH=520;
function flashA(){if(!LV||!LV.flash.dir)return 0;const dt=Date.now()-LV.flash.at;return dt<0||dt>FLASH?0:1-dt/FLASH}
/* key (inside the box, under the chart) */
(function(){
  if(!keyEl)return;
  const has=t=>ES.lv.some(l=>l.t===t),sw=(c,t)=>'<span class="esk"><i style="background:'+c+'"></i>'+t+'</span>';
  const k=[];
  if(has('PLAN')){const o=ES.plan?' ('+ES.plan.replace('plan from ','')+')':'';k.push(sw('#ff6b6b','plan res'+o)+sw('#4fd67a','sup'))}
  if(has('PIVOT'))k.push(sw('#ff9f1a','pivot'));
  if(has('CALL W')||has('PUT W'))k.push(sw('#21d158','call')+sw('#ff4a4a','put wall'));
  if(has('FLIP'))k.push(sw('#36c8e8','flip'));
  if(has('MAGNET'))k.push(sw('#e0b84a','magnet'));
  if(has('DP'))k.push(sw('#b07cff','dark pool'));
  if(ES.em||has('WK HI'))k.push(sw('#9a9a9a','exp. move'));
  k.push(sw('#f2f2f2',SYM+' last'));
  keyEl.innerHTML=k.join('');
})();
if(tg)tg.onchange=()=>{showMin=tg.checked;try{localStorage.setItem(MK,showMin?'1':'0')}catch(e){}G=groups();expUp.v=expDn.v=false;paint()};
bUp.onclick=()=>{expUp.v=!expUp.v;paint()};bDn.onclick=()=>{expDn.v=!expDn.v;paint()};
cv.addEventListener('mousemove',e=>{const r=cv.getBoundingClientRect(),x=e.clientX-r.left,y=e.clientY-r.top;const h=HIT.find(t=>x>=t.x0&&x<=t.x1&&Math.abs(y-t.y)<=6);cv.title=h?h.note:''});
let raf=0,lw=0,lh=0;const again=()=>{cancelAnimationFrame(raf);raf=requestAnimationFrame(()=>{const r=cv.getBoundingClientRect();if(r.width<2||r.height<2)return;if(Math.round(r.width)!==lw||Math.round(r.height)!==lh){lw=Math.round(r.width);lh=Math.round(r.height);paint()}})};
paint();const r0=cv.getBoundingClientRect();lw=Math.round(r0.width);lh=Math.round(r0.height);
if(window.ResizeObserver)new ResizeObserver(again).observe(box);
window.addEventListener('resize',again);window.addEventListener('load',again);
if(document.fonts&&document.fonts.ready)document.fonts.ready.then(()=>paint());

/* ES MAP live /ES price: follows the page's existing live-update event (no connection of its own). While /ES streams a live or
   derived price, the last-price line, its axis tag and the latest 1-minute bar follow it; a price tagged "last", a stale or
   cleared stream puts the chart back to exactly the values built by the refresh. */
function wireLive(){
  const BASE={px:ES.px,bars:ES.bars.map(b=>b.slice()),quote:ES.quote,day:ES.day?ES.day.slice():null};
  const OLDER=/older session/.test(ES.stamp||'');
  const STALE=20000;
  const S={on:false,ind:false,flash:{dir:0,at:0},lastT:null,liveBar:null,wall:0};LV=S;
  let anim=0;
  const num=x=>typeof x==='number'&&isFinite(x);
  const repaint=()=>{G=groups();paint()};
  function animate(){cancelAnimationFrame(anim);const step=()=>{paint();if(flashA()>0)anim=requestAnimationFrame(step)};anim=requestAnimationFrame(step)}
  function restore(){
    if(!S.on)return;
    S.on=false;S.ind=false;S.flash={dir:0,at:0};S.lastT=null;S.liveBar=null;S.wall=0;cancelAnimationFrame(anim);
    ES.px=BASE.px;ES.bars=BASE.bars.map(b=>b.slice());ES.indBars=[];ES.quote=BASE.quote;ES.day=BASE.day?BASE.day.slice():null;
    repaint();
  }
  /* session minute index of a tick: minutes after the 9:30 ET open, only on the session day the chart shows */
  const MON={Jan:1,Feb:2,Mar:3,Apr:4,May:5,Jun:6,Jul:7,Aug:8,Sep:9,Oct:10,Nov:11,Dec:12};
  const sd=(ES.stamp||'').match(/(\d\d)\/(\d\d) session/);
  function sessIdx(ms){
    if(!sd||OLDER||!num(ms))return null;
    try{
      const o={};new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',month:'short',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(new Date(ms)).forEach(p=>o[p.type]=p.value);
      if(MON[o.month]!==+sd[1]||+o.day!==+sd[2])return null;
      return (+o.hour)*60+(+o.minute)-(9*60+30);
    }catch(e){return null}
  }
  /* ms of 9:30 ET on the MM/DD session date in ES.stamp; year = the candidate nearest now (Dec<->Jan safe); DST-safe via ET parts */
  const ETF=(()=>{try{return new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',year:'numeric',month:'short',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'})}catch(e){return null}})();
  function etp(ms){const o={};ETF.formatToParts(new Date(ms)).forEach(p=>o[p.type]=p.value);return {y:+o.year,mo:MON[o.month],d:+o.day,h:+o.hour,mi:+o.minute}}
  function etToMs(y,mo,d,h,mi){
    const want=Date.UTC(y,mo-1,d,h,mi);let t=want+5*3600000;
    for(let k=0;k<3;k++){const p=etp(t),got=Date.UTC(p.y,p.mo-1,p.d,p.h,p.mi);if(got===want)return t;t+=want-got}
    return null;
  }
  let SO_KEY=null,SO=null;
  function sessOpenMs(){
    if(!sd||!ETF)return null;
    const now=Date.now();
    if(SO_KEY===sd[0])return SO;
    const y0=etp(now).y;let best=null,bd=Infinity;
    for(const y of [y0-1,y0,y0+1]){const t=etToMs(y,+sd[1],+sd[2],9,30);if(t==null)continue;const dd=Math.abs(t-now);if(dd<bd){bd=dd;best=t}}
    SO_KEY=sd[0];SO=(best!=null&&bd<183*86400000)?best:null;
    return SO;
  }
  const r2=v=>Math.round(v*100)/100;
  /* latest 1-minute bar: extend it inside its minute, open the next minute cleanly (gaps up to 30 min), never rewrite the
     session after its last built minute (post-close ticks move only the price line) */
  function indBar(ms,p,hi,lo){
    if(!ES.indBars)ES.indBars=[];
    const IB=ES.indBars;
    if(!num(ms)||OLDER)return;
    /* place by elapsed minutes since this session's 9:30 ET open: post-RTH bars start at 390 (13:00 PT) and keep
       counting past midnight ET; bars before this session's 13:00 PT (prior evening, today's RTH) are dropped */
    const so=sessOpenMs();if(so==null)return;
    const idx=Math.floor((ms-so)/60000);
    if(idx<=389)return;
    const h=Math.max(num(hi)?hi:p,p),l=Math.min(num(lo)?lo:p,p);
    const lb=IB[IB.length-1];
    if(lb&&idx===lb[0]){lb[3]=p;lb[1]=Math.max(lb[1],h);lb[2]=Math.min(lb[2],l)}
    else if(!lb||idx>lb[0]){IB.push([idx,h,l,p])}
  }
  function bar(ms,p,hi,lo,isInd){
    if(isInd){indBar(ms,p,hi,lo);return}
    const B=ES.bars,idx=sessIdx(ms);if(idx==null||!B.length)return;
    const lb=B[B.length-1];
    if(idx===lb[0]){
      lb[3]=p;lb[1]=Math.max(lb[1],num(hi)?hi:p,p);lb[2]=Math.min(lb[2],num(lo)?lo:p,p);
    }else if(idx>lb[0]&&idx<=389&&idx-lb[0]<=30){
      B.push([idx,Math.max(num(hi)?hi:p,p),Math.min(num(lo)?lo:p,p),p]);S.liveBar=idx;
    }
  }
  function tick(p,ms,k,hi,lo,realT){
    if(!num(p))return;
    p=r2(p);
    const isInd=(k==='indicative');
    if(k==='last'&&!isInd){if(S.ind&&S.on)return;restore();return}
    if(num(ms)&&num(S.lastT)&&ms<S.lastT)return;
    if(num(ms))S.lastT=ms;
    S.wall=Date.now();
    const prev=ES.px,was=S.on;
    S.on=true;S.ind=isInd;S.quoteT=num(ms)?ms:null;S.rt=num(realT);S.rtT=num(realT)?realT:null;
    bar(ms,p,hi,lo,isInd);
    ES.px=p;
    if(BASE.day&&!isInd)ES.day=[Math.min(BASE.day[0],p),Math.max(BASE.day[1],p)];
    if(num(ms)){try{const tm=new Date(ms).toLocaleTimeString('en-US',{hour:'numeric',minute:'2-digit',timeZone:'America/Los_Angeles'})+' PT';ES.quote=(isInd?'INDICATIVE · ':'live ')+tm}catch(e){}}
    let moved=false;
    if(num(prev)&&prev!==p){S.flash={dir:p>prev?1:-1,at:Date.now()};moved=true}
    repaint();
    if(moved)animate();
  }
  /* Backfill post-12:59 PM PT indicative bars when available (preview / future relay ind_bars) */
  function loadIndBars(map){
    if(!map||!Array.isArray(map.SP500)||!window.AttacheIndicative)return;
    ES.indBars=[];
    map.SP500.forEach(rb=>{
      const pb=window.AttacheIndicative.projectBar('ES',rb);
      if(!pb)return;
      indBar(pb.t,pb.c,pb.h,pb.l);
    });
    ES.indBars.sort((a,b)=>a[0]-b[0]);
    if(ES.indBars.length){
      const last=ES.indBars[ES.indBars.length-1];
      const lastRaw=map.SP500[map.SP500.length-1];
      const lastT=Array.isArray(lastRaw)?+lastRaw[0]:+lastRaw.t;
      S.on=true;S.ind=true;S.wall=Date.now();S.rt=false;S.quoteT=num(lastT)?lastT:null;ES.px=last[3];
      if(num(lastT)){try{ES.quote='INDICATIVE · '+new Date(lastT).toLocaleTimeString('en-US',{hour:'numeric',minute:'2-digit',timeZone:'America/Los_Angeles'})+' PT'}catch(e){}}
      repaint();
    }
  }
  window.__attacheEsMapIndBars=loadIndBars;
  if(window.__attacheIndBars)loadIndBars(window.__attacheIndBars);
  function onSig(ev){
    try{
      const d=(ev&&ev.detail)||{},raw=d.raw;
      /* a stale signal clears every few seconds even while /ES prices keep streaming: only restore once /ES itself went quiet */
      if(d.type==='clear'){restore();return}
      if((d.type==='tick'||d.type==='px')&&raw&&raw.s&&typeof raw.s==='object'){
        const key=Object.keys(raw.s).find(x=>String(x).replace(/^\//,'').toUpperCase()==='ES');
        const v=key?raw.s[key]:null;

        if(v&&num(v.p)){
          const rv=d.futrt&&window.AttacheFuturesRT?window.AttacheFuturesRT.get('ES'):null;
          tick(v.p,num(v.t)?v.t:(num(raw.ts)?raw.ts:Date.now()),v.k,undefined,undefined,rv?rv.t:undefined);
        }
        else if(S.on)repaint();
        if(raw.bars&&typeof raw.bars==='object'&&S.on){
          const bk=Object.keys(raw.bars).find(x=>String(x).replace(/^\//,'').toUpperCase()==='ES');
          const arr=bk?raw.bars[bk]:null;
          if(Array.isArray(arr)&&v&&v.k!=='last')arr.forEach(b=>{if(Array.isArray(b)&&b.length>=5&&num(b[0]))bar(b[0],b[4],b[2],b[3])});
        }
        return;
      }
      if(d.type==='tick'&&raw&&String(raw.sym||'').replace(/^\//,'').toUpperCase()==='ES'){
        const p=num(raw.p)?raw.p:num(raw.px)?raw.px:null;if(p!=null)tick(p,num(raw.ts)?raw.ts:Date.now(),raw.k);return;
      }
      if(!d.sig&&d.type!=='tick'&&d.type!=='px'){restore();return}
      const l=d.sig&&d.sig.levels&&d.sig.levels.ES;
      if(l&&num(l.p))tick(l.p,num(d.sig.ts)?d.sig.ts:Date.now(),l.k);
    }catch(e){}
  }
  window.addEventListener('attache:sig',onSig);
  if(window.AttacheFuturesRT){
    let lastMapStatus=null;
    const syncMapStatus=()=>{
      const v=window.AttacheFuturesRT.get('ES');
      const status=!!(S.on&&S.rt&&!S.ind&&v&&v.fresh);
      const key=String(status)+':'+(S.rt&&v?v.t:'');
      if(key!==lastMapStatus){lastMapStatus=key;repaint();}
    };
    window.AttacheFuturesRT.subscribe(syncMapStatus);
    setInterval(syncMapStatus,1000);
  }
  setInterval(()=>{if(S.on&&Date.now()-S.wall>STALE)restore()},5000);
}
if(box.closest&&box.closest('#ladder')&&SYM==='ES')wireLive();
return {sync(){const r=cv.getBoundingClientRect();if(r.width<2||r.height<2)return;let v=false;try{v=localStorage.getItem(MK)==='1'}catch(e){}if(v!==showMin){showMin=v;if(tg&&!tg.closest('label').hidden)tg.checked=v;G=groups();expUp.v=expDn.v=false}else if(drawnMin===showMin&&Math.round(r.width)===lw&&Math.round(r.height)===lh)return;paint()}};
};
(()=>{const box=document.querySelector('#ladder .esc');if(!box)return;let ES;try{ES=JSON.parse(document.getElementById('cc-esmap').textContent)}catch(e){return}
attacheMap(box,ES,document.querySelector('#ladder .esc-key'),document.querySelector('#ladder .esc-minor'),'ES')})();
