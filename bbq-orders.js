/*! BBQ SMOKE HOUSE · cliente de pedidos (UMD: navegador y Node >= 18)
 *  Contrato: ver order-schema.md. Un solo archivo para sitios (B, E), admin y bot.
 *
 *  Uso en un sitio:
 *    <script src="https://cesargonzandres.github.io/bbq-shared/bbq-orders.js"></script>   (o copia local)
 *    const menu = await BBQOrders.loadMenu('menu.json');
 *    const r = await BBQOrders.submitOrder({ source:'web', customer:{name,phone}, fulfillment:{type:'delivery',address:{line,neighborhood,reference}},
 *               items:[{productId:'burger',sizeId:'doble',qty:2}], payment:{method:'cash'} });
 *    r.ok ? r.order.id : r.errors   // errors: [{code,message,field?}]   (programar: fulfillment.scheduledFor = ISO-8601 dentro del horario)
 *
 *  TRANSPORTES (se elige con BBQOrders.configure({transport})):
 *   - 'demo'  : SOLO DEMO. localStorage + BroadcastChannel del mismo origen (todas las páginas de
 *               cesargonzandres.github.io comparten origen). No es seguro ni multi-dispositivo.
 *   - 'supabase' : REAL. Supabase (REST + Auth, sin SDK). configure({transport:'supabase', supabaseUrl, supabaseKey}) con la clave PUBLICABLE.
 *               Los precios los calcula la función create_order en la base de datos; el personal entra con correo y contraseña (signIn).
 *   - 'http'  : REAL. POST/GET/PATCH contra un backend (ver orders-server.js y BACKEND.md). El servidor
 *               vuelve a validar precios; el cliente nunca es de fiar.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.BBQOrders = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  var KEY_ORDERS = 'bbq_orders_v1', KEY_OVR = 'bbq_menu_override_v1', KEY_PROMOS = 'bbq_promos_v1', KEY_DLV = 'bbq_delivery_v1', CHAN = 'bbq-orders', KEY_DSP = 'bbq_dispatch_turn_v1';
  var Promos = (typeof BBQPromos !== 'undefined' && BBQPromos) || (function () { try { return typeof require === 'function' ? require('./promos.js') : null; } catch (e) { return null; } })(); // promociones programadas (promos.js)
  var STATUSES = ['new', 'preparing', 'ready', 'delivered', 'cancelled'];
  // Canales de origen del pedido. 'rappi', 'didi', 'ifood' y 'otro' son PUNTO DE EXTENSIÓN: aún no hay integración
  // (ver docs/cola-despacho.md). Un pedido de plataforma llevaría channel + external:{platform, ref} y entraría a la misma cola.
  var CHANNELS = { web: 'Web', whatsapp: 'WhatsApp', manual: 'Mostrador', rappi: 'Rappi', didi: 'DiDi Food', ifood: 'iFood', otro: 'Otra plataforma' };
  function channelOf(o) { return (o && (o.channel || o.source)) || 'web'; }
  var STATUS_ES = { new: 'Nuevo', preparing: 'En el ahumador', ready: 'Listo', delivered: 'Entregado', cancelled: 'Cancelado' };
  var cfg = { transport: 'demo', endpoint: '', adminToken: '', menuUrl: 'menu.json', supabaseUrl: '', supabaseKey: '' };
  var hasLS = function () { try { return typeof localStorage !== 'undefined' && localStorage; } catch (e) { return false; } };

  function configure(o) { for (var k in o) cfg[k] = o[k]; return cfg; }

  /* ---------- menú ---------- */
  var EDITABLE = ['name', 'description', 'category', 'emoji', 'portion', 'photo', 'featured', 'available', 'ingredients', 'allergens', 'spicy', 'tags', 'includes', 'removable', 'extras', 'kind', 'unit', 'step', 'wholesalePrice', 'wholesaleMin', 'smoked', 'vacuum', 'suggest', 'groups', 'soldOutUntil', 'schedule'];
  /* Disponibilidad temporal (hora de Colombia, UTC-5): agotado hasta una fecha y horario por producto.
     offNow devuelve null si se puede pedir ahora, o un texto con el motivo. Solo el sitio del cliente lo aplica (effective);
     el panel muestra siempre el estado real. */
  function offNow(p, now) {
    now = now || Date.now();
    if (+p.soldOutUntil > now) return 'Agotado hasta mañana';
    var sc = p.schedule; if (!sc || !sc.from || !sc.to) return null;
    var d = new Date(now - 5 * 36e5), day = d.getUTCDay(), m = d.getUTCHours() * 60 + d.getUTCMinutes();
    var mm = function (t) { var a = String(t).split(':'); return (+a[0]) * 60 + (+a[1] || 0); }, f = mm(sc.from), t = mm(sc.to);
    var days = Array.isArray(sc.days) ? sc.days : [];
    var inDay = function (dd) { return !days.length || days.indexOf(dd) >= 0; };
    var ok = f <= t ? (inDay(day) && m >= f && m < t) : ((inDay(day) && m >= f) || (inDay((day + 6) % 7) && m < t));
    return ok ? null : 'Disponible de ' + sc.from + ' a ' + sc.to;
  }
  function effective(menu) { (menu.products || []).forEach(function (p) { var w = offNow(p); if (w && p.available !== false) { p.available = false; p.offNote = w; } }); return menu; }

  function readOvr() { try { return JSON.parse(localStorage.getItem(KEY_OVR) || '{}'); } catch (e) { return {}; } }
  /* Ediciones de la carta hechas desde el panel (solo demo, mismo origen). Cada entrada: parche de campos,
     { deleted:true } para ocultar un producto de menu.json, o { _new:true, ...campos } para un producto nuevo. */
  function applyOverrides(menu) {
    if (cfg.transport !== 'demo' || !hasLS()) return menu;
    var ovr = readOvr(), ids = Object.keys(ovr); if (!ids.length) return menu;
    var seen = {};
    menu.products = menu.products.filter(function (p) { seen[p.id] = 1; return !(ovr[p.id] && ovr[p.id].deleted); });
    ids.forEach(function (id) {
      var o = ovr[id]; if (!o || o.deleted || seen[id] || !o._new) return;
      var p = { id: id, name: id, category: 'ahumados', description: '', price: 0, ingredients: [], allergens: [], portion: '', spicy: 0, photo: null, emoji: '🍖', available: true, featured: false, tags: [] };
      Object.keys(o).forEach(function (k) { if (k !== '_new') p[k] = o[k]; }); menu.products.push(p);
    });
    menu.products.forEach(function (p) {
      var o = ovr[p.id]; if (!o || o._new) { if (o && o._new && p.sizes && p.sizes.length) p.price = p.sizes[0].price; return; }
      EDITABLE.forEach(function (k) { if (o[k] !== undefined) p[k] = o[k]; });
      if (o.sizes !== undefined) { if (o.sizes && o.sizes.length) { p.sizes = o.sizes; p.price = o.sizes[0].price; } else delete p.sizes; }
      if (typeof o.price === 'number') { p.price = o.price; if (p.sizes && p.sizes[0] && o.sizes === undefined) p.sizes[0].price = o.price; }
    });
    var av = menu.products.filter(function (p) { return p.available !== false; }), mn = function (c) { var a = av.filter(function (p) { return p.category === c; }).map(function (p) { return p.price; }); return a.length ? Math.min.apply(null, a) : null; };
    menu.meta = menu.meta || {}; var c1 = mn('combos'), c2 = mn('ahumados');
    if (c1 != null) menu.meta.comboFromPrice = c1; if (c2 != null) menu.meta.fromPrice = c2;
    return menu;
  }
  function loadMenu(url) {
    if (cfg.transport === 'supabase') return sbMenu(url);
    return fetch(url || cfg.menuUrl, { cache: 'no-cache' }).then(function (r) { return r.json(); }).then(applyOverrides).then(applyPromoStore).then(applyDelivery);
  }
  /* Promociones programadas: lista en menu.promos. Supabase: viene de settings.promos (sbMenu la copia). Demo: las del panel en localStorage. */
  function applyPromoStore(menu) {
    if (cfg.transport === 'demo' && hasLS()) { try { var l = JSON.parse(localStorage.getItem(KEY_PROMOS) || 'null'); if (Array.isArray(l)) menu.promos = l; } catch (e) {} }
    if (!Array.isArray(menu.promos)) menu.promos = [];
    return menu;
  }
  function savePromos(list) { // admin: guarda todas las promociones (demo: este navegador; supabase: settings.promos, solo el rol admin)
    list = (list || []).map(function (p) { return Promos ? Promos.normalize(p) : p; });
    if (cfg.transport === 'supabase') return sbToken().then(function (t) { return sbFetch('/rest/v1/settings?on_conflict=key', { method: 'POST', token: t, headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }, body: { key: 'promos', value: list, updated_at: new Date().toISOString() } }); }).then(function () { return { ok: true }; });
    if (!hasLS()) return Promise.resolve({ ok: false }); localStorage.setItem(KEY_PROMOS, JSON.stringify(list)); bc({ t: 'menu' }); return Promise.resolve({ ok: true });
  }
  function getMenuOverrides() { return hasLS() ? readOvr() : {}; }
  function replaceMenuOverride(id, obj) { var ovr = readOvr(); if (obj) ovr[id] = obj; else delete ovr[id]; localStorage.setItem(KEY_OVR, JSON.stringify(ovr)); bc({ t: 'menu' }); }
  function resetMenuOverrides() { localStorage.removeItem(KEY_OVR); bc({ t: 'menu' }); }
  function setMenuOverride(id, patch) { // solo demo (admin)
    var ovr = JSON.parse(localStorage.getItem(KEY_OVR) || '{}'); ovr[id] = Object.assign(ovr[id] || {}, patch);
    localStorage.setItem(KEY_OVR, JSON.stringify(ovr)); bc({ t: 'menu' });
  }


  /* ---------- domicilios: zonas, costo de envío y pedido mínimo (editable en el panel) ----------
     rules.delivery = { enabled, zone (municipio), fee (costo por defecto), zones:[{id,name,fee,minOrder|null,enabled}], etaMinutes }
     rules.minOrder = mínimo general en pesos; rules.minOrders = { delivery, pickup, dinein } (null = usa el general; dinein null = 0)
     Mínimo efectivo: domicilio = zona.minOrder ?? minOrders.delivery ?? minOrder; recoger = minOrders.pickup ?? minOrder; en mesa = minOrders.dinein ?? 0.
     Sin zonas configuradas se comporta como antes (una sola zona: el municipio, con rules.delivery.fee). */
  function dlvZones(rules) {
    var d = rules.delivery || {}, z = (d.zones || []).filter(function (x) { return x && x.id && x.name; });
    if (!z.length) z = [{ id: 'default', name: d.zone || 'La Mesa', fee: +d.fee || 0, minOrder: null, enabled: true, implicit: true }];
    return z.map(function (x) { return { id: String(x.id), name: String(x.name), fee: Math.max(0, Math.round(+x.fee || 0)), minOrder: x.minOrder == null || x.minOrder === '' ? null : Math.max(0, Math.round(+x.minOrder)), enabled: x.enabled !== false, implicit: !!x.implicit }; });
  }
  function dlvInfo(menu) { // { enabled, zones (todas), active (solo las activas) }
    var r = menu.rules || {}, d = r.delivery || {}, all = dlvZones(r);
    return { enabled: d.enabled !== false, zones: all, active: all.filter(function (x) { return x.enabled; }) };
  }
  function minFor(menu, type, zoneId) { // pedido mínimo en pesos para ese tipo de venta (y zona)
    var r = menu.rules || {}, mo = r.minOrders || {}, g = +r.minOrder || 0, pick = function (v) { return v == null || v === '' ? null : +v; };
    if (type === 'dinein') return pick(mo.dinein) == null ? 0 : pick(mo.dinein);
    if (type === 'pickup') return pick(mo.pickup) == null ? g : pick(mo.pickup);
    var z = dlvInfo(menu).zones.filter(function (x) { return x.id === zoneId; })[0];
    if (z && z.minOrder != null) return z.minOrder;
    return pick(mo.delivery) == null ? g : pick(mo.delivery);
  }
  function feeFor(menu, zoneId) { var z = dlvInfo(menu).active.filter(function (x) { return x.id === zoneId; })[0]; return z ? z.fee : null; }
  function readDlv() { try { return JSON.parse(localStorage.getItem(KEY_DLV) || 'null'); } catch (e) { return null; } }
  function applyDelivery(menu) { // demo: aplica lo guardado desde el panel
    var o = cfg.transport === 'demo' && hasLS() && readDlv(); if (!o || !menu.rules) return menu;
    menu.rules.delivery = Object.assign({}, menu.rules.delivery, { enabled: o.enabled !== false, zones: o.zones || [] });
    if (o.minOrder != null) menu.rules.minOrder = o.minOrder; if (o.minOrders) menu.rules.minOrders = o.minOrders;
    return menu;
  }
  function saveDeliveryConfig(c) { // c = { enabled, zones, minOrder, minOrders }; demo → este navegador; supabase → settings.rules
    c = { enabled: c.enabled !== false, zones: c.zones || [], minOrder: Math.max(0, Math.round(+c.minOrder || 0)), minOrders: c.minOrders || {} };
    if (cfg.transport === 'supabase') {
      return sbToken().then(function (t) { return sbFetch('/rest/v1/settings?select=value&key=eq.rules', { token: t }).then(function (r) {
        var v = (r && r[0] && r[0].value) || {}; v.delivery = Object.assign({}, v.delivery, { enabled: c.enabled, zones: c.zones }); v.minOrder = c.minOrder; v.minOrders = c.minOrders;
        return sbFetch('/rest/v1/settings?key=eq.rules', { method: 'PATCH', token: t, headers: { Prefer: 'return=minimal' }, body: { value: v } }); }); }).then(function () { return { ok: true }; });
    }
    localStorage.setItem(KEY_DLV, JSON.stringify(c)); bc({ t: 'menu' }); return Promise.resolve({ ok: true });
  }
  function resetDeliveryConfig() { if (hasLS()) localStorage.removeItem(KEY_DLV); bc({ t: 'menu' }); }

  /* ---------- horario (hora de Colombia, UTC-5 sin horario de verano) ---------- */
  function isOpen(menu, date) {
    var h = menu.business.hours, d = new Date((date || new Date()).getTime() - 5 * 3600e3);
    if (h.days.indexOf(d.getUTCDay()) < 0) return false;
    var m = d.getUTCHours() * 60 + d.getUTCMinutes(), f = function (t) { return +t.slice(0, 2) * 60 + +t.slice(3); };
    return m >= f(h.open) && m < f(h.close);
  }

  /* ---------- validación y precios (la MISMA función corre en el servidor) ---------- */
  function normPhone(p) {
    var d = String(p || '').replace(/\D/g, ''); if (d.length === 12 && d.slice(0, 2) === '57') d = d.slice(2);
    return /^3\d{9}$/.test(d) ? d : null;
  }
  function newId(now) {
    var d = new Date(now.getTime() - 5 * 3600e3), p = function (n) { return String(n).padStart(2, '0'); };
    var r = ''; for (var i = 0; i < 4; i++) r += 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[Math.floor(Math.random() * 32)];
    return 'BBQ-' + String(d.getUTCFullYear()).slice(2) + p(d.getUTCMonth() + 1) + p(d.getUTCDate()) + '-' + r;
  }
  function priceOrder(menu, draft, opts) {
    opts = opts || {}; var now = opts.now || new Date(), errs = [], E = function (code, message, field) { errs.push({ code: code, message: message, field: field }); };
    var byId = {}; menu.products.forEach(function (p) { byId[p.id] = p; });
    var items = [], subtotal = 0;
    (draft.items || []).forEach(function (it, i) {
      var p = byId[it.productId], qty = p && p.kind === 'meat' ? +it.qty : Math.floor(+it.qty);
      if (!p) return E('unknown_product', 'Producto inexistente: ' + it.productId, 'items.' + i);
      if (p.kind !== 'meat' && !(qty >= 1 && qty <= 50)) return E('bad_qty', 'Cantidad inválida para ' + p.name, 'items.' + i);
      var meat = p.kind === 'meat';
      if (meat) { // carnes al vacío: cantidad por peso o unidad, en múltiplos del paso
        var stp = +p.step || (p.unit === 'und' ? 1 : 0.5); qty = Math.round(+it.qty * 1000) / 1000;
        if (!(qty >= stp && qty <= 500) || Math.abs(qty / stp - Math.round(qty / stp)) > 1e-6) return E('bad_qty', 'Cantidad inválida para ' + p.name + ' (múltiplos de ' + stp + ' ' + (p.unit || '') + ')', 'items.' + i);
      }
      var price = p.price, label = p.name, sizeId = null, tier = null;
      if (meat) { tier = p.wholesalePrice > 0 && p.wholesaleMin > 0 && qty >= p.wholesaleMin ? 'mayor' : 'detal'; if (tier === 'mayor') price = p.wholesalePrice; }
      if (p.sizes) {
        var s = p.sizes.filter(function (z) { return z.id === (it.sizeId || p.sizes[0].id); })[0];
        if (!s) return E('bad_size', 'Tamaño inválido para ' + p.name, 'items.' + i);
        price = s.price; sizeId = s.id; if (s !== p.sizes[0]) label += ' · ' + s.label;
      }
      var comp = (p.includes || []).filter(function (c) { return byId[c.productId] && !byId[c.productId].available; });
      if (!p.available || comp.length || offNow(p)) return E('unavailable', p.name + ' está agotado' + (offNow(p) && p.available ? ' por ahora (' + offNow(p).toLowerCase() + ')' : ''), 'items.' + i);
      // personalización: ingredientes que se quitan y extras con precio (los define el admin en el producto)
      var removed = [], extras = [], extrasTotal = 0, bad = false;
      (Array.isArray(it.removed) ? it.removed : []).forEach(function (n) { n = String(n); if ((p.removable || []).indexOf(n) < 0) { bad = true; return E('bad_removed', 'No se puede quitar «' + n + '» de ' + p.name, 'items.' + i); } if (removed.indexOf(n) < 0) removed.push(n); });
      (Array.isArray(it.extras) ? it.extras : []).forEach(function (x) {
        var d = (p.extras || []).filter(function (e) { return e.id === (x && x.id); })[0], n = Math.floor(+(x && x.qty));
        if (!d || !(n >= 1 && n <= (d.max || 5))) { bad = true; return E('bad_extra', 'Adicional inválido para ' + p.name, 'items.' + i); }
        extras.push({ id: d.id, name: d.name, qty: n, unitPrice: d.price }); extrasTotal += d.price * n;
      });
      (p.groups || []).forEach(function (g) {
        if (bad) return;
        var n = extras.filter(function (x) { return (p.extras || []).filter(function (e) { return e.id === x.id && e.g === g.id; }).length; }).length;
        if (n < (g.min || 0) || n > (g.max || 99)) { bad = true; return E('bad_group', 'En ' + p.name + ' elige ' + ((g.min || 0) === (g.max || 99) ? g.min : 'entre ' + (g.min || 0) + ' y ' + g.max) + ' opción(es) de «' + g.name + '»', 'items.' + i); }
      });
      if (bad) return;
      var unitPrice = price + extrasTotal, lineTotal = Math.round(unitPrice * qty);
      var line = { productId: p.id, sizeId: sizeId, name: label, qty: qty, unitPrice: unitPrice, lineTotal: lineTotal, note: String(it.note || '').slice(0, 140) };
      if (removed.length) line.removed = removed; if (extras.length) line.extras = extras;
      if (meat) { line.unit = p.unit || 'kg'; line.tier = tier; line.basePrice = price; }
      items.push(line);
      subtotal += lineTotal;
    });
    if (!items.length && !errs.length) E('empty', 'El pedido no tiene productos', 'items');
    var c = draft.customer || {}, name = String(c.name || '').trim().slice(0, 80), phone = normPhone(c.phone);
    if (name.length < 2) E('bad_name', 'Falta el nombre', 'customer.name');
    if (!phone) E('bad_phone', 'Celular colombiano de 10 dígitos que empiece por 3', 'customer.phone');
    var f = draft.fulfillment || {}, type = ['pickup', 'delivery', 'dinein'].indexOf(f.type) >= 0 ? f.type : null, addr = null, delivery = 0, table = null, zoneId = null;
    if (!type) E('bad_fulfillment', 'Elige domicilio, recoger o en mesa', 'fulfillment.type');
    if (type === 'dinein') { // pedido en el local (QR): la mesa la escribe el cliente (nombre o número)
      table = String(f.table || '').replace(/[^\wÁÉÍÓÚÜÑáéíóúüñ #.\-]/g, '').trim().slice(0, 30);
      if (!table) E('bad_table', 'Escribe el nombre o número de tu mesa', 'fulfillment.table');
    }
    if (type === 'delivery') {
      var a = f.address || {}; addr = { line: String(a.line || '').trim().slice(0, 120), neighborhood: String(a.neighborhood || '').trim().slice(0, 60), reference: String(a.reference || '').trim().slice(0, 120), city: String(a.city || menu.rules.delivery.zone) };
      if (addr.line.length < 5) E('bad_address', 'Falta la dirección', 'fulfillment.address.line');
      var di = dlvInfo(menu), zq = String(a.zoneId || '');
      if (!di.enabled) E('no_delivery', 'Por ahora no tenemos domicilios; puedes recoger tu pedido', 'fulfillment.type');
      else if (di.zones[0].implicit) {
        if (addr.city.toLowerCase() !== menu.rules.delivery.zone.toLowerCase()) E('out_of_zone', 'Solo domicilios en ' + menu.rules.delivery.zone, 'fulfillment.address.city');
        delivery = di.zones[0].fee; zoneId = di.zones[0].id;
      } else {
        var zz = di.active.filter(function (x) { return x.id === zq; })[0];
        if (!zz) E('out_of_zone', 'Elige una zona de entrega disponible', 'fulfillment.address.zoneId');
        else { delivery = zz.fee; zoneId = zz.id; addr.zoneId = zz.id; addr.zone = zz.name; }
      }
    }
    var pm = (draft.payment || {}).method, pay = menu.payments.filter(function (x) { return x.id === pm && x.enabled; })[0];
    if (!pay) E('bad_payment', 'Medio de pago no disponible', 'payment.method');
    var minReq = minFor(menu, type, zoneId);
    if (type && subtotal < minReq) E('min_order', 'El pedido mínimo es $' + minReq.toLocaleString('es-CO') + ' (llevas $' + subtotal.toLocaleString('es-CO') + ')', 'items');
    var sched = null, sf = f.scheduledFor;
    if (sf) {
      var sd = new Date(sf), diff = sd - now;
      if (isNaN(sd) || diff < 15 * 60e3) E('bad_schedule', 'La hora programada debe ser al menos 15 minutos en el futuro', 'fulfillment.scheduledFor');
      else if (diff > 7 * 864e5) E('bad_schedule', 'Solo se puede programar hasta 7 días', 'fulfillment.scheduledFor');
      else if (!isOpen(menu, sd)) E('bad_schedule', 'Esa hora está fuera del horario (' + menu.business.hours.open + ' a ' + menu.business.hours.close + ')', 'fulfillment.scheduledFor');
      else sched = sd.toISOString();
    }
    if (opts.enforceHours && !sched && !isOpen(menu, now)) E('closed', 'Estamos cerrados; puedes programar tu pedido. Atendemos de ' + menu.business.hours.open + ' a ' + menu.business.hours.close, null);
    if (errs.length) return { ok: false, errors: errs };
    var promo = Promos && (menu.promos || []).length ? Promos.compute(menu, items, subtotal, sched ? new Date(sched) : now, { channel: type === 'dinein' ? 'mesa' : draft.source === 'manual' ? 'local' : 'online' }) : { discount: 0, applied: [] };
    var total = subtotal - promo.discount + delivery, iso = now.toISOString();
    var order = {
      schemaVersion: 1, id: opts.id || newId(now), source: ['web', 'whatsapp', 'manual'].indexOf(draft.source) >= 0 ? draft.source : 'web',
      status: 'new', createdAt: iso, updatedAt: iso, history: [{ at: iso, status: 'new', note: 'Pedido recibido (' + (draft.source || 'web') + ')' }],
      customer: { name: name, phone: phone, email: String(c.email || '').trim().slice(0, 120) || null },
      fulfillment: type === 'dinein' ? { type: type, table: table, address: null, scheduledFor: sched } : { type: type, address: addr, scheduledFor: sched },
      items: items,
      totals: { currency: menu.rules.currency, subtotal: subtotal, delivery: delivery, discount: promo.discount, total: total, impoconsumoRate: menu.rules.impoconsumoRate, impoconsumoIncluded: total * menu.rules.impoconsumoRate / (1 + menu.rules.impoconsumoRate) },
      payment: { method: pm, status: 'pending', reference: null },
      notes: String(draft.notes || '').slice(0, 280)
    };
    if (promo.applied.length) order.promos = promo.applied;
    order.totals.impoconsumoIncluded = Math.round(order.totals.impoconsumoIncluded);
    return { ok: true, errors: [], order: order };
  }

  /* ---------- transporte demo (mismo origen) ---------- */
  var channel = null, subs = [];
  function bc(msg) { try { channel = channel || (typeof BroadcastChannel !== 'undefined' && new BroadcastChannel(CHAN)); channel && channel.postMessage(msg); } catch (e) {} }
  function readLocal() { try { return JSON.parse(localStorage.getItem(KEY_ORDERS) || '[]'); } catch (e) { return []; } }
  function writeLocal(a) { localStorage.setItem(KEY_ORDERS, JSON.stringify(a)); bc({ t: 'orders' }); }

  function http(method, path, body) {
    var h = { 'Content-Type': 'application/json' }; if (cfg.adminToken) h.Authorization = 'Bearer ' + cfg.adminToken;
    return fetch(cfg.endpoint.replace(/\/$/, '') + path, { method: method, headers: h, body: body ? JSON.stringify(body) : undefined })
      .then(function (r) { return r.json().then(function (j) { j._status = r.status; return j; }); });
  }

  /* ---------- transporte supabase (REST + Auth, sin SDK) ---------- */
  var KEY_SB = 'bbq_sb_session_v1', memSession = null;
  function sbSession() { try { return JSON.parse((hasLS() ? localStorage.getItem(KEY_SB) : null) || 'null') || memSession; } catch (e) { return memSession; } }
  function sbSave(s) { memSession = s; if (hasLS()) { if (s) localStorage.setItem(KEY_SB, JSON.stringify(s)); else localStorage.removeItem(KEY_SB); } }
  function sbFetch(path, o) {
    o = o || {}; var h = { apikey: cfg.supabaseKey, 'Content-Type': 'application/json' };
    if (o.token) h.Authorization = 'Bearer ' + o.token;
    return fetch(cfg.supabaseUrl.replace(/\/$/, '') + path, { method: o.method || 'GET', headers: Object.assign(h, o.headers || {}), body: o.body ? JSON.stringify(o.body) : undefined })
      .then(function (r) { return r.text().then(function (t) { var j = null; try { j = t ? JSON.parse(t) : null; } catch (e) {} if (!r.ok) { var er = new Error((j && (j.message || j.msg || j.error_description)) || ('HTTP ' + r.status)); er.status = r.status; throw er; } return j; }); });
  }
  function sbToken() { // token vigente (renueva con refresh_token si venció)
    var s = sbSession(); if (!s) return Promise.resolve(null);
    if (s.expires_at * 1000 > Date.now() + 30e3) return Promise.resolve(s.access_token);
    return sbFetch('/auth/v1/token?grant_type=refresh_token', { method: 'POST', body: { refresh_token: s.refresh_token } })
      .then(function (j) { sbSave(sbPack(j)); return j.access_token; }, function () { sbSave(null); return null; });
  }
  function sbPack(j) { return { access_token: j.access_token, refresh_token: j.refresh_token, expires_at: j.expires_at || Math.floor(Date.now() / 1000) + (j.expires_in || 3600), user: { id: j.user && j.user.id, email: j.user && j.user.email } }; }
  function sbRpc(name, args, authed) { return (authed ? sbToken() : Promise.resolve(null)).then(function (t) { return sbFetch('/rest/v1/rpc/' + name, { method: 'POST', body: args, token: t }); }); }
  /* Stock: el servidor dice qué platos / tamaños / adicionales no se pueden preparar (sin cantidades ni costos).
     Solo el sitio público lo aplica (configure({stock:true})); el panel necesita ver la carta completa para editarla. */
  function sbStock() { return sbRpc('stock_availability', {}, false); }
  function applyStock(menu, av) {
    if (!av || !av.enabled) return menu;
    var P = av.p || {}, S = av.s || {}, X = av.x || {};
    menu.products.forEach(function (p) {
      if (P[p.id] === false) { p.available = false; p.soldOut = 'stock'; }
      (p.sizes || []).forEach(function (z) { if (S[p.id + ':' + z.id] === false) z.soldOut = true; });
      if (Array.isArray(p.extras)) p.extras = p.extras.filter(function (e) { return X[p.id + ':' + e.id] !== false; });
    });
    return menu;
  }
  function sbMenu(url) { // carta desde la base; si falla, usa menu.json (respaldo)
    return Promise.all([sbFetch('/rest/v1/settings?select=key,value'), sbFetch('/rest/v1/products?select=data,position,available&order=position'),
      cfg.stock ? sbStock().catch(function () { return null; }) : Promise.resolve(null)]).then(function (a) {
      var m = {}; a[0].forEach(function (r) { m[r.key] = r.value; });
      m.products = a[1].map(function (r) { var p = r.data; p.available = r.available; return p; });
      if (!m.rules || !m.products.length) throw new Error('carta vacía'); return applyStock(m, a[2]);
    }).catch(function () { return fetch(url || cfg.menuUrl, { cache: 'no-cache' }).then(function (r) { return r.json(); }); });
  }
  /* Inicio de sesión del personal: devuelve { user, role: 'admin'|'cocina'|'caja'|'contador', name } */
  function signIn(email, password) {
    return sbFetch('/auth/v1/token?grant_type=password', { method: 'POST', body: { email: email, password: password } }).then(function (j) {
      sbSave(sbPack(j)); return whoAmI().then(function (w) { if (!w) { sbSave(null); throw new Error('Esta cuenta no tiene un rol en el negocio'); } return w; });
    });
  }
  function whoAmI() { // sesión actual + rol (null si no hay sesión o no es personal)
    var s = sbSession(); if (!s) return Promise.resolve(null);
    return sbToken().then(function (t) { if (!t) return null; var uid = sbSession().user.id;
      return sbFetch('/rest/v1/staff?select=name,role&user_id=eq.' + encodeURIComponent(uid), { token: t }).then(function (r) { return r[0] ? { id: uid, email: sbSession().user.email, name: r[0].name, role: r[0].role } : null; }); });
  }
  function signOut() { sbSave(null); return Promise.resolve(); }
  function setAvailability(id, available) { // admin, transporte supabase: agotar / reactivar un producto
    return sbToken().then(function (t) { return sbFetch('/rest/v1/products?id=eq.' + encodeURIComponent(id), { method: 'PATCH', token: t, headers: { Prefer: 'return=minimal' }, body: { available: !!available, updated_at: new Date().toISOString() } }); }).then(function () { return { ok: true }; });
  }
  /* Carta editable en Supabase (solo rol admin; la RLS lo vuelve a comprobar) */
  function saveProduct(p, position) { // crea o actualiza un producto completo
    var row = { id: p.id, category: p.category, available: p.available !== false, data: p, updated_at: new Date().toISOString() };
    if (position != null) row.position = position;
    return sbToken().then(function (t) { return sbFetch('/rest/v1/products?on_conflict=id', { method: 'POST', token: t, headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }, body: row }); }).then(function () { return { ok: true }; });
  }
  function deleteProduct(id) {
    return sbToken().then(function (t) { return sbFetch('/rest/v1/products?id=eq.' + encodeURIComponent(id), { method: 'DELETE', token: t, headers: { Prefer: 'return=minimal' } }); }).then(function () { return { ok: true }; });
  }
  function uploadPhoto(blob, name) { // sube la foto al bucket público product-photos; devuelve la URL
    var path = String(name).replace(/[^a-z0-9._-]/gi, '-').toLowerCase();
    return sbToken().then(function (t) {
      return fetch(cfg.supabaseUrl.replace(/\/$/, '') + '/storage/v1/object/product-photos/' + path, { method: 'POST', headers: { apikey: cfg.supabaseKey, Authorization: 'Bearer ' + t, 'Content-Type': blob.type || 'image/jpeg', 'x-upsert': 'true' }, body: blob });
    }).then(function (r) { if (!r.ok) throw new Error('No se pudo subir la foto (HTTP ' + r.status + ')'); return cfg.supabaseUrl.replace(/\/$/, '') + '/storage/v1/object/public/product-photos/' + path; });
  }
  function listSurveys() { // admin: encuestas con la forma que usa el panel
    if (cfg.transport !== 'supabase') { try { return Promise.resolve(JSON.parse(localStorage.getItem('bbq_surveys_v1') || '[]')); } catch (e) { return Promise.resolve([]); } }
    return sbToken().then(function (t) { return sbFetch('/rest/v1/surveys?select=id,order_id,rating,comment,data,created_at&order=created_at.desc&limit=1000', { token: t }); }).then(function (r) {
      return r.map(function (s) { var d = s.data || {}; return { id: 'sv-' + s.id, orderId: s.order_id, at: Date.parse(s.created_at), rating: s.rating, nps: d.nps, comment: s.comment || '', items: d.items || [], data: d }; });
    });
  }
  function submitSurvey(orderId, rating, comment, data) {
    if (cfg.transport !== 'supabase') return Promise.reject(new Error('solo supabase'));
    return sbRpc('submit_survey', { p_order_id: orderId || null, p_rating: rating, p_comment: comment || null, p_data: data || {} });
  }

  /* ---------- API pública ---------- */
  function submitOrder(draft, opts) {
    opts = opts || {};
    if (cfg.transport === 'supabase') return sbRpc('create_order', { draft: draft }, !!sbSession()).catch(function (e) { // el trigger de stock rechaza con «stock: …»
      if (/^stock:/.test(e.message)) return { ok: false, errors: [{ code: 'out_of_stock', message: e.message.replace(/^stock:\s*/, '') }] };
      throw e; });
    if (cfg.transport === 'http') return http('POST', '/orders', draft);
    // demo: valida contra el menú (con overrides del admin) y guarda en localStorage
    return loadMenu().then(function (menu) {
      var r = priceOrder(menu, draft, { enforceHours: !!opts.enforceHours }); if (!r.ok) return r;
      if (draft.loyalty && draft.loyalty.rewardId) { if (typeof BBQLoyalty === 'undefined') return { ok: false, errors: [{ code: 'loyalty', message: 'Los premios no están disponibles' }] }; var lr = BBQLoyalty.applyToOrder(r.order, draft.loyalty.rewardId); if (!lr.ok) return { ok: false, errors: [{ code: 'loyalty', message: lr.error }] }; }
      var all = readLocal(); all.push(r.order); writeLocal(all); return r;
    });
  }
  function listOrders() { // admin
    if (cfg.transport === 'supabase') return sbToken().then(function (t) { return sbFetch('/rest/v1/orders?select=data&order=created_at.desc&limit=1000', { token: t }); }).then(function (r) { return r.map(function (x) { return x.data; }); });
    if (cfg.transport === 'http') return http('GET', '/orders').then(function (j) { return j.orders || []; });
    return Promise.resolve(readLocal());
  }
  function updateStatus(id, status, note) { // admin
    if (STATUSES.indexOf(status) < 0) return Promise.reject(new Error('estado inválido'));
    if (cfg.transport === 'supabase') return sbRpc('patch_order', { p_id: id, p_status: status, p_note: note || null }, true);
    if (cfg.transport === 'http') return http('PATCH', '/orders/' + encodeURIComponent(id), { status: status, note: note });
    var all = readLocal(), o = all.filter(function (x) { return x.id === id; })[0]; if (!o) return Promise.resolve({ ok: false });
    var at = new Date().toISOString(), was = o.status; o.status = status; o.updatedAt = at; o.history.push({ at: at, status: status, note: note || '' });
    if (status === 'ready' && was !== 'ready' && o.fulfillment && (o.fulfillment.type === 'delivery' || o.fulfillment.type === 'pickup')) { // misma regla que el trigger de Supabase
      var day = new Date(Date.now() - 5 * 3600e3).toISOString().slice(0, 10), n;
      if (o.dispatch && o.dispatch.date === day && o.dispatch.turn != null) n = o.dispatch.turn;
      else { var c = null; try { c = JSON.parse(localStorage.getItem(KEY_DSP) || 'null'); } catch (e) {} if (!c || c.date !== day) c = { date: day, last: 0 }; c.last++; localStorage.setItem(KEY_DSP, JSON.stringify(c)); n = c.last; }
      o.dispatch = { turn: n, date: day, readyAt: at, state: 'waiting' };
      o.history.push({ at: at, status: 'ready', note: 'Turno ' + n + ' en la cola de despacho' });
    }
    writeLocal(all); return Promise.resolve({ ok: true, order: o });
  }
  function setDispatch(id, state) { // admin: waiting | enroute (domicilio) | notified (recoger)
    if (['waiting', 'enroute', 'notified'].indexOf(state) < 0) return Promise.reject(new Error('estado de despacho inválido'));
    if (cfg.transport === 'supabase') return sbRpc('dispatch_step', { p_id: id, p_state: state }, true);
    if (cfg.transport === 'http') return http('PATCH', '/orders/' + encodeURIComponent(id), { dispatch: { state: state } });
    var all = readLocal(), o = all.filter(function (x) { return x.id === id; })[0]; if (!o || o.status !== 'ready' || !o.dispatch) return Promise.resolve({ ok: false, error: 'not_in_queue' });
    var at = new Date().toISOString(); o.dispatch.state = state; o.dispatch.stateAt = at; o.updatedAt = at;
    o.history.push({ at: at, status: 'ready', note: state === 'enroute' ? 'Salió a reparto (en camino)' : state === 'notified' ? 'Cliente avisado para recoger' : 'Vuelve a la cola de despacho' });
    writeLocal(all); return Promise.resolve({ ok: true, order: o });
  }
  function patchOrder(id, patch) { // admin: payment.status, etc.
    if (cfg.transport === 'supabase') return sbRpc('patch_order', { p_id: id, p_payment_status: patch.payment && patch.payment.status }, true);
    if (cfg.transport === 'http') return http('PATCH', '/orders/' + encodeURIComponent(id), patch);
    var all = readLocal(), o = all.filter(function (x) { return x.id === id; })[0]; if (!o) return Promise.resolve({ ok: false });
    if (patch.payment && patch.payment.status) { o.payment.status = patch.payment.status; o.history.push({ at: new Date().toISOString(), status: o.status, note: 'Pago: ' + patch.payment.status }); }
    o.updatedAt = new Date().toISOString(); writeLocal(all); return Promise.resolve({ ok: true, order: o });
  }
  function importOrders(arr) { // admin: pedidos del bot (JSONL) en modo demo; deduplica por id
    var all = readLocal(), seen = {}; all.forEach(function (o) { seen[o.id] = 1; }); var n = 0;
    arr.forEach(function (o) { if (o && o.id && o.schemaVersion === 1 && !seen[o.id]) { all.push(o); n++; } });
    writeLocal(all); return n;
  }
  function subscribe(cb, ms) { // avisa cuando cambian los pedidos (demo: instantáneo; http: sondeo 5 s)
    if (cfg.transport === 'http' || cfg.transport === 'supabase') { var t = setInterval(cb, ms || 8000); return function () { clearInterval(t); }; }
    var on = function () { cb(); }, ch = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel(CHAN) : null;
    if (ch) ch.onmessage = on; var st = function (e) { if (e.key === KEY_ORDERS) on(); }; window.addEventListener('storage', st);
    return function () { ch && ch.close(); window.removeEventListener('storage', st); };
  }


  /* ---------- modelo de menú y fondo (los elige el administrador; se guardan en settings.menu_style) ---------- */
  var KEY_STYLE = 'bbq_menu_style_v1';
  var MENU_TEMPLATES = [
    { id: 'saloon', label: 'Saloon (crema y sombra dura)', paper: '#efe3c8', card: '#f8efdb', ink: '#1a0f08' },
    { id: 'rancho', label: 'Rancho (rústico, sello rojo)', paper: '#e9d9b8', card: '#fbf3df', ink: '#3a1d0e' },
    { id: 'kraft', label: 'Kraft (papel de carnicería)', paper: '#c9a57b', card: '#ecdcbd', ink: '#2a1608' },
    { id: 'moderno', label: 'Moderno (limpio y redondeado)', paper: '#f7f4ee', card: '#ffffff', ink: '#1c1612' },
    { id: 'carbon', label: 'Carbón (oscuro con naranja)', paper: '#17100d', card: '#251813', ink: '#f2e6cc' },
    { id: 'brasa', label: 'Brasa (rojo ahumado y dorado)', paper: '#2b0e07', card: '#40170c', ink: '#ffe6c7' }
  ];
  var MENU_COVER_PHOTOS = [{ id: 'burger', label: 'Hamburguesa', src: 'burger.jpg' }, { id: 'chorizo', label: 'Chorizos', src: 'chorizo.jpg' }, { id: 'pulled', label: 'Pulled pork', src: 'pulled.jpg' }, { id: 'ribs', label: 'Costillas', src: 'ribs.jpg' }];
  var MENU_COVER_PATTERNS = [{ id: 'cuadros', label: 'Cuadros de mantel' }, { id: 'rayas', label: 'Rayas de madera' }, { id: 'puntos', label: 'Puntos / brasas' }, { id: 'diagonal', label: 'Diagonales' }];
  var MENU_COVER_COLORS = [{ id: '#efe3c8', label: 'Crema' }, { id: '#c9a57b', label: 'Kraft' }, { id: '#17100d', label: 'Carbón' }, { id: '#2b0e07', label: 'Brasa' }, { id: '#7a1d12', label: 'Rojo vino' }, { id: '#1f3a2b', label: 'Verde pino' }];
  var MENU_LAYOUTS = [{ id: 'cuadricula', label: 'Cuadrícula (tarjetas)' }, { id: 'amplia', label: 'Tarjetas grandes' }, { id: 'compacta', label: 'Compacta (sin descripción)' }, { id: 'lista', label: 'Lista (foto a la izquierda)' }];
  function cleanStyle(s) { // valida: solo valores conocidos o un color #rrggbb
    s = s || {}; var tpl = MENU_TEMPLATES.filter(function (t) { return t.id === s.template; })[0], c = s.cover || {}, cover = { type: 'none' };
    if (c.type === 'photo' && MENU_COVER_PHOTOS.some(function (p) { return p.id === c.value; })) cover = { type: 'photo', value: c.value };
    else if (c.type === 'pattern' && MENU_COVER_PATTERNS.some(function (p) { return p.id === c.value; })) cover = { type: 'pattern', value: c.value };
    else if (c.type === 'color' && /^#[0-9a-f]{6}$/i.test(c.value || '')) cover = { type: 'color', value: c.value.toLowerCase() };
    return { template: tpl ? tpl.id : 'saloon', cover: cover, layout: MENU_LAYOUTS.some(function (l) { return l.id === s.layout; }) ? s.layout : 'cuadricula' };
  }
  function getMenuStyle(menu) { // supabase/http/menu.json: menu.menu_style; en demo, lo guardado por el panel en este navegador
    var s = menu && menu.menu_style;
    if (cfg.transport === 'demo' && hasLS()) { try { s = JSON.parse(localStorage.getItem(KEY_STYLE) || 'null') || s; } catch (e) {} }
    return cleanStyle(s);
  }
  function saveMenuStyle(style) { // admin
    style = cleanStyle(style);
    if (cfg.transport === 'supabase') return sbToken().then(function (t) { return sbFetch('/rest/v1/settings?on_conflict=key', { method: 'POST', token: t, headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }, body: { key: 'menu_style', value: style, updated_at: new Date().toISOString() } }); }).then(function () { return { ok: true, style: style }; });
    if (cfg.transport === 'http') return http('PUT', '/menu-style', style).then(function () { return { ok: true, style: style }; });
    if (hasLS()) { localStorage.setItem(KEY_STYLE, JSON.stringify(style)); bc({ t: 'orders' }); }
    return Promise.resolve({ ok: true, style: style });
  }
  function applyMenuStyle(el, style) { // pone el modelo y el fondo en un elemento (la sección del menú o una vista previa)
    style = cleanStyle(style); var c = style.cover, st = el.style;
    el.setAttribute('data-mt', style.template); el.setAttribute('data-ml', style.layout); el.removeAttribute('data-mc');
    ['--mc-img', '--mc-bg', '--mc-size'].forEach(function (k) { st.removeProperty(k); });
    if (c.type === 'none') return style;
    var tpl = MENU_TEMPLATES.filter(function (t) { return t.id === style.template; })[0], veil = 'linear-gradient(color-mix(in srgb,' + tpl.paper + ' 86%,transparent),color-mix(in srgb,' + tpl.paper + ' 86%,transparent))';
    el.setAttribute('data-mc', c.type);
    if (c.type === 'photo') { st.setProperty('--mc-img', veil + ',url(' + MENU_COVER_PHOTOS.filter(function (p) { return p.id === c.value; })[0].src + ')'); }
    else if (c.type === 'color') { st.setProperty('--mc-img', 'none'); st.setProperty('--mc-bg', c.value); }
    else {
      var ink = 'color-mix(in srgb,' + tpl.ink + ' 14%,transparent)', img = {
        cuadros: 'linear-gradient(90deg,' + ink + ' 50%,transparent 50%),linear-gradient(' + ink + ' 50%,transparent 50%)',
        rayas: 'repeating-linear-gradient(90deg,' + ink + ' 0 2px,transparent 2px 46px)',
        puntos: 'radial-gradient(' + ink + ' 2px,transparent 3px)',
        diagonal: 'repeating-linear-gradient(45deg,' + ink + ' 0 3px,transparent 3px 26px)'
      }[c.value];
      st.setProperty('--mc-img', img); st.setProperty('--mc-size', c.value === 'cuadros' ? '48px 48px' : c.value === 'puntos' ? '26px 26px' : 'auto');
    }
    return style;
  }

  /* ---------- cuenta de cliente (Supabase Auth) + puntos ---------- */
  var KEY_SBC = 'bbq_sb_customer_v1', memCust = null;
  function cSession() { try { return JSON.parse((hasLS() ? localStorage.getItem(KEY_SBC) : null) || 'null') || memCust; } catch (e) { return memCust; } }
  function cSave(x) { memCust = x; if (hasLS()) { if (x) localStorage.setItem(KEY_SBC, JSON.stringify(x)); else localStorage.removeItem(KEY_SBC); } }
  function cToken() {
    var x = cSession(); if (!x) return Promise.resolve(null);
    if (x.expires_at * 1000 > Date.now() + 30e3) return Promise.resolve(x.access_token);
    return sbFetch('/auth/v1/token?grant_type=refresh_token', { method: 'POST', body: { refresh_token: x.refresh_token } })
      .then(function (j) { cSave(sbPack(j)); return j.access_token; }, function () { cSave(null); return null; });
  }
  function custSignUp(email, password, meta) { // devuelve {session:bool, needsConfirm:bool}
    return sbFetch('/auth/v1/signup', { method: 'POST', body: { email: email, password: password, data: meta || {} } }).then(function (j) {
      if (j && j.access_token) { cSave(sbPack(j)); return { session: true, needsConfirm: false }; }
      return { session: false, needsConfirm: true };
    });
  }
  function custSignIn(email, password) {
    return sbFetch('/auth/v1/token?grant_type=password', { method: 'POST', body: { email: email, password: password } }).then(function (j) { cSave(sbPack(j)); return cSession().user; });
  }
  function custReset(email, redirect) { return sbFetch('/auth/v1/recover' + (redirect ? '?redirect_to=' + encodeURIComponent(redirect) : ''), { method: 'POST', body: { email: email } }).then(function () { return true; }); }
  function custSetPassword(token, password) { return sbFetch('/auth/v1/user', { method: 'PUT', token: token, body: { password: password } }).then(function () { return true; }); }
  function custSignOut() { cSave(null); return Promise.resolve(); }
  function custUser() { var x = cSession(); return x && x.user && x.user.email ? { id: x.user.id, email: x.user.email.toLowerCase() } : null; }
  function myLoyalty() { return cToken().then(function (t) { if (!t) throw new Error('Inicia sesión'); return sbFetch('/rest/v1/rpc/my_loyalty', { method: 'POST', body: {}, token: t }); }); }
  /* ---------- puntos: administración (personal con sesión; las políticas RLS exigen rol admin para escribir) ---------- */
  function loyAdminGet() { // reglas + todos los premios + libro de puntos
    return sbToken().then(function (t) { if (!t) throw new Error('Inicia sesión'); var o = { token: t };
      return Promise.all([sbFetch('/rest/v1/loyalty_settings?select=*&id=eq.1', o), sbFetch('/rest/v1/loyalty_rewards?select=*&order=cost', o),
        sbFetch('/rest/v1/loyalty_ledger?select=email,kind,points,created_at&order=id.desc&limit=5000', o)]).then(function (a) { return { config: a[0][0] || {}, rewards: a[1] || [], ledger: a[2] || [] }; }); });
  }
  /* Inventario en Supabase (panel): insumos, recetas y movimientos. Lectura: admin/cocina/contador; escritura por funciones inv_* (RLS). */
  function invLoad() {
    return sbToken().then(function (t) { return Promise.all([sbFetch('/rest/v1/inventory_items?select=*&order=name', { token: t }), sbFetch('/rest/v1/recipes?select=*', { token: t }),
      sbFetch('/rest/v1/inventory_moves?select=*&type=neq.venta&order=at.desc&limit=500', { token: t }), sbFetch('/rest/v1/settings?select=value&key=eq.stock')]); }).then(function (a) {
      var rec = {}; a[1].forEach(function (r) { rec[r.product_id] = { lines: r.lines || [], other: +r.other || 0, sizes: r.sizes || {}, extras: r.extras || {} }; });
      return { enabled: !!(a[3][0] && a[3][0].value && a[3][0].value.enabled), recipes: rec,
        items: a[0].map(function (i) { return { id: i.id, name: i.name, unit: i.unit, cost: +i.cost, lead: i.lead, pack: +i.pack, supplier: i.supplier, min: +i.min_stock, stock: +i.stock }; }),
        moves: a[2].map(function (m) { return { id: m.id, at: Date.parse(m.at), item: m.item_id, type: m.type, qty: +m.qty, total: m.total == null ? null : +m.total, reason: m.reason, note: m.note, by: m.by_name, order: m.order_id, sync: 1 }; }) };
    });
  }
  function invCall(fn, args) { return sbRpc(fn, args, true).then(function (r) { if (r && r.ok === false) throw new Error(r.error === 'forbidden' ? 'Tu rol no puede hacer esto' : (r.error || 'error')); return r; }); }
  function invSaveItems(items) { return invCall('inv_save_items', { p: items }); }
  function invDeleteItem(id) { return invCall('inv_delete_item', { p_id: id }); }
  function invSaveRecipe(pid, r) { return invCall('inv_save_recipe', { p_product: pid, p_lines: r.lines || [], p_other: r.other || 0, p_sizes: r.sizes || {}, p_extras: r.extras || {} }); }
  function invMove(m) { return invCall('inv_move', { p: { id: m.id, type: m.type, item: m.item, qty: m.qty, total: m.total, reason: m.reason, note: m.note } }); }
  function invSetEnabled(on) { return invCall('inv_set_enabled', { p_enabled: !!on }); }
  function loySaveSettings(c) { return sbToken().then(function (t) { return sbFetch('/rest/v1/loyalty_settings?id=eq.1', { method: 'PATCH', token: t, body: { enabled: !!c.enabled, pesos_per_point: c.pesosPerPoint, max_discount_pct: c.maxDiscountPct, max_discount_cop: c.maxDiscountCOP } }); }); }
  function loySaveReward(r) { return sbToken().then(function (t) { return sbFetch('/rest/v1/loyalty_rewards', { method: 'POST', token: t, headers: { Prefer: 'resolution=merge-duplicates' },
    body: { id: r.id, name: r.name, type: r.type, value: r.value, cap_cop: r.type === 'pct' ? r.capCOP : 0, cost: r.cost, min_subtotal: r.minSubtotal, active: !!r.active } }); }); }
  function loyAdjust(email, points, note) { return sbToken().then(function (t) { return sbFetch('/rest/v1/loyalty_ledger', { method: 'POST', token: t, body: { email: String(email).toLowerCase(), kind: 'adjust', points: points, note: String(note || 'Ajuste manual').slice(0, 80) } }); }); }
  function applyReward(orderId, rewardId) { return cToken().then(function (t) { if (!t) throw new Error('Inicia sesión'); return sbFetch('/rest/v1/rpc/apply_reward', { method: 'POST', body: { p_order_id: orderId, p_reward_id: rewardId }, token: t }); }); }

  return { configure: configure, loadMenu: loadMenu, setMenuOverride: setMenuOverride, getMenuOverrides: getMenuOverrides, replaceMenuOverride: replaceMenuOverride, resetMenuOverrides: resetMenuOverrides, isOpen: isOpen, priceOrder: priceOrder, normPhone: normPhone,
    dlvInfo: dlvInfo, minFor: minFor, feeFor: feeFor, saveDeliveryConfig: saveDeliveryConfig, resetDeliveryConfig: resetDeliveryConfig, custSignUp: custSignUp, custSignIn: custSignIn, custReset: custReset, custSetPassword: custSetPassword, custSignOut: custSignOut, custUser: custUser, myLoyalty: myLoyalty, loyAdminGet: loyAdminGet, loySaveSettings: loySaveSettings, loySaveReward: loySaveReward, loyAdjust: loyAdjust, applyReward: applyReward,
    invLoad: invLoad, invSaveItems: invSaveItems, invDeleteItem: invDeleteItem, invSaveRecipe: invSaveRecipe, invMove: invMove, invSetEnabled: invSetEnabled,
    listSurveys: listSurveys, signIn: signIn, signOut: signOut, whoAmI: whoAmI, setAvailability: setAvailability, savePromos: savePromos, effective: effective, offNow: offNow, saveProduct: saveProduct, deleteProduct: deleteProduct, uploadPhoto: uploadPhoto, submitSurvey: submitSurvey, submitOrder: submitOrder, listOrders: listOrders, updateStatus: updateStatus, patchOrder: patchOrder, importOrders: importOrders, subscribe: subscribe,
    STATUSES: STATUSES, STATUS_ES: STATUS_ES, CHANNELS: CHANNELS, channelOf: channelOf, setDispatch: setDispatch, config: cfg,
    MENU_TEMPLATES: MENU_TEMPLATES, MENU_LAYOUTS: MENU_LAYOUTS, MENU_COVER_PHOTOS: MENU_COVER_PHOTOS, MENU_COVER_PATTERNS: MENU_COVER_PATTERNS, MENU_COVER_COLORS: MENU_COVER_COLORS, getMenuStyle: getMenuStyle, saveMenuStyle: saveMenuStyle, applyMenuStyle: applyMenuStyle };
});
