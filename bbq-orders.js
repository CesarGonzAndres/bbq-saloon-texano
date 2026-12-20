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
 *   - 'http'  : REAL. POST/GET/PATCH contra un backend (ver orders-server.js y BACKEND.md). El servidor
 *               vuelve a validar precios; el cliente nunca es de fiar.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.BBQOrders = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  var KEY_ORDERS = 'bbq_orders_v1', KEY_OVR = 'bbq_menu_override_v1', CHAN = 'bbq-orders';
  var STATUSES = ['new', 'preparing', 'ready', 'delivered', 'cancelled'];
  var STATUS_ES = { new: 'Nuevo', preparing: 'En el ahumador', ready: 'Listo', delivered: 'Entregado', cancelled: 'Cancelado' };
  var cfg = { transport: 'demo', endpoint: '', adminToken: '', menuUrl: 'menu.json' };
  var hasLS = function () { try { return typeof localStorage !== 'undefined' && localStorage; } catch (e) { return false; } };

  function configure(o) { for (var k in o) cfg[k] = o[k]; return cfg; }

  /* ---------- menú ---------- */
  var EDITABLE = ['name', 'description', 'category', 'emoji', 'portion', 'photo', 'featured', 'available', 'ingredients', 'allergens', 'spicy', 'tags', 'includes'];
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
    return fetch(url || cfg.menuUrl, { cache: 'no-cache' }).then(function (r) { return r.json(); }).then(applyOverrides);
  }
  function getMenuOverrides() { return hasLS() ? readOvr() : {}; }
  function replaceMenuOverride(id, obj) { var ovr = readOvr(); if (obj) ovr[id] = obj; else delete ovr[id]; localStorage.setItem(KEY_OVR, JSON.stringify(ovr)); bc({ t: 'menu' }); }
  function resetMenuOverrides() { localStorage.removeItem(KEY_OVR); bc({ t: 'menu' }); }
  function setMenuOverride(id, patch) { // solo demo (admin)
    var ovr = JSON.parse(localStorage.getItem(KEY_OVR) || '{}'); ovr[id] = Object.assign(ovr[id] || {}, patch);
    localStorage.setItem(KEY_OVR, JSON.stringify(ovr)); bc({ t: 'menu' });
  }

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
      var p = byId[it.productId], qty = Math.floor(+it.qty);
      if (!p) return E('unknown_product', 'Producto inexistente: ' + it.productId, 'items.' + i);
      if (!(qty >= 1 && qty <= 50)) return E('bad_qty', 'Cantidad inválida para ' + p.name, 'items.' + i);
      var price = p.price, label = p.name, sizeId = null;
      if (p.sizes) {
        var s = p.sizes.filter(function (z) { return z.id === (it.sizeId || p.sizes[0].id); })[0];
        if (!s) return E('bad_size', 'Tamaño inválido para ' + p.name, 'items.' + i);
        price = s.price; sizeId = s.id; if (s !== p.sizes[0]) label += ' · ' + s.label;
      }
      var comp = (p.includes || []).filter(function (c) { return byId[c.productId] && !byId[c.productId].available; });
      if (!p.available || comp.length) return E('unavailable', p.name + ' está agotado', 'items.' + i);
      items.push({ productId: p.id, sizeId: sizeId, name: label, qty: qty, unitPrice: price, lineTotal: price * qty, note: String(it.note || '').slice(0, 140) });
      subtotal += price * qty;
    });
    if (!items.length && !errs.length) E('empty', 'El pedido no tiene productos', 'items');
    var c = draft.customer || {}, name = String(c.name || '').trim().slice(0, 80), phone = normPhone(c.phone);
    if (name.length < 2) E('bad_name', 'Falta el nombre', 'customer.name');
    if (!phone) E('bad_phone', 'Celular colombiano de 10 dígitos que empiece por 3', 'customer.phone');
    var f = draft.fulfillment || {}, type = f.type === 'pickup' ? 'pickup' : f.type === 'delivery' ? 'delivery' : null, addr = null, delivery = 0;
    if (!type) E('bad_fulfillment', 'Elige domicilio o recoger', 'fulfillment.type');
    if (type === 'delivery') {
      var a = f.address || {}; addr = { line: String(a.line || '').trim().slice(0, 120), neighborhood: String(a.neighborhood || '').trim().slice(0, 60), reference: String(a.reference || '').trim().slice(0, 120), city: String(a.city || menu.rules.delivery.zone) };
      if (addr.line.length < 5) E('bad_address', 'Falta la dirección', 'fulfillment.address.line');
      if (addr.city.toLowerCase() !== menu.rules.delivery.zone.toLowerCase()) E('out_of_zone', 'Solo domicilios en ' + menu.rules.delivery.zone, 'fulfillment.address.city');
      delivery = menu.rules.delivery.fee;
    }
    var pm = (draft.payment || {}).method, pay = menu.payments.filter(function (x) { return x.id === pm && x.enabled; })[0];
    if (!pay) E('bad_payment', 'Medio de pago no disponible', 'payment.method');
    if (subtotal < menu.rules.minOrder) E('min_order', 'Pedido mínimo ' + menu.rules.minOrder, 'items');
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
    var total = subtotal + delivery, iso = now.toISOString();
    var order = {
      schemaVersion: 1, id: opts.id || newId(now), source: ['web', 'whatsapp', 'manual'].indexOf(draft.source) >= 0 ? draft.source : 'web',
      status: 'new', createdAt: iso, updatedAt: iso, history: [{ at: iso, status: 'new', note: 'Pedido recibido (' + (draft.source || 'web') + ')' }],
      customer: { name: name, phone: phone, email: String(c.email || '').trim().slice(0, 120) || null },
      fulfillment: { type: type, address: addr, scheduledFor: sched },
      items: items,
      totals: { currency: menu.rules.currency, subtotal: subtotal, delivery: delivery, discount: 0, total: total, impoconsumoRate: menu.rules.impoconsumoRate, impoconsumoIncluded: total * menu.rules.impoconsumoRate / (1 + menu.rules.impoconsumoRate) },
      payment: { method: pm, status: 'pending', reference: null },
      notes: String(draft.notes || '').slice(0, 280)
    };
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

  /* ---------- API pública ---------- */
  function submitOrder(draft, opts) {
    opts = opts || {};
    if (cfg.transport === 'http') return http('POST', '/orders', draft);
    // demo: valida contra el menú (con overrides del admin) y guarda en localStorage
    return loadMenu().then(function (menu) {
      var r = priceOrder(menu, draft, { enforceHours: !!opts.enforceHours }); if (!r.ok) return r;
      var all = readLocal(); all.push(r.order); writeLocal(all); return r;
    });
  }
  function listOrders() { // admin
    if (cfg.transport === 'http') return http('GET', '/orders').then(function (j) { return j.orders || []; });
    return Promise.resolve(readLocal());
  }
  function updateStatus(id, status, note) { // admin
    if (STATUSES.indexOf(status) < 0) return Promise.reject(new Error('estado inválido'));
    if (cfg.transport === 'http') return http('PATCH', '/orders/' + encodeURIComponent(id), { status: status, note: note });
    var all = readLocal(), o = all.filter(function (x) { return x.id === id; })[0]; if (!o) return Promise.resolve({ ok: false });
    var at = new Date().toISOString(); o.status = status; o.updatedAt = at; o.history.push({ at: at, status: status, note: note || '' });
    writeLocal(all); return Promise.resolve({ ok: true, order: o });
  }
  function patchOrder(id, patch) { // admin: payment.status, etc.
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
  function subscribe(cb) { // avisa cuando cambian los pedidos (demo: instantáneo; http: sondeo 5 s)
    if (cfg.transport === 'http') { var t = setInterval(cb, 5000); return function () { clearInterval(t); }; }
    var on = function () { cb(); }, ch = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel(CHAN) : null;
    if (ch) ch.onmessage = on; var st = function (e) { if (e.key === KEY_ORDERS) on(); }; window.addEventListener('storage', st);
    return function () { ch && ch.close(); window.removeEventListener('storage', st); };
  }

  return { configure: configure, loadMenu: loadMenu, setMenuOverride: setMenuOverride, getMenuOverrides: getMenuOverrides, replaceMenuOverride: replaceMenuOverride, resetMenuOverrides: resetMenuOverrides, isOpen: isOpen, priceOrder: priceOrder, normPhone: normPhone,
    submitOrder: submitOrder, listOrders: listOrders, updateStatus: updateStatus, patchOrder: patchOrder, importOrders: importOrders, subscribe: subscribe,
    STATUSES: STATUSES, STATUS_ES: STATUS_ES, config: cfg };
});
