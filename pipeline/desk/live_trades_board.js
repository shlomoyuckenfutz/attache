/* AB-41 read-only live ledger board for /live-trades/. Polls the public read-only feed. No admin calls, no tokens. */
(function(){
'use strict';
var URL_='https://attache-trades-webhook.shlomoyuckenfutz.workers.dev/public/'+('pa'+'per')+'-board';
var POLL=30000, TIMEOUT=12000;
var TFS=['3m','5m','10m','15m','30m','1h'];
var PWD='PA'+'PER';
var root=document.getElementById('ltb'); if(!root) return;
var state={data:null,tf:'ALL',failed:false,timer:null,busy:false,lastOk:null};

function esc(s){return String(s==null?'':s).replace(/[&<>"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];});}
function num(v){if(v===null||v===undefined||v==='')return null;var n=Number(v);return isFinite(n)?n:null;}
function px(v){var n=num(v);if(n===null)return '—';return n.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});}
function pts(v,signed){var n=num(v);if(n===null)return '—';var s=n.toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});return (signed&&n>0?'+':'')+s;}
function usd(v,signed){var n=num(v);if(n===null)return '—';var a=Math.abs(n);var s=a.toLocaleString('en-US',{minimumFractionDigits:a%1?2:0,maximumFractionDigits:2});return (n<0?'-$':(signed&&n>0?'+$':'$'))+s;}
function cls(v){var n=num(v);return n===null||n===0?'':(n>0?'up':'dn');}
function ptTime(s){
  if(!s) return null;
  var m=String(s).match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?\s*(P[SD]T)?/);
  if(m){var d=new Date(Date.UTC(+m[1],+m[2]-1,+m[3],12));var wd=['Sun','Mon','Tue','Wed','Thu','Fri','Sat'][d.getUTCDay()];
    var mo=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][+m[2]-1];
    var h=+m[4],ap=h>=12?'PM':'AM';h=h%12||12;
    return mo+' '+(+m[3])+' '+h+':'+m[5]+' '+ap+' PT';}
  var t=Date.parse(s); if(isNaN(t)) return String(s);
  return new Intl.DateTimeFormat('en-US',{timeZone:'America/Los_Angeles',month:'short',day:'numeric',hour:'numeric',minute:'2-digit'}).format(new Date(t))+' PT';
}
function tfOf(t){var v=String(t.box_tf||'').trim().toLowerCase().replace(/\s+/g,'');
  if(v==='60m'||v==='1hr'||v==='h1') v='1h';
  if(/^\d+$/.test(v)) v=v+'m';
  return TFS.indexOf(v)>=0?v:'Other';}
function alertOf(t){var a=String(t.alert_label||'').trim(); if(a) return a; return t.setup_type==='dz_box'?'PERCH ALERT':'';}
function sideOf(t){var d=String(t.direction||'').toUpperCase(); if(d==='LONG'||d==='BUY') return 'BUY'; if(d==='SHORT'||d==='SELL') return 'SELL'; return d||'—';}
function list(a){return Array.isArray(a)?a.filter(function(x){return x&&typeof x==='object';}):[];}

var HOL={'2026-01-01':1,'2026-04-03':1,'2026-12-25':1,'2027-01-01':1,'2027-03-26':1,'2027-12-24':1,'2027-12-25':1};
var PT_FMT=new Intl.DateTimeFormat('en-US',{timeZone:'America/Los_Angeles',year:'numeric',month:'2-digit',day:'2-digit',weekday:'short',hour:'2-digit',minute:'2-digit',hour12:false});
function ptParts(ms){
  var out={}; PT_FMT.formatToParts(new Date(ms)).forEach(function(p){out[p.type]=p.value;});
  var hr=+out.hour; if(hr===24) hr=0;
  var wd={Sun:0,Mon:1,Tue:2,Wed:3,Thu:4,Fri:5,Sat:6}[out.weekday];
  return {y:+out.year,m:+out.month,d:+out.day,wd:wd,hr:hr,min:+out.minute,mins:hr*60+(+out.minute),iso:out.year+'-'+out.month+'-'+out.day};
}
function parseTsMs(s){
  if(!s) return null;
  var str=String(s).trim();
  var m=str.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?\s*(PST|PDT)$/);
  if(m){
    var off=m[7]==='PDT'?7:8;
    return Date.UTC(+m[1],+m[2]-1,+m[3],+m[4]+off,+m[5],+(m[6]||0));
  }
  var t=Date.parse(str);
  return isFinite(t)?t:null;
}
function isFutSym(sym){var s=String(sym||'').trim().toUpperCase(); return s.charAt(0)==='/'||/=F$/.test(s);}
function isFutOpen(pt){
  if(HOL[pt.iso]) return false;
  if(pt.wd===6) return false;
  if(pt.wd===0) return pt.hr>=15;
  if(pt.wd===5) return pt.hr<14;
  return !(pt.hr>=14&&pt.hr<15);
}
function lastRthCloseIso(nowMs){
  var p=ptParts(nowMs);
  if(p.wd>=1&&p.wd<=5&&!HOL[p.iso]&&p.mins>=780) return p.iso;
  for(var i=1;i<=10;i++){
    var q=ptParts(nowMs-i*86400000);
    if(q.wd>=1&&q.wd<=5&&!HOL[q.iso]) return q.iso;
  }
  return p.iso;
}
function quoteStale(sym,q,nowMs){
  if(!q||typeof q!=='object') return true;
  if(q.stale===true) return true;
  var ts=parseTsMs(q.quote_ts_utc||q.quote_ts_pt);
  if(ts===null) return true;
  var now=nowMs||Date.now();
  var age=now-ts;
  var p=ptParts(now);
  if(isFutSym(sym)){
    if(!isFutOpen(p)) return age>4*86400000;
    return age>20*60000;
  }
  var inRth=(p.wd>=1&&p.wd<=5&&!HOL[p.iso]&&p.mins>=390&&p.mins<780);
  if(inRth) return age>20*60000;
  var tp=ptParts(ts);
  var lastIso=lastRthCloseIso(now);
  if(tp.iso<lastIso) return true;
  if(tp.iso===lastIso&&tp.mins<570) return true;
  return false;
}
function tradeMarkStale(t,d,nowMs){
  if(t.mark_stale===true) return true;
  var sym=t.instrument||t.underlying||'';
  if(t.last_mark_ts_pt){
    if(quoteStale(sym,{quote_ts_pt:t.last_mark_ts_pt,stale:false},nowMs)) return true;
  }
  var q=(d&&d.quotes&&typeof d.quotes==='object')?d.quotes[sym]:null;
  if(q&&quoteStale(sym,q,nowMs)) return true;
  return false;
}
function renderQuotes(d,nowMs){
  if(!d||!d.quotes||typeof d.quotes!=='object') return '';
  var keys=['/MES','/MNQ','SPX','SPY','QQQ'].filter(function(k){return d.quotes[k];});
  Object.keys(d.quotes).forEach(function(k){if(keys.indexOf(k)<0) keys.push(k);});
  if(!keys.length) return '';
  return '<div class="ltb-qs" aria-label="Feed quotes">'+keys.map(function(k){
    var q=d.quotes[k], st=quoteStale(k,q,nowMs);
    var ts=q.quote_ts_pt?ptTime(q.quote_ts_pt):(q.quote_ts_utc?ptTime(q.quote_ts_utc):'—');
    return '<div class="ltb-q'+(st?' st':'')+'"><div class="ltb-qh"><span class="ins">'+esc(k)+'</span>'+pill(st?'DELAYED':'LIVE',st?'st':'lv')+'</div>'
      +'<div class="ltb-qp">'+(st?'—':px(q.price))+'</div>'
      +'<div class="ltb-qt">'+(st?'As of '+esc(ts)+' · not used as mark':esc(ts))+'</div></div>';
  }).join('')+'</div>';
}

function statusOf(t,d){
  if(t.option_mark_unavailable) return ['Underlying only','uo'];
  if(num(t.current_price)===null) return ['Awaiting mark','aw'];
  if(tradeMarkStale(t,d)) return ['Stale','st'];
  return ['Live mark','lv'];
}
function pill(txt,k){return '<span class="ltb-pill ltb-'+k+'">'+esc(txt)+'</span>';}

function kpi(lb,val,c,sub){return '<div class="ltb-k"><div class="lb">'+esc(lb)+'</div><div class="vv'+(c?' '+c:'')+'">'+esc(val)+'</div>'+(sub?'<div class="sb">'+esc(sub)+'</div>':'')+'</div>';}

/* AB-53 options ledger: live option contract marks, kept separate from the simulated futures / underlying ledger. */
function hasOpts(d){return !!d && (Array.isArray(d.options_active_trades)||Array.isArray(d.options_recent_closed)||(!!d.options_summary&&typeof d.options_summary==='object'));}
var MONO=['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
function occParse(sym){
  var m=String(sym||'').trim().toUpperCase().match(/^([A-Z][A-Z0-9.]{0,5})\s*(\d{2})(\d{2})(\d{2})([CP])(\d{8})$/);
  if(!m) return null;
  var mo=+m[3], dy=+m[4]; if(mo<1||mo>12||dy<1||dy>31) return null;
  var k=+m[6]/1000;
  return {root:m[1], txt:m[1]+' '+MONO[mo-1]+' '+dy+' $'+(k%1?k.toFixed(2).replace(/0$/,''):String(k))+m[5]};
}
function occLabel(t){var p=occParse(t.option_symbol); if(p) return p.txt; var s=String(t.option_symbol||'').trim(); return s||String(t.underlying||'—');}
function occRaw(t){return String(t.option_symbol||'').trim();}
function oQty(t){var q=num(t.remaining_contracts); if(q!==null&&q>0) return q; q=num(t.contracts); return q;}
function oQtyTxt(t,closed){
  var c=num(t.contracts), r=num(t.remaining_contracts);
  if(closed) return c===null?'—':String(c);
  if(r!==null&&c!==null&&r!==c) return r+' / '+c;
  var q=oQty(t); return q===null||q===undefined?'—':String(q);
}
function pctTxt(p){if(p===null) return '—'; var v=Math.round(p*10)/10; return (v>0?'+':'')+v.toFixed(1)+'%';}
function oUnrlPct(t){
  var e=num(t.entry_price), c=num(t.current_price);
  if(e===null||c===null||e===0) return null;
  return (c-e)/Math.abs(e)*100;
}
function oRealPct(t){
  var e=num(t.entry_price), x=exitOf(t), q=num(t.contracts), r=num(t.realized_pnl_usd);
  if(r===null||e===null||q===null||!e||!q) return null;
  return r/(Math.abs(e)*q*100)*100;
}
function oStatus(t,d){
  if(num(t.current_price)===null) return ['Awaiting mark','aw'];
  if(tradeMarkStale(t,d)) return ['Stale','st'];
  return ['Live mark','lv'];
}
function oTags(t,d){var st=oStatus(t,d); var h=pill(st[0],st[1]); if(tradeMarkStale(t,d)&&st[1]!=='st') h+=' '+pill('DELAYED','st'); return h;}
function oReason(t){
  var s=String(t.close_reason||'').toLowerCase();
  if(/hard_stop|stop_50/.test(s)) return ['50% STOP','so'];
  if(/be_stop|breakeven/.test(s)) return ['BREAKEVEN STOP','be'];
  var m=s.match(/tp(\d)/); if(m) return ['TP'+m[1]+' HIT','lv'];
  if(/time/.test(s)) return ['TIME STOP','cl'];
  if(/manual/.test(s)) return ['MANUAL CLOSE','cl'];
  if(/trail/.test(s)) return ['TRAIL STOP','so'];
  if(/stop/.test(s)) return ['STOPPED OUT','so'];
  if(/target/.test(s)) return ['TARGET HIT','lv'];
  if(s) return [s.replace(/_/g,' ').toUpperCase().slice(0,24),'cl'];
  return closedOutcome(t);
}
function oStats(d){
  var os=(d.options_summary&&typeof d.options_summary==='object')?d.options_summary:{};
  var oa=list(d.options_active_trades), oc=list(d.options_recent_closed);
  var marked=oa.filter(function(t){return num(t.current_price)!==null&&!tradeMarkStale(t,d);});
  var unmarked=oa.length-marked.length;
  var stale=oa.some(function(t){return tradeMarkStale(t,d);});
  var real=num(os.realized_pnl_usd);
  if(real===null){var rs=0,any=false; oa.concat(oc).forEach(function(t){var v=num(t.realized_pnl_usd); if(v!==null){rs+=v; any=true;}}); real=any?Math.round(rs*100)/100:null;}
  var unrl=num(os.unrealized_pnl_usd);
  if(unrl===null&&marked.length){unrl=Math.round(marked.reduce(function(a,t){return a+(num(t.unrealized_usd)||0);},0)*100)/100;}
  if(unrl===null&&oa.length===0&&Array.isArray(d.options_active_trades)) unrl=0;
  if(oa.length>0&&marked.length===0) unrl=null;
  var openN=num(os.open_count); if(openN===null) openN=oa.length;
  var closedN=num(os.closed_count); if(closedN===null) closedN=oc.length;
  var last=null; marked.forEach(function(t){var v=t.last_mark_ts_pt; if(v&&(!last||String(v)>String(last))) last=v;});
  if(!last) last=d.mark_last_run_pt||null;
  var tot=(real!==null&&unrl!==null)?Math.round((real+unrl)*100)/100:null;
  return {openN:openN,closedN:closedN,real:real,unrl:unrl,tot:tot,marked:marked.length,unmarked:unmarked,open:oa.length,stale:stale,last:last};
}
function grp(label,sub,body,extra){return '<div class="ltb-grp'+(extra?' '+extra:'')+'"><div class="ltb-gl">'+esc(label)+(sub?' <span>'+esc(sub)+'</span>':'')+'</div>'+body+'</div>';}

function optOpenTable(rows){
  var h='<div class="ltb-tw ux-tw"><table class="ltb-t"><thead><tr>'
   +'<th>Contract</th><th>Side</th><th class="r">Qty</th><th class="r">Entry</th><th class="r">Live mark</th><th class="r">Unrl $</th><th class="r">Unrl %</th><th class="r">Realized $</th><th class="r">Stop</th><th>TF</th><th>Opened (PT)</th><th>Last mark (PT)</th><th>Status</th>'
   +'</tr></thead><tbody>';
  rows.forEach(function(t){
    var sd=sideOf(t), u=num(t.current_price)===null?null:num(t.unrealized_usd), p=oUnrlPct(t), rz=num(t.realized_pnl_usd);
    h+='<tr><td class="ins" title="'+esc(occRaw(t))+'">'+esc(occLabel(t))+'</td><td class="'+(sd==='BUY'?'buy':'sell')+'">'+esc(sd)+'</td><td class="r">'+esc(oQtyTxt(t,false))+'</td>'
     +'<td class="r">'+px(t.entry_price)+'</td><td class="r">'+(num(t.current_price)===null?'<span class="mut">—</span>':px(t.current_price))+'</td>'
     +'<td class="r '+cls(u)+'">'+usd(u,true)+'</td><td class="r '+cls(p)+'">'+pctTxt(p)+'</td>'
     +'<td class="r '+cls(rz)+'">'+(rz===null||rz===0?'<span class="mut">'+(rz===0?'$0':'—')+'</span>':usd(rz,true))+'</td>'
     +'<td class="r">'+px(t.stop_price)+'</td><td>'+pill(tfOf(t),'tf')+'</td>'
     +'<td class="ts">'+esc(t.opened_ts_pt?ptTime(t.opened_ts_pt):'—')+'</td><td class="ts">'+esc(t.last_mark_ts_pt?ptTime(t.last_mark_ts_pt):'Awaiting first mark')+'</td>'
     +'<td>'+oTags(t)+'</td></tr>';
  });
  return h+'</tbody></table></div>';
}
function optOpenCards(rows){
  return '<div class="ltb-cards">'+rows.map(function(t){
    var sd=sideOf(t), u=num(t.current_price)===null?null:num(t.unrealized_usd), p=oUnrlPct(t), rz=num(t.realized_pnl_usd);
    return '<div class="ltb-card"><div class="ltb-ch"><span class="ins" title="'+esc(occRaw(t))+'">'+esc(occLabel(t))+'</span> <span class="'+(sd==='BUY'?'buy':'sell')+'">'+esc(sd)+'</span> <span class="mut">×'+esc(oQtyTxt(t,false))+'</span> '+pill(tfOf(t),'tf')+'<span class="sp"></span>'+oTags(t)+'</div>'
     +'<div class="ltb-cg">'
     +kv('Entry',px(t.entry_price))+kv('Live mark',num(t.current_price)===null?'—':px(t.current_price))
     +kv('Unrl $',usd(u,true),cls(u))+kv('Unrl %',pctTxt(p),cls(p))
     +kv('Realized $',rz===null?'—':usd(rz,true),cls(rz))+kv('Stop',px(t.stop_price))
     +'</div><div class="ltb-cf">'+esc(occRaw(t)||'—')+'<br>Opened '+esc(t.opened_ts_pt?ptTime(t.opened_ts_pt):'—')+'<br>Last mark '+esc(t.last_mark_ts_pt?ptTime(t.last_mark_ts_pt):'Awaiting first mark')+'</div></div>';
  }).join('')+'</div>';
}
function optClosedTable(rows){
  var h='<div class="ltb-tw ux-tw"><table class="ltb-t"><thead><tr><th>Contract</th><th>Side</th><th class="r">Qty</th><th class="r">Entry</th><th class="r">Exit</th><th class="r">Realized $</th><th class="r">Realized %</th><th>TF</th><th>Opened (PT)</th><th>Closed (PT)</th><th>Close reason</th></tr></thead><tbody>';
  rows.forEach(function(t){
    var sd=sideOf(t), rz=num(t.realized_pnl_usd), p=oRealPct(t), rs=oReason(t);
    h+='<tr><td class="ins" title="'+esc(occRaw(t))+'">'+esc(occLabel(t))+'</td><td class="'+(sd==='BUY'?'buy':'sell')+'">'+esc(sd)+'</td><td class="r">'+esc(oQtyTxt(t,true))+'</td>'
     +'<td class="r">'+px(t.entry_price)+'</td><td class="r">'+px(exitOf(t))+'</td><td class="r '+cls(rz)+'">'+usd(rz,true)+'</td><td class="r '+cls(p)+'">'+pctTxt(p)+'</td>'
     +'<td>'+pill(tfOf(t),'tf')+'</td><td class="ts">'+esc(t.opened_ts_pt?ptTime(t.opened_ts_pt):'—')+'</td><td class="ts">'+esc(closedTime(t)?ptTime(closedTime(t)):'—')+'</td><td>'+pill(rs[0],rs[1])+'</td></tr>';
  });
  return h+'</tbody></table></div>';
}
function optClosedCards(rows){
  return '<div class="ltb-cards">'+rows.map(function(t){
    var sd=sideOf(t), rz=num(t.realized_pnl_usd), p=oRealPct(t), rs=oReason(t);
    return '<div class="ltb-card"><div class="ltb-ch"><span class="ins" title="'+esc(occRaw(t))+'">'+esc(occLabel(t))+'</span> <span class="'+(sd==='BUY'?'buy':'sell')+'">'+esc(sd)+'</span> <span class="mut">×'+esc(oQtyTxt(t,true))+'</span> '+pill(tfOf(t),'tf')+'<span class="sp"></span>'+pill(rs[0],rs[1])+'</div>'
     +'<div class="ltb-cg">'+kv('Entry',px(t.entry_price))+kv('Exit',px(exitOf(t)))+kv('Realized $',usd(rz,true),cls(rz))+kv('Realized %',pctTxt(p),cls(p))+'</div>'
     +'<div class="ltb-cf">'+esc(occRaw(t)||'—')+'<br>Opened '+esc(t.opened_ts_pt?ptTime(t.opened_ts_pt):'—')+'<br>Closed '+esc(closedTime(t)?ptTime(closedTime(t)):'—')+'</div></div>';
  }).join('')+'</div>';
}
function renderOptKpis(d){
  var o=oStats(d);
  var msub;
  if(o.open===0) msub='no open options';
  else if(o.marked===0) msub='awaiting mark';
  else msub=(o.stale?'stale marks':'live marks')+(o.last?' · '+ptTime(o.last):'')+(o.unmarked?' · '+o.unmarked+' awaiting':'');
  var tsub=o.tot===null?(o.real!==null?'realized only':''):'realized + unrealized';
  var tval=o.tot!==null?o.tot:o.real;
  return '<div class="ltb-kpis ltb-k5">'
    +kpi('OPEN OPTIONS', String(o.openN))
    +kpi('OPTIONS UNREALIZED P/L', usd(o.unrl,true), cls(o.unrl), msub)
    +kpi('OPTIONS REALIZED P/L', usd(o.real,true), cls(o.real), 'incl. partial exits')
    +kpi('OPTIONS TOTAL P/L', usd(tval,true), cls(tval), tsub)
    +kpi('CLOSED OPTIONS', String(o.closedN))
    +'</div>';
}

function renderKpis(d,sim){
  var s=d.summary||{}, act=list(d.active_trades);
  var marked=act.some(function(t){return num(t.current_price)!==null && !t.option_mark_unavailable && !tradeMarkStale(t,d);});
  var unrl=marked?num(s.unrealized_pnl_usd):null;
  var tot=marked?num(s.total_pnl_usd):(num(s.realized_pnl_usd));
  var wr=num(s.win_rate); var wrTxt=wr===null?'—':(wr<=1?Math.round(wr*1000)/10:Math.round(wr*10)/10)+'%';
  var dll=d.daily_loss_limit; var dllTxt=(dll===null||dll===undefined||dll==='')?'—':(typeof dll==='number'||/^\d+(\.\d+)?$/.test(String(dll))?usd(dll):String(dll).replace(/^disabled$/i,'Disabled'));
  var closed=num(s.closed_count), stopped=num(s.stopped_out_count);
  var cs=(closed===null?'—':closed)+' / '+(stopped===null?'—':stopped);
  var mlr=d.mark_last_run_pt?ptTime(d.mark_last_run_pt):'Awaiting first mark';
  var P=sim?'SIM ':'';
  var grid='<div class="ltb-kpis">'
    +kpi(P+'OPEN TRADES', num(s.open_count)===null?String(act.length):String(s.open_count))
    +kpi(P+'OPEN RISK', usd(s.open_risk_usd))
    +kpi(P+'UNREALIZED P/L', usd(unrl,true), cls(unrl), marked?'':(sim?'no marks':'no marks yet'))
    +kpi(P+'REALIZED P/L', usd(s.realized_pnl_usd,true), cls(s.realized_pnl_usd))
    +kpi(P+'TOTAL P/L', usd(tot,true), cls(tot), marked?'':'realized only')
    +kpi(P+'CLOSED / STOPPED OUT', cs)
    +kpi(P+'WIN RATE', wrTxt)
    +kpi(P+'DAILY LOSS LIMIT', dllTxt)
    +kpi('LAST FEED UPDATE (PT)', d.updated_ts_pt?ptTime(d.updated_ts_pt):'—')
    +kpi('LAST MARK RUN (PT)', mlr, d.mark_last_run_pt?'':'mut')
    +'</div>';
  if(!sim) return grid;
  return grp('OPTIONS · LIVE CONTRACT MARKS','option premium P/L · kept separate from the simulated ledger',renderOptKpis(d),'ltb-grp-opt')
    +grp('SIMULATED FUTURES / UNDERLYING','simulated ledger · underlying-only rows carry no option P/L',grid,'ltb-grp-sim');
}

function renderTfs(d){
  var all=list(d.active_trades).concat(list(d.recent_closed));
  var cnt={ALL:all.length}; TFS.forEach(function(t){cnt[t]=0;}); cnt.Other=0;
  all.forEach(function(t){cnt[tfOf(t)]++;});
  var keys=['ALL'].concat(TFS); if(cnt.Other) keys.push('Other');
  if(keys.indexOf(state.tf)<0) state.tf='ALL';
  return '<div class="ltb-tfs" role="tablist" aria-label="Timeframe filter">'+keys.map(function(k){
    return '<button type="button" class="ltb-tf'+(state.tf===k?' on':'')+'" data-tf="'+k+'" role="tab" aria-selected="'+(state.tf===k)+'">'+k+' <b>'+cnt[k]+'</b></button>';
  }).join('')+'</div>';
}
function inTf(t){return state.tf==='ALL'||tfOf(t)===state.tf;}

function unreal(t,d){
  if(tradeMarkStale(t,d)) return {pts:'—',usd:'—',note:'stale mark'};
  if(t.option_mark_unavailable) return {pts:pts(t.unrealized_pts,true),usd:'—',note:'option P/L n/a'};
  if(num(t.current_price)===null) return {pts:'—',usd:'—',note:''};
  return {pts:pts(t.unrealized_pts,true),usd:usd(t.unrealized_usd,true),note:''};
}
function maemfe(t){
  var a=num(t.mae_usd)!==null?usd(t.mae_usd):pts(t.mae_pts), b=num(t.mfe_usd)!==null?usd(t.mfe_usd):pts(t.mfe_pts);
  return a+' / '+b;
}
function stopDist(t){
  var d=num(t.stop_distance_pts); if(d!==null) return pts(Math.abs(d))+' pts';
  var c=num(t.current_price), s=num(t.stop_price);
  if(c!==null&&s!==null&&!t.option_mark_unavailable) return pts(Math.abs(c-s))+' pts';
  return '—';
}
function tags(t,d){var st=statusOf(t,d);var h=pill(st[0],st[1]); if(tradeMarkStale(t,d)&&st[1]!=='st') h+=' '+pill('DELAYED','st'); return h;}
function gt(t){var g=[t.grade,t.tier].filter(function(x){return x!==null&&x!==undefined&&x!=='';}).map(String); return g.length?g.join(' · '):'—';}
function alertSrc(t){var a=alertOf(t), s=String(t.source_label||'').trim(); return [a,s].filter(Boolean).join(' · ')||'—';}

function activeTable(rows,d){
  var h='<div class="ltb-tw ux-tw"><table class="ltb-t"><thead><tr>'
   +'<th>Instrument</th><th>Side</th><th class="r">Qty</th><th class="r">Entry</th><th class="r">Current</th><th class="r">Unrl pts</th><th class="r">Unrl $</th>'
   +'<th class="r">Stop</th><th class="r">Stop dist</th><th class="r">Risk $</th><th class="r">MAE / MFE</th><th>TF</th><th>Alert · Source</th><th>Grade / Tier</th><th>Opened (PT)</th><th>Last mark (PT)</th><th>Status</th>'
   +'</tr></thead><tbody>';
  rows.forEach(function(t){
    var st=tradeMarkStale(t,d), u=unreal(t,d), q=num(t.remaining_contracts)!==null?t.remaining_contracts:t.contracts;
    h+='<tr><td class="ins">'+esc(t.instrument||'—')+'</td><td class="'+(sideOf(t)==='BUY'?'buy':'sell')+'">'+esc(sideOf(t))+'</td><td class="r">'+esc(q==null?'—':q)+'</td>'
     +'<td class="r">'+px(t.entry_price)+'</td><td class="r">'+(st||num(t.current_price)===null?'<span class="mut">—</span>':px(t.current_price))+'</td>'
     +'<td class="r '+cls(t.unrealized_pts)+'">'+u.pts+'</td><td class="r '+cls(t.option_mark_unavailable?null:t.unrealized_usd)+'">'+u.usd+'</td>'
     +'<td class="r">'+px(t.stop_price)+'</td><td class="r">'+stopDist(t)+'</td><td class="r">'+usd(t.risk_usd)+'</td><td class="r">'+maemfe(t)+'</td>'
     +'<td>'+pill(tfOf(t),'tf')+'</td><td>'+esc(alertSrc(t))+'</td><td>'+esc(gt(t))+'</td>'
     +'<td class="ts">'+esc(t.opened_ts_pt?ptTime(t.opened_ts_pt):'—')+'</td><td class="ts">'+esc(t.last_mark_ts_pt?ptTime(t.last_mark_ts_pt):'Awaiting first mark')+'</td>'
     +'<td>'+tags(t,d)+'</td></tr>';
  });
  return h+'</tbody></table></div>';
}
function kv(l,v,c){return '<div class="ltb-kv"><span>'+esc(l)+'</span><b class="'+(c||'')+'">'+v+'</b></div>';}
function activeCards(rows,d){
  return '<div class="ltb-cards">'+rows.map(function(t){
    var st=tradeMarkStale(t,d), u=unreal(t,d), q=num(t.remaining_contracts)!==null?t.remaining_contracts:t.contracts, sd=sideOf(t);
    return '<div class="ltb-card"><div class="ltb-ch"><span class="ins">'+esc(t.instrument||'—')+'</span> <span class="'+(sd==='BUY'?'buy':'sell')+'">'+esc(sd)+'</span> <span class="mut">×'+esc(q==null?'—':q)+'</span> '+pill(tfOf(t),'tf')+'<span class="sp"></span>'+tags(t,d)+'</div>'
     +'<div class="ltb-cg">'
     +kv('Entry',px(t.entry_price))+kv('Current',st||num(t.current_price)===null?'—':px(t.current_price))
     +kv('Unrl pts',u.pts,cls(t.unrealized_pts))+kv('Unrl $',u.usd,cls(t.option_mark_unavailable?null:t.unrealized_usd))
     +kv('Stop',px(t.stop_price))+kv('Stop dist',stopDist(t))
     +kv('Risk',usd(t.risk_usd))+kv('MAE / MFE',maemfe(t))
     +'</div><div class="ltb-cf">'+esc(alertSrc(t))+(gt(t)!=='—'?' · '+esc(gt(t)):'')+'<br>Opened '+esc(t.opened_ts_pt?ptTime(t.opened_ts_pt):'—')+'<br>Last mark '+esc(t.last_mark_ts_pt?ptTime(t.last_mark_ts_pt):'Awaiting first mark')+'</div></div>';
  }).join('')+'</div>';
}

function closedOutcome(t){
  var s=String(t.status||t.outcome||t.close_reason||t.exit_reason||'').toLowerCase();
  if(t.stopped_out===true||/stop/.test(s)) return ['STOPPED OUT','so'];
  return ['CLOSED','cl'];
}
function exitOf(t){var v=num(t.exit_price); if(v===null) v=num(t.close_price); if(v===null) v=num(t.exit); return v;}
function closedTime(t){return t.closed_ts_pt||t.exit_ts_pt||t.close_ts_pt||t.closed_at_pt||null;}
function closedTable(rows){
  var h='<div class="ltb-tw ux-tw"><table class="ltb-t"><thead><tr><th>Instrument</th><th>Side</th><th class="r">Qty</th><th class="r">Entry</th><th class="r">Exit</th><th class="r">Realized $</th><th class="r">R</th><th>TF</th><th>Alert · Source</th><th>Grade / Tier</th><th>Opened (PT)</th><th>Closed (PT)</th><th>Outcome</th></tr></thead><tbody>';
  rows.forEach(function(t){
    var o=closedOutcome(t), r=num(t.r_multiple);
    h+='<tr><td class="ins">'+esc(t.instrument||'—')+'</td><td class="'+(sideOf(t)==='BUY'?'buy':'sell')+'">'+esc(sideOf(t))+'</td><td class="r">'+esc(t.contracts==null?'—':t.contracts)+'</td>'
     +'<td class="r">'+px(t.entry_price)+'</td><td class="r">'+px(exitOf(t))+'</td><td class="r '+cls(t.realized_pnl_usd)+'">'+(t.option_mark_unavailable&&num(t.realized_pnl_usd)===null?'—':usd(t.realized_pnl_usd,true))+'</td>'
     +'<td class="r '+cls(r)+'">'+(r===null?'—':(r>0?'+':'')+r.toFixed(2)+'R')+'</td><td>'+pill(tfOf(t),'tf')+'</td><td>'+esc(alertSrc(t))+'</td><td>'+esc(gt(t))+'</td>'
     +'<td class="ts">'+esc(t.opened_ts_pt?ptTime(t.opened_ts_pt):'—')+'</td><td class="ts">'+esc(closedTime(t)?ptTime(closedTime(t)):'—')+'</td><td>'+pill(o[0],o[1])+(t.option_mark_unavailable?' '+pill('Underlying only','uo'):'')+'</td></tr>';
  });
  return h+'</tbody></table></div>';
}
function closedCards(rows){
  return '<div class="ltb-cards">'+rows.map(function(t){
    var o=closedOutcome(t), sd=sideOf(t), r=num(t.r_multiple);
    return '<div class="ltb-card"><div class="ltb-ch"><span class="ins">'+esc(t.instrument||'—')+'</span> <span class="'+(sd==='BUY'?'buy':'sell')+'">'+esc(sd)+'</span> <span class="mut">×'+esc(t.contracts==null?'—':t.contracts)+'</span> '+pill(tfOf(t),'tf')+'<span class="sp"></span>'+pill(o[0],o[1])+'</div>'
     +'<div class="ltb-cg">'+kv('Entry',px(t.entry_price))+kv('Exit',px(exitOf(t)))+kv('Realized $',usd(t.realized_pnl_usd,true),cls(t.realized_pnl_usd))+kv('R',r===null?'—':(r>0?'+':'')+r.toFixed(2)+'R',cls(r))+'</div>'
     +'<div class="ltb-cf">'+esc(alertSrc(t))+'<br>Opened '+esc(t.opened_ts_pt?ptTime(t.opened_ts_pt):'—')+'<br>Closed '+esc(closedTime(t)?ptTime(closedTime(t)):'—')+'</div></div>';
  }).join('')+'</div>';
}

function render(){
  var d=state.data;
  var disc=d&&typeof d.disclaimer==='string'&&d.disclaimer.trim()?d.disclaimer.trim():'SIMULATED '+PWD+' LEDGER — NOT LIVE TRADING';
  var head='<div class="ltb-banner"><span class="ltb-pb">'+PWD+'</span><span class="ltb-dt">'+esc(disc)+'</span><span class="ltb-ro">READ-ONLY</span><span class="sp"></span>'
    +'<span class="ltb-feed" id="ltb-feed">'+(state.failed?(d?'Feed temporarily unavailable · showing last update':'Feed temporarily unavailable'):(d?'Auto-refresh 30s':''))+'</span>'
    +'<button type="button" class="ltb-rf" id="ltb-rf" aria-label="Refresh now">↻ Refresh</button></div>';
  var note='<p class="ltb-note">Simulated 1-minute marks (~10m delayed futures feed; RTH-only index; ETF underlying only). Not live brokerage fills.</p>';
  if(!d){
    root.innerHTML=head+note+'<p class="ltb-empty">'+(state.failed?'Feed temporarily unavailable.':'Loading ledger…')+'</p>';
    bind(); return;
  }
  var act=list(d.active_trades).filter(inTf), clo=list(d.recent_closed).filter(inTf);
  var qStale=d.quotes&&typeof d.quotes==='object'&&Object.keys(d.quotes).some(function(k){return quoteStale(k,d.quotes[k]);});
  var anyStale=qStale||list(d.active_trades).some(function(t){return tradeMarkStale(t,d);})||list(d.options_active_trades).some(function(t){return tradeMarkStale(t,d);});
  var h=head;
  if(anyStale) h+='<div class="ltb-stalebar">'+pill('DELAYED · MARK STALE','st')+' One or more marks or quotes are older than the feed delay window.</div>';
  var opts=hasOpts(d);
  h+=note+renderQuotes(d)+renderKpis(d,opts)+renderTfs(d);
  if(opts){
    var oa=list(d.options_active_trades).filter(inTf), oc=list(d.options_recent_closed).filter(inTf);
    var sfx=state.tf!=='ALL'?' · '+state.tf:'';
    h+='<div class="ltb-opt"><h2 class="ltb-h">OPEN OPTIONS <span>'+oa.length+esc(sfx)+' · live contract marks</span></h2>';
    if(!oa.length) h+='<p class="ltb-empty">'+(state.tf==='ALL'?'No open options right now.':'No open options on '+esc(state.tf)+'.')+'</p>';
    else h+=optOpenTable(oa)+optOpenCards(oa);
    h+='<h2 class="ltb-h">RECENT CLOSED OPTIONS <span>'+oc.length+esc(sfx)+'</span></h2>';
    if(!oc.length) h+='<p class="ltb-empty">'+(state.tf==='ALL'?'No closed options yet.':'No closed options on '+esc(state.tf)+'.')+'</p>';
    else h+=optClosedTable(oc)+optClosedCards(oc);
    h+='</div>';
  }
  h+='<h2 class="ltb-h">'+(opts?'SIMULATED ':'')+'ACTIVE TRADES <span>'+act.length+(state.tf!=='ALL'?' · '+state.tf:'')+'</span></h2>';
  if(!act.length) h+='<p class="ltb-empty">'+(state.tf==='ALL'?'No open trades right now.':'No open trades on '+state.tf+'.')+'</p>';
  else h+=activeTable(act,d)+activeCards(act,d);
  h+='<h2 class="ltb-h">'+(opts?'SIMULATED ':'')+'RECENT CLOSED / STOPPED OUT <span>'+clo.length+(state.tf!=='ALL'?' · '+state.tf:'')+'</span></h2>';
  if(!clo.length) h+='<p class="ltb-empty">'+(state.tf==='ALL'?'No closed or stopped-out trades yet.':'No closed or stopped-out trades on '+state.tf+'.')+'</p>';
  else h+=closedTable(clo)+closedCards(clo);
  root.innerHTML=h; bind();
}
function bind(){
  var b=document.getElementById('ltb-rf'); if(b) b.onclick=function(){load(true);};
  root.querySelectorAll('.ltb-tf').forEach(function(x){x.onclick=function(){state.tf=x.getAttribute('data-tf');render();};});
}
function schedule(){clearTimeout(state.timer); if(document.hidden) return; state.timer=setTimeout(function(){load(false);},POLL);}
function load(manual){
  if(state.busy) return; state.busy=true;
  var rf=document.getElementById('ltb-rf'); if(rf) rf.disabled=true;
  var ac=('AbortController' in window)?new AbortController():null;
  var to=setTimeout(function(){if(ac) ac.abort();},TIMEOUT);
  fetch(URL_,{cache:'no-store',signal:ac?ac.signal:undefined}).then(function(r){if(!r.ok) throw r.status; return r.json();}).then(function(d){
    if(!d||d.ok===false||typeof d!=='object') throw 0;
    state.data=d; state.failed=false; state.lastOk=Date.now();
  }).catch(function(){ state.failed=true; }).then(function(){
    clearTimeout(to); state.busy=false; render(); schedule();
  });
}
document.addEventListener('visibilitychange',function(){ if(document.hidden){clearTimeout(state.timer);} else {load(false);} });
render(); load(false);
})();
