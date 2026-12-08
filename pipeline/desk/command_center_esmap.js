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
    for(let i=0;i<rows.length;i++){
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
