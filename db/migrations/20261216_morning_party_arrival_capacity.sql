begin;

select pg_advisory_xact_lock(hashtextextended('party-open-play-calendar', 0));

-- Morning arrivals can stay until the party, so limit the lead-in from 9 AM.
-- Afternoon overlap rules remain at three children per arrival window.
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

  if arrival_time >= time '09:00' and arrival_time < time '13:00'
    and exists (select 1 from public.party_bookings p
      where p.status in ('pending', 'confirmed', 'early_access_hold')
        and (p.start_time at time zone 'America/New_York')::date = arrival_date
        and (p.start_time at time zone 'America/New_York')::time < time '13:00'
        and p.end_time > new.starts_at) then
    party_limit := 4;
  elsif arrival_time >= time '15:00' and arrival_time < time '17:00'
    and exists (select 1 from public.party_bookings p
      where p.status in ('pending', 'confirmed', 'early_access_hold')
        and p.start_time < new.ends_at and p.end_time > new.starts_at) then
    party_limit := 3;
  end if;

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
  old_end timestamptz;
  new_start timestamptz;
  new_end timestamptz;
begin
  if tg_op <> 'INSERT' then old_start := old.start_time; old_end := old.end_time; end if;
  if tg_op <> 'DELETE' then new_start := new.start_time; new_end := new.end_time; end if;
  update public.open_play_reservation_slots s
  set capacity_children = s.capacity_children
  where s.ends_at > statement_timestamp()
    and (
      ((s.starts_at at time zone 'America/New_York')::time >= time '09:00'
        and (s.starts_at at time zone 'America/New_York')::time < time '13:00'
        and ((s.starts_at at time zone 'America/New_York')::date = (old_start at time zone 'America/New_York')::date
          or (s.starts_at at time zone 'America/New_York')::date = (new_start at time zone 'America/New_York')::date))
      or ((s.party_base_capacity_children is not null
        or ((s.starts_at at time zone 'America/New_York')::time >= time '15:00'
          and (s.starts_at at time zone 'America/New_York')::time < time '17:00'))
        and ((s.starts_at < old_end and s.ends_at > old_start)
          or (s.starts_at < new_end and s.ends_at > new_start)))
    );
  return null;
end;
$$;

-- Reuse saved normal capacities, retaining reservations even above the new cap.
update public.open_play_reservation_slots
set capacity_children = capacity_children
where ends_at > statement_timestamp()
  and (starts_at at time zone 'America/New_York')::time >= time '09:00'
  and (starts_at at time zone 'America/New_York')::time < time '13:00';

commit;
