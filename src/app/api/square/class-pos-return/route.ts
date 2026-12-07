import { createAdminSupabaseClient } from '@/lib/supabase/admin';
import { verifyPosReturnState } from '@/lib/square-pos-return-token';
import { readClassCheckout } from '@/lib/class-checkout';
import { squareConfig } from '@/lib/square-client';
import { verifyClassCounterPos } from '@/lib/class-counter-pos';
export const maxDuration=60;
const reply=(body:unknown,status=200)=>Response.json(body,{status,headers:{'cache-control':'private, no-store'}});
export async function POST(req:Request) {
  if(req.headers.get('sec-fetch-site')==='cross-site'||(req.headers.get('origin')&&req.headers.get('origin')!==new URL(req.url).origin))return reply({ok:false},403);
  try {
    const text=await req.text();if(text.length>1000)return reply({ok:false},400);
    const body=JSON.parse(text);
    const id=typeof body.state==='string'&&body.state.startsWith('class.')?verifyPosReturnState(body.state.slice(6)):null;
    if(!id||typeof body.transaction_id!=='string'||!body.transaction_id||body.transaction_id.length>200)return reply({ok:false},400);
    const db=createAdminSupabaseClient();
    const result=await db.from('square_checkout_attempts').select('household_id').eq('id',id).eq('kind','class').eq('environment',squareConfig().environment).maybeSingle();
    if(result.error||!result.data)return reply({ok:false},409);
    const attempt=await readClassCheckout(db,result.data.household_id,id);
    if(!attempt?.payload.counter_pos)return reply({ok:false},409);
    const settled=await verifyClassCounterPos(db,attempt,body.transaction_id);
    return reply({ok:true,status:settled.status==='completed'?'paid':'pending'});
  } catch{return reply({ok:false,status:'pending'},503);}
}
