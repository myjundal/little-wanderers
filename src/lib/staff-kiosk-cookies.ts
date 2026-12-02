import { cookies } from 'next/headers';
import type { NextResponse } from 'next/server';
import { KIOSK_DEVICE_COOKIE, KIOSK_SESSION_COOKIE, kioskCookieOptions } from '@/lib/staff-kiosk';
import { OWNER_KIOSK_COOKIE_MAX_AGE } from '@/lib/staff-kiosk-policy';

/** Call only after getCurrentUserRole verifies isOwnerKiosk. */
export async function refreshOwnerKioskCookies(response: NextResponse) {
  const store = await cookies();
  const device = store.get(KIOSK_DEVICE_COOKIE)?.value;
  const session = store.get(KIOSK_SESSION_COOKIE)?.value;
  if (!device || !session) return;
  const options = { ...kioskCookieOptions, maxAge: OWNER_KIOSK_COOKIE_MAX_AGE };
  response.cookies.set(KIOSK_DEVICE_COOKIE, device, options);
  response.cookies.set(KIOSK_SESSION_COOKIE, session, options);
}
