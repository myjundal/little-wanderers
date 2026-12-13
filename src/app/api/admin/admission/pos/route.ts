import { validRevenueDate } from '@/lib/service-day-revenue';
import { getAdmissionPrepayments } from '@/lib/admission-prepayments';
import { projectInfantSiblingAdmission } from '@/lib/infant-sibling-admission';
import { applyFoundingAdmissionCoverage } from '@/lib/founding-admission-coverage';
import { requireStaffContext } from '@/lib/authz';
import { paymentFlowEnabled, squareConfig, squareEnvironment } from '@/lib/square-client';
import { startAdmissionPos, verifyAdmissionPos, recoverAdmissionPos, reconcileAdmissionPos, refreshAdmissionPosSales, type PosSale } from '@/lib/square-admission-pos';
import { getPartyDateKey, toPartyDateTimeIso } from '@/lib/party-config';
import { isUuid } from '@/lib/open-play-reservations';
import { getAdmissionCheckouts } from '@/lib/admission-checkout';
import { applyAdmissionCredits } from '@/lib/admission-credits';
export const dynamic = 'force-dynamic';

async function saleFamily(admin: Awaited<ReturnType<typeof requireStaffContext>> & { ok: true }, sale: PosSale) {
  if (!sale.checkin_ids?.length) return null;
  const { data } = await admin.admin.from('checkins').select('household_id,person_id').in('id', sale.checkin_ids).limit(1).maybeSingle();
  if (data?.household_id) return data.household_id as string;
  if (!data?.person_id) return null;
  const person = await admin.admin.from('people').select('household_id').eq('id', data.person_id).maybeSingle();
  return person.data?.household_id ?? null;
}

export async function GET(req: Request) {
  const c = await requireStaffContext();
  if (!c.ok) return c.response;
  const currentDate = getPartyDateKey(new Date());
  const today = req ? new URL(req.url).searchParams.get('date') ?? currentDate : currentDate;
  if (!validRevenueDate(today)) return Response.json({ ok: false, error: 'Choose a valid date.' }, { status: 400 });
  const historical = today !== currentDate;
  const tomorrow = new Date(Date.parse(`${today}T12:00:00Z`) + 86400000).toISOString().slice(0, 10);
  const [{ data, error }, {data:pending,error:pendingError}] = await Promise.all([
    c.admin.from('checkins').select('id,person_id,price_cents,payment_status,membership_applied,checked_in_at,square_environment,square_order_id')
      .gte('checked_in_at', toPartyDateTimeIso(today, 0)).lt('checked_in_at', toPartyDateTimeIso(tomorrow, 0)),
    historical ? Promise.resolve({data:[],error:null}) : c.admin.from('admission_pos_sales').select('*').eq('environment',squareEnvironment()).eq('status','open').limit(101),
  ]);
  if (error) return Response.json({ ok: false, error: 'Unable to load today’s admission payments.' }, { status: 503 });
  if(pendingError || (pending?.length ?? 0)>100)return Response.json({ok:false,error:'Unable to load pending Square payments.'},{status:503});
  const ids = [...new Set((data ?? []).map(row => row.person_id))];
  const todayIds = new Set((data ?? []).map(row=>row.id));
  const relevant = (pending ?? []).filter(sale=>sale.checkin_ids?.some((id:string)=>todayIds.has(id)));
  let checkouts: Map<string, string | null>;
  let people: Array<{id:string;first_name:string|null;last_name:string|null;household_id:string;role:string;birthdate:string|null}>;
  let settled: Map<string, string>;
  try {
    const [peopleResult, departureResult, settlementResult] = await Promise.all([
      ids.length ? c.admin.from('people').select('id,first_name,last_name,household_id,role,birthdate').in('id', ids) : Promise.resolve({data:[],error:null}),
      getAdmissionCheckouts(c.admin, data ?? []),
      historical ? Promise.resolve(new Map<string, string>()) : refreshAdmissionPosSales(c.admin,relevant as PosSale[]),
    ]);
    if (peopleResult.error) throw new Error('Unable to load visitor names.');
    people = peopleResult.data ?? []; checkouts = departureResult; settled = settlementResult;
  } catch { return Response.json({ok:false,error:'Unable to load admission status. Refresh before continuing.'},{status:503}); }
  const familyIds = [...new Set(people.map(person => person.household_id).filter(Boolean))];
  let recorded = data ?? [];
  if ([...settled.values()].includes('paid')) {
    const latest = await c.admin.from('checkins').select('id,person_id,price_cents,payment_status,membership_applied,checked_in_at,square_environment,square_order_id')
      .in('id',recorded.map(row=>row.id));
    if (latest.error || latest.data?.length !== recorded.length) return Response.json({ok:false,error:'Payment recorded. Refresh admission status before continuing.'},{status:503});
    recorded = latest.data;
  }
  const openSales = relevant.filter(sale=>sale.launched_at && settled.get(sale.id)!=='paid');
  const invoiceEvents = relevant.length ? await c.admin.from('membership_events').select('id').eq('action','admission_email_invoice').in('id',relevant.map(sale=>sale.id)) : {data:[],error:null};
  if (invoiceEvents.error) return Response.json({ok:false,error:'Unable to verify admission invoices.'},{status:503});
  const invoiceSales = new Set((invoiceEvents.data ?? []).map(row=>row.id));
  const frozen = new Set<string>(openSales.flatMap(sale=>sale.checkin_ids ?? []));
  const withFamilies = recorded.map(row=>({...row,household_id:(people ?? []).find(person=>person.id===row.person_id)?.household_id ?? null}));
  let prepaid;
  let households: Array<{id:string;name:string|null}>;
  try {
    const [prepaidResult, familyResult] = await Promise.all([
      getAdmissionPrepayments(c.admin,withFamilies,squareEnvironment()),
      familyIds.length ? c.admin.from('households').select('id,name').in('id', familyIds) : Promise.resolve({data:[],error:null}),
    ]);
    if (familyResult.error) throw new Error('Unable to load visiting families.');
    prepaid = prepaidResult; households = familyResult.data ?? [];
  } catch { return Response.json({ok:false,error:'Unable to verify prepaid admission. Refresh before collecting payment.'},{status:503}); }
  let membershipCovered;
  try { membershipCovered = await applyFoundingAdmissionCoverage(c.admin, prepaid, people ?? [], squareEnvironment(), frozen); }
  catch { return Response.json({ ok: false, error: 'Unable to verify membership coverage. Refresh before collecting admission.' }, { status: 503 }); }
  let included;
  try { included = await applyAdmissionCredits(c.admin, projectInfantSiblingAdmission(membershipCovered,people ?? [],squareEnvironment(),frozen), people ?? [], squareEnvironment(), frozen); }
  catch { return Response.json({ok:false,error:'Unable to verify admission credit. Refresh before collecting payment.'},{status:503}); }
  const priced = included.map(row=>{
    const sale = openSales.find(sale=>sale.checkin_ids?.includes(row.id));
    return sale && row.payment_status==='due' && row.price_cents>0 ? {...row,payment_status:settled.get(sale.id)==='review'?'review':'pending'} : row;
  });
  const cashMethods = new Map<string, string>();
  if (familyIds.length) {
    let cursor = '';
    for (;;) {
      let query = c.admin.from('membership_events').select('id,notes').eq('action','admission_cash_payment').in('household_id',familyIds).order('id').limit(500);
      if (cursor) query = query.gt('id',cursor);
      const cash = await query;
      if (cash.error) return Response.json({ok:false,error:'Unable to load cash receipts. Refresh before continuing.'},{status:503});
      for (const event of cash.data ?? []) { try {
        const receipt = JSON.parse(event.notes);
        if (receipt.version === 1 && receipt.method === 'cash' && receipt.environment === squareEnvironment() && receipt.payment_id && receipt.order_id && Array.isArray(receipt.checkin_ids))
          for (const id of receipt.checkin_ids) cashMethods.set(id,receipt.order_id);
      } catch { /* Unrelated malformed audit data cannot label a visit as cash paid. */ } }
      if ((cash.data?.length ?? 0) < 500) break;
      cursor = cash.data![cash.data!.length-1].id;
    }
  }
  const visits = priced.map(row => {
    const person = (people ?? []).find(person => person.id === row.person_id);
    return { ...row, payment_method: row.payment_status === 'paid' && cashMethods.get(row.id) === row.square_order_id ? 'cash' : undefined, checked_out: checkouts.has(row.id), checked_out_at: checkouts.get(row.id) ?? null, household_id: person?.household_id ?? null,
      household_name: (households ?? []).find(family => family.id === person?.household_id)?.name ?? 'Visiting family',
      name: [person?.first_name, person?.last_name].filter(Boolean).join(' ') || 'Visitor' };
  });
  return Response.json({ ok: true, date: today, enabled: !historical && paymentFlowEnabled('admission_pos'), visits, settled_count:[...settled.values()].filter(status=>status==='paid').length, pending_sales:(openSales??[]).map(sale=>({...sale,cash:sale.order_id===`cash:${sale.id}`,invoice:invoiceSales.has(sale.id)})).filter(sale=>sale.created_by_user_id===c.user.id && sale.checkin_ids?.some((id: string)=>priced.some(v=>v.id===id && ['due','pending','review'].includes(v.payment_status)))) }, { headers: { 'cache-control': 'no-store' } });
}

export async function POST(req: Request) {
  const c = await requireStaffContext();
  if (!c.ok) return c.response;
  const body = await req.json().catch(() => ({}));
  try {
    // Receipt verification stays available even if new POS launches are disabled.
    if (body.mode === 'verify' || body.mode === 'recover' || body.mode === 'sync') {
      if (!isUuid(String(body.state ?? '')) || (body.mode==='verify'&&(typeof body.transaction_id !== 'string' || !body.transaction_id || body.transaction_id.length > 200)))
        throw new Error('Invalid Square callback');
      const { data, error } = await c.admin.from('admission_pos_sales').select('*').eq('id', body.state)
        .eq('created_by_user_id', c.user.id).eq('environment', squareConfig().environment).maybeSingle();
      if (error || !data) throw new Error('POS sale not found');
      if(body.mode==='recover')return Response.json({ok:true,...await recoverAdmissionPos(c.admin,data as PosSale,c.user.id,body.confirm_no_payment===true)});
      let result;
      if (body.mode === 'sync') result = await reconcileAdmissionPos(c.admin, data as PosSale);
      else {
        try { result = await verifyAdmissionPos(c.admin, data as PosSale, body.transaction_id); }
        catch (verificationError) {
          // iOS returns a transaction ID, which is not always its Orders API ID.
          // Resolve only a provider-verified receipt bound to this frozen sale.
          result = await reconcileAdmissionPos(c.admin, data as PosSale);
          if (result.status !== 'paid') throw verificationError;
        }
      }
      return Response.json({ ok: true, ...result, household_id: await saleFamily(c, data as PosSale) }, { headers: { 'cache-control': 'no-store' } });
    }
    const ids = Array.isArray(body.checkin_ids) ? body.checkin_ids : [];
    if (!ids.length || ids.length > 30 || ids.some((id: unknown) => typeof id !== 'string' || !isUuid(id)))
      throw new Error('Choose one visiting family');
    if (body.mode && body.mode !== 'cash') throw new Error('Invalid payment mode');
    if (body.mode === 'cash' && body.confirm_cash_received !== true) throw new Error('Confirm that the family paid cash.');
    return Response.json({ ok: true, ...await startAdmissionPos(c.admin, ids, c.user.id, body.mode === 'cash' ? 'CASH' : 'CARD', c.role) });
  } catch (error) {
    return Response.json({ ok: false, error: error instanceof Error ? error.message : 'Unable to prepare POS payment' }, { status: 409 });
  }
}
