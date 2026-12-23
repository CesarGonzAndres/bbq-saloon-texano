/* Satisfacción · conclusiones, enlaces/QR por pedido y cola de envío diferido por correo.
 * Se carga después de inventario.js. Usa los datos de la encuesta adaptativa (s.data: issues, carne, mesa, mesero)
 * y se conecta con el inventario (BBQInv) para decir cuánto alcanza el ingrediente principal de los productos más queridos. */
'use strict';
(function () {
  const DAYMS = 864e5;
  const hash = str => { let h = 2166136261; for (const c of String(str)) h = Math.imul(h ^ c.charCodeAt(0), 16777619); return (h >>> 0) / 4294967296 };
  const MEAT = ['burger', 'chorizo', 'pulled', 'ribs', 'brisket', 'pollo', 'perro', 'tabla'];
  const itemsOf = s => { if (s.items && s.items.length) return s.items; const o = orderById(s.orderId); return o ? o.items.map(i => i.productId) : [] };
  function dataOf(s) { // detalle de la respuesta; las de ejemplo (demo) lo reciben determinista para poder ver el resumen
    if (s.data && (s.data.issues || s.data.carne)) return s.data;
    if (!s.demo || s.rating >= 5) return { issues: [], carne: {} };
    const h = k => hash(s.id + k), low = s.rating <= 2, iss = [], carne = {};
    const BIAS = { ribs: ['sal', 'falta', .5], pulled: ['coccion', 'seca', .5], pollo: ['temp', 'fria', .45], brisket: ['sal', 'falta', .3], burger: ['coccion', 'cruda', .25], tabla: ['temp', 'fria', .25] };
    const meats = itemsOf(s).filter(m => BIAS[m]);
    if (meats.length && h('c') < (low ? .85 : .5)) { iss.push('carne'); const b = BIAS[meats[0]]; if (h('a') < b[2] + (low ? .2 : 0)) carne[b[0]] = b[1]; if (h('d') < .1) carne.ahumado = 'poco' }
    if (h('t') < (low ? .45 : .2)) iss.push('espera'); if (h('u') < .12) iss.push('atencion'); if (h('p') < .1) iss.push('porcion');
    return { issues: iss, carne };
  }
  const FIX = { 'coccion:seca': 'Revisa tiempo y temperatura de cocción y el reposo antes de servir.', 'coccion:cruda': 'Alarga la cocción o sube la temperatura.', 'sal:falta': 'Ajusta el rub o ofrece sal ahumada en la mesa.', 'sal:mucha': 'Reduce la sal del rub.', 'ahumado:poco': 'Más tiempo de humo o una madera más aromática.', 'temp:fria': 'Revisa el tiempo de despacho y el empaque térmico.' };
  const LAB = { 'coccion:seca': 'llega muy cocida', 'coccion:cruda': 'llega poco cocida', 'sal:falta': 'le falta sal', 'sal:mucha': 'está muy salada', 'ahumado:poco': 'tiene poco ahumado', 'temp:fria': 'llega fría o tibia' };
  const ISS = { espera: 'tiempo de espera', atencion: 'la atención', porcion: 'la porción', precio: 'el precio', empaque: 'empaque o entrega', carne: 'la carne' };
  const THEMES = [['El tiempo de espera', /tard|demor|espera|lent/i], ['La temperatura (llegó fría o tibia)', /fri[ao]|tibi/i], ['El tamaño de la porción', /porci|peque|poca/i], ['El sabor ahumado', /ahumad/i], ['El empaque', /empaque|empac/i], ['La atención', /atenci|amable|servicio/i]];
  const pct = (a, b) => b ? Math.round(a / b * 100) : 0;
  const money = COP;

  function mainIngredient(pid) { // ingrediente más caro de la receta, con cuánto alcanza
    try {
      const r = inv().recipes[pid]; if (!r) return null; const rows = BBQInv.status();
      const best = r.lines.map(l => ({ l, it: inv().items.find(i => i.id == l.item) })).filter(x => x.it).sort((a, b) => b.it.cost * b.l.qty - a.it.cost * a.l.qty)[0];
      return best ? rows.find(x => x.it.id == best.it.id) : null;
    } catch (e) { return null }
  }
  const inv = () => S.inv || { recipes: {}, items: [] };

  function summary(sv, prev) {
    const out = [], n = sv.length; if (!n) return { out: ['Aún no hay respuestas en este periodo. Entrega el QR de la encuesta a los clientes que consumen en el local.'], rows: [] };
    const avg = sum(sv, s => s.rating) / n, pavg = prev.length ? sum(prev, s => s.rating) / prev.length : null;
    out.push(`<b>Calificación ${avg.toFixed(1)} ★</b> con ${n} respuestas` + (pavg ? (Math.abs(avg - pavg) < .05 ? ', igual que el periodo anterior.' : `, ${avg > pavg ? 'sube' : 'baja'} ${Math.abs(avg - pavg).toFixed(1)} frente al periodo anterior (${pavg.toFixed(1)}).`) : '.'));
    // por producto
    const P = {}; sv.forEach(s => { const d = dataOf(s); new Set(itemsOf(s)).forEach(id => { const p = MENU.products.find(x => x.id == id); if (!p || ['extras', 'bebidas', 'acompanantes'].includes(p.category)) return; const o = P[id] = P[id] || { p, n: 0, sum: 0, det: 0, flags: {} }; o.n++; o.sum += s.rating; const c = d.carne || {}; if (Object.keys(c).length) { o.det++; Object.entries(c).forEach(([k, v]) => { if (FIX[k + ':' + v]) o.flags[k + ':' + v] = (o.flags[k + ':' + v] || 0) + 1 }) } }) });
    const rows = Object.values(P).filter(o => o.n >= 3).sort((a, b) => a.sum / a.n - b.sum / b.n);
    rows.forEach(o => { const top = Object.entries(o.flags).sort((a, b) => b[1] - a[1])[0]; if (top && top[1] >= 3 && top[1] / o.det >= .3) out.push(`<b>${esc(o.p.name)}</b>: ${top[1]} de ${o.det} clientes que dieron detalle dicen que ${LAB[top[0]]}. ${FIX[top[0]]}`) });
    const best = rows.slice().sort((a, b) => b.sum / b.n - a.sum / a.n)[0];
    if (best && best.sum / best.n >= 4.3) { const ing = mainIngredient(best.p.id); out.push(`<b>${esc(best.p.name)}</b> es de lo mejor calificado (${(best.sum / best.n).toFixed(1)} ★).` + (ing ? ` Su ingrediente clave, ${esc(ing.it.name.toLowerCase())}, alcanza para ${ing.days === Infinity ? 'mucho tiempo' : Math.floor(ing.days) + ' día(s)'}${ing.lvl != 'ok' ? ': <b>conviene comprar</b> (ver Inventario).' : '.'}` : '')) }
    // problemas generales
    const cnt = {}; sv.forEach(s => (dataOf(s).issues || []).forEach(k => cnt[k] = (cnt[k] || 0) + 1));
    const low = sv.filter(s => s.rating <= 3).length;
    Object.entries(cnt).filter(([k]) => k != 'carne' && k != 'otro').sort((a, b) => b[1] - a[1]).slice(0, 2).forEach(([k, v]) => { if (v >= 3) out.push(`${pct(v, n)} % de las respuestas menciona ${ISS[k]} como algo a mejorar.`) });
    const com = sv.filter(s => s.comment); THEMES.forEach(([l, re]) => { const neg = com.filter(s => s.rating <= 3 && re.test(s.comment)).length; if (neg >= 3) out.push(`${l} aparece en ${neg} comentarios de clientes insatisfechos.`) });
    if (low) out.push(`${pct(low, n)} % de los clientes calificó 3 ★ o menos${low >= 3 ? '; responde a los de 3 ★ o menos desde la lista de comentarios' : ''}.`);
    return { out, rows };
  }

  function waiters(period) { // tendencia semanal por mesero (solo si las encuestas traen mesero)
    const all = SURV.filter(s => dataOf(s).mesero); if (!all.length) return '';
    const e = sod(Date.now()) + DAYMS, W = [3, 2, 1, 0].map(i => [e - (i + 1) * 7 * DAYMS, e - i * 7 * DAYMS]), by = {};
    all.forEach(s => { const m = dataOf(s).mesero; (by[m] = by[m] || []).push(s) });
    return `<div class="card" style="margin-top:14px"><h3>Atención por mesero</h3><div class="sub">Promedio de estrellas por semana (últimas 4). Sirve para ver tendencias y acompañar al equipo, no para juzgar una sola semana.</div><table class="t"><thead><tr><th>Mesero</th>${W.map(w => `<th>${fdate(w[0])}</th>`).join('')}<th>Total</th></tr></thead><tbody>${Object.entries(by).map(([m, a]) => `<tr><td><b>${esc(m)}</b></td>${W.map(w => { const x = a.filter(s => s.at >= w[0] && s.at < w[1]); return `<td>${x.length ? (sum(x, s => s.rating) / x.length).toFixed(1) + ' ★ <span class="mut sm">(' + x.length + ')</span>' : '<span class="mut">—</span>'}</td>` }).join('')}<td>${(sum(a, s => s.rating) / a.length).toFixed(1)} ★ <span class="mut sm">(${a.length})</span></td></tr>`).join('')}</tbody></table></div>`;
  }

  /* ---- cola de envío diferido (solo diseño; el envío real queda pendiente) ---- */
  const cfg = () => (S.survey = S.survey || { delayH: 4 });
  function queue() {
    const now = Date.now(), H = cfg().delayH;
    return ALL.filter(o => o.status == 'delivered' && now - o.ts < 3 * DAYMS && !SURV.some(s => s.orderId == o.id)).map(o => {
      const dv = (o.history || []).slice().reverse().find(h => h.status == 'delivered'), at = dv ? Date.parse(dv.at) : Date.parse(o.updatedAt || o.createdAt), email = o.customer.email;
      return { o, email, sendAt: at + H * 36e5 };
    }).sort((a, b) => b.sendAt - a.sendAt);
  }
  const link = o => location.href.replace(/admin\/.*$/, 'admin/').replace(/[?#].*$/, '') + 'encuesta.html?o=' + encodeURIComponent(o.id);
  function qrSvg(text, px) { const q = qrcode(0, 'M'); q.addData(text); q.make(); return q.createSvgTag({ cellSize: px || 6, margin: 3, scalable: true }) }

  const v0 = V.satisfaccion;
  V.satisfaccion = function () {
    const r = periodRange(ui.period == 'hoy' ? '7' : ui.period), sv = SURV.filter(s => s.at >= r.from && s.at < r.to), prev = SURV.filter(s => s.at >= r.pf && s.at < r.pt);
    const sm = summary(sv, prev), qe = queue().slice(0, 12), withMail = qe.filter(x => x.email).length;
    const recent = ALL.filter(o => o.status == 'delivered' && !SURV.some(s => s.orderId == o.id)).slice(-8).reverse();
    return `<div class="card" style="margin-bottom:14px;border-color:var(--ac)"><h3>Conclusiones del periodo</h3><div class="sub">Resumen automático de lo que dicen los clientes y qué hacer. Se actualiza con cada respuesta.</div>${sm.out.map(t => `<div style="padding:7px 0;border-bottom:1px solid var(--line)">• ${t}</div>`).join('')}</div>`
      + (sm.rows.length ? `<div class="card" style="margin-bottom:14px"><h3>Por producto</h3><div class="sub">Solo productos con 3 o más respuestas. El detalle de la carne se pregunta únicamente a quien califica 4 ★ o menos.</div><table class="t"><thead><tr><th>Producto</th><th>Respuestas</th><th>Calificación</th><th>Lo que más dicen de la carne</th></tr></thead><tbody>${sm.rows.slice().reverse().map(o => { const fl = Object.entries(o.flags).sort((a, b) => b[1] - a[1]).slice(0, 2).map(([k, v]) => `<span class="chip ${v >= 2 ? 'warn' : ''}">${LAB[k]} · ${v}</span>`).join(' '); return `<tr><td><b>${esc(o.p.name)}</b></td><td>${o.n}</td><td>${(o.sum / o.n).toFixed(1)} ★</td><td>${fl || '<span class="mut">sin observaciones</span>'}</td></tr>` }).join('')}</tbody></table></div>` : '')
      + v0() + waiters(r)
      + `<div class="grid g2" style="margin-top:14px"><div class="card"><h3>Enlace y QR por pedido</h3><div class="sub">La encuesta solo abre con el enlace de un pedido real y se responde una sola vez. Entrégalo en el local (impreso o en pantalla).</div>${recent.map(o => `<div style="display:flex;gap:8px;align-items:center;padding:8px 0;border-bottom:1px solid var(--line)"><span style="flex:1"><b>#${shortId(o.id)}</b> ${esc(o.customer.name)}</span><button class="btn sm sec" data-act="svQr" data-id="${esc(o.id)}">QR / enlace</button></div>`).join('') || '<div class="empty">Cuando entregues pedidos aparecerán aquí.</div>'}</div>
      <div class="card"><h3>Envío por correo (diferido)</h3><div class="sub">La encuesta se envía unas horas después de entregar el pedido, solo si el cliente dejó su correo. Compras online y al por mayor siempre lo tienen.</div>
      <div class="note" style="margin-bottom:10px">⏳ <b>Envío real pendiente:</b> falta conectar un servicio de correo. Mientras tanto no se envía nada a los clientes; esta lista muestra lo que se enviaría y cuándo.</div>
      <div class="bar" style="margin-bottom:8px"><span class="mut sm">Esperar</span><select data-chg="svDelay" style="width:auto">${[3, 4, 5].map(h => `<option value="${h}" ${cfg().delayH == h ? 'selected' : ''}>${h} horas</option>`).join('')}</select><span class="mut sm">después de entregar · ${withMail} de ${qe.length} con correo</span></div>
      ${qe.map(x => `<div style="display:flex;gap:8px;align-items:center;padding:7px 0;border-bottom:1px solid var(--line)"><span style="flex:1"><b>#${shortId(x.o.id)}</b> ${esc(x.o.customer.name)}<div class="mut sm">${x.email ? esc(x.email) : 'sin correo: no se envía, entrega el QR en el local'}</div></div></span>${x.email ? `<span class="chip ${x.sendAt <= Date.now() ? 'warn' : 'info'}">${x.sendAt <= Date.now() ? 'Lista · falta servicio de correo' : 'Programada ' + fdate(x.sendAt, { hour: '2-digit', minute: '2-digit' })}</span>` : '<span class="chip">Sin correo</span>'}</div>`).join('') || '<div class="empty">Sin pedidos entregados recientes sin responder.</div>'}</div></div>`;
  };
  ACT.svQr = d => { const o = orderById(d.id), u = link(o); ui.ov = { t: 'info', title: 'Encuesta · pedido #' + shortId(o.id), html: `<div style="background:#fff;border-radius:12px;padding:10px;width:240px;margin:6px auto">${qrSvg(u, 6)}</div><p class="mut sm" style="text-align:center">Pídele al cliente que escanee con la cámara del celular. Sirve una sola vez.</p><input readonly value="${esc(u)}" onclick="this.select()" aria-label="Enlace"><div style="margin-top:8px"><button class="btn sec sm" data-act="svPrint" data-id="${esc(o.id)}">Imprimir</button></div>` }; renderOverlay() };
  ACT.svPrint = d => { const o = orderById(d.id), w = open('', '_blank', 'width=380,height=520'); if (!w) return; w.document.write(`<body style="font:15px system-ui;text-align:center;padding:16px"><h2>BBQ Smoke House</h2><div style="width:260px;margin:auto">${qrSvg(link(o), 6)}</div><p><b>¿Cómo estuvo tu pedido?</b><br>Escanea y cuéntanos en 20 segundos.</p><small>Pedido #${esc(shortId(o.id))}</small></body>`); w.document.close(); w.print() };
  document.addEventListener('change', e => { const t = e.target; if (t.dataset && t.dataset.chg == 'svDelay') { cfg().delayH = +t.value; save(); render(true) } });
})();
