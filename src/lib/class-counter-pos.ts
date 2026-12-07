import type { SupabaseClient } from '@supabase/supabase-js';
import { classCheckoutRequest, readClassCheckout, startClassCheckout, reconcileClassCheckout, verifyClassPaymentProof, type ClassCheckout } from '@/lib/class-checkout';
import { squareConfig, squareRequest, squareSiteUrl, type SquareOrder } from '@/lib/square-client';
import { createPosReturnState } from '@/lib/square-pos-return-token';
import { classRosterPaymentChoice } from '@/lib/class-rosters';

const checked = <T,>(result: {data:T;error:{message:string}|null}):T => {if(result.error)throw Error(result.error.message);return result.data;};
export const classPosNote = (id:string) => `LW class ${id}`;
export async function readClassCounterRegistration(db:SupabaseClient,classId:string,registrationId:string) {
  const reg=checked(await db.from('class_registrations').select('id,class_id,person_id,household_id,status,customer_note').eq('id',registrationId).eq('class_id',classId).maybeSingle());
  if(!reg)throw Error('Class registration not found.');
  return reg;
}
export async function startClassCounterPos(db:SupabaseClient,input:{classId:string;registrationId:string;userId:string;role:string}) {
  const cfg=squareConfig();
  const appId=process.env.SQUARE_APPLICATION_ID || process.env.NEXT_PUBLIC_SQUARE_APPLICATION_ID;
  if(!appId||(cfg.environment==='production'&&!appId.startsWith('sq0idp-')))throw Error('Square POS Application ID is not configured.');
  const reg=await readClassCounterRegistration(db,input.classId,input.registrationId);
  if(['scheduled','attended'].includes(reg.status))return {status:'paid',url:null};
  if(classRosterPaymentChoice(reg.status,reg.customer_note)!=='arrival')throw Error('Choose a registration with Pay at counter selected.');
  const current=await readClassCheckout(db,reg.household_id);
  if(current?.payload.counter_pos) {
    if(!current.payload.assignments.some(row=>row.class_id===reg.class_id&&row.person_id===reg.person_id))throw Error('This family has another Square payment in progress. Finish it first.');
    const settled=await reconcileClassCounterPos(db,current);
    return {status:settled.status==='completed'?'paid':settled.status==='needs_review'?'review':'pending',url:null,id:settled.id};
  }
  if(current && current.payload.provider_request?.checkout_mode !== 'counter_pos') throw Error('This family has an online class payment in progress. Finish or close that checkout first.');
  const klass=checked(await db.from('classes').select('id,status,start_time,end_time').eq('id',input.classId).maybeSingle());
  if(!klass||klass.status!=='scheduled'||!Number.isFinite(Date.parse(klass.end_time))||Date.parse(klass.end_time)<=Date.now())throw Error('Choose an active or upcoming class session.');
  let attempt=await startClassCheckout(db,{householdId:reg.household_id,userId:input.userId,role:input.role,counterPos:true,allowStarted:true,
    request:classCheckoutRequest({person_id:reg.person_id,items:[{class_id:reg.class_id}]})});
  if(attempt.payment_url||attempt.payload.counter_pos)throw Error('Square payment is already in progress. Refresh payment status before charging again.');
  const frozen=checked(await db.rpc('freeze_square_checkout_request',{p_id:attempt.id,p_request:{checkout_mode:'counter_pos'}}));
  if(frozen?.checkout_mode !== 'counter_pos') throw Error('An online payment is already in progress. Close it before collecting at the counter.');
  attempt=checked(await db.from('square_checkout_attempts').select('*').eq('id',attempt.id).single()) as ClassCheckout;
  if(attempt.payload.counter_pos)return {status:'pending',url:null,id:attempt.id};
  const payload={...attempt.payload,counter_pos:{launched_at:new Date().toISOString(),launched_by:input.userId,registration_id:reg.id}};
  const claimed=checked(await db.from('square_checkout_attempts').update({payload,status:'open',hold_expires_at:new Date(Date.now()+86400_000).toISOString()})
    .eq('id',attempt.id).eq('status','creating').eq('payload',JSON.stringify(attempt.payload)).select('*').maybeSingle()) as ClassCheckout|null;
  if(!claimed)return {status:'pending',url:null,id:attempt.id};
  attempt=claimed;
  return {status:'pending',id:attempt.id,url:`square-commerce-v1://payment/create?data=${encodeURIComponent(JSON.stringify({
    amount_money:{amount:attempt.expected_amount_cents,currency_code:'USD'},callback_url:`${squareSiteUrl()}/staff/checkin`,
    client_id:appId,version:'1.3',location_id:cfg.locationId,state:`class.${createPosReturnState(attempt.id)}`,
    notes:classPosNote(attempt.id),options:{supported_tender_types:['CREDIT_CARD'],clear_default_fees:true,auto_return:true},
  }))}`};
}
export async function verifyClassCounterPos(db:SupabaseClient,attempt:ClassCheckout,orderId:string) {
  if(!attempt.payload.counter_pos)throw Error('This is not a class counter payment.');
  if(attempt.status==='completed')return attempt;
  if(attempt.order_id&&attempt.order_id!==orderId)throw Error('A different receipt is already attached to this payment.');
  if(!['creating','open'].includes(attempt.status))throw Error('This payment needs staff review.');
  const proof=await verifyClassPaymentProof({...attempt,order_id:orderId});
  if(!proof.receipts.length)throw Error('Square has not confirmed this payment.');
  if(!attempt.order_id) {
    const saved=checked(await db.from('square_checkout_attempts').update({order_id:orderId}).eq('id',attempt.id).eq('status','open').is('order_id',null).select('*').maybeSingle()) as ClassCheckout|null;
    attempt=saved??checked(await db.from('square_checkout_attempts').select('*').eq('id',attempt.id).single()) as ClassCheckout;
    if(attempt.order_id!==orderId)throw Error('The class payment changed. Refresh before continuing.');
  }
  return reconcileClassCheckout(db,attempt);
}
/** Provider notes locate the sale even when iOS returns to a different browser. */
export async function reconcileClassCounterPos(db:SupabaseClient,attempt:ClassCheckout) {
  if(!attempt.payload.counter_pos)throw Error('This is not a class counter payment.');
  if(['completed','cancelled','needs_review'].includes(attempt.status))return attempt;
  if(attempt.order_id)return reconcileClassCheckout(db,attempt);
  let cursor:string|undefined;
  const orders=new Set<string>();
  const orderCache=new Map<string,SquareOrder>();
  for(let page=0;page<20;page++) {
    const query=new URLSearchParams({location_id:squareConfig().locationId,begin_time:attempt.payload.counter_pos.launched_at,sort_order:'DESC',limit:'100'});
    if(cursor)query.set('cursor',cursor);
    const result=await squareRequest<{payments?:Array<{note?:string;order_id?:string;status?:string}>;cursor?:string}>(`/v2/payments?${query}`);
    const candidates=(result.payments??[]).filter(payment=>!['CANCELED','FAILED'].includes(payment.status??''));
    const unknownOrderIds=[...new Set(candidates.filter(payment=>payment.note!==classPosNote(attempt.id)&&payment.order_id&&!orderCache.has(payment.order_id)).map(payment=>payment.order_id!))];
    if(unknownOrderIds.length) {
      const batch=await squareRequest<{orders?:SquareOrder[];errors?:unknown[]}>('/v2/orders/batch-retrieve','POST',{location_id:squareConfig().locationId,order_ids:unknownOrderIds});
      if(batch.errors?.length)throw Error('Square order lookup is incomplete. Do not reset or charge again.');
      for(const order of batch.orders??[]) {
        if(!unknownOrderIds.includes(order.id)||order.location_id!==squareConfig().locationId)throw Error('Square order lookup needs review.');
        orderCache.set(order.id,order);
      }
      if(unknownOrderIds.some(id=>!orderCache.has(id)))throw Error('Square order lookup is incomplete. Do not reset or charge again.');
    }
    for(const payment of candidates) {
      const matches=payment.note===classPosNote(attempt.id)||Boolean(payment.order_id&&orderCache.get(payment.order_id)?.line_items?.some(line=>line.note===classPosNote(attempt.id)));
      if(!matches)continue;
      if(payment.status==='COMPLETED'&&payment.order_id)orders.add(payment.order_id);
      else throw Error('A Square payment is pending. Do not charge again.');
    }
    cursor=result.cursor;
    if(!cursor)break;
  }
  if(cursor||orders.size>1)throw Error('Class payment receipts need review before another charge.');
  return orders.size?verifyClassCounterPos(db,attempt,[...orders][0]):attempt;
}
export async function resetClassCounterPos(db:SupabaseClient,attempt:ClassCheckout,userId:string,confirmed:boolean) {
  const pos=attempt.payload.counter_pos;
  if(!confirmed||!pos||pos.launched_by!==userId||Date.now()-Date.parse(pos.launched_at)<60_000)throw Error('Check Square on this iPad first. Confirm there is no completed, pending or offline payment, and wait at least one minute after launch.');
  const settled=await reconcileClassCounterPos(db,attempt);
  if(settled.status==='completed'||settled.status==='needs_review')return settled;
  if(settled.order_id)throw Error('Square has a receipt for this checkout. Do not reset or charge again.');
  const saved=checked(await db.from('square_checkout_attempts').update({status:'cancelled'}).eq('id',settled.id).eq('status','open').is('order_id',null).eq('payload',JSON.stringify(settled.payload)).select('*').maybeSingle()) as ClassCheckout|null;
  if(!saved)throw Error('Class payment changed. Refresh payment status.');
  return saved;
}
