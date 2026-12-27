import { completeAccountLink } from '@/lib/complete-account-link';
import { isSameOriginRequest } from '@/lib/request-origin';
import { authEmailContext } from '@/lib/auth-redirect';
import { NextRequest, NextResponse } from 'next/server';
import { createServerClient } from '@supabase/ssr';
import type { EmailOtpType } from '@supabase/supabase-js';
import { getPostAuthRedirectForUser } from '@/lib/waitlist-claim';

export const dynamic = 'force-dynamic';

function getRedirectUrl(request: NextRequest, path: string) {
  return new URL(path, request.url);
}

async function completeSignIn(request: NextRequest, parameters: URLSearchParams, post = false) {
  const requestUrl = new URL(request.url);
  requestUrl.search = parameters.toString();
  const code = requestUrl.searchParams.get('code');
  const tokenHash = requestUrl.searchParams.get('token_hash');
  const type = requestUrl.searchParams.get('type');
  const { mode, next } = authEmailContext(requestUrl.searchParams, request.url);
  const response = NextResponse.redirect(getRedirectUrl(request, next), post ? 303 : 307);
  response.headers.set('Cache-Control', 'private, no-store');
  response.headers.set('Referrer-Policy', 'no-referrer');
  const loginError = (error: string) => {
    const url = getRedirectUrl(request, '/login');
    url.searchParams.set('error', error);
    url.searchParams.set('next', next);
    if (mode === 'continue') url.searchParams.set('mode', 'continue');
    const redirect = NextResponse.redirect(url, post ? 303 : 307);
    redirect.headers.set('Cache-Control', 'private, no-store');
    redirect.headers.set('Referrer-Policy', 'no-referrer');
    return redirect;
  };

  if (!code && !tokenHash) {
    return loginError('missing-code');
  }

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        get(name: string) {
          return request.cookies.get(name)?.value;
        },
        set(name: string, value: string, options) {
          response.cookies.set({ name, value, ...options });
        },
        remove(name: string, options) {
          response.cookies.set({ name, value: '', ...options });
        },
      },
    }
  );

  const { error } = code
    ? await supabase.auth.exchangeCodeForSession(code)
    : await supabase.auth.verifyOtp({
        token_hash: tokenHash!,
        type: (type || 'email') as EmailOtpType,
      });
  if (error) {
    const {
      data: { user: existingUser },
    } = await supabase.auth.getUser();
    if (existingUser) {
      const redirectPath = await completeAccountLink(existingUser) ?? await getPostAuthRedirectForUser(existingUser, next, {
        forceOnboarding: mode === 'new' || type === 'signup',
      });
      response.headers.set('location', getRedirectUrl(request, redirectPath).toString());
      return response;
    }

    return loginError(error.message);
  }

  const {
    data: { user },
  } = await supabase.auth.getUser();

  const forceOnboarding = mode === 'new' || type === 'signup';
  const redirectPath = user
    ? await completeAccountLink(user) ?? await getPostAuthRedirectForUser(user, next, { forceOnboarding })
    : next;

  if (redirectPath === '/onboarding') {
    response.cookies.set('post_onboarding_redirect', next, {
      path: '/',
      sameSite: 'lax',
      maxAge: 60 * 10,
    });
  }

  response.headers.set('location', getRedirectUrl(request, redirectPath).toString());
  return response;
}


// Email previews and security scanners may GET a link. They must not redeem its token.
export async function GET(request: NextRequest) {
  const url = new URL(request.url);
  if (url.searchParams.has('token_hash')) {
    url.pathname = '/auth/link';
    const response = NextResponse.redirect(url);
    response.headers.set('Cache-Control', 'private, no-store');
    response.headers.set('Referrer-Policy', 'no-referrer');
    return response;
  }
  return completeSignIn(request, url.searchParams);
}

export async function POST(request: NextRequest) {
  if (!isSameOriginRequest(request) || request.headers.get('sec-fetch-site') === 'cross-site') return new Response('Please open the sign-in link on this site.', { status: 403 });
  const body = await request.text();
  if (body.length > 8192) return new Response('Invalid sign-in request.', { status: 400 });
  const parameters = new URLSearchParams(body);
  const token = parameters.get('token_hash') || '';
  if (!/^[A-Za-z0-9_-]{16,512}$/.test(token) || !['email', 'signup', 'magiclink', 'invite', 'recovery', 'email_change'].includes(parameters.get('type') || 'email')) return new Response('Invalid sign-in request.', { status: 400 });
  parameters.delete('code');
  return completeSignIn(request, parameters, true);
}
