-- Encuestas: exige un pedido real y solo una encuesta por pedido (evita spam y duplicados).
create unique index if not exists surveys_one_per_order on public.surveys (order_id) where order_id is not null;

create or replace function public.submit_survey(p_order_id text, p_rating int, p_comment text default null,
                                                p_data jsonb default '{}') returns jsonb
language plpgsql security definer set search_path = public as
$$
begin
  if p_rating is null or p_rating not between 1 and 5 then
    return jsonb_build_object('ok', false, 'error', 'bad_rating');
  end if;
  if p_order_id is null or not exists (select 1 from orders where id = p_order_id) then
    return jsonb_build_object('ok', false, 'error', 'unknown_order');
  end if;
  if exists (select 1 from surveys where order_id = p_order_id) then
    return jsonb_build_object('ok', false, 'error', 'already_answered');
  end if;
  insert into surveys (order_id, rating, comment, data)
    values (p_order_id, p_rating, left(p_comment, 1000), coalesce(p_data, '{}'));
  return jsonb_build_object('ok', true);
end
$$;
