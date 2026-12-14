import { requireRevenueContext } from '@/lib/revenue-access';
import { isSameOriginRequest } from '@/lib/request-origin';
import { isUuid } from '@/lib/open-play-reservations';
import { previewFinalPartyInvoice, publicFinalPartyInvoice, sendFinalPartyInvoice } from '@/lib/party-final-invoices';
export const dynamic='force-dynamic';
export const maxDuration=60;
const headers={'Cache-Control':'private, no-store',Vary:'Cookie'};
export async function POST(req:Request) {
  const context=await requireRevenueContext();if(!context.ok)return context.response;
  if(!isSameOriginRequest(req))return Response.json({ok:false,error:'Invalid request origin.'},{status:403,headers});
  const body=await req.json().catch(()=>null);
  if(!isUuid(body?.party_id)||!Number.isSafeInteger(body?.balance_cents)||typeof body?.message!=='string'||!['preview','send'].includes(body?.action))return Response.json({ok:false,error:'Choose the party, final balance and customer message.'},{status:400,headers});
  if(body.action==='send'&&body.confirmation!=='SEND PARTY FINAL BALANCE INVOICE')return Response.json({ok:false,error:'Confirm the final balance invoice.'},{status:400,headers});
  const input={partyId:body.party_id,balanceCents:body.balance_cents,message:body.message};
  try { if(body.action==='preview'){const p=await previewFinalPartyInvoice(context.admin,input);return Response.json({ok:true,invoice:publicFinalPartyInvoice(p.journal),message:p.journal.message},{headers});}return Response.json({ok:true,invoice:await sendFinalPartyInvoice(context.admin,input)},{headers}); }
  catch(error){return Response.json({ok:false,error:error instanceof Error?error.message:'Unable to verify the final invoice. Retry the same request.'},{status:409,headers});}
}
