import { createHash } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { squareConfig, squareRequest, type SquareInvoice, type SquareOrder } from '@/lib/square-client';
import { partyInvoiceDueDates, verifyPartyInvoice, reconcilePartyInvoice, type InvoiceBooking } from '@/lib/square-party';

type Booking = InvoiceBooking & {
  updated_at: string; notes: string | null; price_quote_cents: number;
  remaining_balance_payment_url: string | null; attendance_finalized_at: string | null;
} & Record<string, unknown>;
type Input = { sourceId: string; targetId: string; confirmedTargetHouseholdId?: string };
type Invoice = Omit<SquareInvoice, 'payment_requests'> & { delivery_method?: string; payment_requests?: Array<NonNullable<SquareInvoice['payment_requests']>[number] & { uid?: string }> };
type Order = SquareOrder & { version: number };
type Audit = { source: Booking; target: Booking; complete: boolean; lease: string | null; confirmedTargetHouseholdId?: string };
const OWNER = '5054a175-2ba6-4023-a289-a9b0635ccc5f';
const ACTION = 'party_deposit_transfer';

function ensure(value: unknown, message: string): asserts value { if (!value) throw new Error(message); }
async function read<T>(query: PromiseLike<{ data: T; error: { message: string } | null }>) {
  const result = await query;
  if (result.error) throw new Error(result.error.message);
  return result.data;
}
function operationId(sourceId: string) {
  const hash = createHash('sha256').update(`party-deposit-transfer:v1:${sourceId}`).digest('hex');
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}
async function bookings(db: SupabaseClient, input: Input) {
  const rows = await read(db.from('party_bookings').select('*').in('id', [input.sourceId, input.targetId]));
  const source = rows?.find(row => row.id === input.sourceId) as Booking | undefined;
  const target = rows?.find(row => row.id === input.targetId) as Booking | undefined;
  ensure(source && target && source.id !== target.id, 'Two distinct reservations are required.');
  return { source, target };
}
function validateDates(source: Booking, target: Booking, input: Input) {
  const separateAccounts = source.household_id !== target.household_id;
  ensure(!separateAccounts || (input.confirmedTargetHouseholdId === target.household_id
    && typeof source.birthday_child_name === 'string' && source.birthday_child_name.trim().length > 0
    && source.birthday_child_name.trim().toLowerCase() === String(target.birthday_child_name ?? '').trim().toLowerCase()),
  'Reservations must belong to the same family, or the owner must confirm both accounts and the birthday child must match.');
  ensure(source.price_quote_cents === 30000 && target.price_quote_cents === 30000, 'Party quotes must both be USD 300.');
  ensure(!source.attendance_finalized_at && !target.attendance_finalized_at, 'Completed attendance cannot be transferred.');
  ensure(Date.parse(target.start_time) > Date.now(), 'The destination party must be in the future.');
}
function emptyTarget(target: Booking, input: Input) {
  // A separately registered duplicate can stop before Square ever creates an invoice.
  // Only a specifically owner-confirmed destination may use this path.
  const unpaidDuplicate = input.confirmedTargetHouseholdId === target.household_id
    && ['pending', 'confirmed'].includes(target.status) && !target.square_customer_id;
  ensure(((target.status === 'confirmed' && !target.square_environment) || unpaidDuplicate) && !target.square_order_id && !target.square_invoice_id
    && !target.square_invoice_url && !target.remaining_balance_payment_url && target.deposit_paid_cents === 0
    && target.balance_paid_cents === 0 && !target.payment_review_required, 'Destination already has a payment or checkout.');
}
async function provider(source: Booking) {
  const config = squareConfig();
  ensure(source.square_environment === config.environment && source.square_invoice_id && source.square_order_id, 'Source invoice mapping is missing.');
  const [invoiceResult, orderResult] = await Promise.all([
    squareRequest<{ invoice: Invoice }>(`/v2/invoices/${encodeURIComponent(source.square_invoice_id)}`),
    squareRequest<{ order: Order }>(`/v2/orders/${encodeURIComponent(source.square_order_id)}`),
  ]);
  const { invoice } = invoiceResult, { order } = orderResult;
  ensure(order.reference_id === source.id, 'Unexpected order reference.');
  const evidence = verifyPartyInvoice(source, invoice, order);
  ensure(evidence.depositPaid === 15000 && evidence.balancePaid === 0 && !evidence.review && invoice.status === 'PARTIALLY_PAID', 'Only a completed USD 150 deposit can be moved.');
  ensure(invoice.delivery_method === 'SHARE_MANUALLY', 'Automatically delivered invoices require separate communication review.');
  ensure(order.state === 'OPEN' && Number.isSafeInteger(order.version), 'The invoice order must remain open.');
  ensure(invoice.payment_requests?.find(request => request.request_type === 'BALANCE')?.uid, 'Balance request identifier is missing.');
  return { invoice, order };
}
async function initial(db: SupabaseClient, input: Input) {
  const { source, target } = await bookings(db, input);
  validateDates(source, target, input);
  ensure(source.status === 'confirmed' && !source.payment_review_required, 'Source must be a confirmed party.');
  emptyTarget(target, input);
  const dependencies = await Promise.all(['guest_waiver_submissions', 'guest_waiver_sessions', 'party_guest_waivers'].map(table =>
    read(db.from(table).select('party_booking_id').in('party_booking_id', [source.id, target.id]).limit(1))));
  ensure(dependencies.every(rows => rows?.length === 0), 'Party guest waivers require reconciliation before combining reservations.');
  const conflicts = await read(db.from('party_bookings').select('id,start_time,end_time').neq('id', source.id).neq('id', target.id)
    .neq('status', 'cancelled').lt('start_time', target.end_time).gte('end_time', target.start_time));
  ensure(!conflicts?.some(row => Date.parse(row.end_time) > Date.parse(target.start_time)), 'The destination slot has another reservation.');
  const evidence = await provider(source);
  return { source, target, ...evidence };
}
function summary(source: Booking, target: Booking, invoice: Invoice, complete: boolean) {
  return { source_id: source.id, target_id: target.id, household_id: source.household_id, source_start_time: source.start_time,
    target_start_time: target.start_time, target_end_time: target.end_time, invoice_id: invoice.id,
    paid_booking_id: source.id, superseded_booking_id: target.id,
    deposit_cents: 15000, remaining_balance_cents: 15000,
    balance_due_date: partyInvoiceDueDates(source.created_at, target.start_time, source.square_invoice_timezone || 'America/New_York').balance,
    complete };
}
export async function previewPartyDepositTransfer(db: SupabaseClient, input: Input) {
  const prepared = await initial(db, input);
  return summary(prepared.source, prepared.target, prepared.invoice, false);
}
function sameReservation(current: Booking, original: Booking) {
  for (const key of ['household_id', 'start_time', 'end_time', 'price_quote_cents', 'attendance_finalized_at'] as const) {
    ensure(current[key] === original[key], 'Reservation changed during transfer.');
  }
}
async function guardedUpdate(db: SupabaseClient, current: Booking, patch: Record<string, unknown>) {
  const saved = await read(db.from('party_bookings').update(patch).eq('id', current.id)
    .eq('updated_at', current.updated_at).eq('status', current.status).select('*').maybeSingle());
  ensure(saved, 'Concurrent reservation change; retry this transfer.');
  return saved as Booking;
}

/** Keep the invoice on its original booking: the installed database deliberately
 * makes provider associations immutable. Move that paid booking to the intended
 * schedule and cancel the empty duplicate, preserving both original snapshots.
 * The lease and markers allow recovery between duplicate cancellation and moving
 * the paid booking. Slot constraints still reject a concurrent conflicting party.
 */
export async function transferPartyDeposit(db: SupabaseClient, input: Input) {
  const id = operationId(input.sourceId);
  let event = await read(db.from('membership_events').select('id,action,household_id,notes,created_by_user_id,created_by_role').eq('id', id).maybeSingle());
  if (!event) {
    const prepared = await initial(db, input);
    const audit: Audit = { source: prepared.source, target: prepared.target, complete: false, lease: null, confirmedTargetHouseholdId: input.confirmedTargetHouseholdId };
    const inserted = await db.from('membership_events').insert({ id, household_id: prepared.source.household_id,
      action: ACTION, notes: JSON.stringify(audit), created_by_user_id: OWNER, created_by_role: 'owner' });
    if (inserted.error && inserted.error.code !== '23505') throw new Error(inserted.error.message);
    event = await read(db.from('membership_events').select('id,action,household_id,notes,created_by_user_id,created_by_role').eq('id', id).single());
  }
  ensure(event && event.action === ACTION && event.created_by_user_id === OWNER && event.created_by_role === 'owner', 'Invalid transfer audit.');
  const audit = JSON.parse(event.notes) as Audit;
  ensure(audit.source.id === input.sourceId && audit.target.id === input.targetId && event.household_id === audit.source.household_id
    && audit.confirmedTargetHouseholdId === input.confirmedTargetHouseholdId, 'This source has another destination or family confirmation.');
  ensure(!audit.lease || Date.parse(audit.lease) <= Date.now(), 'Transfer is already in progress.');
  audit.lease = new Date(Date.now() + 120000).toISOString();
  const lockedNotes = JSON.stringify(audit);
  const locked = await read(db.from('membership_events').update({ notes: lockedNotes }).eq('id', id).eq('notes', event.notes).select('id').maybeSingle());
  ensure(locked, 'Another transfer acquired this source.');
  try {
    let { source, target } = await bookings(db, input);
    const marker = `[Deposit transfer ${id}]`;
    const moved = source.start_time === audit.target.start_time && source.end_time === audit.target.end_time && source.notes?.includes(marker);
    sameReservation(source, moved ? { ...audit.source, start_time: audit.target.start_time, end_time: audit.target.end_time } : audit.source);
    sameReservation(target, audit.target);
    validateDates(audit.source, audit.target, input);
    const cancelled = target.status === 'cancelled' && target.notes?.includes(marker) && target.square_environment === audit.target.square_environment
      && !target.square_invoice_id && !target.square_order_id && target.deposit_paid_cents === 0 && target.balance_paid_cents === 0;
    ensure(source.status === 'confirmed' && source.square_invoice_id === audit.source.square_invoice_id
      && source.square_order_id === audit.source.square_order_id && source.square_environment === audit.source.square_environment, 'Source mapping changed.');
    if (!cancelled) emptyTarget(target, input);
    ensure(!moved || cancelled, 'The duplicate reservation must be cancelled first.');
    let { invoice } = await provider(source);
    const due = partyInvoiceDueDates(audit.source.created_at, audit.target.start_time, audit.source.square_invoice_timezone || 'America/New_York').balance;
    const description = `Reservation ${source.id}. Party on ${audit.target.start_time.slice(0, 10)}. Total $300: $150 deposit and $150 remaining balance. Corrected from ${audit.source.start_time.slice(0, 10)}; supersedes reservation ${target.id}.`;
    const balance = invoice.payment_requests!.find(request => request.request_type === 'BALANCE')!;
    if (balance.due_date !== due || invoice.description !== description) {
      ({ invoice } = await squareRequest<{ invoice: Invoice }>(`/v2/invoices/${encodeURIComponent(invoice.id)}`, 'PUT', {
        idempotency_key: `lw-party-transfer-invoice-${id}-${invoice.version}`,
        invoice: { version: invoice.version, description, payment_requests: [{ uid: balance.uid, due_date: due }] },
      }));
    }
    ensure(invoice.description === description
      && invoice.payment_requests?.find(request => request.request_type === 'BALANCE')?.due_date === due, 'Provider edits were not confirmed.');
    // Re-read after provider callbacks, which can update the source version.
    ({ source, target } = await bookings(db, input));
    sameReservation(source, moved ? { ...audit.source, start_time: audit.target.start_time, end_time: audit.target.end_time } : audit.source);
    sameReservation(target, audit.target);
    const now = new Date().toISOString();
    if (!cancelled) {
      emptyTarget(target, input);
      target = await guardedUpdate(db, target, { status: 'cancelled', status_updated_at: now, remaining_balance_cents: 0,
        notes: [target.notes, `${marker} Empty duplicate superseded by paid reservation ${source.id} for ${audit.target.start_time}. Its original USD 150.00 deposit and invoice ${invoice.id} are preserved. No refund or new charge.`].filter(Boolean).join('\n\n') });
    }
    if (!moved) {
      ensure(source.status === 'confirmed' && source.square_invoice_id === audit.source.square_invoice_id
        && source.square_order_id === audit.source.square_order_id && source.balance_paid_cents === 0, 'Paid reservation changed before rescheduling.');
      const details = Object.fromEntries(['birthday_child_name', 'birthday_age', 'occasion_details', 'headcount_expected', 'room',
        'is_private', 'confirmation_email_sent_at', 'two_week_reminder_sent_at', 'final_details_email_sent_at']
        .map(key => [key, target[key] ?? source[key] ?? null]));
      source = await guardedUpdate(db, source, { ...details, start_time: audit.target.start_time, end_time: audit.target.end_time,
        payment_hold_expires_at: null,
        notes: [source.notes?.replace(/\[Cancellation requested at ([^\]]+)\]/g, '[Cancellation request resolved by deposit transfer; originally requested at $1]'),
          target.notes?.split(marker)[0].trim(),
          `${marker} Owner corrected the mistaken ${audit.source.start_time} reservation to ${audit.target.start_time}, preserving its USD 150.00 paid deposit and invoice ${invoice.id}. Empty duplicate ${target.id} cancelled. Remaining balance USD 150.00, due ${due}. No refund or new charge.`].filter(Boolean).join('\n\n') });
    }
    const reconciled = await reconcilePartyInvoice(db, source);
    ensure(reconciled.status === 'confirmed' && reconciled.deposit_paid_cents === 15000 && reconciled.balance_paid_cents === 0
      && !reconciled.payment_review_required, 'Transferred deposit did not reconcile.');
    const final = await bookings(db, input);
    ensure(final.target.status === 'cancelled' && !final.target.square_invoice_id && final.target.deposit_paid_cents === 0
      && final.source.start_time === audit.target.start_time && final.source.end_time === audit.target.end_time
      && final.source.square_invoice_id === invoice.id && final.source.deposit_paid_cents === 15000, 'Final transfer state requires review.');
    audit.complete = true;
    return summary(audit.source, audit.target, invoice, true);
  } finally {
    audit.lease = null;
    await read(db.from('membership_events').update({ notes: JSON.stringify(audit) }).eq('id', id).eq('notes', lockedNotes));
  }
}
