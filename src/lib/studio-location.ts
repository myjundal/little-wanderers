export const STUDIO_LOCATION = 'Bishop’s Corner, West Hartford, CT';
export const STUDIO_DIRECTIONS = 'We’re at the back of the plaza. Continue past Target to find us between The Paper Store and Float Forty One (Float41).';
export const STUDIO_DIRECTIONS_URL = 'https://www.thelittlewanderers.com/visit-us';

/** Shared arrival directions for reservation confirmations and reminders. */
export function renderStudioLocationEmail() {
  return `<div style="margin:20px 0;padding:16px;border:1px solid #eadff3;border-radius:12px;background:#faf7ff;">
    <h2 style="margin:0 0 8px;font-size:17px;color:#4f3f82;">How to find us</h2>
    <p style="margin:0 0 6px;"><strong>${STUDIO_LOCATION}</strong></p>
    <p style="margin:0 0 10px;">${STUDIO_DIRECTIONS}</p>
    <a href="${STUDIO_DIRECTIONS_URL}" style="color:#5f3da4;font-weight:700;">Directions &amp; parking</a>
  </div>`;
}
