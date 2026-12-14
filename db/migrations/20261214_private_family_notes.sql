begin;

-- Kept outside customer profiles, waivers, Square, and customer-facing payloads.
create table if not exists public.staff_family_notes (
  household_id uuid primary key references public.households(id) on delete cascade,
  support_flag boolean not null default false,
  concern_flag boolean not null default false,
  support_notes text not null default '' check (length(support_notes) <= 2000),
  concern_notes text not null default '' check (length(concern_notes) <= 2000),
  notes text not null default '' check (length(notes) <= 4000),
  updated_at timestamptz not null default now(),
  updated_by uuid,
  check (not support_flag or length(trim(support_notes)) > 0),
  check (not concern_flag or length(trim(concern_notes)) > 0)
);
alter table public.staff_family_notes enable row level security;
revoke all on public.staff_family_notes from public, anon, authenticated;
grant select, insert, update, delete on public.staff_family_notes to service_role;

commit;
