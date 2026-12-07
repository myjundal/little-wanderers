import { requireClassManagementContext } from '@/lib/authz';
import { dispatchJanuaryAnnouncements, januaryAnnouncement, januaryScheduleDigest, publishJanuarySchedule, readJanuaryAudience, readJanuaryRelease, readJanuarySessions } from '@/lib/january-class-interest';
export const dynamic='force-dynamic';
export const maxDuration=300;
const headers={'cache-control':'private, no-store'};
export async function GET() {
  const context=await requireClassManagementContext();
  if(!context.ok) return context.response;
  try {
    const [sessions,contacts,release]=await Promise.all([readJanuarySessions(context.admin),readJanuaryAudience(context.admin),readJanuaryRelease(context.admin)]);
    return Response.json({ok:true,sessions,digest:januaryScheduleDigest(sessions),release:release?{sessions:release.sessions,digest:release.digest,published_at:release.published_at}:null,
      interested:contacts.map(row=>({email:row.email,name:row.first_name,deliverable:!row.unsubscribed_at&&!row.bounced_at&&!row.complained_at})),
      preview:release??januaryAnnouncement(sessions),delivery:await dispatchJanuaryAnnouncements(context.admin,true)},{headers});
  } catch {return Response.json({ok:false,error:'Unable to load January announcement.'},{status:500,headers});}
}
export async function POST(req: Request) {
  const context=await requireClassManagementContext();
  if(!context.ok) return context.response;
  try {
    const body=await req.json();
    if(body.action==='publish' && body.confirm===true && typeof body.digest==='string') await publishJanuarySchedule(context.admin,context.user.id,body.digest);
    else if(body.action!=='send_pending') return Response.json({ok:false,error:'Review the schedule, then confirm the announcement.'},{status:400,headers});
    return Response.json(await dispatchJanuaryAnnouncements(context.admin),{headers});
  } catch(error) {return Response.json({ok:false,error:error instanceof Error?error.message:'Unable to process January announcement.'},{status:409,headers});}
}
