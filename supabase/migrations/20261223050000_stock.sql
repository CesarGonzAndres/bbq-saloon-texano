-- Stock ligado a la carta: insumos, recetas y movimientos viven en la base (antes solo en el navegador del admin).
-- El sitio público NO lee costos ni cantidades: solo recibe, de stock_availability(), qué platos / tamaños / adicionales
-- están agotados. Al crear un pedido, un disparador (orders_stock) verifica y descuenta existencias; si cancelan el
-- pedido, las devuelve.
--
-- ADITIVA: solo crea tablas/funciones nuevas. No toca create_order (se engancha con un trigger sobre orders), no borra datos.
-- Interruptor general: settings.stock = {"enabled": false}. Con false (valor inicial) la carta NO cambia y los pedidos no se
-- rechazan, pero igual se va descontando (así el conteo queda al día). El dueño lo activa desde el panel al terminar el
-- primer conteo de insumos.
-- Reglas de disponibilidad:
--   · un plato sin receta no se controla (siempre disponible);
--   · products.data.ignoreStock = true: no se controla aunque tenga receta;
--   · un combo sin receta propia consume las recetas de sus piezas (data.includes);
--   · recipes.sizes = {sizeId: factor} (como en el panel); recipes.extras = {extraId: [{item, qty}]}.

-- ============ Tablas ============
create table public.inventory_items (
  id text primary key,
  name text not null,
  unit text not null check (unit in ('g', 'ml', 'und')),
  cost numeric not null default 0 check (cost >= 0),        -- COP por unidad (solo personal)
  lead int not null default 0,                              -- días que tarda en llegar
  pack numeric not null default 1,                          -- tamaño del paquete de compra
  supplier text not null default '',
  min_stock numeric not null default 0,
  stock numeric not null default 0,                         -- existencias reales (solo personal)
  updated_at timestamptz not null default now()
);

create table public.recipes (
  product_id text primary key,
  lines jsonb not null default '[]',                        -- [{item, qty}] por una porción del primer tamaño
  other numeric not null default 0,                         -- otros costos (empaque, gas)
  sizes jsonb not null default '{}',                        -- {sizeId: factor}
  extras jsonb not null default '{}',                       -- {extraId: [{item, qty}]}
  updated_at timestamptz not null default now()
);

create table public.inventory_moves (
  id text primary key,
  at timestamptz not null default now(),
  item_id text not null,
  type text not null check (type in ('compra', 'merma', 'conteo', 'venta', 'ajuste')),
  qty numeric not null,                                     -- siempre positiva; el tipo dice si suma o resta ('conteo': existencia contada)
  total numeric,
  reason text,
  note text,
  by_name text,
  order_id text
);
create index inventory_moves_at_idx on public.inventory_moves (at desc);

alter table public.inventory_items enable row level security;
alter table public.recipes enable row level security;
alter table public.inventory_moves enable row level security;
-- Solo lectura para el personal con acceso a costos; las escrituras pasan por las funciones inv_* de abajo.
create policy inv_items_read on public.inventory_items for select to authenticated using (public.staff_role() in ('admin', 'cocina', 'contador'));
create policy inv_recipes_read on public.recipes for select to authenticated using (public.staff_role() in ('admin', 'cocina', 'contador'));
create policy inv_moves_read on public.inventory_moves for select to authenticated using (public.staff_role() in ('admin', 'cocina', 'contador'));

insert into public.settings (key, value) values ('stock', '{"enabled": false}') on conflict (key) do nothing;

-- ============ Cálculo de consumo ============
-- Suma en acc ({insumo: cantidad}) lo que gasta vender q unidades de un producto (receta o, si es combo sin receta, sus piezas).
create or replace function public._stock_add(acc jsonb, pid text, sid text, q numeric, depth int default 0) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare p public.products; r public.recipes; f numeric := 1; l jsonb; inc jsonb;
begin
  if depth > 3 then return acc; end if;
  select * into p from products where id = pid;
  if not found or coalesce((p.data->>'ignoreStock')::boolean, false) then return acc; end if;
  select * into r from recipes where product_id = pid;
  if found and jsonb_array_length(r.lines) > 0 then
    if sid is not null and r.sizes ? sid then f := coalesce((r.sizes->>sid)::numeric, 1); end if;
    for l in select * from jsonb_array_elements(r.lines) loop
      acc := jsonb_set(acc, array[l->>'item'], to_jsonb(coalesce((acc->>(l->>'item'))::numeric, 0) + (l->>'qty')::numeric * f * q));
    end loop;
  elsif jsonb_typeof(p.data->'includes') = 'array' then
    for inc in select * from jsonb_array_elements(p.data->'includes') loop
      acc := public._stock_add(acc, inc->>'productId', null, q * coalesce((inc->>'qty')::numeric, 1), depth + 1);
    end loop;
  end if;
  return acc;
end $$;

-- Lo mismo para un adicional (extra) de un producto.
create or replace function public._stock_add_extra(acc jsonb, pid text, eid text, q numeric) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare r public.recipes; l jsonb; ig boolean;
begin
  select coalesce((data->>'ignoreStock')::boolean, false) into ig from products where id = pid;
  if ig is null or ig then return acc; end if;
  select * into r from recipes where product_id = pid;
  if not found or jsonb_typeof(r.extras->eid) <> 'array' then return acc; end if;
  for l in select * from jsonb_array_elements(r.extras->eid) loop
    acc := jsonb_set(acc, array[l->>'item'], to_jsonb(coalesce((acc->>(l->>'item'))::numeric, 0) + (l->>'qty')::numeric * q));
  end loop;
  return acc;
end $$;

-- true si las existencias alcanzan para todo lo de need.
create or replace function public._stock_ok(need jsonb) returns boolean
language sql stable security definer set search_path = public as $$
  select not exists (select 1 from jsonb_each_text(need) n join inventory_items i on i.id = n.key where n.value::numeric > 0 and i.stock < n.value::numeric)
$$;

create or replace function public._stock_enabled() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select (value->>'enabled')::boolean from settings where key = 'stock'), false)
$$;

-- ============ Disponibilidad pública (sin cantidades ni costos) ============
-- { enabled, p: {productId:false}, s: {"productId:sizeId":false}, x: {"productId:extraId":false} } (solo aparece lo agotado).
create or replace function public.stock_availability() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare res jsonb := jsonb_build_object('enabled', public._stock_enabled(), 'p', '{}'::jsonb, 's', '{}'::jsonb, 'x', '{}'::jsonb);
  p public.products; s jsonb; e jsonb; r public.recipes;
begin
  if not (res->>'enabled')::boolean then return res; end if;
  for p in select * from products loop
    if not public._stock_ok(public._stock_add('{}', p.id, null, 1)) then
      res := jsonb_set(res, array['p', p.id], 'false');
    end if;
    if jsonb_typeof(p.data->'sizes') = 'array' then
      for s in select * from jsonb_array_elements(p.data->'sizes') loop
        if not public._stock_ok(public._stock_add('{}', p.id, s->>'id', 1)) then
          res := jsonb_set(res, array['s', p.id || ':' || (s->>'id')], 'false');
        end if;
      end loop;
    end if;
    if jsonb_typeof(p.data->'extras') = 'array' then
      for e in select * from jsonb_array_elements(p.data->'extras') loop
        if not public._stock_ok(public._stock_add_extra('{}', p.id, e->>'id', 1)) then
          res := jsonb_set(res, array['x', p.id || ':' || (e->>'id')], 'false');
        end if;
      end loop;
    end if;
  end loop;
  return res;
end $$;

-- ============ Descuento al crear el pedido (trigger: no depende de cómo se reescriba create_order) ============
create or replace function public.orders_stock() returns trigger language plpgsql security definer set search_path = public as $$
declare need jsonb := '{}'; line jsonb; it jsonb; x jsonb; lq numeric; k text; v numeric; en boolean := public._stock_enabled();
begin
  for it in select * from jsonb_array_elements(coalesce(new.data->'items', '[]')) loop
    lq := coalesce((it->>'qty')::numeric, 1); line := public._stock_add('{}', it->>'productId', it->>'sizeId', lq);
    for x in select * from jsonb_array_elements(case when jsonb_typeof(it->'extras') = 'array' then it->'extras' else '[]'::jsonb end) loop
      line := public._stock_add_extra(line, it->>'productId', x->>'id', lq * coalesce((x->>'qty')::numeric, 1));
    end loop;
    if en and not public._stock_ok(line) then
      raise exception 'stock: % está agotado (no hay existencias para prepararlo)', coalesce(it->>'name', it->>'productId') using errcode = 'P0001';
    end if;
    for k, v in select key, value::numeric from jsonb_each_text(line) loop
      need := jsonb_set(need, array[k], to_jsonb(coalesce((need->>k)::numeric, 0) + v));
    end loop;
  end loop;
  if jsonb_typeof(need) = 'object' and need <> '{}' then
    perform 1 from inventory_items where id in (select jsonb_object_keys(need)) order by id for update;
    if en and not public._stock_ok(need) then
      raise exception 'stock: Por ahora no alcanzan las existencias para todo el pedido; intenta con menos cantidad' using errcode = 'P0001';
    end if;
    update inventory_items i set stock = i.stock - n.value::numeric, updated_at = now() from jsonb_each_text(need) n where i.id = n.key;
    insert into inventory_moves (id, item_id, type, qty, order_id, note)
      select 'v-' || new.id || '-' || n.key, n.key, 'venta', n.value::numeric, new.id, 'Pedido ' || new.id
      from jsonb_each_text(need) n join inventory_items i on i.id = n.key where n.value::numeric > 0;
    new.data := new.data || jsonb_build_object('stockUsed', need);  -- para devolverlo exacto si se cancela
  end if;
  return new;
end $$;
create trigger orders_stock before insert on public.orders for each row execute function public.orders_stock();

-- Cancelar un pedido devuelve lo descontado (una sola vez); reactivarlo lo vuelve a descontar.
create or replace function public.orders_stock_cancel() returns trigger language plpgsql security definer set search_path = public as $$
declare used jsonb := new.data->'stockUsed'; sg int;
begin
  if used is null or jsonb_typeof(used) <> 'object' then return new; end if;
  if new.status = 'cancelled' and old.status is distinct from 'cancelled' then sg := 1;
  elsif old.status = 'cancelled' and new.status is distinct from 'cancelled' then sg := -1;
  else return new; end if;
  update inventory_items i set stock = i.stock + sg * n.value::numeric, updated_at = now() from jsonb_each_text(used) n where i.id = n.key;
  insert into inventory_moves (id, item_id, type, qty, order_id, note)
    select 'c' || sg || '-' || new.id || '-' || n.key || '-' || extract(epoch from clock_timestamp())::bigint, n.key, 'ajuste', n.value::numeric, new.id,
           case when sg = 1 then 'Pedido cancelado: se devuelve' else 'Pedido reactivado: se descuenta' end
    from jsonb_each_text(used) n join inventory_items i on i.id = n.key where n.value::numeric > 0;
  return new;
end $$;
create trigger orders_stock_cancel after update of status on public.orders for each row execute function public.orders_stock_cancel();

-- ============ Funciones del panel (solo personal) ============
create or replace function public.inv_save_items(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare x jsonb;
begin
  if public.staff_role() is distinct from 'admin' then return jsonb_build_object('ok', false, 'error', 'forbidden'); end if;
  for x in select * from jsonb_array_elements(case when jsonb_typeof(p) = 'array' then p else jsonb_build_array(p) end) loop
    insert into inventory_items (id, name, unit, cost, lead, pack, supplier, min_stock, stock)
      values (x->>'id', left(x->>'name', 80), x->>'unit', greatest(0, coalesce((x->>'cost')::numeric, 0)), greatest(0, coalesce((x->>'lead')::int, 0)),
              greatest(1, coalesce((x->>'pack')::numeric, 1)), left(coalesce(x->>'supplier', ''), 80), greatest(0, coalesce((x->>'min')::numeric, 0)),
              coalesce((x->>'stock')::numeric, 0))
    on conflict (id) do update set name = excluded.name, unit = excluded.unit, cost = excluded.cost, lead = excluded.lead, pack = excluded.pack,
      supplier = excluded.supplier, min_stock = excluded.min_stock, updated_at = now();  -- las existencias NO se tocan aquí (solo con inv_move)
  end loop;
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.inv_delete_item(p_id text) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  if public.staff_role() is distinct from 'admin' then return jsonb_build_object('ok', false, 'error', 'forbidden'); end if;
  delete from inventory_items where id = p_id;
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.inv_save_recipe(p_product text, p_lines jsonb, p_other numeric default 0, p_sizes jsonb default '{}', p_extras jsonb default '{}') returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  if public.staff_role() is distinct from 'admin' then return jsonb_build_object('ok', false, 'error', 'forbidden'); end if;
  if jsonb_typeof(p_lines) <> 'array' then return jsonb_build_object('ok', false, 'error', 'bad_lines'); end if;
  insert into recipes (product_id, lines, other, sizes, extras) values (p_product, p_lines, greatest(0, coalesce(p_other, 0)), coalesce(p_sizes, '{}'), coalesce(p_extras, '{}'))
  on conflict (product_id) do update set lines = excluded.lines, other = excluded.other, sizes = excluded.sizes, extras = excluded.extras, updated_at = now();
  return jsonb_build_object('ok', true);
end $$;

-- Compra (+), merma (−) o conteo (fija la existencia; la diferencia queda registrada). admin y cocina.
create or replace function public.inv_move(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare it public.inventory_items; t text := p->>'type'; q numeric := (p->>'qty')::numeric; r text := public.staff_role(); nm text;
begin
  if r is null or r not in ('admin', 'cocina') then return jsonb_build_object('ok', false, 'error', 'forbidden'); end if;
  if t not in ('compra', 'merma', 'conteo') or q is null or q < 0 or (t <> 'conteo' and q = 0) then return jsonb_build_object('ok', false, 'error', 'bad_move'); end if;
  select * into it from inventory_items where id = p->>'item' for update;
  if not found then return jsonb_build_object('ok', false, 'error', 'unknown_item'); end if;
  select name into nm from staff where user_id = auth.uid();
  if t = 'compra' then
    update inventory_items set stock = stock + q, cost = case when coalesce((p->>'total')::numeric, 0) > 0 then (p->>'total')::numeric / q else cost end, updated_at = now() where id = it.id;
  elsif t = 'merma' then
    update inventory_items set stock = stock - q, updated_at = now() where id = it.id;
  else
    update inventory_items set stock = q, updated_at = now() where id = it.id;
  end if;
  insert into inventory_moves (id, item_id, type, qty, total, reason, note, by_name)
    values (coalesce(nullif(p->>'id', ''), 'm' || extract(epoch from clock_timestamp())::bigint || '-' || it.id), it.id, t, q, (p->>'total')::numeric, left(p->>'reason', 120), left(p->>'note', 280), nm)
  on conflict (id) do nothing;
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.inv_set_enabled(p_enabled boolean) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  if public.staff_role() is distinct from 'admin' then return jsonb_build_object('ok', false, 'error', 'forbidden'); end if;
  insert into settings (key, value) values ('stock', jsonb_build_object('enabled', p_enabled))
    on conflict (key) do update set value = excluded.value, updated_at = now();
  return jsonb_build_object('ok', true);
end $$;

revoke execute on function public._stock_add(jsonb, text, text, numeric, int), public._stock_add_extra(jsonb, text, text, numeric), public._stock_ok(jsonb),
  public._stock_enabled(), public.orders_stock(), public.orders_stock_cancel(),
  public.stock_availability(), public.inv_save_items(jsonb), public.inv_delete_item(text), public.inv_save_recipe(text, jsonb, numeric, jsonb, jsonb),
  public.inv_move(jsonb), public.inv_set_enabled(boolean) from public;
grant execute on function public.stock_availability() to anon, authenticated;
grant execute on function public.inv_save_items(jsonb), public.inv_delete_item(text), public.inv_save_recipe(text, jsonb, numeric, jsonb, jsonb),
  public.inv_move(jsonb), public.inv_set_enabled(boolean) to authenticated;
