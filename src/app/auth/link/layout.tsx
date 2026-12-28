import type { ReactNode } from 'react';
// Native form POSTs use Origin: null under no-referrer, which fails our
// same-origin check. Send only the origin, never the token-bearing URL.
export const metadata = { referrer: 'strict-origin', robots: { index: false, follow: false } };
export default function Layout({ children }: { children: ReactNode }) { return children; }
