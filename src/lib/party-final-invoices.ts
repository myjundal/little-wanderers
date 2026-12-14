import { createHash, randomUUID } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { assertSquarePaymentUrl, assertUsd, squareConfig, squareRequest, type SquareInvoice, type SquareOrder } from '@/lib/square-client';
import { readRevenueEvidence } from '@/lib/service-day-revenue-data';
import { getPartyDateKey } from '@/lib/party-config';
import type { InvoiceBooking } from '@/lib/square-party';

export const PARTY_FINAL_INVOICE_MARKER = '[Final party invoice v1]';
export const PARTY_FINAL_INVOICE_TITLE = 'Little Wanderers Birthday Party Balance';
const OWNER = '5054a175-2ba6-4023-a289-a9b0635ccc5f';
const action = 'party_final_invoice';
type Party = InvoiceBooking & { notes: string | null; updated_at: string; price_quote_cents: number; remaining_balance_cents: number };
type Invoice = Omit<SquareInvoice, 'payment_requests'> & { delivery_method?: string; title?: string; sale_or_service_date?: string; accepted_payment_methods?: Record<string, boolean>; store_payment_method_enabled?: boolean; payment_requests?: Array<NonNullable<SquareInvoice['payment_requests']>[number] & { automatic_payment_source?: string; tipping_enabled?: boolean }> };
type Journal = { version: 1; party_id: string; household_id: string; environment: string; location_id: string; customer_id: string; email: string; message: string; balance_cents: number; paid_before_cents: number; total_cents: number; service_date: string; due_date: string; original_order_id: string; original_invoice_id: string; original_total_cents: number; state: 'prepared' | 'canceled' | 'draft' | 'sent' | 'settled'; new_order_id?: string; new_invoice_id?: string; invoice_version?: number; invoice_status?: string; url?: string; sent_at?: string; lease_token?: string; lease_until?: number };
export type FinalPartyInvoiceInput = { partyId: string; balanceCents: number; message: string };
const checked = <T>(r: {data:T;error:unknown}) => { if (r.error) throw new Error('Unable to verify the party invoice record.'); return r.data as NonNullable<T>; };
const stableId = (value: string) => { const h = createHash('sha256').update(value).digest('hex').slice(0,32).split(''); h[12]='5'; h[16]='8'; const s=h.join(''); return `${s.slice(0,8)}-${s.slice(8,12)}-${s.slice(12,16)}-${s.slice(16,20)}-${s.slice(20)}`; };
const journalId = (party: string) => stableId(`party-final-invoice:v1:${squareConfig().environment}:${party}`);
const snapshotId = (party: string) => stableId(`party-final-invoice-snapshot:v1:${squareConfig().environment}:${party}`);
function config() { const c=squareConfig(); if(c.environment==='production' && process.env.VERCEL_ENV && process.env.VERCEL_ENV!=='production') throw new Error('Production party invoices require the production website.'); return c; }
const readParty = async (db: SupabaseClient,id: string) => checked(await db.from('party_bookings').select('*').eq('id',id).single()) as Party;
async function readJournal(db: SupabaseClient, party: string) {
  const row=checked(await db.from('membership_events').select('id,household_id,created_by_user_id,created_by_role,notes').eq('id',journalId(party)).eq('action',action).maybeSingle());
  if(!row) return null;
  const j=JSON.parse(row.notes) as Journal,c=config();
  if(j.version!==1 || j.party_id!==party || j.household_id!==row.household_id || j.environment!==c.environment || j.location_id!==c.locationId || row.created_by_user_id!==OWNER || row.created_by_role!=='owner') throw new Error('Final party invoice journal needs owner review.');
  return {row,j};
}
async function save(db: SupabaseClient, party: string, patch: Partial<Journal>, token?: string) {
  for(let attempt=0;attempt<4;attempt++) {
    const record=await readJournal(db,party); if(!record) throw new Error('Final party invoice journal is missing.');
    const {j,row}=record;
    if(token && j.lease_token!==token) throw new Error('Another invoice request is in progress.');
    for(const key of ['new_order_id','new_invoice_id'] as const) if(j[key] && patch[key] && j[key]!==patch[key]) throw new Error('Invoice provider references changed.');
    const order=['prepared','canceled','draft','sent','settled'];
    const state=patch.state && order.indexOf(patch.state)>order.indexOf(j.state)?patch.state:j.state;
    const merged={...j,...patch,state};
    if(j.invoice_version!==undefined && patch.invoice_version!==undefined && j.invoice_version>patch.invoice_version) throw new Error('A newer invoice state already exists.');
    const changed=checked(await db.from('membership_events').update({notes:JSON.stringify(merged)}).eq('id',row.id).eq('notes',row.notes).select('id').maybeSingle());
    if(changed) return merged;
  }
  throw new Error('The invoice changed concurrently. Retry the same request.');
}
function validateMapping(p: Party,j: Journal) {
  const c=config();
  if(p.id!==j.party_id || p.household_id!==j.household_id || p.square_environment!==c.environment || p.square_location_id!==c.locationId || p.square_customer_id!==j.customer_id || p.square_order_id!==j.original_order_id || p.square_invoice_id!==j.original_invoice_id || p.status!=='confirmed' || getPartyDateKey(new Date(p.start_time))!==j.service_date || ![j.original_total_cents,j.total_cents].includes(p.price_quote_cents) || p.deposit_paid_cents!==j.paid_before_cents || p.balance_paid_cents<0 || p.balance_paid_cents>j.balance_cents) throw new Error('The party or its original payment mapping changed.');
}
function invoiceIdentity(invoice: Invoice,j: Journal,original: boolean) {
  const expected=original?j.original_invoice_id:j.new_invoice_id,order=original?j.original_order_id:j.new_order_id;
  if(invoice.id!==expected || invoice.order_id!==order || invoice.location_id!==j.location_id || invoice.primary_recipient?.customer_id!==j.customer_id || !Number.isSafeInteger(invoice.version) || invoice.version<0 || invoice.primary_recipient.email_address?.trim().toLowerCase()!==j.email) throw new Error('Square invoice identity does not match the family.');
}
function completed(invoice: Invoice) { return (invoice.payment_requests??[]).reduce((sum,r)=>{const m=r.total_completed_amount_money;if(!m)return sum;if(m.currency!=='USD'||!Number.isSafeInteger(m.amount)||m.amount!<0)throw new Error('Invoice completed funds need review.');return sum+m.amount!;},0); }
async function originalProof(db: SupabaseClient,j: Journal, requireCanceled=false) {
  const p=await readParty(db,j.party_id); validateMapping(p,j);
  const [{invoice},{order}]=await Promise.all([squareRequest<{invoice:Invoice}>(`/v2/invoices/${encodeURIComponent(j.original_invoice_id)}`),squareRequest<{order:SquareOrder}>(`/v2/orders/${encodeURIComponent(j.original_order_id)}`)]);
  invoiceIdentity(invoice,j,true);
  if(order.id!==j.original_order_id || order.location_id!==j.location_id || order.customer_id!==j.customer_id || order.reference_id!==j.party_id || invoice.delivery_method!=='SHARE_MANUALLY' || completed(invoice)!==j.paid_before_cents) throw new Error('The original deposit or invoice changed.');
  if(invoice.status==='CANCELED') { assertUsd(order.total_money,j.paid_before_cents); if(order.state!=='COMPLETED') throw new Error('The canceled invoice deposit receipt is not complete.'); }
  else {
    if(requireCanceled || invoice.status!=='PARTIALLY_PAID' || order.state!=='OPEN') throw new Error('The original invoice has pending or additional payments.');
    assertUsd(order.total_money,j.original_total_cents);
    const requests=invoice.payment_requests??[],deposit=requests.find(r=>r.request_type==='DEPOSIT'),balance=requests.find(r=>r.request_type==='BALANCE');
    if(requests.length!==2 || !deposit || !balance || requests.some(r=>r.automatic_payment_source && r.automatic_payment_source!=='NONE')) throw new Error('The original payment schedule needs review.');
    assertUsd(deposit.computed_amount_money,j.paid_before_cents); assertUsd(balance.computed_amount_money,j.original_total_cents-j.paid_before_cents);
    if((deposit.total_completed_amount_money?.amount??0)!==j.paid_before_cents || (balance.total_completed_amount_money?.amount??0)!==0) throw new Error('The original balance has already been paid.');
  }
  const receipt=await readRevenueEvidence(j.original_order_id);
  if(receipt.payments.reduce((sum,p)=>sum+p.amount_cents,0)!==j.paid_before_cents || receipt.payments.some(p=>p.refunded_cents!==0) || receipt.tax_cents || receipt.tip_cents) throw new Error('The original deposit is pending, refunded, or mismatched.');
  return {party:p,invoice,order};
}
export async function previewFinalPartyInvoice(db: SupabaseClient,input: FinalPartyInvoiceInput) {
  const c=config();
  if(!Number.isSafeInteger(input.balanceCents)||input.balanceCents<=0||input.balanceCents>1000000||!input.message.trim()||input.message.length>1500) throw new Error('Choose the final balance and a short customer message.');
  const existing=await readJournal(db,input.partyId);
  if(existing) { if(existing.j.balance_cents!==input.balanceCents || existing.j.message!==input.message.trim())throw new Error('A different final invoice already exists for this party.'); return {journal:existing.j,prepared:null}; }
  const p=await readParty(db,input.partyId),household=checked(await db.from('households').select('id,name,email').eq('id',p.household_id).single());
  const email=household.email?.trim().toLowerCase();
  if(!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || p.status!=='confirmed' || p.square_environment!==c.environment || p.square_location_id!==c.locationId || !p.square_invoice_id || !p.square_order_id || !p.square_customer_id || p.deposit_paid_cents!==15000 || p.balance_paid_cents!==0 || p.price_quote_cents!==30000 || p.payment_review_required || p.notes?.includes(PARTY_FINAL_INVOICE_MARKER) || getPartyDateKey(new Date(p.start_time))>getPartyDateKey(new Date())) throw new Error('Verify the existing party, contact, and completed deposit first.');
  const j:Journal={version:1,party_id:p.id,household_id:p.household_id,environment:c.environment,location_id:c.locationId,customer_id:p.square_customer_id,email,message:input.message.trim(),balance_cents:input.balanceCents,paid_before_cents:15000,total_cents:input.balanceCents+15000,service_date:getPartyDateKey(new Date(p.start_time)),due_date:getPartyDateKey(new Date()),original_invoice_id:p.square_invoice_id,original_order_id:p.square_order_id,original_total_cents:p.price_quote_cents,state:'prepared'};
  const proof=await originalProof(db,j);
  if(proof.invoice.status!=='PARTIALLY_PAID') throw new Error('The existing invoice is already closed.');
  return {journal:j,prepared:proof};
}
export const publicFinalPartyInvoice = (j:Journal) => ({party_id:j.party_id,email:j.email,balance_cents:j.balance_cents,deposit_paid_cents:j.paid_before_cents,total_cents:j.total_cents,status:j.invoice_status||'PREPARING',url:j.url||null,sent_at:j.sent_at||null});
async function receiptLink(db: SupabaseClient,j: Journal,orderId: string,amount: number) {
  const id=stableId(`party-final-receipt:${j.environment}:${j.party_id}:${orderId}`),notes=JSON.stringify({version:1,environment:j.environment,party_booking_id:j.party_id,order_id:orderId,amount_cents:amount,source:'owner_final_party_invoice'});
  const result=await db.from('membership_events').insert({id,household_id:j.household_id,action:'party_receipt_link',created_by_user_id:OWNER,created_by_role:'owner',notes});
  if(result.error && result.error.code!=='23505')throw new Error('Unable to link the party receipt.');
  const saved=checked(await db.from('membership_events').select('notes').eq('id',id).single());if(saved.notes!==notes)throw new Error('The party receipt link changed.');
}
function validateFinalInvoice(invoice:Invoice,j:Journal) {
  invoiceIdentity(invoice,j,false);
  if(invoice.accepted_payment_methods?.card!==true || ['bank_account','square_gift_card','buy_now_pay_later','cash_app_pay'].some(key=>invoice.accepted_payment_methods?.[key]) || invoice.store_payment_method_enabled || invoice.payment_requests?.some(r=>r.tipping_enabled))throw new Error('The invoice payment methods changed.');
  if(invoice.delivery_method!=='EMAIL' || invoice.title!==PARTY_FINAL_INVOICE_TITLE || invoice.description!==j.message || invoice.sale_or_service_date!==j.service_date || invoice.payment_requests?.length!==1 || invoice.payment_requests[0].request_type!=='BALANCE' || invoice.payment_requests[0].automatic_payment_source!=='NONE' || invoice.payment_requests[0].due_date!==j.due_date) throw new Error('The final invoice settings changed.');
  assertUsd(invoice.payment_requests[0].computed_amount_money,j.balance_cents);
  const paid=completed(invoice);if(paid>j.balance_cents || !['DRAFT','UNPAID','PARTIALLY_PAID','PAYMENT_PENDING','PAID'].includes(invoice.status??'') || (invoice.status==='PAID'&&paid!==j.balance_cents))throw new Error('The final invoice payment needs owner review.');
  return paid;
}
export async function sendFinalPartyInvoice(db: SupabaseClient,input: FinalPartyInvoiceInput) {
  const preview=await previewFinalPartyInvoice(db,input);let j=preview.journal;
  if(preview.prepared) {
    const snapshot=await db.from('membership_events').insert({id:snapshotId(j.party_id),household_id:j.household_id,action:'party_final_invoice_snapshot',created_by_user_id:OWNER,created_by_role:'owner',notes:JSON.stringify(preview.prepared)});if(snapshot.error&&snapshot.error.code!=='23505')throw new Error('Unable to preserve the original invoice.');
    const inserted=await db.from('membership_events').insert({id:journalId(j.party_id),household_id:j.household_id,action,created_by_user_id:OWNER,created_by_role:'owner',notes:JSON.stringify(j)});if(inserted.error&&inserted.error.code!=='23505')throw new Error('Unable to save the invoice request.');
  }
  const record=await readJournal(db,j.party_id);if(!record)throw new Error('Invoice request is missing.');j=record.j;
  if(j.balance_cents!==input.balanceCents || j.message!==input.message.trim())throw new Error('A different final invoice already exists.');
  if(j.sent_at){await reconcileFinalPartyInvoice(db,j.party_id);return publicFinalPartyInvoice((await readJournal(db,j.party_id))!.j);}
  if((j.lease_until??0)>Date.now())throw new Error('Invoice preparation is in progress. Retry the same request shortly.');
  const token=randomUUID(),locked={...j,lease_token:token,lease_until:Date.now()+90000};
  const lease=checked(await db.from('membership_events').update({notes:JSON.stringify(locked)}).eq('id',record.row.id).eq('notes',record.row.notes).select('id').maybeSingle());if(!lease)throw new Error('Another invoice request is in progress.');j=locked;
  try {
    let proof=await originalProof(db,j);
    if(!proof.party.notes?.includes(PARTY_FINAL_INVOICE_MARKER)) {
      const changed=checked(await db.from('party_bookings').update({notes:[proof.party.notes,`${PARTY_FINAL_INVOICE_MARKER} Owner-authorized final total $${(j.total_cents/100).toFixed(2)}; verified deposit $${(j.paid_before_cents/100).toFixed(2)}; final balance $${(j.balance_cents/100).toFixed(2)}. Original provider associations retained; replacement invoice tracked in the private owner audit.`].filter(Boolean).join('\n\n')}).eq('id',j.party_id).eq('updated_at',proof.party.updated_at).select('id').maybeSingle());if(!changed)throw new Error('The party changed. Retry the same invoice request.');
    }
    if(proof.invoice.status!=='CANCELED')await squareRequest(`/v2/invoices/${encodeURIComponent(j.original_invoice_id)}/cancel`,'POST',{version:proof.invoice.version});
    proof=await originalProof(db,j,true);j=await save(db,j.party_id,{state:'canceled'},token);
    if(!j.new_order_id) {
      const {order}=await squareRequest<{order:SquareOrder}>('/v2/orders','POST',{idempotency_key:`party-final-order:${journalId(j.party_id)}`,order:{location_id:j.location_id,customer_id:j.customer_id,reference_id:`party_balance_${j.party_id}`,metadata:{party_booking_id:j.party_id},line_items:[{name:'Little Wanderers birthday party balance',quantity:'1',base_price_money:{amount:j.balance_cents,currency:'USD'}}]}});
      if(order.location_id!==j.location_id || order.customer_id!==j.customer_id || order.reference_id!==`party_balance_${j.party_id}`)throw new Error('The new order identity needs review.');assertUsd(order.total_money,j.balance_cents);j=await save(db,j.party_id,{new_order_id:order.id},token);
    }
    let invoice:Invoice;
    if(j.new_invoice_id)({invoice}=await squareRequest<{invoice:Invoice}>(`/v2/invoices/${encodeURIComponent(j.new_invoice_id!)}`));
    else {
      ({invoice}=await squareRequest<{invoice:Invoice}>('/v2/invoices','POST',{idempotency_key:`party-final-invoice:${journalId(j.party_id)}`,invoice:{location_id:j.location_id,order_id:j.new_order_id,primary_recipient:{customer_id:j.customer_id},title:PARTY_FINAL_INVOICE_TITLE,description:j.message,sale_or_service_date:j.service_date,delivery_method:'EMAIL',accepted_payment_methods:{card:true,bank_account:false,square_gift_card:false,buy_now_pay_later:false,cash_app_pay:false},payment_requests:[{request_type:'BALANCE',due_date:j.due_date,automatic_payment_source:'NONE',tipping_enabled:false}],store_payment_method_enabled:false}}));
      j=await save(db,j.party_id,{new_invoice_id:invoice.id,state:'draft'},token);
    }
    validateFinalInvoice(invoice,j);await originalProof(db,j,true);
    await receiptLink(db,j,j.original_order_id,j.paid_before_cents);await receiptLink(db,j,j.new_order_id!,j.balance_cents);
    if(invoice.status==='DRAFT')({invoice}=await squareRequest<{invoice:Invoice}>(`/v2/invoices/${encodeURIComponent(invoice.id)}/publish`,'POST',{idempotency_key:`party-final-publish:${journalId(j.party_id)}`,version:invoice.version}));
    validateFinalInvoice(invoice,j);if(invoice.status==='DRAFT')throw new Error('Square has not sent the invoice. Retry the same request.');
    j=await save(db,j.party_id,{state:'sent',invoice_version:invoice.version,invoice_status:invoice.status,url:assertSquarePaymentUrl(invoice.public_url),sent_at:j.sent_at||new Date().toISOString()},token);
    await reconcileFinalPartyInvoice(db,j.party_id);return publicFinalPartyInvoice((await readJournal(db,j.party_id))!.j);
  } finally { const latest=await readJournal(db,j.party_id);if(latest?.j.lease_token===token)await save(db,j.party_id,{lease_token:'',lease_until:0},token); }
}
async function reconcileFinalPartyInvoiceChecked(db: SupabaseClient,partyId: string): Promise<Party> {
  const record=await readJournal(db,partyId);if(!record?.j.new_invoice_id)throw new Error('The final invoice is still being prepared. Retry shortly.');const j=record.j;
  const proof=await originalProof(db,j,true),{invoice}=await squareRequest<{invoice:Invoice}>(`/v2/invoices/${encodeURIComponent(j.new_invoice_id!)}`);
  const paid=validateFinalInvoice(invoice,j);if(invoice.status==='DRAFT')throw new Error('The final invoice has not been sent yet.');
  const {order}=await squareRequest<{order:SquareOrder}>(`/v2/orders/${encodeURIComponent(j.new_order_id!)}`);
  if(order.id!==j.new_order_id || order.customer_id!==j.customer_id || order.location_id!==j.location_id || order.reference_id!==`party_balance_${j.party_id}` || order.metadata?.party_booking_id!==j.party_id || !['OPEN','COMPLETED'].includes(order.state??''))throw new Error('The final order mapping changed.');assertUsd(order.total_money,j.balance_cents);
  const receipt=await readRevenueEvidence(j.new_order_id!);if(receipt.payments.reduce((sum,p)=>sum+p.amount_cents,0)!==paid || receipt.payments.some(p=>p.refunded_cents!==0) || receipt.tax_cents || receipt.tip_cents || proof.party.balance_paid_cents>paid)throw new Error('Final invoice funds are unsettled, refunded, or changed.');
  const url=assertSquarePaymentUrl(invoice.public_url),p=await readParty(db,j.party_id);validateMapping(p,j);
  if(p.balance_paid_cents>paid)throw new Error('A newer completed party payment already exists.');
  const updated=checked(await db.from('party_bookings').update({price_quote_cents:j.total_cents,deposit_paid_cents:j.paid_before_cents,balance_paid_cents:paid,remaining_balance_cents:j.balance_cents-paid,remaining_balance_payment_url:url,square_invoice_url:url,square_invoice_version:proof.invoice.version,square_invoice_status:proof.invoice.status,payment_review_required:false,payment_updated_at:new Date().toISOString()}).eq('id',j.party_id).eq('updated_at',p.updated_at).select('*').maybeSingle());if(!updated)throw new Error('The party changed concurrently. Retry payment verification.');
  await save(db,j.party_id,{state:paid===j.balance_cents?'settled':'sent',invoice_version:invoice.version,invoice_status:invoice.status,url,sent_at:j.sent_at||new Date().toISOString()});return updated as Party;
}
export async function reconcileFinalPartyInvoice(db:SupabaseClient,partyId:string):Promise<Party> {
  try { return await reconcileFinalPartyInvoiceChecked(db,partyId); }
  catch(error) {
    const record=await readJournal(db,partyId);
    if(record?.j.new_invoice_id) checked(await db.from('party_bookings').update({payment_review_required:true}).eq('id',partyId).eq('square_order_id',record.j.original_order_id).eq('square_invoice_id',record.j.original_invoice_id));
    throw error;
  }
}
export async function reconcileFinalPartyInvoiceEvent(db:SupabaseClient,eventInvoice:SquareInvoice & {title?:string}) {
  if(eventInvoice.title!==PARTY_FINAL_INVOICE_TITLE || !eventInvoice.order_id)return false;
  const {order}=await squareRequest<{order:SquareOrder}>(`/v2/orders/${encodeURIComponent(eventInvoice.order_id)}`),match=/^party_balance_([0-9a-f-]{36})$/i.exec(order.reference_id??'');
  if(!match)return false;const saved=await readJournal(db,match[1]);if(!saved || saved.j.new_invoice_id!==eventInvoice.id || saved.j.new_order_id!==order.id)return false;
  await reconcileFinalPartyInvoice(db,match[1]);return true;
}
