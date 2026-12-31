import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadSquareModules } from './helpers/admission-pos-harness.mjs';

function fixture(count = 1205) {
  const users = Array.from({ length: count }, (_, i) => ({ id: `u${i}`, email: `member${i}@example.com` }));
  const tables = { roles: [], user_roles: [], contacts: [], contact_tags: [], email_sends: [], households: [], household_members: [] };
  const reads = [];
  let failure;
  const admin = {
    auth: { admin: { async listUsers({ page, perPage }) {
      reads.push(['users', page]);
      return failure === 'users' ? { error: { message: 'users unavailable' } }
        : { data: { users: users.slice((page - 1) * perPage, page * perPage) }, error: null };
    } } },
    from(table) {
      const predicates = [], sorts = [];
      let from = 0, to = 999, upserts, options;
      const q = {
        select() { return q; },
        order(key, { ascending = true } = {}) { sorts.push([key, ascending]); return q; },
        range(start, end) { from = start; to = end; return q; },
        eq(key, value) { predicates.push(row => row[key] === value); return q; },
        is(key, value) { predicates.push(row => (row[key] ?? null) === value); return q; },
        not(key, operator, value) { assert.equal(operator, 'is'); predicates.push(row => (row[key] ?? null) !== value); return q; },
        in(key, values) { predicates.push(row => values.includes(row[key])); return q; },
        upsert(rows, opts) { upserts = Array.isArray(rows) ? rows : [rows]; options = opts; return q; },
        async then(resolve) {
          if (failure === table) return resolve({ data: null, error: { message: `${table} unavailable` } });
          if (upserts) {
            for (const row of upserts) {
              const existing = tables[table].find(other => options.onConflict.split(',').every(key => other[key] === row[key]));
              if (existing) { if (!options.ignoreDuplicates) Object.assign(existing, row); }
              else tables[table].push({ id: `c${tables[table].length}`, created_at: '2026-01-01',
                unsubscribe_token: 'token', unsubscribed_at: null, bounced_at: null, complained_at: null, ...row });
            }
            return resolve({ data: null, error: null });
          }
          reads.push([table, from]);
          const rows = tables[table].filter(row => predicates.every(predicate => predicate(row)))
            .sort((a, b) => {
              for (const [key, ascending] of sorts) {
                const comparison = String(a[key]).localeCompare(String(b[key]));
                if (comparison) return ascending ? comparison : -comparison;
              }
              return 0;
            });
          resolve({ data: rows.slice(from, to + 1), error: null });
        },
      };
      return q;
    },
  };
  const modules = loadSquareModules({ mocks: { '@/lib/authz': {
    requireStaffContext: async () => ({ ok: true, admin }),
    requireOwnerContext: async () => ({ ok: true, admin }),
  } } });
  return { users, tables, reads, admin, campaigns: modules.load('src/lib/email-campaigns.ts'),
    route: modules.load('src/app/api/admin/contact-tags/route.ts'), fail(table) { failure = table; } };
}

test('all registered accounts sync beyond the first page, without requiring a paid membership', async () => {
  const f = fixture();
  const summary = await f.campaigns.syncMemberContacts(f.admin);
  assert.equal(summary.member_count, 1205);
  assert.equal(summary.contact_count, 1205);
  assert.equal(f.tables.contact_tags.length, 1205);
  assert.ok(f.reads.some(([table, page]) => table === 'users' && page === 3));
  await f.campaigns.syncMemberContacts(f.admin);
  assert.equal(f.tables.contacts.length, 1205);
  assert.equal(f.tables.contact_tags.length, 1205);
});

test('phone accounts use household email; anonymous and guest-only households are excluded', async () => {
  const f = fixture(1);
  f.users[0].email = null;
  f.users.push({ id: 'anonymous', is_anonymous: true, email: 'anonymous@example.com' });
  f.tables.households.push({ id: 'registered', email: 'phone@example.com' }, { id: 'guest', email: 'guest@example.com' });
  f.tables.household_members.push({ id: 'hm', user_id: 'u0', household_id: 'registered' });
  await f.campaigns.syncMemberContacts(f.admin);
  assert.deepEqual(f.tables.contacts.map(row => row.email), ['phone@example.com']);
});

test('normalization deduplicates overlaps and preserves unsubscribe tokens and suppression status', async () => {
  const f = fixture(1);
  f.users[0].email = 'Test.Member+signup@gmail.com';
  f.users.push({ id: 'u1', email: 'testmember@googlemail.com' }, { id: 'u2', email: 'invalid' });
  const existing = { id: 'existing', email: 'testmember@gmail.com', normalized_email: 'testmember@gmail.com',
    source: 'waitlist', unsubscribe_token: 'keep-token', unsubscribed_at: '2026-01-01', bounced_at: null, complained_at: null };
  f.tables.contacts.push(existing);
  f.tables.contact_tags.push({ contact_id: existing.id, tag: 'waitlist' });
  await f.campaigns.syncMemberContacts(f.admin);
  assert.equal(f.tables.contacts.length, 1);
  assert.equal(existing.source, 'waitlist');
  assert.equal(existing.unsubscribe_token, 'keep-token');
  assert.equal(existing.unsubscribed_at, '2026-01-01');
  assert.equal(f.tables.contact_tags.length, 2);
  const recipients = await f.campaigns.getCampaignRecipients(f.admin, 'campaign', { tags: ['registered_member', 'waitlist'] });
  assert.ok(!recipients.some(row => row.id === existing.id));
});

test('member preview includes every page once and honors suppression and prior sends across all pages', async () => {
  const f = fixture();
  await f.campaigns.syncMemberContacts(f.admin);
  const contacts = f.tables.contacts;
  f.tables.contact_tags.push(...contacts.map(row => ({ contact_id: row.id, tag: 'waitlist' })));
  for (const [i, field] of ['unsubscribed_at', 'bounced_at', 'complained_at'].entries()) contacts[i][field] = '2026-01-01';
  f.tables.email_sends.push(...contacts.slice(3, 1103).map((row, i) => ({ id: `s${String(i).padStart(4, '0')}`,
    campaign_id: 'campaign', send_type: 'campaign', contact_id: row.id, status: i % 2 ? 'sent' : 'queued' })));
  const recipients = await f.campaigns.getCampaignRecipients(f.admin, 'campaign', { tags: ['registered_member', 'waitlist'] });
  assert.equal(recipients.length, 102);
  assert.equal(new Set(recipients.map(row => row.email)).size, recipients.length);
  assert.ok(recipients.some(row => row.email === 'member1204@example.com'));
  assert.ok(f.reads.some(([table, offset]) => table === 'email_sends' && offset === 1000));
  const all = await f.campaigns.getCampaignRecipients(f.admin, 'campaign', { includeAlreadySent: true });
  assert.equal(all.length, 1202);
  assert.ok(f.reads.some(([table, offset]) => table === 'contacts' && offset === 1000));
});

test('opening audience options syncs members and counts all contact/tag pages', async () => {
  const f = fixture();
  const response = await f.route.GET();
  assert.equal(response.status, 200);
  const summary = await response.json();
  assert.equal(summary.total_count, 1205);
  assert.equal(summary.tags.find(row => row.tag === 'registered_member').count, 1205);
  assert.ok(f.reads.some(([table, offset]) => table === 'contact_tags' && offset === 1000));
});

test('staff, owner, admin and additional instructor roles are excluded from every audience and count', async () => {
  const f = fixture(8);
  // Existing tags must stop qualifying immediately when an account gains an internal role.
  await f.campaigns.syncMemberContacts(f.admin);
  f.tables.contact_tags.push(...f.tables.contacts.map(row => ({ contact_id: row.id, tag: 'waitlist' })));
  f.tables.roles.push({ id: 'u0', role: 'staff' }, { id: 'u1', role: 'owner' }, { id: 'u2', role: 'admin' }, { id: 'u3', role: 'user' });
  f.tables.user_roles.push({ user_id: 'u3', role: 'instructor' });
  f.tables.households.push({ id: 'staff-family', email: 'Staff.Alias+family@gmail.com' });
  f.tables.household_members.push({ id: 'staff-member', user_id: 'u0', household_id: 'staff-family' });
  f.tables.contacts.push({ id: 'staff-alias', email: 'staffalias@googlemail.com', normalized_email: 'staffalias@gmail.com' });
  f.tables.contact_tags.push({ contact_id: 'staff-alias', tag: 'waitlist' });

  for (const tags of [[], ['registered_member'], ['waitlist'], ['registered_member', 'waitlist']]) {
    const recipients = await f.campaigns.getCampaignRecipients(f.admin, 'campaign', { tags });
    assert.equal(recipients.length, 4);
    assert.deepEqual(new Set(Array.from(recipients, row => row.email)), new Set([
      'member4@example.com', 'member5@example.com', 'member6@example.com', 'member7@example.com',
    ]));
  }
  const response = await f.route.GET();
  const summary = await response.json();
  assert.equal(summary.total_count, 4);
  assert.equal(summary.tags.find(row => row.tag === 'registered_member').count, 4);
  assert.equal(summary.tags.find(row => row.tag === 'waitlist').count, 4);
});

test('owner addresses stay out of every campaign audience without disabling explicit test sends', async () => {
  const f = fixture(1);
  const ownerEmails = ['myjundal11@gmail.com', 'sojung.kim0917+copy@gmail.com', 'hello@thelittlewanderers.com'];
  f.tables.contacts.push(...ownerEmails.map((email, i) => ({ id: `owner-${i}`, email,
    normalized_email: f.campaigns.normalizeContactEmail(email), created_at: '2026-01-01', unsubscribe_token: 'token' })));
  f.tables.contact_tags.push(...ownerEmails.map((email, i) => ({ contact_id: `owner-${i}`, tag: 'waitlist' })));
  for (const tags of [[], ['registered_member'], ['waitlist']]) {
    const recipients = await f.campaigns.getCampaignRecipients(f.admin, 'campaign', { tags, includeAlreadySent: true });
    assert.ok(recipients.every(row => !row.id.startsWith('owner-')));
    assert.ok(recipients.every(row => row.email !== 'hello@thelittlewanderers.com'));
  }
  assert.equal(f.campaigns.validateEmail('myjundal11@gmail.com'), 'myjundal11@gmail.com');
});

test('internal-role pages past the database cap are still honored', async () => {
  const f = fixture(1);
  f.tables.roles.push(...Array.from({ length: 501 }, (_, i) => ({ id: `a${String(i).padStart(4, '0')}`, role: 'user' })), { id: 'u0', role: 'staff' });
  assert.equal((await f.campaigns.syncMemberContacts(f.admin)).contact_count, 0);
  assert.ok(f.reads.some(([table, offset]) => table === 'roles' && offset === 500));
});

test('source failures return errors instead of a partial member audience', async () => {
  for (const table of ['users', 'roles', 'user_roles', 'households', 'household_members', 'contacts', 'contact_tags']) {
    const f = fixture(1); f.fail(table);
    assert.equal((await f.route.GET()).status, 500);
    await assert.rejects(f.campaigns.getCampaignRecipients(f.admin, 'campaign', { tags: ['registered_member'] }));
  }
});

test('recovery preview includes queued contacts while continuing to exclude sent contacts', async () => {
  const f = fixture(1); await f.campaigns.syncMemberContacts(f.admin);
  f.tables.email_sends.push({ id: 's', campaign_id: 'campaign', contact_id: f.tables.contacts[0].id, send_type: 'campaign', status: 'queued' });
  assert.equal((await f.campaigns.getCampaignRecipients(f.admin, 'campaign')).length, 0);
  assert.equal((await f.campaigns.getCampaignRecipients(f.admin, 'campaign', { includeQueued: true })).length, 1);
  f.tables.email_sends[0].status = 'sent';
  assert.equal((await f.campaigns.getCampaignRecipients(f.admin, 'campaign', { includeQueued: true })).length, 0);
});
