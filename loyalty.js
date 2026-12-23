/*! BBQ SMOKE HOUSE · puntos de fidelidad (UMD). SOLO DEMO: localStorage del mismo origen.
 *  Reglas:
 *   - Solo suman puntos los pedidos con correo (cuenta) y en estado "Entregado". Sin correo no hay puntos.
 *   - Puntos = floor((subtotal - descuento) / pesosPerPoint). El domicilio no suma.
 *   - Cada premio es 'pct' (porcentaje con TOPE en pesos) o 'fixed' (valor fijo en pesos), con costo en puntos,
 *     pedido mínimo y estado activo/pausado. Un premio por pedido.
 *   - Topes globales: maxDiscountPct (del subtotal) y maxDiscountCOP (por pedido). El descuento real es el menor de todos.
 *   Todo se configura desde el panel (pestaña Puntos). Cambiar la configuración no altera puntos ya ganados.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.BBQLoyalty = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  var K_CFG = 'bbq_loyalty_cfg_v1', K_LED = 'bbq_loyalty_ledger_v1', CHAN = 'bbq-loyalty';
  var mem = {};
  function ls() { try { return typeof localStorage !== 'undefined' && localStorage; } catch (e) { return null; } }
  function rd(k, d) { try { var s = ls() ? localStorage.getItem(k) : mem[k]; return s ? JSON.parse(s) : d; } catch (e) { return d; } }
  function wr(k, v) { var s = JSON.stringify(v); if (ls()) localStorage.setItem(k, s); else mem[k] = s; try { var c = new BroadcastChannel(CHAN); c.postMessage(k); c.close(); } catch (e) {} }

  /* Valores iniciales conservadores: empezar pequeño y subir según cómo vaya el negocio. */
  function defaults() {
    return {
      enabled: true,
      pesosPerPoint: 1000,        // 1 punto por cada $1.000 gastados
      maxDiscountPct: 15,         // tope global: % del subtotal
      maxDiscountCOP: 10000,      // tope global: pesos por pedido
      rewards: [
        { id: 'r-3000', name: '$3.000 de descuento', type: 'fixed', value: 3000, cost: 60, minSubtotal: 25000, active: true },
        { id: 'r-10pct', name: '10% de descuento', type: 'pct', value: 10, capCOP: 6000, cost: 100, minSubtotal: 30000, active: true },
        { id: 'r-papas', name: 'Papas gratis (hasta $8.000)', type: 'fixed', value: 8000, cost: 150, minSubtotal: 30000, active: false }
      ]
    };
  }
  var LIMITS = { pesosPerPoint: [100, 50000], maxDiscountPct: [0, 50], maxDiscountCOP: [0, 200000], value: [0, 200000], cost: [1, 100000], capCOP: [0, 200000], pct: [1, 50] };
  function num(v, lo, hi, d) { v = Math.round(+v); if (!isFinite(v)) return d; return Math.min(hi, Math.max(lo, v)); }
  function clean(c) { // normaliza y aplica topes seguros (el panel no puede dejar valores absurdos)
    var d = defaults(); c = c || {};
    var o = { enabled: c.enabled !== false, pesosPerPoint: num(c.pesosPerPoint, 100, 50000, d.pesosPerPoint), maxDiscountPct: num(c.maxDiscountPct, 0, 50, d.maxDiscountPct), maxDiscountCOP: num(c.maxDiscountCOP, 0, 200000, d.maxDiscountCOP), rewards: [] };
    (Array.isArray(c.rewards) ? c.rewards : d.rewards).slice(0, 20).forEach(function (r, i) {
      if (!r || !r.name) return;
      var pct = r.type === 'pct';
      o.rewards.push({ id: String(r.id || 'r' + Date.now() + i).slice(0, 30), name: String(r.name).slice(0, 60), type: pct ? 'pct' : 'fixed',
        value: pct ? num(r.value, 1, 50, 10) : num(r.value, 0, 200000, 3000), capCOP: pct ? num(r.capCOP, 0, 200000, 6000) : 0,
        cost: num(r.cost, 1, 100000, 100), minSubtotal: num(r.minSubtotal, 0, 500000, 0), active: r.active !== false });
    });
    return o;
  }
  function getConfig() { return clean(rd(K_CFG, null)); }
  function saveConfig(c) { var o = clean(c); wr(K_CFG, o); return o; }
  function resetConfig() { if (ls()) localStorage.removeItem(K_CFG); else delete mem[K_CFG]; wr(K_CFG, defaults()); return getConfig(); }

  /* ---------- libro de puntos (por correo) ---------- */
  function ledger() { return rd(K_LED, []); }
  function norm(e) { return String(e || '').trim().toLowerCase(); }
  function add(entry) { var l = ledger(); l.push(entry); wr(K_LED, l); }
  function has(kind, orderId) { return ledger().some(function (x) { return x.kind === kind && x.orderId === orderId; }); }
  function balance(email) { email = norm(email); if (!email) return 0; return ledger().reduce(function (s, x) { return x.email === email ? s + x.points : s; }, 0); }
  function history(email) { email = norm(email); return ledger().filter(function (x) { return x.email === email; }).sort(function (a, b) { return b.at - a.at; }); }

  /* ---------- premios ---------- */
  function discountFor(reward, subtotal, cfg) { // pesos de descuento reales (múltiplo de 100), nunca > subtotal
    cfg = cfg || getConfig();
    var raw = reward.type === 'pct' ? subtotal * reward.value / 100 : reward.value;
    var caps = [subtotal, subtotal * cfg.maxDiscountPct / 100];
    if (cfg.maxDiscountCOP) caps.push(cfg.maxDiscountCOP);
    if (reward.type === 'pct' && reward.capCOP) caps.push(reward.capCOP);
    return Math.max(0, Math.floor(Math.min.apply(null, [raw].concat(caps)) / 100) * 100);
  }
  function fromServer(j) { // respuesta de my_loyalty() (Supabase) -> {balance, cfg, history} con la misma forma que el modo demo
    var c = j.config || {};
    return { balance: j.balance || 0, history: (j.history || []).map(function (h) { return { kind: h.kind, points: h.points, note: h.note, at: Date.parse(h.created_at) }; }),
      cfg: { enabled: c.enabled !== false, pesosPerPoint: c.pesos_per_point || 1000, maxDiscountPct: c.max_discount_pct, maxDiscountCOP: c.max_discount_cop,
        rewards: (j.rewards || []).map(function (r) { return { id: r.id, name: r.name, type: r.type, value: r.value, capCOP: r.cap_cop || 0, cost: r.cost, minSubtotal: r.min_subtotal || 0, active: r.active !== false }; }) } };
  }
  function options(email, subtotal, ext) { // premios para mostrar en el pago: canjeables o no, con motivo. ext = fromServer() en Supabase
    var cfg = ext ? ext.cfg : getConfig(), bal = ext ? ext.balance : balance(email);
    if (!cfg.enabled || !norm(email)) return { enabled: cfg.enabled, balance: bal, rewards: [] };
    return { enabled: true, balance: bal, rewards: cfg.rewards.filter(function (r) { return r.active; }).map(function (r) {
      var d = discountFor(r, subtotal, cfg), why = '';
      if (bal < r.cost) why = 'Te faltan ' + (r.cost - bal) + ' puntos';
      else if (subtotal < r.minSubtotal) why = 'Pedido mínimo ' + r.minSubtotal.toLocaleString('es-CO');
      else if (d <= 0) why = 'No aplica a este pedido';
      return { id: r.id, name: r.name, cost: r.cost, discount: d, ok: !why, why: why, type: r.type, value: r.value, capCOP: r.capCOP };
    }) };
  }

  /* Aplica un premio a un pedido recién calculado (demo): ajusta totales y descuenta los puntos. Devuelve {ok,error?}. */
  function applyToOrder(order, rewardId) {
    var cfg = getConfig(), email = norm(order.customer && order.customer.email);
    if (!rewardId) return { ok: true };
    if (!cfg.enabled || !email) return { ok: false, error: 'Los premios requieren una cuenta con correo.' };
    var r = cfg.rewards.filter(function (x) { return x.id === rewardId && x.active; })[0];
    if (!r) return { ok: false, error: 'Ese premio ya no está disponible.' };
    var t = order.totals, sub = t.subtotal - (t.discount || 0); // base: subtotal ya con promociones
    if (balance(email) < r.cost) return { ok: false, error: 'No tienes puntos suficientes para ese premio.' };
    if (sub < r.minSubtotal) return { ok: false, error: 'Este premio pide un pedido mínimo.' };
    var d = discountFor(r, sub, cfg); if (d <= 0) return { ok: false, error: 'El premio no aplica a este pedido.' };
    t.discount = (t.discount || 0) + d; t.total = t.subtotal + t.delivery - t.discount;
    t.impoconsumoIncluded = Math.round(t.total * t.impoconsumoRate / (1 + t.impoconsumoRate));
    order.loyalty = { rewardId: r.id, rewardName: r.name, points: r.cost, discount: d };
    order.history.push({ at: order.createdAt, status: 'new', note: 'Premio canjeado: ' + r.name + ' (−' + r.cost + ' pts)' });
    add({ id: 'l' + Date.now() + Math.random().toString(36).slice(2, 6), email: email, orderId: order.id, kind: 'redeem', points: -r.cost, at: Date.now(), note: r.name });
    return { ok: true };
  }

  /* Suma puntos de pedidos entregados y devuelve los de pedidos cancelados. Idempotente: se puede llamar siempre. */
  function sync(orders) {
    var cfg = getConfig(), n = 0;
    (orders || []).forEach(function (o) {
      var email = norm(o.customer && o.customer.email); if (!email || !o.id) return;
      if (o.status === 'delivered' && cfg.enabled && !has('earn', o.id)) {
        var base = Math.max(0, (o.totals.subtotal || 0) - (o.totals.discount || 0)), pts = Math.floor(base / cfg.pesosPerPoint);
        add({ id: 'l' + Date.now() + Math.random().toString(36).slice(2, 6), email: email, orderId: o.id, kind: 'earn', points: pts, at: Date.now(), note: 'Compra entregada' }); n++;
      }
      if (o.status === 'cancelled' && o.loyalty && has('redeem', o.id) && !has('refund', o.id)) {
        add({ id: 'l' + Date.now() + Math.random().toString(36).slice(2, 6), email: email, orderId: o.id, kind: 'refund', points: o.loyalty.points, at: Date.now(), note: 'Pedido cancelado: puntos devueltos' }); n++;
      }
    });
    return n;
  }

  function adjust(email, points, note) { // ajuste manual del dueño (corrige errores, cortesías)
    email = norm(email); points = Math.round(+points);
    if (!email || !points || Math.abs(points) > 10000) return false;
    add({ id: 'l' + Date.now(), email: email, orderId: null, kind: 'adjust', points: points, at: Date.now(), note: String(note || 'Ajuste manual').slice(0, 80) }); return true;
  }
  function summary() { // puntos por cliente para el panel
    var m = {};
    ledger().forEach(function (x) { var c = m[x.email] || (m[x.email] = { email: x.email, balance: 0, earned: 0, redeemed: 0, last: 0 });
      c.balance += x.points; if (x.points > 0 && x.kind === 'earn') c.earned += x.points; if (x.kind === 'redeem') c.redeemed += -x.points; c.last = Math.max(c.last, x.at); });
    return Object.keys(m).map(function (k) { return m[k]; }).sort(function (a, b) { return b.balance - a.balance; });
  }
  function subscribe(cb) { try { var c = new BroadcastChannel(CHAN); c.onmessage = cb; return function () { c.close(); }; } catch (e) { return function () {}; } }

  return { getConfig: getConfig, saveConfig: saveConfig, resetConfig: resetConfig, defaults: defaults, balance: balance, history: history, options: options, fromServer: fromServer,
    discountFor: discountFor, applyToOrder: applyToOrder, sync: sync, adjust: adjust, summary: summary, subscribe: subscribe };
});
