import { createHash } from 'node:crypto';
import { AGE_PRICING_UPDATE, OPEN_PLAY_PRICING } from '@/lib/open-play-age-pricing';
import { squareConfig, squareRequest } from '@/lib/square-client';

type Variation = {
  type: string; id: string; version?: number;
  item_variation_data?: {
    name?: string; item_id?: string; pricing_type?: string;
    price_money?: { amount: number; currency: string };
    location_overrides?: Array<{ location_id?: string; pricing_type?: string; price_money?: { amount: number; currency: string } }>;
  };
};
type Item = {
  type: string; id: string; version?: number; is_deleted?: boolean;
  item_data?: { name?: string; buyer_facing_name?: string; description?: string; description_html?: string; description_plaintext?: string; variations?: Variation[] };
};
const tiers = {
  free: { name: `Open Play · ${OPEN_PLAY_PRICING.freeLabel} · Free`, amount: 0 },
  infant: { name: `Open Play · ${OPEN_PLAY_PRICING.infantLabel}`, amount: OPEN_PLAY_PRICING.infantCents },
  standard: { name: `Open Play · ${OPEN_PLAY_PRICING.standardLabel} · First child`, amount: OPEN_PLAY_PRICING.standardCents },
  sibling: { name: `Open Play · Additional child · ${OPEN_PLAY_PRICING.additionalLabel}`, amount: OPEN_PLAY_PRICING.additionalCents },
  membership_first: { name: 'Monthly Membership - 1st Child', amount: 6000 },
  membership_sibling: { name: 'Monthly Membership - Additional Child', amount: 2000 },
};
export type PricingTier = keyof typeof tiers;
export type CatalogPricingUpdate = { id: string; version: number; tier: PricingTier };
const description = `Open Play: ${OPEN_PLAY_PRICING.freeLabel} free, with or without a sibling; ${OPEN_PLAY_PRICING.infantLabel} $10; ${OPEN_PLAY_PRICING.standardLabel} $16 for the first child; each additional child ${OPEN_PLAY_PRICING.additionalLabel} $10. Up to 2 accompanying adults included per family; $5 per additional adult. Prices use age on the visit date.`;

export async function readOpenPlayCatalog() {
  const items: Item[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 20; page++) {
    const query = new URLSearchParams({ types: 'ITEM' });
    if (cursor) query.set('cursor', cursor);
    const result = await squareRequest<{ objects?: Item[]; cursor?: string }>(`/v2/catalog/list?${query}`);
    items.push(...(result.objects ?? []).filter(item => !item.is_deleted));
    cursor = result.cursor;
    if (!cursor) return items;
  }
  throw new Error('Catalog is too large to verify completely.');
}

export async function previewOpenPlayCatalog() {
  return {
    environment: squareConfig().environment, policy_version: AGE_PRICING_UPDATE, description,
    tiers,
    items: (await readOpenPlayCatalog()).map(item => ({
      id: item.id, version: item.version, name: item.item_data?.name,
      description: item.item_data?.description_plaintext ?? item.item_data?.description,
      variations: (item.item_data?.variations ?? []).map(variation => ({
        id: variation.id, name: variation.item_variation_data?.name,
        price: variation.item_variation_data?.price_money,
        location_overrides: variation.item_variation_data?.location_overrides,
      })),
    })),
  };
}

/** Only changes existing, single-variation admission items. Every untouched
 * field is retained because Square catalog updates replace the whole object. */
export async function syncOpenPlayCatalog(updates: CatalogPricingUpdate[], createFreeItem = false) {
  if (typeof createFreeItem !== 'boolean' || !Array.isArray(updates) || (!updates.length && !createFreeItem) || updates.length > 12
    || updates.some(update => !update || typeof update.id !== 'string' || !Number.isSafeInteger(update.version) || !Object.hasOwn(tiers, update.tier))
    || new Set(updates.map(update => update.id)).size !== updates.length) {
    throw new Error('Choose the existing admission items and their current versions.');
  }
  const items = await readOpenPlayCatalog();
  // Validate the entire plan before the first provider write.
  const objects = updates.map(update => {
    const item = items.find(item => item.id === update.id);
    const name = item?.item_data?.name ?? '';
    if (!item?.item_data || item.version !== update.version) throw new Error('Square catalog changed. Preview again before applying.');
    const tier = tiers[update.tier];
    const membership = update.tier === 'membership_first' || update.tier === 'membership_sibling';
    if ((membership ? name !== tier.name : !/open[ -]?play|admission/i.test(name) || /membership|class|party|adult|pass|pack/i.test(name))
      || item.item_data.variations?.length !== 1) throw new Error('Choose a single-variation child admission item.');
    const variation = item.item_data.variations[0];
    if (!variation.item_variation_data || variation.type !== 'ITEM_VARIATION') throw new Error('Admission variation needs review.');
    if (membership && (variation.item_variation_data.price_money?.currency !== 'USD' || variation.item_variation_data.price_money.amount !== tier.amount
      || variation.item_variation_data.location_overrides?.some(override => override.price_money && (override.price_money.currency !== 'USD' || override.price_money.amount !== tier.amount)))) {
      throw new Error('Membership prices are unchanged; review existing prices first.');
    }
    const itemDescription = membership
      ? `Monthly membership: $60/month for the first enrolled child, including baby-only families. Additional enrolled siblings age 7 months and older are $20/month each. Baby siblings ages 0–6 months are included at no additional charge with an enrolled sibling until their seven-month birthday. Up to 2 accompanying adults included per visit.`
      : description;
    return { ...item, item_data: {
      ...item.item_data, name: tier.name, ...(item.item_data.buyer_facing_name ? { buyer_facing_name: tier.name } : {}), description: itemDescription, description_html: `<p>${itemDescription}</p>`,
      variations: [{ ...variation, item_variation_data: {
        ...variation.item_variation_data, name: membership ? variation.item_variation_data.name : tier.name, pricing_type: 'FIXED_PRICING', price_money: { amount: tier.amount, currency: 'USD' },
        ...(variation.item_variation_data.location_overrides ? { location_overrides: variation.item_variation_data.location_overrides.map(override => ({
          ...override, pricing_type: 'FIXED_PRICING', price_money: { amount: tier.amount, currency: 'USD' },
        })) } : {}),
      } }],
    } };
  });
  if (createFreeItem && !items.some(item => item.item_data?.name === tiers.free.name)) {
    objects.push({ type: 'ITEM', id: '#lw-free-open-play-20261205', present_at_all_locations: true,
      item_data: { name: tiers.free.name, description, description_html: `<p>${description}</p>`, variations: [{
        type: 'ITEM_VARIATION', id: '#lw-free-open-play-variation-20261205', item_variation_data: {
          name: OPEN_PLAY_PRICING.freeLabel, pricing_type: 'FIXED_PRICING', price_money: { amount: 0, currency: 'USD' },
        },
      }] },
    } as typeof objects[number]);
  }
  const results = [];
  for (const object of objects) {
    const idempotency_key = createHash('sha256').update(`${squareConfig().environment}:${AGE_PRICING_UPDATE}:${JSON.stringify(object)}`).digest('hex');
    const result = await squareRequest<{ catalog_object: Item }>('/v2/catalog/object', 'POST', { idempotency_key, object });
    if (!result.catalog_object?.id || (!object.id.startsWith('#') && result.catalog_object.id !== object.id)) throw new Error('Square item update requires verification. Preview before retrying.');
    results.push({ id: result.catalog_object.id, version: result.catalog_object.version, name: object.item_data.name });
  }
  return { environment: squareConfig().environment, policy_version: AGE_PRICING_UPDATE, updated: results, charges_executed: false };
}
