import type { SupabaseClient } from '@supabase/supabase-js';
import { squareConfig, squareRequest } from '@/lib/square-client';
import { getPartyDateKey, toPartyDateTimeIso } from '@/lib/party-config';
import { squareSaleCategory, supplementSquareRevenue } from '@/lib/square-daily-revenue';
import { allocatePartyRevenue, allocatePartyCashRevenue } from '@/lib/party-revenue-allocation';
import { allocateCatalogClassRevenue } from '@/lib/class-revenue-allocation';
import { allocateRevenue, calculateRevenue, revenueDay, revenueServices, type RevenueEvidence, type RevenueSources } from '@/lib/service-day-revenue';

const fields = {
  bookings: ['open_play_reservations', 'id,slot_id,household_id,child_ids,child_count,status,payment_status,payment_environment,amount_cents,square_order_id'],
  slots: ['open_play_reservation_slots', 'id,starts_at'],
  visits: ['checkins', 'id,person_id,household_id,checked_in_at,price_cents,payment_status,square_environment,square_order_id'],
  parties: ['party_bookings', 'id,household_id,birthday_child_name,start_time,status,price_quote_cents,square_environment,square_order_id,deposit_paid_cents,balance_paid_cents,payment_review_required,attendance_finalized_at'],
  partyCashPayments: ['membership_events', 'id,household_id,created_by_user_id,created_by_role,notes'],
  classReceiptLinks: ['membership_events', 'id,household_id,created_by_user_id,created_by_role,notes'],
  partyReceiptLinks: ['membership_events', 'id,household_id,created_by_user_id,created_by_role,notes'],
  series: ['class_series_sales', 'id,class_ids,child_ids,status,environment,amount_cents,square_order_id'],
  classes: ['classes', 'id,title,start_time,status'],
  registrations: ['class_registrations', 'id,class_id,person_id,household_id,status,attendance_status'],
  classCancellationEvents: ['membership_events', 'id,notes'],
  classCheckouts: ['square_checkout_attempts', 'id,kind,status,environment,order_id,expected_amount_cents,payload'],
  classPrograms: ['class_series_programs', 'id,title,class_ids'],
  classMappings: ['square_catalog_mappings', 'entity_key,variation_id,program_key'],
  admissionCreditJournals: ['webhook_log', 'id,event_id,payload'],
} as const;

/** Keyset paging avoids silently dropping records after PostgREST's row cap.
 * A failed source remains an explicit report warning, never a zero balance. */
export async function loadRevenueSources(admin: SupabaseClient) {
  const sources = { bookings: [], slots: [], visits: [], parties: [], series: [], classes: [], registrations: [], classCheckouts: [], classPrograms: [], classMappings: [] } as RevenueSources;
  const issues: string[] = [];
  await Promise.all((Object.keys(fields) as Array<keyof typeof fields>).map(async key => {
    const [table, select] = fields[key];
    const rows: { id: string; entity_key?: string }[] = [];
    const cursorField = key === 'classMappings' ? 'entity_key' : 'id';
    let cursor = '';
    try {
      for (;;) {
        let query = admin.from(table).select(select).order(cursorField).limit(500);
        if (key === 'classCheckouts') query = query.eq('kind', 'class').eq('environment', 'production').in('status', ['completed', 'needs_review']);
        if (key === 'classCancellationEvents') query = query.eq('action', 'class_minimum_cancellation');
        if (key === 'partyCashPayments') query = query.eq('action', 'party_cash_payment');
        if (key === 'classReceiptLinks') query = query.eq('action', 'class_receipt_link');
        if (key === 'partyReceiptLinks') query = query.eq('action', 'party_receipt_link');
        if (key === 'classMappings') query = query.eq('kind', 'class').eq('environment', 'production');
        if (key === 'admissionCreditJournals') query = query.eq('provider', 'admission_credit:production');
        if (cursor) query = query.gt(cursorField, cursor);
        const { data, error } = await query;
        if (error || !data) throw new Error('Source query failed.');
        const page = data as unknown as { id: string; entity_key?: string }[];
        if (page.some(row => typeof row[cursorField] !== 'string' || row[cursorField]! <= cursor)) throw new Error('Source paging failed.');
        rows.push(...page);
        if (page.length < 500) break;
        if (rows.length >= 20000) throw new Error('Source exceeds the reporting limit.');
        cursor = page[page.length - 1][cursorField]!;
      }
      Object.assign(sources, { [key]: rows });
    } catch { issues.push(`Unable to load all ${table} records. This report is incomplete.`); }
  }));
  return { sources, issues };
}

/** Fetch roles only for the selected day's visitors. A failed lookup leaves
 * explicit unknown people, never invented child/adult counts. */
export async function loadRevenueVisitorRoles(admin: SupabaseClient, sources: RevenueSources, date: string, issues: string[]) {
  const ids = [...new Set(sources.visits.filter(row => row.square_environment !== 'sandbox'
    && Number.isFinite(Date.parse(row.checked_in_at)) && revenueDay(row.checked_in_at) === date).map(row => row.person_id))];
  sources.people = [];
  try {
    for (let offset = 0; offset < ids.length; offset += 100) {
      const batch = ids.slice(offset, offset + 100);
      const { data, error } = await admin.from('people').select('id,role').in('id', batch);
      if (error || !data || data.length !== batch.length || new Set(data.map(row => row.id)).size !== data.length
        || data.some(row => !batch.includes(row.id))) throw new Error('Visitor roles are incomplete.');
      sources.people.push(...data);
    }
  } catch { issues.push('Unable to load all visitor roles. Child/adult attendance is incomplete.'); }
}

type Money = { amount?: number; currency?: string };
type ProviderOrder = { id: string; customer_id?: string; reference_id?: string; metadata?: Record<string, string>; location_id?: string; total_money?: Money; total_tax_money?: Money; total_tip_money?: Money; tenders?: { payment_id?: string }[]; line_items?: { name?: string; note?: string; item_type?: string; catalog_object_id?: string; total_money?: Money; total_tax_money?: Money }[] };
type ProviderPayment = { id: string; order_id?: string; customer_id?: string; note?: string; location_id?: string; status?: string; amount_money?: Money; refunded_money?: Money; tip_money?: Money; created_at?: string; source_type?: string; card_details?: { card?: { card_brand?: string; last_4?: string; cardholder_name?: string } } };
function money(value?: Money, optional = false) {
  if (!value && optional) return 0;
  if (value?.currency !== 'USD' || !Number.isSafeInteger(value.amount) || value.amount! < 0) throw new Error('Payment currency or amount needs review.');
  return value.amount!;
}

/** Provider reads only: never calls fulfillment, reconciliation, invoice
 * publication, receipt persistence or any other operation that writes. */
export async function readRevenueEvidence(orderId: string, searchedOrder?: ProviderOrder, collectPayment?: (payment: ProviderPayment) => void): Promise<RevenueEvidence> {
  const config = squareConfig();
  if (config.environment !== 'production') throw new Error('Production Square access is required.');
  const order = searchedOrder ?? (await squareRequest<{ order: ProviderOrder }>(`/v2/orders/${encodeURIComponent(orderId)}`)).order;
  if (order.id !== orderId || order.location_id !== config.locationId) throw new Error('Order location needs review.');
  const total = money(order.total_money), tax = money(order.total_tax_money, true), tip = money(order.total_tip_money, true);
  const paymentIds = (order.tenders ?? []).map(tender => tender.payment_id);
  if (paymentIds.some(id => !id) || new Set(paymentIds).size !== paymentIds.length) throw new Error('Order payment references need review.');
  const payments = [];
  for (const id of paymentIds) {
    const { payment } = await squareRequest<{ payment: ProviderPayment }>(`/v2/payments/${encodeURIComponent(id!)}`);
    if (payment.id !== id || payment.order_id !== orderId || payment.location_id !== config.locationId) throw new Error('Payment order needs review.');
    if (['FAILED', 'CANCELED'].includes(payment.status ?? '')) continue;
    if (payment.status !== 'COMPLETED' || !payment.created_at || !Number.isFinite(Date.parse(payment.created_at))) throw new Error('Payment is not settled.');
    const amount = money(payment.amount_money), refund = money(payment.refunded_money, true);
    if (refund > amount || ((tax || tip) && refund)) throw new Error('Refund with tax or tip needs a separate allocation.');
    collectPayment?.(payment);
    payments.push({ id: payment.id, amount_cents: amount, refunded_cents: refund, paid_at: payment.created_at, gift_card: payment.source_type === 'GIFT_CARD' || payment.card_details?.card?.card_brand === 'SQUARE_GIFT_CARD', tip: money(payment.tip_money, true) });
  }
  const received = payments.reduce((sum, payment) => sum + payment.amount_cents, 0);
  if (total < tax + tip || received + tip > total || payments.reduce((sum, payment) => sum + payment.tip, 0) !== tip) throw new Error('Order amounts need review.');
  // Do not guess which portion of a partially paid invoice was tax.
  if (tax && received + tip !== total) throw new Error('Partial or split tax payment needs review.');
  const taxes = allocateRevenue(tax, payments.map(payment => payment.amount_cents));
  payments.forEach((payment, index) => { payment.amount_cents -= taxes[index]; });
  return { ...orderAllocation(order), payments: payments.map(payment => ({ id: payment.id, amount_cents: payment.amount_cents, refunded_cents: payment.refunded_cents, paid_at: payment.paid_at, gift_card: payment.gift_card })) };
}

function orderAllocation(order: ProviderOrder): RevenueEvidence {
  const total = money(order.total_money), tax = money(order.total_tax_money, true), tip = money(order.total_tip_money, true);
  if (total < tax + tip) throw new Error('Order amounts need review.');
  const referencePartyId = /^party(?:_balance)?_([0-9a-f-]{36})$/i.exec(order.reference_id ?? '')?.[1];
  const metadataPartyId = order.metadata?.party_booking_id;
  if (referencePartyId && metadataPartyId && referencePartyId !== metadataPartyId) throw new Error('Party booking references disagree.');
  return { order_id: order.id, party_booking_id: metadataPartyId ?? referencePartyId, service_total_cents: total - tax - tip, tax_cents: tax, tip_cents: tip,
    items: (order.line_items ?? []).map(item => ({ label: (item.name || 'Square sale').slice(0, 200), category: squareSaleCategory(item.name || '', item.item_type),
      catalog_object_id: item.catalog_object_id, amount_cents: money(item.total_money) - money(item.total_tax_money, true) })), payments: [] };
}

/** Scan itemized history so a prepayment is still discoverable on a later
 * class or party date. No arbitrary lookback window can silently drop earlier payments.
 * SearchOrders is read-only despite its POST method. */
export async function readHistoricalClassOrders(variationIds: Set<string>) {
  const config = squareConfig();
  if (config.environment !== 'production') throw new Error('Production Square access is required.');
  const orders = new Map<string, ProviderOrder>();
  const cursors = new Set<string>();
  const query = { filter: { date_time_filter: { created_at: { end_at: new Date().toISOString() } } }, sort: { sort_field: 'CREATED_AT', sort_order: 'DESC' } };
  let cursor: string | undefined;
  for (;;) {
    const result = await squareRequest<{ orders?: ProviderOrder[]; cursor?: string }>('/v2/orders/search', 'POST', { location_ids: [config.locationId], return_entries: false, limit: 500, query, ...(cursor ? { cursor } : {}) });
    for (const order of result.orders ?? []) {
      if (order.location_id !== config.locationId) throw new Error('Historical order location needs review.');
      if (order.tenders?.length && (order.metadata?.party_booking_id || /^party(?:_balance)?_[0-9a-f-]{36}$/i.test(order.reference_id ?? '')
        || order.line_items?.some(item => ['class', 'party'].includes(squareSaleCategory(item.name || '', item.item_type)) || variationIds.has(item.catalog_object_id ?? '')))) orders.set(order.id, order);
    }
    if (!result.cursor) break;
    if (cursors.has(result.cursor) || cursors.size >= 39) throw new Error('Class payment history is incomplete.');
    cursors.add(result.cursor); cursor = result.cursor;
  }
  return orders;
}

/** Scan all settled tenders, including cash and sales with no website booking.
 * Cursor paging continues even when Square returns fewer than the requested limit. */
export async function readDailySquarePayments(date: string) {
  const config = squareConfig();
  if (config.environment !== 'production') throw new Error('Production Square access is required.');
  const next = new Date(Date.parse(`${date}T12:00:00Z`) + 86400000).toISOString().slice(0, 10);
  const base = { begin_time: toPartyDateTimeIso(date, 0), end_time: toPartyDateTimeIso(next, 0), location_id: config.locationId, limit: '100', sort_order: 'ASC' };
  const payments = new Map<string, ProviderPayment>();
  const cursors = new Set<string>();
  let cursor = '';
  for (;;) {
    const query = new URLSearchParams({ ...base, ...(cursor ? { cursor } : {}) });
    const result = await squareRequest<{ payments?: ProviderPayment[]; cursor?: string }>(`/v2/payments?${query}`);
    for (const payment of result.payments ?? []) {
      if (payment.location_id !== config.locationId) throw new Error('Payment location needs review.');
      if (payment.status === 'COMPLETED') {
        if (!payment.id || !payment.created_at || !Number.isFinite(Date.parse(payment.created_at))) throw new Error('Payment date needs review.');
        if (getPartyDateKey(payment.created_at) === date) payments.set(payment.id, payment);
      }
    }
    if (!result.cursor) break;
    if (cursors.has(result.cursor) || cursors.size >= 100) throw new Error('Payment paging could not be completed.');
    cursors.add(result.cursor); cursor = result.cursor;
  }
  return [...payments.values()];
}

/** Private owner reconciliation evidence. Never guesses a family by price/time,
 * writes a receipt, or creates a provider charge. Contact details and full card
 * data are deliberately omitted. Provider failures fail the whole lookup. */
export async function readAdmissionReceiptCandidates(date: string, kind: 'admission' | 'party' | 'class' = 'admission', admin?: SupabaseClient) {
  const config = squareConfig();
  const payments = (await readDailySquarePayments(date)).filter(payment => payment.order_id);
  let linkedOrderIds: string[] = [];
  if (admin) {
    const { sources, issues } = await loadRevenueSources(admin);
    if (issues.length) throw new Error('Linked service receipt discovery is incomplete.');
    linkedOrderIds = revenueServices(sources).filter(service => service.date === date && (kind === 'admission' ? ['open_play', 'walk_in'].includes(service.category) : service.category === kind)).flatMap(service => service.charges.map(charge => charge.order_id));
  }
  // POS receipts known through a booking/check-in must be fetched explicitly:
  // a daily payment listing alone is not a complete service-day receipt audit.
  // Party history also discovers deposits received before the selected day.
  const history = kind === 'party' ? await readHistoricalClassOrders(new Set()) : new Map<string, ProviderOrder>();
  const orderIds = [...new Set([...payments.map(payment => payment.order_id!), ...linkedOrderIds, ...history.keys()])];
  if (orderIds.length > 300) throw new Error('Too many admission receipt candidates.');
  const customers = new Map<string, Promise<string>>();
  const customerName = (id: string) => {
    if (!customers.has(id)) customers.set(id, squareRequest<{ customer: { id: string; given_name?: string; family_name?: string; company_name?: string } }>(`/v2/customers/${encodeURIComponent(id)}`).then(({ customer }) => {
      if (customer.id !== id) throw new Error('Receipt customer reference does not match.');
      return [customer.given_name, customer.family_name].filter(Boolean).join(' ').slice(0, 200) || (customer.company_name ?? '').slice(0, 200);
    }));
    return customers.get(id)!;
  };
  const receipts = [];
  for (let offset = 0; offset < orderIds.length; offset += 6) {
    const batch = await Promise.all(orderIds.slice(offset, offset + 6).map(async id => {
      const order = history.get(id) ?? (await squareRequest<{ order: ProviderOrder }>(`/v2/orders/${encodeURIComponent(id)}`)).order;
      if (order.id !== id || order.location_id !== config.locationId) throw new Error('Receipt order reference does not match.');
      const categories = kind === 'admission' ? ['open_play', 'walk_in'] : [kind];
      if (!order.line_items?.some(item => categories.includes(squareSaleCategory(item.name ?? '', item.item_type)))) return null;
      const settled: ProviderPayment[] = [];
      const evidence = await readRevenueEvidence(id, order, payment => settled.push(payment));
      if (payments.filter(payment => payment.order_id === id).some(payment => !evidence.payments.some(verified => verified.id === payment.id))) throw new Error('Receipt tender reference does not match.');
      return {
        order_id: id, reference_id: order.reference_id ?? null, service_total_cents: evidence.service_total_cents,
        tax_cents: evidence.tax_cents, tip_cents: evidence.tip_cents,
        items: (order.line_items ?? []).map(item => ({ label: (item.name ?? '').slice(0, 200), note: (item.note ?? '').slice(0, 500), amount_cents: money(item.total_money) - money(item.total_tax_money, true) })),
        payments: await Promise.all(settled.map(async payment => {
          const verified = evidence.payments.find(row => row.id === payment.id)!;
          const customerId = payment.customer_id ?? order.customer_id;
          return { ...verified, source_type: payment.source_type ?? 'UNKNOWN', customer_name: customerId ? await customerName(customerId) : '',
            cardholder_name: (payment.card_details?.card?.cardholder_name ?? '').slice(0, 200),
            card_brand: payment.card_details?.card?.card_brand ?? null, last_4: /^\d{4}$/.test(payment.card_details?.card?.last_4 ?? '') ? payment.card_details!.card!.last_4 : null,
            note: (payment.note ?? '').slice(0, 500) };
        })),
      };
    }));
    receipts.push(...batch.filter(row => row !== null));
  }
  return receipts;
}

function unlinkedPaymentEvidence(payment: ProviderPayment): RevenueEvidence {
  const amount = money(payment.amount_money), refunded = money(payment.refunded_money, true);
  if (refunded > amount || !payment.created_at) throw new Error('Payment refund needs review.');
  return { order_id: `payment:${payment.id}`, service_total_cents: amount, tax_cents: 0, tip_cents: money(payment.tip_money, true),
    items: [{ label: 'Other Square payment', category: 'other', amount_cents: amount }],
    payments: [{ id: payment.id, amount_cents: amount, refunded_cents: refunded, paid_at: payment.created_at,
      gift_card: payment.source_type === 'GIFT_CARD' || payment.card_details?.card?.card_brand === 'SQUARE_GIFT_CARD' }] };
}

export async function getServiceDayRevenue(admin: SupabaseClient, date: string) {
  const { sources, issues } = await loadRevenueSources(admin);
  await loadRevenueVisitorRoles(admin, sources, date, issues);
  const baseServices = revenueServices(sources);
  const variations = new Set((sources.classMappings ?? []).map(row => row.variation_id));
  let historicalOrders = new Map<string, ProviderOrder>();
  try { historicalOrders = await readHistoricalClassOrders(variations); }
  catch { issues.push('Unable to load complete class and party payment history. Earlier prepayments may be missing.'); }
  const historicalAllocations = [...historicalOrders.values()].map(order => {
    try { return orderAllocation(order); }
    catch { issues.push(`Unable to allocate service order ${order.id.slice(0, 8)}.`); return null; }
  }).filter((row): row is RevenueEvidence => row !== null);
  for (const receipt of historicalAllocations) for (const item of receipt.items ?? []) if (variations.has(item.catalog_object_id ?? '')) item.category = 'class';
  const services = allocatePartyRevenue(allocateCatalogClassRevenue(baseServices, historicalAllocations, sources), historicalAllocations, sources);
  let payments: ProviderPayment[] = [];
  try { payments = await readDailySquarePayments(date); }
  catch { issues.push('Unable to load all Square sales. Café, gift cards, memberships and other counter sales may be missing.'); }
  const ids = [...new Set([...services.filter(row => row.date === date).flatMap(row => row.charges.map(charge => charge.order_id)), ...payments.flatMap(payment => payment.order_id ? [payment.order_id] : [])])];
  if (ids.length > 300) throw new Error('Too many orders for one daily report.');
  const evidence = new Map<string, RevenueEvidence>();
  for (const payment of payments.filter(payment => !payment.order_id)) {
    try { const receipt = unlinkedPaymentEvidence(payment); evidence.set(receipt.order_id, receipt); }
    catch { issues.push(`Unable to verify Square payment ${payment.id.slice(0, 8)}.`); }
  }
  for (let offset = 0; offset < ids.length; offset += 6) {
    await Promise.all(ids.slice(offset, offset + 6).map(async id => {
      try {
        const receipt = await readRevenueEvidence(id, historicalOrders.get(id));
        for (const item of receipt.items ?? []) if (variations.has(item.catalog_object_id ?? '')) item.category = 'class';
        evidence.set(id, receipt);
      }
      catch (error) { issues.push(`Unable to verify Square receipt ${id.slice(0, 8)}.`); console.warn('revenue_receipt_unavailable', id, error instanceof Error ? error.message : 'Verification failed'); }
    }));
  }
  return calculateRevenue(allocatePartyCashRevenue(supplementSquareRevenue(allocatePartyRevenue(services, [...evidence.values()], sources), evidence, date), sources), evidence, date, issues, sources);
}
