/* Reportes de ventas y promociones programadas · BBQ Smoke House
 * Se carga después del script principal del panel (admin/index.html) y comparte su ámbito:
 * usa S, ALL (pedidos), MENU (carta), V (vistas), ACT (acciones), ROLES, TABS, ui, render(), load(), form(), toast(), COP, NUM, kpi, chips, area, bars, donut, hbars…
 * Promociones: lista en MENU.promos (ver ../promos.js); se guardan con BBQOrders.savePromos (demo: navegador; Supabase: settings.promos, solo admin). */
'use strict';
(function () {
  const P = window.BBQPromos;
  const CH = { online: 'Online (web y WhatsApp)', mesa: 'En mesa (QR)', local: 'Local (caja)' };
  const CHS = { online: 'Online', mesa: 'En mesa', local: 'Local' };
  const channelOf = o => o.fulfillment && o.fulfillment.type == 'dinein' ? 'mesa' : o.source == 'manual' ? 'local' : 'online';
  const R = { get period() { return ui.rp || '30' }, get ch() { return ui.rc || 'todos' }, get metric() { return ui.rm || 'ventas' } };
  const money = n => COP(n);

  ROLES.owner.tabs.splice(ROLES.owner.tabs.indexOf('finanzas'), 0, 'reportes');
  ROLES.contador.tabs.unshift('reportes');
  ROLES.owner.tabs.splice(ROLES.owner.tabs.indexOf('stock'), 0, 'promos');
  TABS.reportes = ['Reportes de ventas', 'chart', 'Negocio'];
  TABS.promos = ['Promociones', 'star', 'Administración'];

  /* ---------- datos ---------- */
  function sel() {
    const r = periodRange(R.period), prod = {}, cat = {};
    MENU.products.forEach(p => { prod[p.id] = p; });
    MENU.categories.forEach(c => { cat[c.id] = c.name; });
    const inRange = ALL.filter(o => valid(o) && o.ts >= r.from && o.ts < r.to && (R.ch == 'todos' || channelOf(o) == R.ch));
    const prev = ALL.filter(o => valid(o) && o.ts >= r.pf && o.ts < r.pt && (R.ch == 'todos' || channelOf(o) == R.ch));
    return { r, cur: inRange, prev, prod, cat };
  }
  function topProducts(cur, prod) {
    const m = {};
    cur.forEach(o => o.items.forEach(i => {
      const p = prod[i.productId], k = i.productId || i.name, e = m[k] || (m[k] = { id: k, name: p ? p.name : i.name.replace(/ \(.*\)/, ''), emoji: p && p.emoji || '', qty: 0, sales: 0, unit: i.unit || '' });
      e.qty += +i.qty || 0; e.sales += +i.lineTotal || 0;
    }));
    return Object.values(m);
  }

  /* ---------- vista: reportes ---------- */
  V.reportes = function () {
    const { r, cur, prev, prod, cat } = sel();
    const rev = sum(cur, o => o.totals.total), prv = sum(prev, o => o.totals.total), n = cur.length;
    const disc = sum(cur, o => o.totals.discount || 0), withPromo = cur.filter(o => (o.totals.discount || 0) > 0).length;
    // horas pico
    const H = Array.from({ length: 24 }, () => ({ n: 0, v: 0 }));
    cur.forEach(o => { const h = hourOf(o.ts); H[h].n++; H[h].v += o.totals.total; });
    const hs = H.map((x, h) => Object.assign({ h }, x)).filter(x => x.h >= 10 && x.h < 23), peak = hs.slice().sort((a, b) => b.n - a.n)[0];
    const hmax = Math.max(1, ...hs.map(x => x.n));
    const heat = Array.from({ length: 7 }, () => Array(13).fill(0)); cur.forEach(o => { const h = hourOf(o.ts); if (h >= 10 && h < 23) heat[dowOf(o.ts)][h - 10]++; });
    const hm = Math.max(1, ...heat.flat());
    const dow = Array(7).fill(0).map(() => ({ n: 0, v: 0 })); cur.forEach(o => { const d = dow[dowOf(o.ts)]; d.n++; d.v += o.totals.total; });
    const bestDay = [1, 2, 3, 4, 5, 6, 0].map(d => ({ d, v: dow[d].v, n: dow[d].n })).sort((a, b) => b.v - a.v)[0];
    // productos
    const tp = topProducts(cur, prod), key = R.metric == 'ventas' ? 'sales' : 'qty';
    const top = tp.slice().sort((a, b) => b[key] - a[key]), best = top.slice(0, 10), worst = top.filter(x => x[key] > 0).slice(-5).reverse();
    const nunca = MENU.products.filter(p => p.available !== false && !tp.some(x => x.id == p.id)).slice(0, 6);
    // canal
    const byCh = {}; Object.keys(CHS).forEach(k => byCh[k] = { n: 0, v: 0 });
    const chAll = ALL.filter(o => valid(o) && o.ts >= r.from && o.ts < r.to); chAll.forEach(o => { const c = byCh[channelOf(o)]; c.n++; c.v += o.totals.total });
    const sub = { delivery: { n: 0, v: 0 }, pickup: { n: 0, v: 0 }, dinein: { n: 0, v: 0 } };
    cur.forEach(o => { const s = sub[o.fulfillment.type]; if (s) { s.n++; s.v += o.totals.total } });
    // categorías
    const bc = {}; cur.forEach(o => o.items.forEach(i => { const p = prod[i.productId], k = cat[p && p.category] || 'Otros'; bc[k] = (bc[k] || 0) + (+i.lineTotal || 0) }));
    // carnes mayor/detal
    const meat = { mayor: { n: 0, q: 0, v: 0 }, detal: { n: 0, q: 0, v: 0 } };
    cur.forEach(o => o.items.forEach(i => { if (i.tier && meat[i.tier]) { const m = meat[i.tier]; m.n++; m.q += +i.qty || 0; m.v += +i.lineTotal || 0 } }));
    const hasMeat = meat.mayor.n + meat.detal.n > 0;
    const days = []; const nd = r.n == 1 ? 1 : r.n;
    for (let i = 0; i < nd; i++) { const f = r.from + i * DAY; days.push({ x: r.n <= 1 ? 'Hoy' : fdate(f + 12 * 36e5, { day: 'numeric', month: 'short' }), y: sum(rng(cur, f, f + DAY), o => o.totals.total) }) }
    const dlt = delta(rev, prv);
    const chTotal = sum(Object.values(byCh), x => x.v) || 1;

    return `<div class="bar">${chips([['hoy', 'Hoy'], ['7', '7 días'], ['30', '30 días'], ['90', '90 días']], R.period, 'rp')}<span class="sp"></span>${chips([['todos', 'Todos los canales'], ['online', 'Online'], ['mesa', 'En mesa'], ['local', 'Local']], R.ch, 'rc')}<button class="btn sec" data-act="repCsv">Exportar CSV</button></div>
    ${S.showDemo ? '<p class="mut sm" style="margin:-4px 0 12px">Incluye datos de ejemplo (se ocultan en Configuración). Los canales «En mesa» y «Local» y las ventas de carnes al vacío aparecen cuando entran pedidos reales de ese tipo.</p>' : ''}
    <div class="grid g4">${kpi('Ventas', money(rev), dlt)}${kpi('Pedidos', NUM(n), delta(n, prev.length))}${kpi('Ticket promedio', money(n ? rev / n : 0), delta(n ? rev / n : 0, prev.length ? prv / prev.length : 0))}
    ${kpi('Hora pico', peak && peak.n ? peak.h + ':00 – ' + (peak.h + 1) + ':00' : '—', `<span class="dl fl">${peak && peak.n ? peak.n + ' pedidos · ' + money(peak.v) : 'sin ventas en el período'}</span>`)}</div>
    <div class="grid g4" style="margin-top:14px">${kpi('Mejor día', bestDay && bestDay.v ? DIAS[bestDay.d] : '—', `<span class="dl fl">${bestDay && bestDay.v ? money(bestDay.v) + ' · ' + bestDay.n + ' pedidos' : ''}</span>`)}${kpi('Descuentos dados', money(disc), `<span class="dl fl">${withPromo} pedido(s) con promoción</span>`)}
    ${kpi('Producto estrella', top[0] ? esc(top[0].name) : '—', `<span class="dl fl">${top[0] ? NUM(top[0].qty) + ' vendidos · ' + money(top[0].sales) : ''}</span>`)}${kpi('Ventas con promo', n ? Math.round(withPromo / n * 100) + '%' : '—', '<span class="dl fl">de los pedidos del período</span>')}</div>
    <div class="grid g2" style="margin-top:14px"><div class="card"><h3>Horas pico</h3><div class="sub">Pedidos por hora del día · la hora más fuerte resaltada</div>
      <div style="display:flex;align-items:flex-end;gap:5px;height:150px;margin-top:8px">${hs.map(x => `<div style="flex:1;display:flex;flex-direction:column;justify-content:flex-end;align-items:center;height:100%" title="${x.h}:00 · ${x.n} pedidos · ${money(x.v)}"><span class="mut" style="font-size:10px">${x.n || ''}</span><i style="display:block;width:100%;border-radius:4px 4px 0 0;min-height:2px;height:${Math.max(1, x.n / hmax * 118)}px;background:${peak && x.h == peak.h && x.n ? 'var(--ac)' : 'var(--ac2)'};opacity:${peak && x.h == peak.h ? 1 : .7}"></i></div>`).join('')}</div>
      <div style="display:flex;gap:5px">${hs.map(x => `<span class="mut" style="flex:1;text-align:center;font-size:10px">${x.h}h</span>`).join('')}</div></div>
    <div class="card"><h3>Mapa de calor semanal</h3><div class="sub">Día y hora · más claro = más pedidos</div><div class="heat" style="grid-template-columns:34px repeat(13,1fr)"><div></div>${Array.from({ length: 13 }, (_, i) => `<div>${10 + i}</div>`).join('')}${[1, 2, 3, 4, 5, 6, 0].map(d => `<div style="justify-content:start">${DIAS[d]}</div>` + heat[d].map(v => `<div title="${DIAS[d]} · ${v} pedidos" style="background:rgba(240,166,58,${.07 + v / hm * .93});color:${v / hm > .5 ? '#1a0f07' : 'var(--mut)'}">${v || ''}</div>`).join('')).join('')}</div></div></div>
    <div class="grid g2" style="margin-top:14px"><div class="card"><h3>Ventas por día</h3><div class="sub">Ingresos de pedidos no cancelados</div>${area(days, { label: 'Ventas por día' })}</div>
    <div class="card"><h3>Por canal</h3><div class="sub">Todos los canales del período, sin el filtro de arriba</div>
      <table class="t"><thead><tr><th>Canal</th><th style="text-align:right">Pedidos</th><th style="text-align:right">Ventas</th><th style="text-align:right">Ticket</th><th style="text-align:right">%</th></tr></thead><tbody>${Object.keys(CHS).map(k => { const c = byCh[k]; return `<tr><td>${CH[k]}</td><td style="text-align:right">${NUM(c.n)}</td><td style="text-align:right">${money(c.v)}</td><td style="text-align:right">${money(c.n ? c.v / c.n : 0)}</td><td style="text-align:right">${Math.round(c.v / chTotal * 100)}%</td></tr>` }).join('')}</tbody></table>
      <p class="mut sm" style="margin-top:10px">Del filtro actual: domicilio ${sub.delivery.n} · recoger ${sub.pickup.n} · en mesa ${sub.dinein.n}.</p></div></div>
    <div class="grid g2" style="margin-top:14px"><div class="card"><div class="bar" style="margin:0 0 6px"><h3 style="margin:0">Más vendidos</h3><span class="sp"></span>${chips([['ventas', 'Por pesos'], ['unidades', 'Por unidades']], R.metric, 'rm')}</div><div class="sub">Top 10 del período</div>${hbars(best.map(x => ({ l: (x.emoji ? x.emoji + ' ' : '') + x.name, v: x[key] })), R.metric == 'ventas' ? money : NUM)}</div>
    <div class="card"><h3>Menos vendidos</h3><div class="sub">Candidatos a promoción, combo o salir de la carta</div>${hbars(worst.map(x => ({ l: x.name, v: x[key] })), R.metric == 'ventas' ? money : NUM)}${nunca.length ? `<p class="mut sm" style="margin-top:10px"><b>Sin ventas en el período:</b> ${esc(nunca.map(p => p.name).join(', '))}</p>` : ''}</div></div>
    <div class="grid g2" style="margin-top:14px"><div class="card"><h3>Ventas por categoría</h3><div class="sub">Participación en pesos</div>${donut(Object.entries(bc).sort((a, b) => b[1] - a[1]).map(([l, v]) => ({ l, v })), { label: 'Ventas por categoría' })}</div>
    <div class="card"><h3>Carnes al vacío · mayor y detal</h3><div class="sub">Se separa solo según la cantidad que compra el cliente</div>${hasMeat ? `<table class="t"><thead><tr><th>Tipo</th><th style="text-align:right">Líneas</th><th style="text-align:right">Cantidad</th><th style="text-align:right">Ventas</th></tr></thead><tbody>${['mayor', 'detal'].map(k => `<tr><td>${k == 'mayor' ? 'Al por mayor' : 'Al detal'}</td><td style="text-align:right">${meat[k].n}</td><td style="text-align:right">${NUM(meat[k].q)}</td><td style="text-align:right">${money(meat[k].v)}</td></tr>`).join('')}</tbody></table>` : '<div class="empty">Aún no hay ventas de carnes al vacío en este período.</div>'}</div></div>`;
  };

  /* ---------- exportar CSV ---------- */
  ACT.repCsv = () => {
    const { cur, prod } = sel(), q = s => '"' + String(s == null ? '' : s).replace(/"/g, '""') + '"';
    const rows = [['pedido', 'fecha', 'hora', 'canal', 'entrega', 'producto', 'tipo_carne', 'cantidad', 'valor_linea', 'descuento_pedido', 'promocion', 'total_pedido', 'pago']];
    cur.forEach(o => o.items.forEach(i => rows.push([o.id, dkey(o.ts), hourOf(o.ts) + ':00', CHS[channelOf(o)], o.fulfillment.type, (prod[i.productId] || {}).name || i.name, i.tier || '', i.qty, i.lineTotal, o.totals.discount || 0, (o.promos || []).map(x => x.name).join(' + '), o.totals.total, o.payment && o.payment.method])));
    download('ventas-bbq-' + dkey(Date.now()) + '.csv', '﻿' + rows.map(r => r.map(q).join(',')).join('\n'), 'text/csv;charset=utf-8');
  };

  /* ---------- promociones ---------- */
  const list = () => (MENU.promos || []).map(P.normalize);
  const catName = id => (MENU.categories.find(c => c.id == id) || { name: id }).name;
  const scopeText = p => p.scope.type == 'all' ? 'toda la carta' : p.scope.type == 'category' ? p.scope.ids.map(catName).join(', ') : p.scope.ids.map(id => (MENU.products.find(x => x.id == id) || { name: id }).name).join(', ');
  function usage(p) {
    const os = ALL.filter(o => valid(o) && (o.promos || []).some(x => x.id == p.id));
    return { n: os.length, v: sum(os, o => (o.promos.find(x => x.id == p.id) || {}).amount || 0), sales: sum(os, o => o.totals.total) };
  }
  function statusOf(p) {
    if (!p.enabled) return ['Pausada', ''];
    if (p.endDate && p.endDate < dkey(Date.now())) return ['Terminada', ''];
    if (p.startDate && p.startDate > dkey(Date.now())) return ['Programada', 'info'];
    return P.isActive(p, new Date()) ? ['Activa ahora', 'ok'] : ['Programada', 'info'];
  }
  function savePromoList(l, msg) {
    return BBQOrders.savePromos(l).then(r => { if (!r || !r.ok) { toast('No se pudo guardar (¿tienes rol de administrador?)'); return false } return load().then(() => { render(); if (msg) toast(msg); return true }) }, e => { toast('No se pudo guardar: ' + (e && e.message || 'error')); return false });
  }
  const TEMPLATES = {
    martes: { name: 'Martes de hamburguesa', kind: 'percent', value: 20, scope: { type: 'category', ids: ['ahumados'] }, days: [2], from: '12:00', to: '21:00', cap: 15000, badge: '🍔 Martes de hamburguesa' },
    happy: { name: 'Hora feliz de la tarde', kind: 'percent', value: 15, scope: { type: 'all', ids: [] }, days: [1, 2, 3, 4], from: '15:00', to: '17:30', cap: 20000 },
    finde: { name: 'Combos de fin de semana', kind: 'percent', value: 10, scope: { type: 'category', ids: ['combos'] }, days: [5, 6, 0], cap: 30000 },
    precio: { name: 'Precio especial del día', kind: 'price', value: 18000, scope: { type: 'product', ids: [] }, days: [], from: '12:00', to: '21:00' }
  };
  V.promos = function () {
    const L = list(), now = Date.now();
    const act = L.filter(p => statusOf(p)[1] == 'ok');
    const totalDisc = sum(L, p => usage(p).v), totalN = sum(L, p => usage(p).n);
    return `<div class="bar"><h2 style="font-size:17px">Promociones y combos programados</h2><span class="sp"></span><button class="btn sec" data-act="promoTpl">Usar una plantilla</button><button class="btn" data-act="promoEdit">+ Nueva promoción</button></div>
    <div class="grid g4">${kpi('Activas ahora', act.length, `<span class="dl fl">${act.map(p => esc(p.name)).join(' · ') || 'ninguna en este momento'}</span>`)}${kpi('Programadas', L.filter(p => statusOf(p)[0] == 'Programada').length, '<span class="dl fl">se activan solas en su día y hora</span>')}${kpi('Pedidos con promo', NUM(totalN), '<span class="dl fl">desde que existen las promociones</span>')}${kpi('Descuento entregado', money(totalDisc), '<span class="dl fl">lo que dejaste de cobrar</span>')}</div>
    <p class="mut sm" style="margin:12px 0">Si hay varias vigentes a la vez, a cada pedido se le aplica <b>solo la que más descuenta</b> (no se suman entre sí). Hora de Bogotá. El sitio, el pedido manual y la mesa por QR las aplican automáticamente; el tope máximo limita el descuento por pedido.</p>
    ${L.length ? `<div class="grid g2">${L.map(p => { const st = statusOf(p), u = usage(p); return `<div class="card"><div style="display:flex;gap:10px;align-items:flex-start"><div style="flex:1"><h3 style="margin:0">${esc(p.name)}</h3><div class="sub">${esc(P.offerText(p, money))} · ${esc(scopeText(p))}</div></div><span class="chip ${st[1]}">${st[0]}</span></div>
      <div class="mut sm" style="margin:8px 0">📅 ${esc(P.daysText(p))} · 🕒 ${esc(P.hoursText(p))}${p.startDate || p.endDate ? ' · ' + esc((p.startDate || '…') + ' → ' + (p.endDate || '…')) : ''}<br>${p.channels.length ? '🛒 ' + esc(p.channels.map(c => CHS[c]).join(', ')) : '🛒 Todos los canales'}${p.cap ? ' · tope ' + money(p.cap) + ' por pedido' : ' · sin tope'}${p.minSubtotal ? ' · compra mínima ' + money(p.minSubtotal) : ''}</div>
      <div class="mut sm">${u.n ? `<b>${u.n}</b> pedidos · descontó <b>${money(u.v)}</b> · ventas ${money(u.sales)}` : 'Aún sin usos'}</div>
      <div style="display:flex;gap:8px;margin-top:12px;flex-wrap:wrap"><button class="btn sm sec" data-act="promoToggle" data-id="${esc(p.id)}">${p.enabled ? 'Pausar' : 'Activar'}</button><button class="btn sm sec" data-act="promoEdit" data-id="${esc(p.id)}">Editar</button><button class="btn sm sec" data-act="promoDup" data-id="${esc(p.id)}">Duplicar</button><button class="btn sm dng" data-act="promoDel" data-id="${esc(p.id)}">Eliminar</button></div></div>` }).join('')}</div>`
      : '<div class="card"><div class="empty">Aún no hay promociones. Crea una desde cero o usa una plantilla como «Martes de hamburguesa».</div></div>'}`;
  };
  ACT.promoTpl = () => { ui.ov = { t: 'info', title: 'Plantillas de promoción', html: `<p class="mut sm">Elige una y ajústala: todo se puede cambiar.</p>${Object.entries(TEMPLATES).map(([k, t]) => `<div class="li" style="display:flex;gap:10px;align-items:center;padding:8px 0;border-bottom:1px solid var(--line)"><div style="flex:1"><b>${esc(t.name)}</b><div class="mut sm">${esc(P.offerText(t, money))} · ${esc(P.daysText(t))} · ${esc(P.hoursText(t))}</div></div><button class="btn sm" data-act="promoNew" data-k="${k}">Usar</button></div>`).join('')}` }; renderOverlay() };
  ACT.promoNew = d => ACT.promoEdit({ tpl: d.k });
  ACT.promoToggle = d => { const l = list(), p = l.find(x => x.id == d.id); p.enabled = !p.enabled; savePromoList(l, p.enabled ? 'Promoción activada' : 'Promoción pausada') };
  ACT.promoDup = d => { const l = list(), p = l.find(x => x.id == d.id); l.push(Object.assign({}, JSON.parse(JSON.stringify(p)), { id: 'promo-' + Date.now().toString(36), name: p.name + ' (copia)', enabled: false })); savePromoList(l, 'Copia creada (pausada)') };
  ACT.promoDel = d => { const p = list().find(x => x.id == d.id); if (confirm('¿Eliminar «' + p.name + '»? Los pedidos ya hechos conservan su descuento.')) savePromoList(list().filter(x => x.id != d.id), 'Promoción eliminada') };

  /* editor */
  ACT.promoEdit = d => {
    const ex = d.id && list().find(x => x.id == d.id);
    const p = ex ? JSON.parse(JSON.stringify(ex)) : P.normalize(Object.assign({ name: '', kind: 'percent', value: 10, scope: { type: 'all', ids: [] }, days: [], enabled: true }, d.tpl ? TEMPLATES[d.tpl] : {}));
    ui.pe = p; peOv();
  };
  function peOv() {
    const p = ui.pe, cats = MENU.categories, prods = MENU.products;
    const chk = (name, val, on, label) => `<label style="display:inline-flex;gap:6px;align-items:center;margin:3px 10px 3px 0;color:var(--tx)"><input type="checkbox" style="width:auto" data-pe="${name}" value="${esc(val)}" ${on ? 'checked' : ''}>${label}</label>`;
    ui.ov = { t: 'info', title: ui.pe.id && list().some(x => x.id == p.id) ? 'Editar promoción' : 'Nueva promoción', html: `
    <label for="pe-n">Nombre (lo ve el cliente en el sitio)</label><input id="pe-n" data-pe="name" value="${esc(p.name)}" placeholder="Ej. Martes de hamburguesa">
    <label for="pe-k">Tipo de oferta</label><select id="pe-k" data-pe="kind">${Object.entries(P.KINDS).map(([k, l]) => `<option value="${k}" ${p.kind == k ? 'selected' : ''}>${l}</option>`).join('')}</select>
    <label for="pe-v">${p.kind == 'percent' ? 'Porcentaje de descuento (%)' : p.kind == 'price' ? 'Precio especial por unidad (COP)' : 'Descuento fijo (COP)'}</label><input id="pe-v" data-pe="value" type="number" min="0" value="${p.value}">
    <label for="pe-s">¿A qué aplica?</label><select id="pe-s" data-pe="scope" data-rerender="1"><option value="all" ${p.scope.type == 'all' ? 'selected' : ''}>Toda la carta</option><option value="category" ${p.scope.type == 'category' ? 'selected' : ''}>Categorías</option><option value="product" ${p.scope.type == 'product' ? 'selected' : ''}>Productos específicos</option></select>
    ${p.scope.type == 'category' ? `<div style="margin:6px 0">${cats.map(c => chk('sid', c.id, p.scope.ids.includes(c.id), esc(c.name))).join('')}</div>` : ''}
    ${p.scope.type == 'product' ? `<div style="margin:6px 0;max-height:150px;overflow:auto">${prods.map(x => chk('sid', x.id, p.scope.ids.includes(x.id), esc(x.name))).join('')}</div>` : ''}
    <label>Días de la semana <span class="mut sm">(ninguno = todos)</span></label><div>${[1, 2, 3, 4, 5, 6, 0].map(i => chk('day', i, p.days.includes(i), P.DIAS3[i])).join('')}</div>
    <div style="display:flex;gap:10px"><div style="flex:1"><label for="pe-f">Desde la hora</label><input id="pe-f" data-pe="from" type="time" value="${esc(p.from)}"></div><div style="flex:1"><label for="pe-t">Hasta la hora</label><input id="pe-t" data-pe="to" type="time" value="${esc(p.to)}"></div></div>
    <div class="mut sm">Deja las horas vacías para todo el día.</div>
    <div style="display:flex;gap:10px"><div style="flex:1"><label for="pe-sd">Empieza (opcional)</label><input id="pe-sd" data-pe="startDate" type="date" value="${esc(p.startDate)}"></div><div style="flex:1"><label for="pe-ed">Termina (opcional)</label><input id="pe-ed" data-pe="endDate" type="date" value="${esc(p.endDate)}"></div></div>
    <label>Canales <span class="mut sm">(ninguno = todos)</span></label><div>${Object.keys(CHS).map(c => chk('ch', c, p.channels.includes(c), CH[c])).join('')}</div>
    <div style="display:flex;gap:10px"><div style="flex:1"><label for="pe-c">Tope máximo de descuento por pedido (COP)</label><input id="pe-c" data-pe="cap" type="number" min="0" value="${p.cap || ''}" placeholder="Sin tope"></div><div style="flex:1"><label for="pe-m">Compra mínima (COP)</label><input id="pe-m" data-pe="minSubtotal" type="number" min="0" value="${p.minSubtotal || ''}" placeholder="Ninguna"></div></div>
    <label style="display:flex;gap:8px;align-items:center;color:var(--tx);margin-top:12px"><input type="checkbox" style="width:auto" data-pe="enabled" ${p.enabled ? 'checked' : ''}> Activa (si la pausas no se aplica aunque sea su día)</label>
    <p class="er" id="pe-err" role="alert" style="color:var(--bad);min-height:18px"></p>
    <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:8px"><button class="btn sec" data-act="close">Cancelar</button><button class="btn" data-act="promoSave">Guardar promoción</button></div>` };
    renderOverlay();
  }
  function peRead() {
    const p = ui.pe, $$ = s => [...document.querySelectorAll(s)], v = k => { const e = document.querySelector('[data-pe="' + k + '"]:not([type=checkbox])'); return e ? e.value : '' };
    p.name = v('name'); p.kind = v('kind'); p.value = +v('value') || 0; p.from = v('from'); p.to = v('to'); p.startDate = v('startDate'); p.endDate = v('endDate'); p.cap = +v('cap') || 0; p.minSubtotal = +v('minSubtotal') || 0;
    const sc = document.querySelector('[data-pe="scope"]'); if (sc) p.scope = { type: sc.value, ids: p.scope.type == sc.value ? $$('[data-pe="sid"]:checked').map(e => e.value) : [] };
    p.days = $$('[data-pe="day"]:checked').map(e => +e.value); p.channels = $$('[data-pe="ch"]:checked').map(e => e.value); p.enabled = !!(document.querySelector('[data-pe="enabled"]') || {}).checked;
  }
  document.addEventListener('change', e => { const t = e.target; if (t.dataset && t.dataset.pe && (t.dataset.pe == 'scope' || t.dataset.pe == 'kind') && ui.pe) { const old = ui.pe.scope.type; peRead(); if (t.dataset.pe == 'scope' && old != ui.pe.scope.type) ui.pe.scope.ids = []; peOv() } });
  ACT.promoSave = () => {
    peRead(); const p = P.normalize(ui.pe), err = document.getElementById('pe-err'), bad = m => { if (err) err.textContent = m; return false };
    if (p.name.trim().length < 3) return bad('Ponle un nombre a la promoción');
    if (!(p.value > 0)) return bad('Escribe el valor del descuento o del precio especial');
    if (p.kind == 'percent' && p.value > 90) return bad('El porcentaje máximo es 90%');
    if (p.scope.type != 'all' && !p.scope.ids.length) return bad('Elige al menos una categoría o producto');
    if ((p.from && !p.to) || (!p.from && p.to)) return bad('Completa la hora de inicio y la de fin, o deja ambas vacías');
    if (p.startDate && p.endDate && p.endDate < p.startDate) return bad('La fecha final es anterior a la inicial');
    const l = list(), i = l.findIndex(x => x.id == p.id); if (i >= 0) l[i] = p; else l.push(p);
    savePromoList(l, 'Promoción guardada').then(ok => { if (ok) { ui.pe = null; closeOv() } });
  };
  /* el panel usa data-act para clicks; el pie del editor reutiliza close/promoSave */
  window.BBQReportes = { channelOf, sel };
  if (user && MENU) { const h = location.hash.slice(1); if (can(h)) ui.tab = h; render(); } // la sesión pudo iniciarse antes de que existieran estas pestañas
})();
