/* Cierre de caja y Turnos/Mesas del panel BBQ Smoke House.
   Se carga DESPUÉS del script principal de admin/index.html y se registra en sus
   estructuras globales (TABS, ROLES, V, ACT). Los datos se guardan en el estado del
   panel (S.caja, S.turnos) => localStorage de este navegador (igual que gastos y nómina). */
(function(){
'use strict';
if(typeof TABS==='undefined'||typeof V==='undefined'||typeof ACT==='undefined')return;

/* ---------- registro de pestañas, roles y usuario demo ---------- */
TABS.cierre=['Cierre de caja','wallet','Negocio'];
TABS.turnos=['Turnos y mesas','users','Operación'];
ROLES.owner.tabs.push('cierre','turnos');
ROLES.caja.tabs.push('cierre','turnos');
ROLES.contador.tabs.push('cierre');
ROLES.mesero={label:'Mesero',desc:'Ver sus turnos y las mesas que atiende',tabs:['turnos'],home:'turnos'};
if(!S.users.some(u=>u.role=='mesero')){S.users.push({id:'u5',name:'Mesero',role:'mesero',pin:hpin('5555'),active:true,phone:''});save()}

/* ---------- estado propio ---------- */
const CAJA_DEF={fondo:{},count:{},verif:{},moves:[],closings:[]};
const TURN_DEF={shifts:[],mesas:10,assign:{},limit:42,nightFrom:19,hours:'12:00-21:00'};
S.caja=Object.assign({},CAJA_DEF,S.caja||{});
S.turnos=Object.assign({},TURN_DEF,S.turnos||{});
const C=()=>S.caja,T=()=>S.turnos;
const todayKey=()=>dkey(Date.now());
const dayStart=k=>Date.parse(k+'T00:00:00-05:00');
const addD=(k,n)=>new Date(Date.parse(k+'T12:00:00Z')+n*DAY).toISOString().slice(0,10);
const dowK=k=>new Date(k+'T12:00:00Z').getUTCDay();
const monday=k=>addD(k,-((dowK(k)+6)%7));
const fdk=(k,o)=>new Date(k+'T12:00:00Z').toLocaleDateString('es-CO',Object.assign({timeZone:'UTC',weekday:'short',day:'numeric',month:'short'},o||{}));
const canEdit=()=>user&&user.role=='owner';
const canClose=()=>user&&(user.role=='owner'||user.role=='caja');
const csvq=x=>'"'+String(x).replace(/"/g,'""')+'"';
const TIPOS={delivery:'Domicilio',pickup:'Recoger',dinein:'En mesa'};
const SRC={web:'Sitio web',whatsapp:'WhatsApp',manual:'Mostrador / manual'};
const DENOMS=[100000,50000,20000,10000,5000,2000,1000,500,200,100,50];
const PUESTOS=['Cocina','Parrilla','Mesero','Caja','Domicilios','Apoyo'];
const money=n=>COP(n);

/* =====================  CIERRE DE CAJA  ===================== */
function cxCalc(date){
 const from=dayStart(date),to=from+DAY,all=rng(ALL,from,to),ok=all.filter(valid),canc=all.length-ok.length;
 const methods={};
 ok.forEach(o=>{const k=o.payment.method,m=methods[k]=methods[k]||{paid:0,pend:0,n:0,np:0};
  if(o.payment.status=='paid'){m.paid+=o.totals.total;m.n++}else{m.pend+=o.totals.total;m.np++}});
 const types={},srcs={};
 ok.forEach(o=>{const t=(o.fulfillment&&o.fulfillment.type)||'otro',s=o.source||'manual';
  (types[t]=types[t]||{n:0,v:0}).n++;types[t].v+=o.totals.total;(srcs[s]=srcs[s]||{n:0,v:0}).n++;srcs[s].v+=o.totals.total});
 const moves=C().moves.filter(m=>m.date==date);
 const gastos=sum(moves.filter(m=>m.type=='gasto'),m=>m.amount),retiros=sum(moves.filter(m=>m.type=='retiro'),m=>m.amount),ingresos=sum(moves.filter(m=>m.type=='ingreso'),m=>m.amount);
 const fondo=+C().fondo[date]||0,cashPaid=(methods.cash||{}).paid||0;
 const esperado=fondo+cashPaid+ingresos-gastos-retiros;
 const cnt=C().count[date]||{},contado=sum(DENOMS,d=>d*(+cnt[d]||0));
 const ventas=sum(ok,o=>o.totals.total),cobrado=sum(Object.values(methods),m=>m.paid),porCobrar=ventas-cobrado;
 const otros=S.expenses.filter(e=>e.date==date&&!e.fromCaja&&(S.showDemo||!e.demo));
 return{date,from,to,ok,canc,methods,types,srcs,moves,gastos,retiros,ingresos,fondo,cashPaid,esperado,cnt,contado,diff:contado-esperado,ventas,cobrado,porCobrar,otros}}
const cxClosed=date=>C().closings.find(c=>c.date==date);
const diffChip=d=>`<span class="chip ${d==0?'ok':Math.abs(d)<=2000?'warn':'bad'}">${d==0?'Cuadra':(d>0?'Sobrante ':'Faltante ')+money(Math.abs(d))}</span>`;

V.cierre=function(){
 const date=ui.cxd||(ui.cxd=todayKey()),x=cxCalc(date),cl=cxClosed(date),ro=!!cl||!canClose();
 const nav=`<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-bottom:14px"><button class="btn sec sm" data-act="cxDay" data-n="-1" aria-label="Día anterior">◀</button><input type="date" value="${date}" data-cx="date" style="max-width:170px" aria-label="Fecha del cierre"><button class="btn sec sm" data-act="cxDay" data-n="1" aria-label="Día siguiente">▶</button><button class="btn sec sm" data-act="cxDay" data-n="0">Hoy</button><span class="sp"></span>${cl?'<span class="chip ok">Caja cerrada</span>':'<span class="chip warn">Caja abierta</span>'}${S.showDemo?'<span class="chip">Incluye datos de ejemplo</span>':''}</div>`;
 const kp=`<div class="grid g4" style="margin-bottom:14px">${kpi('Ventas del día',money(x.ventas),`<span class="mut sm">${x.ok.length} pedidos${x.canc?` · ${x.canc} cancelado(s)`:''}</span>`)}${kpi('Cobrado',money(x.cobrado),`<span class="mut sm">Pagos marcados como pagados</span>`)}${kpi('Por cobrar',money(x.porCobrar),x.porCobrar>0?'<span class="dl dn">Revisa antes de cerrar</span>':'<span class="dl up">Todo cobrado</span>')}${kpi('Efectivo esperado en caja',money(x.esperado),`<span class="mut sm">Fondo + efectivo − gastos − retiros</span>`)}</div>`;
 const mrows=Object.keys(PAGOS).concat(Object.keys(x.methods).filter(k=>!PAGOS[k])).filter(k=>x.methods[k]||k=='cash').map(k=>{const m=x.methods[k]||{paid:0,pend:0,n:0,np:0},vf=(C().verif[date]||{})[k];
  const vcell=k=='cash'?'<span class="mut sm">se cuenta abajo</span>':ro?(vf==null?'<span class="mut">—</span>':money(vf)):`<input type="number" min="0" inputmode="numeric" data-cx="verif" data-m="${k}" value="${vf??''}" placeholder="Valor en app/banco" style="max-width:150px" aria-label="Verificado ${esc(PAGOS[k]||k)}">`;
  const df=k!='cash'&&vf!=null&&vf!==''?diffChip(+vf-m.paid):'';
  return `<tr><td>${esc(PAGOS[k]||k)}</td><td class="r">${m.n}</td><td class="r">${money(m.paid)}</td><td class="r">${m.pend?`<span style="color:var(--warn)">${money(m.pend)}</span> <span class="mut sm">(${m.np})</span>`:'<span class="mut">—</span>'}</td><td>${vcell}</td><td>${df}</td></tr>`}).join('');
 const mt=`<div class="card"><h3>Ventas por método de pago</h3><div class="sub">Solo lo marcado como pagado entra al cuadre. En los medios digitales escribe lo que ves en la app o el banco para detectar diferencias.</div><div style="overflow:auto"><table class="t"><thead><tr><th>Método</th><th class="r">Pagos</th><th class="r">Cobrado</th><th class="r">Por cobrar</th><th>Verificado</th><th></th></tr></thead><tbody>${mrows}</tbody><tfoot><tr><td><b>Total</b></td><td class="r">${sum(Object.values(x.methods),m=>m.n)}</td><td class="r"><b>${money(x.cobrado)}</b></td><td class="r">${money(x.porCobrar)}</td><td></td><td></td></tr></tfoot></table></div></div>`;
 const ch=`<div class="card"><h3>Por canal</h3><div class="sub">Mesa, domicilio, recoger y de dónde llegó el pedido (online = sitio web y WhatsApp)</div>${hbars(Object.entries(x.types).map(([k,v])=>({l:(TIPOS[k]||k)+' · '+v.n,v:v.v})),money)}<div style="height:10px"></div>${hbars(Object.entries(x.srcs).map(([k,v])=>({l:(SRC[k]||k)+' · '+v.n,v:v.v})),money)}</div>`;
 const mv=x.moves.map(m=>`<tr><td>${{gasto:'Gasto',retiro:'Retiro',ingreso:'Ingreso'}[m.type]}</td><td>${esc(m.cat?m.cat+' · ':'')}${esc(m.desc||'')}</td><td class="r" style="color:${m.type=='ingreso'?'var(--ok)':'var(--bad)'}">${m.type=='ingreso'?'+':'−'}${money(m.amount)}</td><td class="r">${ro?'':`<button class="btn sm dng" data-act="cxMoveDel" data-id="${m.id}" aria-label="Quitar movimiento">✕</button>`}</td></tr>`).join('')||'<tr><td colspan="4" class="empty">Sin movimientos de caja</td></tr>';
 const mvc=`<div class="card"><h3>Gastos y movimientos de caja</h3><div class="sub">Lo que salió o entró al cajón durante el día. Los gastos también aparecen en Finanzas.</div><table class="t"><tbody>${mv}</tbody></table>${x.otros.length?`<div class="mut sm" style="margin-top:8px">Otros gastos de la fecha que no salieron de caja (no afectan el cuadre): ${x.otros.map(e=>esc(e.desc||e.cat)+' '+money(e.amount)).join(', ')}</div>`:''}${ro?'':'<div style="margin-top:10px"><button class="btn sec" data-act="cxMove">+ Registrar gasto, retiro o ingreso</button></div>'}</div>`;
 const cnt=`<div class="card"><h3>Conteo de efectivo</h3><div class="sub">Cuenta billetes y monedas del cajón y escribe cuántos hay de cada uno.</div>
  <label for="cx-fondo">Fondo inicial (base con la que abrió la caja)</label><input id="cx-fondo" type="number" min="0" inputmode="numeric" data-cx="fondo" value="${x.fondo||''}" placeholder="0" ${ro?'disabled':''} style="max-width:200px">
  <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:8px;margin-top:10px">${DENOMS.map(d=>`<div><label for="cx-d${d}" style="margin-top:0">${d>=1000?'Billete':'Moneda'} ${money(d)}</label><input id="cx-d${d}" type="number" min="0" inputmode="numeric" data-cx="cnt" data-d="${d}" value="${x.cnt[d]||''}" placeholder="0" ${ro?'disabled':''}></div>`).join('')}</div>
  <table class="t" style="margin-top:12px"><tbody><tr><td>Efectivo esperado</td><td class="r" id="cx-exp">${money(x.esperado)}</td></tr><tr><td>Efectivo contado</td><td class="r" id="cx-cnt"><b>${money(x.contado)}</b></td></tr><tr><td>Diferencia</td><td class="r" id="cx-diff">${diffChip(x.diff)}</td></tr></tbody></table>
  <div class="mut sm" style="margin-top:6px">Esperado = fondo ${money(x.fondo)} + efectivo cobrado ${money(x.cashPaid)} + ingresos ${money(x.ingresos)} − gastos ${money(x.gastos)} − retiros ${money(x.retiros)}.</div></div>`;
 const act=cl?`<div class="card"><h3>Cierre registrado</h3><div class="sub">Cerrado por ${esc(cl.by)} el ${fdate(cl.at,{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'})}</div><p>Esperado ${money(cl.esperado)} · Contado ${money(cl.contado)} · ${diffChip(cl.diff)}</p>${cl.note?`<p class="mut">Nota: ${esc(cl.note)}</p>`:''}<div style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn sec" data-act="cxPrint">Imprimir resumen</button>${canEdit()?'<button class="btn dng" data-act="cxReopen">Reabrir caja</button>':''}</div></div>`
  :`<div class="card"><h3>Cerrar el día</h3><div class="sub">Al cerrar quedan guardados los totales y el conteo. Solo el dueño puede reabrirla.</div>${x.porCobrar>0?`<p style="color:var(--warn)">⚠ Hay ${money(x.porCobrar)} por cobrar. Marca los pagos pendientes antes de cerrar o déjalos como cuentas por cobrar.</p>`:''}<div style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn" data-act="cxClose" ${canClose()?'':'disabled'}>Cerrar caja</button><button class="btn sec" data-act="cxPrint">Imprimir borrador</button></div>${canClose()?'':'<div class="mut sm" style="margin-top:6px">Tu rol puede ver el cierre, pero no cerrarlo.</div>'}</div>`;
 const hist=C().closings.slice().sort((a,b)=>a.date<b.date?1:-1).slice(0,30);
 const hc=`<div class="card" style="margin-top:14px"><div style="display:flex;align-items:center"><h3>Historial de cierres</h3><span class="sp"></span><button class="btn sec sm" data-act="cxCsv">Exportar CSV</button></div><div class="sub">Últimos 30 cierres. La diferencia acumulada ayuda a ver si hay un patrón de faltantes.</div>${hist.length?`<div style="overflow:auto"><table class="t"><thead><tr><th>Fecha</th><th class="r">Ventas</th><th class="r">Esperado</th><th class="r">Contado</th><th>Diferencia</th><th>Cerró</th><th>Nota</th></tr></thead><tbody>${hist.map(c=>`<tr class="cl" data-act="cxOpen" data-d="${c.date}"><td>${fdk(c.date)}</td><td class="r">${money(c.ventas)}</td><td class="r">${money(c.esperado)}</td><td class="r">${money(c.contado)}</td><td>${diffChip(c.diff)}</td><td>${esc(c.by)}</td><td class="mut">${esc(c.note||'')}</td></tr>`).join('')}</tbody></table></div><p class="mut sm" style="margin-top:8px">Diferencia acumulada: <b>${money(sum(hist,c=>c.diff))}</b></p>`:'<div class="empty">Aún no hay cierres. El primero aparece aquí al cerrar la caja.</div>'}</div>`;
 return nav+kp+`<div class="grid g2">${mt}${ch}</div><div class="grid g2" style="margin-top:14px">${cnt}<div style="display:grid;gap:14px;align-content:start">${mvc}${act}</div></div>`+hc};

/* actualiza solo los totales mientras se escribe, sin perder el foco */
function cxLive(){const x=cxCalc(ui.cxd);const set=(id,h)=>{const e=document.getElementById(id);if(e)e.innerHTML=h};set('cx-exp',money(x.esperado));set('cx-cnt','<b>'+money(x.contado)+'</b>');set('cx-diff',diffChip(x.diff))}

document.addEventListener('input',e=>{const t=e.target,c=t.dataset&&t.dataset.cx;if(!c||!user||ui.tab!='cierre')return;const date=ui.cxd||todayKey();
 if(c=='fondo'){C().fondo[date]=+t.value||0;save();cxLive()}
 else if(c=='cnt'){const o=C().count[date]=C().count[date]||{};o[t.dataset.d]=Math.max(0,Math.floor(+t.value||0));save();cxLive()}});
document.addEventListener('change',e=>{const t=e.target,c=t.dataset&&t.dataset.cx;if(!c||!user)return;
 if(c=='date'&&t.value){ui.cxd=t.value;render()}
 else if(c=='verif'){const date=ui.cxd,o=C().verif[date]=C().verif[date]||{};if(t.value==='')delete o[t.dataset.m];else o[t.dataset.m]=+t.value;save();render(true)}
 else if(c=='tb'){setMesero(ui.td,t.dataset.n,t.value);render(true)}
 else if(c=='sel'){ui[t.dataset.k]=t.value;render()}});

Object.assign(ACT,{
 cxDay:d=>{ui.cxd=+d.n?addD(ui.cxd||todayKey(),+d.n):todayKey();render()},
 cxOpen:d=>{ui.cxd=d.d;render();$('#view').scrollTop=0},
 cxMove:()=>{const date=ui.cxd;form('Movimiento de caja',[{k:'t',l:'Tipo',type:'select',o:[['gasto','Gasto pagado con efectivo de la caja'],['retiro','Retiro (consignación o entrega al dueño)'],['ingreso','Ingreso extra (por ejemplo, cambio o base)']]},{k:'c',l:'Categoría (solo gastos)',type:'select',o:['Insumos','Gas y leña','Servicios','Empaques','Mantenimiento','Otros'].map(x=>[x,x])},{k:'d',l:'Descripción'},{k:'m',l:'Valor (COP)',type:'number'}],v=>{
  if(!(+v.m>0)){$('#ferr').textContent='Escribe un valor mayor que cero';return false}
  const id='m'+Date.now(),mv={id,date,type:v.t,cat:v.t=='gasto'?v.c:'',desc:v.d.trim(),amount:+v.m,by:user.name};C().moves.push(mv);
  if(v.t=='gasto')S.expenses.push({id:'e'+id,date,cat:v.c,desc:v.d.trim()||'Gasto de caja',amount:+v.m,fromCaja:true,moveId:id});
  save();closeOv();render();return 1})},
 cxMoveDel:d=>{C().moves=C().moves.filter(m=>m.id!=d.id);S.expenses=S.expenses.filter(e=>e.moveId!=d.id);save();render()},
 cxClose:()=>{const date=ui.cxd,x=cxCalc(date);
  form('Cerrar caja del '+fdk(date),[{k:'n',l:x.diff?'Explica la diferencia (obligatorio)':'Nota (opcional)',type:'textarea',v:''}],v=>{
   if(x.diff&&!v.n.trim()){$('#ferr').textContent='Hay una diferencia de '+money(x.diff)+': escribe qué la explica';return false}
   C().closings=C().closings.filter(c=>c.date!=date);
   C().closings.push({date,at:Date.now(),by:user.name,ventas:x.ventas,cobrado:x.cobrado,porCobrar:x.porCobrar,pedidos:x.ok.length,
    metodos:Object.fromEntries(Object.entries(x.methods).map(([k,m])=>[k,m.paid])),fondo:x.fondo,gastos:x.gastos,retiros:x.retiros,ingresos:x.ingresos,
    esperado:x.esperado,contado:x.contado,diff:x.diff,conteo:x.cnt,verificado:C().verif[date]||{},note:v.n.trim()});
   save();closeOv();toast('Caja cerrada');render();return 1},'Cerrar caja',
   `Esperado ${money(x.esperado)} · Contado ${money(x.contado)} · ${x.diff==0?'cuadra':(x.diff>0?'sobran ':'faltan ')+money(Math.abs(x.diff))}`)},
 cxReopen:()=>{if(!canEdit())return;if(confirm('¿Reabrir la caja de esta fecha? El cierre guardado se elimina.')){C().closings=C().closings.filter(c=>c.date!=ui.cxd);save();render()}},
 cxPrint:()=>{const date=ui.cxd,x=cxCalc(date),cl=cxClosed(date),w=open('','_blank','width=400,height=700');if(!w)return;
  const L=(a,b)=>esc(a).padEnd(24,' ')+esc(b).padStart(14,' ');
  const lines=['BBQ SMOKE HOUSE','Cierre de caja '+date+(cl?'':' (BORRADOR)'),'------------------------------------------',
   L('Ventas',money(x.ventas)),L('Pedidos',String(x.ok.length)),L('Por cobrar',money(x.porCobrar)),'',
   ...Object.entries(x.methods).map(([k,m])=>L(PAGOS[k]||k,money(m.paid))),'',
   L('Fondo inicial',money(x.fondo)),L('+ Efectivo cobrado',money(x.cashPaid)),L('+ Ingresos',money(x.ingresos)),L('- Gastos',money(x.gastos)),L('- Retiros',money(x.retiros)),
   L('Esperado',money(x.esperado)),L('Contado',money(x.contado)),L('Diferencia',money(x.diff)),'',
   cl&&cl.note?'Nota: '+esc(cl.note):'','Cerró: '+esc(cl?cl.by:'—')];
  w.document.write('<pre style="font:13px monospace">'+lines.join('\n')+'</pre>');w.document.close();w.print()},
 cxCsv:()=>download('cierres-caja-bbq.csv','Fecha,Pedidos,Ventas,Cobrado,Por cobrar,Fondo,Gastos,Retiros,Ingresos,Esperado,Contado,Diferencia,Cerro,Nota\n'+C().closings.slice().sort((a,b)=>a.date<b.date?-1:1).map(c=>[c.date,c.pedidos,c.ventas,c.cobrado,c.porCobrar,c.fondo,c.gastos,c.retiros,c.ingresos,c.esperado,c.contado,c.diff,c.by,c.note||''].map(csvq).join(',')).join('\n'),'text/csv')
});

/* =====================  TURNOS Y MESAS  ===================== */
const hm=s=>{const [h,m]=String(s).split(':');return (+h||0)+(+m||0)/60};
const shiftHours=s=>{if(s.off)return 0;let a=hm(s.start),b=hm(s.end);if(b<=a)b+=24;return b-a};
const nightHours=s=>{if(s.off)return 0;let a=hm(s.start),b=hm(s.end);if(b<=a)b+=24;return Math.max(0,Math.min(b,30)-Math.max(a,T().nightFrom))};
const hfmt=h=>(Math.round(h*10)/10).toString().replace('.',',')+' h';
const shiftsOn=(date,staffId)=>T().shifts.filter(s=>s.date==date&&(!staffId||s.staffId==staffId));
const staffName=id=>{const s=S.staff.find(x=>x.id==id);return s?s.name.replace(/\s*\(ejemplo\)/i,''):'(eliminado)'};
function setMesero(date,n,id){const a=T().assign[date]=T().assign[date]||{};if(id)a[n]=id;else delete a[n];save()}

V.turnos=function(){
 const ro=!canEdit(),tv=ui.tv||'semana',wk=ui.tw||(ui.tw=monday(todayKey())),days=[0,1,2,3,4,5,6].map(i=>addD(wk,i));
 const seg=chips([['semana','Semana'],['mesas','Mesas y meseros'],['horas','Horas']],tv,'tv');
 const intro=ro?'<div class="mut sm" style="margin-bottom:10px">Solo lectura: el dueño edita los turnos.</div>':'';
 if(!S.staff.length)return seg+'<div class="card empty" style="margin-top:14px">Primero agrega empleados en la pestaña Nómina para poder armar turnos.</div>';
 if(tv=='mesas')return seg+intro+mesasView();
 const nav=`<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:14px 0"><button class="btn sec sm" data-act="twk" data-n="-1" aria-label="Semana anterior">◀</button><b>${fdk(days[0])} – ${fdk(days[6])}</b><button class="btn sec sm" data-act="twk" data-n="1" aria-label="Semana siguiente">▶</button><button class="btn sec sm" data-act="twk" data-n="0">Esta semana</button><span class="sp"></span>${ro?'':`<button class="btn sec sm" data-act="twCopy">Copiar semana anterior</button>`}</div>`;
 if(tv=='horas')return seg+intro+nav+horasView(days);
 const head=`<tr><th>Persona</th>${days.map(d=>`<th class="${d==todayKey()?'':''}" style="${d==todayKey()?'color:var(--ac)':''}">${fdk(d)}</th>`).join('')}</tr>`;
 const rows=S.staff.map(p=>`<tr><td class="nw"><b>${esc(staffName(p.id))}</b><div class="mut sm">${esc(p.cargo||'')}</div></td>${days.map(d=>{const L=shiftsOn(d,p.id);
  return `<td style="min-width:104px;vertical-align:top">${L.map(s=>`<button class="chip" ${ro?'disabled':`data-act="shEdit" data-id="${s.id}"`} style="${s.off?'':'border-color:var(--ac)'};display:block;margin-bottom:4px;text-align:left">${s.off?'Libre':`${esc(s.start)}–${esc(s.end)}<br><span class="mut">${esc(s.puesto)}</span>`}</button>`).join('')}${ro?'':`<button class="btn sec sm" data-act="shNew" data-p="${p.id}" data-d="${d}" aria-label="Agregar turno a ${esc(staffName(p.id))}">+</button>`}</td>`}).join('')}</tr>`).join('');
 const need=['Cocina','Caja','Mesero'],gaps=[];days.forEach(d=>{const ps=new Set(shiftsOn(d).filter(s=>!s.off).map(s=>s.puesto));const miss=need.filter(n=>n=='Cocina'?!(ps.has('Cocina')||ps.has('Parrilla')):!ps.has(n));if(miss.length)gaps.push(`${fdk(d)}: falta ${miss.join(', ')}`)});
 const cov=`<div class="card" style="margin-top:14px"><h3>Cobertura de la semana</h3><div class="sub">Revisa que cada día haya al menos una persona en cocina, caja y servicio de mesas (horario ${esc(T().hours)}).</div>${gaps.length?gaps.map(g=>`<div style="color:var(--warn)">⚠ ${esc(g)}</div>`).join(''):'<span class="chip ok">Todos los puestos cubiertos</span>'}</div>`;
 return seg+intro+nav+`<div class="card" style="padding:6px;overflow:auto"><table class="t"><thead>${head}</thead><tbody>${rows}</tbody></table></div>`+cov};

function horasView(days){
 const lim=T().limit,ro=!canEdit();
 const rows=S.staff.map(p=>{const L=days.flatMap(d=>shiftsOn(d,p.id)).filter(s=>!s.off),h=sum(L,shiftHours),n=sum(L,nightHours),dom=sum(L.filter(s=>dowK(s.date)==0),shiftHours),dias=new Set(L.map(s=>s.date)).size;
  return `<tr><td><b>${esc(staffName(p.id))}</b></td><td class="r">${hfmt(h)}</td><td class="r">${hfmt(n)}</td><td class="r">${hfmt(dom)}</td><td class="r">${dias}</td><td>${h>lim?`<span class="chip bad">Pasa de ${lim} h</span>`:'<span class="chip ok">Dentro del límite</span>'}${dias>=7?' <span class="chip warn">Sin día de descanso</span>':''}</td></tr>`}).join('');
 return `<div class="card" style="padding:6px;overflow:auto"><table class="t"><thead><tr><th>Persona</th><th class="r">Horas</th><th class="r">Desde las ${T().nightFrom}:00</th><th class="r">En domingo</th><th class="r">Días</th><th>Alertas</th></tr></thead><tbody>${rows}</tbody></table></div>
 <div class="card" style="margin-top:14px"><h3>Cómo leer esto</h3><div class="sub">Es una ayuda para planear, no una liquidación.</div><p class="mut">El límite semanal (${lim} h) y la hora desde la que el trabajo cuenta como nocturno (${T().nightFrom}:00) son parámetros que tu contador debe confirmar; la ley ha ido cambiando por etapas. Las horas nocturnas y de domingo o festivo suelen llevar recargo en la nómina. Los festivos no se marcan solos: revisa el calendario.</p>${ro?'':'<button class="btn sec" data-act="twParams">Cambiar parámetros</button>'}</div>`}

function mesasView(){
 const ro=!canEdit(),date=ui.td||(ui.td=todayKey()),N=T().mesas,as=T().assign[date]||{};
 const on=shiftsOn(date).filter(s=>!s.off&&s.puesto=='Mesero').map(s=>s.staffId);
 const open={};LIVE.filter(o=>o.fulfillment&&o.fulfillment.type=='dinein'&&o.fulfillment.table&&!['delivered','cancelled'].includes(o.status)).forEach(o=>{const k=String(o.fulfillment.table).replace(/\D/g,'')||String(o.fulfillment.table);open[k]=(open[k]||0)+1});
 const opts=cur=>`<option value="">Sin asignar</option>`+S.staff.map(p=>({p,m:on.includes(p.id)})).sort((a,b)=>b.m-a.m).map(({p,m})=>`<option value="${p.id}" ${p.id==cur?'selected':''}>${esc(staffName(p.id))}${m?' ✓':''}</option>`).join('');
 const load={};Object.values(as).forEach(id=>load[id]=(load[id]||0)+1);
 const nav=`<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:14px 0"><button class="btn sec sm" data-act="tdDay" data-n="-1" aria-label="Día anterior">◀</button><b>${fdk(date)}</b><button class="btn sec sm" data-act="tdDay" data-n="1" aria-label="Día siguiente">▶</button><button class="btn sec sm" data-act="tdDay" data-n="0">Hoy</button><span class="sp"></span>${ro?'':'<button class="btn sec sm" data-act="tbAuto">Repartir entre meseros del día</button><button class="btn sec sm" data-act="tbYest">Copiar de ayer</button><button class="btn sec sm" data-act="tbClear">Limpiar</button><button class="btn sec sm" data-act="tbCount">Número de mesas</button>'}</div>`;
 const cards=Array.from({length:N},(_,i)=>{const n=i+1,id=as[n],bad=id&&!on.includes(id);
  return `<div class="card" style="padding:12px"><div style="display:flex;align-items:center;gap:8px"><b style="font-size:18px">Mesa ${n}</b><span class="sp"></span>${open[n]?`<span class="chip warn">${open[n]} pedido(s) abiertos</span>`:''}</div>${ro?`<div style="margin-top:8px">${id?esc(staffName(id)):'<span class="mut">Sin asignar</span>'}</div>`:`<select data-cx="tb" data-n="${n}" aria-label="Mesero de la mesa ${n}" style="margin-top:8px">${opts(id)}</select>`}${bad?'<div style="color:var(--warn);font-size:12px;margin-top:4px">⚠ Ese mesero no tiene turno de mesero hoy</div>':''}</div>`}).join('');
 const sm=Object.entries(load).map(([id,c])=>`<span class="chip">${esc(staffName(id))}: ${c} mesa(s)</span>`).join(' ');
 return nav+(on.length?`<div class="mut sm" style="margin-bottom:10px">Meseros con turno ese día: ${on.map(id=>esc(staffName(id))).join(', ')}. Los marcados con ✓ en la lista son ellos.</div>`:'<div style="color:var(--warn);margin-bottom:10px">⚠ Nadie tiene turno de Mesero ese día. Créalo en la pestaña Semana.</div>')+`<div class="grid" style="grid-template-columns:repeat(auto-fill,minmax(210px,1fr))">${cards}</div><div style="margin-top:12px">${sm}</div>`}

Object.assign(ACT,{
 twk:d=>{ui.tw=+d.n?addD(ui.tw||monday(todayKey()),7*+d.n):monday(todayKey());render()},
 tdDay:d=>{ui.td=+d.n?addD(ui.td||todayKey(),+d.n):todayKey();render()},
 shNew:d=>ACT._sh(null,d.p,d.d),
 shEdit:d=>{const s=T().shifts.find(x=>x.id==d.id);if(s)ACT._sh(s,s.staffId,s.date)},
 _sh:(s,pid,date)=>{if(!canEdit())return;
  const f=form((s?'Editar':'Nuevo')+' turno · '+staffName(pid)+' · '+fdk(date),[{k:'o',l:'Tipo',type:'select',v:s&&s.off?'1':'0',o:[['0','Trabaja'],['1','Día libre']]},{k:'p',l:'Puesto',type:'select',v:s?s.puesto:'Cocina',o:PUESTOS.map(x=>[x,x])},{k:'a',l:'Entra',type:'time',v:s?s.start:'12:00'},{k:'b',l:'Sale',type:'time',v:s?s.end:'21:00'},{k:'n',l:'Nota',v:s?s.note:''}],v=>{
   const off=v.o=='1';if(!off&&(!v.a||!v.b)){$('#ferr').textContent='Pon hora de entrada y salida';return false}
   const rec={id:s?s.id:'t'+Date.now()+Math.floor(Math.random()*99),staffId:pid,date,off,puesto:v.p,start:v.a,end:v.b,note:v.n.trim()};
   if(s)T().shifts=T().shifts.map(x=>x.id==s.id?rec:x);else T().shifts.push(rec);save();closeOv();render();return 1});
  if(s&&ui.ov){ui.ov.del=()=>{T().shifts=T().shifts.filter(x=>x.id!=s.id);save();closeOv();render()};renderOverlay()}},
 twCopy:()=>{if(!canEdit())return;const wk=ui.tw,prev=addD(wk,-7),src=T().shifts.filter(s=>s.date>=prev&&s.date<wk);
  if(!src.length){toast('La semana anterior no tiene turnos');return}
  if(T().shifts.some(s=>s.date>=wk&&s.date<addD(wk,7))&&!confirm('Esta semana ya tiene turnos. ¿Reemplazarlos por los de la semana anterior?'))return;
  T().shifts=T().shifts.filter(s=>!(s.date>=wk&&s.date<addD(wk,7))).concat(src.map(s=>Object.assign({},s,{id:'t'+Date.now()+Math.floor(Math.random()*9999),date:addD(s.date,7)})));save();render()},
 twParams:()=>{if(!canEdit())return;form('Parámetros de turnos',[{k:'l',l:'Horas máximas por semana (confirmar con tu contador)',type:'number',v:T().limit},{k:'n',l:'Hora desde la que el trabajo es nocturno (0–23)',type:'number',v:T().nightFrom}],v=>{if(!(+v.l>0)||v.n===''||+v.n<0||+v.n>23){$('#ferr').textContent='Revisa los valores';return false}T().limit=+v.l;T().nightFrom=+v.n;save();closeOv();render();return 1})},
 tbCount:()=>{if(!canEdit())return;form('Número de mesas',[{k:'n',l:'Mesas del local',type:'number',v:T().mesas}],v=>{const n=Math.floor(+v.n);if(!(n>=1&&n<=60)){$('#ferr').textContent='Entre 1 y 60';return false}T().mesas=n;save();closeOv();render();return 1})},
 tbAuto:()=>{if(!canEdit())return;const date=ui.td,ids=[...new Set(shiftsOn(date).filter(s=>!s.off&&s.puesto=='Mesero').map(s=>s.staffId))];
  if(!ids.length){toast('Nadie tiene turno de mesero ese día');return}
  const per=Math.ceil(T().mesas/ids.length),a={};for(let n=1;n<=T().mesas;n++)a[n]=ids[Math.min(ids.length-1,Math.floor((n-1)/per))];T().assign[date]=a;save();render()},
 tbYest:()=>{if(!canEdit())return;const y=T().assign[addD(ui.td,-1)];if(!y){toast('Ayer no hay asignación');return}T().assign[ui.td]=Object.assign({},y);save();render()},
 tbClear:()=>{if(!canEdit())return;delete T().assign[ui.td];save();render()}
});
if(user)render();
})();
