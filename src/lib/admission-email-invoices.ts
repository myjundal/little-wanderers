import { createHash } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { getPartyDateKey } from '@/lib/party-config';
import { admissionDayRange } from '@/lib/admission-checkout';
import { reconcileOpenPlayPayments } from '@/lib/soft-opening-payments';
import { getAdmissionPrepayments } from '@/lib/admission-prepayments';
import { applyFoundingAdmissionCoverage } from '@/lib/founding-admission-coverage';
import { applyAdmissionCredits } from '@/lib/admission-credits';
import { projectInfantSiblingAdmission } from '@/lib/infant-sibling-admission';
import { linkedSquareFamilyCustomer } from '@/lib/square-family-customers';
import { normalizeEmail } from '@/lib/square';
import { squareConfig, squareRequest, assertUsd, assertSquarePaymentUrl, squareCustomerMatches, type SquareInvoice, type SquareOrder } from '@/lib/square-client';
import { verifyAdmissionPos, type PosSale } from '@/lib/square-admission-pos';

const checked = <T>(r: { data: T; error: { message?: string } | null }) => { if (r.error) throw new Error(r.error.message || 'Unable to load admission invoice.'); return r.data as NonNullable<T>; };
type Journal = { version: number; sale_id: string; household_id: string; visit_date: string; due_date: string; email: string; environment: string; location_id: string; amount_cents: number;
  lines: { checkin_id: string; name: string; amount_cents: number }[]; customer_id?: string; order_id?: string; invoice_id?: string; invoice_version?: number; invoice_status?: string; url?: string; sent_at?: string; state: string };
async function journalFor(admin: SupabaseClient, id: string) {
  const event = checked(await admin.from('membership_events').select('notes').eq('id',id).eq('action','admission_email_invoice').maybeSingle());
  if (!event) return null;
  const value = JSON.parse(event.notes) as Journal;
  if (value.version !== 1 || value.sale_id !== id || !Array.isArray(value.lines)) throw new Error('Invoice journal needs review.');
  return value;
}
async function save(admin: SupabaseClient, journal: Journal, patch: Partial<Journal>) {
  // Compare-and-swap prevents a concurrent retry/webhook from erasing saved provider IDs.
  for (let attempt=0;attempt<5;attempt++) {
    const event = checked(await admin.from('membership_events').select('notes').eq('id',journal.sale_id).eq('action','admission_email_invoice').single());
    const latest = JSON.parse(event.notes) as Journal;
    if (latest.version!==1 || latest.sale_id!==journal.sale_id) throw new Error('Invoice journal needs review.');
    for (const key of ['customer_id','order_id','invoice_id'] as const) if (latest[key] && patch[key] && latest[key]!==patch[key]) throw new Error('Invoice provider references changed; ask the owner to review.');
    if (latest.invoice_version !== undefined && patch.invoice_version !== undefined && latest.invoice_version > patch.invoice_version) return latest;
    const merged = {...latest,...patch};
    const result = checked(await admin.from('membership_events').update({notes:JSON.stringify(merged)}).eq('id',journal.sale_id).eq('action','admission_email_invoice').eq('notes',event.notes).select('id').maybeSingle());
    if (result) return merged;
  }
  throw new Error('Invoice status changed concurrently. Refresh to resume the existing invoice.');
}
const publicInvoice = (j: Journal, sale: PosSale) => ({ id: sale.id, email: j.email, amount_cents: j.amount_cents, status: j.invoice_status || (sale.status === 'paid' ? 'PAID' : 'PREPARING'), url: j.url || null, sent_at: j.sent_at || null });

export async function admissionInvoicePreview(admin: SupabaseClient, family: string, date: string) {
  const config = squareConfig(), range = admissionDayRange(date,date);
  const [householdResult,peopleResult,visitsResult,eventsResult] = await Promise.all([
    admin.from('households').select('id,name,email').eq('id',family).single(),
    admin.from('people').select('id,household_id,first_name,last_name,role,birthdate').eq('household_id',family),
    admin.from('checkins').select('id,person_id,household_id,checked_in_at,price_cents,payment_status,membership_applied,square_order_id,square_environment').eq('household_id',family).gte('checked_in_at',range.start).lt('checked_in_at',range.end).limit(101),
    admin.from('membership_events').select('id,notes').eq('household_id',family).eq('action','admission_email_invoice').limit(501),
  ]);
  const household = checked(householdResult), people = checked(peopleResult), visits = checked(visitsResult), events = checked(eventsResult);
  if (visits.length > 100 || events.length > 500) throw new Error('Too many family records; contact the owner.');
  const journals = events.map(e=>JSON.parse(e.notes) as Journal).filter(j=>j.visit_date===date && j.environment===config.environment);
  if (journals.length > 1) throw new Error('Multiple admission invoices need review.');
  if (journals[0]) {
    const j = journals[0], sale = checked(await admin.from('admission_pos_sales').select('*').eq('id',j.sale_id).single()) as PosSale;
    const result = await reconcileAdmissionEmailInvoice(admin,sale,j);
    return { household, email:j.email, amount_cents:j.amount_cents, items:j.lines, invoice:result };
  }
  await reconcileOpenPlayPayments(admin,family);
  const prepaid = await getAdmissionPrepayments(admin,visits,config.environment);
  const members = await applyFoundingAdmissionCoverage(admin,prepaid,people,config.environment);
  const covered = await applyAdmissionCredits(admin,projectInfantSiblingAdmission(members,people,config.environment),people,config.environment);
  const unpaid = covered.filter(v=>v.payment_status==='due' && v.price_cents>0 && !v.membership_applied && !v.square_order_id
    && (v.square_environment ?? 'production')===config.environment && people.some(p=>p.id===v.person_id && p.role==='child'));
  // Preserve recorded fees. A membership, credit or pricing correction must be resolved first.
  const rawDue = visits.filter(v=>v.payment_status==='due' && v.price_cents>0);
  if (rawDue.some(v=>!unpaid.some(u=>u.id===v.id && u.price_cents===v.price_cents))) throw new Error('Membership, prepayment or pricing coverage needs review before invoicing.');
  return { household, email:normalizeEmail(household.email)||'', amount_cents:unpaid.reduce((sum,v)=>sum+v.price_cents,0),
    items:unpaid.map(v=>({checkin_id:v.id,name:[people.find(p=>p.id===v.person_id)?.first_name,people.find(p=>p.id===v.person_id)?.last_name].filter(Boolean).join(' '),amount_cents:v.price_cents})), invoice:null };
}

export async function sendAdmissionEmailInvoice(admin: SupabaseClient, family: string, date: string, email: string, actor: string, role: string) {
  const config = squareConfig(), recipient = normalizeEmail(email)?.toLowerCase();
  if (!recipient) throw new Error('Enter a valid invoice email.');
  const preview = await admissionInvoicePreview(admin,family,date);
  if (preview.invoice) {
    if (preview.email !== recipient) throw new Error('An invoice already exists for another email; review it before sending again.');
    if (!['PREPARING','DRAFT'].includes(preview.invoice.status)) return preview.invoice;
  }
  if (!preview.items.length || preview.amount_cents<=0) throw new Error('No unpaid child admission is due for this family and date.');
  const sale = checked(await admin.rpc('prepare_admission_email_invoice',{p_family:family,p_day:date,p_ids:preview.items.map(i=>i.checkin_id),p_user:actor,p_role:role,p_environment:config.environment,p_location:config.locationId,p_email:recipient})) as PosSale;
  let j = await journalFor(admin,sale.id);
  if (!j || j.email!==recipient || j.household_id!==family || j.amount_cents!==sale.amount_cents) throw new Error('Invoice family or amount changed.');
  if (!j.customer_id) {
    const linked = await linkedSquareFamilyCustomer(admin,family);
    let customerId = linked?.email_address?.trim().toLowerCase()===recipient ? linked.id : '';
    if (!customerId) {
      const result = await squareRequest<{customer:{id:string}}>('/v2/customers','POST',{idempotency_key:createHash('sha256').update(`admission-invoice:${config.environment}:${family}:${recipient}`).digest('hex').slice(0,40),email_address:recipient,reference_id:family});
      customerId = result.customer.id;
    }
    if (!customerId) throw new Error('Square could not prepare the invoice recipient.');
    j = await save(admin,j,{customer_id:customerId});
  }
  if (!j.order_id) {
    const {order} = await squareRequest<{order:SquareOrder}>('/v2/orders','POST',{idempotency_key:`admission-invoice-order:${sale.id}`,order:{location_id:config.locationId,customer_id:j.customer_id,reference_id:sale.id,
      line_items:j.lines.map(line=>({uid:line.checkin_id,name:`Open Play admission — ${line.name}`,quantity:'1',note:`LW admission ${sale.id}`,base_price_money:{amount:line.amount_cents,currency:'USD'}}))}});
    if (order.location_id!==config.locationId || order.reference_id!==sale.id) throw new Error('Square invoice order needs review.');
    assertUsd(order.total_money,sale.amount_cents);
    checked(await admin.from('admission_pos_sales').update({order_id:order.id}).eq('id',sale.id).eq('status','open').select('id').single());
    j = await save(admin,j,{order_id:order.id});
  }
  let invoice: SquareInvoice;
  if (j.invoice_id) ({invoice}=await squareRequest<{invoice:SquareInvoice}>(`/v2/invoices/${encodeURIComponent(j.invoice_id)}`));
  else {
    ({invoice}=await squareRequest<{invoice:SquareInvoice}>('/v2/invoices','POST',{idempotency_key:`admission-invoice:${sale.id}`,invoice:{location_id:config.locationId,order_id:j.order_id,primary_recipient:{customer_id:j.customer_id},
      title:`Little Wanderers Open Play — ${j.visit_date}`,description:`Open Play admission for ${j.lines.map(l=>l.name).join(' and ')} on ${j.visit_date}. Thank you for visiting Little Wanderers!`,
      sale_or_service_date:j.visit_date,delivery_method:'EMAIL',accepted_payment_methods:{card:true,bank_account:false,square_gift_card:false,buy_now_pay_later:false,cash_app_pay:false},
      payment_requests:[{request_type:'BALANCE',due_date:j.due_date,automatic_payment_source:'NONE',tipping_enabled:false}],store_payment_method_enabled:false}}));
    j = await save(admin,j,{invoice_id:invoice.id});
  }
  await validateInvoice(j,sale,invoice);
  await validateFrozenVisits(admin,j,sale);
  if (invoice.status==='DRAFT') ({invoice}=await squareRequest<{invoice:SquareInvoice}>(`/v2/invoices/${encodeURIComponent(invoice.id)}/publish`,'POST',{idempotency_key:`admission-invoice-publish:${sale.id}`,version:invoice.version}));
  await validateInvoice(j,sale,invoice);
  if (!['UNPAID','PARTIALLY_PAID','PAYMENT_PENDING','PAID'].includes(invoice.status || '')) throw new Error('The invoice is not available for payment; ask the owner to review.');
  j = await save(admin,j,{invoice_version:invoice.version,invoice_status:invoice.status,url:assertSquarePaymentUrl(invoice.public_url),sent_at:j.sent_at || new Date().toISOString(),state:'sent'});
  return reconcileAdmissionEmailInvoice(admin,sale,j,invoice);
}
async function validateFrozenVisits(admin: SupabaseClient, j: Journal, sale: PosSale) {
  const visits = checked(await admin.from('checkins').select('id,person_id,household_id,checked_in_at,price_cents,payment_status,square_order_id').in('id',sale.checkin_ids || []));
  if (visits.length!==j.lines.length || visits.some(v=>v.household_id!==j.household_id || getPartyDateKey(new Date(v.checked_in_at))!==j.visit_date
    || !j.lines.some(l=>l.checkin_id===v.id && l.amount_cents===v.price_cents) || !['due','paid'].includes(v.payment_status) || (v.square_order_id && v.square_order_id!==j.order_id))) throw new Error('Frozen admission changed; review the invoice before collecting again.');
}
async function validateInvoice(j: Journal, sale: PosSale, invoice: SquareInvoice) {
  const config = squareConfig();
  if (j.environment!==config.environment || sale.environment!==config.environment || sale.location_id!==config.locationId || j.location_id!==config.locationId
    || (invoice.primary_recipient?.email_address && invoice.primary_recipient.email_address.trim().toLowerCase()!==j.email) || invoice.id!==j.invoice_id || invoice.order_id!==j.order_id || invoice.location_id!==config.locationId
    || !(await squareCustomerMatches(invoice.primary_recipient?.customer_id,j.customer_id)) || invoice.payment_requests?.length!==1 || invoice.payment_requests[0].request_type!=='BALANCE') throw new Error('Invoice identity needs review.');
  assertUsd(invoice.payment_requests[0].computed_amount_money,sale.amount_cents);
}
export async function reconcileAdmissionEmailInvoice(admin: SupabaseClient, sale: PosSale, knownJournal?: Journal, knownInvoice?: SquareInvoice) {
  let j = knownJournal || await journalFor(admin,sale.id);
  if (!j) return null;
  if (!j.invoice_id) return publicInvoice(j,sale);
  const invoice = knownInvoice || (await squareRequest<{invoice:SquareInvoice}>(`/v2/invoices/${encodeURIComponent(j.invoice_id)}`)).invoice;
  await validateInvoice(j,sale,invoice);
  if (invoice.status==='PAID') {
    assertUsd(invoice.payment_requests![0].total_completed_amount_money,sale.amount_cents);
    await validateFrozenVisits(admin,j,sale);
    await verifyAdmissionPos(admin,sale,j.order_id!);
    sale = {...sale,status:'paid'};
  }
  j = await save(admin,j,{invoice_version:invoice.version,invoice_status:invoice.status,...(invoice.public_url?{url:assertSquarePaymentUrl(invoice.public_url)}:{})});
  return publicInvoice(j,sale);
}
