/*! BBQ SMOKE HOUSE · reservas de mesa (OPCIONAL, apagadas por defecto)
 *  Módulo independiente: no modifica bbq-orders.js. Lo usa BBQOrders.config (transporte, URL y clave de Supabase) y,
 *  en el panel, la sesión del personal que guarda BBQOrders.
 *  Sitio:  <script src="reservas.js"></script>  → si la configuración 'reservations' tiene enabled=true, agrega la sección "Reservar mesa".
 *          Si está apagada no agrega NADA al sitio.
 *  Panel:  <script src="../reservas.js"></script> y, en la vista "reservas", BBQReservas.mountAdmin(elemento).
 *  Transportes: 'supabase' (funciones get_reservation_slots / create_reservation / patch_reservation) y 'demo' (localStorage del mismo origen).
 */
(function () {
  'use strict';
  var KEY_CFG = 'bbq_reservas_cfg_v1', KEY_LIST = 'bbq_reservas_v1', KEY_SB = 'bbq_sb_session_v1';
  var DEFAULTS = { enabled: false, days: [0, 1, 2, 3, 4, 5, 6], open: '12:00', close: '20:00', slotMinutes: 30, durationMinutes: 90, capacityPerSlot: 20, maxParty: 10, minLeadMinutes: 120, maxDaysAhead: 14, notice: 'Tu reserva queda pendiente hasta que el restaurante la confirme.' };
  var ST_ES = { pending: 'Pendiente', confirmed: 'Confirmada', cancelled: 'Cancelada', seated: 'Atendida', no_show: 'No llegó' };
  var DIAS = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];
  var OFF = 5 * 3600e3;

  function OB() { return (typeof BBQOrders !== 'undefined' && BBQOrders.config) || { transport: 'demo' }; }
  function isSB() { var c = OB(); return c.transport === 'supabase' && c.supabaseUrl; }
  function ls() { try { return typeof localStorage !== 'undefined' ? localStorage : null; } catch (e) { return null; } }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function merge(c) { var o = {}, k; for (k in DEFAULTS) o[k] = DEFAULTS[k]; if (c) for (k in c) if (c[k] != null) o[k] = c[k]; return o; }

  /* ---------- fechas en hora de Colombia ---------- */
  function todayStr(now) { return new Date((now || Date.now()) - OFF).toISOString().slice(0, 10); }
  function dateParts(s) { var p = s.split('-'); return [+p[0], +p[1] - 1, +p[2]]; }
  function dowOf(s) { var p = dateParts(s); return new Date(Date.UTC(p[0], p[1], p[2])).getUTCDay(); }
  function addDays(s, n) { var p = dateParts(s); return new Date(Date.UTC(p[0], p[1], p[2] + n)).toISOString().slice(0, 10); }
  function slotIso(s, mins) { var p = dateParts(s); return new Date(Date.UTC(p[0], p[1], p[2]) + (mins + 300) * 60e3).toISOString(); }
  function hm(t) { return +t.slice(0, 2) * 60 + +t.slice(3, 5); }
  function fmt12(t) { var h = +t.slice(0, 2), m = t.slice(3, 5); return ((h + 11) % 12 + 1) + ':' + m + (h < 12 ? ' a. m.' : ' p. m.'); }
  function fdate(ms) { return new Date(ms).toLocaleDateString('es-CO', { timeZone: 'America/Bogota', weekday: 'short', day: 'numeric', month: 'short' }); }
  function ftime(ms) { return new Date(ms).toLocaleTimeString('es-CO', { timeZone: 'America/Bogota', hour: '2-digit', minute: '2-digit' }); }

  /* ---------- lógica de cupos (la misma que get_reservation_slots en la base) ---------- */
  function slotsLocal(cfg, list, dateStr, party, now) {
    now = now || Date.now(); var out = [];
    if (!cfg.enabled) return out;
    var t = todayStr(now); if (dateStr < t || dateStr > addDays(t, cfg.maxDaysAhead)) return out;
    if (cfg.days.indexOf(dowOf(dateStr)) < 0) return out;
    var o = hm(cfg.open), cl = hm(cfg.close), slot = Math.max(5, +cfg.slotMinutes), dur = +cfg.durationMinutes * 60e3;
    for (var m = o; m + slot <= cl; m += slot) {
      var iso = slotIso(dateStr, m), ms = Date.parse(iso); if (ms < now + cfg.minLeadMinutes * 60e3) continue;
      var used = 0; list.forEach(function (r) { if (['pending', 'confirmed', 'seated'].indexOf(r.status) >= 0) { var s = Date.parse(r.startsAt); if (s > ms - dur && s < ms + dur) used += r.party; } });
      if (cfg.capacityPerSlot - used >= Math.max(party || 1, 1)) out.push({ time: ('0' + (m / 60 | 0)).slice(-2) + ':' + ('0' + m % 60).slice(-2), iso: iso, left: cfg.capacityPerSlot - used });
    }
    return out;
  }

  /* ---------- Supabase mínimo (sin SDK) ---------- */
  function sbFetch(path, o) {
    o = o || {}; var c = OB(), h = { apikey: c.supabaseKey, 'Content-Type': 'application/json' }; if (o.token) h.Authorization = 'Bearer ' + o.token;
    for (var k in (o.headers || {})) h[k] = o.headers[k];
    return fetch(c.supabaseUrl.replace(/\/$/, '') + path, { method: o.method || 'GET', headers: h, body: o.body ? JSON.stringify(o.body) : undefined }).then(function (r) {
      return r.text().then(function (t) { var j = null; try { j = t ? JSON.parse(t) : null; } catch (e) {} if (!r.ok) throw new Error((j && (j.message || j.msg)) || 'HTTP ' + r.status); return j; });
    });
  }
  function token() { // BBQOrders.whoAmI renueva la sesión si venció; luego se lee el token guardado
    var p = typeof BBQOrders !== 'undefined' && BBQOrders.whoAmI ? BBQOrders.whoAmI().catch(function () { return null; }) : Promise.resolve(null);
    return p.then(function () { try { var s = JSON.parse(ls().getItem(KEY_SB) || 'null'); return s && s.access_token; } catch (e) { return null; } });
  }

  /* ---------- API ---------- */
  function getConfig() {
    if (isSB()) return sbFetch('/rest/v1/settings?select=value&key=eq.reservations').then(function (r) { return merge(r && r[0] && r[0].value); }, function () { return merge(null); });
    var s = ls(), v = null; try { v = JSON.parse((s && s.getItem(KEY_CFG)) || 'null'); } catch (e) {}
    return Promise.resolve(merge(v));
  }
  function saveConfig(cfg) {
    cfg = merge(cfg);
    if (isSB()) return token().then(function (t) { return sbFetch('/rest/v1/settings?on_conflict=key', { method: 'POST', token: t, headers: { Prefer: 'resolution=merge-duplicates,return=minimal' }, body: { key: 'reservations', value: cfg } }); }).then(function () { return cfg; });
    ls().setItem(KEY_CFG, JSON.stringify(cfg)); return Promise.resolve(cfg);
  }
  function readList() { try { return JSON.parse(ls().getItem(KEY_LIST) || '[]'); } catch (e) { return []; } }
  function slots(dateStr, party) {
    if (isSB()) return sbFetch('/rest/v1/rpc/get_reservation_slots', { method: 'POST', body: { p_date: dateStr, p_party: party || 1 } });
    return getConfig().then(function (c) { return slotsLocal(c, readList(), dateStr, party); });
  }
  function create(d) { // { name, phone, party, iso, notes, email }
    if (isSB()) return sbFetch('/rest/v1/rpc/create_reservation', { method: 'POST', body: { p_name: d.name, p_phone: d.phone, p_party: d.party, p_starts_at: d.iso, p_notes: d.notes || null, p_email: d.email || null } });
    return getConfig().then(function (c) {
      var E = function (code, message) { return { ok: false, errors: [{ code: code, message: message }] }; };
      if (!c.enabled) return E('disabled', 'Las reservas no están disponibles');
      var phone = String(d.phone || '').replace(/\D/g, ''); if (phone.length === 12 && phone.slice(0, 2) === '57') phone = phone.slice(2);
      if (String(d.name || '').trim().length < 2) return E('bad_name', 'Falta el nombre');
      if (!/^3\d{9}$/.test(phone)) return E('bad_phone', 'Celular colombiano de 10 dígitos que empiece por 3');
      if (!(d.party >= 1 && d.party <= c.maxParty)) return E('bad_party', 'Grupos de 1 a ' + c.maxParty + ' personas');
      var list = readList(), day = new Date(Date.parse(d.iso) - OFF).toISOString().slice(0, 10);
      if (!slotsLocal(c, list, day, d.party).some(function (s) { return s.iso === new Date(d.iso).toISOString(); })) return E('slot_unavailable', 'Ese horario ya no está disponible; elige otro');
      var code = 'R-' + Math.random().toString(36).slice(2, 7).toUpperCase();
      list.push({ id: code, code: code, name: String(d.name).trim().slice(0, 80), phone: phone, email: d.email || null, party: d.party, startsAt: new Date(d.iso).toISOString(), notes: String(d.notes || '').slice(0, 280), status: 'pending', createdAt: new Date().toISOString() });
      ls().setItem(KEY_LIST, JSON.stringify(list)); return { ok: true, code: code };
    });
  }
  function list() { // admin
    if (isSB()) return token().then(function (t) { return sbFetch('/rest/v1/reservations?select=*&order=starts_at.asc&limit=500', { token: t }); }).then(function (r) {
      return r.map(function (x) { return { id: x.id, code: x.code, name: x.name, phone: x.phone, email: x.email, party: x.party, startsAt: x.starts_at, notes: x.notes || '', status: x.status }; });
    });
    return Promise.resolve(readList().sort(function (a, b) { return Date.parse(a.startsAt) - Date.parse(b.startsAt); }));
  }
  function setStatus(id, status) { // admin
    if (!ST_ES[status]) return Promise.reject(new Error('estado inválido'));
    if (isSB()) return token().then(function (t) { return sbFetch('/rest/v1/rpc/patch_reservation', { method: 'POST', token: t, body: { p_id: id, p_status: status } }); });
    var a = readList(); a.forEach(function (r) { if (r.id === id) r.status = status; }); ls().setItem(KEY_LIST, JSON.stringify(a)); return Promise.resolve({ ok: true });
  }

  /* ---------- sitio público ---------- */
  var CSS = '#reservas{padding:clamp(48px,8vw,96px) 5vw;background:var(--wood,#241510);color:var(--cream,#f2e6cc)}#reservas .rsv{max-width:760px;margin:0 auto}#reservas h2{margin:0 0 6px}#reservas .rvn{opacity:.8;margin:0 0 18px;font-size:.92rem}' +
    '#reservas label{display:block;font-size:.78rem;letter-spacing:.14em;text-transform:uppercase;color:var(--gold,#e9a93a);margin:16px 0 6px;font-weight:700}' +
    '#reservas input,#reservas select,#reservas textarea{width:100%;box-sizing:border-box;background:#0003;color:inherit;border:1px solid #f2e6cc44;border-radius:10px;padding:11px 12px;font:inherit;min-height:44px}' +
    '#reservas .rvc{display:flex;flex-wrap:wrap;gap:8px}#reservas .rvc button{min-height:44px;padding:0 14px;border-radius:40px;border:1px solid #f2e6cc55;background:none;color:inherit;font:inherit;cursor:pointer}' +
    '#reservas .rvc button[aria-pressed=true]{background:var(--ac,#e4572e);border-color:var(--ac,#e4572e);color:#fff}#reservas .rvc button:disabled{opacity:.4;cursor:default}' +
    '#reservas .rvg{display:grid;grid-template-columns:1fr 1fr;gap:12px}@media(max-width:560px){#reservas .rvg{grid-template-columns:1fr}}' +
    '#reservas .rvs{margin-top:22px;min-height:48px;padding:0 26px;border-radius:40px;border:0;background:var(--ac,#e4572e);color:#fff;font:inherit;font-weight:700;cursor:pointer;width:auto}#reservas .rvm{margin-top:14px;min-height:1.4em}#reservas .rve{color:#ffb4a2}#reservas .rvk{color:#b7f0a8}';
  function mountSite() {
    if (document.getElementById('reservas')) return;
    getConfig().then(function (cfg) {
      if (!cfg.enabled || document.getElementById('reservas')) return;
      var st = document.createElement('style'); st.textContent = CSS; document.head.appendChild(st);
      var sec = document.createElement('section'); sec.id = 'reservas'; sec.setAttribute('aria-labelledby', 'rvh2');
      var days = [], t = todayStr(); for (var i = 0; i <= cfg.maxDaysAhead; i++) { var d = addDays(t, i); if (cfg.days.indexOf(dowOf(d)) >= 0) days.push(d); }
      var sel = { date: null, iso: null }, pOpts = ''; for (var p = 1; p <= cfg.maxParty; p++) pOpts += '<option value="' + p + '">' + p + (p === 1 ? ' persona' : ' personas') + '</option>';
      sec.innerHTML = '<div class="rsv"><p class="eyebrow">★ Reserva ★</p><h2 id="rvh2">Reserva tu mesa</h2><p class="rvn">' + esc(cfg.notice) + '</p><form id="rvf" novalidate>' +
        '<label for="rvp">¿Cuántas personas?</label><select id="rvp">' + pOpts + '</select>' +
        '<label id="rvdl">Día</label><div class="rvc" id="rvd" role="group" aria-labelledby="rvdl">' + days.map(function (d) { var x = dateParts(d); return '<button type="button" data-d="' + d + '" aria-pressed="false">' + DIAS[dowOf(d)] + ' ' + x[2] + '/' + (x[1] + 1) + '</button>'; }).join('') + '</div>' +
        '<label id="rvhl">Hora</label><div class="rvc" id="rvh" role="group" aria-labelledby="rvhl" aria-live="polite"><span style="opacity:.7">Elige un día</span></div>' +
        '<div class="rvg"><div><label for="rvn">Nombre</label><input id="rvn" autocomplete="name" maxlength="80"></div><div><label for="rvt">Celular</label><input id="rvt" type="tel" inputmode="tel" autocomplete="tel" placeholder="3001234567"></div></div>' +
        '<label for="rvo">Nota (opcional)</label><textarea id="rvo" rows="2" maxlength="280" placeholder="Cumpleaños, silla para bebé…"></textarea>' +
        '<button class="rvs" type="submit">Reservar</button><p class="rvm" id="rvm" role="status"></p></form></div>';
      var anchor = document.getElementById('visita') || document.querySelector('footer'); if (anchor && anchor.parentNode) anchor.parentNode.insertBefore(sec, anchor); else document.body.appendChild(sec);
      var $ = function (id) { return sec.querySelector('#' + id); }, msg = function (t, c) { var m = $('rvm'); m.textContent = t; m.className = 'rvm ' + (c || ''); };
      function loadSlots() {
        sel.iso = null; var box = $('rvh'); if (!sel.date) return;
        box.innerHTML = '<span style="opacity:.7">Buscando horarios…</span>';
        var want = sel.date; slots(sel.date, +$('rvp').value).then(function (a) {
          if (want !== sel.date) return;
          box.innerHTML = a.length ? a.map(function (s) { return '<button type="button" data-i="' + esc(s.iso) + '" aria-pressed="false">' + fmt12(s.time) + '</button>'; }).join('') : '<span style="opacity:.8">No hay mesas libres ese día para ' + $('rvp').value + ' personas. Prueba otro día.</span>';
        }, function () { box.innerHTML = '<span class="rve">No pudimos consultar los horarios. Intenta de nuevo.</span>'; });
      }
      sec.querySelector('#rvd').addEventListener('click', function (e) { var b = e.target.closest('button[data-d]'); if (!b) return; sel.date = b.dataset.d; [].forEach.call(this.children, function (x) { x.setAttribute('aria-pressed', x === b ? 'true' : 'false'); }); loadSlots(); });
      sec.querySelector('#rvh').addEventListener('click', function (e) { var b = e.target.closest('button[data-i]'); if (!b) return; sel.iso = b.dataset.i; [].forEach.call(this.children, function (x) { x.setAttribute('aria-pressed', x === b ? 'true' : 'false'); }); });
      $('rvp').addEventListener('change', loadSlots);
      $('rvf').addEventListener('submit', function (e) {
        e.preventDefault(); if (!sel.iso) return msg('Elige día y hora.', 'rve');
        var btn = sec.querySelector('.rvs'); btn.disabled = true; msg('Enviando…');
        create({ name: $('rvn').value, phone: $('rvt').value, party: +$('rvp').value, iso: sel.iso, notes: $('rvo').value }).then(function (r) {
          btn.disabled = false;
          if (r && r.ok) { msg('¡Listo! Tu reserva ' + r.code + ' quedó pendiente de confirmación. Guarda este código.', 'rvk'); $('rvf').reset(); sel.iso = null; loadSlots(); }
          else msg((r && r.errors && r.errors[0] && r.errors[0].message) || 'No se pudo reservar.', 'rve');
        }, function () { btn.disabled = false; msg('No se pudo reservar. Intenta de nuevo.', 'rve'); });
      });
    }).catch(function () {});
  }

  /* ---------- panel ---------- */
  var A = { cfg: null, rows: [], at: 0, draft: null, el: null, busy: false };
  function adminHtml() {
    var c = A.draft || A.cfg || DEFAULTS, now = Date.now(), up = A.rows.filter(function (r) { return Date.parse(r.startsAt) > now - 3 * 3600e3 && r.status !== 'cancelled'; }), past = A.rows.filter(function (r) { return up.indexOf(r) < 0; }).slice(-15).reverse();
    var inp = function (k, l, t, extra) { return '<div><label>' + l + '</label><input data-k="' + k + '" type="' + (t || 'number') + '" value="' + esc(c[k]) + '" ' + (extra || '') + '></div>'; };
    var row = function (r) { return '<tr><td>' + esc(fdate(Date.parse(r.startsAt))) + ' · ' + esc(ftime(Date.parse(r.startsAt))) + '</td><td><b>' + esc(r.name) + '</b><br><span style="color:var(--mut)">' + esc(r.phone) + '</span></td><td>' + r.party + '</td><td>' + esc(r.notes) + '</td><td>' + esc(ST_ES[r.status]) + '</td><td style="white-space:nowrap">' +
      (r.status === 'pending' ? '<button class="btn sm" data-st="confirmed" data-id="' + esc(r.id) + '">Confirmar</button> ' : '') + (r.status === 'confirmed' ? '<button class="btn sm" data-st="seated" data-id="' + esc(r.id) + '">Llegó</button> <button class="btn sec sm" data-st="no_show" data-id="' + esc(r.id) + '">No llegó</button> ' : '') +
      (r.status === 'pending' || r.status === 'confirmed' ? '<button class="btn sec sm" data-st="cancelled" data-id="' + esc(r.id) + '">Cancelar</button>' : '') + '</td></tr>'; };
    var tbl = function (a, empty) { return a.length ? '<div style="overflow:auto"><table class="t"><thead><tr><th>Cuándo</th><th>Cliente</th><th>Pers.</th><th>Nota</th><th>Estado</th><th></th></tr></thead><tbody>' + a.map(row).join('') + '</tbody></table></div>' : '<p class="note">' + empty + '</p>'; };
    return '<div class="card"><h3>Reservas de mesa</h3><p class="note">Opcional. Mientras estén apagadas, el sitio no muestra nada de reservas.</p>' +
      '<p><label style="display:flex;gap:10px;align-items:center;cursor:pointer"><input type="checkbox" data-k="enabled" ' + (c.enabled ? 'checked' : '') + ' style="width:20px;height:20px;margin:0"> <b>' + (c.enabled ? 'Reservas ACTIVADAS' : 'Reservas apagadas') + '</b></label></p>' +
      '<div class="sub">Días en que se reserva</div><p>' + DIAS.map(function (d, i) { return '<label style="display:inline-flex;gap:6px;align-items:center;margin:0 14px 6px 0;cursor:pointer"><input type="checkbox" style="width:auto;margin:0" data-day="' + i + '" ' + (c.days.indexOf(i) >= 0 ? 'checked' : '') + '> ' + d + '</label>'; }).join('') + '</p>' +
      '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:10px">' + inp('open', 'Primera hora', 'time') + inp('close', 'Hora de cierre', 'time') + inp('slotMinutes', 'Cada cuántos min', 'number', 'min="10" step="5"') + inp('durationMinutes', 'Duración de la mesa (min)', 'number', 'min="30" step="15"') +
      inp('capacityPerSlot', 'Aforo (personas a la vez)', 'number', 'min="1"') + inp('maxParty', 'Máx. personas por reserva', 'number', 'min="1"') + inp('minLeadMinutes', 'Anticipación mínima (min)', 'number', 'min="0" step="15"') + inp('maxDaysAhead', 'Días hacia adelante', 'number', 'min="1" max="90"') + '</div>' +
      '<label>Mensaje para el cliente</label><input data-k="notice" type="text" maxlength="200" value="' + esc(c.notice) + '"><p><button class="btn" data-save="1">Guardar ajustes</button> <span id="rv-m" style="color:var(--mut)"></span></p></div>' +
      '<div class="card" style="margin-top:14px"><h3>Próximas reservas</h3>' + tbl(up, 'Aún no hay reservas.') + '</div>' + (past.length ? '<div class="card" style="margin-top:14px"><h3>Anteriores</h3>' + tbl(past, '') + '</div>' : '');
  }
  function readDraft(root) {
    var c = merge(A.draft || A.cfg); root.querySelectorAll('[data-k]').forEach(function (i) { var k = i.dataset.k; c[k] = i.type === 'checkbox' ? i.checked : i.type === 'number' ? +i.value : i.value; });
    c.days = [].map.call(root.querySelectorAll('[data-day]'), function (i) { return i.checked ? +i.dataset.day : -1; }).filter(function (x) { return x >= 0; }); return c;
  }
  function paint() { var el = A.el; if (!el || !document.body.contains(el) || !el.querySelector('#rv-m')) return; var a = document.activeElement; if (a && el.contains(a) && /INPUT|TEXTAREA|SELECT/.test(a.tagName) && a.type !== 'checkbox') return; el.innerHTML = adminHtml(); }
  function refresh(force) {
    if (A.busy || (!force && Date.now() - A.at < 5000)) return; A.busy = true;
    Promise.all([getConfig(), list().catch(function () { return A.rows; })]).then(function (r) { A.cfg = r[0]; A.rows = r[1]; A.at = Date.now(); A.busy = false; paint(); }, function () { A.busy = false; });
  }
  function mountAdmin(el) {
    A.el = el; var fresh = !el.querySelector('#rv-m'); if (!el.__rv) {
      el.__rv = 1;
      el.addEventListener('input', function (e) { if (el.querySelector('#rv-m') && (e.target.dataset.k || e.target.dataset.day != null)) A.draft = readDraft(el); });
      el.addEventListener('click', function (e) {
        var s = e.target.closest('[data-st]'), sv = e.target.closest('[data-save]');
        if (s) { s.disabled = true; setStatus(s.dataset.id, s.dataset.st).then(function () { refresh(true); }, function (er) { alert('No se pudo: ' + er.message); s.disabled = false; }); }
        if (sv) { var c = readDraft(el), m = el.querySelector('#rv-m'); if (hm(c.close) <= hm(c.open)) { m.textContent = 'La hora de cierre debe ser posterior a la primera.'; return; } m.textContent = 'Guardando…';
          saveConfig(c).then(function (x) { A.cfg = x; A.draft = null; paint(); var m2 = el.querySelector('#rv-m'); if (m2) m2.textContent = 'Guardado ✓'; }, function (er) { m.textContent = 'No se pudo guardar: ' + er.message; }); }
      });
    }
    A.el.innerHTML = adminHtml(); refresh(fresh);
  }

  var api = { getConfig: getConfig, saveConfig: saveConfig, slots: slots, create: create, list: list, setStatus: setStatus, mountSite: mountSite, mountAdmin: mountAdmin, slotsLocal: slotsLocal, STATUS_ES: ST_ES, DEFAULTS: DEFAULTS };
  if (typeof window !== 'undefined') {
    window.BBQReservas = api;
    if (!/\/admin\//.test(location.pathname)) { if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mountSite); else mountSite(); }
  } else if (typeof module === 'object') module.exports = api;
})();
