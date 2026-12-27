'use client';

import { useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import { authEmailContext } from '@/lib/auth-redirect';
import { persistBrowserSession } from '@/lib/browser-session';
import { createBrowserSupabaseClient } from '@/lib/supabase/browser';

export default function AuthLinkPage() {
  return <Suspense fallback={<main style={{ padding: 24 }}>Opening your sign-in link…</main>}><AuthLinkContent /></Suspense>;
}

function AuthLinkContent() {
  const searchParams = useSearchParams();
  const hasAuthToken = searchParams.has('code') || searchParams.has('token_hash');
  const context = authEmailContext(searchParams, typeof window === 'undefined' ? 'https://www.thelittlewanderers.com' : window.location.origin);
  const continuingMembership = context.mode === 'continue';
  const loginParams = new URLSearchParams({ next: context.next });
  if (continuingMembership) loginParams.set('mode', 'continue');
  const loginHref = `/login?${loginParams}`;
  const [opening, setOpening] = useState(false);
  const [sessionError, setSessionError] = useState('');

  useEffect(() => {
    if (hasAuthToken) return;
    const checkSession = async () => {
      const fragment = new URLSearchParams(window.location.hash.slice(1));
      const accessToken = fragment.get('access_token');
      const refreshToken = fragment.get('refresh_token');
      if (accessToken && refreshToken) {
        // Invitations have no PKCE challenge. Remove bearer tokens before initializing the PKCE client.
        window.history.replaceState(null, '', window.location.pathname + window.location.search);
      }
      const supabase = createBrowserSupabaseClient();
      if (accessToken && refreshToken) {
        const { error } = await supabase.auth.setSession({ access_token: accessToken, refresh_token: refreshToken });
        if (error) return;
      }
      const {
        data: { session },
      } = await supabase.auth.getSession();
      if (session) { await persistBrowserSession(); window.location.replace(`/auth/finish?next=${encodeURIComponent(context.next)}`); }
    };

    void checkSession().catch(() => setSessionError('Your sign-in could not be saved. Enable cookies for this site, then request a fresh login link.'));
  }, [hasAuthToken, searchParams, context.next]);

  function finishSignIn() {
    if (opening) return;
    setOpening(true);
    const params = searchParams.toString();
    window.location.assign(params ? `/auth/callback?${params}` : `${loginHref}&error=missing-code`);
  }

  return (
    <main style={{ padding: 16, maxWidth: 480, margin: '0 auto' }}>
      <section style={{ borderRadius: 24, border: '1px solid #e3d0fb', background: '#fff', boxShadow: '0 16px 28px rgba(120,87,177,0.12)', padding: 20 }}>
        <p style={{ margin: 0, color: '#7a63a5', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em' }}>Little Wanderers</p>
        <h1 style={{ margin: '10px 0 8px', color: '#4f3f82', fontSize: 26 }}>Almost there</h1>
        <p style={{ color: '#6d6480', lineHeight: 1.5, marginTop: 0 }}>
          {continuingMembership ? 'Tap once to continue your membership.' : 'Tap once to open My Little Wanderers.'}
        </p>
        {sessionError && <p role="alert">{sessionError}</p>}
        {searchParams.has('token_hash') ? (
          <form action="/auth/callback" method="post" onSubmit={() => setOpening(true)}>
            <input type="hidden" name="token_hash" value={searchParams.get('token_hash') ?? ''} />
            <input type="hidden" name="type" value={searchParams.get('type') || 'email'} />
            <input type="hidden" name="next" value={context.next} />
            {context.mode && <input type="hidden" name="mode" value={context.mode} />}
            <button type="submit" disabled={opening} style={{ width: '100%', padding: '12px 16px', borderRadius: 12, background: '#5f3da4', color: '#fff', fontWeight: 800, border: 'none' }}>
              {opening ? 'Opening...' : continuingMembership ? 'Continue to membership' : 'Join/Login to My Little Wanderers'}
            </button>
          </form>
        ) : hasAuthToken ? (
          <button
            type="button"
            onClick={finishSignIn}
            disabled={opening}
            style={{ display: 'inline-flex', justifyContent: 'center', width: '100%', boxSizing: 'border-box', marginTop: 12, padding: '12px 16px', borderRadius: 12, background: opening ? '#b8acd1' : '#5f3da4', color: '#fff', fontWeight: 800, textDecoration: 'none', border: 'none' }}
          >
            {opening ? 'Opening...' : continuingMembership ? 'Continue to membership' : 'Join/Login to My Little Wanderers'}
          </button>
        ) : (
          <a
            href={loginHref}
            style={{ display: 'inline-flex', justifyContent: 'center', width: '100%', boxSizing: 'border-box', marginTop: 12, padding: '12px 16px', borderRadius: 12, background: '#5f3da4', color: '#fff', fontWeight: 800, textDecoration: 'none' }}
          >
            Request a fresh login link
          </a>
        )}
      </section>
    </main>
  );
}
