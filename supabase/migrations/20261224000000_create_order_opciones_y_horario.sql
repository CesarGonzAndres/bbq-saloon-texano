-- Refuerzo de create_order: grupos de opciones obligatorias/opcionales (mín/máx), agotado temporal y horario por producto.
-- Complementa el editor de productos del panel (campos products.data: groups, soldOutUntil, schedule). Ver admin y bbq-orders.js (offNow, priceOrder).
--   · groups[{id,name,min,max,options[...]}]: cada opción vive también en data.extras con g = id del grupo (el precio sigue saliendo de extras).
--   · soldOutUntil: milisegundos desde epoch; mientras sea futuro el producto no se puede pedir (el panel lo pone a las 6:00 a. m. de Colombia).
--   · schedule {days:[0-6]|[], from:'HH:MM', to:'HH:MM'} en hora de Colombia; si from > to cruza la medianoche.
-- Parte de la versión de 20261223030000_zonas_domicilio.sql (la última que redefinió create_order) y solo agrega esos controles;
-- el descuento de stock (20261223050000_stock.sql) y la cola de despacho van por triggers y no se ven afectados.
-- ORDEN: aplicar DESPUÉS de 20261223030000 (y de las demás). Si otro cambio vuelve a redefinir create_order, fusionar estos tres bloques.
-- Aditiva: no borra datos; solo agrega la función _off_now y reemplaza create_order. Idempotente.

create or replace function public._off_now(p jsonb) returns text
language plpgsql stable set search_path = public as
$$
declare
  su text := p->>'soldOutUntil';
  sc jsonb := p->'schedule';
  loc timestamp := now() at time zone 'America/Bogota';
  m int := extract(hour from loc)::int * 60 + extract(minute from loc)::int;
  dw int := extract(dow from loc)::int;
  f int; t int; ok boolean; days jsonb;
begin
  if su ~ '^[0-9]+$' and su::numeric > extract(epoch from now()) * 1000 then
    return 'Agotado hasta mañana';
  end if;
  if jsonb_typeof(sc) = 'object' and (sc->>'from') ~ '^[0-9]{1,2}:[0-9]{2}$' and (sc->>'to') ~ '^[0-9]{1,2}:[0-9]{2}$' then
    f := split_part(sc->>'from', ':', 1)::int * 60 + split_part(sc->>'from', ':', 2)::int;
    t := split_part(sc->>'to', ':', 1)::int * 60 + split_part(sc->>'to', ':', 2)::int;
    days := case when jsonb_typeof(sc->'days') = 'array' then sc->'days' else '[]'::jsonb end;
    if f <= t then
      ok := (jsonb_array_length(days) = 0 or days @> to_jsonb(dw)) and m >= f and m < t;
    else -- cruza la medianoche: la parte de madrugada pertenece al día anterior
      ok := ((jsonb_array_length(days) = 0 or days @> to_jsonb(dw)) and m >= f)
         or ((jsonb_array_length(days) = 0 or days @> to_jsonb((dw + 6) % 7)) and m < t);
    end if;
    if not ok then return 'Disponible de ' || (sc->>'from') || ' a ' || (sc->>'to'); end if;
  end if;
  return null;
end
$$;

create or replace function public.create_order(draft jsonb) returns jsonb
language plpgsql security definer set search_path = public as
$$
declare
  rules jsonb := (select value from settings where key = 'rules');
  payments jsonb := (select value from settings where key = 'payments');
  errs jsonb := '[]';
  items jsonb := '[]';
  subtotal int := 0;
  it jsonb; inc jsonb; pr public.products; sz jsonb;
  qty numeric; price int; meat boolean; stp numeric; tier text; removed jsonb; extras_out jsonb; extras_total int;
  x jsonb; xd jsonb; xn int; bad boolean; line jsonb; line_total int; label text; size_id text; i int := 0;
  nm text; ph text; ftype text; tbl text := null; addr jsonb := null; delivery int := 0; zid text := null; zone jsonb; dzones jsonb; min_req int;
  gd jsonb; gcnt int; off text;
  pm text; pay_ok boolean; sched timestamptz := null; sf text;
  rate numeric; total int; oid text; ts timestamptz := now(); src text; ord jsonb;
  alphabet constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
begin
  if rules is null then
    return jsonb_build_object('ok', false, 'errors',
      jsonb_build_array(jsonb_build_object('code', 'no_menu', 'message', 'La carta no está cargada')));
  end if;

  -- productos
  for it in select * from jsonb_array_elements(coalesce(draft->'items', '[]')) loop
    i := i + 1;
    select * into pr from products where id = it->>'productId';
    if not found then
      errs := errs || jsonb_build_array(jsonb_build_object('code', 'unknown_product',
        'message', 'Producto inexistente: ' || coalesce(it->>'productId', ''), 'field', 'items.' || (i - 1)));
      continue;
    end if;
    meat := coalesce(pr.data->>'kind', '') = 'meat';
    begin
      if meat then qty := round((it->>'qty')::numeric, 3); else qty := floor((it->>'qty')::numeric); end if;
    exception when others then qty := 0; end;
    stp := coalesce(nullif(pr.data->>'step', '')::numeric, case when pr.data->>'unit' = 'und' then 1 else 0.5 end);
    if (not meat and (qty < 1 or qty > 50))
       or (meat and (qty < stp or qty > 500 or abs(qty / stp - round(qty / stp)) > 0.000001)) then
      errs := errs || jsonb_build_array(jsonb_build_object('code', 'bad_qty',
        'message', 'Cantidad inválida para ' || (pr.data->>'name'), 'field', 'items.' || (i - 1)));
      continue;
    end if;
    price := (pr.data->>'price')::int; label := pr.data->>'name'; size_id := null; tier := null;
    if meat then -- carnes al vacío: precio mayorista cuando la cantidad llega al mínimo
      tier := case when coalesce((pr.data->>'wholesalePrice')::numeric, 0) > 0 and coalesce((pr.data->>'wholesaleMin')::numeric, 0) > 0
                        and qty >= (pr.data->>'wholesaleMin')::numeric then 'mayor' else 'detal' end;
      if tier = 'mayor' then price := (pr.data->>'wholesalePrice')::int; end if;
    end if;
    if jsonb_typeof(pr.data->'sizes') = 'array' and jsonb_array_length(pr.data->'sizes') > 0 then
      select s into sz from jsonb_array_elements(pr.data->'sizes') s
        where s->>'id' = coalesce(it->>'sizeId', pr.data->'sizes'->0->>'id') limit 1;
      if sz is null then
        errs := errs || jsonb_build_array(jsonb_build_object('code', 'bad_size',
          'message', 'Tamaño inválido para ' || (pr.data->>'name'), 'field', 'items.' || (i - 1)));
        continue;
      end if;
      price := (sz->>'price')::int; size_id := sz->>'id';
      if sz->>'id' <> pr.data->'sizes'->0->>'id' then label := label || ' · ' || (sz->>'label'); end if;
    end if;
    off := public._off_now(pr.data);
    if not pr.available or off is not null or exists (
      select 1 from jsonb_array_elements(coalesce(pr.data->'includes', '[]')) c
      join products cp on cp.id = c->>'productId' where not cp.available or public._off_now(cp.data) is not null) then
      errs := errs || jsonb_build_array(jsonb_build_object('code', 'unavailable',
        'message', (pr.data->>'name') || ' está agotado' || case when pr.available and off is not null then ' por ahora (' || lower(off) || ')' else '' end,
        'field', 'items.' || (i - 1)));
      continue;
    end if;
    -- personalización: ingredientes que se quitan y extras con precio (definidos por el admin en el producto)
    removed := '[]'; extras_out := '[]'; extras_total := 0; bad := false;
    for x in select * from jsonb_array_elements(case when jsonb_typeof(it->'removed') = 'array' then it->'removed' else '[]'::jsonb end) loop
      if not exists (select 1 from jsonb_array_elements_text(coalesce(pr.data->'removable', '[]')) r where r = (x #>> '{}')) then
        errs := errs || jsonb_build_array(jsonb_build_object('code', 'bad_removed',
          'message', 'No se puede quitar «' || coalesce(x #>> '{}', '') || '» de ' || (pr.data->>'name'), 'field', 'items.' || (i - 1)));
        bad := true; exit;
      end if;
      if not exists (select 1 from jsonb_array_elements_text(removed) r where r = (x #>> '{}')) then removed := removed || jsonb_build_array(x #>> '{}'); end if;
    end loop;
    if not bad then
      for x in select * from jsonb_array_elements(case when jsonb_typeof(it->'extras') = 'array' then it->'extras' else '[]'::jsonb end) loop
        xd := null;
        select e into xd from jsonb_array_elements(coalesce(pr.data->'extras', '[]')) e where e->>'id' = x->>'id' limit 1;
        begin xn := floor((x->>'qty')::numeric)::int; exception when others then xn := 0; end;
        if xd is null or xn < 1 or xn > coalesce((xd->>'max')::int, 5) then
          errs := errs || jsonb_build_array(jsonb_build_object('code', 'bad_extra',
            'message', 'Adicional inválido para ' || (pr.data->>'name'), 'field', 'items.' || (i - 1)));
          bad := true; exit;
        end if;
        extras_out := extras_out || jsonb_build_array(jsonb_build_object('id', xd->>'id', 'name', xd->>'name', 'qty', xn, 'unitPrice', (xd->>'price')::int));
        extras_total := extras_total + (xd->>'price')::int * xn;
      end loop;
    end if;
    -- grupos de opciones (mínimo / máximo): cada opción del grupo es un extra con g = id del grupo
    if not bad and jsonb_typeof(pr.data->'groups') = 'array' then
      for gd in select * from jsonb_array_elements(pr.data->'groups') loop
        select count(*) into gcnt
          from jsonb_array_elements(extras_out) eo
          join jsonb_array_elements(coalesce(pr.data->'extras', '[]')) ed on ed->>'id' = eo->>'id'
         where ed->>'g' = gd->>'id';
        if gcnt < coalesce((gd->>'min')::int, 0) or gcnt > coalesce((gd->>'max')::int, 99) then
          errs := errs || jsonb_build_array(jsonb_build_object('code', 'bad_group',
            'message', 'En ' || (pr.data->>'name') || ' elige ' ||
              case when coalesce((gd->>'min')::int, 0) = coalesce((gd->>'max')::int, 99) then (gd->>'min')
                   else 'entre ' || coalesce(gd->>'min', '0') || ' y ' || coalesce(gd->>'max', '99') end ||
              ' opción(es) de «' || (gd->>'name') || '»', 'field', 'items.' || (i - 1)));
          bad := true; exit;
        end if;
      end loop;
    end if;
    if bad then continue; end if;
    line_total := round((price + extras_total) * qty)::int;
    line := jsonb_build_object('productId', pr.id, 'sizeId', size_id, 'name', label, 'qty', qty,
      'unitPrice', price + extras_total, 'lineTotal', line_total, 'note', left(coalesce(it->>'note', ''), 140));
    if jsonb_array_length(removed) > 0 then line := line || jsonb_build_object('removed', removed); end if;
    if jsonb_array_length(extras_out) > 0 then line := line || jsonb_build_object('extras', extras_out); end if;
    if meat then line := line || jsonb_build_object('unit', coalesce(pr.data->>'unit', 'kg'), 'tier', tier, 'basePrice', price); end if;
    items := items || jsonb_build_array(line);
    subtotal := subtotal + line_total;
  end loop;
  if jsonb_array_length(items) = 0 and jsonb_array_length(errs) = 0 then
    errs := errs || jsonb_build_array(jsonb_build_object('code', 'empty',
      'message', 'El pedido no tiene productos', 'field', 'items'));
  end if;

  -- cliente
  nm := left(btrim(coalesce(draft#>>'{customer,name}', '')), 80);
  ph := regexp_replace(coalesce(draft#>>'{customer,phone}', ''), '\D', '', 'g');
  if length(ph) = 12 and left(ph, 2) = '57' then ph := substr(ph, 3); end if;
  if length(nm) < 2 then
    errs := errs || jsonb_build_array(jsonb_build_object('code', 'bad_name', 'message', 'Falta el nombre', 'field', 'customer.name'));
  end if;
  if ph !~ '^3[0-9]{9}$' then
    errs := errs || jsonb_build_array(jsonb_build_object('code', 'bad_phone',
      'message', 'Celular colombiano de 10 dígitos que empiece por 3', 'field', 'customer.phone'));
  end if;

  -- entrega
  ftype := draft#>>'{fulfillment,type}';
  if ftype is null or ftype not in ('pickup', 'delivery', 'dinein') then
    errs := errs || jsonb_build_array(jsonb_build_object('code', 'bad_fulfillment',
      'message', 'Elige domicilio, recoger o en mesa', 'field', 'fulfillment.type'));
  elsif ftype = 'dinein' then
    -- pedido en el local (QR general): la mesa la escribe el cliente (nombre o número)
    tbl := left(btrim(regexp_replace(coalesce(draft#>>'{fulfillment,table}', ''), '[^[:alnum:] #.-]', '', 'g')), 30);
    if tbl = '' then
      errs := errs || jsonb_build_array(jsonb_build_object('code', 'bad_table', 'message', 'Escribe el nombre o número de tu mesa', 'field', 'fulfillment.table'));
    end if;
  elsif ftype = 'delivery' then
    addr := jsonb_build_object(
      'line', left(btrim(coalesce(draft#>>'{fulfillment,address,line}', '')), 120),
      'neighborhood', left(btrim(coalesce(draft#>>'{fulfillment,address,neighborhood}', '')), 60),
      'reference', left(btrim(coalesce(draft#>>'{fulfillment,address,reference}', '')), 120),
      'city', coalesce(nullif(btrim(draft#>>'{fulfillment,address,city}'), ''), rules#>>'{delivery,zone}'));
    if length(addr->>'line') < 5 then
      errs := errs || jsonb_build_array(jsonb_build_object('code', 'bad_address', 'message', 'Falta la dirección', 'field', 'fulfillment.address.line'));
    end if;
    dzones := coalesce(rules#>'{delivery,zones}', '[]'::jsonb);
    if coalesce((rules#>>'{delivery,enabled}')::boolean, true) = false then
      errs := errs || jsonb_build_array(jsonb_build_object('code', 'no_delivery', 'message', 'Por ahora no tenemos domicilios; puedes recoger tu pedido', 'field', 'fulfillment.type'));
    elsif jsonb_array_length(dzones) = 0 then
      -- sin zonas configuradas: una sola zona (el municipio) con el costo por defecto
      if lower(addr->>'city') <> lower(rules#>>'{delivery,zone}') then
        errs := errs || jsonb_build_array(jsonb_build_object('code', 'out_of_zone',
          'message', 'Solo domicilios en ' || (rules#>>'{delivery,zone}'), 'field', 'fulfillment.address.city'));
      end if;
      delivery := coalesce((rules#>>'{delivery,fee}')::int, 0);
    else
      select z into zone from jsonb_array_elements(dzones) z
       where z->>'id' = draft#>>'{fulfillment,address,zoneId}' and coalesce((z->>'enabled')::boolean, true) limit 1;
      if zone is null then
        errs := errs || jsonb_build_array(jsonb_build_object('code', 'out_of_zone', 'message', 'Elige una zona de entrega disponible', 'field', 'fulfillment.address.zoneId'));
      else
        zid := zone->>'id'; delivery := greatest(0, coalesce((zone->>'fee')::int, 0));
        addr := addr || jsonb_build_object('zoneId', zid, 'zone', zone->>'name');
      end if;
    end if;
  end if;

  -- pago
  pm := draft#>>'{payment,method}';
  select exists (select 1 from jsonb_array_elements(payments) p
                 where p->>'id' = pm and (p->>'enabled')::boolean) into pay_ok;
  if not pay_ok then
    errs := errs || jsonb_build_array(jsonb_build_object('code', 'bad_payment', 'message', 'Medio de pago no disponible', 'field', 'payment.method'));
  end if;
  -- pedido mínimo: domicilio = zona ?? minOrders.delivery ?? minOrder; recoger = minOrders.pickup ?? minOrder; en mesa = minOrders.dinein ?? 0
  if ftype = 'dinein' then
    min_req := coalesce((rules#>>'{minOrders,dinein}')::int, 0);
  elsif ftype = 'pickup' then
    min_req := coalesce((rules#>>'{minOrders,pickup}')::int, (rules->>'minOrder')::int, 0);
  else
    min_req := coalesce(nullif(zone->>'minOrder', '')::int, (rules#>>'{minOrders,delivery}')::int, (rules->>'minOrder')::int, 0);
  end if;
  if ftype in ('pickup', 'delivery', 'dinein') and subtotal < min_req then
    errs := errs || jsonb_build_array(jsonb_build_object('code', 'min_order', 'message', 'El pedido mínimo es $' || min_req || ' (llevas $' || subtotal || ')', 'field', 'items'));
  end if;

  -- programación (shortcut: no valida el horario de atención; añadirlo si se programan pedidos fuera de horario)
  sf := draft#>>'{fulfillment,scheduledFor}';
  if sf is not null and sf <> '' then
    begin sched := sf::timestamptz; exception when others then sched := null; end;
    if sched is null or sched < ts + interval '15 minutes' or sched > ts + interval '7 days' then
      errs := errs || jsonb_build_array(jsonb_build_object('code', 'bad_schedule',
        'message', 'La hora programada debe estar entre 15 minutos y 7 días a futuro', 'field', 'fulfillment.scheduledFor'));
      sched := null;
    end if;
  end if;

  if jsonb_array_length(errs) > 0 then
    return jsonb_build_object('ok', false, 'errors', errs);
  end if;

  -- id legible y único
  loop
    oid := 'BBQ-' || to_char(ts at time zone 'America/Bogota', 'YYMMDD') || '-';
    for i in 1..4 loop oid := oid || substr(alphabet, 1 + floor(random() * 32)::int, 1); end loop;
    exit when not exists (select 1 from orders where id = oid);
  end loop;

  src := case when draft->>'source' in ('whatsapp', 'manual') and public.staff_role() is not null
              then draft->>'source' else 'web' end;
  rate := (rules->>'impoconsumoRate')::numeric;
  total := subtotal + delivery;
  ord := jsonb_build_object(
    'schemaVersion', 1, 'id', oid, 'source', src, 'status', 'new',
    'createdAt', to_jsonb(ts), 'updatedAt', to_jsonb(ts),
    'history', jsonb_build_array(jsonb_build_object('at', to_jsonb(ts), 'status', 'new', 'note', 'Pedido recibido (' || src || ')')),
    'customer', jsonb_build_object('name', nm, 'phone', ph, 'email', nullif(left(btrim(coalesce(draft#>>'{customer,email}', '')), 120), '')),
    'fulfillment', case when ftype = 'dinein' then jsonb_build_object('type', ftype, 'table', tbl, 'address', null, 'scheduledFor', sched)
                   else jsonb_build_object('type', ftype, 'address', addr, 'scheduledFor', sched) end,
    'items', items,
    'totals', jsonb_build_object('currency', rules->>'currency', 'subtotal', subtotal, 'delivery', delivery, 'discount', 0,
      'total', total, 'impoconsumoRate', rate, 'impoconsumoIncluded', round(total * rate / (1 + rate))),
    'payment', jsonb_build_object('method', pm, 'status', 'pending', 'reference', null),
    'notes', left(coalesce(draft->>'notes', ''), 280));

  insert into customers (phone, name, email)
    values (ph, nm, ord#>>'{customer,email}')
    on conflict (phone) do update
      set name = excluded.name, email = coalesce(excluded.email, customers.email), last_order_at = now();
  insert into orders (id, source, customer_phone, total, scheduled_for, created_at, updated_at, data)
    values (oid, src, ph, total, sched, ts, ts, ord);

  return jsonb_build_object('ok', true, 'errors', '[]'::jsonb, 'order', ord);
end
$$;
