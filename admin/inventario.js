/* Inventario, mermas y costeo por receta · BBQ Smoke House
 * Se carga después del script principal del panel (admin/index.html) y comparte su ámbito:
 * usa S (estado), ALL (pedidos), MENU (carta), V (vistas), ACT (acciones), form(), toast(), etc.
 * Datos en S.inv (se guarda con save() junto al resto del CRM).
 * Recetas: S.inv.recipes[productId] = {lines:[{item,qty}], other:COP, sizes:{sizeId:factor}}
 * Los ingredientes del editor de productos (product.ingredients) se usan solo como sugerencia de receta. */
'use strict';
(function () {
  const U = { g: 'g', ml: 'ml', und: 'und' };
  const REASONS = ['Vencido o dañado', 'Pasado de cocción / quemado', 'Se cayó o se contaminó', 'Sobrante de producción', 'Devolución de cliente', 'Diferencia de conteo', 'Otro'];
  const SEED = [ // id, nombre, unidad, costo por unidad (COP, estimado), lead días, paquete de compra, proveedor, consumo-buffer días (demo)
    ['costilla', 'Costilla de cerdo', 'g', 22, 2, 1000, 'Frigorífico local', 6],
    ['paleta', 'Paleta de cerdo (pulled)', 'g', 17, 2, 1000, 'Frigorífico local', 2.2],
    ['res', 'Carne de res (hamburguesa)', 'g', 28, 2, 1000, 'Frigorífico local', 5],
    ['brisket', 'Pecho de res (brisket)', 'g', 32, 3, 1000, 'Frigorífico local', 4],
    ['pollo', 'Pollo', 'g', 11, 2, 1000, 'Frigorífico local', 5],
    ['chorizo', 'Chorizo artesanal', 'und', 3200, 2, 10, 'Producción propia', 4],
    ['pan', 'Pan brioche', 'und', 1100, 1, 12, 'Panadería', 2.5],
    ['arepa', 'Arepa', 'und', 700, 1, 20, 'Panadería', 5],
    ['cheddar', 'Queso cheddar', 'g', 30, 3, 500, 'Distribuidor lácteos', 6],
    ['tocineta', 'Tocineta', 'g', 38, 3, 500, 'Distribuidor lácteos', 6],
    ['papa', 'Papa criolla', 'g', 4, 1, 1000, 'Plaza de mercado', 3],
    ['repollo', 'Repollo y zanahoria', 'g', 2.5, 1, 1000, 'Plaza de mercado', 4],
    ['mayo', 'Mayonesa', 'g', 8, 5, 1000, 'Distribuidor abarrotes', 9],
    ['bbq', 'Salsa BBQ', 'ml', 12, 5, 1000, 'Producción propia', 7],
    ['rub', 'Rub de la casa', 'g', 14, 5, 500, 'Producción propia', 9],
    ['encurtido', 'Pepinillos y encurtidos', 'g', 11, 5, 500, 'Distribuidor abarrotes', 10],
    ['cebolla', 'Cebolla crispy', 'g', 15, 5, 500, 'Distribuidor abarrotes', 10],
    ['chimi', 'Chimichurri', 'ml', 10, 3, 500, 'Producción propia', 6],
    ['mazorca', 'Mazorca', 'und', 1800, 2, 12, 'Plaza de mercado', 4],
    ['mantequilla', 'Mantequilla', 'g', 14, 5, 500, 'Distribuidor lácteos', 9],
    ['limon', 'Limón', 'g', 4, 2, 1000, 'Plaza de mercado', 3],
    ['panela', 'Panela', 'g', 5, 4, 1000, 'Plaza de mercado', 8],
    ['gaseosa', 'Gaseosa', 'und', 2300, 3, 24, 'Distribuidor bebidas', 5],
    ['agua', 'Agua', 'und', 1600, 3, 24, 'Distribuidor bebidas', 6],
    ['cerveza', 'Cerveza', 'und', 3200, 3, 24, 'Distribuidor bebidas', 6]];
  const REC = { // receta base (primer tamaño) por producto: [[ingrediente, cantidad]...], otros costos (empaque), factores de tamaño
    burger: [[['res', 200], ['pan', 1], ['cheddar', 20], ['bbq', 25], ['encurtido', 15]], 600, { doble: 1.85 }],
    chorizo: [[['chorizo', 1], ['arepa', 1], ['chimi', 20]], 500],
    pulled: [[['paleta', 180], ['pan', 1], ['repollo', 60], ['mayo', 15], ['bbq', 25], ['rub', 10]], 600],
    ribs: [[['costilla', 450], ['rub', 15], ['bbq', 30]], 700, { completa: 2 }],
    brisket: [[['brisket', 200], ['pan', 1], ['encurtido', 30], ['rub', 10]], 600],
    pollo: [[['pollo', 300], ['rub', 12], ['bbq', 25]], 600],
    perro: [[['chorizo', 1], ['pan', 1], ['cebolla', 15]], 500],
    tabla: [[['costilla', 300], ['paleta', 150], ['chorizo', 1], ['papa', 150], ['bbq', 40]], 900],
    papas: [[['papa', 200]], 300], coleslaw: [[['repollo', 100], ['mayo', 20]], 300],
    mazorca: [[['mazorca', 1], ['mantequilla', 10], ['cheddar', 20]], 300],
    gaseosa: [[['gaseosa', 1]], 0], limonada: [[['limon', 80], ['panela', 40]], 300], agua: [[['agua', 1]], 0], cerveza: [[['cerveza', 1]], 0],
    'extra-queso': [[['cheddar', 30]], 0], 'extra-tocineta': [[['tocineta', 25]], 0], 'extra-salsa': [[['bbq', 30]], 0]
  };
  const DAYMS = 864e5;
  const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9 ]+/g, ' ').trim();
  const fmtQ = (q, u) => { q = Math.round((q || 0) * 10) / 10; return u === 'g' && Math.abs(q) >= 1000 ? (q / 1000).toLocaleString('es-CO', { maximumFractionDigits: 2 }) + ' kg' : u === 'ml' && Math.abs(q) >= 1000 ? (q / 1000).toLocaleString('es-CO', { maximumFractionDigits: 2 }) + ' l' : NUM(q) + ' ' + u; };
  const inv = () => S.inv;

  /* ---------- Supabase ----------
   * Con transporte supabase el inventario vive en la base (existencias reales descontadas por el servidor al crear cada pedido).
   * S.inv es solo un espejo en memoria: BBQInvLoad() lo rellena y cada cambio se envía con BBQOrders.inv*(). Modo demo: sin cambios (localStorage). */
  const SBI = () => typeof SB !== 'undefined' && SB;
  function sbPush(fn) { // envía el cambio al servidor y recarga el espejo; si falla, avisa y vuelve a lo que hay en la base
    if (!SBI()) return;
    Promise.resolve().then(fn).then(() => window.BBQInvLoad()).then(render).catch(e => { toast('No se pudo guardar en la base: ' + e.message); window.BBQInvLoad().then(render).catch(() => { }) });
  }
  window.BBQInvLoad = async function () {
    if (!SBI()) return;
    const d = await BBQOrders.invLoad(), old = S.inv || {};
    S.inv = { v: 1, sb: true, items: d.items, moves: d.moves, recipes: d.recipes, enabled: d.enabled, target: old.target || 0.35, cover: old.cover || 7, demo: false };
  };

  /* ---------- estado ---------- */
  function ensure() {
    if (SBI()) { if (!S.inv || !S.inv.sb) S.inv = { v: 1, sb: true, items: [], moves: [], recipes: {}, enabled: false, target: 0.35, cover: 7, demo: false }; return; }
    if (S.inv && S.inv.v === 1) return;
    S.inv = { v: 1, items: SEED.map(r => ({ id: r[0], name: r[1], unit: r[2], cost: r[3], lead: r[4], pack: r[5], supplier: r[6], min: 0, base: 0, baseAt: Date.now() })), moves: [], recipes: {}, target: 0.35, cover: 7, demo: false };
    seedRecipes(); save();
    if (S.showDemo) seedDemo();
  }
  function seedRecipes() {
    Object.entries(REC).forEach(([pid, r]) => { if (!MENU.products.some(p => p.id == pid)) return; S.inv.recipes[pid] = { lines: r[0].map(l => ({ item: l[0], qty: l[1] })), other: r[1], sizes: r[2] || {} }; });
  }
  function seedDemo() {
    const I = inv(), start = sod(Date.now()) - 10 * DAYMS, rnd = mulberry32(4242);
    I.items.forEach(it => { it.baseAt = start; it.base = 0; });
    I.moves = []; I.demo = true;
    const cons = consumption(start, Date.now() + DAYMS), fc = forecast();
    I.items.forEach((it, k) => {
      const buf = SEED.find(r => r[0] == it.id)[7], c = cons[it.id] || 0, f = fc[it.id] || 0;
      const buy = Math.round(c * 0.35 / it.pack) * it.pack;
      if (buy > 0) I.moves.push({ id: 'm-d' + k, at: start + 5 * DAYMS + 10 * 36e5, item: it.id, type: 'compra', qty: buy, total: Math.round(buy * it.cost * (0.97 + rnd() * .08)), note: 'Compra de ejemplo', demo: true });
      if (rnd() < .75) I.moves.push({ id: 'm-w' + k, at: start + (2 + Math.floor(rnd() * 7)) * DAYMS + 15 * 36e5, item: it.id, type: 'merma', qty: Math.max(1, Math.round((f || 1) * (0.1 + rnd() * .35))), reason: REASONS[Math.floor(rnd() * 5)], note: '', demo: true });
      const dm = I.moves.filter(m => m.item == it.id).reduce((s, m) => s + (m.type == 'compra' ? m.qty : -m.qty), 0);
      it.base = Math.max(0, Math.round(c - dm + buf * f));
    });
    save();
  }

  /* ---------- cálculos ---------- */
  const prod = id => MENU.products.find(p => p.id == id);
  const itm = id => inv().items.find(i => i.id == id);
  function recipeCost(pid, sizeId, seen) {
    const I = inv(), r = I.recipes[pid], p = prod(pid); seen = seen || {};
    if (seen[pid]) return { cost: 0, ok: false }; seen[pid] = 1;
    if (p && p.includes && p.includes.length && !r) { // combo: suma de sus componentes
      let c = 0, ok = true; p.includes.forEach(x => { const s = recipeCost(x.productId, null, Object.assign({}, seen)); c += s.cost * (x.qty || 1); if (!s.ok) ok = false }); return { cost: c, ok };
    }
    if (!r || !r.lines.length) return { cost: 0, ok: false };
    const f = sizeId && r.sizes && r.sizes[sizeId] ? r.sizes[sizeId] : 1;
    let c = 0, ok = true; r.lines.forEach(l => { const it = itm(l.item); if (!it) ok = false; else c += it.cost * l.qty * f });
    return { cost: c + (+r.other || 0) * (f > 1 ? 1 : 1), ok };
  }
  function recipeUse(pid, sizeId, qty, out, seen) { // ingredientes que consume vender qty de un producto
    const I = inv(), r = I.recipes[pid], p = prod(pid); seen = seen || {};
    if (seen[pid]) return; seen = Object.assign({}, seen, { [pid]: 1 });
    if (p && p.includes && p.includes.length && !r) { p.includes.forEach(x => recipeUse(x.productId, null, qty * (x.qty || 1), out, seen)); return }
    if (!r) return;
    const f = sizeId && r.sizes && r.sizes[sizeId] ? r.sizes[sizeId] : 1;
    r.lines.forEach(l => out[l.item] = (out[l.item] || 0) + l.qty * f * qty);
  }
  function consumption(from, to) { // ingredientes consumidos por pedidos válidos entre from y to
    const out = {}; ALL.forEach(o => { if (o.ts < from || o.ts >= to || o.status == 'cancelled') return; o.items.forEach(i => recipeUse(i.productId, i.sizeId, i.qty || 1, out)) }); return out;
  }
  function forecast() { // consumo diario esperado: mezcla de los últimos 7 y 14 días (se adapta a la demanda)
    const now = Date.now(), e = sod(now) + DAYMS, c7 = consumption(e - 7 * DAYMS, e), c14 = consumption(e - 14 * DAYMS, e), o = {};
    inv().items.forEach(it => { const a = (c7[it.id] || 0) / 7, b = (c14[it.id] || 0) / 14; o[it.id] = a * .6 + b * .4 }); return o;
  }
  function stockNow() {
    const I = inv(), o = {}, now = Date.now();
    if (SBI()) { I.items.forEach(it => o[it.id] = it.stock); return o; } // la base ya descontó cada pedido
    I.items.forEach(it => { const c = consumption(it.baseAt, now + DAYMS)[it.id] || 0; o[it.id] = it.base + I.moves.filter(m => m.item == it.id && m.at >= it.baseAt).reduce((s, m) => s + (m.type == 'compra' ? m.qty : m.type == 'merma' ? -m.qty : m.qty), 0) - c });
    return o;
  }
  // un solo recorrido de pedidos por ingrediente sería más rápido; son pocas filas, así que se prefiere la claridad
  function status() {
    const I = inv(), st = stockNow(), fc = forecast(), rows = I.items.map(it => {
      const s = Math.max(0, st[it.id]), f = fc[it.id] || 0, days = f > 0.0001 ? s / f : Infinity, autoMin = f * (it.lead + 2), eff = Math.max(+it.min || 0, autoMin);
      const need = f * (it.lead + I.cover) - s, buy = need > 0 ? Math.ceil(need / it.pack) * it.pack : 0;
      const lvl = s <= 0 && f > 0 ? 'out' : days <= it.lead ? 'crit' : (s <= eff && f > 0) || (it.min && s <= it.min) ? 'low' : 'ok';
      return { it, s, raw: st[it.id], f, days, eff, buy, lvl, value: s * it.cost };
    });
    return rows;
  }
  const LV = { out: ['Agotado', 'bad'], crit: ['Comprar ya', 'bad'], low: ['Bajo', 'warn'], ok: ['Bien', 'ok'] };
  const when = d => d === Infinity ? 'sin consumo' : d < 1 ? 'menos de 1 día' : d < 2 ? '1 día' : Math.floor(d) + ' días';

  /* ---------- integración con el panorama ---------- */
  const alerts0 = alerts;
  alerts = function () {
    const a = alerts0(); try {
      ensure(); const rows = status().filter(r => r.lvl != 'ok'), crit = rows.filter(r => r.lvl == 'crit' || r.lvl == 'out');
      if (crit.length) a.unshift({ t: 'bad', i: '🥩', m: `<b>${crit.length}</b> insumo(s) para comprar ya: ${esc(crit.slice(0, 3).map(r => r.it.name).join(', '))}`, go: 'inventario' });
      else if (rows.length) a.push({ t: 'warn', i: '🥩', m: `<b>${rows.length}</b> insumo(s) con existencias bajas: ${esc(rows.slice(0, 3).map(r => r.it.name).join(', '))}`, go: 'inventario' });
    } catch (e) { }
    return a;
  };

  /* ---------- pestaña ---------- */
  ROLES.owner.tabs.splice(ROLES.owner.tabs.indexOf('stock'), 0, 'inventario');
  ROLES.cocina.tabs.push('inventario');
  TABS.inventario = ['Inventario y costos', 'box', 'Operación'];
  ui.inv = 'existencias';
  const SUBS = [['existencias', 'Existencias'], ['compras', 'Qué comprar'], ['mermas', 'Mermas'], ['recetas', 'Recetas y márgenes']];
  const money = COP;

  V.inventario = function () {
    ensure(); const own = user.role == 'owner';
    const sub = ui.inv, rows = status();
    const head = `<div class="bar">${chips(SUBS, sub, 'inv')}<span class="sp"></span>${own ? `<button class="btn sec sm" data-act="invItem">+ Insumo</button>` : ''}<button class="btn sm" data-act="invMove" data-t="merma">Registrar merma</button></div>`;
    const demoNote = inv().demo ? `<div class="note" style="margin-bottom:14px">Datos de ejemplo: existencias, compras y mermas inventadas. Cuando quieras empezar con lo real, usa <b>Empezar inventario real</b> al final de esta página.</div>` : '';
    return head + demoNote + (sub == 'compras' ? vCompras(rows) : sub == 'mermas' ? vMermas() : sub == 'recetas' ? vRecetas(own) : vExist(rows, own));
  };

  function vExist(rows, own) {
    const q = (ui.iq || '').toLowerCase(), low = rows.filter(r => r.lvl != 'ok').length, val = sum(rows, r => r.value);
    const mer = mermaSum(30);
    return `<div class="grid g4">${kpi('Valor del inventario', money(val), '<span class="dl fl">a costo de compra</span>')}${kpi('Por reponer', low, `<span class="dl ${low ? 'dn' : 'up'}">${low ? 'revisa «Qué comprar»' : 'todo en nivel'}</span>`)}${kpi('Mermas (30 días)', money(mer.total), `<span class="dl fl">${mer.pct.toFixed(1)} % de lo comprado</span>`)}${kpi('Insumos', rows.length, '<span class="dl fl">con alerta automática</span>')}</div>
    <div class="card" style="margin-top:14px"><div class="bar" style="margin-bottom:6px"><div><h3>Existencias</h3><div class="sub">El mínimo se ajusta solo según lo que vendes: te avisa cuando lo que queda alcanza para menos días de lo que tarda en llegar la compra.</div></div><span class="sp"></span>${search('iq', 'Buscar insumo', ui.iq || '')}</div>
    <div style="overflow:auto"><table class="t"><thead><tr><th>Insumo</th><th>Hay</th><th>Alcanza para</th><th>Consumo diario</th><th>Estado</th><th></th></tr></thead><tbody>${rows.filter(r => !q || r.it.name.toLowerCase().includes(q)).sort((a, b) => ['out', 'crit', 'low', 'ok'].indexOf(a.lvl) - ['out', 'crit', 'low', 'ok'].indexOf(b.lvl) || a.days - b.days).map(r => `<tr><td><b>${esc(r.it.name)}</b><div class="mut sm">${esc(r.it.supplier || '')} · llega en ${r.it.lead} d</div></td><td>${fmtQ(r.s, r.it.unit)}</td><td>${when(r.days)}</td><td class="mut">${r.f ? fmtQ(r.f, r.it.unit) : '—'}</td><td><span class="chip ${LV[r.lvl][1]}">${LV[r.lvl][0]}</span></td><td style="text-align:right;white-space:nowrap"><button class="btn sm" data-act="invMove" data-t="compra" data-id="${r.it.id}">Compra</button> <button class="btn sm sec" data-act="invMove" data-t="merma" data-id="${r.it.id}">Merma</button> <button class="btn sm sec" data-act="invCount" data-id="${r.it.id}">Contar</button>${own ? ` <button class="btn sm sec" data-act="invItem" data-id="${r.it.id}">Editar</button>` : ''}</td></tr>`).join('')}</tbody></table></div></div>
    <p class="note" style="margin-top:14px">Las existencias bajan solas con cada pedido (según la receta de cada plato) y suben con las compras. «Contar» fija lo que hay realmente: la diferencia contra lo esperado se registra como merma por diferencia de conteo.</p>
    ${own && !SBI() ? `<p style="margin-top:14px"><button class="btn dng sm" data-act="invClear">Empezar inventario real (borra existencias y movimientos de ejemplo)</button>${inv().demo ? '' : ` <button class="btn sec sm" data-act="invDemoBtn">Cargar datos de ejemplo</button>`}</p>` : ''}`;
  }

  function vCompras(rows) {
    const need = rows.filter(r => r.buy > 0 && r.lvl != 'ok' || r.buy > 0 && r.days <= r.it.lead + 3), by = {};
    need.forEach(r => (by[r.it.supplier || 'Sin proveedor'] = by[r.it.supplier || 'Sin proveedor'] || []).push(r));
    const tot = sum(need, r => r.buy * r.it.cost);
    const msg = sup => `Hola, necesito para BBQ Smoke House:\n` + by[sup].map(r => `• ${r.it.name}: ${fmtQ(r.buy, r.it.unit)}`).join('\n') + `\nGracias.`;
    return `<div class="bar"><div class="note" style="flex:1">Sugerencia calculada con tu ritmo real de ventas: cubre <b>${inv().cover} días</b> más lo que tarda en llegar cada compra. <button class="btn sec sm" data-act="invCover">Cambiar días de cobertura</button></div></div>
    ${need.length ? `<div class="grid g4">${kpi('Inversión estimada', money(tot), `<span class="dl fl">${need.length} insumos · ${Object.keys(by).length} proveedores</span>`)}</div>` : ''}
    ${Object.keys(by).map(sup => `<div class="card" style="margin-top:14px"><div class="bar" style="margin-bottom:6px"><div><h3>${esc(sup)}</h3><div class="sub">${money(sum(by[sup], r => r.buy * r.it.cost))} aprox.</div></div><span class="sp"></span><a class="btn sm" style="text-decoration:none" target="_blank" rel="noopener" href="https://wa.me/?text=${encodeURIComponent(msg(sup))}">Enviar lista por WhatsApp</a></div>
    <table class="t"><thead><tr><th>Insumo</th><th>Hay</th><th>Alcanza</th><th>Comprar</th><th>Costo aprox.</th><th></th></tr></thead><tbody>${by[sup].map(r => `<tr><td><b>${esc(r.it.name)}</b></td><td>${fmtQ(r.s, r.it.unit)}</td><td><span class="chip ${LV[r.lvl][1]}">${when(r.days)}</span></td><td><b>${fmtQ(r.buy, r.it.unit)}</b></td><td>${money(r.buy * r.it.cost)}</td><td style="text-align:right"><button class="btn sm" data-act="invMove" data-t="compra" data-id="${r.it.id}" data-q="${r.buy}">Registrar compra</button></td></tr>`).join('')}</tbody></table></div>`).join('') || '<div class="card empty" style="margin-top:14px">Todo en nivel: con tu ritmo de ventas no hace falta comprar nada por ahora. 👌</div>'}
    <p style="margin-top:14px"><button class="btn sec sm" data-act="invCsv">Descargar lista (CSV)</button></p>`;
  }

  function mermaSum(days) {
    const I = inv(), from = Date.now() - days * DAYMS, ms = I.moves.filter(m => m.type == 'merma' && m.at >= from), bought = I.moves.filter(m => m.type == 'compra' && m.at >= from);
    const total = sum(ms, m => m.qty * (itm(m.item) || { cost: 0 }).cost), buyV = sum(bought, m => m.total || 0);
    return { ms, total, pct: buyV ? total / buyV * 100 : 0, buyV };
  }
  function vMermas() {
    const m = mermaSum(30), by = {}, byI = {};
    m.ms.forEach(x => { const c = x.qty * (itm(x.item) || { cost: 0 }).cost; by[x.reason || 'Otro'] = (by[x.reason || 'Otro'] || 0) + c; const n = (itm(x.item) || { name: x.item }).name; byI[n] = (byI[n] || 0) + c });
    const top = Object.entries(byI).sort((a, b) => b[1] - a[1])[0];
    const list = inv().moves.filter(x => x.type == 'merma').sort((a, b) => b.at - a.at).slice(0, 40);
    return `<div class="grid g4">${kpi('Mermas (30 días)', money(m.total), `<span class="dl ${m.pct > 5 ? 'dn' : 'fl'}">${m.pct.toFixed(1)} % de lo comprado${m.pct > 5 ? ' · alto' : ''}</span>`)}${kpi('Registros', m.ms.length, '<span class="dl fl">últimos 30 días</span>')}${kpi('Insumo que más se pierde', top ? esc(top[0]) : '—', top ? `<span class="dl dn">${money(top[1])}</span>` : '')}</div>
    <div class="grid g2" style="margin-top:14px"><div class="card"><h3>Por qué se pierde</h3><div class="sub">Valor perdido por motivo (30 días)</div>${hbars(Object.entries(by).sort((a, b) => b[1] - a[1]).map(([l, v]) => ({ l, v })), money) || '<div class="empty">Sin mermas registradas</div>'}</div>
    <div class="card"><h3>Por insumo</h3><div class="sub">Valor perdido (30 días)</div>${hbars(Object.entries(byI).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([l, v]) => ({ l, v })), money) || '<div class="empty">Sin mermas registradas</div>'}</div></div>
    <div class="card" style="margin-top:14px"><div class="bar" style="margin-bottom:6px"><div><h3>Registro de mermas</h3><div class="sub">Lo que se pierde por vencimiento, cocción, caídas o sobrantes</div></div><span class="sp"></span><button class="btn sm" data-act="invMove" data-t="merma">+ Registrar merma</button></div>
    <table class="t"><thead><tr><th>Fecha</th><th>Insumo</th><th>Cantidad</th><th>Motivo</th><th>Valor</th></tr></thead><tbody>${list.map(x => { const it = itm(x.item) || { name: x.item, unit: 'und', cost: 0 }; return `<tr><td>${fdate(x.at)}</td><td>${esc(it.name)}</td><td>${fmtQ(x.qty, it.unit)}</td><td>${esc(x.reason || '')}${x.note ? `<div class="mut sm">${esc(x.note)}</div>` : ''}</td><td>${money(x.qty * it.cost)}</td></tr>` }).join('') || '<tr><td colspan="5" class="empty">Aún no hay mermas registradas.</td></tr>'}</tbody></table></div>`;
  }

  function marginRows() {
    const out = []; MENU.products.forEach(p => {
      const sz = p.sizes && p.sizes.length ? p.sizes : [null];
      sz.forEach(s => { const c = recipeCost(p.id, s && s.id), price = s ? s.price : p.price; out.push({ p, s, price, cost: c.cost, ok: c.ok, fc: price ? c.cost / price : 0 }) });
    });
    return out;
  }
  function vRecetas(own) {
    const T = inv().target, rows = marginRows(), done = rows.filter(r => r.ok), avg = done.length ? sum(done, r => r.price - r.cost) / done.length : 0;
    const noR = rows.filter(r => !r.ok).length, bad = done.filter(r => r.fc > T).length;
    const q = (ui.rq || '').toLowerCase();
    const days = ui.mp || 30, sold = {}; rng(ALL, Date.now() - days * DAYMS, Date.now()).filter(valid).forEach(o => o.items.forEach(i => sold[i.productId] = (sold[i.productId] || 0) + (i.qty || 1)));
    const prof = done.filter(r => !r.s || r.s === r.p.sizes[0]).map(r => ({ l: r.p.name, v: (r.price - r.cost) * (sold[r.p.id] || 0) })).sort((a, b) => b.v - a.v).slice(0, 6);
    return `<div class="grid g4">${kpi('Margen promedio por plato', money(avg), `<span class="dl fl">${done.length} platos con receta</span>`)}${kpi('Costo meta', Math.round(T * 100) + ' %', '<span class="dl fl">costo de insumos ÷ precio</span>')}${kpi('Sobre la meta', bad, `<span class="dl ${bad ? 'dn' : 'up'}">${bad ? 'revisa precio o receta' : 'todo dentro de la meta'}</span>`)}${kpi('Sin receta', noR, `<span class="dl ${noR ? 'dn' : 'up'}">${noR ? 'no se puede costear' : 'completo'}</span>`)}</div>
    <div class="grid g3" style="margin-top:14px"><div class="card"><div class="bar" style="margin-bottom:6px"><div><h3>Costo y margen por plato</h3><div class="sub">Costo de la receta con precios de insumos actuales (última compra). El costo de empaque y gas se suma en «otros costos».</div></div><span class="sp"></span>${search('rq', 'Buscar plato', ui.rq || '')}${own ? '<button class="btn sec sm" data-act="invTarget">Meta de costo</button>' : ''}</div>
    <div style="overflow:auto"><table class="t"><thead><tr><th>Plato</th><th>Precio</th><th>Costo</th><th>Margen</th><th>Costo / precio</th><th></th></tr></thead><tbody>${rows.filter(r => !q || r.p.name.toLowerCase().includes(q)).map(r => { const m = r.price - r.cost, cls = !r.ok ? '' : r.fc > T + .1 ? 'bad' : r.fc > T ? 'warn' : 'ok'; return `<tr><td><b>${esc(r.p.name)}</b>${r.s ? ` <span class="mut sm">${esc(r.s.label)}</span>` : ''}</td><td>${money(r.price)}</td><td>${r.ok ? money(r.cost) : '<span class="mut">sin receta</span>'}</td><td>${r.ok ? `<b>${money(m)}</b>` : '—'}</td><td>${r.ok ? `<span class="chip ${cls}">${(r.fc * 100).toFixed(0)} %</span>` : ''}</td><td style="text-align:right">${own && !(r.p.includes && r.p.includes.length && !inv().recipes[r.p.id]) ? (!r.s || r.s === r.p.sizes[0] ? `<button class="btn sm sec" data-act="invRecipe" data-id="${r.p.id}">${r.ok ? 'Receta' : 'Crear receta'}</button>` : '') : ''}${r.ok && r.fc > T ? ` <span class="mut sm" title="Precio para llegar a la meta">→ ${money(Math.ceil(r.cost / T / 500) * 500)}</span>` : ''}</td></tr>` }).join('')}</tbody></table></div></div>
    <div class="card"><h3>Qué deja más ganancia</h3><div class="sub">Margen × unidades vendidas (${days} días)</div>${hbars(prof.filter(x => x.v > 0), money) || '<div class="empty">Crea recetas para ver esto</div>'}<p class="note" style="margin-top:12px">Los combos se costean solos sumando sus componentes. Si cambias el precio de un insumo (al registrar una compra), el costo de todos los platos se actualiza.</p></div></div>`;
  }

  /* ---------- acciones ---------- */
  const num = v => +String(v).replace(',', '.');
  const itemOpts = () => inv().items.map(i => [i.id, i.name + ' (' + i.unit + ')']);
  ACT.invMove = d => {
    const t = d.t, it = d.id && itm(d.id); const f = [{ k: 'i', l: 'Insumo', type: 'select', o: itemOpts(), v: d.id }, { k: 'q', l: 'Cantidad' + (it ? ' (' + it.unit + ')' : ''), type: 'number', v: d.q || '' }];
    if (t == 'compra') f.push({ k: 'c', l: 'Valor total pagado (COP)', type: 'number' }); else f.push({ k: 'r', l: 'Motivo', type: 'select', o: REASONS.map(r => [r, r]) });
    f.push({ k: 'n', l: 'Nota (opcional)' });
    form(t == 'compra' ? 'Registrar compra' : 'Registrar merma', f, v => {
      const q = num(v.q), item = itm(v.i); if (!(q > 0)) { $('#ferr').textContent = 'Escribe una cantidad'; return false }
      if (t == 'compra') { const c = num(v.c); if (!(c > 0)) { $('#ferr').textContent = 'Escribe cuánto pagaste'; return false } item.cost = c / q; inv().moves.push({ id: 'm' + Date.now(), at: Date.now(), item: item.id, type: 'compra', qty: q, total: c, note: v.n, by: user.name }); if (Array.isArray(S.expenses)) S.expenses.push({ id: 'e' + Date.now(), date: dkey(Date.now()), cat: 'Insumos', desc: 'Compra: ' + item.name + ' (' + fmtQ(q, item.unit) + ')', amount: c }) }
      else inv().moves.push({ id: 'm' + Date.now(), at: Date.now(), item: item.id, type: 'merma', qty: q, reason: v.r, note: v.n, by: user.name });
      save(); sbPush(() => BBQOrders.invMove(inv().moves[inv().moves.length - 1])); closeOv(); render(); toast(t == 'compra' ? 'Compra registrada · costo actualizado' : 'Merma registrada'); return 1
    }, t == 'compra' ? 'Guardar compra' : 'Guardar merma', t == 'compra' ? 'El costo por unidad del insumo se actualiza con esta compra.' : '');
  };
  ACT.invCount = d => {
    const it = itm(d.id), cur = status().find(r => r.it.id == d.id).raw;
    form('Contar ' + it.name, [{ k: 'q', l: 'Cuánto hay realmente (' + it.unit + ')', type: 'number' }], v => {
      const q = num(v.q); if (!(q >= 0) || v.q === '') { $('#ferr').textContent = 'Escribe la cantidad contada'; return false }
      const diff = cur - q; if (diff > 0) inv().moves.push({ id: 'm' + Date.now(), at: Date.now(), item: it.id, type: 'merma', qty: diff, reason: 'Diferencia de conteo', note: 'Esperado ' + fmtQ(cur, it.unit) + ', contado ' + fmtQ(q, it.unit), by: user.name });
      it.base = q; it.baseAt = Date.now() + 1; save();
      sbPush(() => (diff > 0 ? BBQOrders.invMove({ id: 'm' + Date.now(), type: 'merma', item: it.id, qty: diff, reason: 'Diferencia de conteo', note: 'Esperado ' + fmtQ(cur, it.unit) + ', contado ' + fmtQ(q, it.unit) }) : Promise.resolve()).then(() => BBQOrders.invMove({ id: 'c' + Date.now(), type: 'conteo', item: it.id, qty: q, note: 'Conteo manual' })));
      closeOv(); render(); toast('Conteo guardado'); return 1
    }, 'Guardar conteo', 'Esperado según ventas y compras: <b>' + fmtQ(cur, it.unit) + '</b>. Si hay menos, la diferencia queda como merma.');
  };
  ACT.invItem = d => {
    const it = d.id && itm(d.id);
    form(it ? 'Editar insumo' : 'Nuevo insumo', [{ k: 'n', l: 'Nombre', v: it ? it.name : '' }, { k: 'u', l: 'Unidad', type: 'select', o: [['g', 'Gramos (g)'], ['ml', 'Mililitros (ml)'], ['und', 'Unidades']], v: it ? it.unit : 'g' }, { k: 'c', l: 'Costo por unidad (COP)', type: 'number', v: it ? it.cost : '' }, { k: 's', l: 'Proveedor', v: it ? it.supplier : '' }, { k: 'l', l: 'Días que tarda en llegar', type: 'number', v: it ? it.lead : 2 }, { k: 'p', l: 'Se compra por paquetes de', type: 'number', v: it ? it.pack : 1000 }, { k: 'm', l: 'Mínimo fijo (opcional; el automático lo calcula solo)', type: 'number', v: it ? it.min : 0 }], v => {
      if (!v.n.trim() || !(num(v.c) >= 0)) { $('#ferr').textContent = 'Nombre y costo son obligatorios'; return false }
      const o = it || { id: slug(v.n) + '-' + Date.now().toString(36), base: 0, baseAt: Date.now() }; Object.assign(o, { name: v.n.trim(), unit: v.u, cost: num(v.c), supplier: v.s.trim(), lead: Math.max(0, +v.l || 0), pack: Math.max(1, +v.p || 1), min: +v.m || 0 });
      if (!it) inv().items.push(o); save(); sbPush(() => BBQOrders.invSaveItems([{ id: o.id, name: o.name, unit: o.unit, cost: o.cost, lead: o.lead, pack: o.pack, supplier: o.supplier, min: o.min }])); closeOv(); render(); return 1
    }, 'Guardar');
    if (it) ui.ov.del = () => { if (confirm('¿Eliminar este insumo? Las recetas que lo usan quedarán incompletas.')) { inv().items = inv().items.filter(x => x.id != it.id); save(); sbPush(() => BBQOrders.invDeleteItem(it.id)); closeOv(); render() } };
  };
  ACT.invCover = () => form('Días de cobertura', [{ k: 'd', l: 'Cuántos días de venta quieres cubrir con cada compra', type: 'number', v: inv().cover }], v => { if (!(+v.d >= 1)) return false; inv().cover = Math.min(30, +v.d); save(); closeOv(); render(); return 1 }, 'Guardar');
  ACT.invTarget = () => form('Meta de costo', [{ k: 'p', l: 'Costo de insumos como % del precio (ej. 35)', type: 'number', v: Math.round(inv().target * 100) }], v => { if (!(+v.p >= 10 && +v.p <= 80)) { $('#ferr').textContent = 'Entre 10 y 80'; return false } inv().target = +v.p / 100; save(); closeOv(); render(); return 1 }, 'Guardar', 'En restaurantes de ahumados suele estar entre 30 % y 40 %. Los platos por encima de la meta salen en amarillo o rojo.');
  ACT.invClear = () => { if (confirm('¿Empezar el inventario real? Se borran las existencias y movimientos actuales (las recetas y proveedores se conservan).')) { const I = inv(); I.moves = []; I.demo = false; I.items.forEach(i => { i.base = 0; i.baseAt = Date.now() }); save(); render(); toast('Inventario en cero: registra tu primer conteo con «Contar»') } };
  ACT.invDemoBtn = () => { seedDemo(); render() };
  ACT.invCsv = () => { const r = status().filter(x => x.buy > 0); download('compras-sugeridas-bbq.csv', 'Proveedor,Insumo,Hay,Comprar,Unidad,Costo aprox\n' + r.map(x => [x.it.supplier, x.it.name, Math.round(x.s), x.buy, x.it.unit, Math.round(x.buy * x.it.cost)].map(c => '"' + String(c).replace(/"/g, '""') + '"').join(',')).join('\n'), 'text/csv') };

  /* editor de receta (usa el panel «info» con su propio botón de guardar) */
  ACT.invRecipe = d => {
    const p = prod(d.id), I = inv(), r = I.recipes[d.id] || { lines: [], other: 0, sizes: {} };
    let lines = r.lines.map(l => ({ item: l.item, qty: l.qty }));
    if (!lines.length && p.ingredients) { // sugerencia desde los ingredientes del producto
      (p.ingredients || []).forEach(g => { const nm = norm(typeof g == 'string' ? g : g.name); const it = I.items.find(x => { const a = norm(x.name); return nm && (a.includes(nm) || nm.includes(a) || a.split(' ').some(w => w.length > 3 && nm.includes(w))) }); if (it && !lines.some(l => l.item == it.id)) lines.push({ item: it.id, qty: 0 }) });
    }
    ui.rec = { id: d.id, lines, other: r.other || 0, sizes: Object.assign({}, r.sizes), extras: JSON.parse(JSON.stringify(r.extras || {})) }; recOv();
  };
  function recOv() {
    const R = ui.rec, p = prod(R.id), sizes = (p.sizes || []).slice(1);
    const c = R.lines.reduce((s, l) => s + (itm(l.item) ? itm(l.item).cost * (+l.qty || 0) : 0), 0) + (+R.other || 0);
    ui.ov = { t: 'info', title: 'Receta · ' + p.name, html: `<p class="mut sm">Cantidades para <b>una</b> porción${p.sizes && p.sizes.length ? ' del tamaño «' + esc(p.sizes[0].label) + '»' : ''}. Costo actual: <b>${money(c)}</b>${p.price ? ' · precio ' + money(p.sizes && p.sizes.length ? p.sizes[0].price : p.price) : ''}.</p>
    ${p.ingredients && p.ingredients.length ? `<p class="mut sm">Ingredientes del producto: ${esc(p.ingredients.map(g => typeof g == 'string' ? g : g.name).join(', '))}</p>` : ''}
    ${R.lines.map((l, i) => `<div style="display:flex;gap:8px;margin:6px 0"><select data-rl="${i}" data-k="item" style="flex:1">${inv().items.map(x => `<option value="${x.id}" ${x.id == l.item ? 'selected' : ''}>${esc(x.name)} (${x.unit})</option>`).join('')}</select><input data-rl="${i}" data-k="qty" type="number" step="any" value="${l.qty}" style="width:90px" aria-label="Cantidad"><button class="btn sm dng" data-act="recDel" data-i="${i}" aria-label="Quitar">✕</button></div>`).join('')}
    <p><button class="btn sec sm" data-act="recAdd">+ Ingrediente</button></p>
    <label for="rc-o">Otros costos por porción (empaque, gas, leña)</label><input id="rc-o" data-ro type="number" value="${R.other}">
    ${sizes.map(s => `<label>Tamaño «${esc(s.label)}»: veces la receta base</label><input data-rs="${s.id}" type="number" step="any" value="${R.sizes[s.id] || ''}" placeholder="Ej. 2 = el doble">`).join('')}
    ${(p.extras || []).length ? `<h4 style="margin:14px 0 4px">Adicionales de este plato</h4><p class="mut sm">Qué insumo gasta cada adicional (por unidad). Sin insumo, el adicional no se controla. Si el insumo se agota, el adicional deja de ofrecerse en el sitio.</p>${p.extras.map(x => { const l = (R.extras[x.id] || [])[0] || { item: '', qty: '' }; return `<div style="display:flex;gap:8px;margin:6px 0;align-items:center"><span style="flex:1">${esc(x.name)}</span><select data-rx="${esc(x.id)}" data-k="item" style="flex:1"><option value="">Sin control</option>${inv().items.map(i => `<option value="${i.id}" ${i.id == l.item ? 'selected' : ''}>${esc(i.name)} (${i.unit})</option>`).join('')}</select><input data-rx="${esc(x.id)}" data-k="qty" type="number" step="any" value="${l.qty}" style="width:90px" aria-label="Cantidad de ${esc(x.name)}"></div>` }).join('')}` : ''}
    <div style="display:flex;gap:8px;justify-content:flex-end;margin-top:14px"><button class="btn sec" data-act="close">Cancelar</button><button class="btn" data-act="recSave">Guardar receta</button></div>` };
    renderOverlay();
  }
  function recRead() { const R = ui.rec; if (!R) return; document.querySelectorAll('[data-rl]').forEach(e => R.lines[+e.dataset.rl][e.dataset.k] = e.dataset.k == 'qty' ? (e.value === '' ? 0 : num(e.value)) : e.value); const o = document.querySelector('[data-ro]'); if (o) R.other = +o.value || 0; document.querySelectorAll('[data-rs]').forEach(e => { if (+e.value > 0) R.sizes[e.dataset.rs] = +e.value; else delete R.sizes[e.dataset.rs] });
    const xs = {}; document.querySelectorAll('[data-rx]').forEach(e => { const o = xs[e.dataset.rx] = xs[e.dataset.rx] || {}; o[e.dataset.k] = e.value }); R.extras = {};
    Object.keys(xs).forEach(id => { const q = num(xs[id].qty); if (xs[id].item && q > 0) R.extras[id] = [{ item: xs[id].item, qty: q }] }) }
  ACT.recAdd = () => { recRead(); ui.rec.lines.push({ item: inv().items[0].id, qty: 0 }); recOv() };
  ACT.recDel = d => { recRead(); ui.rec.lines.splice(+d.i, 1); recOv() };
  ACT.recSave = () => { recRead(); const R = ui.rec; const lines = R.lines.filter(l => l.qty > 0); if (!lines.length) { toast('Agrega al menos un ingrediente con cantidad'); return } inv().recipes[R.id] = { lines, other: R.other, sizes: R.sizes, extras: R.extras || {} }; save(); sbPush(() => BBQOrders.invSaveRecipe(R.id, inv().recipes[R.id])); ui.rec = null; closeOv(); render(); toast('Receta guardada') };
  /* ---------- control de stock en la carta (solo Supabase) ---------- */
  const V0 = V.inventario;
  V.inventario = function () {
    ensure(); if (!SBI()) return V0();
    const I = inv(), own = user.role == 'owner', noRec = MENU.products.filter(p => !(I.recipes[p.id] && I.recipes[p.id].lines.length) && !(p.includes && p.includes.length) && !p.ignoreStock).length;
    const box = `<div class="card" style="margin-bottom:14px"><div class="bar" style="margin-bottom:6px"><div><h3>Stock ligado a la carta · ${I.enabled ? '<span class="chip ok">Activado</span>' : '<span class="chip warn">Apagado</span>'}</h3>
      <div class="sub">${I.enabled ? 'El sitio oculta lo que no se puede preparar con las existencias que hay (platos, tamaños, adicionales y combos) y no deja pedirlo.' : 'Mientras esté apagado, el sitio no cambia y nada se rechaza, pero las existencias ya se van descontando con cada pedido. Haz tu primer conteo de insumos y luego actívalo.'}</div></div><span class="sp"></span>
      ${own ? `<button class="btn ${I.enabled ? 'sec' : ''} sm" data-act="invStockToggle">${I.enabled ? 'Apagar' : 'Activar control de stock'}</button>` : ''}</div>
      <p class="note" style="margin:6px 0 0">Reglas: un plato sin receta no se controla; en el editor del plato puedes elegir «Ignorar stock» para que siempre se venda. Un combo gasta lo de cada una de sus piezas. ${noRec ? `Hoy hay <b>${noRec}</b> plato(s) sin receta (no se controlan).` : ''}</p>
      ${!I.items.length && own ? `<p style="margin:10px 0 0"><button class="btn sec sm" data-act="invSeedSB">Cargar insumos y recetas base (todo en 0)</button> <span class="mut sm">Crea la lista de insumos de ejemplo y las recetas; luego cuenta cada insumo con «Contar».</span></p>` : ''}</div>`;
    return box + V0();
  };
  ACT.invStockToggle = () => { const on = !inv().enabled; if (on && !confirm('Se activará el control de stock: lo que no alcance con las existencias contadas dejará de aparecer en el sitio. ¿Ya contaste tus insumos?')) return; sbPush(() => BBQOrders.invSetEnabled(on)); toast(on ? 'Activando…' : 'Apagando…') };
  ACT.invSeedSB = () => {
    const I = inv(), items = SEED.map(r => ({ id: r[0], name: r[1], unit: r[2], cost: r[3], lead: r[4], pack: r[5], supplier: r[6], min: 0 }));
    sbPush(async () => { await BBQOrders.invSaveItems(items); for (const [pid, r] of Object.entries(REC)) { if (MENU.products.some(p => p.id == pid)) await BBQOrders.invSaveRecipe(pid, { lines: r[0].map(l => ({ item: l[0], qty: l[1] })), other: r[1], sizes: r[2] || {}, extras: {} }) } });
    toast('Cargando insumos y recetas…');
  };
  window.BBQInv = { status, marginRows, consumption, forecast, recipeCost };
})();
