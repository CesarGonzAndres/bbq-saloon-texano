-- Promociones programadas (ej. "martes de hamburguesa").
-- Las promociones viven en settings.promos (lista JSON; la edita el rol admin desde el panel, todo el mundo la puede leer
-- porque el sitio la necesita para mostrar el aviso y el descuento). Formato: ver promos.js.
-- El descuento SIEMPRE se recalcula aquí en el servidor: un trigger sobre orders aplica promo_apply() al insertar, así no
-- hay que volver a reemplazar create_order (otros hilos también la modifican).
-- Opcional, cuando create_order se vuelva a tocar: antes del `insert into orders`, añadir  ord := public.promo_apply(ord);
-- para que la respuesta del RPC ya traiga el descuento (el trigger no lo aplica dos veces: salta si el pedido ya trae `promos`).

insert into public.settings (key, value) values ('promos', '[]'::jsonb) on conflict (key) do nothing;

create or replace function public.promo_apply(ord jsonb) returns jsonb
language plpgsql stable security definer set search_path = public as
$$
declare
  promos jsonb := coalesce((select value from settings where key = 'promos'), '[]'::jsonb);
  p jsonb; it jsonb; days jsonb; chans jsonb; ids jsonb;
  at timestamp; dy date; dow int; mn int; f int; t int; ch text;
  kind text; sctype text; val numeric; cap numeric; base numeric; d numeric; hit boolean;
  sub numeric := coalesce((ord #>> '{totals,subtotal}')::numeric, 0);
  best numeric := 0; bestp jsonb; dly numeric; disc numeric; tot numeric; rate numeric;
  dayok boolean;
begin
  if jsonb_typeof(promos) <> 'array' or jsonb_array_length(promos) = 0 or sub <= 0 then return ord; end if;
  at := coalesce(nullif(ord #>> '{fulfillment,scheduledFor}', '')::timestamptz, (ord ->> 'createdAt')::timestamptz) at time zone 'America/Bogota';
  ch := case when ord #>> '{fulfillment,type}' = 'dinein' then 'mesa' when ord ->> 'source' = 'manual' then 'local' else 'online' end;
  dy := at::date; dow := extract(dow from at)::int; mn := extract(hour from at)::int * 60 + extract(minute from at)::int;

  for p in select value from jsonb_array_elements(promos) loop
    continue when coalesce((p ->> 'enabled')::boolean, true) = false;
    val := coalesce((p ->> 'value')::numeric, 0); continue when val <= 0;
    kind := coalesce(p ->> 'kind', 'percent');
    continue when coalesce(p ->> 'startDate', '') ~ '^\d{4}-\d{2}-\d{2}$' and dy < (p ->> 'startDate')::date;
    continue when coalesce(p ->> 'endDate', '') ~ '^\d{4}-\d{2}-\d{2}$' and dy > (p ->> 'endDate')::date;
    chans := case when jsonb_typeof(p -> 'channels') = 'array' then p -> 'channels' else '[]'::jsonb end;
    continue when jsonb_array_length(chans) > 0 and not (chans ? ch);
    days := case when jsonb_typeof(p -> 'days') = 'array' then p -> 'days' else '[]'::jsonb end;
    f := case when p ->> 'from' ~ '^\d{1,2}:\d{2}$' then split_part(p ->> 'from', ':', 1)::int * 60 + split_part(p ->> 'from', ':', 2)::int end;
    t := case when p ->> 'to' ~ '^\d{1,2}:\d{2}$' then split_part(p ->> 'to', ':', 1)::int * 60 + split_part(p ->> 'to', ':', 2)::int end;
    if f is not null and t is not null and f <> t then
      if f < t then
        dayok := jsonb_array_length(days) = 0 or days @> to_jsonb(dow);
        continue when not dayok or mn < f or mn >= t;
      elsif mn >= f then
        continue when not (jsonb_array_length(days) = 0 or days @> to_jsonb(dow));
      elsif mn < t then
        continue when not (jsonb_array_length(days) = 0 or days @> to_jsonb((dow + 6) % 7));
      else
        continue;
      end if;
    else
      continue when not (jsonb_array_length(days) = 0 or days @> to_jsonb(dow));
    end if;
    continue when coalesce((p ->> 'minSubtotal')::numeric, 0) > sub;

    sctype := coalesce(p #>> '{scope,type}', 'all');
    ids := case when jsonb_typeof(p #> '{scope,ids}') = 'array' then p #> '{scope,ids}' else '[]'::jsonb end;
    base := 0; d := 0; hit := false;
    for it in select value from jsonb_array_elements(ord -> 'items') loop
      if sctype = 'all'
         or (sctype = 'product' and ids ? (it ->> 'productId'))
         or (sctype = 'category' and ids ? coalesce((select data ->> 'category' from products where id = it ->> 'productId'), '')) then
        hit := true; base := base + coalesce((it ->> 'lineTotal')::numeric, 0);
        if kind = 'price' then d := d + greatest(0, (it ->> 'unitPrice')::numeric - val) * (it ->> 'qty')::numeric; end if;
      end if;
    end loop;
    continue when not hit;
    if kind = 'percent' then d := base * least(100, val) / 100;
    elsif kind = 'amount' then d := least(val, base); end if;
    cap := coalesce((p ->> 'cap')::numeric, 0);
    if cap > 0 then d := least(d, cap); end if;
    d := greatest(0, least(round(d), sub));
    if d > best then best := d; bestp := p; end if;
  end loop;

  if best <= 0 then return ord; end if;
  dly := coalesce((ord #>> '{totals,delivery}')::numeric, 0);
  disc := coalesce((ord #>> '{totals,discount}')::numeric, 0) + best;
  tot := sub - disc + dly;
  rate := coalesce((ord #>> '{totals,impoconsumoRate}')::numeric, 0);
  ord := jsonb_set(ord, '{totals,discount}', to_jsonb(disc));
  ord := jsonb_set(ord, '{totals,total}', to_jsonb(tot));
  ord := jsonb_set(ord, '{totals,impoconsumoIncluded}', to_jsonb(round(tot * rate / (1 + rate))));
  return jsonb_set(ord, '{promos}', jsonb_build_array(jsonb_build_object('id', bestp ->> 'id', 'name', bestp ->> 'name', 'amount', best)));
end
$$;

create or replace function public.orders_apply_promos() returns trigger
language plpgsql security definer set search_path = public as
$$
begin
  if NEW.data ? 'promos' then return NEW; end if;      -- create_order ya la aplicó
  NEW.data := public.promo_apply(NEW.data);
  NEW.total := (NEW.data #>> '{totals,total}')::numeric;
  return NEW;
end
$$;

drop trigger if exists orders_apply_promos on public.orders;
create trigger orders_apply_promos before insert on public.orders
  for each row execute function public.orders_apply_promos();

revoke all on function public.promo_apply(jsonb), public.orders_apply_promos() from public;
