import type { SupabaseClient } from '@supabase/supabase-js';

// Check current database roles, never a cookie or the staff-only kiosk role.
export async function hasCurrentOwnerRole(admin: SupabaseClient, userId: string) {
  const [primary, extra] = await Promise.all([
    admin.from('roles').select('role').eq('id', userId).maybeSingle(),
    admin.from('user_roles').select('role').eq('user_id', userId),
  ]);
  if (primary.error || extra.error) return false;
  return primary.data?.role === 'owner' || Boolean(extra.data?.some(row => row.role === 'owner'));
}

// Browsers require finite persistent-cookie lifetimes. Refresh both credentials
// during owner use so the iPad has no daily shift/session timeout.
export const OWNER_KIOSK_COOKIE_MAX_AGE = 365 * 86400;
