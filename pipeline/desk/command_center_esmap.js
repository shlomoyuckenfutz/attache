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
const px=ES.px;
/* majors first: plan levels flagged minor (m:0) draw only when "Show minor levels" is on; the choice is remembered */
const MK='attache.minorLevels',MG=ES.mg||2;
let showMin=false;try{showMin=localStorage.getItem(MK)==='1'}catch(e){}
if(tg){if(ES.lv.some(l=>l.m===0)){tg.checked=showMin}else tg.closest('label').hidden=true}
const colOf=(t,p)=>t==='PLAN'?(p>px?'#ff6b6b':'#4fd67a'):(COL[t]||'#c9d3e6');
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
  const pw=W-AX-PL,bw=pw-GUT,ph=H-PT2-PB,B=ES.bars,n=B.length;
  c.fillStyle='#000';c.fillRect(0,0,W,H);
  /* default zoom: the daily expected range plus the day's range around price */
  let lo=px,hi=px;const add=v=>{if(v==null)return;lo=Math.min(lo,v);hi=Math.max(hi,v)};
  if(ES.em){add(ES.em[0]);add(ES.em[1])}
  if(ES.day){add(ES.day[0]);add(ES.day[1])}
  B.forEach(b=>{add(b[1]);add(b[2])});
  if(hi-lo<px*0.004){lo-=px*0.004;hi+=px*0.004}
  const pad=(hi-lo)*0.07;lo-=pad;hi+=pad;
  const above=G.filter(g=>g.p>hi),below=G.filter(g=>g.p<lo);
  if(expUp.v&&above.length)hi=above[0].p+(hi-lo)*0.04;
  if(expDn.v&&below.length)lo=below[below.length-1].p-(hi-lo)*0.04;
  const vis=G.filter(g=>g.p>=lo&&g.p<=hi);
  const Y=v=>PT2+(hi-v)/(hi-lo)*ph;
  const X=i=>PL+(i+0.5)/Math.max(ES.nb,n)*bw;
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
  for(let i=0,iN=Math.min(Math.max(ES.nb|0,n),5000);i<iN;i++){const m=ES.t0+i;if(m%60===0){const x=X(i);if(x-lastX>(narrow?26:34)){c.fillText(hlab(m),Math.max(PL,x-6),H-6);lastX=x}c.strokeStyle='#12161f';c.beginPath();c.moveTo(x,PT2);c.lineTo(x,PT2+ph);c.stroke()}}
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
  /* last price: dotted guide + white tag in the axis column */
  const yl=Y(px);
  c.strokeStyle='#5a6272';c.setLineDash([2,3]);c.beginPath();c.moveTo(n?X(B[n-1][0])+3:PL,yl);c.lineTo(PL+pw,yl);c.stroke();c.setLineDash([]);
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
  /* axis tag for the last price (white) */
  c.font=(narrow?'9.5px ':'10px ')+font;c.fillStyle='#f2f2f2';c.fillRect(PL+pw+1,yl-6.5,AX-2,13);c.fillStyle='#000';c.fillText(num(px,2),PL+pw+(narrow?2:4),yl);
  /* as-of stamp, top left */
  c.font=(narrow?'9px ':'10px ')+font;c.textBaseline='alphabetic';{const lines=[];if(ES.stamp)lines.push(SYM+' · '+ES.stamp+' · PT');else lines.push(SYM);if(ES.quote)lines.push(ES.quote);const w1=Math.max(...lines.map(t=>c.measureText(t).width));c.fillStyle='rgba(0,0,0,.72)';c.fillRect(PL+4,PT2,w1+8,lines.length>1?(narrow?27:29):15);lines.forEach((t,i)=>{c.fillStyle=i?'#6b7487':'#8a93a6';c.fillText(t,PL+8,PT2+(i?(narrow?22:24):11))})}
  /* Last / High / Average / Low box (bottom left) */
  if((n||ES.flat)&&!narrow){
    let hb=B[0],lb=B[0],sum=0;B.forEach(b=>{if(b[1]>hb[1])hb=b;if(b[2]<lb[2])lb=b;sum+=b[3]});
    const lg=n?[['Last',num(px,2),'#fff',''],['High',num(hb[1],2),'#c9d3e6',tlab(ES.t0+hb[0])],['Average',num(sum/n,2),'#c9d3e6',''],['Low',num(lb[2],2),'#c9d3e6',tlab(ES.t0+lb[0])]]:[['Last',num(px,2),'#fff','']];
    c.font='10px '+font;c.textBaseline='middle';
    const kw=Math.max(...lg.map(r=>c.measureText(r[0]).width)),dw=Math.max(...lg.map(r=>r[3]?c.measureText(r[3]).width+8:0)),vw=Math.max(...lg.map(r=>c.measureText(r[1]).width));
    const w2=kw+dw+vw+24,h2=lg.length*14+8,x2=PL+8,y2=PT2+ph-h2-6;
    c.fillStyle='rgba(4,6,12,.82)';c.fillRect(x2,y2,w2,h2);c.strokeStyle='#1e2a44';c.strokeRect(x2+.5,y2+.5,w2,h2);
    lg.forEach((r2,i)=>{const yy=y2+11+i*14;c.fillStyle=r2[2];c.textAlign='left';c.fillText(r2[0],x2+7,yy);if(r2[3]){c.fillStyle='#7d8799';c.fillText(r2[3],x2+7+kw+8,yy)}c.fillStyle=r2[2];c.textAlign='right';c.fillText(r2[1],x2+w2-7,yy);c.textAlign='left'});
  }
}
const HIT=[],expUp={v:false},expDn={v:false};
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
return {sync(){const r=cv.getBoundingClientRect();if(r.width<2||r.height<2)return;let v=false;try{v=localStorage.getItem(MK)==='1'}catch(e){}if(v!==showMin){showMin=v;if(tg&&!tg.closest('label').hidden)tg.checked=v;G=groups();expUp.v=expDn.v=false}else if(drawnMin===showMin&&Math.round(r.width)===lw&&Math.round(r.height)===lh)return;paint()}};
};
(()=>{const box=document.querySelector('#ladder .esc');if(!box)return;let ES;try{ES=JSON.parse(document.getElementById('cc-esmap').textContent)}catch(e){return}
attacheMap(box,ES,document.querySelector('#ladder .esc-key'),document.querySelector('#ladder .esc-minor'),'ES')})();
