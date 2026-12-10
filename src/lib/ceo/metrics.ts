import { dateKey, days, shiftDay, localMidnight, type Period } from '@/lib/ceo/dates';
import { METRIC_VERSION, type DailyFact, type Metric, type PrivateConfig, type SourceState } from '@/lib/ceo/contracts';
import type { RevenueReport } from '@/lib/service-day-revenue';
export type Visit = { id: string; person_id: string; household_id: string | null; checked_in_at: string; source: string; square_environment: string | null; membership_applied: boolean; payment_status: string; price_cents: number; square_order_id: string | null };
export type Person = { id: string; household_id: string; role: string; birthdate: string | null };
export type HouseholdDay = { household: string; date: string; member: boolean; paid_cents: number | null };
export type Evidence = { visits: Visit[]; people: Person[]; aliases: { alias_household_id: string; canonical_household_id: string }[]; excludedHouseholds: string[]; bookings: { id: string; slot_id: string; household_id: string; child_ids: string[]; child_count: number; status: string; payment_environment: string | null; square_order_id: string | null }[]; slots: { id: string; starts_at: string; status: string; capacity_children: number }[]; parties: { id: string; start_time: string; status: string; square_environment: string | null; price_quote_cents: number | null; attendance_finalized_at: string | null }[]; shifts: { id: string; user_id: string; clock_in: string; clock_out: string | null }[]; sources: SourceState[]; accounts?: { id: string; created_at: string; verified: boolean; households: string[] }[] };
export const metric = (id: string, label: string, value: number | null, unit: Metric['unit'], note: string, quality: Metric['quality'] = 'provisional', counts?: { numerator: number; denominator: number }): Metric => ({ id, label, value, unit, note, quality: value === null ? 'unavailable' : quality, ...counts });
export function canonicalHousehold(id: string, aliases: Evidence['aliases']) {
  const map = new Map(aliases.map(row => [row.alias_household_id, row.canonical_household_id])), seen = new Set<string>();
  while (map.has(id)) { if (seen.has(id)) throw new Error('Household aliases contain a cycle.'); seen.add(id); id = map.get(id)!; }
  return id;
}
export function attendance(input: Evidence) {
  const people = new Map(input.people.map(row => [row.id, row]));
  const canonical = (id: string) => canonicalHousehold(id, input.aliases);
  const excluded = new Set(input.excludedHouseholds.map(canonical));
  const selected: { visit: Visit; household: string; date: string }[] = [];
  let unknown = 0, excludedCount = 0;
  for (const visit of input.visits) {
    if (visit.square_environment === 'sandbox' || !['staff_manual', 'manual', 'staff', 'qr'].includes(visit.source)) { excludedCount++; continue; }
    if (!Number.isFinite(Date.parse(visit.checked_in_at))) { unknown++; continue; }
    const person = people.get(visit.person_id), hh = visit.household_id || person?.household_id;
    if (!person || !hh || !['adult', 'child'].includes(person.role)) { unknown++; continue; }
    if (person.role !== 'child') continue;
    const date = dateKey(visit.checked_in_at);
    // Some historical adult records were labeled child; never count an adult-age record as child attendance.
    if (person.birthdate && person.birthdate <= `${Number(date.slice(0, 4)) - 18}${date.slice(4)}`) { excludedCount++; continue; }
    const household = canonical(hh);
    if (excluded.has(household)) { excludedCount++; continue; }
    selected.push({ visit, household, date });
  }
  return { selected, unknown, excluded: excludedCount };
}
const sum = (rows: number[]) => rows.reduce((a, b) => a + b, 0);
export function buildDailyFact(input: Evidence, date: string, revenue: RevenueReport | null, asOf: string, config?: PrivateConfig): { fact: DailyFact; householdDays: HouseholdDay[] } {
  if (date >= dateKey(asOf)) throw new Error('Only closed business dates can be snapshotted.');
  const all = attendance(input), selected = all.selected.filter(row => row.date === date);
  const groups = new Map<string, typeof selected>();
  for (const row of selected) groups.set(row.household, [...(groups.get(row.household) ?? []), row]);
  const first = new Map<string, string>();
  all.selected.forEach(row => { if (!first.has(row.household) || row.date < first.get(row.household)!) first.set(row.household, row.date); });
  const hhFor = (id: string) => canonicalHousehold(id, input.aliases);
  const linked = new Map<string, number>(), ambiguous = new Set<string>(); let unallocated = 0;
  const idToHH = new Map(input.visits.map(row => [row.id, row.household_id || input.people.find(person => person.id === row.person_id)?.household_id]));
  for (const row of revenue?.rows ?? []) {
    if (!['open_play', 'walk_in'].includes(row.category)) continue;
    const [kind, id] = row.id.split(':'); const matches = new Set<string>();
    if (['visit', 'waived'].includes(kind) && idToHH.get(id)) matches.add(hhFor(idToHH.get(id)!));
    if (kind === 'booking') { const booking = input.bookings.find(b => b.id === id); if (booking) matches.add(hhFor(booking.household_id)); }
    if (kind === 'square') for (const charge of row.charges) {
      input.visits.filter(v => v.square_order_id === charge.order_id).forEach(v => { if (idToHH.get(v.id)) matches.add(hhFor(idToHH.get(v.id)!)); });
      input.bookings.filter(b => b.square_order_id === charge.order_id).forEach(b => matches.add(hhFor(b.household_id)));
    }
    const actual = [...matches].filter(h => groups.has(h));
    if (actual.length !== 1) { unallocated += row.net_cents; continue; }
    const hh = actual[0];
    if (row.issues.length || row.payment_check) ambiguous.add(hh);
    else linked.set(hh, (linked.get(hh) ?? 0) + row.net_cents + row.redeemed_cents);
  }
  const householdDays = [...groups].map(([household, rows]) => ({ household, date, member: rows.some(r => r.visit.membership_applied), paid_cents: !revenue || ambiguous.has(household) ? null : linked.get(household) ?? null }));
  const paid = householdDays.filter(r => !r.member && r.paid_cents !== null && r.paid_cents > 0).length;
  const member = householdDays.filter(r => r.member).length;
  const free = [...groups].filter(([h, rows]) => !householdDays.find(r => r.household === h)?.member && rows.every(r => r.visit.price_cents === 0 && ['free', 'waived', 'included'].includes(r.visit.payment_status))).length;
  const unknownPay = groups.size - paid - member - free;
  const sourcesOk = input.sources.every(row => row.complete) && !all.unknown;
  const attendanceQuality = sourcesOk ? 'confirmed' : 'provisional';
  const required = ['checkins', 'people', 'staff_family_search_aliases', 'household_members', 'roles', 'user_roles'];
  const attendanceAvailable = required.every(name => input.sources.some(s => s.source === name && s.complete));
  const attendanceValue = (n: number) => attendanceAvailable ? n : null;
  const slots = input.slots.filter(s => dateKey(s.starts_at) === date && s.status === 'open' && s.capacity_children > 0);
  const reserved = slots.map(s => sum(input.bookings.filter(b => b.slot_id === s.id && b.status !== 'cancelled' && b.payment_environment !== 'sandbox').map(b => b.child_count)));
  const capacity = sum(slots.map(s => s.capacity_children)), bookedHH = new Set(input.bookings.filter(b => b.status !== 'cancelled' && b.payment_environment !== 'sandbox' && input.slots.some(s => s.id === b.slot_id && dateKey(s.starts_at) === date)).map(b => hhFor(b.household_id)));
  const observedHours = sum(input.shifts.flatMap(s => {
    if (!s.clock_out || !Number.isFinite(Date.parse(s.clock_in)) || Date.parse(s.clock_out) < Date.parse(s.clock_in)) return [];
    const begin = Math.max(Date.parse(s.clock_in), Date.parse(localMidnight(date)));
    const end = Math.min(Date.parse(s.clock_out), Date.parse(localMidnight(shiftDay(date, 1))));
    return end > begin ? [(end - begin) / 3600000] : [];
  }));
  const bookingSourcesOk = ['open_play_reservations', 'open_play_reservation_slots'].every(name => input.sources.some(s => s.source === name && s.complete));
  const categories = revenue?.categories ?? [];
  const extraCafe = config?.definitions_approved ? new Set(config.cafe_extra_labels ?? []) : new Set<string>();
  const reclassified = (revenue?.rows ?? []).filter(row => row.category === 'other' && !row.cancelled && !row.issues.length && extraCafe.has(row.label.includes(' · ') ? row.label.slice(0, row.label.lastIndexOf(' · ')) : row.label)).reduce((s,row) => s + row.net_cents, 0);
  const category = (name: string) => (categories.find(c => c.category === name)?.net_cents ?? 0) + (name === 'cafe' ? reclassified : name === 'other' ? -reclassified : 0);
  const receiptAvailable = !!revenue;
  const receiptMetrics = ['admission', 'cafe', 'party', 'class', 'membership', 'gift_card', 'other'].map(name => metric(`RECEIPTS_${name.toUpperCase()}`, `${name.replace('_', ' ')} confirmed receipts`, receiptAvailable ? category(name) : null, 'cents', 'Reuses service-day revenue. Receipt basis; class receipts use existing owner share. Excludes unresolved allocations.'));
  const metrics: Metric[] = [
    metric('VISITS_HH', 'General-play household visit-days', attendanceValue(groups.size), 'count', 'Distinct canonical household/local date with an actual child check-in; excludes bookings and class-only attendance.', attendanceQuality),
    metric('VISITS_CHILD', 'Child visit-days', attendanceValue(new Set(selected.map(r => r.visit.person_id)).size), 'count', 'Distinct child/local date; siblings count separately.', attendanceQuality),
    metric('VISITS_PAID', 'Confirmed paid nonmember household visits', attendanceAvailable && receiptAvailable ? paid : null, 'count', 'Positive verified linked admission revenue on an actual visit date. Member-covered visits separate.'),
    metric('VISITS_MEMBER', 'Membership-covered household visits', attendanceValue(member), 'count', 'Actual check-in membership marker; no additional admission sale.', attendanceQuality),
    metric('VISITS_FREE', 'Explicit free household visits', attendanceValue(free), 'count', 'All child entries explicitly free/included/waived at zero price.'),
    metric('VISITS_UNKNOWN', 'Household visits needing payment classification', attendanceValue(unknownPay), 'count', 'Missing receipt links remain unknown; a free infant alone does not make the family free.'),
    metric('ACQ_NEW_HH', 'New general-play households', attendanceValue([...groups.keys()].filter(h => first.get(h) === date).length), 'count', 'First actual general-play check-in in available history, after canonical household mapping.', attendanceQuality),
    metric('BOOKED_VISITS', 'Visiting households with reservations', bookingSourcesOk ? attendanceValue([...groups.keys()].filter(h => bookedHH.has(h)).length) : null, 'count', 'Household/date match; does not imply arrival time.'),
    metric('WALKIN_VISITS', 'Visiting households without reservations', bookingSourcesOk ? attendanceValue([...groups.keys()].filter(h => !bookedHH.has(h)).length) : null, 'count', 'Actual child check-in without a noncancelled household/date booking.'),
    metric('OPS_FILL', 'Reserved children / current saleable capacity', bookingSourcesOk && capacity ? 100 * sum(reserved) / capacity : null, 'percent', 'Current slot capacities only; historical capacity not reconstructed. No-shows remain booking demand.', 'provisional', { numerator: sum(reserved), denominator: capacity }),
    metric('SOLD_OUT_SLOTS', 'Sold-out saleable slots', bookingSourcesOk && capacity ? reserved.filter((n, i) => n >= slots[i].capacity_children).length : null, 'count', 'Current booking demand including no-shows; blocked/closed slots excluded.'),
    metric('OBSERVED_CLOCK_HOURS', 'Observed closed timecard hours', input.sources.find(s => s.source === 'staff_time_entries')?.complete ? observedHours : null, 'hours', 'Observed closed clock intervals clipped to Eastern business date; overlaps and open shifts need review. Not paid payroll hours.'),
    metric('CAFE_PER_HH', 'Café receipts per household visit-day proxy', attendanceAvailable && groups.size && revenue ? category('cafe') / groups.size : null, 'cents/household', 'All café receipts / actual general-play household visit-days; includes unlinked and party purchases.', 'provisional', { numerator: category('cafe'), denominator: groups.size }),
    metric('PARTY_HELD', 'Attendance-finalized parties', input.sources.find(s => s.source === 'party_bookings')?.complete ? input.parties.filter(p => p.status !== 'cancelled' && p.square_environment !== 'sandbox' && dateKey(p.start_time) === date && !!p.attendance_finalized_at).length : null, 'count', 'Only events with finalized attendance; absent finalization remains unknown.'),
    ...receiptMetrics,
  ];
  const exceptions = [
    ...input.sources.filter(s => !s.complete).map(s => `${s.source} could not be completely loaded.`),
    ...(all.unknown ? [`${all.unknown} historical check-ins have invalid or unknown person/household data.`] : []),
    ...(!revenue ? ['Square reconciliation unavailable.'] : !revenue.complete ? [`${revenue.review_count} revenue records need review; verified receipt subtotals are provisional.`] : []),
    ...(unknownPay ? [`${unknownPay} household visit-days have unknown payment classification.`] : []),
  ];
  return { fact: { date, version: METRIC_VERSION, generated_at: asOf, metrics, sources: input.sources, exceptions, detail: { household_visits: attendanceValue(groups.size), child_visits: attendanceValue(new Set(selected.map(r => r.visit.person_id)).size), paid_visits: attendanceAvailable && receiptAvailable ? paid : null, member_visits: attendanceValue(member), unknown_payment_visits: attendanceValue(unknownPay), unallocated_admission_cents: receiptAvailable ? unallocated : null, revenue_review_records: revenue?.review_count ?? null, saleable_capacity: capacity, reserved_children: sum(reserved), cafe_receipts_cents: receiptAvailable ? category('cafe') : null } }, householdDays };
}
export function cohortMetrics(input: Evidence, evidence: HouseholdDay[], period: Period, closedThrough: string, paidHistoryComplete = false): Metric[] {
  const all = attendance(input).selected.filter(r => r.date <= closedThrough);
  const first = new Map<string, string>(); all.forEach(r => { if (!first.has(r.household) || r.date < first.get(r.household)!) first.set(r.household, r.date); });
  evidence = evidence.map(e => ({ ...e, household: canonicalHousehold(e.household, input.aliases) }));
  const firstPaid = new Map<string, HouseholdDay>();
  evidence.filter(r => !r.member && r.paid_cents !== null && r.paid_cents > 0).sort((a, b) => a.date.localeCompare(b.date)).forEach(r => { if (!firstPaid.has(r.household)) firstPaid.set(r.household, r); });
  const result: Metric[] = [];
  for (const horizon of [7, 14, 21, 30, 60, 90]) {
    const cohort = [...firstPaid.values()].filter(r => r.date >= period.start && r.date <= period.end);
    const mature = cohort.filter(r => shiftDay(r.date, horizon) <= closedThrough);
    const repeat = mature.filter(r => evidence.some(e => e.household === r.household && e.date > r.date && e.date <= shiftDay(r.date, horizon) && e.paid_cents !== null && e.paid_cents > 0 && !e.member));
    result.push(metric(`RET_PAID_${horizon}`, `${horizon}-day paid repeat (original cohort)`, paidHistoryComplete && mature.length ? 100 * repeat.length / mature.length : null, 'percent', `First paid nonmember visit cohort; later member converts retained. ${cohort.length - mature.length} immature households excluded. Complete paid evidence required.`, 'provisional', { numerator: repeat.length, denominator: mature.length }));
    result.push(metric(`RET_COHORT_REV_${horizon}`, `${horizon}-day admission revenue per first-visit household`, null, 'cents/household', 'Requires complete attributable earned admission revenue, including gift redemptions and refund restatements.'));
  }
  result.push(metric('RET_PAID_CONDITIONAL_30', '30-day paid repeat excluding later member converts', null, 'percent', 'Complete dated membership history is required; current memberships cannot establish prior status.'));
  const accounts = input.accounts?.filter(a => a.verified && dateKey(a.created_at) >= period.start && dateKey(a.created_at) <= period.end);
  result.push(metric('ACQ_VERIFIED', 'New verified customer accounts', accounts ? accounts.length : null, 'count', 'Auth account creation date, verified as of report; excludes operator accounts. Account is not household.', 'confirmed'));
  const firstTime = new Map<string, number>();
  all.forEach(r => { const t = Date.parse(r.visit.checked_in_at); if (!firstTime.has(r.household) || t < firstTime.get(r.household)!) firstTime.set(r.household, t); });
  const eligible = accounts?.filter(a => a.households.length && !a.households.some(h => (firstTime.get(canonicalHousehold(h, input.aliases)) ?? Infinity) < Date.parse(a.created_at)) && shiftDay(dateKey(a.created_at), 7) <= closedThrough);
  const converts = eligible?.filter(a => a.households.some(h => { const t = firstTime.get(canonicalHousehold(h, input.aliases)); return t !== undefined && t >= Date.parse(a.created_at) && t <= Date.parse(a.created_at) + 7 * 86400000; }));
  result.push(metric('ACQ_CONV7', 'Seven-day signup to general-play conversion', eligible?.length ? 100 * converts!.length / eligible.length : null, 'percent', 'Verified accounts without a prior general-play visit and with seven full closed local dates of observation. Exact signup/first-check-in ordering; conversion within 168 hours. Unlinked accounts excluded and flagged.', 'provisional', { numerator: converts?.length ?? 0, denominator: eligible?.length ?? 0 }));
  result.push(metric('ACQ_UNLINKED', 'Verified accounts missing a household link', accounts ? accounts.filter(a => !a.households.length).length : null, 'count', 'Excluded from conversion denominator; needs identity reconciliation.'));
  return result;
}
export function coverageIsComplete(evidenceDates: string[], start: string, end: string) { const set = new Set(evidenceDates); return days({ start, end }).every(d => set.has(d)); }
