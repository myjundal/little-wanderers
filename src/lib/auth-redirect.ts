/** Keep authentication redirects on this site, including URL-parser edge cases. */
export function safeAuthNextPath(value: string | null, origin: string) {
  if (!value || !value.startsWith('/') || value.startsWith('//')) return '/landing';
  try {
    const destination = new URL(value, origin);
    return destination.origin === new URL(origin).origin
      ? `${destination.pathname}${destination.search}${destination.hash}`
      : '/landing';
  } catch {
    return '/landing';
  }
}

/** Keep an encoded email return URL local while retaining booking/membership continuation. */
export function authEmailContext(params: Pick<URLSearchParams, 'get'>, origin: string) {
  let next = params.get('next');
  let mode = params.get('mode');
  const raw = params.get('redirect_to');
  if (raw) {
    try {
      const current = new URL(origin), destination = new URL(raw, current);
      const productionHosts = ['thelittlewanderers.com', 'www.thelittlewanderers.com'];
      const sameSite = destination.origin === current.origin || (current.protocol === 'https:' && destination.protocol === 'https:'
        && !current.port && !destination.port && productionHosts.includes(current.hostname) && productionHosts.includes(destination.hostname));
      if (sameSite) {
        const continuation = destination.pathname === '/auth/link' || destination.pathname === '/auth/callback';
        next ??= continuation ? destination.searchParams.get('next') : `${destination.pathname}${destination.search}${destination.hash}`;
        mode ??= continuation ? destination.searchParams.get('mode') : null;
      }
    } catch { /* Invalid return URLs keep the safe default. */ }
  }
  return { next: safeAuthNextPath(next, origin), mode: ['new', 'existing', 'continue'].includes(mode ?? '') ? mode : null };
}
