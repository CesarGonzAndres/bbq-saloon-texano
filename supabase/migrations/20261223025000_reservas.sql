-- Reservas de mesa (OPCIONAL, apagadas por defecto). No toca create_order ni otras funciones existentes.
-- Configuración en settings.key = 'reservations'. Si enabled = false, el sitio no muestra nada y la base rechaza reservas.

create table if not exists public.reservations (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  name text not null,
  phone text not null,
  email text,
  party int not null check (party between 1 and 50),
  starts_at timestamptz not null,
  notes text,
  status text not null default 'pending' check (status in ('pending','confirmed','cancelled','seated','no_show')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists reservations_starts_idx on public.reservations (starts_at);
alter table public.reservations enable row level security;

drop policy if exists reservations_read on public.reservations;
create policy reservations_read on public.reservations for select to authenticated
  using (public.staff_role() in ('admin', 'caja'));
-- Sin políticas de insert/update: todo pasa por las funciones de abajo.

insert into public.settings (key, value) values ('reservations', jsonb_build_object(
  'enabled', false,
  'days', jsonb_build_array(0,1,2,3,4,5,6),
  'open', '12:00', 'close', '20:00',
  'slotMinutes', 30, 'durationMinutes', 90,
  'capacityPerSlot', 20, 'maxParty', 10,
  'minLeadMinutes', 120, 'maxDaysAhead', 14,
  'notice', 'Tu reserva queda pendiente hasta que el restaurante la confirme.'
)) on conflict (key) do nothing;

-- Horarios disponibles de un día (público). Vacío si las reservas están apagadas.
create or replace function public.get_reservation_slots(p_date date, p_party int default 1) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  c jsonb := (select value from settings where key = 'reservations');
  slot int := coalesce((c->>'slotMinutes')::int, 30);
  dur int := coalesce((c->>'durationMinutes')::int, 90);
  cap int := coalesce((c->>'capacityPerSlot')::int, 20);
  lead int := coalesce((c->>'minLeadMinutes')::int, 120);
  ahead int := coalesce((c->>'maxDaysAhead')::int, 14);
  o int; cl int; m int; ts timestamptz; used int; res jsonb := '[]'::jsonb;
begin
  if c is null or coalesce((c->>'enabled')::boolean, false) is not true then return '[]'::jsonb; end if;
  if p_date < (now() at time zone 'America/Bogota')::date or p_date > (now() at time zone 'America/Bogota')::date + ahead then return '[]'::jsonb; end if;
  if not (c->'days') @> to_jsonb(extract(dow from p_date)::int) then return '[]'::jsonb; end if;
  o := split_part(c->>'open', ':', 1)::int * 60 + split_part(c->>'open', ':', 2)::int;
  cl := split_part(c->>'close', ':', 1)::int * 60 + split_part(c->>'close', ':', 2)::int;
  m := o;
  while m + slot <= cl loop
    ts := (p_date::timestamp + make_interval(mins => m)) at time zone 'America/Bogota';
    if ts >= now() + make_interval(mins => lead) then
      select coalesce(sum(party), 0) into used from reservations
        where status in ('pending','confirmed','seated')
          and starts_at > ts - make_interval(mins => dur) and starts_at < ts + make_interval(mins => dur);
      if cap - used >= greatest(p_party, 1) then
        res := res || jsonb_build_object('time', to_char(m / 60, 'FM00') || ':' || to_char(m % 60, 'FM00'), 'iso', ts, 'left', cap - used);
      end if;
    end if;
    m := m + slot;
  end loop;
  return res;
end $$;

-- Crear una reserva (público, validada en la base).
create or replace function public.create_reservation(p_name text, p_phone text, p_party int, p_starts_at timestamptz, p_notes text default null, p_email text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  c jsonb := (select value from settings where key = 'reservations');
  ph text := regexp_replace(coalesce(p_phone, ''), '\D', '', 'g');
  maxp int := coalesce((c->>'maxParty')::int, 10);
  d date; ok boolean := false; s jsonb; rid uuid; cd text;
begin
  if c is null or coalesce((c->>'enabled')::boolean, false) is not true then
    return jsonb_build_object('ok', false, 'errors', jsonb_build_array(jsonb_build_object('code','disabled','message','Las reservas no están disponibles')));
  end if;
  if length(ph) = 12 and left(ph, 2) = '57' then ph := substr(ph, 3); end if;
  if length(trim(coalesce(p_name,''))) < 2 then return jsonb_build_object('ok', false, 'errors', jsonb_build_array(jsonb_build_object('code','bad_name','message','Falta el nombre'))); end if;
  if ph !~ '^3\d{9}$' then return jsonb_build_object('ok', false, 'errors', jsonb_build_array(jsonb_build_object('code','bad_phone','message','Celular colombiano de 10 dígitos que empiece por 3'))); end if;
  if p_party is null or p_party < 1 or p_party > maxp then return jsonb_build_object('ok', false, 'errors', jsonb_build_array(jsonb_build_object('code','bad_party','message','Grupos de 1 a ' || maxp || ' personas'))); end if;
  d := (p_starts_at at time zone 'America/Bogota')::date;
  s := public.get_reservation_slots(d, p_party);
  select exists(select 1 from jsonb_array_elements(s) e where (e->>'iso')::timestamptz = p_starts_at) into ok;
  if not ok then return jsonb_build_object('ok', false, 'errors', jsonb_build_array(jsonb_build_object('code','slot_unavailable','message','Ese horario ya no está disponible; elige otro'))); end if;
  if (select count(*) from reservations where phone = ph and starts_at > now() and status in ('pending','confirmed')) >= 3 then
    return jsonb_build_object('ok', false, 'errors', jsonb_build_array(jsonb_build_object('code','too_many','message','Ya tienes varias reservas pendientes con este celular')));
  end if;
  cd := 'R-' || upper(substr(md5(random()::text), 1, 5));
  insert into reservations (code, name, phone, email, party, starts_at, notes)
    values (cd, left(trim(p_name), 80), ph, nullif(left(trim(coalesce(p_email,'')), 120), ''), p_party, p_starts_at, nullif(left(trim(coalesce(p_notes,'')), 280), ''))
    returning id into rid;
  return jsonb_build_object('ok', true, 'code', cd);
end $$;

-- Cambiar estado (admin y caja).
create or replace function public.patch_reservation(p_id uuid, p_status text) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  if public.staff_role() not in ('admin', 'caja') then raise exception 'sin permiso'; end if;
  if p_status not in ('pending','confirmed','cancelled','seated','no_show') then raise exception 'estado inválido'; end if;
  update reservations set status = p_status, updated_at = now() where id = p_id;
  return jsonb_build_object('ok', true);
end $$;

revoke all on function public.get_reservation_slots(date, int), public.create_reservation(text, text, int, timestamptz, text, text), public.patch_reservation(uuid, text) from public;
grant execute on function public.get_reservation_slots(date, int), public.create_reservation(text, text, int, timestamptz, text, text) to anon, authenticated;
grant execute on function public.patch_reservation(uuid, text) to authenticated;
