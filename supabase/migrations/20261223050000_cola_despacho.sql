-- Cola de despacho automática (domicilios y recoger).
-- Aditiva: no borra ni modifica datos existentes y no redefine patch_order/create_order.
-- 1) Cuando un pedido pasa a 'ready' (listo en cocina), un trigger le asigna un turno
--    consecutivo del día (zona horaria Bogotá) y lo deja en data.dispatch:
--      { turn, date, readyAt, state: 'waiting' }
--    Solo para domicilio y recoger; los pedidos en mesa no entran a la cola.
-- 2) dispatch_step() cambia el estado de despacho: waiting -> enroute (domicilio, "en camino")
--    o notified (recoger, "cliente avisado"). La entrega sigue siendo status = 'delivered'.
-- 3) El origen del pedido se amplía con plataformas de delivery (punto de extensión, sin integrar).

create table if not exists public.dispatch_counters (
  day  date primary key,
  last int  not null default 0
);
alter table public.dispatch_counters enable row level security;  -- sin políticas: solo el trigger (security definer)

create or replace function public.orders_dispatch_turn() returns trigger
language plpgsql security definer set search_path = public as
$$
declare
  ft   text := new.data #>> '{fulfillment,type}';
  d    date := (now() at time zone 'America/Bogota')::date;
  ts   timestamptz := now();
  disp jsonb;
  n    int;
begin
  if new.status = 'ready' and old.status is distinct from 'ready' and ft in ('delivery', 'pickup') then
    disp := new.data -> 'dispatch';
    if disp is not null and (disp ->> 'date') = d::text and (disp ->> 'turn') is not null then
      n := (disp ->> 'turn')::int;           -- vuelve a "listo" el mismo día: conserva su turno
    else
      insert into public.dispatch_counters (day, last) values (d, 1)
        on conflict (day) do update set last = public.dispatch_counters.last + 1
        returning last into n;
    end if;
    new.data := jsonb_set(new.data, '{dispatch}',
      jsonb_build_object('turn', n, 'date', d::text, 'readyAt', to_jsonb(ts), 'state', 'waiting'));
    new.data := jsonb_set(new.data, '{history}', coalesce(new.data -> 'history', '[]'::jsonb) ||
      jsonb_build_array(jsonb_build_object('at', to_jsonb(ts), 'status', 'ready',
                                           'note', 'Turno ' || n || ' en la cola de despacho')));
  end if;
  return new;
end
$$;

drop trigger if exists orders_dispatch_turn on public.orders;
create trigger orders_dispatch_turn before update of status on public.orders
  for each row execute function public.orders_dispatch_turn();

create or replace function public.dispatch_step(p_id text, p_state text) returns jsonb
language plpgsql security definer set search_path = public as
$$
declare
  r   text := public.staff_role();
  o   public.orders;
  d   jsonb;
  ts  timestamptz := now();
  lbl text;
begin
  if r is null or r not in ('admin', 'caja') then
    return jsonb_build_object('ok', false, 'error', 'forbidden');
  end if;
  if p_state is null or p_state not in ('waiting', 'enroute', 'notified') then
    return jsonb_build_object('ok', false, 'error', 'bad_state');
  end if;
  select * into o from orders where id = p_id for update;
  if not found then return jsonb_build_object('ok', false, 'error', 'not_found'); end if;
  if o.status <> 'ready' or o.data -> 'dispatch' is null then
    return jsonb_build_object('ok', false, 'error', 'not_in_queue');
  end if;
  lbl := case p_state when 'enroute' then 'Salió a reparto (en camino)'
                      when 'notified' then 'Cliente avisado para recoger'
                      else 'Vuelve a la cola de despacho' end;
  d := jsonb_set(o.data, '{dispatch,state}', to_jsonb(p_state));
  d := jsonb_set(d, '{dispatch,stateAt}', to_jsonb(ts));
  d := jsonb_set(d, '{history}', coalesce(d -> 'history', '[]'::jsonb) ||
    jsonb_build_array(jsonb_build_object('at', to_jsonb(ts), 'status', 'ready', 'note', lbl)));
  d := jsonb_set(d, '{updatedAt}', to_jsonb(ts));
  update orders set updated_at = ts, data = d where id = p_id;
  return jsonb_build_object('ok', true, 'order', d);
end
$$;
revoke execute on function public.dispatch_step(text, text) from public, anon;
grant execute on function public.dispatch_step(text, text) to authenticated;

-- Origen/canal del pedido: amplía los valores permitidos (web, whatsapp, manual + plataformas).
-- Hoy create_order solo acepta web/whatsapp/manual; las plataformas entrarán por una función del servidor (pendiente).
do $$
declare c record;
begin
  for c in select conname from pg_constraint
           where conrelid = 'public.orders'::regclass and contype = 'c'
             and pg_get_constraintdef(oid) like '%source%' loop
    execute format('alter table public.orders drop constraint %I', c.conname);
  end loop;
  alter table public.orders add constraint orders_source_check
    check (source in ('web', 'whatsapp', 'manual', 'rappi', 'didi', 'ifood', 'otro'));
end
$$;
