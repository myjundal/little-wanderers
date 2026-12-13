import { requireStaffContext } from '@/lib/authz';
import { isSameOriginRequest } from '@/lib/request-origin';
import { getPartyDateKey } from '@/lib/party-config';
import { validRevenueDate } from '@/lib/service-day-revenue';
import { isUuid } from '@/lib/open-play-reservations';
import { admissionInvoicePreview, sendAdmissionEmailInvoice } from '@/lib/admission-email-invoices';
export const dynamic='force-dynamic';
export const maxDuration=60;
const json=(body:unknown,status=200)=>Response.json(body,{status,headers:{'Cache-Control':'private, no-store'}});
function validate(family:unknown,date:unknown,role:string) {
  if (typeof family!=='string' || !isUuid(family) || typeof date!=='string' || !validRevenueDate(date) || date>getPartyDateKey(new Date())) throw new Error('Choose a family and a valid visit date.');
  if (role==='staff' && date!==getPartyDateKey(new Date())) throw new Error('Owner access is required to invoice past visits.');
}
export async function GET(req:Request) {
  const c=await requireStaffContext();if(!c.ok)return c.response;
  try {const q=new URL(req.url).searchParams,family=q.get('household_id')||'',date=q.get('date')||'';validate(family,date,c.role);return json({ok:true,...await admissionInvoicePreview(c.admin,family,date)});}
  catch(e){return json({ok:false,error:e instanceof Error?e.message:'Unable to load admission invoice.'},409);}
}
export async function POST(req:Request) {
  const c=await requireStaffContext();if(!c.ok)return c.response;
  if(!isSameOriginRequest(req)||req.headers.get('sec-fetch-site')==='cross-site')return json({ok:false,error:'Use the staff admission page.'},403);
  try {const text=await req.text();if(text.length>2000)throw new Error('Request is too long.');const b=JSON.parse(text);validate(b.household_id,b.date,c.role);
    if(b.confirmed!==true||typeof b.email!=='string'||Object.keys(b).some(k=>!['household_id','date','email','confirmed'].includes(k)))throw new Error('Review the recorded amount and recipient before sending.');
    return json({ok:true,invoice:await sendAdmissionEmailInvoice(c.admin,b.household_id,b.date,b.email,c.user.id,c.role)});
  }catch(e){return json({ok:false,error:e instanceof Error?e.message:'Unable to send the invoice. Refresh to resume; do not create another charge.'},409);}
}
