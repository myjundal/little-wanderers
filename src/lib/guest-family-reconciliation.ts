import type { SupabaseClient } from '@supabase/supabase-js';
import { getStaffFamilySearchAliases } from '@/lib/staff-family-search';

export const identityName = (value: string | null | undefined) => (value ?? '').normalize('NFKD').replace(/\p{M}/gu, '').trim().replace(/\s+/g, ' ').toLowerCase();
const emailKey = (value: string | null | undefined) => (value ?? '').trim().toLowerCase();
const phoneKey = (value: string | null | undefined) => {
  const digits = (value ?? '').replace(/\D/g, '');
  return digits.length === 10 ? `1${digits}` : digits;
};
type Person = { id: string; household_id: string; role: string; first_name: string; last_name: string | null; birthdate: string | null };
type Family = { id: string; name?: string | null; email: string | null; phone: string | null; created_at: string };
type FamilyMember = { household_id: string; user_id: string | null; role: string; full_name?: string | null; member_role?: string | null };
type Profile = { first_name: string; last_name: string; phone: string; children: Array<{ id?: string; first_name: string; last_name: string | null; birthdate: string | null }> };

/** Contact is corroboration for a signed waiver, never permission to read/claim an account. */
export function matchGuestFamily(profile: Profile, email: string, family: Family, people: Person[], verifiedEmails: string[], verifiedPhones: string[] = []) {
  const submittedEmail = emailKey(email), submittedPhone = phoneKey(profile.phone);
  const verifiedEmail = !!submittedEmail && verifiedEmails.some(value => emailKey(value) === submittedEmail);
  const emailMatches = verifiedEmail || (!!family.email && emailKey(family.email) === emailKey(email));
  const phoneMatches = !!submittedPhone && (phoneKey(family.phone) === submittedPhone
    || verifiedPhones.some(value => phoneKey(value) === submittedPhone));
  if (!emailMatches && !phoneMatches) return null;
  if (!people.some(person => person.role === 'adult' && identityName(person.first_name) === identityName(profile.first_name)
    && identityName(person.last_name) === identityName(profile.last_name))) return null;
  const ids: string[] = [];
  for (const child of profile.children) {
    const matches = people.filter(person => person.role === 'child' && identityName(person.first_name) === identityName(child.first_name)
      && (!identityName(person.last_name) || identityName(person.last_name) === identityName(child.last_name))
      && (!person.birthdate || person.birthdate === child.birthdate)
      // A missing birthday needs verified caregiver email, or both contact fields.
      && (person.birthdate ? !!child.birthdate : (verifiedEmail || (emailMatches && phoneMatches)) && !!identityName(person.last_name)));
    if (matches.length !== 1 || ids.includes(matches[0].id)) return null;
    ids.push(matches[0].id);
  }
  return ids.length ? ids : null;
}

/** Staff payment confirmation can complete a blank child surname only when
 * the confirmed caregiver email, guardian surname and entire child roster agree.
 * Ordinary public waiver reconciliation keeps its existing stricter rules. */
export function matchPaidGuestFamily(profile: Profile, email: string, family: Family, people: Person[], verifiedEmails: string[]) {
  if (!verifiedEmails.some(value => emailKey(value) === emailKey(email))
    || people.filter(person => person.role === 'child').length !== profile.children.length) return null;
  const completed = people.map(person => {
    if (person.role !== 'child' || person.last_name) return person;
    const matches = profile.children.filter(child => identityName(child.first_name) === identityName(person.first_name)
      && identityName(child.last_name) === identityName(profile.last_name));
    return matches.length === 1 ? { ...person, last_name: matches[0].last_name } : person;
  });
  return matchGuestFamily(profile, email, family, completed, verifiedEmails);
}

/** The register stores staff-entered names in both people and anonymous member rows.
 * Only that same-day, contactless intake can use the family surname to complete
 * partial names. This never matches an Auth account or another guest submission.
 */
export function matchWalkInFamily(profile: Profile, source: Family, family: Family, people: Person[], members: FamilyMember[]) {
  const day = (date: string) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date(date));
  if (!Number.isFinite(Date.parse(source.created_at)) || !Number.isFinite(Date.parse(family.created_at))
    || day(source.created_at) !== day(family.created_at) || family.email || family.phone
    || !members.length || members.some(member => member.user_id || member.role !== 'member')) return null;
  const adults = people.filter(person => person.role === 'adult');
  const children = people.filter(person => person.role === 'child');
  if (adults.length !== 1 || children.length !== profile.children.length || !children.length || people.length !== members.length) return null;
  if (!people.every(person => members.filter(member => member.member_role === person.role
    && identityName(member.full_name) === identityName(`${person.first_name} ${person.last_name ?? ''}`)).length === 1)) return null;
  const guardian = adults[0];
  const surname = identityName(profile.last_name);
  const familyName = identityName(family.name).replace(/ family$/, '');
  if (!surname || identityName(guardian.first_name) !== identityName(profile.first_name)) return null;
  if (identityName(guardian.last_name) ? identityName(guardian.last_name) !== surname
    : ![surname, identityName(`${profile.first_name} ${profile.last_name}`)].includes(familyName)) return null;
  const ids: string[] = [];
  for (const child of profile.children) {
    const matches = children.filter(person => identityName(person.first_name) === identityName(child.first_name)
      && identityName(child.last_name) === (identityName(person.last_name) || surname)
      && !!child.birthdate && (!person.birthdate || person.birthdate === child.birthdate));
    if (matches.length !== 1 || ids.includes(matches[0].id)) return null;
    ids.push(matches[0].id);
  }
  return ids;
}

const checked = <T>(result: { data: T; error: unknown }) => {
  if (result.error) throw new Error('Unable to review family identity records.');
  return result.data as NonNullable<T>;
};

type SignedChild = Profile['children'][number];
type WalkInLink = { source_household_id: string; target_household_id: string; match_basis?: string; person_ids?: Record<string, string> };

/** Complete only blank birthdays in the same-day anonymous register roster.
 * Revalidate on retries: a linked waiver never permits changing an Auth profile,
 * replacing an existing birthday, or changing the original signed child snapshot.
 */
async function completeWalkInBirthdays(admin: SupabaseClient, link: WalkInLink, signedChildren: SignedChild[] | undefined) {
  if (link.match_basis !== 'same_day_staff_walkin' || !signedChildren?.length || !link.person_ids) return;
  const [familiesResult, peopleResult, membersResult] = await Promise.all([
    admin.from('households').select('id,name,email,phone,created_at').in('id', [link.source_household_id, link.target_household_id]),
    admin.from('people').select('id,household_id,role,first_name,last_name,birthdate').in('household_id', [link.source_household_id, link.target_household_id]),
    admin.from('household_members').select('household_id,user_id,role,full_name,member_role').eq('household_id', link.target_household_id),
  ]);
  const families = checked(familiesResult) as Family[], people = checked(peopleResult) as Person[], members = checked(membersResult) as FamilyMember[];
  const source = families.find(row => row.id === link.source_household_id), target = families.find(row => row.id === link.target_household_id);
  const guardians = people.filter(row => row.household_id === link.source_household_id && row.role === 'adult');
  if (!source || !target || guardians.length !== 1) return;
  const sourceChildren = people.filter(row => row.household_id === source.id && row.role === 'child');
  if (sourceChildren.length !== signedChildren.length || signedChildren.some(child => !child.id || !sourceChildren.some(person => person.id === child.id
    && identityName(person.first_name) === identityName(child.first_name) && identityName(person.last_name) === identityName(child.last_name)
    && person.birthdate === child.birthdate))) return;
  const targetPeople = people.filter(row => row.household_id === target.id);
  const ids = matchWalkInFamily({ ...guardians[0], last_name: guardians[0].last_name ?? '', phone: '', children: signedChildren }, source, target, targetPeople, members);
  if (!ids || ids.some((id, index) => link.person_ids![signedChildren[index].id!] !== id)) return;
  for (let index = 0; index < ids.length; index++) {
    const child = signedChildren[index], person = targetPeople.find(row => row.id === ids[index])!;
    if (person.birthdate || !child.birthdate) continue;
    checked(await admin.from('people').update({ birthdate: child.birthdate }).eq('id', person.id).eq('household_id', target.id).is('birthdate', null));
  }
}

/** Idempotent reconciliation. Source people and signed snapshots stay intact.
 * Each waiver's household and covered IDs change in one database statement. The directory
 * alias is committed last, so an interrupted attempt stays visible and can safely retry.
 */
export async function reconcileGuestWaiverFamily(admin: SupabaseClient, waiverId: string, apply = true, reviewVisits = false, staffUserId?: string, expectedTargetId?: string) {
  if (apply && reviewVisits) throw new Error('Visited families require a separate, reviewed history migration.');
  const waiver = checked(await admin.from('waivers').select('id,household_id,source,signed_by_user_id,agreement_snapshot,covered_person_ids,email,phone').eq('id', waiverId).maybeSingle());
  if (!waiver || waiver.source !== 'guest_website' || waiver.signed_by_user_id || waiver.agreement_snapshot?.email_verified !== false) return { status: 'ineligible' };
  if (expectedTargetId && waiver.household_id !== expectedTargetId && waiver.agreement_snapshot?.family_reconciliation) return { status: 'review' };
  const savedLink = waiver.agreement_snapshot?.family_reconciliation;
  if (savedLink?.source_household_id && savedLink?.target_household_id === waiver.household_id) {
    // Finish an interrupted link before looking for a new match. The immutable
    // signed child snapshot and original covered IDs remain in the saved audit.
    if (apply) {
      await completeWalkInBirthdays(admin, savedLink, waiver.agreement_snapshot?.children);
      checked(await admin.from('party_guest_waivers').update({ household_id: waiver.household_id }).eq('waiver_id', waiver.id).eq('household_id', savedLink.source_household_id));
      const remaining = checked(await admin.from('waivers').select('id').eq('household_id', savedLink.source_household_id).limit(1));
      if (!remaining.length) checked(await admin.from('staff_family_search_aliases').upsert({ alias_household_id: savedLink.source_household_id,
        canonical_household_id: waiver.household_id, reason: 'Guest waiver identity reconciled; original signed evidence retained.' }, { onConflict: 'alias_household_id', ignoreDuplicates: true }));
    }
    return { status: 'linked', source_id: savedLink.source_household_id, household_id: waiver.household_id };
  }
  const sourceId = waiver.household_id as string;
  const aliases = await getStaffFamilySearchAliases(admin);
  if (aliases.has(sourceId)) return { status: 'linked', household_id: aliases.get(sourceId) };
  const source = checked(await admin.from('households').select('id,email,phone,created_at').eq('id', sourceId).single()) as Family;
  const sourcePeople = checked(await admin.from('people').select('id,household_id,role,first_name,last_name,birthdate').eq('household_id', sourceId).limit(101)) as Person[];
  const adults = sourcePeople.filter(person => person.role === 'adult');
  const children = sourcePeople.filter(person => person.role === 'child');
  if (sourcePeople.length > 100 || adults.length !== 1 || !children.length) return { status: 'review' };
  // A guest-only source can be folded into an account; established accounts never move.
  const dependencies = await Promise.all([
    ...['household_members', 'memberships', 'party_bookings', 'open_play_reservations', 'class_series_sales', 'founding_memberships', 'guest_waiver_identities']
      .map(table => admin.from(table).select('household_id').eq('household_id', sourceId).limit(1)),
    ...(reviewVisits ? [] : [admin.from('checkins').select('person_id').in('person_id', sourcePeople.map(person => person.id)).limit(1)]),
    admin.from('class_registrations').select('person_id').in('person_id', sourcePeople.map(person => person.id)).limit(1),
  ]);
  if (dependencies.some(result => { if (result.error) throw new Error('Unable to review existing family history.'); return (result.data ?? []).length > 0; })) return { status: 'ineligible' };
  const sourceWaivers = checked(await admin.from('waivers').select('id,source,signed_by_user_id,covered_person_ids,agreement_snapshot,household_id').eq('household_id', sourceId).limit(101));
  if (sourceWaivers.length > 100 || sourceWaivers.some(row => row.source !== 'guest_website' || row.signed_by_user_id
    || row.agreement_snapshot?.email_verified !== false || !(row.covered_person_ids?.length)
    || row.covered_person_ids.some((id: string) => !children.some(child => child.id === id)))) return { status: 'review' };
  const adultRows: Person[] = [];
  // PostgREST caps responses at 1,000 even when a higher limit is requested.
  for (let offset = 0; ; offset += 500) {
    const page = checked(await admin.from('people').select('id,household_id,role,first_name,last_name,birthdate')
      .eq('role', 'adult').order('id').range(offset, offset + 499)) as Person[];
    adultRows.push(...page);
    if (page.length < 500) break;
  }
  const candidateIds = [...new Set(adultRows.filter(person => person.household_id !== sourceId && !aliases.has(person.household_id)
    && identityName(person.first_name) === identityName(adults[0].first_name)
    && (!identityName(person.last_name) || identityName(person.last_name) === identityName(adults[0].last_name))).map(person => person.household_id))];
  if (!candidateIds.length || candidateIds.length > 30) return { status: 'review' };
  const [families, people, members] = await Promise.all([
    admin.from('households').select('id,name,email,phone,created_at').in('id', candidateIds),
    admin.from('people').select('id,household_id,role,first_name,last_name,birthdate').in('household_id', candidateIds).limit(1001),
    admin.from('household_members').select('household_id,user_id,role,full_name,member_role').in('household_id', candidateIds).limit(101),
  ]);
  const familyRows = checked(families) as Family[], personRows = checked(people) as Person[], memberRows = checked(members);
  if (personRows.length > 1000 || memberRows.length > 100) return { status: 'review' };
  const users = new Map<string, string>(), phones = new Map<string, string>();
  for (const userId of new Set<string>(memberRows.filter(row => row.user_id && ['primary_caregiver', 'caregiver', 'owner', 'admin'].includes(row.role)).map(row => row.user_id))) {
    const result = await admin.auth.admin.getUserById(userId);
    if (result.error) throw new Error('Unable to verify existing family contact.');
    if (result.data.user?.email_confirmed_at && result.data.user.email) users.set(userId, result.data.user.email);
    if (result.data.user?.phone_confirmed_at && result.data.user.phone) phones.set(userId, result.data.user.phone);
  }
  const profile = { ...adults[0], last_name: adults[0].last_name ?? '', phone: waiver.phone || source.phone || '', children };
  const matches = familyRows.flatMap(family => {
    // Prefer an established account. Two guest-only submissions choose the oldest root.
    const familyMembers = memberRows.filter(member => member.household_id === family.id);
    const familyPeople = personRows.filter(person => person.household_id === family.id);
    const hasAccount = familyMembers.some(member => !!member.user_id);
    const walkInIds = matchWalkInFamily(profile, source, family, familyPeople, familyMembers);
    if (!walkInIds && !hasAccount && (family.created_at > source.created_at || (family.created_at === source.created_at && family.id > sourceId))) return [];
    const verifiedEmails = familyMembers.map(member => users.get(member.user_id) || '').filter(Boolean);
    const verifiedPhones = familyMembers.map(member => phones.get(member.user_id) || '').filter(Boolean);
    const targetIds = matchGuestFamily(profile, waiver.email || source.email || '', family, familyPeople, verifiedEmails, verifiedPhones) || walkInIds
      || (reviewVisits && hasAccount ? matchPaidGuestFamily(profile, waiver.email || source.email || '', family, familyPeople, verifiedEmails) : null);
    return targetIds ? [{ family, targetIds, hasAccount, walkIn: !!walkInIds }] : [];
  });
  const established = matches.filter(match => match.hasAccount);
  const candidates = established.length ? established : matches;
  if (candidates.length !== 1) return { status: 'review' };
  const target = candidates[0];
  if (expectedTargetId && target.family.id !== expectedTargetId) return { status: 'review' };
  const idMap = new Map(children.map((child, index) => [child.id, target.targetIds[index]]));
  if (!apply) return { status: 'match', source_id: sourceId, household_id: target.family.id, waiver_ids: sourceWaivers.map(row => row.id), person_ids: Object.fromEntries(idMap) };
  for (const row of sourceWaivers) {
    const link = { source_household_id: sourceId, target_household_id: target.family.id,
      original_covered_person_ids: row.covered_person_ids, person_ids: Object.fromEntries(idMap), linked_at: new Date().toISOString(),
      match_basis: target.walkIn ? 'same_day_staff_walkin' : 'guardian_contact_children',
      ...(staffUserId ? { staff_confirmed_by: staffUserId, staff_confirmed_at: new Date().toISOString() } : {}) };
    checked(await admin.from('waivers').update({ household_id: target.family.id, covered_person_ids: row.covered_person_ids.map((id: string) => idMap.get(id)!),
      agreement_snapshot: { ...row.agreement_snapshot, family_reconciliation: link } })
      .eq('id', row.id).eq('household_id', sourceId));
    await completeWalkInBirthdays(admin, link, row.agreement_snapshot?.children);
    checked(await admin.from('party_guest_waivers').update({ household_id: target.family.id }).eq('waiver_id', row.id).eq('household_id', sourceId));
  }
  // No account access changes. Only blank anonymous walk-in birthdays are completed.
  checked(await admin.from('staff_family_search_aliases').upsert({ alias_household_id: sourceId, canonical_household_id: target.family.id,
    reason: target.walkIn ? 'Same-day staff walk-in and guest waiver matched by guardian, family surname and all children; original signed evidence retained.'
      : 'Guest waiver reconciled: guardian name, contact and child identity matched; original records and signed evidence retained.' }, { onConflict: 'alias_household_id', ignoreDuplicates: true }));
  return { status: 'linked', source_id: sourceId, household_id: target.family.id, waiver_ids: sourceWaivers.map(row => row.id) };
}

/** Covers the reverse order: a guest signs just before staff saves New family. */
export async function reconcileWalkInRegistration(admin: SupabaseClient, householdId: string) {
  const family = checked(await admin.from('households').select('id,created_at').eq('id', householdId).single());
  const people = checked(await admin.from('people').select('first_name,role').eq('household_id', householdId));
  const names = people.filter(person => person.role === 'adult').map(person => identityName(person.first_name));
  const since = new Date(Date.parse(family.created_at) - 86400000).toISOString();
  const waivers = checked(await admin.from('waivers').select('id,household_id').eq('source', 'guest_website').gte('signed_at', since).limit(101));
  if (!waivers.length || waivers.length > 100) return;
  // parent_name is the independently typed legal signature (e.g. "R. Hodges"),
  // so filter by the actual guardian identity, just like receipt reconciliation.
  const guardians = checked(await admin.from('people').select('household_id,first_name').eq('role', 'adult')
    .in('household_id', [...new Set(waivers.map(waiver => waiver.household_id))]).limit(1001));
  if (guardians.length > 1000) return;
  for (const waiver of waivers) {
    if (!guardians.some(guardian => guardian.household_id === waiver.household_id && names.includes(identityName(guardian.first_name)))) continue;
    const plan = await reconcileGuestWaiverFamily(admin, waiver.id, false);
    if (plan.status === 'match' && plan.household_id === householdId) await reconcileGuestWaiverFamily(admin, waiver.id);
  }
}
