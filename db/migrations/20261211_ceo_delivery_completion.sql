-- Reporting job status only; no cron, data backfill, financial postings or permission expansion.
begin;
create table public.ceo_publication_state (
 run_key text primary key,
 source_revision integer not null check(source_revision>0),
 published_at timestamptz not null default now()
);
alter table public.ceo_publication_state enable row level security;
revoke all on public.ceo_publication_state from public,anon,authenticated,service_role;
grant select on public.ceo_publication_state to service_role;
create function public.ceo_pending_publications(p_limit integer default 10,p_report_version text default 'report-2.0.0') returns jsonb
language sql stable security definer set search_path=public as $$
 select coalesce(jsonb_agg(to_jsonb(pending)),'[]'::jsonb) from (
  select s.run_key,s.revision,s.report from ceo_report_snapshots s left join ceo_publication_state p using(run_key)
  where s.report->>'report_version'=p_report_version and p.source_revision is distinct from s.revision
  order by case when s.report->>'report_type' like 'daily_%' then 0 else 1 end,s.generated_at desc
  limit greatest(1,least(20,p_limit))
 ) pending;
$$;
create function public.ceo_finish_delivery(p_key text,p_token uuid,p_source_key text default null,p_source_revision integer default null) returns boolean
language plpgsql security definer set search_path=public as $$
begin
 if p_key not like 'delivery:%' and p_key not like 'staging:%' then raise exception 'Invalid delivery identity'; end if;
 if p_source_key is not null then
  perform 1 from ceo_report_snapshots where run_key=p_source_key and revision=p_source_revision for share;
  if not found then return false; end if;
 end if;
 update ceo_report_runs set status='succeeded',finished_at=now(),error_code=null,next_attempt_at=null
 where run_key=p_key and token=p_token and status='running' and lease_until>now();
 if not found then return false; end if;
 if p_source_key is not null then
  insert into ceo_publication_state(run_key,source_revision) values(p_source_key,p_source_revision)
  on conflict(run_key) do update set source_revision=excluded.source_revision,published_at=now();
 end if;
 return true;
end $$;
revoke all on function public.ceo_pending_publications(integer,text),public.ceo_finish_delivery(text,uuid,text,integer) from public,anon,authenticated;
grant execute on function public.ceo_pending_publications(integer,text),public.ceo_finish_delivery(text,uuid,text,integer) to service_role;
notify pgrst, 'reload schema';
commit;
