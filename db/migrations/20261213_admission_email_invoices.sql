begin;
-- A server-side email invoice uses the same admission lock and payment ledger as POS.
create or replace function public.prepare_admission_email_invoice(
  p_family uuid,p_day date,p_ids uuid[],p_user uuid,p_role text,p_environment text,p_location text,p_email text
) returns public.admission_pos_sales language plpgsql security definer set search_path=public as $$
declare sale admission_pos_sales; total integer; lines jsonb; prior jsonb;
begin
  perform pg_advisory_xact_lock(hashtext('little-wanderers-admission-pos'));
  if p_family is null or p_user is null or p_day is null or p_role is null or p_environment is null or p_ids is null or nullif(p_location,'') is null
    or p_environment not in ('sandbox','production') or p_role not in ('owner','admin','staff')
    or p_day > (now() at time zone 'America/New_York')::date
    or (p_role='staff' and p_day<>(now() at time zone 'America/New_York')::date)
    or p_email is null or length(p_email)>254 or p_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
    or cardinality(p_ids) not between 1 and 30 or cardinality(p_ids)<>(select count(distinct x) from unnest(p_ids) x) then
    raise exception 'Choose a family, date, email and unpaid admission';
  end if;
  perform 1 from households where id=p_family for update;
  if not found then raise exception 'Family not found'; end if;
  perform 1 from checkins where id=any(p_ids) for update;
  if (select count(*) from checkins c join people p on p.id=c.person_id where c.id=any(p_ids)
    and p.household_id=p_family and p.role='child' and c.payment_status='due' and c.price_cents>0
    and not coalesce(c.membership_applied,false) and c.square_order_id is null
    and (c.square_environment is null or c.square_environment=p_environment)
    and (c.checked_in_at at time zone 'America/New_York')::date=p_day)<>cardinality(p_ids) then
    raise exception 'Admission changed; refresh before invoicing';
  end if;
  if (select count(distinct person_id) from checkins where id=any(p_ids))<>cardinality(p_ids) then raise exception 'Duplicate child visits need owner review'; end if;
  -- Bill the whole eligible family/day once, never just one sibling by accident.
  if (select count(*) from checkins c join people p on p.id=c.person_id where p.household_id=p_family and p.role='child'
    and c.payment_status='due' and c.price_cents>0 and (c.checked_in_at at time zone 'America/New_York')::date=p_day)<>cardinality(p_ids) then
    raise exception 'Family admission changed; refresh the complete family';
  end if;
  select * into sale from admission_pos_sales where environment=p_environment and status='open' and checkin_ids && p_ids limit 1;
  if found then
    select notes::jsonb into prior from membership_events where id=sale.id and action='admission_email_invoice';
    if sale.checkin_ids @> p_ids and p_ids @> sale.checkin_ids and prior->>'email'=p_email
      and prior->>'visit_date'=p_day::text and prior->>'household_id'=p_family::text
      and sale.amount_cents=(select sum(price_cents) from checkins where id=any(p_ids))
      and not exists(select 1 from jsonb_array_elements(prior->'lines') line join checkins c on c.id=(line->>'checkin_id')::uuid where c.price_cents<>(line->>'amount_cents')::integer) then return sale; end if;
    raise exception 'A Square payment is already in progress; reconcile it before sending an invoice';
  end if;
  select sum(c.price_cents),jsonb_agg(jsonb_build_object('checkin_id',c.id,'name',concat_ws(' ',p.first_name,p.last_name),'amount_cents',c.price_cents) order by c.id)
    into total,lines from checkins c join people p on p.id=c.person_id where c.id=any(p_ids);
  insert into admission_pos_sales(environment,location_id,created_by_user_id,checkin_ids,amount_cents,launched_at)
    values(p_environment,p_location,p_user,p_ids,total,now()) returning * into sale;
  insert into membership_events(id,household_id,action,created_by_user_id,created_by_role,notes)
    values(sale.id,p_family,'admission_email_invoice',p_user,p_role,jsonb_build_object('version',1,'sale_id',sale.id,
      'household_id',p_family,'visit_date',p_day,'due_date',(now() at time zone 'America/New_York')::date,
      'email',p_email,'amount_cents',total,'environment',p_environment,'location_id',p_location,'lines',lines,'state','prepared')::text);
  return sale;
end $$;
revoke all on function public.prepare_admission_email_invoice(uuid,date,uuid[],uuid,text,text,text,text) from public,anon,authenticated;
grant execute on function public.prepare_admission_email_invoice(uuid,date,uuid[],uuid,text,text,text,text) to service_role;

-- A payable invoice cannot be released through the native POS recovery button.
create or replace function public.cancel_admission_pos_after_review(p_id uuid,p_user uuid)
returns void language plpgsql security definer set search_path=public as $$
declare sale admission_pos_sales;
begin
  perform pg_advisory_xact_lock(hashtext('little-wanderers-admission-pos'));
  select * into strict sale from admission_pos_sales where id=p_id for update;
  if sale.created_by_user_id is distinct from p_user then raise exception 'POS sale belongs to another operator'; end if;
  if sale.status='cancelled' then return; end if;
  if exists(select 1 from membership_events where id=p_id and action='admission_email_invoice') then
    raise exception 'This email invoice is still linked. Review its invoice before collecting again';
  end if;
  if sale.status<>'open' or sale.launched_at is null or sale.launched_at>now()-interval '60 seconds' then raise exception 'Check Square and wait one minute before resetting this checkout'; end if;
  if exists(select 1 from checkins where id=any(sale.checkin_ids) and payment_status<>'due') then raise exception 'Admission payment changed; refresh first'; end if;
  update admission_pos_sales set status='cancelled',cancelled_at=now(),cancelled_by_user_id=p_user where id=p_id;
end $$;
notify pgrst,'reload schema';
commit;
