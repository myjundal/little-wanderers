begin;

-- Keep the owner's normal limit so a cancellation or move can restore it.
alter table public.open_play_reservation_slots
  add column if not exists party_base_capacity_children integer;

-- Lock before either table takes row locks. This also serializes a party booking
-- racing the creation of that day's arrival windows.
create or replace function public.lock_party_open_play_calendar()
returns trigger language plpgsql security definer set search_path = pg_catalog, public as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('party-open-play-calendar', 0));
  return null;
end;
$$;

create or replace function public.apply_party_open_play_capacity()
returns trigger language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  arrival_time time := (new.starts_at at time zone 'America/New_York')::time;
  has_party boolean;
begin
  -- Historical capacities and all reservation/attendance rows stay untouched.
  if new.ends_at <= statement_timestamp() then return new; end if;

  -- An explicit capacity edit changes the normal limit while the party cap
  -- remains in effect. Recomputations use capacity_children = capacity_children.
  if tg_op = 'UPDATE' then
    if old.party_base_capacity_children is not null
      and new.capacity_children is distinct from old.capacity_children then
      new.party_base_capacity_children := new.capacity_children;
    end if;
  end if;

  has_party := (arrival_time >= time '10:00' and arrival_time < time '13:00'
    or arrival_time >= time '15:00' and arrival_time < time '17:00')
    and exists (
      select 1 from public.party_bookings p
      where p.status in ('pending', 'confirmed', 'early_access_hold')
        and p.start_time < new.ends_at and p.end_time > new.starts_at
    );

  if has_party then
    new.party_base_capacity_children := coalesce(new.party_base_capacity_children, new.capacity_children);
    new.capacity_children := least(new.party_base_capacity_children, 3);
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
    and (s.party_base_capacity_children is not null
      or ((s.starts_at at time zone 'America/New_York')::time >= time '10:00'
        and (s.starts_at at time zone 'America/New_York')::time < time '13:00')
      or ((s.starts_at at time zone 'America/New_York')::time >= time '15:00'
        and (s.starts_at at time zone 'America/New_York')::time < time '17:00'))
    and ((s.starts_at < old_end and s.ends_at > old_start)
      or (s.starts_at < new_end and s.ends_at > new_start));
  return null;
end;
$$;

revoke all on function public.lock_party_open_play_calendar() from public, anon, authenticated;
revoke all on function public.apply_party_open_play_capacity() from public, anon, authenticated;
revoke all on function public.sync_party_open_play_capacity() from public, anon, authenticated;

drop trigger if exists lock_party_open_play_calendar on public.party_bookings;
create trigger lock_party_open_play_calendar
before insert or delete or update of start_time, end_time, status, is_private
on public.party_bookings for each statement execute function public.lock_party_open_play_calendar();

drop trigger if exists lock_party_open_play_calendar on public.open_play_reservation_slots;
create trigger lock_party_open_play_calendar
before insert or update or delete on public.open_play_reservation_slots
for each statement execute function public.lock_party_open_play_calendar();

drop trigger if exists apply_party_open_play_capacity on public.open_play_reservation_slots;
create trigger apply_party_open_play_capacity
before insert or update on public.open_play_reservation_slots
for each row execute function public.apply_party_open_play_capacity();

drop trigger if exists sync_party_open_play_capacity on public.party_bookings;
create trigger sync_party_open_play_capacity
after insert or delete or update of start_time, end_time, status, is_private
on public.party_bookings for each row execute function public.sync_party_open_play_capacity();

-- Apply the rule to existing parties as well as future inserts, without changing
-- slot status, total-person limits, notes, or any existing reservations.
update public.open_play_reservation_slots s
set capacity_children = capacity_children
where s.ends_at > statement_timestamp()
  and (s.party_base_capacity_children is not null
    or (((s.starts_at at time zone 'America/New_York')::time >= time '10:00'
      and (s.starts_at at time zone 'America/New_York')::time < time '13:00'
      or (s.starts_at at time zone 'America/New_York')::time >= time '15:00'
      and (s.starts_at at time zone 'America/New_York')::time < time '17:00')
      and exists (select 1 from public.party_bookings p
        where p.status in ('pending', 'confirmed', 'early_access_hold')
          and p.start_time < s.ends_at and p.end_time > s.starts_at)));

commit;
