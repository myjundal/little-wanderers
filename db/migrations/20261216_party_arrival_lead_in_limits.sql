begin;

select pg_advisory_xact_lock(hashtextextended('party-open-play-calendar', 0));

-- Four children in the first lead-in hour; three in later arrival windows
-- until the relevant party ends. Normal capacities and bookings are retained.
create or replace function public.apply_party_open_play_capacity()
returns trigger language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  arrival_time time := (new.starts_at at time zone 'America/New_York')::time;
  arrival_date date := (new.starts_at at time zone 'America/New_York')::date;
  party_limit integer;
begin
  if new.ends_at <= statement_timestamp() then return new; end if;
  if tg_op = 'UPDATE' then
    if old.party_base_capacity_children is not null
      and new.capacity_children is distinct from old.capacity_children then
      new.party_base_capacity_children := new.capacity_children;
    end if;
  end if;

  select min(case
    when (p.start_time at time zone 'America/New_York')::time < time '13:00'
      and arrival_time >= time '09:00'
      then case when arrival_time < time '10:00' then 4 else 3 end
    when (p.start_time at time zone 'America/New_York')::time >= time '13:00'
      and arrival_time >= time '14:00'
      then case when arrival_time < time '15:00' then 4 else 3 end
    end) into party_limit
  from public.party_bookings p
  where p.status in ('pending', 'confirmed', 'early_access_hold')
    and (p.start_time at time zone 'America/New_York')::date = arrival_date
    and p.end_time > new.starts_at;

  if party_limit is not null then
    new.party_base_capacity_children := coalesce(new.party_base_capacity_children, new.capacity_children);
    new.capacity_children := least(new.party_base_capacity_children, party_limit);
  elsif new.party_base_capacity_children is not null then
    new.capacity_children := new.party_base_capacity_children;
    new.party_base_capacity_children := null;
  end if;
  return new;
end;
$$;

create or replace function public.sync_party_open_play_capacity()
returns trigger language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  old_start timestamptz;
  new_start timestamptz;
begin
  if tg_op <> 'INSERT' then old_start := old.start_time; end if;
  if tg_op <> 'DELETE' then new_start := new.start_time; end if;
  update public.open_play_reservation_slots s
  set capacity_children = s.capacity_children
  where s.ends_at > statement_timestamp()
    and ((s.starts_at at time zone 'America/New_York')::date = (old_start at time zone 'America/New_York')::date
      or (s.starts_at at time zone 'America/New_York')::date = (new_start at time zone 'America/New_York')::date);
  return null;
end;
$$;

update public.open_play_reservation_slots
set capacity_children = capacity_children
where ends_at > statement_timestamp();

commit;
