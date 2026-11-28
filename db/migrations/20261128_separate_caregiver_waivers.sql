begin;

-- Keep independent signed originals. Every current child needs valid coverage,
-- which may be provided by a different caregiver's waiver in this household.
create or replace function public.family_has_current_waivers(p_household uuid,p_version text)
returns boolean language sql stable security definer set search_path=public as $$
  select exists (
    select 1 from waivers w where w.household_id=p_household
      and w.waiver_version=p_version and w.signed_at<=now() and w.waiver_expires_at>now()
      and length(trim(w.electronic_signature))>=2
  ) and not exists (
    select 1 from people child where child.household_id=p_household and child.role='child'
      and not exists (
        select 1 from waivers w where w.household_id=p_household
          and w.waiver_version=p_version and w.signed_at<=now() and w.waiver_expires_at>now()
          and length(trim(w.electronic_signature))>=2
          and child.id=any(coalesce(w.covered_person_ids,'{}'::uuid[]))
      )
  );
$$;
revoke all on function public.family_has_current_waivers(uuid,text) from public,anon,authenticated;
grant execute on function public.family_has_current_waivers(uuid,text) to service_role;

-- Preserve the installed signature and all staff, payment, membership, price,
-- duplicate and occupancy behavior. Refuse unknown definitions atomically.
do $patch$
declare installed record; definition text; old_guard text:=$guard$  if not exists (
    select 1 from public.waivers w where w.household_id=person.household_id
    and w.waiver_version=p_waiver_version and w.signed_at <= now() and w.waiver_expires_at > now()
    and length(trim(w.electronic_signature)) >= 2
    and not exists (select 1 from public.people child where child.household_id=person.household_id and child.role='child' and not (child.id=any(coalesce(w.covered_person_ids,'{}'::uuid[]))))
  )$guard$; patched integer:=0;
begin
  for installed in select p.oid from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='checkin_person' loop
    definition:=pg_get_functiondef(installed.oid);
    if position('public.family_has_current_waivers(person.household_id,p_waiver_version)' in definition)>0 then patched:=patched+1;continue;end if;
    if array_length(string_to_array(definition,old_guard),1)<>2 then raise exception 'Unrecognized check-in waiver guard; no changes applied. Review the installed definition first.';end if;
    definition:=replace(definition,old_guard,'  if not public.family_has_current_waivers(person.household_id,p_waiver_version)');
    execute definition;
    patched:=patched+1;
  end loop;
  if patched<>1 then raise exception 'Expected exactly one installed check-in function; no changes applied.';end if;
end;
$patch$;
notify pgrst, 'reload schema';
commit;
