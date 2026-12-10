-- Schema only. No source backfills, schedule activation, customer messages or business setting changes.
begin;
create table public.ceo_config (id boolean primary key default true check(id), config jsonb not null default '{"targets":{},"approved":false,"schedules_enabled":false,"definitions_approved":false,"location":"Primary location"}', updated_at timestamptz not null default now());
insert into public.ceo_config(id) values(true);
create table public.ceo_daily_facts (date date not null, version text not null, fact jsonb not null, generated_at timestamptz not null default now(), primary key(date,version));
create table public.ceo_visit_evidence (date date not null, version text not null, household_id uuid not null, member boolean not null, paid_cents bigint check(paid_cents>=0), primary key(date,version,household_id));
create table public.ceo_finance_inputs (period_start date not null, period_end date not null, input jsonb not null, updated_at timestamptz not null default now(), check(period_end>=period_start), primary key(period_start,period_end));
create table public.ceo_report_snapshots (run_key text primary key, cadence text not null check(cadence in ('daily','weekly','monthly','quarterly','annual')), period_start date not null, period_end date not null, version text not null, report jsonb not null, generated_at timestamptz not null default now(), revision integer not null default 1);
create table public.ceo_report_runs (run_key text primary key, status text not null check(status in ('running','succeeded','failed')), token uuid not null, attempts integer not null default 1, lease_until timestamptz not null, next_attempt_at timestamptz, started_at timestamptz not null default now(), finished_at timestamptz, error_code text, alerted_at timestamptz);
create table public.ceo_initiatives (id uuid primary key default gen_random_uuid(), initiative jsonb not null, revision integer not null default 1, updated_at timestamptz not null default now());
create table public.ceo_ops_events (id uuid primary key default gen_random_uuid(), kind text not null check(kind in ('opening','closing','issue','owner_time')), business_date date not null, actor_id uuid not null, severity text not null check(severity in ('routine','material','critical')), summary text not null check(char_length(summary)<=1000), checks jsonb not null default '{}', resolved_at timestamptz, created_at timestamptz not null default now());
-- No browser roles receive direct access, including other owners and household managers.
do $$ declare t text; begin foreach t in array array['ceo_config','ceo_daily_facts','ceo_visit_evidence','ceo_finance_inputs','ceo_report_snapshots','ceo_report_runs','ceo_initiatives','ceo_ops_events'] loop
 execute format('alter table public.%I enable row level security',t);
 execute format('revoke all on public.%I from anon, authenticated',t);
 execute format('grant all on public.%I to service_role',t);
end loop; end $$;
create function public.ceo_claim_run(p_key text,p_token uuid,p_force boolean default false) returns boolean language plpgsql security definer set search_path=public as $$
begin
 insert into ceo_report_runs(run_key,status,token,lease_until) values(p_key,'running',p_token,now()+interval '10 minutes')
 on conflict(run_key) do update set status='running',token=p_token,lease_until=now()+interval '10 minutes',attempts=ceo_report_runs.attempts+1,started_at=now(),finished_at=null,error_code=null,alerted_at=null
 where (ceo_report_runs.status='failed' and ceo_report_runs.next_attempt_at<=now()) or (ceo_report_runs.status='running' and ceo_report_runs.lease_until<=now()) or (p_force and ceo_report_runs.status='succeeded');
 return found;
end; $$;
create function public.ceo_complete_run(p_key text,p_token uuid,p_report jsonb) returns boolean language plpgsql security definer set search_path=public as $$
declare r ceo_report_runs; begin
 select * into r from ceo_report_runs where run_key=p_key for update;
 if not found or r.token<>p_token or r.status<>'running' or r.lease_until<=now() then return false; end if;
 insert into ceo_report_snapshots(run_key,cadence,period_start,period_end,version,report) values(p_key,p_report->>'cadence',(p_report->'period'->>'start')::date,(p_report->'period'->>'end')::date,p_report->>'version',p_report)
 on conflict(run_key) do update set report=excluded.report,generated_at=now(),revision=ceo_report_snapshots.revision+1;
 update ceo_report_runs set status='succeeded',finished_at=now(),error_code=null,next_attempt_at=null where run_key=p_key;
 return true;
end; $$;
create function public.ceo_fail_run(p_key text,p_token uuid) returns boolean language plpgsql security definer set search_path=public as $$
begin
 update ceo_report_runs set status='failed',finished_at=now(),error_code='REPORT_GENERATION_FAILED',next_attempt_at=now()+make_interval(secs=>least(3600,60*power(2,least(attempts-1,6)))::integer) where run_key=p_key and token=p_token and status='running';
 return found;
end; $$;
-- Daily fact + household evidence is replaced atomically, including deleted/corrected visits.
create function public.ceo_save_day(p_date date,p_version text,p_fact jsonb,p_evidence jsonb) returns void language plpgsql security definer set search_path=public as $$
begin
 perform pg_advisory_xact_lock(hashtext('ceo-day-'||p_date::text));
 insert into ceo_daily_facts(date,version,fact,generated_at) values(p_date,p_version,p_fact,(p_fact->>'generated_at')::timestamptz) on conflict(date,version) do update set fact=excluded.fact,generated_at=excluded.generated_at where excluded.generated_at>=ceo_daily_facts.generated_at;
 if not found then return; end if;
 delete from ceo_visit_evidence where date=p_date and version=p_version;
 insert into ceo_visit_evidence(date,version,household_id,member,paid_cents) select p_date,p_version,(x->>'household')::uuid,(x->>'member')::boolean,(x->>'paid_cents')::bigint from jsonb_array_elements(p_evidence) x;
end; $$;
-- Serialize initiative limits and use revisions to prevent lost edits.
create function public.ceo_finish_tick(p_token uuid) returns boolean language plpgsql security definer set search_path=public as $$
begin update ceo_report_runs set status='succeeded',finished_at=now() where run_key='scheduler-tick' and token=p_token and status='running'; return found; end; $$;
revoke all on function public.ceo_finish_tick(uuid) from public,anon,authenticated;
grant execute on function public.ceo_finish_tick(uuid) to service_role;
create function public.ceo_save_initiative(p_id uuid,p_revision integer,p_initiative jsonb) returns jsonb language plpgsql security definer set search_path=public as $$
declare saved ceo_initiatives; cap integer; begin
 perform pg_advisory_xact_lock(hashtext('ceo-initiatives'));
 if p_initiative->>'status'='active' then
 cap:=case when p_initiative->>'review_cadence'='weekly' then 2 else 3 end;
 if (select count(*) from ceo_initiatives where id<>p_id and initiative->>'status'='active' and initiative->>'review_cadence'=p_initiative->>'review_cadence')>=cap then raise exception 'Initiative review limit reached'; end if;
 end if;
 if p_revision=0 then insert into ceo_initiatives(id,initiative) values(p_id,p_initiative) returning * into saved;
 else update ceo_initiatives set initiative=p_initiative,revision=revision+1,updated_at=now() where id=p_id and revision=p_revision returning * into saved;
 if not found then raise exception 'Initiative revision conflict'; end if; end if;
 return to_jsonb(saved);
end; $$;
revoke all on function public.ceo_claim_run(text,uuid,boolean),public.ceo_complete_run(text,uuid,jsonb),public.ceo_fail_run(text,uuid),public.ceo_save_day(date,text,jsonb,jsonb),public.ceo_save_initiative(uuid,integer,jsonb) from public,anon,authenticated;
grant execute on function public.ceo_claim_run(text,uuid,boolean),public.ceo_complete_run(text,uuid,jsonb),public.ceo_fail_run(text,uuid),public.ceo_save_day(date,text,jsonb,jsonb),public.ceo_save_initiative(uuid,integer,jsonb) to service_role;
commit;
