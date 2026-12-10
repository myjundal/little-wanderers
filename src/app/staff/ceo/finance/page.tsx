import {notFound} from 'next/navigation';
import {getCurrentUserRole} from '@/lib/authz';
import {canViewRevenue} from '@/lib/revenue-access';
import FinancialCenter from '@/components/ceo/finance/FinancialCenter';
export const dynamic='force-dynamic';
export const metadata={title:'비공개 재무 성과',robots:{index:false,follow:false}};
export default async function FinancePage(){if(process.env.CEO_COMMAND_CENTER_ENABLED!=='true'||!canViewRevenue(await getCurrentUserRole()))notFound();return <FinancialCenter/>;}
