import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { loadSquareModules } from './helpers/admission-pos-harness.mjs';
import { loadModule } from './helpers/class-preregistration-harness.mjs';

const userId = '10000000-0000-4000-8000-000000000001';
const kiosk = {
  sameOrigin: () => true, getKioskDevice: async () => ({ id: 'device' }),
  KIOSK_DEVICE_COOKIE: 'lw_staff_device', KIOSK_SESSION_COOKIE: 'lw_staff_session',
  kioskCookieOptions: { httpOnly: true, secure: true, sameSite: 'strict', path: '/' },
};
const cookieStore = { get: name => ({ value: name === 'lw_staff_device' ? 'registered-device' : 'existing-session' }) };

test('fresh and recovered owner logins persist both credentials; staff, admin and instructor retain existing limits', async () => {
  for (const role of ['owner', 'staff', 'admin', 'instructor']) for (const resumed of [true, false]) {
    const admin = {
      rpc: async name => ({ data: name === 'staff_kiosk_begin_attempt' ? { ok: true, pin_hash: 'hash', pin_version: 1 } : { ok: true, clock_in: 'new' } }),
      from: () => {
        const q = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: { role } }), then: resolve => resolve({ data: [] }) }; return q;
      },
    };
    const route = loadSquareModules({ mocks: {
      'next/headers': { cookies: async () => cookieStore },
      '@/lib/supabase/admin': { createAdminSupabaseClient: () => admin },
      '@/lib/supabase/server': { createServerSupabaseClient: async () => ({ auth: { getUser: async () => ({ data: { user: null } }) } }) },
      '@/lib/authz': { getCurrentUserRole: async () => ({ isKiosk: false }) },
      '@/lib/staff-kiosk': kiosk,
      '@/lib/staff-pin': { validStaffPin: () => true, verifyStaffPin: () => true, newStaffToken: () => 'new-session', staffTokenHash: value => value },
      '@/lib/staff-kiosk-recovery': { resumeKioskShift: async () => resumed ? { ok: true, resumed: true, clock_in: 'original' } : null },
    } }).load('src/app/api/staff/kiosk/route.ts');
    const response = await route.POST(new Request('https://example.test/api/staff/kiosk', { method: 'POST', body: JSON.stringify({ action: 'login', user_id: userId, pin: '1234' }) }));
    assert.equal(response.status, 200);
    const cookies = response.cookies.getAll();
    assert.equal(cookies.length, role === 'owner' ? 2 : 1);
    assert.equal(response.cookies.get('lw_staff_session').maxAge, (role === 'owner' ? 365 : 7) * 86400);
    if (role === 'owner') {
      assert.equal(response.cookies.get('lw_staff_device').maxAge, 365 * 86400);
      assert.equal(response.cookies.get('lw_staff_device').value, 'registered-device');
    }
    for (const cookie of cookies) {
      assert.equal(cookie.httpOnly, true); assert.equal(cookie.secure, true); assert.equal(cookie.sameSite, 'strict');
    }
  }
});

test('access refresh renews both cookies only for a currently authenticated owner kiosk and remains uncached', async () => {
  for (const scenario of ['owner-kiosk', 'staff-kiosk', 'personal-owner', 'signed-out']) {
    const owner = scenario === 'owner-kiosk';
    const route = loadSquareModules({ mocks: {
      'next/headers': { cookies: async () => cookieStore },
      '@/lib/staff-kiosk': kiosk,
      '@/lib/authz': { isStaffRole: () => true, getCurrentUserRole: async () => ({
        user: scenario === 'signed-out' ? null : { id: userId }, role: 'staff', roles: ['staff'],
        isKiosk: scenario.endsWith('-kiosk'), isOwnerKiosk: owner,
      }) },
    } }).load('src/app/api/auth/staff/route.ts');
    const response = await route.GET();
    assert.match(response.headers.get('cache-control'), /private, no-store/);
    assert.equal((await response.json()).is_owner_kiosk, owner);
    assert.equal(response.cookies.getAll().length, owner ? 2 : 0);
    if (owner) for (const cookie of response.cookies.getAll()) assert.equal(cookie.maxAge, 365 * 86400);
  }
});

test('the owner session bar refreshes persistent credentials on visible use and cleans up polling', () => {
  for (const owner of [true, false]) {
    const effects = [], polls = []; let stopped = false;
    const bar = loadModule('src/components/staff/StaffSessionBar.tsx', {
      react: { ...React, useState: value => [value, () => {}], useEffect: fn => effects.push(fn) },
      '@/lib/use-owner-dashboard-access': { useOperatorAccess: () => ({ isKiosk: true, isOwnerKiosk: owner, canUseOwnerDashboard: true }), loadOperatorAccess: () => {} },
      '@/lib/visible-polling': { startVisiblePolling: (...args) => { polls.push(args); return () => { stopped = true; }; } },
      './StaffPortal.module.css': {},
    }, { React }).default;
    bar(); const cleanup = effects[0]();
    assert.equal(polls.length, owner ? 1 : 0);
    if (owner) { assert.equal(polls[0][1], 6 * 3600000); assert.equal(polls[0][2].immediate, false); cleanup(); assert.equal(stopped, true); }
  }
});
