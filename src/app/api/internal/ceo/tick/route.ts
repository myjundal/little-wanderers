import { createAdminSupabaseClient } from '@/lib/supabase/admin';
import { validJobSecret } from '@/lib/ceo/jobs';
import { schedulerTick } from '@/lib/ceo/scheduler';
import {scheduledStagingTest} from '@/lib/ceo/staging';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;
const headers = { 'Cache-Control': 'private, no-store', 'X-Robots-Tag': 'noindex' };
export async function POST(req: Request) {
  const secret=process.env.CEO_REPORT_CRON_SECRET||process.env.CRON_SECRET,authorization=req.headers.get('authorization');
  if (!validJobSecret(authorization,secret)) {
    // Private operational diagnosis only: never log the credential, its length, or the request header.
    const reason=!secret?'not_configured':secret.length<32?'secret_too_short':!authorization?'missing_header':'mismatch';
    console.warn({event:'executive_cron_auth_denied',reason});
    return Response.json({ ok: false }, { status: 401, headers });
  }
  if(process.env.CEO_REPORT_MODE==='staging'){
    if(process.env.CEO_REPORT_STAGING_ENABLED!=='true')return Response.json({ok:false,error:'Staging is disabled.'},{status:503,headers});
    try{return Response.json({ok:true,...await scheduledStagingTest(createAdminSupabaseClient())},{headers});}
    catch{return Response.json({ok:false,error:'Scheduled staging failed. Review private run ledger.'},{status:503,headers});}
  }
  if (process.env.CEO_COMMAND_CENTER_ENABLED !== 'true' || process.env.CEO_REPORT_SCHEDULES_ENABLED !== 'true' || process.env.CEO_COMMAND_CENTER_WRITES_ENABLED !== 'true') return Response.json({ ok: false, error: 'Reporting schedules are disabled.' }, { status: 503, headers });
  if(process.env.CEO_REPORT_DRIVE_ENABLED!=='true'||process.env.SQUARE_ENVIRONMENT!=='production')return Response.json({ok:false,error:'Verified production source and private delivery configuration are required.'},{status:503,headers});
  try { return Response.json({ ok: true, ...await schedulerTick(createAdminSupabaseClient(), new Date()) }, { headers }); }
  catch { return Response.json({ ok: false, error: 'Reporting job failed. Review private run ledger.' }, { status: 503, headers }); }
}
// Vercel Cron sends GET and automatically supplies its existing CRON_SECRET bearer token.
export const GET=POST;
