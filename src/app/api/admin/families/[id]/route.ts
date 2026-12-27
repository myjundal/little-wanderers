import { getAdmissionCheckouts } from '@/lib/admission-checkout';
import { requireStaffContext } from '@/lib/authz';
import { getWaiverStatus, WAIVER_STATUS_SELECT } from '@/lib/waivers';

type Params = { params: Promise<{ id: string }> };

export async function GET(_: Request, { params: pendingParams }: Params) {
  const params = await pendingParams;
  const context = await requireStaffContext();
  if (!context.ok) return context.response;

  const { id } = params;
  const admin = context.admin;

  const [{ data: household }, { data: people }, { data: memberships }, { data: waivers }, { data: parties }] = await Promise.all([
    admin.from('households').select('id,name,phone,email,city,state,created_at').eq('id', id).maybeSingle(),
    admin.from('people').select('id,first_name,last_name,gender,birthdate,role,created_at').eq('household_id', id).order('created_at', { ascending: true }),
    admin.from('memberships').select('id,renews_at,created_at').eq('household_id', id).order('created_at', { ascending: false }),
    admin.from('waivers').select(WAIVER_STATUS_SELECT).eq('household_id', id).order('created_at', { ascending: false }),
    admin.from('party_bookings').select('id,start_time,end_time,status,headcount_expected,notes,created_at').eq('household_id', id).order('start_time', { ascending: true }),
  ]);

  if (!household) {
    return Response.json({ ok: false, error: 'Family not found' }, { status: 404 });
  }

  const peopleRows = (people ?? []) as Array<{ id: string; first_name: string | null; last_name: string | null; gender: string | null; role: 'adult' | 'child' | null; birthdate: string | null }>;
  const { data: classRegs } = peopleRows.length
    ? await admin
        .from('class_registrations')
        .select('id,person_id,status,created_at,class:classes(id,title,start_time,end_time,status)')
        .in('person_id', peopleRows.map((p) => p.id))
        .order('created_at', { ascending: false })
    : { data: [] };
  const personNameById = new Map(peopleRows.map((p) => [p.id, `${p.first_name ?? ''} ${p.last_name ?? ''}`.trim()]));
  const now = new Date().toISOString();

  const childIds = peopleRows.filter(p => p.role === 'child').map(p => p.id);
  const individual = childIds.length ? await admin.from('memberships').select('id,renews_at,created_at').in('person_id', childIds) : { data: [], error: null };
  if (individual.error) return Response.json({ ok: false, error: 'Unable to load membership status.' }, { status: 503 });
  const activeMembership = [...(memberships ?? []), ...(individual.data ?? [])].some((m) => !m.renews_at || m.renews_at > now);
  const waiverStatus = getWaiverStatus(waivers ?? [], new Date(), peopleRows.filter(person => person.role === 'child').map(person => person.id));

  const normalizedRegs = (classRegs ?? []).map((reg) => ({
    ...reg,
    class: Array.isArray(reg.class) ? reg.class[0] ?? null : reg.class,
  }));

  const upcomingClasses = normalizedRegs
    .filter((reg) => reg.status !== 'cancelled' && reg.class?.start_time && reg.class.start_time > now)
    .map((reg) => ({
      id: reg.id,
      status: reg.status,
      person_id: reg.person_id,
      person_name: personNameById.get(reg.person_id) ?? 'Unknown',
      class: reg.class,
    }));

  const upcomingParties = (parties ?? []).filter((p) => p.start_time > now && p.status !== 'cancelled');

  const { data: checkins, error: checkinsError } = peopleRows.length ? await admin
    .from('checkins')
    .select('id,person_id,checked_in_at,source,price_cents,membership_applied')
    .in('person_id', peopleRows.map((p) => p.id))
    .order('checked_in_at', { ascending: false })
    .limit(50) : { data: [], error: null };

  let visitHistoryError: string | null = checkinsError ? 'Unable to load visit history. Please refresh.' : null;
  let departures = new Map<string, string | null>();
  if (!checkinsError) {
    try { departures = await getAdmissionCheckouts(admin, checkins ?? []); }
    catch { visitHistoryError = 'Unable to load visit departure times. Please refresh.'; }
  }

  const visits = (checkins ?? []).map((visit) => ({
    ...visit,
    person_name: personNameById.get(visit.person_id) ?? 'Unknown',
    checked_out: departures.has(visit.id),
    checked_out_at: departures.get(visit.id) ?? null,
  }));

  return Response.json({
    ok: true,
    item: {
      household,
      guardians: peopleRows.filter((p) => p.role !== 'child'),
      children: peopleRows.filter((p) => p.role === 'child'),
      membership_status: activeMembership ? 'active' : 'none',
      waiver_status: waiverStatus.status,
      waiver: {
        status: waiverStatus.status,
        signed_at: waiverStatus.signedAt,
        expires_at: waiverStatus.expiresAt,
        days_until_expiration: waiverStatus.daysUntilExpiration,
      },
      upcoming_classes: upcomingClasses,
      upcoming_parties: upcomingParties,
      visit_history: visitHistoryError ? [] : visits,
      visit_history_error: visitHistoryError,
    },
  });
}
