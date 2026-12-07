import { createServerSupabaseClient } from '@/lib/supabase/server';
import { createAdminSupabaseClient } from '@/lib/supabase/admin';
import { hasJanuaryInterest, readJanuaryContact, readJanuaryRelease, saveJanuaryInterest } from '@/lib/january-class-interest';
export const dynamic='force-dynamic';
const headers={'cache-control':'private, no-store'};
export async function GET() {
  try {
    const server=await createServerSupabaseClient();
    const {data:{user}}=await server.auth.getUser();
    const db=createAdminSupabaseClient();
    const release=await readJanuaryRelease(db);
    const contact=user?.email?await readJanuaryContact(db,user.email):null;
    return Response.json({ok:true,authenticated:Boolean(user),interested:contact?await hasJanuaryInterest(db,contact.id):false,
      release:release?{sessions:release.sessions,published_at:release.published_at}:null},{headers});
  } catch {return Response.json({ok:false,error:'Unable to load January updates. Please try again.'},{status:500,headers});}
}
export async function POST(req: Request) {
  try {
    const server=await createServerSupabaseClient();
    const {data:{user}}=await server.auth.getUser();
    if(!user?.email || !user.email_confirmed_at) return Response.json({ok:false,error:'Sign in with your email to save your interest.'},{status:401,headers});
    const body=await req.json();
    if(typeof body?.interested!=='boolean') return Response.json({ok:false,error:'Choose whether to save your interest.'},{status:400,headers});
    const db=createAdminSupabaseClient();
    if(body.interested && await readJanuaryRelease(db)) return Response.json({ok:false,error:'January dates are already available. Refresh to view the schedule.'},{status:409,headers});
    return Response.json({ok:true,...await saveJanuaryInterest(db,user.email,body.interested)},{headers});
  } catch {return Response.json({ok:false,error:'Unable to save your interest. Please try again.'},{status:500,headers});}
}
