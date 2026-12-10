import type { SupabaseClient } from '@supabase/supabase-js';
import { type Evidence } from '@/lib/ceo/metrics';
import type { SourceState } from '@/lib/ceo/contracts';
const fields = {
  visits: ['checkins', 'id,person_id,household_id,checked_in_at,source,payment_status,square_environment,price_cents,membership_applied,square_order_id', 'id'],
  people: ['people', 'id,household_id,role,birthdate', 'id'],
  aliases: ['staff_family_search_aliases', 'alias_household_id,canonical_household_id', 'alias_household_id'],
  slots: ['open_play_reservation_slots', 'id,starts_at,status,capacity_children', 'id'],
  bookings: ['open_play_reservations', 'id,slot_id,household_id,child_ids,child_count,status,payment_environment,square_order_id', 'id'],
  parties: ['party_bookings', 'id,start_time,status,square_environment,price_quote_cents,attendance_finalized_at', 'id'],
  shifts: ['staff_time_entries', 'id,user_id,clock_in,clock_out', 'id'],
  members: ['household_members', 'id,household_id,user_id', 'id'],
  roles: ['roles', 'id,user_id,role', 'id'],
  userRoles: ['user_roles', 'user_id,role', 'user_id'],
} as const;
export async function readAll(admin: SupabaseClient, table: string, columns: string, key = 'id', filters: Record<string, string> = {}) {
  const rows: Record<string, unknown>[] = []; let cursor = '';
  for (;;) {
    let query = admin.from(table).select(columns).order(key).limit(500);
    for (const [field, value] of Object.entries(filters)) query = query.eq(field, value);
    if (cursor) query = query.gt(key, cursor);
    const { data, error } = await query;
    if (error || !data) throw new Error('Source unavailable.');
    const page = data as unknown as Record<string, unknown>[];
    if (page.some((row, i) => typeof row[key] !== 'string' || (row[key] as string) <= (i ? page[i - 1][key] as string : cursor))) throw new Error('Incomplete source paging.');
    rows.push(...page);
    if (page.length < 500) return rows;
    if (rows.length >= 50000) throw new Error('Source exceeds reporting limits.');
    cursor = page[page.length - 1][key] as string;
  }
}
export async function loadEvidence(admin: SupabaseClient): Promise<Evidence> {
  const loaded: Record<string, Record<string, unknown>[]> = {}, sources: SourceState[] = [];
  await Promise.all(Object.entries(fields).map(async ([name, [table, cols, key]]) => {
    try { const rows = await readAll(admin, table, cols, key); loaded[name] = rows; sources.push({ source: table, complete: true, fetched_at: new Date().toISOString(), rows: rows.length }); }
    catch { loaded[name] = []; sources.push({ source: table, complete: false, fetched_at: null, rows: 0 }); }
  }));
  const operatorIds = new Set([...loaded.roles, ...loaded.userRoles].filter(row => ['owner', 'admin', 'staff', 'instructor'].includes(String(row.role))).map(row => row.user_id ?? row.id));
  const excludedHouseholds = loaded.members.filter(row => operatorIds.has(row.user_id)).map(row => row.household_id as string);
  let accounts: Evidence['accounts'];
  try {
    const result: NonNullable<Evidence['accounts']> = [];
    for (let page = 1; ; page++) {
      const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 500 });
      if (error || !data?.users) throw new Error('Account source unavailable.');
      for (const user of data.users) if (!operatorIds.has(user.id)) result.push({ id: user.id, created_at: user.created_at, verified: !!user.email_confirmed_at, households: loaded.members.filter(row => row.user_id === user.id).map(row => row.household_id as string) });
      if (data.users.length < 500) break;
      if (page >= 100) throw new Error('Account source capped.');
    }
    accounts = result;
    sources.push({ source: 'verified_auth_accounts', complete: true, fetched_at: new Date().toISOString(), rows: result.length, note: 'No contact details retained by the metric layer.' });
  } catch { sources.push({ source: 'verified_auth_accounts', complete: false, fetched_at: null, rows: 0 }); }
  return { visits: loaded.visits, people: loaded.people, aliases: loaded.aliases, slots: loaded.slots, bookings: loaded.bookings, parties: loaded.parties, shifts: loaded.shifts, excludedHouseholds, sources, accounts } as unknown as Evidence;
}
