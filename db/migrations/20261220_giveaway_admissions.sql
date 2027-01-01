begin;

-- One row is one owner-issued child admission. Never fabricate a payment,
-- reservation, attendance record, or membership for a giveaway.
create table if not exists public.giveaway_admissions (
  id uuid primary key default gen_random_uuid(),
  grant_key text not null unique,
  household_id uuid not null references public.households(id),
  environment text not null check (environment = 'production'),
  granted_at timestamptz not null default now(),
  granted_by uuid not null references auth.users(id),
  reason text not null check (length(trim(reason)) > 0),
  used_checkin_id uuid unique references public.checkins(id),
  used_at timestamptz,
  original_amount_cents integer check (original_amount_cents > 0),
  check ((used_checkin_id is null and used_at is null and original_amount_cents is null)
    or (used_checkin_id is not null and used_at is not null and original_amount_cents is not null))
);
create index if not exists giveaway_admissions_available_idx
  on public.giveaway_admissions(household_id, granted_at, id) where used_checkin_id is null;
alter table public.giveaway_admissions enable row level security;
revoke all on public.giveaway_admissions from public, anon, authenticated;
grant select, insert, update on public.giveaway_admissions to service_role;

create or replace function public.apply_giveaway_admission(p_checkin uuid, p_environment text)
returns boolean language plpgsql security definer set search_path = public as $$
declare
  family uuid;
  visit public.checkins%rowtype;
  person public.people%rowtype;
  ticket public.giveaway_admissions%rowtype;
  visit_day date;
begin
  if p_environment is distinct from 'production' then return false; end if;
  select household_id into family from public.checkins where id=p_checkin;
  if family is null or not exists (
    select 1 from public.giveaway_admissions where household_id=family and used_checkin_id is null
  ) then return false; end if;
  -- Same lock order as checkin_person. Concurrent scans share a finite balance.
  perform 1 from public.households where id=family for update;
  select * into visit from public.checkins where id=p_checkin for update;
  if visit.household_id is distinct from family or visit.payment_status is distinct from 'due'
    or visit.price_cents <= 0 or visit.square_order_id is not null or visit.admission_attempt_id is not null
    or visit.membership_applied or coalesce(visit.square_environment,'production') <> p_environment
    then return false; end if;
  select * into person from public.people where id=visit.person_id and household_id=family;
  visit_day := (visit.checked_in_at at time zone 'America/New_York')::date;
  -- Free infants, adults, historical entries and prepaid/member visits do not
  -- spend the award. December 5 age pricing includes children under 7 months.
  if person.role is distinct from 'child' or person.birthdate is null
    or visit_day is distinct from (now() at time zone 'America/New_York')::date
    or visit_day < (person.birthdate + interval '7 months')::date then return false; end if;
  if exists (
    select 1 from public.giveaway_admissions g join public.checkins c on c.id=g.used_checkin_id
    where g.household_id=family and c.person_id=person.id
      and (c.checked_in_at at time zone 'America/New_York')::date=visit_day
  ) then return false; end if;
  select * into ticket from public.giveaway_admissions
    where household_id=family and environment=p_environment and used_checkin_id is null
      and granted_at <= visit.checked_in_at
    order by granted_at,id limit 1 for update;
  if ticket.id is null then return false; end if;
  update public.giveaway_admissions set used_checkin_id=visit.id, used_at=now(),
    original_amount_cents=visit.price_cents where id=ticket.id;
  update public.checkins set price_cents=0, payment_status='covered',
    notes=concat_ws(E'\n',nullif(notes,''),'Giveaway admission included: '||ticket.grant_key)
    where id=visit.id;
  return true;
end;
$$;
revoke all on function public.apply_giveaway_admission(uuid,text) from public, anon, authenticated;
grant execute on function public.apply_giveaway_admission(uuid,text) to service_role;

-- Keep the installed waiver, duplicate, paid-pass and occupancy logic intact.
-- The prepaid-reservation insert trigger runs before this final benefit check.
do $patch$
declare installed record; definition text; patched integer := 0;
begin
  for installed in select p.oid,p.proargnames from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname='public' and p.proname='checkin_person'
  loop
    definition := pg_get_functiondef(installed.oid);
    if position('public.apply_giveaway_admission(checkin_id,p_environment)' in definition)>0 then
      patched:=patched+1; continue;
    end if;
    if not ('p_environment'=any(installed.proargnames))
      or array_length(string_to_array(definition,'insert into public.occupancy_events'),1)<>2
      or position('pay_status' in definition)=0 then
      raise exception 'Unrecognized check-in function; no changes applied.';
    end if;
    definition:=replace(definition,'insert into public.occupancy_events',
      'perform public.apply_giveaway_admission(checkin_id,p_environment);'
      ||E'\n  select c.price_cents,c.payment_status into amount,pay_status from public.checkins c where c.id=checkin_id;'
      ||E'\n  insert into public.occupancy_events');
    execute definition;
    patched:=patched+1;
  end loop;
  if patched<>1 then raise exception 'Expected one installed check-in function; no changes applied.'; end if;
end;
$patch$;
notify pgrst, 'reload schema';
commit;
