import { authorizeClassCancellationTrigger } from '@/lib/class-cancellations';
import { createAdminSupabaseClient } from '@/lib/supabase/admin';
import { dispatchJanuaryAnnouncements } from '@/lib/january-class-interest';
export const dynamic='force-dynamic';
export const maxDuration=300;
export async function POST(req: Request) {
  const headers={'cache-control':'private, no-store'};
  if(!authorizeClassCancellationTrigger(req)) return Response.json({ok:false,error:'unauthorized'},{status:401,headers});
  if(process.env.VERCEL_ENV!=='production') return Response.json({ok:false,error:'Production only.'},{status:409,headers});
  const body=await req.json().catch(()=>null);
  if(typeof body?.dry_run!=='boolean') return Response.json({ok:false,error:'Specify dry_run.'},{status:400,headers});
  try {return Response.json(await dispatchJanuaryAnnouncements(createAdminSupabaseClient(),body.dry_run),{headers});}
  catch {return Response.json({ok:false,error:'January announcement delivery needs review.'},{status:500,headers});}
}
