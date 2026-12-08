import { reconcileOpenPlayPayments } from '@/lib/soft-opening-payments';
import { getAdmissionPrepayments } from '@/lib/admission-prepayments';
import { readInfantSiblingAdmission } from '@/lib/infant-sibling-admission';
import type {SupabaseClient} from '@supabase/supabase-js';
import {requirePaymentFlow,squareConfig,squareRequest,squareSiteUrl,assertUsd,type SquareOrder} from '@/lib/square-client';
import { createPosReturnState } from '@/lib/square-pos-return-token';
import { linkedSquareFamilyCustomer } from '@/lib/square-family-customers';
type SquarePayment={id:string;source_type?:string;tip_money?:{amount?:number;currency?:string};order_id?:string;location_id?:string;status?:string;amount_money?:{amount?:number;currency?:string};refunded_money?:{amount?:number;currency?:string};note?:string;created_at?:string;updated_at?:string};
async function saveSquarePaymentReceipt(admin: SupabaseClient,payment: SquarePayment) {
  const config = squareConfig();
  if (!payment.order_id || payment.location_id !== config.locationId || payment.amount_money?.currency !== 'USD'
    || !Number.isSafeInteger(payment.amount_money.amount) || !payment.updated_at || !Number.isFinite(Date.parse(payment.updated_at))) {
    throw new Error('Invalid Square payment receipt');
  }
  const { error } = await admin.rpc('save_square_payment_receipt',{
    p_environment:config.environment,p_payment:payment.id,p_order:payment.order_id,p_amount:payment.amount_money.amount,
    p_refunded:payment.refunded_money?.amount ?? 0,p_status:payment.status,p_updated:payment.updated_at,
  });
  if (error) throw new Error(error.message);
}

export type PosSale={id:string;environment:string;location_id:string;created_by_user_id:string;amount_cents:number;status:string;order_id:string|null;created_at:string;launched_at?:string|null;checkin_ids?:string[]};
export async function startAdmissionPos(admin:SupabaseClient,checkinIds:string[],userId:string,tender: 'CARD' | 'CASH' = 'CARD',role = 'staff'){
 const config=requirePaymentFlow('admission_pos');const appId=process.env.SQUARE_APPLICATION_ID;
 if(tender === 'CARD' && (!appId||(config.environment==='production'&&!appId.startsWith('sq0idp-'))))throw new Error('Square POS Application ID is not configured');
 const siteUrl=squareSiteUrl();
 const pending = await admin.from('admission_pos_sales').select('*')
   .eq('environment',config.environment).eq('status','open').limit(101);
 if (pending.error || (pending.data?.length ?? 0) > 100) throw new Error('Unable to verify pending Square payments. Refresh first.');
 const launched = (pending.data ?? []).find(sale => sale.launched_at && sale.checkin_ids?.some((id: string) => checkinIds.includes(id)));
 if (launched) {
   if (launched.created_by_user_id !== userId) throw new Error('A Square payment is already in progress for these check-ins');
   if (tender === 'CASH' && launched.order_id === `cash:${launched.id}` && checkinIds.length === launched.checkin_ids.length && checkinIds.every(id => launched.checkin_ids.includes(id))) return recordAdmissionCash(admin, launched as PosSale, role);
   if (tender === 'CASH') throw new Error('A Square card checkout is already open. Reconcile it before recording cash.');
   return {id:launched.id,pending:true,url:null};
 }
 const pricing = await readInfantSiblingAdmission(admin, checkinIds, config.environment);
 // Entry may be recorded with an unfinished online checkout. Counter collection
 // still verifies that checkout before freezing or launching another charge.
 const [, customer] = await Promise.all([
   reconcileOpenPlayPayments(admin, pricing.householdId),
   linkedSquareFamilyCustomer(admin, pricing.householdId),
 ]);
 const advance = await getAdmissionPrepayments(admin,pricing.visits.map(visit=>({...visit,household_id:pricing.householdId})),config.environment);
 if (advance.some(visit=>checkinIds.includes(visit.id) && visit.payment_status==='prepaid')) throw new Error('Admission is already prepaid. Refresh before collecting payment.');
 // UI excludes free infants. Freeze their underlying unpaid rows with the rest
 // of the family so the installed full-family and single-operator guards apply.
 const freeIds = new Set(pricing.priced.filter(row => row.infant_sibling_free).map(row => row.id));
 checkinIds = [...new Set([...checkinIds, ...pricing.visits.filter(row => freeIds.has(row.id) && row.price_cents > 0).map(row => row.id)])];
 const pricedTotal = pricing.priced.filter(row => checkinIds.includes(row.id)).reduce((total, row) => total + (row.payment_status === 'due' ? row.price_cents : 0), 0);
 if (pricedTotal <= 0) throw new Error('No admission payment is due. Refresh admission status.');
 const {data,error}=await admin.rpc('prepare_admission_pos',{p_ids:checkinIds,p_user:userId,p_environment:config.environment,p_location:config.locationId});
 if(error)throw new Error(error.message);const sale=data as PosSale;
 if (sale.launched_at) return {id:sale.id,pending:true,url:null};
 const billed = pricing.visits.filter(row => checkinIds.includes(row.id));
 if (billed.length !== checkinIds.length || billed.some(row => row.payment_status !== 'due' || row.price_cents <= 0)
   || billed.reduce((total, row) => total + row.price_cents, 0) !== sale.amount_cents) throw new Error('Family admission changed. Refresh before payment.');
 // Claim and lower the frozen total in ONE database update. Only its winner can
 // edit the included fee rows or receive a launch URL. Already launched sales
 // and completed receipts retain their original amounts.
 const {data:claimed,error:claimError}=await admin.from('admission_pos_sales').update({launched_at:new Date().toISOString(),amount_cents:pricedTotal,...(tender === 'CASH' ? {order_id:`cash:${sale.id}`} : {})})
   .eq('id',sale.id).eq('status','open').eq('amount_cents',sale.amount_cents).is('launched_at',null).select('id').maybeSingle();
 if(claimError)throw new Error(claimError.message);
 if(!claimed)return {id:sale.id,pending:true,url:null};
 for (const row of billed.filter(row => (pricing.priced.find(priced => priced.id === row.id)?.price_cents ?? row.price_cents) !== row.price_cents)) {
   const amount = pricing.priced.find(priced => priced.id === row.id)!.price_cents;
   const corrected = await admin.from('checkins').update({price_cents:amount,
     notes:[row.notes, `${amount === 0 ? 'Infant admission included' : `Age-based admission $${amount / 100}`}; original unpaid fee $${(row.price_cents/100).toFixed(2)}; POS ${sale.id}.`].filter(Boolean).join('\n')})
     .eq('id',row.id).eq('payment_status','due').eq('price_cents',row.price_cents).select('id').maybeSingle();
   if (corrected.error || !corrected.data) throw new Error('Admission discount needs review. No new Square launch was created. Refresh payment status.');
 }
 sale.amount_cents = pricedTotal;
 if (tender === 'CASH') { sale.order_id = `cash:${sale.id}`; return recordAdmissionCash(admin, sale, role); }
 return {id:sale.id,pending:false,url:`square-commerce-v1://payment/create?data=${encodeURIComponent(JSON.stringify({
  amount_money:{amount:sale.amount_cents,currency_code:'USD'},callback_url:`${siteUrl}/staff/checkin`,client_id:appId,version:'1.3',location_id:config.locationId,state:createPosReturnState(sale.id),
  notes:`LW admission ${sale.id}`,options:{supported_tender_types:['CREDIT_CARD','SQUARE_GIFT_CARD'],clear_default_fees:true,auto_return:true},
  ...(customer?{customer_id:customer.id}:{}),
 }))}`};
}

/** Records cash already received at the desk; Square moves no money for CASH. */
async function recordAdmissionCash(admin: SupabaseClient, sale: PosSale, role: string) {
 const config = squareConfig();
 if (sale.status !== 'open' || sale.order_id !== `cash:${sale.id}` || !sale.checkin_ids?.length) throw new Error('This checkout is not a cash recording.');
 const pricing = await readInfantSiblingAdmission(admin,sale.checkin_ids,config.environment);
 const billed = pricing.visits.filter(row=>sale.checkin_ids!.includes(row.id));
 const amounts = pricing.priced.filter(row=>sale.checkin_ids!.includes(row.id));
 if (billed.length !== sale.checkin_ids.length || billed.some(row=>row.payment_status !== 'due') || amounts.reduce((sum,row)=>sum+row.price_cents,0) !== sale.amount_cents) throw new Error('Frozen cash admission changed. Ask the owner to review before collecting again.');
 for (const row of billed) {
   const amount = amounts.find(priced=>priced.id===row.id)!.price_cents;
   if (row.price_cents === amount) continue;
   const updated = await admin.from('checkins').update({price_cents:amount,notes:[row.notes,`Cash admission fee adjusted from $${row.price_cents/100}; sale ${sale.id}.`].filter(Boolean).join('\n')})
     .eq('id',row.id).eq('payment_status','due').eq('price_cents',row.price_cents).select('id').maybeSingle();
   if (updated.error || !updated.data) throw new Error('Cash admission changed. Retry cash recording.');
 }
 const {order} = await squareRequest<{order:SquareOrder}>('/v2/orders','POST',{
   idempotency_key:`cash-order:${sale.id}`,order:{location_id:config.locationId,reference_id:sale.id,
     metadata:{recorded_by_user_id:sale.created_by_user_id,recorded_by_role:role,payment_method:'cash'},
     line_items:[{name:'Walk-in admission',quantity:'1',note:`LW admission ${sale.id}`,base_price_money:{amount:sale.amount_cents,currency:'USD'}}]},
 });
 if (!order.id || order.location_id !== config.locationId) throw new Error('Cash order needs review. Retry cash recording.');
 assertUsd(order.total_money,sale.amount_cents);
 const {payment} = await squareRequest<{payment:SquarePayment}>('/v2/payments','POST',{
   idempotency_key:`cash:${sale.id}`,source_id:'CASH',location_id:config.locationId,order_id:order.id,
   amount_money:{amount:sale.amount_cents,currency:'USD'},cash_details:{buyer_supplied_money:{amount:sale.amount_cents,currency:'USD'}},
   note:`LW admission ${sale.id}`,
 });
 if (!payment.id || payment.source_type !== 'CASH' || payment.status !== 'COMPLETED' || payment.order_id !== order.id) throw new Error('Cash receipt needs review. Retry cash recording.');
 await verifyAdmissionPos(admin,sale,order.id);
 return {id:sale.id,status:'paid',payment_method:'cash',url:null,pending:false};
}

export async function verifyAdmissionPos(admin:SupabaseClient,sale:PosSale,orderId:string){
 const config=squareConfig();if(sale.environment!==config.environment||sale.location_id!==config.locationId)throw new Error('POS environment mismatch');
 if(sale.status==='paid'&&sale.order_id===orderId)return {status:'paid'};
 if(sale.status!=='open')throw new Error('This POS sale requires staff review');
 const {order}=await squareRequest<{order:SquareOrder}>(`/v2/orders/${encodeURIComponent(orderId)}`);
 if(order.id!==orderId||order.location_id!==config.locationId||!['OPEN','COMPLETED'].includes(order.state??''))throw new Error('Square POS order does not match');
 const tip=order.total_tip_money?.amount??0;
 if(!Number.isSafeInteger(tip)||tip<0||(tip>0&&order.total_tip_money?.currency!=='USD'))throw new Error('Square tip requires review');
 assertUsd(order.total_money,sale.amount_cents+tip);
 const paymentIds=(order.tenders??[]).map(tender=>tender.payment_id);
 if(paymentIds.some(id=>!id)||new Set(paymentIds).size!==paymentIds.length)throw new Error('Square payment references require review');
 const payments:SquarePayment[]=[];
 for(const tender of order.tenders??[]){
  if(!tender.payment_id)throw new Error('A completed Square receipt is required');
  const {payment}=await squareRequest<{payment:SquarePayment}>(`/v2/payments/${encodeURIComponent(tender.payment_id)}`);
  // Square gift cards also use source_type CARD (card_brand SQUARE_GIFT_CARD).
  // Verify every unique tender before persisting any receipt or settling admission.
  if(payment.id!==tender.payment_id||!['CARD','CASH'].includes(payment.source_type ?? '')||payment.order_id!==orderId||payment.location_id!==config.locationId||payment.status!=='COMPLETED'||payment.amount_money?.currency!=='USD'||(payment.refunded_money?.amount??0)!==0||!Number.isSafeInteger(payment.amount_money.amount)||payment.amount_money.amount!<=0)throw new Error('Square payment requires review');
  // A callback/state alone is not payment proof. The provider's note binds this receipt to our frozen sale.
  if(payment.note!==`LW admission ${sale.id}`&&!order.line_items?.some(line=>line.note===`LW admission ${sale.id}`))throw new Error('Square receipt reference does not match this check-in');
  if(!payment.created_at||!Number.isFinite(Date.parse(payment.created_at))||Date.parse(payment.created_at)<Date.parse(sale.created_at)-60000)throw new Error('Square receipt predates this check-in');
  if(payment.tip_money&&(!Number.isSafeInteger(payment.tip_money.amount)||payment.tip_money.amount!<0||payment.tip_money.currency!=='USD'))throw new Error('Square tip requires review');
  payments.push(payment);
 }
 if(!payments.length||payments.reduce((sum,p)=>sum+p.amount_money!.amount!,0)!==sale.amount_cents)throw new Error('Square paid amount does not match');
 if(payments.reduce((sum,p)=>sum+(p.tip_money?.amount??0),0)!==tip)throw new Error('Square tip requires review');
 const cashPayment = payments.find(payment=>payment.source_type==='CASH');
 if (cashPayment) {
  if (!sale.checkin_ids?.length || payments.length !== 1 || order.metadata?.payment_method !== 'cash' || order.metadata?.recorded_by_user_id !== sale.created_by_user_id) throw new Error('Cash receipt operator does not match.');
  const visitors = await admin.from('checkins').select('person_id').in('id',sale.checkin_ids);
 if (visitors.error) throw new Error('Cash received. Retry to save admission records.');
 const people = await admin.from('people').select('household_id').in('id',(visitors.data ?? []).map(row=>row.person_id));
 const families = [...new Set<string>((people.data ?? []).map(row=>row.household_id))];
 if (people.error || families.length !== 1) throw new Error('Cash family record needs review.');
 const audit = await admin.from('membership_events').upsert({id:sale.id,household_id:families[0],action:'admission_cash_payment',
   created_by_user_id:sale.created_by_user_id,created_by_role:order.metadata?.recorded_by_role ?? 'staff',
   notes:JSON.stringify({version:1,method:'cash',environment:config.environment,sale_id:sale.id,checkin_ids:sale.checkin_ids,
     amount_cents:sale.amount_cents,order_id:order.id,payment_id:cashPayment.id,paid_at:cashPayment.created_at})},{onConflict:'id'});
 if (audit.error) throw new Error('Cash receipt is saved in Square. Retry cash recording to finish.');
 }
 for(const payment of payments)await saveSquarePaymentReceipt(admin,payment);
 const {error}=await admin.rpc('fulfill_admission_pos',{p_id:sale.id,p_order:orderId,p_amount:sale.amount_cents});
 if(error)throw new Error(error.message);return {status:'paid'};
}

/** Reconcile before releasing a launch that staff explicitly checked on the iPad. */
export async function recoverAdmissionPos(admin:SupabaseClient,sale:PosSale,userId:string,confirmed:boolean){
 if(!confirmed||sale.created_by_user_id!==userId)throw new Error('Check Square on this iPad and confirm its checkout is closed with no completed, pending or offline payment.');
 if(sale.status==='paid')return {status:'paid'};
 if(sale.status==='cancelled')return {status:'cancelled'};
 if(sale.order_id===`cash:${sale.id}`)throw new Error('Cash recording is pending. Use Retry cash recording; do not start another payment.');
 if(sale.status!=='open')throw new Error('This payment requires owner review');
 const config=squareConfig();
 if(sale.environment!==config.environment||sale.location_id!==config.locationId)throw new Error('POS environment mismatch');
 if(!sale.launched_at||Date.now()-Date.parse(sale.launched_at)<60000)throw new Error('Wait one minute after the launch, then check Square before resetting.');
 const matching=await matchingAdmissionPayments(sale);
 if(matching.some(payment=>!['COMPLETED','FAILED','CANCELED'].includes(payment.status??'')))throw new Error('Square still has a pending payment. Finish or cancel it in Square first.');
 const completed=matching.filter(payment=>payment.status==='COMPLETED');
 if(completed.length){
  const orderIds=[...new Set(completed.map(payment=>payment.order_id))];
  if(orderIds.length!==1||!orderIds[0])throw new Error('Multiple or unclear Square payments require owner review. Do not charge again.');
  await verifyAdmissionPos(admin,sale,orderIds[0]);
  return {status:'paid'};
 }
 const {error}=await admin.rpc('cancel_admission_pos_after_review',{p_id:sale.id,p_user:userId});
 if(error)throw new Error(error.message);
 return {status:'cancelled'};
}

async function matchingAdmissionPayments(sale:PosSale){
 const config=squareConfig();
 if(sale.environment!==config.environment||sale.location_id!==config.locationId)throw new Error('POS environment mismatch');
 const query=new URLSearchParams({location_id:config.locationId,begin_time:new Date(Date.parse(sale.created_at)-60000).toISOString(),end_time:new Date().toISOString(),sort_order:'ASC',limit:'100'});
 const matching:SquarePayment[]=[];let cursor:string|undefined;
 const orders=new Map<string,SquareOrder>();
 for(let page=0;page<10;page++){
  if(cursor)query.set('cursor',cursor);
  const result=await squareRequest<{payments?:SquarePayment[];cursor?:string}>(`/v2/payments?${query}`);
  for(const payment of result.payments??[]){
   let matches=payment.note===`LW admission ${sale.id}`;
   if(!matches&&payment.order_id){
    if(!orders.has(payment.order_id))orders.set(payment.order_id,(await squareRequest<{order:SquareOrder}>(`/v2/orders/${encodeURIComponent(payment.order_id)}`)).order);
    matches=orders.get(payment.order_id)?.line_items?.some(line=>line.note===`LW admission ${sale.id}`)??false;
   }
   if(matches)matching.push(payment);
  }
  cursor=result.cursor;if(!cursor)break;
 }
 if(cursor)throw new Error('Too many transactions to verify safely. Contact the owner before retrying.');
 return matching;
}

/** Provider-only reconciliation. Never cancels a launch or starts another charge. */
export async function reconcileAdmissionPos(admin:SupabaseClient,sale:PosSale){
 if(sale.status==='paid')return {status:'paid' as const};
 if(sale.status==='cancelled')return {status:'cancelled' as const};
 if(sale.status!=='open')throw new Error('This payment requires owner review');
 if(!sale.launched_at)return {status:'pending' as const};
 const matching=await matchingAdmissionPayments(sale);
 if(matching.some(payment=>!['COMPLETED','FAILED','CANCELED'].includes(payment.status??'')))return {status:'pending' as const};
 const completed=matching.filter(payment=>payment.status==='COMPLETED');
 if(!completed.length)return {status:'pending' as const};
 const orderIds=[...new Set(completed.map(payment=>payment.order_id))];
 if(orderIds.length!==1||!orderIds[0])throw new Error('Multiple or unclear Square payments require owner review. Do not charge again.');
 await verifyAdmissionPos(admin,sale,orderIds[0]);
 return {status:'paid' as const};
}

/** Refresh the shared desk, including launches made by another staff session.
 * Read one provider payment history and cache order lookups for the whole batch.
 * This only verifies receipts; it never launches, cancels or refunds a payment.
 */
export async function refreshAdmissionPosSales(admin: SupabaseClient, sales: PosSale[]) {
 const results = new Map<string, 'paid' | 'pending' | 'review'>();
 const active = sales.filter(sale => sale.status === 'open' && sale.launched_at);
 for (const sale of sales) results.set(sale.id, sale.status === 'paid' ? 'paid' : 'pending');
 if (!active.length) return results;
 try {
  const config = squareConfig();
  if (active.length > 30 || active.some(sale => sale.environment !== config.environment || sale.location_id !== config.locationId)) throw new Error('POS environment mismatch');
  const earliest = Math.min(...active.map(sale => Date.parse(sale.created_at))) - 60000;
  const query = new URLSearchParams({location_id:config.locationId,begin_time:new Date(earliest).toISOString(),end_time:new Date().toISOString(),sort_order:'ASC',limit:'100'});
  const payments: SquarePayment[] = []; let cursor: string | undefined;
  for (let page=0; page<10; page++) {
   if (cursor) query.set('cursor',cursor);
   const result = await squareRequest<{payments?:SquarePayment[];cursor?:string}>(`/v2/payments?${query}`);
   payments.push(...(result.payments ?? [])); cursor=result.cursor; if (!cursor) break;
  }
  if (cursor) throw new Error('Payment history is incomplete');
  const references = new Map(active.map(sale => [`LW admission ${sale.id}`, sale.id]));
  const matching = new Map<string, SquarePayment[]>();
  const orders = new Map<string, Promise<SquareOrder>>();
  // Bound concurrent provider reads, sharing each order across every staff sale.
  for (let offset=0; offset<payments.length; offset+=8) {
   await Promise.all(payments.slice(offset,offset+8).map(async payment => {
    let id = references.get(payment.note ?? '');
    if (!id && payment.order_id) {
     if (!orders.has(payment.order_id)) orders.set(payment.order_id,squareRequest<{order:SquareOrder}>(`/v2/orders/${encodeURIComponent(payment.order_id)}`).then(result=>result.order));
     const order = await orders.get(payment.order_id)!;
     id = order.line_items?.map(line=>references.get(line.note ?? '')).find(Boolean);
    }
    if (id) { const rows=matching.get(id) ?? []; rows.push(payment); matching.set(id,rows); }
   }));
  }
  for (const sale of active) {
   const receipts = matching.get(sale.id) ?? [];
   if (receipts.some(payment=>!['COMPLETED','FAILED','CANCELED'].includes(payment.status ?? ''))) continue;
   const complete = receipts.filter(payment=>payment.status==='COMPLETED');
   if (!complete.length) continue;
   const orderIds = [...new Set(complete.map(payment=>payment.order_id))];
   if (orderIds.length!==1 || !orderIds[0]) { results.set(sale.id,'review'); continue; }
   try { await verifyAdmissionPos(admin,sale,orderIds[0]); results.set(sale.id,'paid'); }
   catch { results.set(sale.id,'review'); }
  }
 } catch { for (const sale of active) results.set(sale.id,'review'); }
 return results;
}
