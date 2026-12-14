import {notFound} from 'next/navigation';import {getCurrentUserRole} from '@/lib/authz';import {canViewRevenue} from '@/lib/revenue-access';
export const dynamic='force-dynamic';export const metadata={title:'MYJUNDAL 비공개 북키핑',robots:{index:false,follow:false}};
export default async function BookkeepingPage(){if(process.env.BOOKKEEPING_ENABLED!=='true'||!canViewRevenue(await getCurrentUserRole()))notFound();return <iframe title="MYJUNDAL 북키핑 검토" src="/api/admin/bookkeeping/screen" style={{width:'100%',height:'calc(100dvh - 80px)',border:0,display:'block'}}/>;}
