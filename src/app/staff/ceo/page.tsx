import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getCurrentUserRole } from '@/lib/authz';
import { canViewRevenue } from '@/lib/revenue-access';
import CommandCenter from '@/components/ceo/CommandCenter';
export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'CEO Command Center', robots: { index: false, follow: false } };
export default async function CEOPage() {
  if (!canViewRevenue(await getCurrentUserRole()) || process.env.CEO_COMMAND_CENTER_ENABLED !== 'true') notFound();
  return <CommandCenter />;
}
