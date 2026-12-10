import { notFound } from 'next/navigation';
import { getCurrentUserRole, isStaffRole } from '@/lib/authz';
import Operations from '@/components/ceo/Operations';
export const dynamic = 'force-dynamic';
export const metadata = { title: 'Shift operations', robots: { index: false, follow: false } };
export default async function OperationsPage() { if (process.env.CEO_COMMAND_CENTER_ENABLED !== 'true' || !isStaffRole((await getCurrentUserRole()).role)) notFound(); return <Operations />; }
