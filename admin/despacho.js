/* Cola de despacho del panel BBQ Smoke House.
   Se carga DESPUÉS del script principal de admin/index.html (igual que caja-turnos.js) y se registra
   en sus globales (V, ACT, NEXT, render). Reglas:
   - Cuando cocina marca un pedido de domicilio o recoger como listo, entra solo a la cola con un
     número de turno consecutivo del día (lo asigna Supabase con un trigger; en la demo, bbq-orders.js).
   - La cola se ordena por hora de "listo"; muestra posición, tiempo en espera y avisos.
   - Estados: En cola -> En camino (domicilio) / Cliente avisado (recoger) -> Entregado.
   - Plataformas de delivery (Rappi, etc.): NO integradas; el canal ya se muestra (BBQOrders.CHANNELS).
   Umbrales de aviso configurables con settings.rules.dispatch = {warnMin, lateMin} (por defecto 10 y 20 min). */
(function(){
'use strict';
if(typeof V==='undefined'||typeof ACT==='undefined'||typeof NEXT==='undefined')return;

NEXT.preparing=['ready','Listo para despacho'];
BBQOrders.STATUS_ES.ready='Listo para despacho';

const DSP=()=>Object.assign({warnMin:10,lateMin:20},(MENU&&MENU.rules&&MENU.rules.dispatch)||{});
const isQ=o=>o.status=='ready'&&o.fulfillment.type!='dinein';
const dstate=o=>(o.dispatch&&o.dispatch.state)||'waiting';
const readyAt=o=>{if(o.dispatch&&o.dispatch.readyAt)return Date.parse(o.dispatch.readyAt);const h=(o.history||[]).slice().reverse().find(x=>x.status=='ready');return h?Date.parse(h.at):o.ts};
const waitMin=o=>Math.max(0,Math.floor((Date.now()-readyAt(o))/6e4));
const turnTxt=o=>o.dispatch&&o.dispatch.turn!=null?String(o.dispatch.turn).padStart(2,'0'):'—';
const waitCls=m=>{const D=DSP();return m>=D.lateMin?'bad':m>=D.warnMin?'warn':'ok'};
const chanName=o=>(BBQOrders.CHANNELS||{})[BBQOrders.channelOf(o)]||BBQOrders.channelOf(o);
const fmtWait=m=>m<60?m+' min':Math.floor(m/60)+' h '+(m%60)+' min';

function qCard(o,pos,n){
 const del=o.fulfillment.type=='delivery',a=o.fulfillment.address||{},ad=a.line?a.line+(a.neighborhood?', '+a.neighborhood:'')+', La Mesa':'',
  st=dstate(o),m=waitMin(o),c=st=='waiting'?waitCls(m):'ok';
 const wa=waLink(o.customer.phone,'Hola '+o.customer.name.split(' ')[0]+', '+(del?'tu pedido de BBQ Smoke House ya va en camino 🛵':'tu pedido de BBQ Smoke House ya está listo para recoger 🤠')+' (Turno '+turnTxt(o)+')');
 const stChip=st=='enroute'?'<span class="chip info">🛵 En camino</span>':st=='notified'?'<span class="chip vio">📣 Cliente avisado</span>':`<span class="chip ${c}">⏱ ${fmtWait(m)} en espera</span>`;
 const act=st=='waiting'
  ?`<button class="btn sm" data-act="dsp" data-id="${o.id}" data-s="${del?'enroute':'notified'}">${del?'🛵 Salió a reparto':'📣 Cliente avisado'}</button>`
  :`<button class="btn sec sm" data-act="dsp" data-id="${o.id}" data-s="waiting">↩ Volver a la cola</button>`;
 return `<div class="card dq ${st=='waiting'?'dq-'+c:''}" style="${st=='waiting'&&c=='bad'?'border-color:var(--bad)':st=='waiting'&&c=='warn'?'border-color:var(--warn)':''}">
  <div style="display:flex;gap:12px;align-items:center">
   <div style="text-align:center;min-width:64px;line-height:1"><div class="mut sm" style="letter-spacing:.08em">TURNO</div><div style="font-size:34px;font-weight:900;color:var(--ac)">${turnTxt(o)}</div></div>
   <div style="flex:1;min-width:0"><div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap"><b>#${shortId(o.id)}</b><span class="chip ${del?'info':'vio'}">${ftTag(o)}</span>${stChip}${st=='waiting'&&pos?`<span class="chip">${pos}.º de ${n}</span>`:''}<span class="mut sm">vía ${esc(chanName(o))}</span></div>
    <p style="margin:8px 0 2px"><b>${esc(o.customer.name)}</b> · ${esc(o.customer.phone)}</p>${del?`<p style="margin:2px 0" class="mut">📍 ${esc(ad)} ${a.reference?'· '+esc(a.reference):''}</p>`:''}</div>
   <b>${COP(o.totals.total)}</b></div>
  <p style="margin:8px 0 2px">${o.payment.status=='paid'?'<span class="chip ok">Pagado</span>':`<span class="chip warn">Cobrar ${COP(o.totals.total)} en ${esc(PAGOS[o.payment.method]||'')}</span>`}</p>
  <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px"><a class="btn sec sm" style="text-decoration:none" href="tel:${esc(o.customer.phone)}">📞 Llamar</a><a class="btn sec sm" style="text-decoration:none" target="_blank" rel="noopener" href="${wa}">💬 WhatsApp</a>${del&&ad?`<a class="btn sec sm" style="text-decoration:none" target="_blank" rel="noopener" href="https://www.google.com/maps/search/${encodeURIComponent(ad)}">🗺 Mapa</a>`:''}
   <span style="margin-left:auto;display:flex;gap:8px">${act}<button class="btn sm" data-act="adv" data-id="${o.id}">Marcar entregado</button></span></div></div>`}

V.despacho=function(){
 const Q=LIVE.filter(isQ).sort((a,b)=>readyAt(a)-readyAt(b)),W=Q.filter(o=>dstate(o)=='waiting'),G=Q.filter(o=>dstate(o)!='waiting'),
  cook=LIVE.filter(o=>o.status=='preparing'&&o.fulfillment.type!='dinein').sort((a,b)=>a.ts-b.ts),mesa=LIVE.filter(o=>o.status=='ready'&&o.fulfillment.type=='dinein').sort((a,b)=>a.ts-b.ts),
  ws=W.map(waitMin),avg=ws.length?Math.round(ws.reduce((x,y)=>x+y,0)/ws.length):0,mx=ws.length?Math.max.apply(null,ws):0,D=DSP();
 const stat=(l,v,c)=>`<div class="card" style="padding:10px 16px;min-width:130px"><div class="mut sm">${l}</div><div style="font-size:22px;font-weight:800"${c?` class="${c}"`:''}>${v}</div></div>`;
 return `<div class="bar"><h2 style="font-size:17px">Cola de despacho</h2><span class="mut sm">Se llena sola: cada pedido listo en cocina entra con su turno</span><span class="sp"></span><span class="pill">${W.length} en cola</span></div>
 <div style="display:flex;gap:10px;flex-wrap:wrap;margin-bottom:14px">${stat('Siguiente turno',W.length?turnTxt(W[0]):'—')}${stat('En cola',W.length)}${stat('Espera promedio',W.length?avg+' min':'—')}${stat('Más antiguo',W.length?fmtWait(mx):'—',W.length?waitCls(mx):'')}${stat('En camino / avisados',G.length)}</div>
 <p class="note" style="margin:0 0 12px">Aviso a los ${D.warnMin} min (amarillo) y a los ${D.lateMin} min (rojo, suena la alerta). Entran domicilios y recoger; los pedidos en mesa se llevan desde cocina.</p>
 <div class="grid g2">${W.map((o,i)=>qCard(o,i+1,W.length)).join('')}</div>${W.length?'':'<div class="card empty">La cola está vacía. Cuando cocina marque un pedido como “Listo para despacho”, aparece aquí con su turno.</div>'}
 ${G.length?`<div class="bar" style="margin-top:20px"><h2 style="font-size:15px">En camino y avisados</h2><span class="mut sm">Esperando la entrega</span></div><div class="grid g2">${G.map(o=>qCard(o,0,0)).join('')}</div>`:''}
 ${mesa.length?`<div class="bar" style="margin-top:20px"><h2 style="font-size:15px">Para llevar a mesa</h2></div><div class="grid g2">${mesa.map(o=>`<div class="card" style="display:flex;gap:10px;align-items:center"><b>#${shortId(o.id)}</b><span class="chip vio">${ftTag(o)}</span><span class="mut">${esc(o.customer.name)}</span><button class="btn sm" style="margin-left:auto" data-act="adv" data-id="${o.id}">Marcar entregado</button></div>`).join('')}</div>`:''}
 ${cook.length?`<div class="bar" style="margin-top:20px"><h2 style="font-size:15px">Viene de cocina</h2><span class="mut sm">Aún en el ahumador; entran a la cola al marcarse listos</span></div><div class="grid g2">${cook.map(o=>`<div class="card" style="display:flex;gap:10px;align-items:center;opacity:.85"><b>#${shortId(o.id)}</b><span class="chip info">${ftTag(o)}</span><span class="mut">${esc(o.customer.name)}</span><span class="mut sm" style="margin-left:auto">${Math.round((Date.now()-o.ts)/6e4)} min</span></div>`).join('')}</div>`:''}`};

/* ---------- acciones ---------- */
const mine=new Set();
ACT.adv=(d,t,e)=>{e.stopPropagation();const o=LIVE.find(x=>x.id==d.id),nx=o&&NEXT[o.status];if(!nx)return;mine.add(o.id);
 BBQOrders.updateStatus(o.id,nx[0],'').then(()=>load().then(()=>{render();const n=LIVE.find(x=>x.id==o.id);
  toast('Pedido #'+shortId(o.id)+' → '+(nx[0]=='ready'&&n&&n.dispatch?'Listo para despacho · Turno '+turnTxt(n):BBQOrders.STATUS_ES[nx[0]]))}))};
ACT.dsp=(d,t,e)=>{e.stopPropagation();BBQOrders.setDispatch(d.id,d.s).then(r=>{if(r&&r.ok===false)toast('No se pudo actualizar el despacho');return load()}).then(()=>{render();const o=LIVE.find(x=>x.id==d.id);
 if(o)toast('Turno '+turnTxt(o)+' → '+(d.s=='enroute'?'En camino':d.s=='notified'?'Cliente avisado':'De vuelta en la cola'))})};

/* ---------- el tablero de pedidos también muestra el turno ---------- */
const _card=orderCard;
orderCard=function(o){let h=_card(o);if(o.status=='ready'&&o.dispatch&&o.dispatch.turn!=null)h=h.replace(/(<b>#[^<]*<\/b>)/,'$1<span class="chip warn">Turno '+turnTxt(o)+'</span>');return h};

/* ---------- avisos: pedido nuevo en la cola y esperas largas ---------- */
let seen=null;const late=new Set();
function alerts(){
 if(!user||!can('despacho'))return;
 const W=LIVE.filter(o=>isQ(o)&&dstate(o)=='waiting'),ids=new Set(W.map(o=>o.id)),D=DSP();
 if(seen!==null)W.forEach(o=>{if(!seen.has(o.id)&&!mine.has(o.id)){beep();toast('📦 Pedido #'+shortId(o.id)+' listo para despacho · Turno '+turnTxt(o))}});
 seen=ids;
 W.forEach(o=>{if(!late.has(o.id)&&waitMin(o)>=D.lateMin){late.add(o.id);beep();toast('⏱ Turno '+turnTxt(o)+' lleva '+waitMin(o)+' min esperando')}});
}
const _render=render;
render=function(){const r=_render.apply(this,arguments);try{alerts()}catch(e){}return r};
})();
