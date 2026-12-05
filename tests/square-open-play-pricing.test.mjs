import test from 'node:test';
import assert from 'node:assert/strict';
import { loadSquareModules } from './helpers/admission-pos-harness.mjs';

function harness() {
  const item = { type: 'ITEM', id: 'admission', version: 123, present_at_all_locations: true, item_data: {
    name: 'Open Play Infant Admission', tax_ids: ['tax'], image_ids: ['image'], modifier_list_info: [{ modifier_list_id: 'modifier' }],
    variations: [{ type: 'ITEM_VARIATION', id: 'variation', version: 120, item_variation_data: {
      item_id: 'admission', name: 'Regular', sku: 'keep-sku', pricing_type: 'FIXED_PRICING', price_money: { amount: 1000, currency: 'USD' },
      location_overrides: [{ location_id: 'test-location', price_money: { amount: 1600, currency: 'USD' }, track_inventory: false }],
    } }],
  } };
  const writes = [];
  const flow = loadSquareModules({ fetch: async (url, options = {}) => {
    if (new URL(url).pathname === '/v2/catalog/list') return Response.json({ objects: [item] });
    assert.equal(new URL(url).pathname, '/v2/catalog/object');
    assert.equal(options.method, 'POST');
    const body = JSON.parse(options.body); writes.push(body);
    return Response.json({ catalog_object: { ...body.object, version: 124 } });
  } }).load('src/lib/square-open-play-pricing.ts');
  return { flow, item, writes };
}

test('catalog preview lists existing prices without writes; sync preserves IDs, versions, taxes, options and overrides', async () => {
  const h = harness();
  const preview = await h.flow.previewOpenPlayCatalog();
  assert.equal(preview.items[0].variations[0].price.amount, 1000);
  assert.equal(h.writes.length, 0);
  const result = await h.flow.syncOpenPlayCatalog([{ id: 'admission', version: 123, tier: 'free' }]);
  assert.equal(result.charges_executed, false);
  const body = h.writes[0], data = body.object.item_data, variation = data.variations[0];
  assert.equal(body.object.id, 'admission'); assert.equal(body.object.version, 123);
  assert.equal(variation.id, 'variation'); assert.equal(variation.version, 120);
  assert.deepEqual(data.tax_ids, ['tax']); assert.deepEqual(data.modifier_list_info, h.item.item_data.modifier_list_info);
  assert.equal(variation.item_variation_data.sku, 'keep-sku');
  assert.equal(variation.item_variation_data.price_money.amount, 0);
  assert.equal(variation.item_variation_data.location_overrides[0].price_money.amount, 0);
  assert.equal(variation.item_variation_data.location_overrides[0].track_inventory, false);
  assert.match(data.name, /0–6 months.*Free/);
  assert.match(data.description, /with or without a sibling/);
  assert.equal(body.idempotency_key.length, 64);
});

test('every plan is checked before writing; stale versions, other products, multiple variations and arbitrary tiers are rejected', async () => {
  for (const change of [h => { h.item.version = 124; }, h => { h.item.item_data.name = 'Monthly membership'; }, h => { h.item.item_data.name = 'Open Play 10 pass'; }, h => { h.item.item_data.variations.push(h.item.item_data.variations[0]); }]) {
    const h = harness(); change(h);
    await assert.rejects(h.flow.syncOpenPlayCatalog([{ id: 'admission', version: 123, tier: 'free' }]));
    assert.equal(h.writes.length, 0);
  }
  const h = harness();
  for (const updates of [[], [{ id: 'admission', version: 123, tier: 'arbitrary' }], [{ id: 'admission', version: 123, tier: 'free' }, { id: 'missing', version: 123, tier: 'infant' }]]) {
    await assert.rejects(h.flow.syncOpenPlayCatalog(updates)); assert.equal(h.writes.length, 0);
  }
});

test('catalog access requires the personal owner and same origin, with no provider access before authorization', async () => {
  for (const allowed of [false, true]) {
    let reads = 0, writes = 0;
    const route = loadSquareModules({ mocks: {
      '@/lib/revenue-access': { requireRevenueContext: async () => allowed ? { ok: true } : { ok: false, response: Response.json({ ok: false }, { status: 403 }) } },
      '@/lib/square-open-play-pricing': { previewOpenPlayCatalog: async () => { reads++; return {}; }, syncOpenPlayCatalog: async () => { writes++; return {}; } },
    } }).load('src/app/api/admin/open-play-pricing/route.ts');
    assert.equal((await route.GET()).status, allowed ? 200 : 403);
    assert.equal(reads, allowed ? 1 : 0);
    const req = origin => new Request('https://example.test/api/admin/open-play-pricing', { method: 'POST', headers: { origin }, body: JSON.stringify({ confirmation: 'SYNC OPEN PLAY PRICING', updates: [] }) });
    assert.equal((await route.POST(req('https://other.test'))).status, 403);
    assert.equal(writes, 0);
    assert.equal((await route.POST(req('https://example.test'))).status, allowed ? 200 : 403);
    assert.equal(writes, allowed ? 1 : 0);
  }
});

test('free admission creation is explicit, fixed at zero, and uses one stable idempotency key', async () => {
  const writes = [];
  let existing = false;
  const flow = loadSquareModules({ fetch: async (url, options = {}) => {
    if (new URL(url).pathname === '/v2/catalog/list') return Response.json({ objects: existing ? [{ type: 'ITEM', id: 'saved-free', item_data: { name: 'Open Play · 0–6 months · Free' } }] : [] });
    const body = JSON.parse(options.body); writes.push(body);
    return Response.json({ catalog_object: { ...body.object, id: 'saved-free', version: 124 } });
  } }).load('src/lib/square-open-play-pricing.ts');
  await assert.rejects(flow.syncOpenPlayCatalog([]));
  const result = await flow.syncOpenPlayCatalog([], true);
  assert.equal(result.updated[0].id, 'saved-free');
  assert.equal(writes[0].object.item_data.variations[0].item_variation_data.price_money.amount, 0);
  await flow.syncOpenPlayCatalog([], true);
  assert.equal(writes[0].idempotency_key, writes[1].idempotency_key);
  existing = true;
  assert.equal((await flow.syncOpenPlayCatalog([], true)).updated.length, 0);
  assert.equal(writes.length, 2);
});

test('membership age descriptions can be aligned only when the existing monthly price is unchanged', async () => {
  const h = harness();
  h.item.item_data.name = 'Monthly Membership - Additional Child';
  h.item.item_data.variations[0].item_variation_data.price_money.amount = 2000;
  h.item.item_data.variations[0].item_variation_data.location_overrides[0].price_money.amount = 2000;
  await h.flow.syncOpenPlayCatalog([{ id: 'admission', version: 123, tier: 'membership_sibling' }]);
  assert.equal(h.writes[0].object.item_data.variations[0].item_variation_data.price_money.amount, 2000);
  assert.match(h.writes[0].object.item_data.description, /age 7 months and older/);
  assert.equal(h.writes[0].object.item_data.name, h.item.item_data.name);
  h.item.item_data.variations[0].item_variation_data.price_money.amount = 1000;
  await assert.rejects(h.flow.syncOpenPlayCatalog([{ id: 'admission', version: 123, tier: 'membership_sibling' }]), /unchanged/);
  assert.equal(h.writes.length, 1);
});
