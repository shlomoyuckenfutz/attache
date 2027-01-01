/* AB-41 read-only live ledger board for /live-trades/. Polls the public read-only feed. No admin calls, no tokens. */
(function(){
'use strict';
function safeRT(){ try { return window.AttacheFuturesRT || null; } catch (e) { return null; } }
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
function stripQuoteStale(sym,q,nowMs){
  if(!q||typeof q!=='object') return true;
  if(q.stale===true||q.fallback===true) return true;
  var now=nowMs||Date.now(), p=ptParts(now);
  if(isFutSym(sym)) {
    if(!isFutOpen(p)) return true;
    var RT=window.AttacheFuturesRT;
    var fs=String(sym||'').trim().toUpperCase().replace('=F','');
    if(RT&&RT.rootOf(fs)){
      var ft=parseTsMs(q.quote_ts_utc||q.quote_ts_pt);
      return !RT.cmeOpen(now)||ft===null||q.stale!==false||q.fallback!==false||ft>now+60000||now-ft>20000;
    }
    return quoteStale(sym,q,now);
  }
  var ts=parseTsMs(q.quote_ts_utc||q.quote_ts_pt);
  if(ts===null) return true;
  var tp=ptParts(ts), age=now-ts;
  var rth=function(x){return x.wd>=1&&x.wd<=5&&!HOL[x.iso]&&x.mins>=390&&x.mins<780;};
  if(!rth(p)||!rth(tp)||tp.iso!==p.iso||age < -60000) return true;
  return !(age<=60000||(q.stale===false&&q.fallback===false));
}
function renderQuotes(d,nowMs){
  if(!d||!d.quotes||typeof d.quotes!=='object') return '';
  var keys=['/MES','/MNQ','SPX','SPY','QQQ'].filter(function(k){return d.quotes[k];});
  Object.keys(d.quotes).forEach(function(k){if(keys.indexOf(k)<0) keys.push(k);});
  if(!keys.length) return '';
  return '<div class="ltb-qs" aria-label="Feed quotes">'+keys.map(function(k){
    var q=d.quotes[k], st=stripQuoteStale(k,q,nowMs);
    var ts=q.quote_ts_pt?ptTime(q.quote_ts_pt):(q.quote_ts_utc?ptTime(q.quote_ts_utc):'—');
    return '<div class="ltb-q'+(st?' st':'')+'"><div class="ltb-qh"><span class="ins">'+esc(k)+'</span>'+(st?'':'<span class="ltb-pill ltb-lv">LIVE</span>')+'</div>'
      +'<div class="ltb-qp">'+px(q.price)+'</div>'
      +'<div class="ltb-qt">'+(st?'As of '+esc(ts):esc(ts))+'</div></div>';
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

/* AB-53 options ledger: live option contract marks, kept separate from the futures / underlying ledger. */
function hasOpts(d){return !!d && (Array.isArray(d.callout_active_trades)||Array.isArray(d.callout_recent_closed)||Array.isArray(d.options_active_trades)||Array.isArray(d.options_recent_closed)||(!!d.options_summary&&typeof d.options_summary==='object'));}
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
  if(t.callout&&num(t.callout_return_pct)!==null)return num(t.callout_return_pct);
  var e=num(t.entry_price), x=exitOf(t), q=num(t.contracts), r=num(t.realized_pnl_usd);
  if(r===null||e===null||q===null||!e||!q) return null;
  return r/(Math.abs(e)*q*100)*100;
}
function oStatus(t,d){
  if(num(t.current_price)===null) return ['Awaiting mark','aw'];
  if(tradeMarkStale(t,d)) return ['Stale','st'];
  return ['Live mark','lv'];
}
function oTags(t,d){var st=oStatus(t,d); var h=pill(st[0],st[1]); return h;}
function oReason(t){
  if(t.callout)return coReason(t);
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

/* Whitelist public trade fields; caller and source details never enter the board. */
function coReasonCode(s){
  if(/trail/.test(s))return 'trail_stop';
  if(/(^|_)(be|breakeven|break_even)(_|$)/.test(s))return 'be_stop';
  if(/(^|_)(tp[123]?|t[123]|targets?|take_profit)(_|$)/.test(s))return 'target';
  if(/time/.test(s))return 'time_stop';
  if(/stop|(^|_)(sl|stopped)(_|$)/.test(s))return 'stop';
  if(/manual/.test(s))return 'manual';
  if(/^expir/.test(s))return 'expired';
  if(/^(eod|session_close|session_end|end_of_day)$/.test(s))return 'session_close';
  return 'closed';
}
function coReason(t){
  switch(t.close_reason?coReasonCode(String(t.close_reason).toLowerCase()):''){
    case 'trail_stop':return ['Trail stop','so'];
    case 'be_stop':return ['Breakeven stop','be'];
    case 'stop':return ['Stop','so'];
    case 'target':return ['Target','lv'];
    case 'time_stop':return ['Time stop','cl'];
    case 'manual':return ['Manual close','cl'];
    case 'expired':return ['Expired','cl'];
    case 'session_close':return ['Session close','cl'];
    default:return ['Closed','cl'];
  }
}
function normalizeCallout(c){
  var pick=function(a,b){return a!==undefined&&a!==null?a:(b!==undefined?b:null);};
  var sym=String(c.instrument||c.underlying||c.ticker||'').toUpperCase();
  var side=String(c.side||c.direction||'').toUpperCase();
  var type=/PUT/.test(side)||side==='P'?'P':'C';
  var expiry=String(c.expiry||'').replace(/-/g,'');
  var strike=num(c.strike);
  var contract='';
  if(/^[A-Z][A-Z0-9.]{0,5}$/.test(sym)&&/^\d{8}$/.test(expiry)&&strike!==null&&strike>=0)
    contract=(sym==='SPX'?'SPXW':sym)+expiry.slice(2)+type+String(Math.round(strike*1000)).padStart(8,'0');
  var reason=String(c.close_reason||c.exit_reason||c.exit_basis||'').trim().toLowerCase().replace(/[\s-]+/g,'_');
  var safeReason=reason?coReasonCode(reason):null;
  var t={
    callout:true, id:String(pick(c.trade_id,c.id)||''), trade_id:c.trade_id, status:String(c.status||''),
    instrument:sym, underlying:sym, option_symbol:contract,
    direction:'BUY', contracts:num(pick(c.contracts,c.qty)),
    remaining_contracts:num(pick(c.remaining_contracts,c.remaining_qty)),
    entry_price:num(pick(c.entry_price,c.entry)), exit_price:num(pick(c.exit_price,c.exit)),
    realized_pnl_usd:num(c.realized_pnl_usd), current_price:num(c.current_price),
    unrealized_usd:num(c.unrealized_usd), close_reason:safeReason,
    opened_ts_pt:c.opened_ts_pt||null, closed_ts_pt:c.closed_ts_pt||null,
    last_mark_ts_pt:c.last_mark_ts_pt||null,
    stop_price:num(pick(c.stop_price,pick(c.stop,c.sl))), box_tf:c.box_tf||null
  };
  var levels=coFields(c);
  t.option_type=type;
  t.underlying_entry=coFirst(levels,['underlying_entry','underlying_entry_price','entry_underlying']);
  t.underlying_stop=coFirst(levels,['underlying_stop','underlying_stop_price','underlying_sl','spx_stop','spx_stop_price']);
  t.stop_price=coFirst(levels,['stop_price','stop','sl','stop_loss','stop_loss_price','current_stop','current_stop_price']);
  if(t.stop_price===null)t.stop_price=t.underlying_stop;
  t.callout_targets=coTargets(levels,false);
  t.underlying_targets=coTargets(levels,true);
  if(!t.callout_targets.length)t.callout_targets=t.underlying_targets.slice();
  var stage=num(c.tp_stage), hits=[];
  if(stage!==null) for(var i=1;i<=Math.min(3,stage);i++) hits.push('tp'+i);
  if(Array.isArray(c.tp_hits)) c.tp_hits.forEach(function(h){var m=String(h).toLowerCase().match(/^tp([123])(?:_hit)?$/);if(m&&hits.indexOf('tp'+m[1])<0)hits.push('tp'+m[1]);});
  t.tp_hits=hits;
  var fills=Array.isArray(c.partial_exits)?c.partial_exits:(Array.isArray(c.trims)?c.trims:[]);
  t.partial_exits=list(fills).map(function(f){
    return {contracts:num(pick(f.contracts,f.qty)),exit_price:num(pick(f.exit_price,pick(f.price,f.exit))),pct:num(f.pct)};
  });
  t.callout_return_pct=num(c.return_pct);
  return t;
}
function prepareCallouts(d){
  ['callout_active_trades','callout_recent_closed'].forEach(function(k){
    if(Object.prototype.hasOwnProperty.call(d,k)){
      var seen={};
      d[k]=list(d[k]).map(normalizeCallout).filter(function(t){
        if(!t.id)return true;
        if(seen[t.id])return false;
        seen[t.id]=true;return true;
      });
    }
  });
  /* Every new entry has its own trade id; the same contract can be traded again. */
  var active={};
  list(d.callout_active_trades).forEach(function(t){if(t.id&&t.status!=='pending_entry')active[t.id]=true;});
  if(Array.isArray(d.callout_recent_closed))d.callout_recent_closed=d.callout_recent_closed.filter(function(t){return !t.id||!active[t.id];});
}
function calloutChartRows(d){
  return d ? calloutRows(d,false).filter(function(t){ var tab=tabOf(t.underlying); return !!tab && TABS.indexOf(tab)>=0 && isEqTab(tab); }) : [];
}
function coLevel(v){
  if(v && typeof v==='object' && !Array.isArray(v)){
    for(var i=0,ks=['price','premium','value','level'];i<ks.length;i++){
      var x=num(typeof v[ks[i]]==='object'?null:v[ks[i]]);
      if(x!==null&&x>0)return x;
    }
    return null;
  }
  if(typeof v!=='number'&&typeof v!=='string')return null;
  var n=num(v);return n!==null&&n>0?n:null;
}
function coFields(c){
  var out={};
  ['levels','risk', 'premium_levels'].forEach(function(k){if(c[k]&&typeof c[k]==='object'&&!Array.isArray(c[k]))Object.assign(out,c[k]);});
  Object.keys(c).forEach(function(k){if(c[k]!==null&&c[k]!==undefined&&c[k]!=='')out[k]=c[k];});
  return out;
}
function coFirst(c,keys){
  for(var i=0;i<keys.length;i++){var n=coLevel(c[keys[i]]);if(n!==null)return n;}
  return null;
}
function coTargets(c,underlying){
  var groups=underlying
    ? ['underlying_targets','underlying_target','underlying_target_price','underlying_tp','underlying_tp1','underlying_tp2','underlying_tp3','underlying_t1_price','underlying_t2_price','underlying_t3_price']
    : ['targets','tp','tps','tp1','tp2','tp3','t1','t2','t3','t1_price','t2_price','t3_price','tp1_price','tp2_price','tp3_price','target','target_price','take_profit','take_profit_price','next_tp_price'];
  var out=[];
  function add(v){
    if(Array.isArray(v)){v.forEach(add);return;}
    if(v&&typeof v==='object'){
      if(underlying){
        var u=coFirst(v,['underlying_price','underlying_target','underlying_target_price']);
        if(u!==null){if(out.indexOf(u)<0)out.push(u);return;}
      }
      var n=coLevel(v);
      if(n===null){
        ['tp1','tp2','tp3','t1','t2','t3','first_target','second_target','third_target','next_level'].forEach(function(k){if(v[k]!==undefined)add(v[k]);});
        return;
      }
    }
    var x=coLevel(v);if(x!==null&&out.indexOf(x)<0)out.push(x);
  }
  groups.forEach(function(k){if(c[k]!==undefined&&c[k]!==null)add(c[k]);});
  if(underlying&&Array.isArray(c.targets))c.targets.forEach(function(v){
    if(v&&typeof v==='object'){var n=coFirst(v,['underlying_price','underlying_target','underlying_target_price']);if(n!==null&&out.indexOf(n)<0)out.push(n);}
  });
  return out.slice(0,5);
}
function coTargetsText(t){
  var a=Array.isArray(t.callout_targets)?t.callout_targets:[];
  return a.length?a.map(px).join(' / '):'—';
}

function calloutRows(d,closed){
  var existing=list(d[closed?'options_recent_closed':'options_active_trades']);
  var ids={};
  existing.forEach(function(t){if(t.id!=null)ids[String(t.id)]=true;});
  return list(d[closed?'callout_recent_closed':'callout_active_trades']).filter(function(t){
    return t.callout&&!ids[String(t.id)]&&(closed||t.status!=='pending_entry');
  });
}
function calloutAttr(t){return t.callout?' data-callout="'+esc(t.id)+'"':'';}
function updateCalloutLists(){
  var d=state.data;if(!d)return;
  var byId={};
  list(d.callout_active_trades).forEach(function(t){byId[String(t.id)]=t;});
  root.querySelectorAll('[data-callout]').forEach(function(el){
    var t=byId[el.getAttribute('data-callout')];if(!t)return;
    var m=live.positions[String(t.id)];
    var fresh=!!(m&&liveMarkFresh(m,t.instrument));
    var p=fresh?m.p:null, e=num(t.entry_price), q=remOf(t);
    var u=p!==null?(m.usd!==null&&m.usd!==undefined?m.usd:(e!==null&&q!==null?(p-e)*q*100:null)):null;
    var pct=p!==null&&e!==null&&e!==0?(p-e)/Math.abs(e)*100:null;
    var set=function(node,text,color){
      if(!node)return;
      if(node.textContent!==text)node.textContent=text;
      if(color)node.className=color(node.className);
    };
    var color=function(c){return c.replace(/\b(up|dn)\b/g,'').trim()+(cls(u)?' '+cls(u):'');};
    var status=fresh?'Live mark':(m||num(t.current_price)!==null?'Stale':'Awaiting mark');
    var tag='<span class="ltb-pill ltb-'+(fresh?'lv':(status==='Stale'?'st':'aw'))+'">'+status+'</span>';
    var stamp=fresh?clockPT(m.t):((m&&m.t)?asOfTxt(m.t):(t.last_mark_ts_pt?ptTime(t.last_mark_ts_pt):'Awaiting first mark'));
    if(el.tagName==='TR'){
      var cells=el.children;
      set(cells[4],px(p));set(cells[5],usd(u,true),color);set(cells[6],pctTxt(pct),color);
      var extra=cells.length>13?1:0;
      set(cells[11+extra],stamp);
      if(cells[12+extra].innerHTML!==tag)cells[12+extra].innerHTML=tag;
    }else{
      var fields={};
      el.querySelectorAll('.ltb-cg .ltb-kv').forEach(function(k){var a=k.querySelector('span');if(a)fields[a.textContent]=k.querySelector('b');});
      set(fields['Live mark'],px(p));set(fields['Unrl $'],usd(u,true),color);set(fields['Unrl %'],pctTxt(pct),color);
      var head=el.querySelector('.ltb-ch');
      if(head){var last=head.lastElementChild;if(last&&last.classList.contains('ltb-pill')&&last.outerHTML!==tag)last.outerHTML=tag;}
      var foot=el.querySelector('.ltb-cf');
      if(foot){var html=esc(occRaw(t)||'—')+'<br>Opened '+esc(t.opened_ts_pt?ptTime(t.opened_ts_pt):'—')+'<br>Last mark '+esc(stamp);if(foot.innerHTML!==html)foot.innerHTML=html;}
    }
  });
}

function optOpenTable(rows){
  var showTargets=rows.some(function(t){return t.callout&&Array.isArray(t.callout_targets)&&t.callout_targets.length;});
  var h='<div class="ltb-tw ux-tw"><table class="ltb-t"><thead><tr>'
   +'<th>Contract</th><th>Side</th><th class="r">Qty</th><th class="r">Entry</th><th class="r">Live mark</th><th class="r">Unrl $</th><th class="r">Unrl %</th><th class="r">Realized $</th><th class="r">Stop</th>'+(showTargets?'<th class="r">Target</th>':'')+'<th>TF</th><th>Opened (PT)</th><th>Last mark (PT)</th><th>Status</th>'
   +'</tr></thead><tbody>';
  rows.forEach(function(t){
    var sd=sideOf(t), u=num(t.current_price)===null?null:num(t.unrealized_usd), p=oUnrlPct(t), rz=num(t.realized_pnl_usd);
    h+='<tr'+ltOptionAttr(t)+'><td class="ins" title="'+esc(occRaw(t))+'">'+esc(occLabel(t))+'</td><td class="'+(sd==='BUY'?'buy':'sell')+'">'+esc(sd)+'</td><td class="r">'+esc(oQtyTxt(t,false))+'</td>'
     +'<td class="r">'+px(t.entry_price)+'</td><td class="r">'+(num(t.current_price)===null?'<span class="mut">—</span>':px(t.current_price))+'</td>'
     +'<td class="r '+cls(u)+'">'+usd(u,true)+'</td><td class="r '+cls(p)+'">'+pctTxt(p)+'</td>'
     +'<td class="r '+cls(rz)+'">'+(rz===null||rz===0?'<span class="mut">'+(rz===0?'$0':'—')+'</span>':usd(rz,true))+'</td>'
     +'<td class="r">'+px(t.stop_price)+'</td>'+(showTargets?'<td class="r">'+(t.callout?coTargetsText(t):'—')+'</td>':'')+'<td>'+pill(tfOf(t),'tf')+'</td>'
     +'<td class="ts">'+esc(t.opened_ts_pt?ptTime(t.opened_ts_pt):'—')+'</td><td class="ts">'+esc(t.last_mark_ts_pt?ptTime(t.last_mark_ts_pt):'Awaiting first mark')+'</td>'
     +'<td>'+oTags(t)+'</td></tr>';
  });
  return h+'</tbody></table></div>';
}
function optOpenCards(rows){
  return '<div class="ltb-cards">'+rows.map(function(t){
    var sd=sideOf(t), u=num(t.current_price)===null?null:num(t.unrealized_usd), p=oUnrlPct(t), rz=num(t.realized_pnl_usd);
    return '<div class="ltb-card"'+ltOptionAttr(t)+'><div class="ltb-ch"><span class="ins" title="'+esc(occRaw(t))+'">'+esc(occLabel(t))+'</span> <span class="'+(sd==='BUY'?'buy':'sell')+'">'+esc(sd)+'</span> <span class="mut">×'+esc(oQtyTxt(t,false))+'</span> '+pill(tfOf(t),'tf')+'<span class="sp"></span>'+oTags(t)+'</div>'
     +'<div class="ltb-cg">'
     +kv('Entry',px(t.entry_price))+kv('Live mark',num(t.current_price)===null?'—':px(t.current_price))
     +kv('Unrl $',usd(u,true),cls(u))+kv('Unrl %',pctTxt(p),cls(p))
     +kv('Realized $',rz===null?'—':usd(rz,true),cls(rz))+kv('Stop',px(t.stop_price))
     +(t.callout&&t.callout_targets&&t.callout_targets.length?kv('Target',coTargetsText(t)):'')
     +'</div><div class="ltb-cf">'+esc(occRaw(t)||'—')+'<br>Opened '+esc(t.opened_ts_pt?ptTime(t.opened_ts_pt):'—')+'<br>Last mark '+esc(t.last_mark_ts_pt?ptTime(t.last_mark_ts_pt):'Awaiting first mark')+'</div></div>';
  }).join('')+'</div>';
}
function optClosedTable(rows){
  var h='<div class="ltb-tw ux-tw"><table class="ltb-t"><thead><tr><th>Contract</th><th>Side</th><th class="r">Qty</th><th class="r">Entry</th><th class="r">Exit</th><th class="r">Realized $</th><th class="r">Realized %</th><th>TF</th><th>Opened (PT)</th><th>Closed (PT)</th><th>Close reason</th></tr></thead><tbody>';
  rows.forEach(function(t){
    var sd=sideOf(t), rz=num(t.realized_pnl_usd), p=oRealPct(t), rs=oReason(t);
    h+='<tr'+coClosedAttr(t)+'><td class="ins" title="'+esc(occRaw(t))+'">'+esc(occLabel(t))+'</td><td class="'+(sd==='BUY'?'buy':'sell')+'">'+esc(sd)+'</td><td class="r">'+esc(oQtyTxt(t,true))+'</td>'
     +'<td class="r">'+px(t.entry_price)+'</td><td class="r">'+px(exitOf(t))+'</td><td class="r '+cls(rz)+'">'+usd(rz,true)+'</td><td class="r '+cls(p)+'">'+pctTxt(p)+'</td>'
     +'<td>'+pill(tfOf(t),'tf')+'</td><td class="ts">'+esc(t.opened_ts_pt?ptTime(t.opened_ts_pt):'—')+'</td><td class="ts">'+esc(closedTime(t)?ptTime(closedTime(t)):'—')+'</td><td>'+pill(rs[0],rs[1])+tlClosedDetails(t,'opttable')+'</td></tr>';
  });
  return h+'</tbody></table></div>';
}
function optClosedCards(rows){
  return '<div class="ltb-cards">'+rows.map(function(t){
    var sd=sideOf(t), rz=num(t.realized_pnl_usd), p=oRealPct(t), rs=oReason(t);
    return '<div class="ltb-card"'+coClosedAttr(t)+'><div class="ltb-ch"><span class="ins" title="'+esc(occRaw(t))+'">'+esc(occLabel(t))+'</span> <span class="'+(sd==='BUY'?'buy':'sell')+'">'+esc(sd)+'</span> <span class="mut">×'+esc(oQtyTxt(t,true))+'</span> '+pill(tfOf(t),'tf')+'<span class="sp"></span>'+pill(rs[0],rs[1])+'</div>'
     +'<div class="ltb-cg">'+kv('Entry',px(t.entry_price))+kv('Exit',px(exitOf(t)))+kv('Realized $',usd(rz,true),cls(rz))+kv('Realized %',pctTxt(p),cls(p))+'</div>'
     +'<div class="ltb-cf">'+esc(occRaw(t)||'—')+'<br>Opened '+esc(t.opened_ts_pt?ptTime(t.opened_ts_pt):'—')+'<br>Closed '+esc(closedTime(t)?ptTime(closedTime(t)):'—')+'</div>'+tlClosedDetails(t,'card')+'</div>';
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
  var P='';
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
  return grp('OPTIONS · CONTRACT MARKS','option premium P/L · kept separate from the futures / underlying ledger',renderOptKpis(d),'ltb-grp-opt')
    +grp('FUTURES / UNDERLYING','underlying-only rows carry no option P/L',grid,'ltb-grp-fut');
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
  if(tradeMarkStale(t,d)) return {pts:pts(t.unrealized_pts,true),usd:t.option_mark_unavailable?'—':usd(t.unrealized_usd,true),note:'stale mark',stale:true};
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
function tags(t,d){var st=statusOf(t,d);var h=pill(st[0],st[1]); return h;}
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
     +'<td class="r">'+px(t.entry_price)+'</td><td class="r">'+(num(t.current_price)===null?'<span class="mut">—</span>':(st?'<span class="mut">'+px(t.current_price)+'</span>':px(t.current_price)))+'</td>'
     +'<td class="r '+(st?'mut':cls(t.unrealized_pts))+'">'+u.pts+'</td><td class="r '+(st?'mut':cls(t.option_mark_unavailable?null:t.unrealized_usd))+'">'+u.usd+'</td>'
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
     +kv('Entry',px(t.entry_price))+kv('Current',num(t.current_price)===null?'—':(st?'<span class="mut">'+px(t.current_price)+'</span>':px(t.current_price)))
     +kv('Unrl pts',u.pts,st?'mut':cls(t.unrealized_pts))+kv('Unrl $',u.usd,st?'mut':cls(t.option_mark_unavailable?null:t.unrealized_usd))
     +kv('Stop',px(t.stop_price))+kv('Stop dist',stopDist(t))
     +kv('Risk',usd(t.risk_usd))+kv('MAE / MFE',maemfe(t))
     +'</div><div class="ltb-cf">'+esc(alertSrc(t))+(gt(t)!=='—'?' · '+esc(gt(t)):'')+'<br>Opened '+esc(t.opened_ts_pt?ptTime(t.opened_ts_pt):'—')+'<br>Last mark '+esc(t.last_mark_ts_pt?ptTime(t.last_mark_ts_pt):'Awaiting first mark')+'</div></div>';
  }).join('')+'</div>';
}

function closedOutcome(t){
 if(t.callout)return coReason(t);
 var eb=String(t.exit_basis||'').toLowerCase();
 if(eb){
  if(/time/.test(eb)) return ['TIME STOP','cl'];
  if(/tp|target/.test(eb)) return ['TARGET','lv'];
  if(/stop/.test(eb)) return ['STOP','so'];
 }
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
    h+='<tr'+coClosedAttr(t)+'><td class="ins">'+esc(t.callout?occLabel(t):(t.instrument||'—'))+'</td><td class="'+(sideOf(t)==='BUY'?'buy':'sell')+'">'+esc(sideOf(t))+'</td><td class="r">'+esc(t.contracts==null?'—':t.contracts)+'</td>'
     +'<td class="r">'+px(t.entry_price)+'</td><td class="r">'+px(exitOf(t))+'</td><td class="r '+cls(t.realized_pnl_usd)+'">'+(t.option_mark_unavailable&&num(t.realized_pnl_usd)===null?'—':usd(t.realized_pnl_usd,true))+'</td>'
     +'<td class="r '+cls(r)+'">'+(r===null?'—':(r>0?'+':'')+r.toFixed(2)+'R')+'</td><td>'+pill(tfOf(t),'tf')+'</td><td>'+esc(alertSrc(t))+'</td><td>'+esc(gt(t))+'</td>'
     +'<td class="ts">'+esc(t.opened_ts_pt?ptTime(t.opened_ts_pt):'—')+'</td><td class="ts">'+esc(closedTime(t)?ptTime(closedTime(t)):'—')+'</td><td>'+pill(o[0],o[1])+(t.option_mark_unavailable?' '+pill('Underlying only','uo'):'')+tlClosedDetails(t,'table')+'</td></tr>';
  });
  return h+'</tbody></table></div>';
}
function closedCards(rows){
  return '<div class="ltb-cards">'+rows.map(function(t){
    var o=closedOutcome(t), sd=sideOf(t), r=num(t.r_multiple);
    return '<div class="ltb-card"'+coClosedAttr(t)+'><div class="ltb-ch"><span class="ins">'+esc(t.callout?occLabel(t):(t.instrument||'—'))+'</span> <span class="'+(sd==='BUY'?'buy':'sell')+'">'+esc(sd)+'</span> <span class="mut">×'+esc(t.contracts==null?'—':t.contracts)+'</span> '+pill(tfOf(t),'tf')+'<span class="sp"></span>'+pill(o[0],o[1])+'</div>'
     +'<div class="ltb-cg">'+kv('Entry',px(t.entry_price))+kv('Exit',px(exitOf(t)))+kv('Realized $',usd(t.realized_pnl_usd,true),cls(t.realized_pnl_usd))+kv('R',r===null?'—':(r>0?'+':'')+r.toFixed(2)+'R',cls(r))+'</div>'
     +'<div class="ltb-cf">'+esc(alertSrc(t))+'<br>Opened '+esc(t.opened_ts_pt?ptTime(t.opened_ts_pt):'—')+'<br>Closed '+esc(closedTime(t)?ptTime(closedTime(t)):'—')+'</div>'+tlClosedDetails(t,'card')+'</div>';
  }).join('')+'</div>';
}

function render(){
  var d=state.data;
  var head='<div class="ltb-banner ltb-top"><span class="ltb-livedot" id="ltb-livedot"><i></i><span>LIVE TRADES</span></span><span class="ltb-ro">READ-ONLY</span><span class="sp"></span>'
    +'<span class="ltb-feed" id="ltb-feed">'+(state.failed?(d?'Feed unavailable · showing last update':'Feed unavailable'):(d&&d.updated_ts_pt?'Updated '+esc(ptTime(d.updated_ts_pt)):''))+'</span>'
    +'<button type="button" class="ltb-rf" id="ltb-rf" aria-label="Refresh now">↻ Refresh</button></div>';
  if(!d){
    root.innerHTML=head+'<p class="ltb-empty">'+(state.failed?'Feed unavailable.':'Loading trades…')+'</p>';
    bind(); return;
  }
  detectCloses(d);
  if(!selectedTab) setSelectedTab(pickDefaultTab(d));
  else if(typeof live!=='undefined'&&live&&!live.chartUserTab&&calloutChartRows(d).length&&!openByTab(d)[selectedTab]) setSelectedTab(pickDefaultTab(d));
  var act=list(d.active_trades).filter(inTf), clo=list(d.recent_closed).filter(inTf);
  var closedCallouts=calloutRows(d,true).filter(inTf).filter(function(t){
    return !list(d.recent_closed).some(function(x){return x.id!=null&&String(x.id)===String(t.id);});
  });
  if(closedCallouts.length)clo=clo.concat(closedCallouts).sort(function(a,b){return (parseTsMs(closedTime(b))||0)-(parseTsMs(closedTime(a))||0);});
  var h=head;
  h+='<div id="ltb-pos">'+renderPositions(d)+'</div>';
  h+=chartHtml();
  var opts=hasOpts(d);
  h+=renderQuotes(d)+renderKpis(d,opts)+renderTfs(d);
  if(opts){
    var oa=list(d.options_active_trades).concat(calloutRows(d,false)).filter(inTf), oc=list(d.options_recent_closed).concat(calloutRows(d,true)).filter(inTf);
    var sfx=state.tf!=='ALL'?' · '+state.tf:'';
    h+='<div class="ltb-opt"><h2 class="ltb-h">OPEN OPTIONS <span>'+oa.length+esc(sfx)+' · contract marks</span></h2>';
    if(!oa.length) h+='<p class="ltb-empty">'+(state.tf==='ALL'?'No open options right now.':'No open options on '+esc(state.tf)+'.')+'</p>';
    else h+=optOpenTable(oa)+optOpenCards(oa);
    h+='<h2 class="ltb-h">RECENT CLOSED OPTIONS <span>'+oc.length+esc(sfx)+'</span></h2>';
    if(!oc.length) h+='<p class="ltb-empty">'+(state.tf==='ALL'?'No closed options yet.':'No closed options on '+esc(state.tf)+'.')+'</p>';
    else h+=optClosedTable(oc)+optClosedCards(oc);
    h+='</div>';
  }
  h+='<h2 class="ltb-h">ACTIVE TRADES <span>'+act.length+(state.tf!=='ALL'?' · '+state.tf:'')+'</span></h2>';
  if(!act.length) h+='<p class="ltb-empty">'+(state.tf==='ALL'?'No open trades right now.':'No open trades on '+state.tf+'.')+'</p>';
  else h+=activeTable(act,d)+activeCards(act,d);
  h+='<h2 class="ltb-h">RECENT CLOSED / STOPPED OUT <span>'+clo.length+(state.tf!=='ALL'?' · '+state.tf:'')+'</span></h2>';
  if(!clo.length) h+='<p class="ltb-empty">'+(state.tf==='ALL'?'No closed or stopped-out trades yet.':'No closed or stopped-out trades on '+state.tf+'.')+'</p>';
  else h+=closedTable(clo)+closedCards(clo);
  /* Keep pointer capture and the same canvas if a feed refresh arrives mid-gesture. */
  var activeChart=tcActive()?document.getElementById('ltb-chart'):null;
  root.innerHTML=h;
  if(activeChart){
    var nextChart=document.getElementById('ltb-chart');
    if(nextChart)nextChart.replaceWith(activeChart);
  }
  bind(); bindChart(); updateLiveDom(); flatSync(); flatAsk();
}
function bind(){
  var b=document.getElementById('ltb-rf'); if(b) b.onclick=function(){load(true);};
  root.querySelectorAll('.ltb-tf').forEach(function(x){x.onclick=function(){state.tf=x.getAttribute('data-tf');render();};});
}
function schedule(){clearTimeout(state.timer); if(document.hidden) return; state.timer=setTimeout(function(){load(false);},FEED.boardPollMs);}
function boardSig(d){
  try {
    return [(d.active_trades||[]).length, (d.recent_closed||[]).length,
      (d.options_active_trades||[]).length, (d.callout_active_trades||[]).length,
      (d.callout_recent_closed||[]).length,
      (d.callout_active_trades||[]).map(function(t){ return t.id+':'+t.remaining_contracts+':'+t.stop_price; }).join(',')
    ].join('|');
  } catch (e) { return String(Date.now()); }
}
function load(manual){
  if(state.busy) return; state.busy=true;
  var rf=document.getElementById('ltb-rf'); if(rf) rf.disabled=true;
  var prevSig = state.sig || '', hadData = !!state.data;
  fetchBoard().then(function(d){
    if(!d||d.ok===false||typeof d!=='object') throw 0;
    prepareCallouts(d); if (typeof ltApplySizes === 'function') ltApplySizes(d); state.data=d; state.failed=false; state.lastOk=Date.now();
    state.sig = boardSig(d);
  }).catch(function(){ state.failed=true; }).then(function(){
    state.busy=false;
    var rf2=document.getElementById('ltb-rf'); if(rf2) rf2.disabled=false;
    if (!manual && hadData && !state.failed && state.sig === prevSig) {
      var fd=document.getElementById('ltb-feed');
      if(fd&&state.data&&state.data.updated_ts_pt) fd.textContent='Updated '+ptTime(state.data.updated_ts_pt);
      scheduleLiveDom();
    } else {
      render();
    }
    schedule();
    if(typeof FLAT!=='undefined'&&FLAT&&FLAT.refresh){FLAT.refresh=false;flatRefresh();}
  });
}
document.addEventListener('visibilitychange',function(){ if(document.hidden){clearTimeout(state.timer);} else {load(false);} });

/* ===== AB-57 in-position display: live marks, position cards, 1-minute trade chart ===== */
var LTP = window.__LT_PREVIEW__ || {};
var FEED = {
  /* One config spot for the trades feed. Trades Bot may rename the public board path:
     the board is read from boardPaths in order; a path that answers 404 is skipped for 5 minutes. */
  base: 'https://attache-trades-webhook.shlomoyuckenfutz.workers.dev',
  boardPaths: ['/public/live-board', '/public/' + 'pa' + 'per' + '-board'],
  /* Fast price feed v1.6.27: HTTP returns a full snapshot { ok, flat, updated_ts_utc, marks: {symbol: {price, quote_ts_utc, quote_ts_pt, stale}}, positions: [...] }.
     No WebSocket path is served by v1.6.27. mode: 'http', 'ws', 'auto' or 'off'. */
  marks: {
    path: '/public/live-marks', wsPath: '/public/live-marks/ws', mode: 'http', pollMs: 2200, timeoutMs: 6000, expireMs: 10000,
    fields: { marks: 'marks', positions: 'positions', price: ['price', 'p', 'mark'], time: ['quote_ts_utc', 'quote_ts_pt', 'ts_utc', 'ts', 't', 'time', 'updated_ts_utc'], stale: 'stale' }
  },
  tickWs: 'wss://attache-tick.shlomoyuckenfutz.workers.dev/v1/ws',
  barsUrl: '../command/data/cc_bars_full.json',
  barsPollMs: 60000,
  boardPollMs: 15000
};
if (LTP.base) FEED.base = LTP.base;
if (LTP.barsUrl) FEED.barsUrl = LTP.barsUrl;
if (LTP.tickWs) FEED.tickWs = LTP.tickWs;
if (LTP.marksMode) FEED.marks.mode = LTP.marksMode;

var live = {
  marks: {}, positions: {}, tickBars: {}, marksOk: false, marksMode: null, marksMissUntil: 0, marksWs: null, marksTimer: null,
  tick: {}, tickWs: null, bars: null, barsAt: 0, boardMiss: {}, chartTab: null, chartUserTab: false,
  follow: true, followTimer: null, drag: null, prevOpen: null, closedFlash: {}, prevMarks: {}, prevTrim: {},
  raf: 0, hover: null
};

/* The first loaded board chooses the tab; later renders keep the user's choice. */
var selectedTab = null;
function setSelectedTab(tab){
  selectedTab = tab;
  live.chartTab = tab;
}
root.addEventListener('click', function(e){
  var c = e.target && e.target.closest ? e.target.closest('#ltb-pos .pc-chip') : null;
  if (c && root.contains(c)) {
    var ct = c.getAttribute('data-goto');
    if (TABS.indexOf(ct) < 0) return;
    clearTimeout(live.followTimer);
    setSelectedTab(ct);
    live.chartUserTab = true; live.follow = true; live.viewEnd = null; live.drag = null;
    var cbox = document.getElementById('ltb-pos');
    if (cbox && state.data) { cbox.innerHTML = renderPositions(state.data); layoutRails(); flatSync(); }
    drawChart();
    return;
  }
  var b = e.target && e.target.closest ? e.target.closest('#ltb-chart .tc-tab') : null;
  if (!b || !root.contains(b)) return;
  var tab = b.getAttribute('data-tab');
  if (TABS.indexOf(tab) < 0) return;
  clearTimeout(live.followTimer);
  setSelectedTab(tab);
  live.chartUserTab = true; live.follow = true; live.viewEnd = null; live.drag = null;
  var box = document.getElementById('ltb-pos');
  if (box && state.data) { box.innerHTML = renderPositions(state.data); layoutRails(); flatSync(); }
  drawChart();
});

function tabOf(sym){
  var s = String(sym || '').toUpperCase().replace(/^\//, '').replace(/=F$/, '');
  if (s === 'MES' || s === 'ES') return 'MES';
  if (s === 'MNQ' || s === 'NQ') return 'MNQ';
  if (/^SPXW?/.test(s)) return 'SPX';
  if (s === 'SPY') return 'SPY';
  if (s === 'QQQ') return 'QQQ';
  return null;
}
function tradeTab(t){
  return tabOf(t.instrument) || tabOf(t.underlying) || tabOf(String(t.option_symbol || '').split(/\s|\d/)[0]);
}
var TAB_LABEL = { SPX: 'SPX', SPY: 'SPY', QQQ: 'QQQ', MNQ: '/MNQ', MES: '/MES' };
var TABS = ['SPX', 'SPY', 'QQQ', 'MNQ', 'MES'];
/* Futures bars: MES uses /ES and MNQ uses /NQ continuous 1-minute bars. */
var TAB_BARS = { MES: 'ES', MNQ: 'NQ', SPY: 'SPY', QQQ: 'QQQ', SPX: 'SPX' };
var eqData = { SPX: {}, SPY: {}, QQQ: {} };
function isEqTab(tab){ return tab === 'SPX' || tab === 'SPY' || tab === 'QQQ'; }
function eqNumber(v){
  if (typeof v !== 'number' && typeof v !== 'string') return null;
  if (typeof v === 'string' && !v.trim()) return null;
  var n = Number(v); return isFinite(n) ? n : null;
}
function eqTime(v){
  if (typeof v === 'number') {
    if (!isFinite(v) || v <= 0) return null;
    v = v < 1e12 ? v * 1000 : v;
    return isFinite(new Date(v).getTime()) ? v : null;
  }
  if (typeof v !== 'string' || !v.trim()) return null;
  var t = parseTsMs(v.trim());
  return t !== null && isFinite(t) && isFinite(new Date(t).getTime()) ? t : null;
}
function eqRth(t){
  if (!t) return false;
  var p = ptParts(t);
  return p.wd >= 1 && p.wd <= 5 && !HOL[p.iso] && p.mins >= 390 && p.mins < 780;
}
function eqQuote(tab, d){
  d = d || state.data;
  var q = d && d.quotes && typeof d.quotes === 'object' ? d.quotes[tab] : null;
  if (!q || typeof q !== 'object') return null;
  var p = eqNumber(q.price); if (p === null || p <= 0) return null;
  var t = eqTime(q.quote_ts_pt);
  if (t === null) t = eqTime(q.quote_ts_utc);
  var now = Date.now();
  var fresh = !!(t && q.stale !== true && eqRth(now) && eqRth(t) && t <= now + 60000 && now - t <= 20 * 60000);
  return { p: p, t: t, fresh: fresh, src: 'board' };
}
function normalizeEqBars(rows){
  var byTime = new Map();
  rows.forEach(function(r){
    if (!r || typeof r !== 'object') return;
    var a = Array.isArray(r) ? r : [r.t != null ? r.t : r.time, r.o != null ? r.o : r.open, r.h != null ? r.h : r.high, r.l != null ? r.l : r.low, r.c != null ? r.c : r.close];
    var t = eqTime(a[0]), o = eqNumber(a[1]), h = eqNumber(a[2]), l = eqNumber(a[3]), c = eqNumber(a[4]);
    if (t === null || o === null || h === null || l === null || c === null || o <= 0 || h <= 0 || l <= 0 || c <= 0) return;
    if (h < Math.max(o, c, l) || l > Math.min(o, c, h)) return;
    byTime.set(t, [t, o, h, l, c]);
  });
  return Array.from(byTime.values()).sort(function(a, b){ return a[0] - b[0]; });
}
function loadEqBars(tab){
  if (!isEqTab(tab) || document.hidden) return;
  var st = eqData[tab], now = Date.now();
  if (st.busy || (st.at && now - st.at < 60000)) return;
  st.busy = true; st.at = now;
  var ac = ('AbortController' in window) ? new AbortController() : null;
  var to = setTimeout(function(){ if (ac) ac.abort(); }, TIMEOUT);
  fetch(FEED.base + '/public/bars?sym=' + encodeURIComponent(tab) + '&tf=1m', { cache: 'no-store', signal: ac ? ac.signal : undefined })
    .then(function(r){ if (!r.ok) throw 0; return r.json(); })
    .then(function(j){
      if (!j || j.ok === false || (j.tf && j.tf !== '1m')) throw 0;
      var sd = j.symbols && j.symbols[tab];
      var rows = sd && Array.isArray(sd.bars) ? sd.bars : (j.sym === tab && Array.isArray(j.bars) ? j.bars : null);
      if (!rows) throw 0;
      var all = normalizeEqBars(rows);
      if (tab === 'SPX' || tab === 'SPY' || tab === 'QQQ') {
        for (var oi = 1; oi < all.length; oi++) {
          all[oi][1] = all[oi - 1][4];
          all[oi][2] = Math.max(all[oi][2], all[oi][1], all[oi][4]);
          all[oi][3] = Math.min(all[oi][3], all[oi][1], all[oi][4]);
        }
      }
      var rth = all.filter(function(r){ return eqRth(r[0]); });
      st.bars = rth.length ? rth : all;
      st.regular = !!rth.length;
    })
    .catch(function(){ /* Keep the last chart data through a temporary connection problem. */ })
    .then(function(){ clearTimeout(to); st.busy = false; scheduleDraw(); });
}
function mergeEqQuote(tab, bars, mk){
  var st = eqData[tab];
  var ticks = st.ticks || (st.ticks = []);
  if (mk && (mk.src === 'board' || mk.src === 'rt') && mk.fresh && eqRth(mk.t)) {
    var minute = Math.floor(mk.t / 60000) * 60000, last = ticks[ticks.length - 1];
    if (!st.lastTick || mk.t >= st.lastTick) {
      if (last && last.t === minute) {
        last.c = mk.p; last.h = Math.max(last.h, mk.p); last.l = Math.min(last.l, mk.p);
      } else if (!last || minute > last.t) {
        ticks.push({ t: minute, o: mk.p, h: mk.p, l: mk.p, c: mk.p });
      }
      st.lastTick = mk.t;
    }
    while (ticks.length > 500) ticks.shift();
  }
  ticks.forEach(function(tb){
    var lb = bars[bars.length - 1];
    if (tb.t === lb.t) {
      lb.c = tb.c; lb.h = Math.max(lb.h, tb.h); lb.l = Math.min(lb.l, tb.l);
    } else if (tb.t > lb.t) {
      bars.push({ t: tb.t, o: tb.o, h: tb.h, l: tb.l, c: tb.c, liveBar: true });
    }
  });
  if (!st.regular && bars.length && eqRth(bars[bars.length - 1].t)) return bars.filter(function(b){ return eqRth(b.t); });
  return bars;
}
function eqLevels(pos, d){
  var levels = tpLevels(pos, d);
  if (!levels.length) {
    var e = eqNumber(pos.entry_price), dir = dirOf(pos);
    var targets = Array.isArray(pos.underlying_targets) ? pos.underlying_targets : Array.isArray(pos.targets) ? pos.targets : [];
    targets.forEach(function(v, i){
      var p = eqNumber(v && typeof v === 'object' ? (v.price != null ? v.price : v.p) : v);
      if (p !== null && e !== null) levels.push({ name: 'T' + (i + 1), p: p, pts: Math.abs(p - e), hit: Array.isArray(pos.tp_hits) && pos.tp_hits.map(String).indexOf('tp' + (i + 1)) >= 0 });
    });
    var tg = pos.targets && typeof pos.targets === 'object' ? pos.targets : {};
    if (!levels.length && e !== null) {
      [pos.underlying_target_price, pos.target_price, tg.first_target, tg.next_level].some(function(v){
        var p = eqNumber(v);
        if (p !== null && (p - e) * dir > 0) { levels.push({ name: 'T1', p: p, pts: Math.abs(p - e), hit: false }); return true; }
        return false;
      });
    }
  }
  return levels;
}
function eqOptionChart(pos, bars, d){
  if (pos.callout) {
    var cref = bars[bars.length - 1].c;
    var cu = function(v){ var n = eqNumber(v); return n !== null && n > cref * 0.5 && n < cref * 1.5 ? n : null; };
    var copen = parseTsMs(pos.opened_ts_pt), cat = bars[0];
    if (copen) for (var ci = 0; ci < bars.length; ci++) { if (bars[ci].t <= copen) cat = bars[ci]; else break; }
    var cp = Object.assign({}, pos, { eqChartOption: true });
    cp.entry_price = cu(pos.underlying_entry) !== null ? cu(pos.underlying_entry) : cat.o;
    cp.stop_price = cu(pos.underlying_stop);
    if (cp.stop_price === null) cp.stop_price = cu(pos.stop_price);
    cp.direction = pos.option_type === 'P' ? 'SELL' : 'BUY';
    var rawTargets = Array.isArray(pos.underlying_targets) && pos.underlying_targets.length ? pos.underlying_targets : (pos.callout_targets || []);
    var cl = [];
    rawTargets.forEach(function(v, i){
      var n = cu(v);
      if (n !== null) cl.push({ name: 'T' + (i + 1), p: n, pts: Math.abs(n - cp.entry_price), hit: (pos.tp_hits || []).indexOf('tp' + (i + 1)) >= 0 });
    });
    return { pos: cp, levels: cl };
  }
  var levels = eqLevels(pos, d);
  if (!isOptionTrade(pos)) return { pos: pos, levels: levels };
  var ref = bars[bars.length - 1].c;
  function underlying(v){ var n = eqNumber(v); return n !== null && n > ref * 0.5 && n < ref * 1.5 ? n : null; }
  function first(fields){
    for (var i = 0; i < fields.length; i++) { var n = underlying(pos[fields[i]]); if (n !== null) return n; }
    return null;
  }
  var explicit = first(['underlying_entry', 'underlying_entry_price', 'entry_underlying']);
  if (explicit === null && underlying(pos.entry_price) !== null) {
    var copy0 = Object.assign({}, pos, { eqChartOption: true, stop_price: underlying(pos.stop_price) });
    return { pos: copy0, levels: levels.filter(function(l){ return underlying(l.p) !== null; }) };
  }
  /* Contract premiums cannot be plotted on the underlying price scale. */
  var opened = parseTsMs(pos.opened_ts_pt), at = bars[0];
  if (opened) for (var i = 0; i < bars.length; i++) { if (bars[i].t <= opened) at = bars[i]; else break; }
  var copy = Object.assign({}, pos, { eqChartOption: true });
  copy.entry_price = explicit !== null ? explicit : at.o;
  copy.stop_price = first(['underlying_stop', 'underlying_stop_price']);
  if (copy.stop_price === null && explicit !== null) copy.stop_price = underlying(pos.stop_price);
  var out = [];
  var targets = Array.isArray(pos.underlying_targets) ? pos.underlying_targets : [];
  targets.forEach(function(v, i){
    var p = underlying(v && typeof v === 'object' ? (v.price != null ? v.price : v.p) : v);
    if (p !== null) out.push({ name: 'T' + (i + 1), p: p, pts: Math.abs(p - copy.entry_price), hit: false });
  });
  if (!out.length) {
    var p = first(['underlying_target_price']);
    if (p !== null) out.push({ name: 'T1', p: p, pts: Math.abs(p - copy.entry_price), hit: false });
  }
  return { pos: copy, levels: out };
}
var TAB_QUOTE = { MES: '/MES', MNQ: '/MNQ', SPY: 'SPY', QQQ: 'QQQ', SPX: 'SPX' };

function fmtDur(ms){
  if (ms === null || !isFinite(ms) || ms < 0) return '—';
  var s = Math.floor(ms / 1000), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), ss = s % 60;
  if (h) return h + 'h ' + String(m).padStart(2, '0') + 'm';
  return m + 'm ' + String(ss).padStart(2, '0') + 's';
}
function clockPT(ms){
  try { return new Date(ms).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', second: '2-digit', timeZone: 'America/Los_Angeles' }) + ' PT'; } catch (e) { return ''; }
}
function asOfTxt(ms){
  if (!ms) return 'time unavailable';
  try { return 'as of ' + new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(ms)) + ' PT'; } catch (e) { return 'time unavailable'; }
}
function railLayout(items){
  /* items: [{x, w, text}] in px; returns row index per item, pushing overlaps to lower rows */
  var rows = [];
  var order = items.map(function(it, i){ return i; }).sort(function(a, b){ return items[a].x - items[b].x; });
  var out = [];
  order.forEach(function(i){
    var it = items[i], r = 0;
    while (rows[r] !== undefined && it.x - it.w / 2 < rows[r] + 6) r++;
    rows[r] = it.x + it.w / 2;
    out[i] = r;
  });
  return out;
}

/* ---- price selection: live-marks > board marks ---- */
function boardQuote(tab, d){
  d = d || state.data; if (!d) return null;
  var key = TAB_QUOTE[tab];
  var q = d.quotes && d.quotes[key];
  if (q && num(q.price) !== null) return { p: num(q.price), t: parseTsMs(q.quote_ts_utc || q.quote_ts_pt), staleFlag: q.stale === true, src: 'board' };
  return null;
}
function liveMarkFresh(m, sym){
  var now = Date.now();
  if (!m || !live.marksOk || m.stale || !m.t || now - m.rx > FEED.marks.expireMs || m.t > now + 60000) return false;
  var pt = ptParts(now);
  if (isFutSym(sym) ? !isFutOpen(pt) : !(pt.wd >= 1 && pt.wd <= 5 && !HOL[pt.iso] && pt.mins >= 390 && pt.mins < 780)) return false;
  return !quoteStale(sym, { quote_ts_utc: new Date(m.t).toISOString(), stale: m.stale });
}
function isOptionTrade(t){
  return !!(t.callout || t.eqChartOption || t.option_symbol || (state.data && list(state.data.options_active_trades).indexOf(t) >= 0));
}
function rtFor(tab){
  /* Shared real-time quotes drive MES, MNQ, SPX, SPY and QQQ marks and open-position P/L. */
  var RT = window.AttacheFuturesRT;
  if (!RT || (tab !== 'MES' && tab !== 'MNQ' && tab !== 'SPX' && tab !== 'SPY' && tab !== 'QQQ')) return null;
  var v = RT.get(tab);
  return v && typeof v.p === 'number' && isFinite(v.p) && v.p > 0 ? v : null;
}
function priceFor(tab, d){
  var m=priceForBase(tab,d);
  /* LIVE only from a fresh shared real-time tick. */
  if(m&&window.AttacheFuturesRT&&(tab==='MES'||tab==='MNQ'||tab==='SPX'||tab==='SPY'||tab==='QQQ')&&m.src!=='rt') m.fresh=false;
  return m;
}
function priceForBase(tab, d){
  var rt = rtFor(tab);
  if (rt) return { p: rt.p, t: rt.t, fresh: !!rt.fresh, src: 'rt' };
  var m = live.marks[tab];
  if (m && liveMarkFresh(m, TAB_QUOTE[tab])) return { p: m.p, t: m.t, fresh: true, src: 'live-marks' };
  var bq = boardQuote(tab, d);
  if (bq) {
    var st = bq.staleFlag || quoteStale(TAB_QUOTE[tab], { quote_ts_utc: bq.t ? new Date(bq.t).toISOString() : null });
    if (st && m && m.t && (!bq.t || m.t > bq.t)) return { p: m.p, t: m.t, fresh: false, src: 'live-marks' };
    return { p: bq.p, t: bq.t, fresh: !st, src: 'board' };
  }
  if (m) return { p: m.p, t: m.t, fresh: false, src: 'live-marks' };
  return null;
}
function tradeMark(t, d){
  var m=tradeMarkBase(t,d), tab=tradeTab(t);
  if(m&&window.AttacheFuturesRT&&!isOptionTrade(t)&&(tab==='MES'||tab==='MNQ'||tab==='SPX'||tab==='SPY'||tab==='QQQ')&&m.src!=='rt') m.fresh=false;
  return m;
}
function tradeMarkBase(t, d){
  var tab = tradeTab(t);
  var opt = isOptionTrade(t);
  var rtm = !opt && tab ? rtFor(tab) : null;
  if (rtm) return { p: rtm.p, t: rtm.t, fresh: !!rtm.fresh, src: 'rt' };
  var m = opt ? live.positions[String(t.id)] : (tab && live.marks[tab]);
  var posData = live.positions[String(t.id)];
  if (m && liveMarkFresh(m, tab ? TAB_QUOTE[tab] : (t.instrument || tab))) {
    var out = { p: m.p, t: m.t, fresh: true, src: 'live-marks' };
    if (posData && posData.p === m.p && posData.t === m.t) {
      out.pts = posData.pts; out.usd = posData.usd;
    }
    return out;
  }
  var p = num(t.current_price);
  var ts = parseTsMs(t.last_mark_ts_pt);
  if (p === null) {
    var bq = !opt && tab && boardQuote(tab, d);
    if (bq) { p = bq.p; ts = bq.t; }
  }
  if (p === null) return m ? { p: m.p, t: m.t, fresh: false, src: 'live-marks' } : null;
  var stale = ts === null || tradeMarkStale(t, d) || quoteStale(t.instrument || tab || '', { quote_ts_utc: new Date(ts).toISOString() });
  return { p: p, t: ts, fresh: !stale, src: 'board' };
}
function dirOf(t){ return sideOf(t) === 'SELL' ? -1 : 1; }
function multOf(t){
  var u = num(t.unrealized_usd), pts = num(t.unrealized_pts);
  var rem = num(t.remaining_contracts); if (rem === null) rem = num(t.contracts);
  if (u !== null && pts !== null && Math.abs(pts) > 0.001 && rem) return Math.abs(u / (pts * rem));
  var tab = tradeTab(t);
  return tab === 'MES' ? 5 : tab === 'MNQ' ? 2 : 1;
}
function remOf(t){ var r = num(t.remaining_contracts); if (r === null) r = num(t.contracts); return r; }

/* ---- targets ---- */
function tpLevels(t, d){
  if (t.callout) {
    var ce0 = num(t.entry_price);
    if (ce0 === null) return [];
    return (t.callout_targets || []).map(function(v, i){
      return { name: 'T' + (i + 1), p: v, pts: Math.abs(v - ce0), hit: (t.tp_hits || []).indexOf('tp' + (i + 1)) >= 0 };
    });
  }
  d = d || state.data;
  var e = num(t.entry_price); if (e === null) return [];
  var dir = dirOf(t);
  var out = [];
  var cfg = d && d.tp_config && d.tp_config.matrix;
  var inst = String(t.instrument || '').toUpperCase();
  var m = cfg && (cfg[inst] || cfg['/' + inst.replace(/^\//, '')]);
  var bucket = String(t.tp_bucket || '');
  var rows = m && (m[bucket] || m[tfOf(t)] || m['5m+'] || m['3m']);
  if (Array.isArray(rows)) {
    rows.forEach(function(r, i){
      var pts = num(r.pts); if (pts === null) return;
      out.push({ name: 'T' + (i + 1), p: e + dir * pts, pts: pts, qty: num(r.qty), closeAll: !!r.close_all });
    });
  }
  if (!out.length && num(t.next_tp_price) !== null) out.push({ name: 'T1', p: num(t.next_tp_price), pts: Math.abs(num(t.next_tp_price) - e) });
  var hits = Array.isArray(t.tp_hits) ? t.tp_hits.map(String) : [];
  out.forEach(function(l, i){ l.hit = hits.indexOf('tp' + (i + 1)) >= 0; });
  var rl = t.targets && typeof t.targets === 'object' ? num(t.targets.next_level) : null;
  if (rl !== null && out.length && ((dir > 0 && rl > out[out.length - 1].p) || (dir < 0 && rl < out[out.length - 1].p))) {
    out.push({ name: 'RUNNER', p: rl, pts: Math.abs(rl - e), runner: true, hit: false });
  }
  return out;
}
function fracTxt(q, c){
  if (!q || !c) return '';
  var f = q / c;
  if (Math.abs(f - 0.25) < 0.01) return '¼';
  if (Math.abs(f - 0.5) < 0.01) return '½';
  if (Math.abs(f - 0.75) < 0.01) return '¾';
  if (Math.abs(f - 1 / 3) < 0.02) return '⅓';
  if (Math.abs(f - 2 / 3) < 0.02) return '⅔';
  return q + ' of ' + c;
}
function tlOption(t){ return isOptionTrade(t) || isEqTab(tradeTab(t)); }
function tlClosed(t){ return String(t.status || '').toLowerCase() === 'closed' || !!closedTime(t); }
function tlValue(v, opt){
  v = num(v); if (v === null) return '';
  var n = Math.round(v * 100) / 100;
  return (n > 0 ? '+' : n < 0 ? '−' : '') + Math.abs(n).toLocaleString('en-US', { maximumFractionDigits: 2 }) + (opt ? '%' : ' pts');
}
function tlMove(t, price){
  var e = num(t.entry_price), x = num(price);
  if (e === null || x === null) return null;
  if (tlOption(t)) return e ? (x - e) / Math.abs(e) * 100 : null;
  return (x - e) * dirOf(t);
}
function tlOptionReturn(t, qty){
  var e = num(t.entry_price), r = num(t.realized_pnl_usd);
  if (e === null || !e || r === null || !qty) return null;
  return r / (Math.abs(e) * qty * 100) * 100;
}
function tlStopNote(t, d){
  var be = d && d.tp_config && d.tp_config.move_stop_to_be_after_tp1;
  var stop = num(t.stop_price), e = num(t.entry_price);
  if (!be || stop === null || e === null) return '';
  if (Math.abs(stop - e) < 0.001) return ' · stop to B/E';
  var moved = tlMove(t, stop);
  return moved !== null && moved > 0 ? ' · stop locked ' + tlValue(moved, tlOption(t)) : '';
}
function tlHits(t){
  return (Array.isArray(t.tp_hits) ? t.tp_hits : []).map(String);
}
function tlPartial(t){
  var fills = num(t.fills_count);
  if (fills !== null) return fills > 2;
  var hits = tlHits(t).filter(function(h){ return /^tp[123]$/i.test(h); });
  var reason = String(t.close_reason || t.exit_reason || '').toLowerCase();
  if (/tp|target/.test(reason)) return hits.length > 1;
  return hits.length > 0;
}
function tlCloseKind(t){
  if(t.callout)return coReason(t)[0];
  var s = [t.close_reason, t.exit_reason, t.exit_basis].filter(Boolean).join(' ').toLowerCase();
  if (/time/.test(s)) return 'Time stop';
  if (/trail/.test(s)) return 'Trail';
  if (/stop/.test(s) || t.stopped_out === true) return /trail/i.test(String(t.stop_source || '')) ? 'Trail' : 'Stop';
  if (/tp|target/.test(s)) return 'Target';
  return 'Closed';
}
function trimEvents(t, d){
  d = d || state.data;
  var c = num(t.contracts), ev = [];
  if (tlOption(t)) {
    var fills = Array.isArray(t.partial_exits) ? t.partial_exits : [];
    if (fills.length) {
      fills.forEach(function(f, i){
        if (!f) return;
        var q = num(f.contracts !== undefined ? f.contracts : f.qty);
        var price = num(f.exit_price !== undefined ? f.exit_price : f.price);
        var v = tlMove(t, price);
        if (v === null) v = num(f.pct);
        var value = tlValue(v, true);
        ev.push({ qty: q, txt: (q && c ? fracTxt(q, c) + ' off' : 'T' + (i + 1) + ' hit') + (value ? ' ' + value : '') + (i === 0 ? tlStopNote(t, d) : ''), name: 'T' + (i + 1), p: price });
      });
      return ev;
    }
    var hits = tlHits(t).filter(function(h){ return /^tp[123]$/i.test(h); });
    var rem = num(t.remaining_contracts);
    if (!tlClosed(t)) {
      var q = c !== null && rem !== null ? c - rem : 0;
      if (q > 0) {
        /* Public option data records one combined premium result for partial exits. */
        var v = t.option_mark_unavailable ? null : tlOptionReturn(t, q);
        var value = tlValue(v, true), e = num(t.entry_price);
        ev.push({ txt: fracTxt(q, c) + ' off' + (value ? ' ' + value : '') + tlStopNote(t, d),
          name: hits.map(function(h){ return h.toUpperCase().replace('TP', 'T'); }).join(' · '),
          p: v !== null && e !== null ? e * (1 + v / 100) : null, average: hits.length > 1 });
      } else {
        hits.forEach(function(h){ ev.push({ txt: h.toUpperCase().replace('TP', 'T') + ' hit', name: '', p: null }); });
      }
    }
    return ev;
  }
  tpLevels(t, d).forEach(function(l, i){
    if (!l.hit || l.runner) return;
    var s = (l.qty ? fracTxt(l.qty, c) + ' off' : l.name + ' hit') + ' ' + tlValue(l.pts, false);
    if (i === 0) s += tlStopNote(t, d);
    ev.push({ txt: s, name: l.name, p: l.p, qty: l.qty, pts: l.pts });
  });
  return ev;
}
function tlPriorTrims(t, d, trims){
  if (!tlClosed(t)) return trims;
  if (tlOption(t)) return trims;
  if (!tlPartial(t)) return [];
  if (tlCloseKind(t) === 'Target') {
    var reason = String(t.close_reason || t.exit_reason || '').toLowerCase();
    var m = reason.match(/^tp([123])(?:_hit)?$/);
    if (m) return trims.filter(function(ev){ return ev.name !== 'T' + m[1]; });
    var fills = num(t.fills_count);
    if (fills !== null && trims.length >= fills - 1) return trims.slice(0, Math.max(0, fills - 2));
  }
  return trims;
}
function tlCloseEvent(t, d, trims){
  d = d || state.data;
  var kind = tlCloseKind(t), opt = tlOption(t), e = num(t.entry_price), c = num(t.contracts);
  var price = num(t.final_leg_exit_price), v = null, partial = tlPartial(t);
  var noPremium = opt && t.option_mark_unavailable && num(t.realized_pnl_usd) === null;
  if (price === null && !partial) price = exitOf(t);

  /* After partial exits, the published exit price is the average of all exits. */
  if (price === null && partial && !opt && (kind === 'Stop' || kind === 'Trail')) price = num(t.stop_price);
  if (price !== null) v = tlMove(t, price);
  else if (partial) {
    if (opt) {
      var usedOpt = 0, previous = 0;
      (trims || []).forEach(function(ev){
        var q = num(ev.qty) || 0, move = tlMove(t, ev.p);
        if (q && move !== null) { usedOpt += q; previous += q * move; }
      });
      var total = tlOptionReturn(t, c);
      if (total !== null && c > usedOpt && usedOpt > 0) v = (total * c - previous) / (c - usedOpt);
      else if (/be_stop|breakeven/.test(String(t.close_reason || t.exit_reason || '').toLowerCase())) v = 0;
      else if (!t.option_symbol && (kind === 'Stop' || kind === 'Trail') && num(t.stop_price) !== null) {
        price = num(t.stop_price); v = tlMove(t, price);
      }
      if (v === null && total !== null) return { txt: kind, p: null, overall: total };
    } else {
      var used = 0, prior = 0;
      (trims || []).forEach(function(ev){
        var q = Math.min(Math.max(0, num(ev.qty) || 0), Math.max(0, (c || 0) - used));
        used += q; prior += q * (num(ev.pts) || 0);
      });
      var avg = tlMove(t, exitOf(t));
      if (avg !== null && c !== null && c > used) v = (avg * c - prior) / (c - used);
      else if (avg !== null) return { txt: kind, p: null, overall: avg };
    }
    if (v !== null && e !== null) price = opt ? e * (1 + v / 100) : e + dirOf(t) * v;
  }
  if (noPremium) { v = null; price = null; }
  var value = tlValue(v, opt);
  return { txt: kind + (value ? ' ' + value : ''), p: price };
}

/* ---- position cards ---- */
function railHtml(t, mk, d){
  var e = num(t.entry_price), stop = num(t.stop_price), lv = tpLevels(t, d);
  if (e === null || stop === null) return '';
  var vals = [stop, e].concat(lv.map(function(l){ return l.p; }));
  if (mk) vals.push(mk.p);
  var lo = Math.min.apply(null, vals), hi = Math.max.apply(null, vals);
  var pad = (hi - lo) * 0.06 || 1; lo -= pad; hi += pad;
  var dir = dirOf(t);
  function X(p){ var f = (p - lo) / (hi - lo); if (dir < 0) f = 1 - f; return (f * 100).toFixed(2); }
  var h = '<div class="pc-rail" aria-label="Position progress from stop to targets">';
  var far = lv.length ? lv[lv.length - 1].p : e;
  var a = Math.min(+X(stop), +X(e)), b = Math.max(+X(stop), +X(e));
  h += '<i class="pc-z pc-zr" style="left:' + a + '%;width:' + (b - a) + '%"></i>';
  var prev = e;
  lv.forEach(function(l, i){
    var x1 = Math.min(+X(prev), +X(l.p)), x2 = Math.max(+X(prev), +X(l.p));
    h += '<i class="pc-z pc-zg' + (i % 2) + '" style="left:' + x1 + '%;width:' + (x2 - x1) + '%"></i>';
    prev = l.p;
  });
  h += '<i class="pc-tk pc-stop" style="left:' + X(stop) + '%"><b>STOP</b><span>' + px(stop) + '</span></i>';
  h += '<i class="pc-tk pc-ent" style="left:' + X(e) + '%"><b>ENTRY</b><span>' + px(e) + '</span></i>';
  lv.forEach(function(l){
    h += '<i class="pc-tk pc-tp' + (l.hit ? ' hit' : '') + (l.runner ? ' run' : '') + '" style="left:' + X(l.p) + '%"><b>' + l.name + (l.hit ? ' ✓' : '') + '</b><span>' + px(l.p) + '</span></i>';
  });
  if (mk) h += '<i class="pc-mk' + (mk.fresh ? '' : ' mut') + '" data-pc="mk" style="left:' + X(mk.p) + '%"></i>';
  return h + '</div>';
}
function posPnl(t, mk){
  if (!mk) return { pts: null, usd: null };
  if (mk.src === 'live-marks' && isOptionTrade(t) && mk.usd !== null && mk.usd !== undefined) return { pts: null, usd: mk.usd };
  var e = num(t.entry_price); if (e === null) return { pts: null, usd: null };
  var p = (mk.p - e) * dirOf(t);
  var rem = remOf(t);
  if (mk.src === 'live-marks' && !isOptionTrade(t)) {
    if (mk.pts !== null && mk.pts !== undefined) p = mk.pts;
    if (mk.usd !== null && mk.usd !== undefined) return { pts: p, usd: mk.usd };
  }
  if (isOptionTrade(t)) return { pts: null, usd: num(t.unrealized_usd) };
  return { pts: p, usd: rem === null ? null : p * multOf(t) * rem };
}
function positionCard(t, d){
  var mk = tradeMark(t, d), pnl = posPnl(t, mk), sd = sideOf(t), id = esc(t.id || (t.instrument + t.opened_ts_pt));
  var fresh = !!(mk && mk.fresh);
  var opened = parseTsMs(t.opened_ts_pt);
  var rem = remOf(t), c = num(t.contracts);
  var trims = trimEvents(t, d);
  var stop = num(t.stop_price), e = num(t.entry_price);
  var stopLbl = stop !== null && e !== null && Math.abs(stop - e) < 0.001 ? ' <small>B/E</small>' : '';
  var h = '<article class="pc' + (fresh ? '' : ' pc-stale') + '" data-id="' + id + '">';
  h += '<header class="pc-h"><span class="pc-live" data-pc="live"' + (fresh ? '' : ' hidden') + '><i></i>LIVE</span>'
    + '<span class="ins">' + esc(t.callout ? occLabel(t) : (t.instrument || t.underlying || '—')) + '</span>'
    + '<span class="' + (sd === 'BUY' ? 'buy' : 'sell') + '">' + esc(sd) + '</span>'
    + '<span class="mut">' + esc(rem === null ? '—' : rem) + (c !== null && rem !== null && rem !== c ? ' / ' + c : '') + '</span>'
    + (t.callout && !t.box_tf ? '' : pill(tfOf(t), 'tf'))
    + '<span class="sp"></span><span class="pc-time" data-pc="time" data-open="' + (opened || '') + '">in trade ' + (opened ? fmtDur(Date.now() - opened) : '—') + '</span></header>';
  h += '<div class="pc-main"><div class="pc-pnl ' + cls(pnl.usd !== null ? pnl.usd : pnl.pts) + (fresh ? '' : ' mut') + '" data-pc="pnl">'
    + '<b data-pc="usd">' + (pnl.usd === null || (t.callout && !fresh) ? '—' : usd(pnl.usd, true)) + '</b><span data-pc="pts">' + (t.callout ? (mk && fresh && num(t.entry_price) ? pctTxt((mk.p - num(t.entry_price)) / Math.abs(num(t.entry_price)) * 100) : '') : (pnl.pts === null ? '' : pts(pnl.pts, true) + ' pts')) + '</span></div>'
    + '<div class="pc-mark' + (fresh ? '' : ' mut') + '"><span>MARK</span><b data-pc="mark">' + (mk ? px(mk.p) : '—') + '</b>'
    + '<small data-pc="asof">' + (mk ? (fresh ? esc(clockPT(mk.t || Date.now())) : esc(asOfTxt(mk.t))) : 'awaiting mark') + '</small></div></div>';
  h += railHtml(t, mk, d);
  h += '<div class="pc-grid">' + kv('Entry', px(t.entry_price)) + kv('Stop', px(t.stop_price) + stopLbl)
    + (t.callout && t.callout_targets && t.callout_targets.length ? kv('Target', coTargetsText(t)) : '')
    + kv('Realized', usd(t.realized_pnl_usd, true), cls(t.realized_pnl_usd)) + kv('Opened', esc(t.opened_ts_pt ? ptTime(t.opened_ts_pt) : '—')) + '</div>';
  h += '<ol class="pc-tl" data-pc="tl">' + timelineHtml(t, d, trims) + '</ol>';
  return h + '</article>';
}
function tlText(txt){
  return String(txt).split(' · ').map(function(part){ return '<span class="pc-tl-part">' + esc(part) + '</span>'; }).join(' · ');
}
function timelineHtml(t, d, trims){
  d = d || state.data;
  var closed = tlClosed(t);
  if (closed) trims = tlPriorTrims(t, d, trims);
  var h = '<li><i></i><span>Opened ' + esc(sideOf(t) === 'SELL' ? 'short' : 'long') + ' ' + esc(num(t.contracts) === null ? '' : t.contracts) + ' @ ' + px(t.entry_price) + '</span><small>' + esc(t.opened_ts_pt ? ptTime(t.opened_ts_pt) : '') + '</small></li>';
  trims.forEach(function(ev){
    var detail = ev.p !== null && ev.p !== undefined ? esc(ev.name) + ' ' + (ev.average ? 'avg ' : '') + px(ev.p) : esc(ev.name);
    h += '<li class="trim"><i></i><span>' + tlText(ev.txt) + '</span><small>' + detail + '</small></li>';
  });
  if (closed) {
    var end = tlCloseEvent(t, d, trims);
    h += '<li class="exit"><i></i><span>' + tlText(end.txt) + '</span><small>' + esc(end.p !== null ? px(end.p) : (closedTime(t) ? ptTime(closedTime(t)) : '')) + '</small></li>';
    if (end.overall !== undefined) h += '<li><i></i><span>Whole trade ' + esc(tlValue(end.overall, tlOption(t))) + '</span><small>All exits</small></li>';
  }
  return h;
}
function tlClosedLabel(t){
  var d = state.data, trims = tlPriorTrims(t, d, trimEvents(t, d));
  var end = tlCloseEvent(t, d, trims);
  return end.txt + (end.overall !== undefined ? ' · whole trade ' + tlValue(end.overall, tlOption(t)) : '');
}
var tlOpenDetails = {};
root.addEventListener('toggle', function(e){
  var el = e.target;
  if (el && el.matches && el.matches('details[data-tl]')) tlOpenDetails[el.getAttribute('data-tl')] = el.open;
}, true);
function tlClosedDetails(t, view){
  var d = state.data, key = view + ':' + String(t.id || (t.instrument || t.underlying || '') + t.opened_ts_pt);
  return '<details class="ltb-tl-details" data-tl="' + esc(key) + '"' + (tlOpenDetails[key] ? ' open' : '') + '>'
    + '<summary>' + esc(tlClosedLabel(t)) + '</summary><ol class="pc-tl">' + timelineHtml(t, d, trimEvents(t, d)) + '</ol></details>';
}
function openListByTab(d, tab){
  return list(d && d.active_trades).concat(list(d && d.options_active_trades)).concat(calloutChartRows(d)).filter(function(t){ return tradeTab(t) === tab; });
}
function renderPositions(d){
  var tab = selectedTab || pickDefaultTab(d);
  var act = list(d.active_trades).concat(list(d.options_active_trades)).concat(calloutChartRows(d)).filter(function(t){ return tradeTab(t) === tab; });
  if (!act.length) {
    var ob = openByTab(d), chips = TABS.filter(function(k){ return ob[k] && k !== tab; }).map(function(k){
      return '<button type="button" class="pc-chip" data-goto="' + k + '">Open on ' + TAB_LABEL[k] + ' ›</button>';
    }).join('');
    return '<div class="pc pc-tabflat" data-symbol="' + tab + '"><span class="ins">' + esc(TAB_LABEL[tab]) + '</span><span class="mut">No active position</span>' + chips + '</div>';
  }
  return '<div class="pc-wrap" data-symbol="' + tab + '">' + act.map(function(t){ return positionCard(t, d); }).join('') + '</div>';
}
/* ---- chart ---- */
function chartHtml(){
  return '<section class="tc" id="ltb-chart" aria-label="Trade chart">'
    + '<div class="tc-top"><span class="tc-brand">TRADE CHART</span><div class="tc-tabs" role="tablist" aria-label="Chart symbol">'
    + TABS.map(function(k){ return '<button type="button" class="tc-tab" role="tab" data-tab="' + k + '" aria-selected="false">' + TAB_LABEL[k] + '<i class="tc-dot" hidden></i></button>'; }).join('')
    + '</div><span class="tc-live" data-tc="live" hidden><i></i>LIVE</span><span class="tc-px" data-tc="px">—</span><span class="tc-asof" data-tc="asof"></span>'
    + '<span class="sp"></span><span class="tc-tf">1m</span><button type="button" class="tc-follow" data-tc="follow" title="Reset chart to auto-fit and latest bars" aria-label="Reset chart to auto-fit and latest bars" hidden>Reset</button></div>'
    + '<div class="tc-cvw"><canvas data-tc="cv" role="img" aria-label="1-minute candlestick chart"></canvas><div class="tc-msg" data-tc="msg" hidden></div><div class="tc-flat" data-tc="flat" hidden>No active position</div><div class="tc-resize" data-tc="resize" role="separator" aria-orientation="horizontal" aria-label="Resize trade chart height" aria-valuemin="200" aria-valuemax="1000" tabindex="0" title="Drag to resize chart height"></div></div>'
    + '<div class="tc-history" data-tc="history" hidden></div>'
    + '</section>';
}
function openByTab(d){
  var m = {};
  if (!d) return m;
  list(d.active_trades).concat(list(d.options_active_trades)).concat(calloutChartRows(d)).forEach(function(t){ var k = tradeTab(t); if (k && !m[k]) m[k] = t; });
  return m;
}
function pickDefaultTab(d){
  var ob = openByTab(d);
  for (var i = 0; i < TABS.length; i++) if (ob[TABS[i]]) return TABS[i];
  var latest = null, latestAt = -1;
  calloutRows(d, true).forEach(function(t){
    var k = tabOf(t.underlying), at = parseTsMs(closedTime(t)) || 0;
    if (k && TABS.indexOf(k) >= 0 && isEqTab(k) && at > latestAt) { latest = k; latestAt = at; }
  });
  return latest || 'MES';
}
function lastClosedFor(tab, d){
  if (!d) return null;
  var rows = list(d.recent_closed).concat(list(d.options_recent_closed)).concat(calloutTabClosed(d, tab));
  var best = null, bt = -1;
  rows.forEach(function(t){ if (tradeTab(t) !== tab) return; var c = parseTsMs(closedTime(t)) || 0; if (c > bt) { bt = c; best = t; } });
  return best;
}
function barsFor(tab){
  if (isEqTab(tab)) return Array.isArray(eqData[tab].bars) ? eqData[tab] : null;
  var key = TAB_BARS[tab];
  if (!key || !live.bars || !live.bars.symbols || !live.bars.symbols[key]) return null;
  var sd = live.bars.symbols[key];
  if (!Array.isArray(sd.bars)) return null;
  return sd;
}
function chartBars(tab){
  var sd = barsFor(tab);
  if (!sd) return [];
  var out = [];
  sd.bars.forEach(function(r){
    if (!Array.isArray(r) || r.length < 5) return;
    var t = +r[0]; if (t < 1e12) t *= 1000;
    out.push({ t: t, o: +r[1], h: +r[2], l: +r[3], c: +r[4] });
  });
  return out;
}
function barsFresh(tab, bars){
  if (!bars.length) return false;
  if (isEqTab(tab)) {
    var lastEq = bars[bars.length - 1].t;
    return eqRth(Date.now()) && eqRth(lastEq) && Date.now() - lastEq <= 20 * 60000;
  }
  var last = bars[bars.length - 1].t;
  return !quoteStale(TAB_QUOTE[tab], { quote_ts_utc: new Date(last + 60000).toISOString() });
}

function coClosedAttr(t){return t.callout?' data-closed-callout="'+esc(t.id)+'"':'';}
function calloutTabClosed(d, tab){
  if (!d) return [];
  return calloutRows(d, true).filter(function(t){ return tabOf(t.underlying) === tab; })
    .sort(function(a, b){ return (parseTsMs(closedTime(b)) || 0) - (parseTsMs(closedTime(a)) || 0); });
}
function syncCalloutHistory(host, tab){
  var box = host.querySelector('[data-tc="history"]'); if (!box || !state.data) return;
  var rows = calloutTabClosed(state.data, tab);
  var h = '';
  if (rows.length) {
    h = '<div class="tc-history-h">' + esc(TAB_LABEL[tab] || tab) + ' recent closed</div>';
    rows.forEach(function(t){
      var rz = num(t.realized_pnl_usd), p = oRealPct(t), rs = coReason(t);
      h += '<div class="tc-history-row"' + coClosedAttr(t) + '><div class="tc-history-main">'
        + '<span class="ins">' + esc(occLabel(t)) + '</span>' + pill(rs[0], rs[1])
        + '<b class="' + cls(rz) + '">' + usd(rz, true) + '</b><span class="' + cls(p) + '">' + pctTxt(p) + '</span>'
        + '<span class="mut">Entry ' + px(t.entry_price) + ' · Exit ' + px(exitOf(t)) + '</span>'
        + '<span class="mut tc-history-time">' + esc(closedTime(t) ? ptTime(closedTime(t)) : '') + '</span></div>'
        + tlClosedDetails(t, 'history') + '</div>';
    });
  }
  if (box.__html !== h) { box.innerHTML = h; box.__html = h; }
  box.hidden = !rows.length;
}
function tcSetAttr(el, name, value){ if (el.getAttribute(name) !== value) el.setAttribute(name, value); }
function tcHidden(el, value){ value = !!value; if (el.hidden !== value) el.hidden = value; }
function tcText(el, value){ value = String(value); if (el.textContent !== value) el.textContent = value; }
function syncChartTabs(host, tab){
  tcSetAttr(host, 'data-symbol', tab);
  syncCalloutHistory(host, tab);
  var ob = openByTab(state.data);
  var flat = host.querySelector('[data-tc="flat"]');
  if (flat) tcHidden(flat, !!ob[tab]);
  host.querySelectorAll('.tc-tab').forEach(function(b){
    var k = b.getAttribute('data-tab');
    if (b.classList.contains('on') !== (k === tab)) b.classList.toggle('on', k === tab);
    tcSetAttr(b, 'aria-selected', String(k === tab));
    var dot = b.querySelector('.tc-dot'); if (dot) tcHidden(dot, !ob[k]);
  });
}
/* ---- adjustable chart viewport, saved separately for each tab ---- */
var tcViews = {}, tcSaveTimer = null, tcDirty = {};
var TC_TIME = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'America/Los_Angeles' });
function tcClamp(v, a, b){ return Math.max(a, Math.min(b, v)); }
function tcFinite(v){ return typeof v === 'number' && isFinite(v); }
function tcKey(tab){ return 'attache.liveTrades.chart.v1.' + tab; }
function tcView(tab){
  if (tcViews[tab]) return tcViews[tab];
  var v = { count: null, anchor: null, lo: null, hi: null, baseSpan: null, height: null };
  try {
    var s = JSON.parse(localStorage.getItem(tcKey(tab)) || 'null');
    if (s && typeof s === 'object') {
      if (tcFinite(s.count) && s.count >= 1) v.count = s.count;
      if (s.anchor && tcFinite(s.anchor.t) && tcFinite(s.anchor.f)) v.anchor = { t: s.anchor.t, f: s.anchor.f };
      if (tcFinite(s.lo) && tcFinite(s.hi) && s.hi > s.lo) {
        v.lo = s.lo; v.hi = s.hi;
        v.baseSpan = tcFinite(s.baseSpan) && s.baseSpan > 0 ? s.baseSpan : s.hi - s.lo;
      }
      if (tcFinite(s.height)) v.height = tcClamp(s.height, 200, 1000);
    }
  } catch (e) {}
  tcViews[tab] = v;
  return v;
}
function tcFlush(){
  clearTimeout(tcSaveTimer); tcSaveTimer = null;
  Object.keys(tcDirty).forEach(function(tab){
    try { localStorage.setItem(tcKey(tab), JSON.stringify(tcViews[tab])); } catch (e) {}
  });
  tcDirty = {};
}
function tcChanged(tab){
  tcDirty[tab] = true;
  if (!tcSaveTimer) tcSaveTimer = setTimeout(tcFlush, 150);
  scheduleDraw();
}
window.addEventListener('pagehide', tcFlush);
function tcReset(tab){
  var v = tcView(tab);
  v.count = null; v.anchor = null; v.lo = null; v.hi = null; v.baseSpan = null;
  tcChanged(tab); tcFlush();
}
function tcEncode(bars, idx){
  var k = tcClamp(Math.floor(idx), 0, bars.length - 1);
  return { t: bars[k].t, f: idx - k };
}
function tcDecode(bars, a){
  var l = 0, r = bars.length;
  while (l < r) { var m = (l + r) >>> 1; if (bars[m].t < a.t) l = m + 1; else r = m; }
  if (l >= bars.length) l = bars.length - 1;
  else if (l > 0 && bars[l].t !== a.t) l--;
  return l + a.f;
}
function tcPad(base, count, defaultCount){
  return Math.min(base, count * Math.max(0.18, base / Math.max(1, defaultCount)));
}
function tcLatest(c, count){ return Math.max(0, c.n + tcPad(c.rightPad, count, c.defaultCount) - count); }
function tcMaxCount(c){ return Math.max(c.defaultCount, c.n + c.rightPad, 5); }
function tcSetTime(c, start, count, follow){
  var v = tcView(c.tab);
  count = tcClamp(count, Math.min(5, c.n + c.rightPad), tcMaxCount(c));
  v.count = count;
  var latest = tcLatest(c, count);
  if (follow || start >= latest - 0.001) v.anchor = null;
  else v.anchor = tcEncode(c.bars, tcClamp(start, 0, latest));
  tcChanged(c.tab);
}
function tcCurrentStart(c){
  var v = tcView(c.tab);
  return v.anchor ? tcClamp(tcDecode(c.bars, v.anchor), 0, tcLatest(c, v.count || c.count)) : tcLatest(c, v.count || c.count);
}
function tcCurrentCount(c){ return tcView(c.tab).count || c.count; }
function tcZoom(c, requested, fraction){
  var v = tcView(c.tab), old = tcCurrentCount(c), start = tcCurrentStart(c);
  var count = tcClamp(requested, Math.min(5, c.n + c.rightPad), tcMaxCount(c));
  if (!v.anchor) tcSetTime(c, tcLatest(c, count), count, true);
  else {
    var anchor = start + old * fraction;
    tcSetTime(c, anchor - count * fraction, count, false);
  }
}
function tcApplyHeight(cv, tab){
  var h = tcView(tab).height, s = h ? h + 'px' : '';
  if (cv.style.height !== s) cv.style.height = s;
}
function tcActive(){
  var h = document.getElementById('ltb-chart');
  return !!(h && h.__tcActive && h.__tcActive());
}

function drawChart(){
  live.raf = 0;
  var host = document.getElementById('ltb-chart'); if (!host) return;
  var cv = host.querySelector('canvas'); if (!cv) return;
  var d = state.data, tab = selectedTab || 'MES';
  if (selectedTab && isEqTab(tab)) loadEqBars(tab);
  syncChartTabs(host, tab);
  var view = tcView(tab);
  live.follow = !view.anchor;
  tcApplyHeight(cv, tab);
  var W = cv.clientWidth, H = cv.clientHeight; if (!W || !H) return;
  var dpr = window.devicePixelRatio || 1;
  var resizeHandle = host.querySelector('[data-tc="resize"]');
  if (resizeHandle) tcSetAttr(resizeHandle, 'aria-valuenow', String(H));
  if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); }
  var g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.fillStyle = '#0d0f12'; g.fillRect(0, 0, W, H);
  var msg = host.querySelector('[data-tc="msg"]');
  var bars = chartBars(tab);
  var pos = openByTab(d)[tab] || null;
  var chartOpt = !!(pos && isOptionTrade(pos));
  var mk = pos && !chartOpt ? tradeMark(pos, d) : priceFor(tab, d);
  if (!pos && bars.length && !(mk && mk.fresh && (mk.src === 'live-marks' || mk.src === 'rt'))) {
    var lastB = bars[bars.length - 1], bt = lastB.t + 60000;
    if (!mk || !mk.t || bt > mk.t) {
      mk = { p: lastB.c, t: bt, fresh: !quoteStale(TAB_QUOTE[tab], { quote_ts_utc: new Date(bt).toISOString() }), src: 'bars' };
    }
  }
  if (isEqTab(tab)) {
    mk = eqQuote(tab, d);
    if (!mk && bars.length) {
      var eqLast = bars[bars.length - 1];
      mk = { p: eqLast.c, t: eqLast.t, fresh: false, src: 'bars' };
    }
    if (pos && isOptionTrade(pos) && bars.length) pos = eqOptionChart(pos, bars, d).pos;
  }
  var freshPx = !!(mk && mk.fresh);
  if (!bars.length) {
    live.chartView = null;
    msg.hidden = false;
    var q = isEqTab(tab) ? eqQuote(tab, d) : priceFor(tab, d);
    var lm = live.marks[tab];
    if (!isEqTab(tab) && q && lm && lm.t && (!q.t || lm.t > q.t)) q = lm;
    msg.innerHTML = q ? '<span class="tc-last">' + px(q.p) + '</span>' + (q.t ? '<span>' + esc(asOfTxt(q.t)) + '</span>' : '') : '';
    updateChartHead(host, tab, null, false);
    var emptyPx = host.querySelector('[data-tc="px"]'); if (emptyPx) emptyPx.textContent = '';
    var tf = host.querySelector('.tc-tf'); if (tf) tf.hidden = true;
    var fb0 = host.querySelector('[data-tc="follow"]'); if (fb0) fb0.hidden = true;
    return;
  }
  msg.hidden = true; msg.innerHTML = '';
  var tf1 = host.querySelector('.tc-tf'); if (tf1) tf1.hidden = false;
  var bFresh = barsFresh(tab, bars);
  /* Keep historical candles intact and append or update candles using each quote's own minute. */
  bars = bars.map(function(b){ return { t: b.t, o: b.o, h: b.h, l: b.l, c: b.c }; });
  if (isEqTab(tab)) bars = mergeEqQuote(tab, bars, mk);
  else (live.tickBars[tab] || []).concat(rtCandles(tab)).forEach(function(tb){
    var lb = bars[bars.length - 1];
    if (tb.t === lb.t) {
      lb.c = tb.c; lb.h = Math.max(lb.h, tb.h); lb.l = Math.min(lb.l, tb.l); lb.liveBar = true;
    } else if (tb.t > lb.t) {
      bars.push({ t: tb.t, o: tb.o, h: tb.h, l: tb.l, c: tb.c, liveBar: true });
    }
  });
  if (!isEqTab(tab) && mk && freshPx && mk.src !== 'live-marks') {
    var lb = bars[bars.length - 1];
    var mmn = mk.t ? Math.floor(mk.t / 60000) * 60000 : null;
    if (mmn !== null && mmn > lb.t) {
      /* The historical endpoint keeps one candle per minute. */
      if (bFresh) bars.push({ t: mmn, o: lb.c, h: Math.max(lb.c, mk.p), l: Math.min(lb.c, mk.p), c: mk.p, liveBar: true });
    } else if (mmn !== null && mmn === lb.t) {
      lb.c = mk.p; lb.h = Math.max(lb.h, mk.p); lb.l = Math.min(lb.l, mk.p);
    }
  }
  var n = bars.length, i0, i1 = n - 1;
  if (pos) {
    var ot = parseTsMs(pos.opened_ts_pt) || bars[Math.max(0, n - 30)].t;
    i0 = 0; while (i0 < n - 1 && bars[i0 + 1].t <= ot) i0++;
    i0 = Math.max(0, i0 - 6);
    if (i1 - i0 < 20) i0 = Math.max(0, i1 - 20);
  } else {
    i0 = Math.max(0, n - 75);
    if (isEqTab(tab)) {
      var sessionDay = ptParts(bars[n - 1].t).iso;
      while (i0 < n - 1 && ptParts(bars[i0].t).iso !== sessionDay) i0++;
      /* A tick may start a new session before the next bars response. */
    }
  }
  var rightPad = pos ? 5 : 2;
  var visCount = (i1 - i0 + 1) + rightPad;
  var defaultCount = visCount;
  var customTime = !!view.count || !!view.anchor;
  if (view.count) visCount = tcClamp(view.count, Math.min(5, n + rightPad), Math.max(defaultCount, n + rightPad, 5));
  var viewPad = customTime ? tcPad(rightPad, visCount, defaultCount) : rightPad;
  var latestStart = Math.max(0, n + viewPad - visCount);
  var start = i0;
  if (view.anchor) {
    start = tcClamp(tcDecode(bars, view.anchor), 0, latestStart);
  } else if (view.count) {
    start = latestStart;
  }
  var firstBar = Math.max(0, Math.floor(start));
  var lastBar = Math.min(n - 1, Math.ceil(start + visCount) - 1);
  if (customTime) {
    if (lastBar < firstBar) lastBar = firstBar;
    i1 = live.follow ? n - 1 : lastBar;
  }
  var tagLines = [];
  if (pos && mk) {
    var tagPos = isEqTab(tab) ? openByTab(d)[tab] : pos;
    var calloutMk = tagPos && tagPos.callout ? tradeMark(tagPos, d) : null;
    var tagPnl = tagPos && tagPos.callout
      ? (calloutMk && calloutMk.fresh ? posPnl(tagPos, calloutMk) : { pts: null, usd: null })
      : posPnl(tagPos, mk);
    if (tagPnl.pts !== null) {
      if (W < 520) {
        tagLines = [tagPnl.usd !== null ? usd(tagPnl.usd, true) : pts(tagPnl.pts, true) + 'p'];
      } else {
        tagLines = [pts(tagPnl.pts, true) + ' pts'];
        if (tagPnl.usd !== null) tagLines[0] += ' · ' + usd(tagPnl.usd, true);
      }
    } else if (isEqTab(tab) && tagPnl.usd !== null) {
      tagLines = [usd(tagPnl.usd, true)];
    }
  }
  var padR = 64, padB = 20, padT = 8;
  g.font = '700 11px "IBM Plex Mono", ui-monospace, Menlo, monospace';
  if (mk) padR = Math.max(padR, Math.ceil(g.measureText(px(mk.p)).width + 16));
  tagLines.forEach(function(t){ padR = Math.max(padR, Math.ceil(g.measureText(t).width + 16)); });
  var pw = W - padR, ph = H - padB - padT;
  var slot = pw / visCount;
  var collapsed = slot < 2.5;
  var wickDev = Math.max(1, Math.round(dpr));
  var bodyDev = Math.max(1, Math.round(tcClamp(slot * 0.70, 1, 200) * dpr));
  var maxBodyDev = Math.max(1, Math.floor(slot * dpr) - 1);
  bodyDev = Math.min(bodyDev, maxBodyDev);
  if (wickDev > bodyDev) wickDev = bodyDev;
  if ((bodyDev - wickDev) % 2 !== 0) {
    if (bodyDev + 1 <= maxBodyDev && bodyDev + 1 <= Math.round(200 * dpr)) bodyDev++;
    else if (bodyDev > 1) bodyDev--;
  }
  var bw = (collapsed ? wickDev : bodyDev) / dpr;
  function xAt(i){ return (i - start) * slot + slot / 2; }
  var lo = Infinity, hi = -Infinity;
  for (var i = firstBar; i <= lastBar; i++) { lo = Math.min(lo, bars[i].l); hi = Math.max(hi, bars[i].h); }
  var lv = pos ? tpLevels(pos, d) : [];
  if (pos && isEqTab(tab)) {
    var originalPos = openByTab(d)[tab];
    if (isOptionTrade(originalPos)) lv = eqOptionChart(originalPos, bars, d).levels;
    else lv = eqLevels(originalPos, d);
  }
  if (pos) {
    [num(pos.entry_price), num(pos.stop_price)].concat(lv.map(function(l){ return l.p; })).forEach(function(p){ if (p !== null) { lo = Math.min(lo, p); hi = Math.max(hi, p); } });
  }
  var closed = !pos ? lastClosedFor(tab, d) : null;
  if (closed && closed.callout && isEqTab(tab)) {
    /* Closed option premiums are shown in the history list; chart uses underlying candles only. */
    var barAt = function(v){
      var ms = parseTsMs(v); if (!ms || !bars.length || ms < bars[0].t - 60000) return null;
      var found = bars[0];
      for (var bi = 0; bi < bars.length; bi++) { if (bars[bi].t <= ms) found = bars[bi]; else break; }
      return found;
    };
    var entryBar = barAt(closed.opened_ts_pt), exitBar = barAt(closedTime(closed));
    var mapped = eqOptionChart(closed, bars, d).pos;
    var mappedEntry = mapped.entry_price;
    closed = entryBar && exitBar ? Object.assign({}, closed, {
      entry_price: mappedEntry,
      exit_price: exitBar.c, close_price: null, exit: null
    }) : null;
  }
  if (closed && isEqTab(tab) && closed.option_symbol) {
    var closeRef = bars[n - 1].c;
    if ([num(closed.entry_price), exitOf(closed)].some(function(v){ return v !== null && (v <= closeRef * 0.5 || v >= closeRef * 1.5); })) closed = null;
  }
  if (closed) { [num(closed.entry_price), exitOf(closed)].forEach(function(p){ if (p !== null) { lo = Math.min(lo, p); hi = Math.max(hi, p); } }); }
  if (mk && freshPx) { lo = Math.min(lo, mk.p); hi = Math.max(hi, mk.p); }
  if (!isFinite(lo) || !isFinite(hi)) return;
  var pad = (hi - lo) * 0.08 || 1; lo -= pad; hi += pad;
  var manualPrice = tcFinite(view.lo) && tcFinite(view.hi) && view.hi > view.lo;
  if (manualPrice) { lo = view.lo; hi = view.hi; }
  function Y(p){ return padT + (hi - p) / (hi - lo) * ph; }
  function snapDev(v){ return Math.round(v * dpr) / dpr; }
  function lineDev(v){ return (Math.floor(v * dpr) + 0.5) / dpr; }
  live.chartView = {
    canvas: cv, tab: tab, bars: bars, n: n, start: start, count: visCount, defaultCount: defaultCount,
    first: firstBar, last: lastBar, lo: lo, hi: hi, W: W, H: H, pw: pw, ph: ph,
    padT: padT, padB: padB, padR: padR, slot: slot, bodyWidth: bw, rightPad: rightPad,
    follow: live.follow, manualPrice: manualPrice, dpr: dpr
  };
  /* grid */
  g.font = '10px "IBM Plex Mono", ui-monospace, Menlo, monospace'; g.textBaseline = 'middle';
  var steps = 5;
  var axisPriceH = 18, axisTagH = tagLines.length * 16;
  var axisPriceTop = mk ? Math.max(0, Math.min(H - padB - axisPriceH, Y(mk.p) - axisPriceH / 2)) : 0;
  var axisTagTop = axisPriceTop + axisPriceH + 1;
  if (axisTagH && axisTagTop + axisTagH > H - padB) axisTagTop = axisPriceTop - axisTagH - 1;
  for (var s = 0; s <= steps; s++) {
    var p = lo + (hi - lo) * s / steps, y = Y(p);
    g.strokeStyle = '#1a1d22'; g.beginPath(); g.moveTo(0, y); g.lineTo(pw, y); g.stroke();
    var covered = pos && mk && (Math.abs(y - (axisPriceTop + axisPriceH / 2)) < axisPriceH / 2 + 8 ||
      (axisTagH && y > axisTagTop - 8 && y < axisTagTop + axisTagH + 8));
    if (!covered) { g.fillStyle = '#6b7280'; g.textAlign = 'left'; g.fillText(px(p), pw + 6, y); }
  }
  var tStep = Math.max(1, Math.round(visCount / (W < 500 ? 4 : 8)));
  g.textAlign = 'center';
  var lastTimeRight = -Infinity;
  for (var j = Math.ceil(firstBar / tStep) * tStep; j <= lastBar; j += tStep) {
    var x = xAt(j); if (x < 0 || x > pw) continue;
    var timeLabel = TC_TIME.format(new Date(bars[j].t)), halfTime = g.measureText(timeLabel).width / 2;
    var tx = tcClamp(x, halfTime + 2, Math.max(halfTime + 2, pw - halfTime - 2));
    if (tx - halfTime < lastTimeRight + 6) continue;
    g.fillStyle = '#6b7280';
    g.fillText(timeLabel, tx, H - padB / 2);
    lastTimeRight = tx + halfTime;
  }
  /* All market overlays and candles share the same clipped plot area. */
  g.save(); g.beginPath(); g.rect(0, 0, pw, H - padB); g.clip();
  /* zones */
  if (pos) {
    var e = num(pos.entry_price), stp = num(pos.stop_price);
    if (e !== null && stp !== null) { g.fillStyle = 'rgba(239,83,80,0.16)'; var ya = Y(e), yb = Y(stp); g.fillRect(0, Math.min(ya, yb), pw, Math.abs(yb - ya)); }
    var prev = e;
    lv.forEach(function(l, k){
      if (prev === null) return;
      g.fillStyle = k % 2 ? 'rgba(38,166,154,0.20)' : 'rgba(38,166,154,0.11)';
      var y1 = Y(prev), y2 = Y(l.p); g.fillRect(0, Math.min(y1, y2), pw, Math.abs(y2 - y1));
      prev = l.p;
    });
  }
  /* candles: body width and gaps follow the current bar spacing. */
  for (var k2 = firstBar; k2 <= lastBar; k2++) {
    var b = bars[k2], xx = xAt(k2); if (xx < -slot || xx > pw + slot) continue;
    var up = b.c >= b.o, col = up ? '#26a69a' : '#ef5350';
    g.fillStyle = col;
    var wickLeftDev = Math.round(xx * dpr - wickDev / 2);
    var centerDev = wickLeftDev + wickDev / 2;
    var highDev = Math.round(Y(b.h) * dpr), lowDev = Math.round(Y(b.l) * dpr);
    g.fillRect(wickLeftDev / dpr, highDev / dpr, wickDev / dpr, Math.max(1, lowDev - highDev) / dpr);
    if (!collapsed) {
      var yo = Y(b.o), yc = Y(b.c);
      var topDev = Math.round(Math.min(yo, yc) * dpr), bottomDev = Math.round(Math.max(yo, yc) * dpr);
      g.fillRect((centerDev - bodyDev / 2) / dpr, topDev / dpr, bodyDev / dpr, Math.max(1, bottomDev - topDev) / dpr);
    }
  }
  /* lines: thin dashed lines, labels stacked in a right-hand column so they never collide */
  var lineLabels = [];
  function hline(p, color, label, dash){
    if (p === null || p === undefined) return;
    var y = Y(p);
    if (y < 0 || y > H - padB) return;
    g.save(); g.strokeStyle = color; g.lineWidth = 1 / dpr; if (dash) g.setLineDash(dash);
    g.beginPath(); g.moveTo(0, lineDev(y)); g.lineTo(pw, lineDev(y)); g.stroke(); g.restore();
    lineLabels.push({ y: y, color: color, label: label });
  }
  function drawLineLabels(){
    lineLabels.sort(function(a, b){ return a.y - b.y; });
    var lastY = -99;
    g.font = '600 10px "IBM Plex Mono", ui-monospace, Menlo, monospace'; g.textAlign = 'right';
    lineLabels.forEach(function(l){
      var y = Math.max(l.y, lastY + 11); lastY = y;
      var w = g.measureText(l.label).width;
      g.fillStyle = 'rgba(13,15,18,0.78)'; g.fillRect(4, y - 6, w + 6, 12);
      g.fillStyle = l.color; g.fillText(l.label, 7 + w, y);
    });
  }
  function idxAt(ms){ var idx = -1; for (var q = 0; q < n; q++) { if (bars[q].t <= ms) idx = q; else break; } return idx; }
  function marker(ms, p, color, shape){
    if (!ms || p === null) return;
    var idx = idxAt(ms); if (idx < 0) return;
    var mx = xAt(idx); if (mx < 0 || mx > pw) return;
    g.fillStyle = color;
    if (shape === 'tri') { g.beginPath(); g.moveTo(mx, Y(p) - 9); g.lineTo(mx + 4.5, Y(p) - 2); g.lineTo(mx - 4.5, Y(p) - 2); g.closePath(); g.fill(); }
    else { g.beginPath(); g.arc(mx, Y(p), 3.5, 0, Math.PI * 2); g.fill(); g.strokeStyle = '#0d0f12'; g.stroke(); }
  }
  if (pos) {
    var en = num(pos.entry_price);
    hline(num(pos.stop_price), '#ef5350', 'STOP ' + px(pos.stop_price), [4, 3]);
    hline(en, '#e6e0cc', 'ENTRY ' + px(en), [2, 3]);
    lv.forEach(function(l){ hline(l.p, l.runner ? '#22c7e8' : '#26a69a', l.name + ' ' + px(l.p) + (l.hit ? ' ✓' : ''), [4, 3]); });
    var ot2 = parseTsMs(pos.opened_ts_pt) || 0, dir = dirOf(pos);
    lv.forEach(function(l){
      if (!l.hit || l.runner) return;
      for (var q = 0; q < n; q++) {
        if (bars[q].t + 60000 <= ot2) continue;
        if ((dir > 0 && bars[q].h >= l.p) || (dir < 0 && bars[q].l <= l.p)) {
          var mx = xAt(q), my = Y(l.p);
          if (mx >= 0 && mx <= pw) {
            g.fillStyle = '#ffb000'; g.beginPath(); g.moveTo(mx, my - 6); g.lineTo(mx + 5, my); g.lineTo(mx, my + 6); g.lineTo(mx - 5, my); g.closePath(); g.fill();
          }
          break;
        }
      }
    });
    marker(ot2, en, '#e6e0cc');
  } else if (closed) {
    var ce = num(closed.entry_price), cx = exitOf(closed);
    var win = num(closed.realized_pnl_usd) >= 0;
    hline(ce, '#e6e0cc', 'LAST ENTRY ' + px(ce), [2, 3]);
    hline(cx, win ? '#26a69a' : '#ef5350', 'LAST EXIT ' + px(cx), [2, 3]);
    marker(parseTsMs(closed.opened_ts_pt), ce, '#e6e0cc');
    marker(parseTsMs(closedTime(closed)), cx, win ? '#26a69a' : '#ef5350', 'tri');
  }
  drawLineLabels();
  g.restore();
  /* last price + P/L tag */
  if (mk) {
    var yp = Y(mk.p);
    var pc = freshPx ? (mk.p >= (bars[Math.min(i1, n - 1)].o) ? '#26a69a' : '#ef5350') : '#6b7280';
    g.save(); g.beginPath(); g.rect(0, 0, pw, H - padB); g.clip();
    g.strokeStyle = pc; g.lineWidth = 1 / dpr; g.setLineDash([2, 3]); g.beginPath(); g.moveTo(0, lineDev(yp)); g.lineTo(pw, lineDev(yp)); g.stroke(); g.restore();
    var priceText = px(mk.p);
    var bg = pc;
    var bx = pw + 3, tw = W - bx - 2;
    if (pos) {
      var plH = tagLines.length * 16;
      var priceH = 18;
      var bottom = H - padB;
      var priceTop = Math.max(0, Math.min(bottom - priceH, yp - priceH / 2));
      var plTop = priceTop + priceH + 1;
      if (tagLines.length && plTop + plH > bottom) plTop = priceTop - plH - 1;
      var plBg = bg;
      if (tagLines.length) {
        plBg = !freshPx ? '#3a3f47' : (tagPnl.pts !== null ? tagPnl.pts : tagPnl.usd) > 0 ? '#1f8f85' : (tagPnl.pts !== null ? tagPnl.pts : tagPnl.usd) < 0 ? '#c9433f' : '#3a3f47';
      }
      g.fillStyle = '#0d0f12';
      g.fillRect(pw + 1, priceTop - 1, W - pw - 1, priceH + 2);
      g.fillStyle = bg; g.fillRect(bx, priceTop, tw, priceH);
      g.font = '700 11px "IBM Plex Mono", ui-monospace, Menlo, monospace';
      g.textAlign = 'center'; g.fillStyle = '#fff';
      g.fillText(priceText, bx + tw / 2, priceTop + priceH / 2);
      if (tagLines.length) {
        g.fillStyle = '#0d0f12'; g.fillRect(pw + 1, plTop - 1, W - pw - 1, plH + 2);
        g.fillStyle = plBg; g.fillRect(bx, plTop, tw, plH);
        g.fillStyle = '#fff';
        tagLines.forEach(function(t, i){ g.fillText(t, bx + tw / 2, plTop + 8 + i * 16); });
      }
    } else {
      var flatPriceY = tcClamp(yp, 9, H - padB - 9);
      g.font = '700 11px "IBM Plex Mono", ui-monospace, Menlo, monospace';
      g.fillStyle = bg; g.fillRect(bx, flatPriceY - 9, tw, 18);
      g.fillStyle = '#fff'; g.textAlign = 'center'; g.fillText(priceText, bx + tw / 2, flatPriceY);
    }
  }
  if (!bFresh && !(isEqTab(tab) && freshPx)) {
    g.font = '10px "IBM Plex Mono", ui-monospace, Menlo, monospace';
    var staleLabel = asOfTxt(bars[n - 1].t + 60000);
    var staleWidth = g.measureText(staleLabel).width;
    g.fillStyle = 'rgba(13,15,18,0.92)';
    g.fillRect(pw - staleWidth - 10, padT - 1, staleWidth + 8, 14);
    g.fillStyle = '#857d6a'; g.textAlign = 'right';
    g.fillText(staleLabel, pw - 6, padT + 6);
  }
  updateChartHead(host, tab, mk, isEqTab(tab) ? freshPx : freshPx && (bFresh || (mk && (mk.src === 'live-marks' || mk.src === 'rt'))));
}
function updateChartHead(host, tab, mk, fresh){
  var pxEl = host.querySelector('[data-tc="px"]'), as = host.querySelector('[data-tc="asof"]'), lv = host.querySelector('[data-tc="live"]');
  if (pxEl) {
    tcText(pxEl, mk ? px(mk.p) : '—');
    if (pxEl.classList.contains('mut') !== !fresh) pxEl.classList.toggle('mut', !fresh);
  }
  if (as) tcText(as, mk ? (fresh ? clockPT(mk.t || Date.now()) : asOfTxt(mk.t)) : '');
  if (lv) tcHidden(lv, !fresh);
  syncChartTabs(host, tab);
  var v = tcView(tab);
  var fb = host.querySelector('[data-tc="follow"]');
  if (fb) tcHidden(fb, !(v.count || v.anchor || (tcFinite(v.lo) && tcFinite(v.hi))));
}
function scheduleDraw(){ if (!live.raf) live.raf = requestAnimationFrame(drawChart); }
function bindChart(){
  var host = document.getElementById('ltb-chart'); if (!host || host.__bound) return;
  host.__bound = true;
  var fb = host.querySelector('[data-tc="follow"]');
  var cv = host.querySelector('canvas');
  var handle = host.querySelector('[data-tc="resize"]');
  var pointers = new Map(), gesture = null, resize = null, lastTap = null;
  function current(){
    var c = live.chartView;
    return c && c.canvas === cv && c.tab === (selectedTab || 'MES') ? c : null;
  }
  function point(e){
    var r = cv.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }
  function region(c, p){
    if (p.x >= c.pw) return 'price';
    if (p.y >= c.H - c.padB - (c.H < 330 ? 3 : 0)) return 'time';
    return 'plot';
  }
  function cursor(c, p){
    var a = region(c, p);
    return a === 'price' ? 'ns-resize' : a === 'time' ? 'ew-resize' : gesture ? 'grabbing' : 'grab';
  }
  function setCursor(s){ if (cv.style.cursor !== s) cv.style.cursor = s; }
  host.__tcActive = function(){ return !!(gesture || resize); };
  if (fb) fb.onclick = function(){ tcReset(selectedTab || 'MES'); };
  tcApplyHeight(cv, selectedTab || 'MES');

  function begin(e, mode){
    var c = current(); if (!c) return;
    var p = point(e);
    gesture = {
      mode: mode || region(c, p), tab: c.tab, x: e.clientX, y: e.clientY,
      start: tcEncode(c.bars, tcCurrentStart(c)), count: tcCurrentCount(c),
      follow: !tcView(c.tab).anchor, lo: c.lo, hi: c.hi, moved: false
    };
    live.drag = { x: e.clientX, end: null };
  }
  function pinchStart(){
    var c = current(); if (!c || pointers.size < 2) return;
    var ps = Array.from(pointers.values()), a = ps[0], b = ps[1], r = cv.getBoundingClientRect();
    var mid = (a.x + b.x) / 2 - r.left;
    gesture = {
      mode: 'pinch', tab: c.tab, x: mid, y: (a.y + b.y) / 2,
      distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
      start: tcEncode(c.bars, tcCurrentStart(c)), count: tcCurrentCount(c),
      follow: !tcView(c.tab).anchor, moved: true
    };
  }
  cv.addEventListener('pointerdown', function(e){
    var c = current(); if (!c) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (e.pointerType !== 'touch' && pointers.size) return;
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    try { cv.setPointerCapture(e.pointerId); } catch (x) {}
    if (e.pointerType === 'touch') e.preventDefault();
    if (pointers.size === 1) begin(e);
    else if (pointers.size === 2) pinchStart();
  });
  cv.addEventListener('pointermove', function(e){
    if (pointers.has(e.pointerId)) return;
    var c = current(); if (!c) return;
    if (e.pointerType !== 'touch') setCursor(cursor(c, point(e)));
  });
  function onWindowMove(e){
    if (!pointers.has(e.pointerId) || !host.isConnected) return;
    var c = current(); if (!c) return;
    var p = point(e);
    if (!pointers.has(e.pointerId)) {
      if (e.pointerType !== 'touch') setCursor(cursor(c, p));
      return;
    }
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    var q = gesture; if (!q || q.tab !== c.tab) return;
    if (q.mode === 'pinch') {
      if (pointers.size < 2) return;
      var ps = Array.from(pointers.values()), r = cv.getBoundingClientRect();
      var dist = Math.max(1, Math.hypot(ps[0].x - ps[1].x, ps[0].y - ps[1].y));
      var mid = (ps[0].x + ps[1].x) / 2 - r.left;
      var count = tcClamp(q.count * q.distance / dist, Math.min(5, c.n + c.rightPad), tcMaxCount(c));
      var movedMid = Math.abs(mid - q.x) > 8;
      if (q.follow && !movedMid) tcSetTime(c, tcLatest(c, count), count, true);
      else {
        q.follow = false;
        var initial = tcDecode(c.bars, q.start);
        var at = initial + q.x / c.pw * q.count;
        tcSetTime(c, at - mid / c.pw * count, count, false);
      }
      return;
    }
    var dx = e.clientX - q.x, dy = e.clientY - q.y;
    if (!q.moved) {
      if (Math.abs(dx) < 3 && Math.abs(dy) < 3) return;
      q.moved = true;
    }
    var v = tcView(c.tab);
    setCursor(q.mode === 'price' ? 'ns-resize' : q.mode === 'time' ? 'ew-resize' : 'grabbing');
    if (q.mode === 'time') {
      var next = tcClamp(q.count * Math.exp(-dx / Math.max(180, c.pw) * 2.2), Math.min(5, c.n + c.rightPad), tcMaxCount(c));
      var right = tcDecode(c.bars, q.start) + q.count;
      tcSetTime(c, right - next, next, q.follow);
    } else if (q.mode === 'price') {
      if (!tcFinite(v.baseSpan)) v.baseSpan = q.hi - q.lo;
      var span = tcClamp((q.hi - q.lo) * Math.exp(dy / Math.max(160, c.ph) * 2), v.baseSpan / 20, v.baseSpan * 20);
      var center = (q.hi + q.lo) / 2;
      v.lo = center - span / 2; v.hi = center + span / 2;
      tcChanged(c.tab);
    } else if (q.mode === 'plot') {
      if (Math.abs(dx) >= 3 || !q.horizontalOnly) {
        var start = tcDecode(c.bars, q.start) - dx / c.pw * q.count;
        if (Math.abs(dx) >= 3) tcSetTime(c, start, q.count, false);
      }
      if (tcFinite(v.lo) && tcFinite(v.hi) && Math.abs(dy) >= 3) {
        var shift = dy / c.ph * (q.hi - q.lo);
        v.lo = q.lo + shift; v.hi = q.hi + shift;
        tcChanged(c.tab);
      }
    }
  }
  function endPointer(e){
    if (!pointers.has(e.pointerId)) return;
    pointers.delete(e.pointerId);
    var q = gesture;
    if (e.pointerType === 'touch' && e.type === 'pointerup' && q && !q.moved && (q.mode === 'time' || q.mode === 'price')) {
      var now = Date.now();
      if (lastTap && lastTap.mode === q.mode && now - lastTap.at < 350 && Math.abs(lastTap.x - e.clientX) < 24 && Math.abs(lastTap.y - e.clientY) < 24) {
        tcReset(q.tab); lastTap = null;
      } else lastTap = { mode: q.mode, at: now, x: e.clientX, y: e.clientY };
    }
    if (pointers.size === 1) {
      var remaining = Array.from(pointers.values())[0];
      begin({ clientX: remaining.x, clientY: remaining.y }, 'plot');
      if (gesture) gesture.moved = true;
    } else if (pointers.size >= 2) pinchStart();
    else {
      gesture = null; live.drag = null;
      tcFlush();
      var c = current(); if (c && e.pointerType !== 'touch') setCursor(cursor(c, point(e)));
    }
  }
  function onWindowUp(e){ if (pointers.has(e.pointerId)) endPointer(e); }
  function onWindowResizeMove(e){
    if (!resize || resize.id !== e.pointerId || !host.isConnected) return;
    setHeight(resize.h + e.clientY - resize.y, resize.tab);
  }
  function onWindowResizeUp(e){ if (resize && resize.id === e.pointerId) endResize(e); }
  if (live.chartDetach) live.chartDetach();
  window.addEventListener('pointermove', onWindowMove);
  window.addEventListener('pointerup', onWindowUp);
  window.addEventListener('pointercancel', onWindowUp);
  window.addEventListener('pointermove', onWindowResizeMove);
  window.addEventListener('pointerup', onWindowResizeUp);
  window.addEventListener('pointercancel', onWindowResizeUp);
  function onWindowBlur(){
    pointers.clear(); gesture = null; live.drag = null;
    if (resize) { resize = null; handle.classList.remove('on'); }
    tcFlush();
  }
  window.addEventListener('blur', onWindowBlur);
  live.chartDetach = function(){
    window.removeEventListener('blur', onWindowBlur);
    window.removeEventListener('pointermove', onWindowMove);
    window.removeEventListener('pointerup', onWindowUp);
    window.removeEventListener('pointercancel', onWindowUp);
    window.removeEventListener('pointermove', onWindowResizeMove);
    window.removeEventListener('pointerup', onWindowResizeUp);
    window.removeEventListener('pointercancel', onWindowResizeUp);
  };
  cv.addEventListener('pointerup', endPointer);
  cv.addEventListener('pointercancel', endPointer);
  cv.addEventListener('dblclick', function(e){
    var c = current(); if (!c) return;
    var a = region(c, point(e));
    if (a === 'time' || a === 'price') { e.preventDefault(); tcReset(c.tab); }
  });
  cv.addEventListener('wheel', function(e){
    var c = current(); if (!c) return;
    e.preventDefault();
    var unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? c.H : 1;
    var dx = e.deltaX * unit, dy = e.deltaY * unit;
    if (!e.ctrlKey && (e.shiftKey || Math.abs(dx) > Math.abs(dy))) {
      var horizontal = Math.abs(dx) > Math.abs(dy) ? dx : dy;
      var count = tcCurrentCount(c);
      tcSetTime(c, tcCurrentStart(c) + horizontal / c.pw * count, count, false);
      return;
    }
    var delta = tcClamp(dy, -240, 240);
    var fraction = tcClamp(point(e).x / c.pw, 0, 1);
    tcZoom(c, tcCurrentCount(c) * Math.exp(delta * (e.ctrlKey ? 0.01 : 0.002)), fraction);
  }, { passive: false });

  function setHeight(h, tab){
    var v = tcView(tab);
    v.height = Math.round(tcClamp(h, 200, 1000));
    tcChanged(tab);
  }
  handle.addEventListener('pointerdown', function(e){
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (resize) return;
    e.preventDefault();
    resize = { id: e.pointerId, y: e.clientY, h: cv.clientHeight, tab: selectedTab || 'MES' };
    try { handle.setPointerCapture(e.pointerId); } catch (x) {}
    handle.classList.add('on');
  });
  handle.addEventListener('pointermove', function(e){
    if (!resize || resize.id !== e.pointerId) return;
    setHeight(resize.h + e.clientY - resize.y, resize.tab);
  });
  function endResize(e){
    if (!resize || resize.id !== e.pointerId) return;
    resize = null; handle.classList.remove('on'); tcFlush();
  }
  handle.addEventListener('pointerup', endResize);
  handle.addEventListener('pointercancel', endResize);
  handle.addEventListener('keydown', function(e){
    var tab = selectedTab || 'MES', step = e.shiftKey ? 50 : 10;
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault(); setHeight(cv.clientHeight + (e.key === 'ArrowDown' ? step : -step), tab); tcFlush();
    } else if (e.key === 'Home') {
      e.preventDefault(); tcView(tab).height = null; tcChanged(tab); tcFlush();
    }
  });
  handle.addEventListener('dblclick', function(){
    var tab = selectedTab || 'MES'; tcView(tab).height = null; tcChanged(tab); tcFlush();
  });
  [cv, handle].forEach(function(el){
    el.addEventListener('touchmove', function(e){ if (e.cancelable) e.preventDefault(); }, { passive: false });
  });
  if (window.ResizeObserver) {
    if (live.chartObserver) live.chartObserver.disconnect();
    live.chartObserver = new ResizeObserver(scheduleDraw);
    live.chartObserver.observe(cv);
  }
}


function layoutRails(){
  root.querySelectorAll('.pc-rail').forEach(function(rail){
    var W = rail.clientWidth; if (!W) return;
    var tks = [].slice.call(rail.querySelectorAll('.pc-tk'));
    ['b', 'span'].forEach(function(part){
      var items = tks.map(function(tk){ var el = tk.querySelector(part); return { x: parseFloat(tk.style.left) / 100 * W, w: el ? el.offsetWidth : 0 }; });
      var rows = railLayout(items);
      var maxr = 0;
      tks.forEach(function(tk, i){ var el = tk.querySelector(part); if (!el) return; var r = rows[i] || 0; maxr = Math.max(maxr, r);
        if (part === 'b') el.style.top = (-12 - r * 11) + 'px'; else el.style.top = (31 + r * 11) + 'px';
      });
      if (part === 'b') rail.style.marginTop = (14 + maxr * 11) + 'px'; else rail.style.marginBottom = (4 + maxr * 11) + 'px';
    });
  });
}
/* ---- live updates without rebuilding the page ---- */
function flash(el, up){
  if (!el) return;
  el.classList.remove('fl-u', 'fl-d'); void el.offsetWidth; el.classList.add(up ? 'fl-u' : 'fl-d');
}
function rtCandles(tab){
  var RT = window.AttacheFuturesRT;
  if (!RT || (tab !== 'MES' && tab !== 'MNQ' && tab !== 'SPX' && tab !== 'SPY' && tab !== 'QQQ') || !rtFor(tab)) return [];
  return RT.candles(tab);
}
function updateLiveDom(){
  var d = state.data; if (!d) return;
  var anyFresh = false;
  list(d.active_trades).concat(list(d.options_active_trades)).concat(calloutChartRows(d)).forEach(function(t){
    var id = String(t.id || (t.instrument + t.opened_ts_pt));
    var card = null;
    root.querySelectorAll('.pc').forEach(function(c){ if (c.getAttribute('data-id') === id) card = c; });
    if (!card) {
      var otherMk = tradeMark(t, d);
      if (otherMk && otherMk.fresh) anyFresh = true;
      return;
    }
    var mk = tradeMark(t, d), pnl = posPnl(t, mk), fresh = !!(mk && mk.fresh);
    if (fresh) anyFresh = true;
    card.classList.toggle('pc-stale', !fresh);
    var le = card.querySelector('[data-pc="live"]'); if (le) le.hidden = !fresh;
    var pe = card.querySelector('[data-pc="pnl"]');
    if (pe && t.callout && !fresh) {
      var cu0 = pe.querySelector('[data-pc="usd"]'), cp0 = pe.querySelector('[data-pc="pts"]');
      if (cu0) cu0.textContent = '—';
      if (cp0) cp0.textContent = '';
      pe.classList.add('mut');
    }
    if (pe && pnl.usd !== null && !(t.callout && !fresh)) {
      var u = pe.querySelector('[data-pc="usd"]'), pp = pe.querySelector('[data-pc="pts"]');
      var txt = usd(pnl.usd, true);
      if (u && u.textContent !== txt) {
        var prev = live.prevMarks[id];
        u.textContent = txt; if (pp) pp.textContent = t.callout ? (mk && num(t.entry_price) ? pctTxt((mk.p - num(t.entry_price)) / Math.abs(num(t.entry_price)) * 100) : '') : pts(pnl.pts, true) + ' pts';
        pe.classList.remove('up', 'dn'); if (pnl.usd) pe.classList.add(pnl.usd > 0 ? 'up' : 'dn');
        if (fresh && prev !== undefined && prev !== pnl.usd) flash(pe, pnl.usd > prev);
      }
      if (fresh || live.prevMarks[id] === undefined) live.prevMarks[id] = pnl.usd;
      pe.classList.toggle('mut', !fresh);
    }
    var me = card.querySelector('[data-pc="mark"]'); if (me && mk) me.textContent = px(mk.p);
    var ae = card.querySelector('[data-pc="asof"]'); if (ae) ae.textContent = mk ? (fresh ? clockPT(mk.t || Date.now()) : asOfTxt(mk.t)) : 'awaiting mark';
    var mm = card.querySelector('.pc-mark'); if (mm) mm.classList.toggle('mut', !fresh);
    var rail = card.querySelector('.pc-rail');
    if (rail && mk) { var tmp = document.createElement('div'); tmp.innerHTML = railHtml(t, mk, d); var nr = tmp.firstChild; if (nr && nr.innerHTML !== rail.innerHTML) rail.innerHTML = nr.innerHTML; }
    var te = card.querySelector('[data-pc="time"]');
    if (te) { var op = +te.getAttribute('data-open'); if (op) te.textContent = 'in trade ' + fmtDur(Date.now() - op); }
  });
  updateCalloutLists();
  var dot = document.getElementById('ltb-livedot');
  if (dot) {
    var freshAny = anyFresh;
    if (!freshAny) { var ob = openByTab(d); if (!Object.keys(ob).length) { var pf = priceFor('MES', d); freshAny = !!(pf && pf.fresh); } }
    dot.classList.toggle('on', freshAny && !state.failed);
  }
  root.querySelectorAll('.ltb-q').forEach(function(el){
    if(el.getAttribute('data-rt')==='1') return;
    var ins=el.querySelector('.ins'), k=ins?ins.textContent:'';
    var q=d.quotes&&d.quotes[k]; if(!q) return;
    var st=stripQuoteStale(k,q);
    if(st===el.classList.contains('st') && st===!el.querySelector('.ltb-lv')) return;
    el.classList.toggle('st',st);
    var hd=el.querySelector('.ltb-qh'), lv=el.querySelector('.ltb-lv'), te=el.querySelector('.ltb-qt');
    if(st&&lv) lv.remove();
    if(!st&&!lv&&hd) hd.insertAdjacentHTML('beforeend','<span class="ltb-pill ltb-lv">LIVE</span>');
    var ts=q.quote_ts_pt?ptTime(q.quote_ts_pt):(q.quote_ts_utc?ptTime(q.quote_ts_utc):'—');
    if(te) te.textContent=(st?'As of ':'')+ts;
  });
  root.querySelectorAll('.ltb-q').forEach(function(q){
    var ins = q.querySelector('.ins'); if (!ins) return;
    var tab = tabOf(ins.textContent);
    if (tab !== 'MES' && tab !== 'MNQ') return;
    var rt = rtFor(tab);
    if (rt) {
      if (!q.hasAttribute('data-rt-html')) q.setAttribute('data-rt-html', q.innerHTML);
      var pe = q.querySelector('.ltb-qp'); if (pe && pe.textContent !== px(rt.p)) pe.textContent = px(rt.p);
      var smalls = q.querySelectorAll('small, .mut, .ltb-qt');
      var te = smalls.length ? smalls[smalls.length - 1] : null;
      if (te) te.textContent = clockPT(rt.t);
      q.classList.remove('st');
      if (!q.querySelector('.ltb-lv')) { var hd = q.querySelector('.ltb-qh'); if (hd) hd.insertAdjacentHTML('beforeend', '<span class="ltb-pill ltb-lv">LIVE</span>'); }
      q.setAttribute('data-rt', '1');
    } else if (q.hasAttribute('data-rt-html')) {
      var baseName = ins.textContent;
      var baseQ = d.quotes && d.quotes[baseName];
      q.innerHTML = q.getAttribute('data-rt-html'); q.removeAttribute('data-rt-html'); q.removeAttribute('data-rt');
      if (baseQ) {
        var baseSt = stripQuoteStale(baseName, baseQ);
        q.classList.toggle('st', baseSt);
        var baseHd = q.querySelector('.ltb-qh'), baseLv = q.querySelector('.ltb-lv'), baseT = q.querySelector('.ltb-qt');
        if (baseSt && baseLv) baseLv.remove();
        if (!baseSt && !baseLv && baseHd) baseHd.insertAdjacentHTML('beforeend', '<span class="ltb-pill ltb-lv">LIVE</span>');
        var baseTs = baseQ.quote_ts_pt ? ptTime(baseQ.quote_ts_pt) : (baseQ.quote_ts_utc ? ptTime(baseQ.quote_ts_utc) : '—');
        if (baseT) baseT.textContent = (baseSt ? 'As of ' : '') + baseTs;
      }
    }
  });
  layoutRails();
  scheduleDraw();
}
function detectCloses(d){
  var ids = {};
  list(d.active_trades).concat(list(d.options_active_trades)).concat(calloutChartRows(d)).forEach(function(t){ ids[String(t.id)] = t; });
  if (live.prevOpen) {
    Object.keys(live.prevOpen).forEach(function(id){
      if (ids[id]) return;
      var c = list(d.recent_closed).concat(list(d.options_recent_closed)).concat(calloutRows(d, true)).filter(function(t){ return String(t.id) === id; })[0];
      showCloseFlash(live.prevOpen[id], c);
    });
  }
  live.prevOpen = ids;
}
function exitLabel(t){
  var s = String((t && (t.exit_basis || t.close_reason || t.exit_reason)) || '').toLowerCase();
  if (/time/.test(s)) return 'Time stop';
  if (/tp|target/.test(s)) return 'Target';
  if (/stop/.test(s)) return 'Stop';
  return 'Closed';
}
function showCloseFlash(open, c){
  var v = c ? num(c.realized_pnl_usd) : null;
  var el = document.createElement('div');
  el.className = 'pc-close ' + (v !== null && v < 0 ? 'dn' : 'up');
  el.setAttribute('role', 'status');
  el.innerHTML = '<b>' + esc((c || open).instrument || '') + ' closed</b> · ' + esc(c ? tlClosedLabel(c) : 'Closed') + (v !== null ? ' · ' + usd(v, true) : '');
  root.insertBefore(el, root.firstChild);
  setTimeout(function(){ el.classList.add('out'); setTimeout(function(){ if (el.parentNode) el.parentNode.removeChild(el); }, 600); }, 3200);
}

/* ---- feeds ---- */
function loadBars(){
  fetch(FEED.barsUrl, { cache: 'no-store' }).then(function(r){ return r.ok ? r.json() : null; }).then(function(j){
    if (j && j.symbols) { live.bars = j; live.barsAt = Date.now(); scheduleDraw(); }
  }).catch(function(){});
}
function markTime(v){
  var fields = FEED.marks.fields.time;
  for (var i = 0; i < fields.length; i++) {
    var tt = v[fields[i]];
    if (tt === null || tt === undefined || tt === '') continue;
    var t = typeof tt === 'number' ? (tt < 1e12 ? tt * 1000 : tt) : parseTsMs(tt);
    if (t !== null && isFinite(t)) return t;
  }
  return null;
}
function recordTickBar(tab, m){
  if (!liveMarkFresh(m, TAB_QUOTE[tab])) return;
  var minute = Math.floor(m.t / 60000) * 60000;
  var arr = live.tickBars[tab] || (live.tickBars[tab] = []);
  var last = arr[arr.length - 1];
  if (last && minute < last.t) return;
  if (last && minute === last.t) {
    last.c = m.p; last.h = Math.max(last.h, m.p); last.l = Math.min(last.l, m.p);
  } else {
    var hist = barsFor(tab), base = null;
    if (hist) for (var i = hist.bars.length - 1; i >= 0; i--) {
      var r = hist.bars[i], rt = +r[0] < 1e12 ? +r[0] * 1000 : +r[0];
      if (rt === minute) { base = r; break; }
      if (rt < minute) break;
    }
    var o = base ? +base[1] : m.p;
    arr.push({ t: minute, o: o, h: Math.max(base ? +base[2] : o, m.p), l: Math.min(base ? +base[3] : o, m.p), c: m.p });
  }
  while (arr.length > 500) arr.shift();
}
function ingestMarks(j){
  if (!j || typeof j !== 'object') return false;
  var F = FEED.marks.fields;
  var src = j[F.marks] || j.prices || j.symbols || j.quotes || j.s;
  if (!src || typeof src !== 'object' || j.ok === false) return false;
  var now = Date.now(), next = {}, nextPos = {}, got = 0;
  function read(sym, v, option){
    var tab = tabOf(sym); if (!tab || !v || typeof v !== 'object') return null;
    var p = null;
    for (var i = 0; i < F.price.length; i++) { if (v[F.price[i]] !== undefined && v[F.price[i]] !== null) { p = num(v[F.price[i]]); break; } }
    if (p === null || !(p > 0)) return null;
    var t = markTime(v);
    return { p: p, t: t, rx: now, stale: v[F.stale] === true || t === null };
  }
  function put(sym, v){
    var tab = tabOf(sym), m = read(sym, v, false);
    if (!tab) return;
    if (!m) { next[tab] = null; return; }
    var prev = next[tab];
    if (prev && prev.t && m.t && prev.t > m.t) return;
    next[tab] = m; got++;
  }
  if (Array.isArray(src)) src.forEach(function(r){ if (r && typeof r === 'object') put(r.symbol || r.sym || r.instrument, r); });
  else Object.keys(src).forEach(function(k){ put(k, src[k]); });
  var posList = Array.isArray(j[F.positions]) ? j[F.positions] : [];
  posList.forEach(function(r){
    if (!r || r.id === undefined || r.id === null) return;
    if (r.kind === 'callout') {
      var cp = num(r.mark), ct = markTime(r);
      if (cp !== null && cp >= 0) {
        var ce = num(r.entry_price), cq = num(r.remaining_contracts), cu = num(r.unrealized_usd);
        if (cu === null && ce !== null && cq !== null) cu = (cp - ce) * cq * 100;
        nextPos[String(r.id)] = { p: cp, t: ct, rx: now, stale: r.stale === true || ct === null, pts: null, usd: cu };
      }
      return;
    }
    var tab = tabOf(r.instrument); if (!tab) return;
    var m = read(r.instrument, r, r.kind === 'option' || r.kind === 'callout'); if (!m) return;
    var underlying = next[tab];
    if (r.kind === 'futures' && underlying && underlying.p === r.mark) {
      m.t = underlying.t; m.stale = underlying.stale || m.stale;
    }
    if (r.kind === 'futures' && !src[r.instrument]) next[tab] = m;
    m.pts = num(r.unrealized_pts); m.usd = num(r.unrealized_usd);
    nextPos[String(r.id)] = m;
  });
  /* Every v1.6.27 response is a full snapshot, including empty marks when flat. */
  Object.keys(next).forEach(function(k){ if (!next[k]) delete next[k]; });
  if (j.flat === true) { next = {}; nextPos = {}; }
  live.marks = next; live.positions = nextPos;
  live.marksOk = true; live.marksAt = now;
  Object.keys(next).forEach(function(k){ recordTickBar(k, next[k]); });
  updateLiveDom();
  return got > 0;
}
function marksUrl(ws){
  if (ws) return FEED.base.replace(/^http/, 'ws') + FEED.marks.wsPath;
  return FEED.base + FEED.marks.path;
}
function pollMarks(){
  clearTimeout(live.marksTimer);
  if (document.hidden || FEED.marks.mode === 'off') return;
  if (live.marksMode === 'ws') return;
  if (Date.now() < live.marksMissUntil) { live.marksTimer = setTimeout(pollMarks, 30000); return; }
  var ac = ('AbortController' in window) ? new AbortController() : null;
  var to = setTimeout(function(){ if (ac) ac.abort(); }, FEED.marks.timeoutMs);
  function drop(){ live.marksOk = false; updateLiveDom(); }
  fetch(marksUrl(false), { cache: 'no-store', signal: ac ? ac.signal : undefined }).then(function(r){
    if (r.status === 404 || r.status === 405) throw { missing: true };
    if (!r.ok) throw {};
    return r.json();
  }).then(function(j){
    clearTimeout(to);
    live.marksMode = 'http'; live.marksErrs = 0;
    if (!j || j.ok === false || !j[FEED.marks.fields.marks] || typeof j[FEED.marks.fields.marks] !== 'object') { drop(); }
    else ingestMarks(j);
    if (!document.hidden) live.marksTimer = setTimeout(pollMarks, FEED.marks.pollMs);
  }).catch(function(e){
    clearTimeout(to);
    live.marksErrs = (live.marksErrs || 0) + 1;
    drop();
    if (e && e.missing) live.marksMissUntil = Date.now() + 120000;
    var bo = Math.min(30000, 10000 * Math.pow(2, Math.min(live.marksErrs - 1, 2)));
    if (!document.hidden) live.marksTimer = setTimeout(pollMarks, e && e.missing ? 120000 : bo);
  });
}
function connectMarksWs(){
  try {
    var ws = new WebSocket(marksUrl(true));
    var opened = false;
    var to = setTimeout(function(){ if (!opened) { try { ws.close(); } catch (e) {} } }, 6000);
    ws.onopen = function(){ opened = true; clearTimeout(to); live.marksMode = 'ws'; live.marksWs = ws; };
    ws.onmessage = function(ev){ try { ingestMarks(JSON.parse(ev.data)); } catch (e) {} };
    ws.onclose = function(){
      clearTimeout(to); live.marksWs = null;
      if (!opened) { live.marksMissUntil = Date.now() + 120000; }
      live.marksMode = null; live.marksOk = false;
      live.marksTimer = setTimeout(pollMarks, opened ? 5000 : 120000);
    };
    ws.onerror = function(){ try { ws.close(); } catch (e) {} };
  } catch (e) { live.marksMissUntil = Date.now() + 120000; live.marksTimer = setTimeout(pollMarks, 120000); }
}
function fetchBoard(){
  var paths = FEED.boardPaths.filter(function(p){ return !(live.boardMiss[p] > Date.now()); });
  if (!paths.length) paths = [FEED.boardPaths[FEED.boardPaths.length - 1]];
  var i = 0;
  function next(){
    var p = paths[i++];
    var ac = (typeof AbortController === 'function') ? new AbortController() : null;
    var to = setTimeout(function(){ if (ac) { try { ac.abort(); } catch (e) {} } }, 10000);
    return fetch(FEED.base + p, { cache: 'no-store', signal: ac ? ac.signal : undefined }).then(function(r){
      clearTimeout(to);
      if (r.status === 404 && i < paths.length) { live.boardMiss[p] = Date.now() + 300000; return next(); }
      if (!r.ok) throw r.status;
      return r.json();
    }, function(e){ clearTimeout(to); if (i < paths.length) return next(); throw e; });
  }
  return next();
}

var liveDomRaf = 0;
function scheduleLiveDom(){
  if (liveDomRaf || document.hidden) return;
  liveDomRaf = requestAnimationFrame(function(){
    liveDomRaf = 0;
    try { updateLiveDom(); } catch (e) {}
  });
}

render(); load(false);
loadBars(); pollMarks();
setInterval(function(){ if(!document.hidden) scheduleLiveDom(); }, 2000);
setInterval(function(){ if(!document.hidden) loadBars(); }, FEED.barsPollMs);
setInterval(function(){ if(!document.hidden && selectedTab) loadEqBars(selectedTab); }, FEED.barsPollMs);
document.addEventListener('visibilitychange', function(){
  if (document.hidden) clearTimeout(live.marksTimer);
  else { live.marksOk = false; pollMarks(); scheduleLiveDom(); }
});
window.__ltbLive = live;
try { if (window.AttacheFuturesRT && window.AttacheFuturesRT.subscribe) window.AttacheFuturesRT.subscribe(scheduleLiveDom); } catch (e) {}


/* AB-68 owner-only FLATTEN. Buttons exist only after the access gate says this session is the owner.
   One delegated click listener on the board container. No observers, no pollers. */
var FLAT = { GW: 'https://attache-gate.shlomoyuckenfutz.workers.dev', owner: false, st: {}, timers: {}, asked: false };
function flatSession(){ try { var g = JSON.parse(localStorage.getItem('attache.g') || 'null'); return g && typeof g.t === 'string' ? g.t : null; } catch (e) { return null; } }
function flatId(){
  try { if (window.crypto && typeof crypto.randomUUID === 'function') return crypto.randomUUID(); } catch (e) {}
  var a = new Uint8Array(16);
  try { crypto.getRandomValues(a); } catch (e) { for (var i = 0; i < 16; i++) a[i] = Math.floor(Math.random() * 256); }
  a[6] = (a[6] & 15) | 64; a[8] = (a[8] & 63) | 128;
  var h = Array.prototype.map.call(a, function(x){ return (x + 256).toString(16).slice(1); }).join('');
  return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
}
function flatFetch(path, body, ms){
  var ctl = typeof AbortController === 'function' ? new AbortController() : null;
  var timer = null;
  var opts = { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), credentials: 'omit', cache: 'no-store' };
  if (ctl) opts.signal = ctl.signal;
  var timeout = new Promise(function(_, rej){ timer = setTimeout(function(){ if (ctl) ctl.abort(); rej(new Error('timeout')); }, ms); });
  return Promise.race([fetch(FLAT.GW + path, opts), timeout]).then(function(r){
    clearTimeout(timer);
    return r.json().then(function(j){ return { status: r.status, j: j || {} }; }, function(){ return { status: r.status, j: {} }; });
  }, function(e){ clearTimeout(timer); throw e; });
}
function flatIndex(){
  var d = state.data, m = Object.create(null);
  if (!d) return m;
  /* Only futures and callouts can be closed from here; indicator options get no button. */
  list(d.active_trades).forEach(function(t){
    if (!t || t.id == null || t.id === '') return;
    if (t.callout || t.option_symbol || /^ao_/.test(String(t.id))) return;
    m[String(t.id)] = { id: String(t.id), kind: 'futures' };
  });
  list(d.callout_active_trades).forEach(function(t){
    if (!t || t.status === 'pending_entry') return;
    /* prepareCallouts copies the feed's trade_id into id. */
    var id = t.trade_id != null ? String(t.trade_id) : (t.callout && t.id != null ? String(t.id) : '');
    if (id && !m[id]) m[id] = { id: id, kind: 'callout' };
  });
  return m;
}
function flatClock(iso){
  var ms = typeof iso === 'string' && iso ? Date.parse(iso) : NaN; if (!isFinite(ms)) return '';
  try { return new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hour: 'numeric', minute: '2-digit', second: '2-digit', hour12: true }).format(new Date(ms)).toLowerCase(); }
  catch (e) { return ''; }
}
function flatReason(r){
  r = String(r || '').toLowerCase();
  if (r === 'unsupported_kind') return 'not supported for this position';
  if (r === 'not_found') return 'position not found';
  if (r === 'not_available_yet' || r === 'busy') return 'closing is not ready yet';
  if (r === 'timed_out' || r === 'timeout') return 'no reply in time, check the position';
  if (r === 'signin') return 'please sign in again';
  if (r === 'not_allowed') return 'not allowed';
  if (/not_found|unknown|no_position|already|closed/.test(r)) return 'position not found or already closed';
  return 'close was not confirmed';
}
function flatHtml(id){
  var s = FLAT.st[id] || { s: 'idle' };
  var b = function(act, label, cls){ return '<button type="button" class="flat-b ' + cls + '" data-flat-act="' + act + '">' + label + '</button>'; };
  var row = ltPartialRows().filter(function(r){ return r.id === id; })[0];
  var full = !row || row.kind !== 'option';
  var start = full ? b('start', 'FLATTEN', 'flat-go') : '';
  var parts = row ? partials([row], '') : '';
  var lock = s.s === 'confirm' ? '' : '';
  if (s.s === 'confirm') {
    var label = row ? 'Confirm flatten: close ' + row.qty + ' of ' + row.qty + '?' : 'Confirm flatten?';
    return '<span class="flat-q">' + label + '</span>' + b('yes', 'Yes', 'flat-yes') + b('cancel', 'Cancel', 'flat-no');
  }
  if (s.s === 'pconfirm') return '<span class="flat-q">Confirm: close ' + s.item.qty + ' of ' + s.item.before + ' (' + (s.item.before - s.item.qty) + ' left)?</span>' + b('pyes', 'Yes', 'flat-yes') + b('cancel', 'Cancel', 'flat-no');
  if (s.s === 'busy') return '<button type="button" class="flat-b flat-go" disabled>' + (s.partial ? 'Trimming…' : 'Flattening…') + '</button>';
  if (s.s === 'done') return '<span class="flat-done">' + esc(s.msg) + '</span>';
  if (s.s === 'pending' || s.s === 'conflict') return '<span class="flat-q">' + esc(s.msg) + '</span>';
  if (s.s === 'ppending') return '<span class="flat-q">' + esc(s.msg) + '</span>' + partials(row ? [row] : [], '', true);
  if (s.s === 'dry') return '<span class="flat-done">' + esc(s.msg) + '</span>' + start + parts;
  if (s.s === 'trimmed') return '<span class="flat-done">' + esc(s.msg) + '</span>' + start + parts;
  if (s.s === 'fail') return start + parts + '<span class="flat-fail">' + esc(s.msg) + '</span>';
  return start + parts;
}
function ltPartQty(q, f){ q = Number(q) || 0; return q > 0 ? Math.floor(q * Number(f)) : 0; }
function ltPartOk(q, f){ var n = ltPartQty(q, f); return n > 0 && n < Number(q); }
function ltFrac(f){ return Number(f) === 0.25 ? '¼' : Number(f) === 0.5 ? '½' : '¾'; }
function ltPartialBlocked(id){
  var s = FLAT.st[id] || {};
  if (s.s === 'busy' || s.s === 'done' || s.s === 'pending' || s.s === 'conflict' || s.s === 'ppending') return true;
  return LT_GROUP.s === 'busy' && LT_GROUP.ids.indexOf(id) >= 0;
}
function partials(rows, group, blocked){
  if (!FLAT.owner || !rows || !rows.length) return '';
  return [0.25, 0.5, 0.75].map(function(f){
    var active = rows.filter(function(r){ return !blocked && ltPartOk(r.qty, f) && !ltPartialBlocked(r.id); });
    var n = active.reduce(function(a, r){ return a + ltPartQty(r.qty, f); }, 0);
    var tip;
    if (rows.length === 1) {
      var q = rows[0].qty, one = ltPartQty(q, f);
      if (blocked || ltPartialBlocked(rows[0].id)) tip = 'close ' + one + ' of ' + q + ' · close in progress or pending';
      else if (one <= 0) tip = ltFrac(f) + ' of ' + q + ' rounds down to 0 contracts · close 0 of ' + q;
      else if (one >= q) tip = ltFrac(f) + ' of ' + q + ' = ' + one + ' contracts · use Flatten';
      else tip = ltFrac(f) + ' of ' + q + ' contracts: close ' + one + ' of ' + q + ' · ' + (q - one) + ' left';
      n = one;
    } else {
      var all = rows.reduce(function(a, r){ return a + r.qty; }, 0);
      tip = ltFrac(f) + ' of each position: close ' + n + ' of ' + all + '\n' + rows.map(function(r){
        return r.name + ': close ' + (active.indexOf(r) >= 0 ? ltPartQty(r.qty, f) : 0) + ' of ' + r.qty + (active.indexOf(r) >= 0 ? '' : ' (skipped)');
      }).join('\n');
    }
    var attrs = group !== '' ? ' data-flat-group-part="' + esc(group) + '"' : '';
    return '<span class="flat-part-wrap" title="' + esc(tip) + '"><button type="button" class="flat-b flat-part" data-flat-part="' + f + '"' + attrs +
      (active.length ? '' : ' disabled') + ' title="' + esc(tip) + '" aria-label="' + esc(ltFrac(f) + ' OUT · ' + tip) + '">' +
      ltFrac(f) + ' OUT <b>' + n + '</b></button></span>';
  }).join('');
}
function ltDry(){ try { return sessionStorage.getItem('attache.override_dry') === '1'; } catch (e) { return false; } }
function ltRows(){
  var d = state.data, idx = flatIndex(), out = [];
  if (!d) return out;
  list(d.active_trades).forEach(function(t){
    if (!t || t.id == null) return;
    var id = String(t.id); if (!idx[id]) return;
    var q = num(t.remaining_contracts) !== null ? t.remaining_contracts : t.contracts;
    out.push({ id: id, kind: 'futures', group: String(t.instrument || '').replace(/^\//, '') || 'Futures', name: String(t.instrument || id) + ' ' + String(sideOf(t) || '').toLowerCase(), qty: Number(q) || 0, raw: t });
  });
  list(d.callout_active_trades).forEach(function(t){
    if (!t || t.status === 'pending_entry') return;
    var id = t.trade_id != null ? String(t.trade_id) : (t.callout && t.id != null ? String(t.id) : '');
    if (!id || !idx[id]) return;
    var q = num(t.remaining_contracts) !== null ? t.remaining_contracts : t.contracts;
    var nm = t.option_symbol || ((t.instrument || 'SPX') + ' ' + (t.option_type === 'P' ? 'put' : 'call'));
    out.push({ id: id, kind: 'callout', group: 'SPX options', name: nm, qty: Number(q) || 0, raw: t });
  });
  return out;
}
function ltPartialRows(){
  var out = ltRows().filter(function(r){ return /^(pt_|ct_|ao_)/.test(r.id); });
  var d = state.data;
  if (!d) return out;
  list(d.options_active_trades).forEach(function(t){
    var id = t.id != null ? String(t.id) : '';
    if (!/^ao_/.test(id) || out.some(function(r){ return r.id === id; })) return;
    /* A callout already shown for the same id must not be duplicated. */
    var q = num(t.remaining_contracts) !== null ? t.remaining_contracts : t.contracts;
    var und = String(t.underlying || t.instrument || '').toUpperCase();
    out.push({ id: id, kind: 'option', group: (!und || /^SPX/.test(und)) ? 'SPX options' : und + ' options',
      name: String(t.option_symbol || und || id), qty: Number(q) || 0, raw: t });
  });
  return out;
}
function ltOptionAttr(t){
  if (t && !t.callout && /^ao_/.test(String(t.id || ''))) return ' data-flat-opt="' + esc(t.id) + '"';
  return calloutAttr(t);
}
var LT_SIZES = Object.create(null);
function ltApplySizes(d){
  if (!d) return;
  /* Use one decision per incoming board so duplicate representations stay consistent. */
  var copy = Object.assign(Object.create(null), LT_SIZES);
  Object.keys(copy).forEach(function(id){
    var s = copy[id], found = [];
    list(d.active_trades).forEach(function(t){ if (String(t.id) === id) found.push(t); });
    list(d.options_active_trades).forEach(function(t){ if (String(t.id) === id) found.push(t); });
    list(d.callout_active_trades).forEach(function(t){ if (String(t.trade_id != null ? t.trade_id : t.id) === id) found.push(t); });
    var stale = found.length && found.every(function(t){
      var q = num(t.remaining_contracts) !== null ? num(t.remaining_contracts) : num(t.contracts);
      return q === s.before;
    });
    if (stale && Date.now() - s.at < 600000) found.forEach(function(t){ t.remaining_contracts = s.left; });
    else delete LT_SIZES[id];
  });
  if (typeof FLAT !== 'undefined' && FLAT && FLAT.st) {
    Object.keys(FLAT.st).forEach(function(id){
      var s = FLAT.st[id];
      if (!s || s.s !== 'ppending') return;
      ['active_trades','options_active_trades','callout_active_trades'].forEach(function(k){
        list(d[k]).forEach(function(t){
          var tid = k === 'callout_active_trades' ? String(t.trade_id != null ? t.trade_id : t.id) : String(t.id);
          var q = num(t.remaining_contracts) !== null ? num(t.remaining_contracts) : num(t.contracts);
          if (tid === id && q !== null && q !== s.before) FLAT.st[id] = { s: 'trimmed', msg: 'Partial close filled · ' + q + ' left' };
        });
      });
    });
  }
}
function ltSetSize(id, before, left){
  LT_SIZES[id] = { before: Number(before), left: Number(left), at: Date.now() };
  var d = state.data; if (!d) return;
  ['active_trades','options_active_trades','callout_active_trades'].forEach(function(k){
    list(d[k]).forEach(function(t){
      var tid = k === 'callout_active_trades' ? String(t.trade_id != null ? t.trade_id : t.id) : String(t.id);
      if (tid === id) t.remaining_contracts = Number(left);
    });
  });
}
var LT_GROUP = { s: 'idle', group: null, ids: [], idem: null, results: null, timer: 0 };
function ltGroupHtml(){
  var rows = ltRows(), prows = ltPartialRows();
  if (!prows.length && !LT_GROUP.reason && !LT_GROUP.results) return '';
  var groups = [], seen = Object.create(null);
  prows.forEach(function(r){ if (!seen[r.group]) { seen[r.group] = []; groups.push(r.group); } seen[r.group].push(r); });
  var h = '<div class="flat-groups">';
  groups.forEach(function(g){
    var full = rows.filter(function(r){ return r.group === g; });
    h += '<div class="flat-group-line">' + (full.length
      ? '<button type="button" class="flat-b flat-gb" data-flat-group="' + esc(g) + '">FLATTEN ' + esc(g.toUpperCase()) + ' (' + full.length + ')</button>'
      : '<span class="flat-gl">' + esc(g.toUpperCase()) + '</span>') + partials(seen[g], g) + '</div>';
  });
  if (LT_GROUP.s === 'confirm' && LT_GROUP.partial) {
    var items = LT_GROUP.items, total = items.reduce(function(a, i){ return a + i.qty; }, 0), all = items.reduce(function(a, i){ return a + i.before; }, 0);
    h += '<div class="flat-gc"><b>Trim ' + esc(LT_GROUP.group) + ': close ' + total + ' of ' + all + '?</b><ul>'
      + items.map(function(i){ return '<li>' + esc(i.row.name) + ': close ' + i.qty + ' of ' + i.before + ' · ' + (i.before - i.qty) + ' left</li>'; }).join('')
      + (LT_GROUP.skipped || []).map(function(r){ return '<li>' + esc(r.name) + ': close 0 of ' + r.qty + ' · skipped</li>'; }).join('')
      + '</ul><span class="flat-note">Auto-cancels in 5s.</span> <button type="button" class="flat-b flat-yes" data-flat-gact="yes">CONFIRM</button> <button type="button" class="flat-b flat-no" data-flat-gact="cancel">CANCEL</button></div>';
  } else if (LT_GROUP.s === 'confirm') {
    var sel = rows.filter(function(r){ return LT_GROUP.ids.indexOf(r.id) >= 0; });
    h += '<div class="flat-gc"><b>Flatten ' + esc(LT_GROUP.group) + '?</b> ' + sel.length + ' position' + (sel.length === 1 ? '' : 's') + ' will close:<ul>'
      + sel.map(function(r){ return '<li>' + esc(r.name) + ': close ' + r.qty + ' of ' + r.qty + '</li>'; }).join('')
      + '</ul><span class="flat-note">Auto-cancels in 5s.</span> <button type="button" class="flat-b flat-yes" data-flat-gact="yes">CONFIRM</button> <button type="button" class="flat-b flat-no" data-flat-gact="cancel">CANCEL</button></div>';
  } else if (LT_GROUP.s === 'busy') h += '<div class="flat-gc">' + (LT_GROUP.partial ? 'Trimming…' : 'Flattening…') + '</div>';
  if (LT_GROUP.results) h += '<div class="flat-gc">' + LT_GROUP.results.map(function(x){ return '<div>' + esc(x.name) + ': ' + esc(x.text) + '</div>'; }).join('') + '</div>';
  if (LT_GROUP.reason) h += LT_GROUP.reason;
  return h + '</div>';
}
function ltGroupSync(){
  var host = document.getElementById('ltb-pos'); if (!host) return;
  var box = document.getElementById('flat-group-row');
  if (!FLAT.owner) { if (box) box.remove(); return; }
  if (!box) { box = document.createElement('div'); box.id = 'flat-group-row'; host.parentNode.insertBefore(box, host); }
  var typing = document.activeElement && document.activeElement.id === 'lt-ovr-note';
  if (typing) return;
  var html = ltGroupHtml();
  if (box.__h !== html) { box.innerHTML = html; box.__h = html; }
}
function ltResultText(r){
  if (!r) return 'No result returned';
  if (r.ok && r.dry_run) return 'Dry run · would close' + (r.fill_price != null ? ' @ ' + px(r.fill_price) : '');
  if (r.ok) { var tm = flatClock(r.filled_at_utc); return 'Flattened' + (r.fill_price != null ? ' @ ' + px(r.fill_price) : '') + (tm ? ' · ' + tm + ' PT' : ''); }
  if (r.pending || r.reason === 'fill_pending') return 'Close sent · filling…';
  if (r.reason === 'not_open' || r.reason === 'not_found' || r.reason === 'exit_pending') return 'Already closing or closed';
  if (r.reason === 'unsupported_kind') return "Didn't close: not supported for this position";
  return "Didn't close: " + flatReason(r.reason);
}
var LT_OVR_IDS = [];
function ltLogOverride(row, scope, dry, result, item, fraction){
  var id = flatId();
  LT_OVR_IDS.push(id);
  var t = row && row.raw || {};
  var opened = t.opened_ts_pt ? null : null;
  var event = {
    id: id, dry_run: !!dry || !!(result && result.dry_run), source: 'live_trades', action: 'flatten', scope: scope,
    position_id: row ? row.id : null, instrument: row ? (row.kind === 'callout' ? 'SPX' : (t.instrument || null)) : null,
    side: t.direction || t.side || null, fraction: 1, qty_before: row ? row.qty : null,
    qty_after: result && result.ok && !dry ? 0 : (row ? row.qty : null),
    price: result && result.fill_price != null ? result.fill_price : (t.current_price != null ? t.current_price : null),
    unrealized_usd: t.unrealized_usd != null ? t.unrealized_usd : null,
    stop_price: t.stop_price != null ? t.stop_price : null, setup_type: t.setup_type || null,
    result: result ? (result.ok ? 'ok' : (result.reason || 'failed')) : 'unknown'
  };
  if (item) {
    var r = result || {}, filled = !!r.filled_partial;
    var left = filled ? Number(r.remaining_qty) : (r.reason === 'qty_exceeds_remaining' && r.remaining_qty != null ? Number(r.remaining_qty) : item.before);
    Object.assign(event, {
      action: 'trim', fraction: Number(fraction), instrument: event.instrument || t.underlying || null,
      qty_before: item.before, qty_after: left, requested_qty: item.qty,
      qty_closed: filled ? Number(r.qty_closed) : 0, remaining: left, remaining_qty: left,
      close_reason: r.close_reason || null, sent_position_id: item.sent || item.id,
      result: r.pending ? 'pending' : r.ok ? ((dry || r.dry_run) ? 'dry_run' : 'ok') : (r.reason || 'unknown')
    });
    if (r.ok && (dry || r.dry_run)) { event.proposed_qty_closed = Number(r.qty_closed); event.proposed_remaining = Number(r.remaining_qty); }
  }
  flatFetch('/owner/overrides', { t: flatSession(), event: event }, 8000).catch(function(){});
}
function ltReasonRow(){
  var opts = [['hit_level','Hit level'],['momentum_fading','Momentum fading'],['news','News'],['protect_gains','Protect gains'],['gut','Gut'],['other','Other'],['skipped','Skip']];
  LT_GROUP.reason = '<div class="flat-gc flat-reason"><span>Why did you step in? (optional)</span> ' + opts.map(function(o){ return '<button type="button" class="flat-b" data-flat-reason="' + o[0] + '">' + o[1] + '</button>'; }).join(' ')
    + ' <input id="lt-ovr-note" maxlength="280" placeholder="Short note (optional)"></div>';
}
function ltMakeItem(r, f){
  return { id: r.id, before: r.qty, qty: ltPartQty(r.qty, f), idem: flatId(),
    row: Object.assign({}, r, { raw: Object.assign({}, r.raw) }), contract: String(r.raw.option_symbol || '').toUpperCase() };
}
function ltPartialResponse(r, id){
  var j = (r && r.j) || {}, arr = Array.isArray(j.results) ? j.results : [];
  var found = arr.filter(function(x){ return x.trade_id === id; })[0];
  var x = found ? Object.assign({}, found) : { ok: false, reason: j.reason || (r.status === 403 ? 'not_allowed' : r.status === 401 ? 'signin' : r.status >= 500 ? 'timed_out' : 'not_available_yet') };
  ['qty_closed','remaining_qty','close_reason'].forEach(function(k){ if (x[k] == null && j[k] != null) x[k] = j[k]; });
  if (j.dry_run === true) x.dry_run = true;
  if (x.pending || x.reason === 'fill_pending' || x.reason === 'exit_pending' || (r.status === 202 && !(x.ok && Number(x.qty_closed) > 0))) {
    x.ok = false; x.pending = true; x.qty_closed = 0;
  } else if (r.status >= 400 && x.ok) {
    x.ok = false; x.reason = j.reason || x.reason || 'not_available_yet';
  }
  x.trade_id = id;
  return x;
}
function ltPartialText(x, i, dry){
  if (x.pending) return 'Pending · close ' + i.qty + ' of ' + i.before;
  if (x.ok) {
    var price = x.fill_price != null ? x.fill_price : x.mark;
    var isDry = dry || x.dry_run;
    return (isDry ? 'Dry run · would close ' : 'Closed ') + x.qty_closed + ' of ' + i.before +
      (price != null ? ' @ ' + px(price) : '') + ' · ' + x.remaining_qty + (isDry ? ' would remain' : ' left');
  }
  if (x.reason === 'qty_exceeds_remaining') return "Didn't close: " + i.qty + ' requested' + (x.remaining_qty != null ? ' · ' + x.remaining_qty + ' remaining' : '');
  if (x.reason === 'linked_option_position') return "Didn't close: trim the linked broker option instead";
  if (x.reason === 'position_changed') return "Didn't close: position size changed · check it and try again";
  return ltResultText(x);
}
function ltRunPartials(items, f, scope){
  if (!FLAT.owner || !items.length) return Promise.resolve([]);
  var dry = ltDry(), out = [], touched = Object.create(null);
  function current(id){ return ltPartialRows().filter(function(r){ return r.id === id; })[0]; }
  function request(id, qty, idem){
    /* Never omit qty on a partial request: the server would close the whole position. */
    if (!Number.isInteger(qty) || qty <= 0) return Promise.resolve({ ok: false, trade_id: id, reason: 'invalid_qty' });
    var t = flatSession();
    if (!t) return Promise.resolve({ ok: false, trade_id: id, reason: 'signin' });
    return flatFetch('/owner/ops/flatten', { t: t, idem: idem, dry_run: dry, trade_ids: [id], qty: qty }, 20000)
      .then(function(r){ return ltPartialResponse(r, id); }, function(){ return { ok: false, trade_id: id, reason: 'timed_out' }; });
  }
  items.forEach(function(i){ clearTimeout(FLAT.timers[i.id]); FLAT.st[i.id] = { s: 'busy', partial: true }; });
  var order = items.slice().sort(function(a, b){ return (/^ao_/.test(b.id) ? 1 : 0) - (/^ao_/.test(a.id) ? 1 : 0); });
  var chain = Promise.resolve();
  order.forEach(function(i){
    chain = chain.then(function(){
      var cur = current(i.id);
      if (!cur || cur.qty !== i.before) return { ok: false, trade_id: i.id, reason: 'position_changed' };
      touched[i.id] = true;
      return request(i.id, i.qty, i.idem).then(function(x){
        if (x.reason !== 'linked_option_position') return x;
        var rows = ltPartialRows();
        var matches = rows.filter(function(r){ return /^ao_/.test(r.id) && i.contract && String(r.raw.option_symbol || '').toUpperCase() === i.contract; });
        var mirrors = rows.filter(function(r){ return /^pt_/.test(r.id) && r.kind !== 'option' && i.contract && String(r.raw.option_symbol || '').toUpperCase() === i.contract; });
        if (matches.length !== 1) return x;
        var ao = matches[0];
        if (touched[ao.id]) { i.skipped = true; return { ok: false, trade_id: ao.id, reason: 'linked_option_position', duplicate: true }; }
        if (mirrors.length > 1 || ao.qty !== i.before || !ltPartOk(ao.qty, f) || ltPartQty(ao.qty, f) !== i.qty || ltPartialBlocked(ao.id)) return x;
        touched[ao.id] = true; i.sent = ao.id;
        return request(ao.id, i.qty, flatId());
      });
    }).then(function(x){
      var target = i.sent || i.id, cur = current(target);
      x.filled_partial = !!(x.ok && !dry && !x.dry_run && !x.pending && Number(x.qty_closed) > 0 && x.remaining_qty != null);
      if (x.filled_partial) ltSetSize(target, i.before, x.remaining_qty);
      else if (x.reason === 'qty_exceeds_remaining' && x.remaining_qty != null && cur) ltSetSize(target, cur.qty, x.remaining_qty);
      var text = x.duplicate ? 'Skipped · linked broker option handled in this group' : ltPartialText(x, i, dry);
      var st;
      if (x.pending) st = { s: 'ppending', msg: text, before: i.before };
      else if (x.filled_partial) st = Number(x.remaining_qty) === 0 ? { s: 'done', msg: text } : { s: 'trimmed', msg: text };
      else if (x.ok) st = { s: 'dry', msg: text };
      else st = { s: 'fail', msg: text };
      FLAT.st[target] = st;
      if (target !== i.id) FLAT.st[i.id] = { s: x.ok ? 'dry' : (x.pending ? 'ppending' : 'fail'), msg: 'Linked broker option · ' + text, before: i.before };
      if (target !== i.id && x.filled_partial) FLAT.st[i.id] = { s: 'trimmed', msg: 'Linked broker option · ' + text };
      out.push({ item: i, result: x, text: text });
    });
  });
  return chain.then(function(){
    LT_OVR_IDS = [];
    out.forEach(function(o){ if (!o.item.skipped) ltLogOverride(o.item.row, scope, dry, o.result, o.item, f); });
    ltReasonRow();
    return out;
  });
}
function ltGroupSend(){
  if (LT_GROUP.s !== 'confirm' || !FLAT.owner) return;
  if (LT_GROUP.partial) {
    LT_GROUP.s = 'busy'; ltGroupSync();
    ltRunPartials(LT_GROUP.items, LT_GROUP.fraction, 'group').then(function(out){
      LT_GROUP.s = 'idle';
      LT_GROUP.results = out.map(function(o){ return { name: o.item.row.name, text: o.text }; });
      render(); flatRefresh();
    });
    return;
  }
  LT_GROUP.s = 'busy'; ltGroupSync();
  var ids = LT_GROUP.ids.slice(), dry = ltDry(), rows = ltRows();
  flatFetch('/owner/ops/flatten', { t: flatSession(), idem: LT_GROUP.idem, dry_run: dry, trade_ids: ids }, 20000).then(function(r){
    var res = (r.j && Array.isArray(r.j.results)) ? r.j.results : [];
    LT_OVR_IDS = [];
    LT_GROUP.results = ids.map(function(id){
      var one = res.filter(function(x){ return x.trade_id === id; })[0] || null;
      if (!one && r.status >= 400) one = { ok: false, reason: (r.j && r.j.reason) || 'not_available_yet' };
      var row = rows.filter(function(x){ return x.id === id; })[0] || { id: id, name: id };
      ltLogOverride(row, ids.length > 1 ? 'group' : 'single', dry, one);
      return { name: row.name, text: ltResultText(one) };
    });
    LT_GROUP.s = 'idle'; ltReasonRow(); ltGroupSync(); flatRefresh();
  }, function(){
    LT_GROUP.results = [{ name: LT_GROUP.group, text: "Didn't close: no reply in time, check the position" }];
    LT_GROUP.s = 'idle'; ltGroupSync();
  });
}
function flatTargetIndex(){
  var idx = flatIndex();
  ltPartialRows().forEach(function(r){ if (r.kind === 'option' && !idx[r.id]) idx[r.id] = { id: r.id, kind: 'option' }; });
  return idx;
}
function flatTargets(){
  var idx = flatTargetIndex(), out = [];
  function push(host, id, cell){ if (id && idx[id]) out.push({ host: host, cell: cell || host, id: id }); }
  root.querySelectorAll('#ltb-pos article.pc[data-id]').forEach(function(a){ push(a, a.getAttribute('data-id')); });
  var hs = root.querySelectorAll('h2.ltb-h');
  Array.prototype.forEach.call(hs, function(h){
    var label = (h.textContent || '').trim();
    var isOpt = label.indexOf('OPEN OPTIONS') === 0, isFut = label.indexOf('ACTIVE TRADES') === 0;
    if (!isOpt && !isFut) return;
    var n = h.nextElementSibling;
    while (n && n.tagName !== 'H2') {
      if (isOpt) {
        n.querySelectorAll('tr[data-callout], .ltb-card[data-callout]').forEach(function(el){ push(el, el.getAttribute('data-callout'), el.tagName === 'TR' ? el.firstElementChild : el); });
        n.querySelectorAll('tr[data-flat-opt], .ltb-card[data-flat-opt]').forEach(function(el){ push(el, el.getAttribute('data-flat-opt'), el.tagName === 'TR' ? el.firstElementChild : el); });
      } else {
        var frows = list(state.data.active_trades).filter(inTf);
        if (n.matches('.ltb-tw')) { var ftrs = n.querySelectorAll('tbody tr'); Array.prototype.forEach.call(ftrs, function(tr, i){ if (frows[i] && frows[i].id != null) push(tr, String(frows[i].id), tr.firstElementChild); }); }
        else if (n.matches('.ltb-cards')) { var fc = n.querySelectorAll('.ltb-card'); Array.prototype.forEach.call(fc, function(c, i){ if (frows[i] && frows[i].id != null) push(c, String(frows[i].id)); }); }
      }
      n = n.nextElementSibling;
    }
  });
  return out;
}
function flatSync(){
  if (!FLAT.owner || !state.data) return;
  var idx = flatTargetIndex();
  flatTargets().forEach(function(tg){
    var box = null, kids = tg.cell.children;
    for (var i = 0; i < kids.length; i++) if (kids[i].classList && kids[i].classList.contains('flat-box') && kids[i].getAttribute('data-flat-for') === tg.id) box = kids[i];
    if (!box) {
      box = document.createElement(tg.cell.tagName === 'TD' ? 'div' : 'div');
      box.className = 'flat-box'; box.setAttribute('data-flat-for', tg.id);
      if (tg.cell.tagName === 'TR') { var td = document.createElement('td'); td.className = 'flat-td'; td.appendChild(box); tg.cell.appendChild(td); }
      else tg.cell.appendChild(box);
    }
    box.setAttribute('data-flat-kind', idx[tg.id].kind);
    var h = flatHtml(tg.id);
    if (box.__h !== h) { box.innerHTML = h; box.__h = h; }
  });
  ltGroupSync();
  root.querySelectorAll('tr.flat-head-done').forEach(function(x){ x.classList.remove('flat-head-done'); });
  root.querySelectorAll('.flat-td').forEach(function(td){ var tr = td.parentNode; var tbl = tr.parentNode && tr.parentNode.parentNode; var hd = tbl && tbl.tHead && tbl.tHead.rows[0]; if (hd && !hd.querySelector('.flat-th')) { var th = document.createElement('th'); th.className = 'flat-th'; hd.appendChild(th); } });
}
function flatSet(id, s){ FLAT.st[id] = s; flatSync(); }
function flatRefresh(){
  if (state.busy) { FLAT.refresh = true; return; }
  clearTimeout(state.timer); load(true);
}
function flatAsk(){
  if (FLAT.asked) return; FLAT.asked = true;
  var t = flatSession(); if (!t) return;
  flatFetch('/me/caps', { t: t }, 8000).then(function(r){
    if (r.status === 200 && r.j && r.j.flatten === true) { FLAT.owner = true; flatSync(); }
  }, function(){});
}
function flatSend(id, kind){
  var cur = flatIndex()[id];
  if (!cur || (cur.kind !== 'futures' && cur.kind !== 'callout')) { flatSet(id, { s: 'idle' }); return; }
  kind = cur.kind;
  var idem = flatId();
  flatSet(id, { s: 'busy' });
  var t = flatSession();
  if (!t) { flatSet(id, { s: 'fail', msg: "Didn't close: please sign in again" }); return; }
  flatFetch('/flatten', { t: t, position_id: id, kind: kind, idem: idem, dry_run: ltDry() }, 15000).then(function(r){
    var j = r.j || {};
    if (r.status === 202 || j.reason === 'fill_pending') {
      flatSet(id, { s: 'pending', msg: 'Close sent · filling…' });
      flatRefresh();
    } else if ((r.status === 409 || r.status === 200) && (j.reason === 'not_open' || j.reason === 'exit_pending')) {
      flatSet(id, { s: 'conflict', msg: 'Already closing or closed' });
      flatRefresh();
    } else if (r.status === 200 && j.ok === true) {
      var lrow = ltRows().filter(function(x){ return x.id === id; })[0] || { id: id, raw: {} };
      LT_OVR_IDS = []; ltLogOverride(lrow, 'single', ltDry(), j); ltReasonRow(); LT_GROUP.results = null; ltGroupSync();
      var fill = j.fill_price !== null && j.fill_price !== undefined && j.fill_price !== '' ? px(j.fill_price) : '—';
      var tm = flatClock(j.filled_at_utc);
      if (j.dry_run === true) flatSet(id, { s: 'dry', msg: 'Checked @ ' + fill + (tm ? ' · ' + tm + ' PT' : '') + ' · not closed' });
      else flatSet(id, { s: 'done', msg: tm ? 'Flattened @ ' + fill + ' · ' + tm + ' PT' : 'Close sent' });
    } else flatSet(id, { s: 'fail', msg: "Didn't close: " + flatReason(j.reason || (r.status === 403 ? 'not_allowed' : r.status === 401 ? 'signin' : '')) });
  }, function(e){
    flatSet(id, { s: 'fail', msg: "Didn't close: " + flatReason(e && e.message === 'timeout' ? 'timed_out' : 'not_available_yet') });
  });
}
root.addEventListener('click', function(e){
  if (!FLAT.owner) return;
  var gb = e.target && e.target.closest ? e.target.closest('[data-flat-group]') : null;
  if (gb) {
    e.preventDefault(); e.stopPropagation();
    if (LT_GROUP.s === 'busy') return;
    var g = gb.getAttribute('data-flat-group');
    LT_GROUP.partial = false;
    LT_GROUP.group = g; LT_GROUP.ids = ltRows().filter(function(r){ return r.group === g; }).map(function(r){ return r.id; });
    if (!LT_GROUP.ids.length) return;
    LT_GROUP.idem = flatId(); LT_GROUP.s = 'confirm'; LT_GROUP.results = null; LT_GROUP.reason = null;
    clearTimeout(LT_GROUP.timer);
    LT_GROUP.timer = setTimeout(function(){ if (LT_GROUP.s === 'confirm') { LT_GROUP.s = 'idle'; ltGroupSync(); } }, 5000);
    ltGroupSync(); return;
  }
  var ga = e.target && e.target.closest ? e.target.closest('[data-flat-gact]') : null;
  if (ga) {
    e.preventDefault(); e.stopPropagation();
    clearTimeout(LT_GROUP.timer);
    if (ga.getAttribute('data-flat-gact') === 'yes') ltGroupSend();
    else { LT_GROUP.s = 'idle'; ltGroupSync(); }
    return;
  }
  var rb = e.target && e.target.closest ? e.target.closest('[data-flat-reason]') : null;
  if (rb) {
    e.preventDefault(); e.stopPropagation();
    var reason = rb.getAttribute('data-flat-reason');
    var noteEl = document.getElementById('lt-ovr-note');
    LT_OVR_IDS.forEach(function(id){ flatFetch('/owner/overrides/reason', { t: flatSession(), id: id, reason: reason, note: noteEl ? noteEl.value : '' }, 8000).catch(function(){}); });
    LT_GROUP.reason = '<div class="flat-gc">' + (reason === 'skipped' ? 'Skipped.' : 'Reason saved.') + '</div>';
    ltGroupSync(); return;
  }
  var pb = e.target && e.target.closest ? e.target.closest('[data-flat-part]') : null;
  if (pb) {
    e.preventDefault(); e.stopPropagation();
    if (pb.disabled) return;
    var f = Number(pb.getAttribute('data-flat-part')), rowsNow = ltPartialRows();
    if (pb.hasAttribute('data-flat-group-part')) {
      if (LT_GROUP.s === 'busy') return;
      var pg = pb.getAttribute('data-flat-group-part');
      var gr = rowsNow.filter(function(r){ return r.group === pg; });
      var active = gr.filter(function(r){ return ltPartOk(r.qty, f) && !ltPartialBlocked(r.id); });
      if (!active.length) return;
      LT_GROUP.partial = true; LT_GROUP.fraction = f; LT_GROUP.group = pg;
      LT_GROUP.items = active.map(function(r){ return ltMakeItem(r, f); });
      LT_GROUP.ids = active.map(function(r){ return r.id; });
      LT_GROUP.skipped = gr.filter(function(r){ return active.indexOf(r) < 0; });
      LT_GROUP.s = 'confirm'; LT_GROUP.results = null; LT_GROUP.reason = null;
      clearTimeout(LT_GROUP.timer);
      LT_GROUP.timer = setTimeout(function(){ if (LT_GROUP.s === 'confirm') { LT_GROUP.s = 'idle'; ltGroupSync(); } }, 5000);
      ltGroupSync(); return;
    }
    var pbox = pb.closest('.flat-box'); if (!pbox) return;
    var pid = pbox.getAttribute('data-flat-for');
    var prow = rowsNow.filter(function(r){ return r.id === pid; })[0];
    if (!prow || !ltPartOk(prow.qty, f) || ltPartialBlocked(pid)) return;
    clearTimeout(FLAT.timers[pid]);
    flatSet(pid, { s: 'pconfirm', item: ltMakeItem(prow, f), fraction: f });
    FLAT.timers[pid] = setTimeout(function(){ if (FLAT.st[pid] && FLAT.st[pid].s === 'pconfirm') flatSet(pid, { s: 'idle' }); }, 5000);
    return;
  }
  var btn = e.target && e.target.closest ? e.target.closest('[data-flat-act]') : null;
  if (!btn || !root.contains(btn)) return;
  var box = btn.closest('.flat-box'); if (!box) return;
  var id = box.getAttribute('data-flat-for'), kind = box.getAttribute('data-flat-kind'), act = btn.getAttribute('data-flat-act');
  e.preventDefault(); e.stopPropagation();
  clearTimeout(FLAT.timers[id]);
  if (act === 'start') {
    flatSet(id, { s: 'confirm' });
    FLAT.timers[id] = setTimeout(function(){ if (FLAT.st[id] && FLAT.st[id].s === 'confirm') flatSet(id, { s: 'idle' }); }, 5000);
  } else if (act === 'cancel') flatSet(id, { s: 'idle' });
  else if (act === 'yes') { if (FLAT.st[id] && FLAT.st[id].s === 'confirm') flatSend(id, kind); }
  else if (act === 'pyes') {
    var ps = FLAT.st[id];
    if (ps && ps.s === 'pconfirm') {
      var promise = ltRunPartials([ps.item], ps.fraction, 'single');
      LT_GROUP.results = null; flatSync();
      promise.then(function(){ render(); flatRefresh(); });
    }
  }
});
})();
(function(){
  if (window.__attacheCRNav) return;
  var s = document.createElement('script');
  s.src = '../pipeline/desk/control_room_nav.js';
  s.defer = true;
  document.head.appendChild(s);
})();
