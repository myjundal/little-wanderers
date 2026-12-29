import type { SupabaseClient } from '@supabase/supabase-js';
import { isFullJanuaryTheatreSeries, isJanuaryTheatreSession, JANUARY_THEATRE_SESSIONS } from '@/lib/january-theatre';
import { isFullJanuaryMusicSeries, isJanuaryMusicSession, JANUARY_MUSIC_SESSIONS } from '@/lib/january-music';
import { isFullJanuaryBalletSeries, isJanuaryBalletSession, JANUARY_BALLET_SESSIONS } from '@/lib/january-ballet';
import { isJanuarySpanishSession } from '@/lib/january-spanish';

export const BALLET_SIBLING_DISCOUNT_PERCENT = 20;
export const isBalletClass = (title: string) => /\bballet\b/i.test(title);
export type ClassDatePrice = { id: string; title: string; price_cents: number; start_time?: string };
export type ClassDateQuote = { policy: 'ballet-sibling-20-v1' | 'january-theatre-sibling-v1' | 'january-series-sibling-v1'; subtotal_cents: number; discount_cents: number; total_cents: number;
  lines: Array<{ class_id: string; price_cents: number; discount_cents: number; amount_cents: number }> };

export function quoteClassDates(classes: ClassDatePrice[], siblingClassIds: Set<string>, theatreSibling = false, musicSibling = false, balletSibling = false): ClassDateQuote {
  const theatreSeries = isFullJanuaryTheatreSeries(classes);
  const musicSeries = isFullJanuaryMusicSeries(classes);
  const balletSeries = isFullJanuaryBalletSeries(classes);
  const lines = classes.map(row => {
    if (!Number.isSafeInteger(row.price_cents) || row.price_cents <= 0) throw new Error('Class price needs review.');
    if ((isJanuaryTheatreSession(row) || isJanuaryMusicSession(row)) && row.price_cents !== 3000) throw new Error('Class price changed. Please contact us.');
    if ((isJanuaryBalletSession(row) || isJanuarySpanishSession(row)) && row.price_cents !== 2500) throw new Error('Class price changed. Please contact us.');
    const discount = ((theatreSeries && theatreSibling && isJanuaryTheatreSession(row))
      || (musicSeries && musicSibling && isJanuaryMusicSession(row))) ? 500
      : balletSeries && balletSibling && isJanuaryBalletSession(row) ? 250
      : isBalletClass(row.title) && !isJanuaryBalletSession(row) && siblingClassIds.has(row.id) ? Math.round(row.price_cents * BALLET_SIBLING_DISCOUNT_PERCENT / 100) : 0;
    return { class_id: row.id, price_cents: row.price_cents, discount_cents: discount, amount_cents: row.price_cents - discount };
  });
  return { policy: (musicSeries && musicSibling) || (balletSeries && balletSibling) ? 'january-series-sibling-v1' : theatreSeries && theatreSibling ? 'january-theatre-sibling-v1' : 'ballet-sibling-20-v1', subtotal_cents: lines.reduce((sum, row) => sum + row.price_cents, 0),
    discount_cents: lines.reduce((sum, row) => sum + row.discount_cents, 0), total_cents: lines.reduce((sum, row) => sum + row.amount_cents, 0), lines };
}

export async function readClassDateQuote(admin: SupabaseClient, householdId: string, personId: string, classes: ClassDatePrice[]) {
  const ballet = classes.filter(row => isBalletClass(row.title) && !isJanuaryBalletSession(row));
  const theatreSeries = isFullJanuaryTheatreSeries(classes);
  const musicSeries = isFullJanuaryMusicSeries(classes);
  const balletSeries = isFullJanuaryBalletSeries(classes);
  if (!ballet.length && !theatreSeries && !musicSeries && !balletSeries) return quoteClassDates(classes, new Set());
  const classIds = [...ballet.map(row => row.id), ...(theatreSeries ? JANUARY_THEATRE_SESSIONS.map(row => row.id) : []),
    ...(musicSeries ? JANUARY_MUSIC_SESSIONS.map(row => row.id) : []), ...(balletSeries ? JANUARY_BALLET_SESSIONS.map(row => row.id) : [])];
  const registrations = await admin.from('class_registrations').select('class_id,person_id').eq('household_id', householdId)
    .in('class_id', classIds).in('status', ['scheduled', 'attended']).neq('person_id', personId);
  if (registrations.error) throw new Error('Unable to verify the sibling discount. Please try again.');
  const personIds = [...new Set((registrations.data ?? []).map(row => row.person_id))];
  if (!personIds.length) return quoteClassDates(classes, new Set());
  const children = await admin.from('people').select('id').eq('household_id', householdId).eq('role', 'child').in('id', personIds);
  if (children.error) throw new Error('Unable to verify the sibling discount. Please try again.');
  const siblings = new Set((children.data ?? []).map(child => child.id));
  const confirmed = (registrations.data ?? []).filter(row => siblings.has(row.person_id));
  const theatreSibling = theatreSeries && [...siblings].some(id => JANUARY_THEATRE_SESSIONS.every(session =>
    confirmed.some(row => row.person_id === id && row.class_id === session.id)));
  const musicSibling = musicSeries && [...siblings].some(id => JANUARY_MUSIC_SESSIONS.every(session =>
    confirmed.some(row => row.person_id === id && row.class_id === session.id)));
  const balletSibling = balletSeries && [...siblings].some(id => JANUARY_BALLET_SESSIONS.every(session =>
    confirmed.some(row => row.person_id === id && row.class_id === session.id)));
  return quoteClassDates(classes, new Set(confirmed.map(row => row.class_id)), theatreSibling, musicSibling, balletSibling);
}
