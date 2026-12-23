/* Promociones programadas · BBQ Smoke House
 * Lógica única (navegador, panel, servidor y bot): ¿qué promociones están activas ahora y cuánto descuentan?
 *
 * Promoción = {
 *   id, name, enabled,
 *   kind:   'percent' (value = % de descuento) | 'price' (value = precio especial por unidad) | 'amount' (value = pesos de descuento fijos al pedido),
 *   value,
 *   scope:  { type:'all' | 'category' | 'product', ids:[...] },   // a qué productos aplica
 *   days:   [0..6]  (0 = domingo; vacío = todos los días),
 *   from, to: 'HH:MM' hora de Bogotá (vacío = todo el día; si to < from cruza la medianoche),
 *   startDate, endDate: 'YYYY-MM-DD' opcionales,
 *   channels: ['online','mesa','local'] (vacío = todos),
 *   cap: tope máximo de descuento por pedido en pesos (0 = sin tope),
 *   minSubtotal: compra mínima en pesos para que aplique (0 = ninguna)
 * }
 * Regla: si hay varias activas se aplica solo la que más descuenta (no se acumulan entre sí).
 * Los descuentos por puntos de fidelidad son aparte y se suman en totals.discount (otro módulo). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.BBQPromos = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  var OFF = 5 * 3600e3; // Bogotá = UTC-5, sin horario de verano
  var DIAS = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
  var DIAS3 = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];
  var KINDS = { percent: 'Porcentaje de descuento', price: 'Precio especial por unidad', amount: 'Descuento fijo en pesos' };

  function bog(d) { return new Date((d instanceof Date ? d : new Date(d)).getTime() - OFF); }
  function mins(t) { var m = /^(\d{1,2}):(\d{2})$/.exec(String(t || '')); return m ? +m[1] * 60 + +m[2] : null; }

  /* Deja la promoción con valores válidos (la que viene de la base o del panel puede traer basura) */
  function normalize(p) {
    p = p || {};
    var kind = KINDS[p.kind] ? p.kind : 'percent', sc = p.scope || {};
    return {
      id: String(p.id || ('promo-' + Date.now().toString(36))), name: String(p.name || 'Promoción').slice(0, 60), enabled: p.enabled !== false,
      kind: kind, value: Math.max(0, +p.value || 0),
      scope: { type: ['all', 'category', 'product'].indexOf(sc.type) >= 0 ? sc.type : 'all', ids: Array.isArray(sc.ids) ? sc.ids.map(String) : [] },
      days: Array.isArray(p.days) ? p.days.map(Number).filter(function (d) { return d >= 0 && d <= 6; }) : [],
      from: mins(p.from) == null ? '' : p.from, to: mins(p.to) == null ? '' : p.to,
      startDate: /^\d{4}-\d{2}-\d{2}$/.test(p.startDate || '') ? p.startDate : '', endDate: /^\d{4}-\d{2}-\d{2}$/.test(p.endDate || '') ? p.endDate : '',
      channels: Array.isArray(p.channels) ? p.channels.filter(function (c) { return ['online', 'mesa', 'local'].indexOf(c) >= 0; }) : [],
      cap: Math.max(0, +p.cap || 0), minSubtotal: Math.max(0, +p.minSubtotal || 0), badge: String(p.badge || '').slice(0, 40)
    };
  }

  /* ¿Está vigente en ese momento (día, hora, fechas) y canal? */
  function isActive(p, at, channel) {
    p = normalize(p); if (!p.enabled || !(p.value > 0)) return false;
    var b = bog(at || new Date()), dow = b.getUTCDay(), day = b.toISOString().slice(0, 10), m = b.getUTCHours() * 60 + b.getUTCMinutes();
    if (p.startDate && day < p.startDate) return false;
    if (p.endDate && day > p.endDate) return false;
    if (p.channels.length && channel && p.channels.indexOf(channel) < 0) return false;
    var f = mins(p.from), t = mins(p.to);
    if (f != null && t != null && f !== t) { // franja horaria; si cruza la medianoche, el día cuenta por el que empieza
      if (f < t) { if (p.days.length && p.days.indexOf(dow) < 0) return false; return m >= f && m < t; }
      if (m >= f) return !p.days.length || p.days.indexOf(dow) >= 0;
      if (m < t) return !p.days.length || p.days.indexOf((dow + 6) % 7) >= 0;
      return false;
    }
    return !p.days.length || p.days.indexOf(dow) >= 0;
  }

  function matches(p, menu, it) {
    if (p.scope.type === 'all') return true;
    if (p.scope.type === 'product') return p.scope.ids.indexOf(String(it.productId)) >= 0;
    var pr = ((menu && menu.products) || []).filter(function (x) { return x.id === it.productId; })[0];
    return !!pr && p.scope.ids.indexOf(String(pr.category)) >= 0;
  }

  /* Descuento de una promoción sobre unas líneas {productId, qty, unitPrice, lineTotal} (sin comprobar vigencia) */
  function discountOf(p, menu, items, subtotal) {
    p = normalize(p);
    if (p.minSubtotal && subtotal < p.minSubtotal) return 0;
    var base = 0, d = 0, any = false;
    (items || []).forEach(function (it) {
      if (!matches(p, menu, it)) return; any = true;
      var line = it.lineTotal != null ? +it.lineTotal : it.unitPrice * it.qty; base += line;
      if (p.kind === 'price') d += Math.max(0, it.unitPrice - p.value) * it.qty;
    });
    if (!any) return 0;
    if (p.kind === 'percent') d = base * Math.min(100, p.value) / 100;
    else if (p.kind === 'amount') d = Math.min(p.value, base);
    if (p.cap) d = Math.min(d, p.cap);
    return Math.max(0, Math.min(Math.round(d), subtotal));
  }

  /* Mejor promoción vigente → { discount, applied:[{id,name,amount}] } */
  function compute(menu, items, subtotal, at, opts) {
    var list = (menu && menu.promos) || [], ch = opts && opts.channel, best = null;
    list.forEach(function (raw) {
      var p = normalize(raw); if (!isActive(p, at, ch)) return;
      var d = discountOf(p, menu, items, subtotal); if (d > 0 && (!best || d > best.amount)) best = { id: p.id, name: p.name, amount: d };
    });
    return best ? { discount: best.amount, applied: [best] } : { discount: 0, applied: [] };
  }

  function daysText(p) {
    p = normalize(p); if (!p.days.length || p.days.length === 7) return 'todos los días';
    var d = p.days.slice().sort(function (a, b) { return ((a + 6) % 7) - ((b + 6) % 7); }); // lunes primero
    return d.map(function (x) { return DIAS3[x]; }).join(', ');
  }
  function hoursText(p) { p = normalize(p); return p.from && p.to ? p.from + ' a ' + p.to : 'todo el día'; }
  function offerText(p, fmt) {
    p = normalize(p); fmt = fmt || function (n) { return '$' + Math.round(n).toLocaleString('es-CO'); };
    return p.kind === 'percent' ? p.value + '% de descuento' : p.kind === 'price' ? 'a ' + fmt(p.value) + ' c/u' : fmt(p.value) + ' menos';
  }

  return { normalize: normalize, isActive: isActive, discountOf: discountOf, compute: compute, daysText: daysText, hoursText: hoursText, offerText: offerText, KINDS: KINDS, DIAS: DIAS, DIAS3: DIAS3 };
});
