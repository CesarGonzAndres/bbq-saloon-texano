-- BBQ Smoke House: puntos de fidelidad (BORRADOR, sin aplicar).
-- Cubre: reglas y premios editables por el admin, libro de puntos por correo y suma automática al entregar.
-- NO cubre aún el canje en el pago: eso exige tocar create_order (lo reescriben los hilos del QR y del editor de
-- productos) y que el cliente tenga una sesión real de Supabase Auth (hoy las cuentas del sitio son locales).
-- Hasta entonces, en producción nadie puede canjear: los puntos solo se acumulan.

create table public.loyalty_settings (
  id int primary key default 1 check (id = 1),
  enabled boolean not null default true,
  pesos_per_point int not null default 1000 check (pesos_per_point between 100 and 50000),
  max_discount_pct int not null default 15 check (max_discount_pct between 0 and 50),
  max_discount_cop int not null default 10000 check (max_discount_cop between 0 and 200000)
);
insert into public.loyalty_settings default values;

create table public.loyalty_rewards (
  id text primary key,
  name text not null,
  type text not null check (type in ('pct', 'fixed')),
  value int not null check (value > 0 and (type = 'fixed' or value <= 50)),
  cap_cop int not null default 0 check (type = 'fixed' or cap_cop > 0),   -- un porcentaje siempre lleva tope en pesos
  cost int not null check (cost >= 1),
  min_subtotal int not null default 0,
  active boolean not null default true
);
insert into public.loyalty_rewards values
  ('r-3000', '$3.000 de descuento', 'fixed', 3000, 0, 60, 25000, true),
  ('r-10pct', '10% de descuento', 'pct', 10, 6000, 100, 30000, true),
  ('r-papas', 'Papas gratis (hasta $8.000)', 'fixed', 8000, 0, 150, 30000, false);

create table public.loyalty_ledger (
  id bigint generated always as identity primary key,
  email text not null,
  order_id text references public.orders (id),
  kind text not null check (kind in ('earn', 'redeem', 'refund', 'adjust')),
  points int not null,
  note text,
  created_at timestamptz not null default now()
);
create unique index loyalty_one_per_order on public.loyalty_ledger (order_id, kind) where order_id is not null;
create index loyalty_email_idx on public.loyalty_ledger (lower(email));

alter table public.loyalty_settings enable row level security;
alter table public.loyalty_rewards enable row level security;
alter table public.loyalty_ledger enable row level security;
-- Premios activos: públicos (el sitio los muestra). Todo lo demás: solo personal; editar reglas, solo admin.
create policy lr_read on public.loyalty_rewards for select using (active or exists (select 1 from public.staff s where s.user_id = auth.uid()));
create policy lr_admin on public.loyalty_rewards for all to authenticated
  using (exists (select 1 from public.staff s where s.user_id = auth.uid() and s.role = 'admin'))
  with check (exists (select 1 from public.staff s where s.user_id = auth.uid() and s.role = 'admin'));
create policy ls_read on public.loyalty_settings for select using (true);
create policy ls_admin on public.loyalty_settings for update to authenticated
  using (exists (select 1 from public.staff s where s.user_id = auth.uid() and s.role = 'admin'));
create policy ll_staff on public.loyalty_ledger for select to authenticated
  using (exists (select 1 from public.staff s where s.user_id = auth.uid()));

-- Suma al entregar (solo pedidos con correo) y devuelve puntos si se cancela un pedido con premio. Idempotente.
create function public.loyalty_on_order() returns trigger language plpgsql security definer set search_path = public as $$
declare em text := lower(nullif(btrim(new.data#>>'{customer,email}'), '')); st loyalty_settings; pts int;
begin
  if em is null then return new; end if;
  select * into st from loyalty_settings where id = 1;
  if new.status = 'delivered' and old.status is distinct from 'delivered' and st.enabled then
    pts := floor(greatest(0, (new.data#>>'{totals,subtotal}')::int - coalesce((new.data#>>'{totals,discount}')::int, 0)) / st.pesos_per_point);
    insert into loyalty_ledger (email, order_id, kind, points, note) values (em, new.id, 'earn', pts, 'Compra entregada') on conflict do nothing;
  elsif new.status = 'cancelled' and new.data#>>'{loyalty,points}' is not null then
    insert into loyalty_ledger (email, order_id, kind, points, note)
      values (em, new.id, 'refund', (new.data#>>'{loyalty,points}')::int, 'Pedido cancelado: puntos devueltos') on conflict do nothing;
  end if;
  return new;
end $$;
create trigger orders_loyalty after update of status on public.orders for each row execute function public.loyalty_on_order();

-- ============ Cuenta de cliente (Supabase Auth): ver puntos y canjear ============
-- El cliente se registra con Supabase Auth (correo + contraseña). Su correo verificado (auth.jwt) es su llave de puntos.
-- Conviene activar "Confirm email" en Authentication > Providers > Email para que nadie use el correo de otro.

create function public.my_loyalty() returns jsonb language plpgsql stable security definer set search_path = public as $$
declare em text := lower(auth.jwt()->>'email');
begin
  if em is null then raise exception 'Inicia sesión'; end if;
  return jsonb_build_object(
    'balance', coalesce((select sum(points) from loyalty_ledger where lower(email) = em), 0),
    'history', coalesce((select jsonb_agg(h) from (select kind, points, note, created_at from loyalty_ledger where lower(email) = em order by id desc limit 10) h), '[]'::jsonb),
    'config', (select to_jsonb(s) - 'id' from loyalty_settings s where id = 1),
    'rewards', coalesce((select jsonb_agg(to_jsonb(r) order by r.cost) from loyalty_rewards r where r.active), '[]'::jsonb));
end $$;

-- Canje: se llama justo después de create_order. Valida todo en el servidor y ajusta los totales del pedido.
create function public.apply_reward(p_order_id text, p_reward_id text) returns jsonb language plpgsql security definer set search_path = public as $$
declare em text := lower(auth.jwt()->>'email'); o orders; st loyalty_settings; r loyalty_rewards;
        sub int; prev int; del int; rate numeric; raw numeric; d int; tot int; bal int;
begin
  if em is null then raise exception 'Inicia sesión para canjear puntos'; end if;
  select * into o from orders where id = p_order_id for update;
  if not found or lower(o.data#>>'{customer,email}') is distinct from em then raise exception 'Ese pedido no es tuyo'; end if;
  if o.status <> 'new' or o.data->'loyalty' is not null or o.data#>>'{payment,status}' <> 'pending' then raise exception 'Este pedido ya no admite premios'; end if;
  select * into st from loyalty_settings where id = 1;
  if not st.enabled then raise exception 'El programa de puntos está en pausa'; end if;
  select * into r from loyalty_rewards where id = p_reward_id and active;
  if not found then raise exception 'Ese premio no está disponible'; end if;
  sub := (o.data#>>'{totals,subtotal}')::int - coalesce((o.data#>>'{totals,discount}')::int, 0); -- base: con promociones
  prev := coalesce((o.data#>>'{totals,discount}')::int, 0); del := (o.data#>>'{totals,delivery}')::int; rate := (o.data#>>'{totals,impoconsumoRate}')::numeric;
  if sub < r.min_subtotal then raise exception 'Este premio pide un pedido mínimo de %', r.min_subtotal; end if;
  select coalesce(sum(points), 0) into bal from loyalty_ledger where lower(email) = em;
  if bal < r.cost then raise exception 'No tienes puntos suficientes'; end if;
  raw := case when r.type = 'pct' then sub * r.value / 100.0 else r.value end;
  raw := least(raw, sub, sub * st.max_discount_pct / 100.0);
  if st.max_discount_cop > 0 then raw := least(raw, st.max_discount_cop); end if;
  if r.type = 'pct' and r.cap_cop > 0 then raw := least(raw, r.cap_cop); end if;
  d := floor(raw / 100) * 100;
  if d <= 0 then raise exception 'El premio no aplica a este pedido'; end if;
  tot := sub + del - d;  -- sub ya viene neto de promociones
  insert into loyalty_ledger (email, order_id, kind, points, note) values (em, o.id, 'redeem', -r.cost, r.name);
  update orders set total = tot, updated_at = now(), data = jsonb_set(jsonb_set(o.data, '{totals}', (o.data->'totals') ||
      jsonb_build_object('discount', prev + d, 'total', tot, 'impoconsumoIncluded', round(tot * rate / (1 + rate)))),
      '{loyalty}', jsonb_build_object('rewardId', r.id, 'rewardName', r.name, 'points', r.cost, 'discount', d))
    where id = o.id;
  return jsonb_build_object('ok', true, 'discount', d, 'total', tot, 'balance', bal - r.cost);
end $$;

revoke execute on function public.my_loyalty(), public.apply_reward(text, text) from public, anon;
grant execute on function public.my_loyalty(), public.apply_reward(text, text) to authenticated;
-- Los ajustes manuales del dueño: insert en loyalty_ledger con kind 'adjust' (política solo admin).
create policy ll_admin_adjust on public.loyalty_ledger for insert to authenticated
  with check (kind = 'adjust' and exists (select 1 from public.staff s where s.user_id = auth.uid() and s.role = 'admin'));
