import type { AdmissionChild } from '@/lib/infant-sibling-pricing';
export const AGE_PRICING_START = '2026-11-16';
export const AGE_PRICING_UPDATE = '2026-12-05';
export const OPEN_PLAY_PRICING = {
  freeLabel: '0–6 months',
  infantLabel: '7–11 months',
  standardLabel: '12 months and older',
  additionalLabel: '7 months and older',
  infantCents: 1000,
  standardCents: 1600,
  additionalCents: 1000,
} as const;
export function underMonths(birthdate: string | null | undefined, visitDate: string, months: number) {
  if (!birthdate || !/^\d{4}-\d{2}-\d{2}$/.test(birthdate) || !/^\d{4}-\d{2}-\d{2}$/.test(visitDate)) return false;
  const born = new Date(`${birthdate}T12:00:00Z`);
  if (!Number.isFinite(born.getTime()) || born.toISOString().slice(0, 10) !== birthdate || birthdate > visitDate) return false;
  const end = new Date(Date.UTC(born.getUTCFullYear(), born.getUTCMonth() + months, 1, 12));
  const last = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth() + 1, 0, 12)).getUTCDate();
  end.setUTCDate(Math.min(born.getUTCDate(), last));
  return visitDate < end.toISOString().slice(0, 10);
}
export function openPlayAgeAmount(children: AdmissionChild[], visitDate: string, covered = new Set<string>()) {
  const payable = [...new Map(children.map(child => [child.id, child])).values()]
    .filter(child => !covered.has(child.id) && !isFreeOpenPlayAge(child.birthdate, visitDate));
  if (!payable.length) return 0;
  return payable.length * OPEN_PLAY_PRICING.additionalCents
    + (payable.some(child => !isInfantOpenPlayAge(child.birthdate, visitDate)) ? OPEN_PLAY_PRICING.standardCents - OPEN_PLAY_PRICING.additionalCents : 0);
}

export function isFreeOpenPlayAge(birthdate: string | null | undefined, visitDate: string) {
  return underMonths(birthdate, visitDate, visitDate >= AGE_PRICING_UPDATE ? 7 : 6);
}

export function isInfantOpenPlayAge(birthdate: string | null | undefined, visitDate: string) {
  return underMonths(birthdate, visitDate, 12);
}
