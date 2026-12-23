-- Editor de productos estilo Uber + carnes al vacío (mayor y detal).
-- 1) create_order calcula en el servidor: ingredientes quitados, extras con precio y precio mayorista por peso/unidad.
--    (parte de la versión con pedido en mesa; si create_order cambia después, rehacer este bloque sobre la última versión.)
-- 2) Carta: ingredientes quitables y extras de los platos actuales, categoría «Carnes al vacío» y 7 carnes de ejemplo (precios DEMO).
-- 3) Bucket público product-photos para las fotos que sube el admin (solo el rol admin escribe).
-- Aplicar con la CLI de Supabase (supabase db push) o en el SQL Editor.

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
  nm text; ph text; ftype text; tbl text := null; addr jsonb := null; delivery int := 0;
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
    if not pr.available or exists (
      select 1 from jsonb_array_elements(coalesce(pr.data->'includes', '[]')) c
      join products cp on cp.id = c->>'productId' where not cp.available) then
      errs := errs || jsonb_build_array(jsonb_build_object('code', 'unavailable',
        'message', (pr.data->>'name') || ' está agotado', 'field', 'items.' || (i - 1)));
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
    if lower(addr->>'city') <> lower(rules#>>'{delivery,zone}') then
      errs := errs || jsonb_build_array(jsonb_build_object('code', 'out_of_zone',
        'message', 'Solo domicilios en ' || (rules#>>'{delivery,zone}'), 'field', 'fulfillment.address.city'));
    end if;
    delivery := (rules#>>'{delivery,fee}')::int;
  end if;

  -- pago
  pm := draft#>>'{payment,method}';
  select exists (select 1 from jsonb_array_elements(payments) p
                 where p->>'id' = pm and (p->>'enabled')::boolean) into pay_ok;
  if not pay_ok then
    errs := errs || jsonb_build_array(jsonb_build_object('code', 'bad_payment', 'message', 'Medio de pago no disponible', 'field', 'payment.method'));
  end if;
  if subtotal < (rules->>'minOrder')::int then
    errs := errs || jsonb_build_array(jsonb_build_object('code', 'min_order', 'message', 'Pedido mínimo ' || (rules->>'minOrder'), 'field', 'items'));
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

update public.products set data = data || $j${"removable": ["Queso cheddar", "Salsa BBQ", "Pepinillos"], "extras": [{"id": "queso", "name": "Queso cheddar extra", "price": 3000, "max": 5}, {"id": "tocineta", "name": "Tocineta ahumada", "price": 4000, "max": 5}, {"id": "carne", "name": "Carne extra (90 g)", "price": 8000, "max": 5}, {"id": "salsa", "name": "Salsa BBQ extra", "price": 2000, "max": 5}]}$j$::jsonb, updated_at = now() where id = 'burger';
update public.products set data = data || $j${"removable": ["Chimichurri"], "extras": [{"id": "arepa", "name": "Arepa extra", "price": 2500, "max": 5}, {"id": "chimi", "name": "Chimichurri extra", "price": 2000, "max": 5}]}$j$::jsonb, updated_at = now() where id = 'chorizo';
update public.products set data = data || $j${"removable": ["Coleslaw", "Salsa BBQ"], "extras": [{"id": "coleslaw", "name": "Coleslaw extra", "price": 3000, "max": 5}, {"id": "salsa", "name": "Salsa BBQ extra", "price": 2000, "max": 5}, {"id": "queso", "name": "Queso cheddar", "price": 3000, "max": 5}]}$j$::jsonb, updated_at = now() where id = 'pulled';
update public.products set data = data || $j${"removable": [], "extras": [{"id": "salsa", "name": "Glaseado BBQ extra", "price": 2000, "max": 5}, {"id": "papas", "name": "Papas criollas", "price": 9000, "max": 5}]}$j$::jsonb, updated_at = now() where id = 'ribs';
update public.products set data = data || $j${"removable": ["Cebolla crispy", "Salsas"], "extras": [{"id": "tocineta", "name": "Tocineta ahumada", "price": 4000, "max": 5}, {"id": "queso", "name": "Queso cheddar", "price": 3000, "max": 5}]}$j$::jsonb, updated_at = now() where id = 'perro';
update public.products set data = data || $j${"removable": [], "extras": [{"id": "papas", "name": "Papas criollas extra", "price": 9000, "max": 5}, {"id": "salsa", "name": "Salsas extra", "price": 2000, "max": 5}]}$j$::jsonb, updated_at = now() where id = 'tabla';

-- Categoría de carnes
update public.settings set value = value || $j$[{"id": "carnes", "name": "Carnes al vacío · mayor y detal", "order": 6}]$j$::jsonb, updated_at = now()
 where key = 'categories' and not (value @> '[{"id":"carnes"}]'::jsonb);
insert into public.products (id, category, position, available, data) values ('costilla-ahumada-vacio', 'carnes', 101, true, $j${"id": "costilla-ahumada-vacio", "name": "Costilla de cerdo ahumada", "category": "carnes", "kind": "meat", "description": "Costilla ahumada en leña 6 h y empacada al vacío. Lista para calentar.", "price": 48000, "unit": "kg", "step": 0.5, "wholesalePrice": 42000, "wholesaleMin": 10, "smoked": true, "vacuum": true, "ingredients": [], "allergens": [], "portion": "Por kilo · empacado al vacío", "spicy": 0, "photo": "ribs.jpg", "emoji": "🍖", "available": true, "featured": false, "tags": ["ahumada"]}$j$::jsonb) on conflict (id) do nothing;
insert into public.products (id, category, position, available, data) values ('brisket-ahumado-vacio', 'carnes', 102, true, $j${"id": "brisket-ahumado-vacio", "name": "Brisket ahumado", "category": "carnes", "kind": "meat", "description": "Pecho de res ahumado 12 h, empacado al vacío en porciones.", "price": 68000, "unit": "kg", "step": 0.5, "wholesalePrice": 60000, "wholesaleMin": 10, "smoked": true, "vacuum": true, "ingredients": [], "allergens": [], "portion": "Por kilo · empacado al vacío", "spicy": 0, "photo": null, "emoji": "🥩", "available": true, "featured": false, "tags": ["ahumada"]}$j$::jsonb) on conflict (id) do nothing;
insert into public.products (id, category, position, available, data) values ('pulled-ahumado-vacio', 'carnes', 103, true, $j${"id": "pulled-ahumado-vacio", "name": "Cerdo deshebrado ahumado (pulled)", "category": "carnes", "kind": "meat", "description": "Cerdo ahumado y deshebrado, empacado al vacío. Rinde para sándwiches y tacos.", "price": 52000, "unit": "kg", "step": 0.5, "wholesalePrice": 46000, "wholesaleMin": 10, "smoked": true, "vacuum": true, "ingredients": [], "allergens": [], "portion": "Por kilo · empacado al vacío", "spicy": 0, "photo": null, "emoji": "🥩", "available": true, "featured": false, "tags": ["ahumada"]}$j$::jsonb) on conflict (id) do nothing;
insert into public.products (id, category, position, available, data) values ('chorizo-ahumado-vacio', 'carnes', 104, true, $j${"id": "chorizo-ahumado-vacio", "name": "Chorizo artesanal ahumado", "category": "carnes", "kind": "meat", "description": "Chorizo de la casa ahumado en leña, empacado al vacío por unidad.", "price": 6500, "unit": "und", "step": 1, "wholesalePrice": 5500, "wholesaleMin": 24, "smoked": true, "vacuum": true, "ingredients": [], "allergens": [], "portion": "Por unidad · empacado al vacío", "spicy": 0, "photo": null, "emoji": "🌭", "available": true, "featured": false, "tags": ["ahumada"]}$j$::jsonb) on conflict (id) do nothing;
insert into public.products (id, category, position, available, data) values ('costilla-cruda-vacio', 'carnes', 105, true, $j${"id": "costilla-cruda-vacio", "name": "Costilla de cerdo cruda", "category": "carnes", "kind": "meat", "description": "Costilla fresca sin ahumar, empacada al vacío. Para tu parrilla.", "price": 26000, "unit": "kg", "step": 0.5, "wholesalePrice": 22500, "wholesaleMin": 10, "smoked": false, "vacuum": true, "ingredients": [], "allergens": [], "portion": "Por kilo · empacado al vacío", "spicy": 0, "photo": null, "emoji": "🍖", "available": true, "featured": false, "tags": ["sin-ahumar"]}$j$::jsonb) on conflict (id) do nothing;
insert into public.products (id, category, position, available, data) values ('lomo-cerdo-vacio', 'carnes', 106, true, $j${"id": "lomo-cerdo-vacio", "name": "Lomo de cerdo crudo", "category": "carnes", "kind": "meat", "description": "Lomo de cerdo fresco sin ahumar, empacado al vacío.", "price": 24000, "unit": "kg", "step": 0.5, "wholesalePrice": 21000, "wholesaleMin": 10, "smoked": false, "vacuum": true, "ingredients": [], "allergens": [], "portion": "Por kilo · empacado al vacío", "spicy": 0, "photo": null, "emoji": "🥩", "available": true, "featured": false, "tags": ["sin-ahumar"]}$j$::jsonb) on conflict (id) do nothing;
insert into public.products (id, category, position, available, data) values ('pechuga-vacio', 'carnes', 107, true, $j${"id": "pechuga-vacio", "name": "Pechuga de pollo cruda", "category": "carnes", "kind": "meat", "description": "Pechuga fresca sin ahumar, empacada al vacío.", "price": 18000, "unit": "kg", "step": 0.5, "wholesalePrice": 15500, "wholesaleMin": 10, "smoked": false, "vacuum": true, "ingredients": [], "allergens": [], "portion": "Por kilo · empacado al vacío", "spicy": 0, "photo": null, "emoji": "🍗", "available": true, "featured": false, "tags": ["sin-ahumar"]}$j$::jsonb) on conflict (id) do nothing;

-- Fotos de productos
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('product-photos', 'product-photos', true, 2097152, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do nothing;
create policy product_photos_read on storage.objects for select to authenticated using (bucket_id = 'product-photos');
create policy product_photos_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'product-photos' and public.staff_role() = 'admin');
create policy product_photos_update on storage.objects for update to authenticated
  using (bucket_id = 'product-photos' and public.staff_role() = 'admin') with check (bucket_id = 'product-photos' and public.staff_role() = 'admin');
create policy product_photos_delete on storage.objects for delete to authenticated
  using (bucket_id = 'product-photos' and public.staff_role() = 'admin');
