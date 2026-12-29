begin;

select pg_advisory_xact_lock(hashtextextended('party-open-play-calendar', 0));

-- Owner-approved midday increase. Party restrictions continue to override these
-- normal limits, including their saved restoration capacities after cancellation.
create or replace function public.default_open_play_capacity(p_start timestamptz)
returns integer language sql immutable set search_path = pg_catalog, public as $$
  select case
    when (p_start at time zone 'America/New_York')::date < date '2026-12-29' then 6
    when extract(hour from p_start at time zone 'America/New_York')::integer not between 9 and 16 then 6
    when extract(isodow from p_start at time zone 'America/New_York') in (6,7)
      then (array[10,10,9,8,8,8,7,7])[extract(hour from p_start at time zone 'America/New_York')::integer - 8]
    else (array[10,10,9,8,8,8,6,6])[extract(hour from p_start at time zone 'America/New_York')::integer - 8]
  end;
$$;

create temporary table midday_capacity_before on commit drop as
  select * from public.open_play_reservation_slots;
create temporary table midday_reservations_before on commit drop as
  select * from public.open_play_reservations;

-- Only migrate the prior recognized default. Preserve explicit custom limits,
-- closed/hidden slots (including January 3), completed windows and all bookings.
update public.open_play_reservation_slots s
set party_base_capacity_children = case when s.party_base_capacity_children is not null
      then public.default_open_play_capacity(s.starts_at) else null end,
    capacity_children = case when s.party_base_capacity_children is not null
      then s.capacity_children else public.default_open_play_capacity(s.starts_at) end
where (s.starts_at at time zone 'America/New_York')::date >= date '2026-12-29'
  and s.ends_at > statement_timestamp()
  and extract(hour from s.starts_at at time zone 'America/New_York') between 11 and 14
  and extract(minute from s.starts_at at time zone 'America/New_York') = 0
  and s.ends_at = s.starts_at + interval '1 hour'
  and s.is_soft_opening and s.status = 'open'
  and coalesce(s.party_base_capacity_children,s.capacity_children) =
    case when extract(isodow from s.starts_at at time zone 'America/New_York') in (6,7)
      then (array[8,8,7,7])[extract(hour from s.starts_at at time zone 'America/New_York')::integer - 10]
      else (array[7,6,6,6])[extract(hour from s.starts_at at time zone 'America/New_York')::integer - 10] end
  and coalesce(s.party_base_capacity_children,s.capacity_children) <> public.default_open_play_capacity(s.starts_at);

do $$
begin
  if exists (
    (select to_jsonb(r) from public.open_play_reservations r except select to_jsonb(r) from midday_reservations_before r)
    union all
    (select to_jsonb(r) from midday_reservations_before r except select to_jsonb(r) from public.open_play_reservations r)
  ) then raise exception 'Midday capacity update unexpectedly changed reservations'; end if;
  if exists (
    select 1 from public.open_play_reservation_slots a join midday_capacity_before b using(id)
    where (to_jsonb(a)-'capacity_children'-'party_base_capacity_children'-'updated_at')
      is distinct from (to_jsonb(b)-'capacity_children'-'party_base_capacity_children'-'updated_at')
      or ((b.status <> 'open' or b.ends_at <= statement_timestamp()
        or (b.starts_at at time zone 'America/New_York')::date < date '2026-12-29'
        or extract(hour from b.starts_at at time zone 'America/New_York') not between 11 and 14)
        and to_jsonb(a) is distinct from to_jsonb(b))
  ) then raise exception 'Midday capacity update unexpectedly changed other slot settings'; end if;
end;
$$;

notify pgrst, 'reload schema';
commit;
