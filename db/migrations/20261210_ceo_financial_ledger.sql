-- Additive reporting subledger only. Does not create jobs or alter payments/payroll/bank records.
begin;
create table public.ceo_finance_revisions (
 revision bigint generated always as identity primary key,
 parent_hash text,
 content_hash text not null unique check(content_hash ~ '^[a-f0-9]{64}$'),
 dataset jsonb not null,
 created_at timestamptz not null default now()
);
alter table public.ceo_finance_revisions enable row level security;
revoke all on public.ceo_finance_revisions from public,anon,authenticated;
grant select on public.ceo_finance_revisions to service_role;
revoke all on sequence public.ceo_finance_revisions_revision_seq from public,anon,authenticated,service_role;
create function public.ceo_finance_no_mutation() returns trigger language plpgsql as $$ begin raise exception 'Financial revisions are immutable'; end $$;
create trigger ceo_finance_immutable before update or delete on public.ceo_finance_revisions for each row execute function public.ceo_finance_no_mutation();
create function public.ceo_save_finance_revision(p_parent_hash text,p_hash text,p_dataset jsonb) returns bigint language plpgsql security definer set search_path=public as $$
declare prior ceo_finance_revisions; result bigint; old_entry jsonb; new_entry jsonb; begin
 perform pg_advisory_xact_lock(hashtext('ceo-finance-revision'));
 select revision into result from ceo_finance_revisions where content_hash=p_hash;
 if found then return result; end if;
 select * into prior from ceo_finance_revisions order by revision desc limit 1;
 if prior.content_hash is distinct from p_parent_hash then raise exception 'Financial revision conflict'; end if;
 -- All verified economic events remain byte-equivalent in subsequent snapshots.
 for old_entry in select value from jsonb_array_elements(coalesce(prior.dataset->'journals','[]'::jsonb)) loop
  if old_entry->>'status'='verified' then
   select value into new_entry from jsonb_array_elements(p_dataset->'journals') where value->>'id'=old_entry->>'id';
   if new_entry is distinct from old_entry then raise exception 'Verified journals require explicit reversal and replacement'; end if;
  end if;
 end loop;
 for old_entry in select value from jsonb_array_elements(coalesce(prior.dataset->'documents','[]'::jsonb)) loop
  if (old_entry->>'verified')::boolean then
   select value into new_entry from jsonb_array_elements(p_dataset->'documents') where value->>'id'=old_entry->>'id';
   if new_entry is distinct from old_entry then raise exception 'Verified evidence documents are immutable'; end if;
  end if;
 end loop;
 insert into ceo_finance_revisions(parent_hash,content_hash,dataset) values(p_parent_hash,p_hash,p_dataset) returning revision into result;
 return result;
end $$;
revoke all on function public.ceo_save_finance_revision(text,text,jsonb),public.ceo_finance_no_mutation() from public,anon,authenticated;
grant execute on function public.ceo_save_finance_revision(text,text,jsonb) to service_role;
commit;
