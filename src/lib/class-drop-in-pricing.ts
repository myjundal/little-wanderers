/** The original $150 Jamie rows and paid invoices remain full-series records.
 * New date checkouts use the owner-selected drop-in price for one session. */
export const JAMIE_ART_TITLE = 'Little Hands, Big Canvases';
export const JAMIE_ART_DROP_IN_CENTS = 3000;
export function classDropInPrice(row: { title: string; price_cents: number }) {
  return row.title === JAMIE_ART_TITLE ? JAMIE_ART_DROP_IN_CENTS : row.price_cents;
}
