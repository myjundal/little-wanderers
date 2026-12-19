begin;
-- One-off January 24, 2027 morning exception authorized by the owner.
-- Other parties retain the existing 4–6 PM exclusive-use rule.
create or replace function public.private_party_blocks_open_play(p_start timestamptz, p_end timestamptz)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.party_bookings p where p.is_private and p.status <> 'cancelled'
      and p_start < (case when p.start_time = timestamptz '2027-01-24 10:00:00-05'
        then timestamptz '2027-01-24 14:00:00-05'
        else (((p.start_time at time zone 'America/New_York')::date + time '18:00') at time zone 'America/New_York') end)
      and p_end > (case when p.start_time = timestamptz '2027-01-24 10:00:00-05'
        then timestamptz '2027-01-24 09:00:00-05'
        else (((p.start_time at time zone 'America/New_York')::date + time '16:00') at time zone 'America/New_York') end)
  );
$$;
revoke all on function public.private_party_blocks_open_play(timestamptz,timestamptz) from public, anon, authenticated;
grant execute on function public.private_party_blocks_open_play(timestamptz,timestamptz) to service_role;
commit;
