import { getCurrentUserRole, isStaffRole } from '@/lib/authz';
import { NextResponse } from 'next/server';
import { refreshOwnerKioskCookies } from '@/lib/staff-kiosk-cookies';
export const dynamic = 'force-dynamic';
export async function GET() {
  const { user, role, roles, isKiosk, isOwnerKiosk, displayName } = await getCurrentUserRole();
  const response = NextResponse.json({ ok: true, is_staff: Boolean(user && isStaffRole(role)), role: user ? role : null, roles, is_kiosk: isKiosk, is_owner_kiosk: Boolean(isOwnerKiosk), display_name: user && isKiosk ? displayName ?? null : null }, { headers: { 'Cache-Control': 'private, no-store' } });
  if (user && isOwnerKiosk) await refreshOwnerKioskCookies(response);
  return response;
}
