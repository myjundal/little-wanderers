import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadSquareModules } from './helpers/admission-pos-harness.mjs';

function fixture(count = 2) {
  const campaign = { id: 'c', subject: 'Hello', body_html: '<p>Hello</p>', preview_text: '', test_sent_at: new Date().toISOString(), status: 'draft', updated_at: 'v0' };
  const recipients = Array.from({ length: count }, (_, i) => ({ id: `r${i}`, email: `r${i}@example.com`, unsubscribe_token: `token${i}` }));
  const tables = { email_campaigns: [campaign], email_sends: [], contacts: recipients.map(r => ({ ...r })) };
  const sent = [];
  let version = 0, failReceipt = false, providerFailure = false;
  let siteUrl = 'https://www.thelittlewanderers.com';
  const admin = { from(table) {
    let filters = [], action = 'read', patch, returning = false, single = false, start = 0, end = Infinity;
    const q = {
      select() { returning = true; return q; }, eq(k, v) { filters.push(r => r[k] === v); return q; },
      order() { return q; }, range(a, b) { start = a; end = b; return q; },
      update(value) { action = 'update'; patch = value; returning = false; return q; },
      insert(value) { action = 'insert'; patch = value; returning = false; return q; },
      maybeSingle() { single = true; return q; }, single() { single = true; return q; },
      async then(resolve) {
        let rows = tables[table].filter(r => filters.every(f => f(r))).slice(start, end + 1);
        if (action === 'insert') {
          if (tables[table].some(r => r.contact_id === patch.contact_id)) return resolve({ error: { message: 'duplicate key' } });
          rows = [{ id: `s${tables[table].length}`, ...structuredClone(patch) }]; tables[table].push(...rows);
        }
        if (action === 'update') {
          if (table === 'email_sends' && patch.status === 'sent' && failReceipt) { failReceipt = false; return resolve({ error: { message: 'receipt database interrupted' } }); }
          rows.forEach(r => Object.assign(r, structuredClone(patch), table === 'email_campaigns' ? { updated_at: `v${++version}` } : {}));
        }
        resolve({ error: null, data: returning ? structuredClone(single ? rows[0] ?? null : rows) : null });
      },
    }; return q;
  } };
  const lib = loadSquareModules({ env: { RESEND_FROM_EMAIL: 'hello@example.com' }, mocks: { '@/lib/email-campaigns': {
    getCampaignRecipients: async () => recipients,
    getSiteUrl: () => siteUrl, renderMarketingEmail: ({ campaign, unsubscribeUrl }) => `${campaign.body_html}<a href="${unsubscribeUrl}">Unsubscribe</a>`,
    sendResendEmail: async payload => { sent.push(structuredClone(payload)); return providerFailure ? { ok: false, error: 'rate limited' } : { ok: true, id: `provider/${payload.idempotencyKey}` }; },
  } } }).load('src/lib/campaign-delivery.ts');
  return { campaign, tables, sent, run: () => lib.deliverCampaignBatch(admin, 'c', 'owner', []), setSiteUrl(value) { siteUrl = value; }, failReceipt() { failReceipt = true; }, failProvider() { providerFailure = true; } };
}

test('bounded batches continue without resending earlier recipients', async () => {
  const f = fixture(26);
  const first = await f.run(); assert.equal(first.sent, 25); assert.equal(first.remaining, 1); assert.equal(f.campaign.status, 'draft');
  const second = await f.run(); assert.equal(second.sent, 1); assert.equal(second.complete, true); assert.equal(f.campaign.status, 'sent');
  assert.equal(new Set(f.sent.map(x => x.idempotencyKey)).size, 26);
  assert.equal((await f.run()).sent, 0);
});

test('active lease excludes another worker and stale sending status can recover', async () => {
  const f = fixture(1); f.campaign.status = 'sending'; f.campaign.updated_at = new Date().toISOString();
  assert.equal((await f.run()).busy, true); assert.equal(f.sent.length, 0);
  f.campaign.updated_at = new Date(Date.now() - 7 * 60_000).toISOString();
  assert.equal((await f.run()).sent, 1);
});

test('concurrent workers acquire the campaign atomically', async () => {
  const f = fixture(1); const results = await Promise.all([f.run(), f.run()]);
  assert.equal(results.filter(x => x.ok).length, 1); assert.equal(f.sent.length, 1);
});

test('interruption after provider acceptance replays the exact payload and key', async () => {
  const f = fixture(1); f.failReceipt();
  await assert.rejects(f.run(), /receipt database interrupted/);
  assert.equal(f.tables.email_sends[0].status, 'queued');
  assert.equal(f.campaign.status, 'draft');
  f.campaign.body_html = 'edited body';
  await f.run(); assert.deepEqual(f.sent[0], f.sent[1]);
});

test('fresh opt-outs are skipped and provider failures pause instead of retrying the whole audience', async () => {
  const f = fixture(2); f.tables.contacts[0].unsubscribed_at = new Date().toISOString(); f.failProvider();
  await assert.rejects(f.run(), /rate limited/); assert.equal(f.sent.length, 1); assert.equal(f.sent[0].to, 'r1@example.com');
  assert.equal(f.campaign.status, 'draft'); assert.equal(f.tables.email_sends[0].status, 'failed');
});

test('uncertain legacy sends and expired keys require reconciliation', async () => {
  for (const metadata of [{}, { delivery: { started_at: new Date(Date.now() - 24 * 3600_000).toISOString() } }]) {
    const f = fixture(1); f.tables.email_sends.push({ id: 's', campaign_id: 'c', send_type: 'campaign', contact_id: 'r0', status: 'queued', metadata });
    await assert.rejects(f.run(), /Verify|verify/); assert.equal(f.sent.length, 0); assert.equal(f.campaign.status, 'draft');
  }
});

test('provider retries preserve the saved sender, payload and idempotency header', async () => {
  const requests = [];
  const lib = loadSquareModules({ env: { RESEND_API_KEY: 'test-key', RESEND_FROM_EMAIL: 'new@example.com' }, fetch: async (_url, options) => {
    requests.push(options);
    return requests.length === 1 ? new Response(JSON.stringify({ message: 'temporary' }), { status: 500 })
      : new Response(JSON.stringify({ id: 'provider-id' }), { status: 200 });
  } }).load('src/lib/email-campaigns.ts');
  const result = await lib.sendResendEmail({ to: 'recipient@example.com', from: 'saved@example.com', subject: 'Saved', html: '<p>Saved</p>', idempotencyKey: 'campaign/c/r' });
  assert.equal(result.ok, true); assert.equal(result.id, 'provider-id'); assert.equal(requests.length, 2);
  assert.equal(requests[0].headers['Idempotency-Key'], 'campaign/c/r'); assert.equal(requests[1].body, requests[0].body);
  assert.equal(JSON.parse(requests[0].body).from, 'saved@example.com');
});


test('campaign preflight rejects local, preview and insecure unsubscribe origins before acquiring a lease', async () => {
  for (const url of ['http://localhost:3000', 'http://www.thelittlewanderers.com', 'https://preview.vercel.app', 'https://www.thelittlewanderers.com/unexpected']) {
    const f = fixture(1); f.setSiteUrl(url);
    await assert.rejects(f.run(), /verified production site URL/);
    assert.equal(f.sent.length, 0); assert.equal(f.tables.email_sends.length, 0); assert.equal(f.campaign.status, 'draft');
  }
});

test('queued payload with an incorrect unsubscribe link requires reconciliation without replaying it', async () => {
  const f = fixture(1);
  f.tables.email_sends.push({ id: 's', campaign_id: 'c', send_type: 'campaign', contact_id: 'r0', status: 'queued', metadata: { delivery: {
    started_at: new Date().toISOString(), html: '<a href="http://localhost:3000/unsubscribe?token=t">Unsubscribe</a>',
  } } });
  await assert.rejects(f.run(), /invalid unsubscribe URL/); assert.equal(f.sent.length, 0);
});
