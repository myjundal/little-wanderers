begin;

select pg_advisory_xact_lock(hashtextextended('party-open-play-calendar', 0));

-- Owner-approved normal arrival policy, effective December 29 Eastern.
-- Party lead-in/overlap limits and private-party rules remain authoritative.
create or replace function public.default_open_play_capacity(p_start timestamptz)
returns integer language sql immutable set search_path = pg_catalog, public as $$
  select case
    when (p_start at time zone 'America/New_York')::date < date '2026-12-29' then 6
    when extract(hour from p_start at time zone 'America/New_York')::integer not between 9 and 16 then 6
    when extract(isodow from p_start at time zone 'America/New_York') in (6,7)
      then (array[10,10,8,8,7,7,7,7])[extract(hour from p_start at time zone 'America/New_York')::integer - 8]
    else (array[10,10,7,6,6,6,6,6])[extract(hour from p_start at time zone 'America/New_York')::integer - 8]
  end;
$$;

create or replace function public.apply_open_play_default_capacity()
returns trigger language plpgsql set search_path = pg_catalog, public as $$
begin
  if new.capacity_children is null then
    new.capacity_children := public.default_open_play_capacity(new.starts_at);
  end if;
  return new;
end;
$$;
revoke all on function public.apply_open_play_default_capacity() from public, anon, authenticated;

-- A row-aware default is required; PostgreSQL column defaults cannot read starts_at.
-- Alphabetical trigger ordering sets the normal default before party caps apply.
alter table public.open_play_reservation_slots alter column capacity_children drop default;
drop trigger if exists apply_open_play_default_capacity on public.open_play_reservation_slots;
create trigger apply_open_play_default_capacity
before insert on public.open_play_reservation_slots
for each row execute function public.apply_open_play_default_capacity();

-- Update only recognized legacy normal values on published future hourly slots.
-- Explicit special values, closed/hidden windows and history are untouched.
-- Updating the saved party base restores the new normal policy on cancellation.
create temporary table capacity_policy_before on commit drop as
  select * from public.open_play_reservation_slots;
create temporary table capacity_bookings_before on commit drop as
  select * from public.open_play_reservations;

update public.open_play_reservation_slots s
set party_base_capacity_children = case when s.party_base_capacity_children is not null
      then public.default_open_play_capacity(s.starts_at) else null end,
    capacity_children = case when s.party_base_capacity_children is not null
      then s.capacity_children else public.default_open_play_capacity(s.starts_at) end
where (s.starts_at at time zone 'America/New_York')::date >= date '2026-12-29'
  and extract(hour from s.starts_at at time zone 'America/New_York') between 9 and 16
  and extract(minute from s.starts_at at time zone 'America/New_York') = 0
  and s.ends_at = s.starts_at + interval '1 hour'
  and s.is_soft_opening and s.status = 'open'
  and (coalesce(s.party_base_capacity_children,s.capacity_children) = 6
    or (extract(hour from s.starts_at at time zone 'America/New_York') = 9
      and coalesce(s.party_base_capacity_children,s.capacity_children) = 8))
  and coalesce(s.party_base_capacity_children,s.capacity_children) <> public.default_open_play_capacity(s.starts_at);

-- Verify preservation within the same transaction, including all reservations.
do $$
begin
  if exists (
    (select to_jsonb(r) from public.open_play_reservations r except select to_jsonb(r) from capacity_bookings_before r)
    union all
    (select to_jsonb(r) from capacity_bookings_before r except select to_jsonb(r) from public.open_play_reservations r)
  ) then raise exception 'Capacity update unexpectedly changed reservations'; end if;
  if exists (
    select 1 from public.open_play_reservation_slots a join capacity_policy_before b using(id)
    where (to_jsonb(a)-'capacity_children'-'party_base_capacity_children'-'updated_at')
      is distinct from (to_jsonb(b)-'capacity_children'-'party_base_capacity_children'-'updated_at')
      or ((b.status <> 'open' or (b.starts_at at time zone 'America/New_York')::date < date '2026-12-29')
        and to_jsonb(a) is distinct from to_jsonb(b))
  ) then raise exception 'Capacity update unexpectedly changed other slot settings'; end if;
end;
$$;

notify pgrst, 'reload schema';
commit;
