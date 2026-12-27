'use client';
import { SHARED_PARTY_NOTICE } from '@/lib/open-play-reservations';
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { isLastOpenPlayArrival, lastOpenPlayArrivalNotice, getOpenPlayBookingNotice } from '@/lib/open-play-reservations';
import { overlapsPrivateParty, privatePartyClosingToConfirm, privatePartyDayForSlot } from '@/lib/private-party-open-play';
import type { SoftOpeningData } from './SoftOpeningReservation';
import styles from './soft-opening.module.css';

const day = (iso: string) => {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(iso));
  const value = (key: string) => parts.find(part => part.type === key)!.value;
  return `${value('year')}-${value('month')}-${value('day')}`;
};
const dateLabel = (iso: string) => new Date(iso).toLocaleDateString('en-US', { timeZone: 'America/New_York', weekday: 'long', month: 'long', day: 'numeric' });
const hour = (iso: string) => new Date(iso).toLocaleTimeString('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit' });

export default function UpcomingOpenPlayVisits({ data: provided, onRefresh, onPay, preview = false }: {
  data?: SoftOpeningData | null; onRefresh?: () => Promise<void>; onPay?: (id: string) => Promise<void>; preview?: boolean;
}) {
  const [loaded, setLoaded] = useState<SoftOpeningData | null>(null);
  const [editing, setEditing] = useState(''), [date, setDate] = useState(''), [slotId, setSlotId] = useState('');
  const [acknowledged, setAcknowledged] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState(''), [success, setSuccess] = useState('');
  const [emails, setEmails] = useState<Record<string, string>>({});
  const [partyConfirmed, setPartyConfirmed] = useState(false);
  const data = provided ?? loaded;
  const refresh = useCallback(async () => {
    if (onRefresh) { await onRefresh(); return; }
    const response = await fetch('/api/open-play-reservations?source=public', { cache: 'no-store' });
    const json = await response.json();
    if (!response.ok || !json.ok) throw new Error('Unable to load your visits. Please refresh to try again.');
    setLoaded(json);
  }, [onRefresh]);
  useEffect(() => { if (provided !== undefined) return; void refresh().catch(e => setError(e.message)); }, [provided, refresh]);
  const reservations = (data?.reservations ?? []).filter(row => row.status === 'reserved' && row.slot && Date.parse(row.slot.ends_at) > Date.now()).sort((a, b) => Date.parse(a.slot!.starts_at) - Date.parse(b.slot!.starts_at));
  const edit = reservations.find(row => row.id === editing);
  const selected = data?.slots?.find(slot => slot.id === slotId);
  const privateClosing = selected ? privatePartyClosingToConfirm(selected, data?.private_party_days ?? []) : null;
  const privateDay = selected ? privatePartyDayForSlot(selected, data?.private_party_days ?? []) : undefined;
  const needsAcknowledgment = Boolean(privateClosing || (selected && (!privateDay || privateDay.reopens_at) && isLastOpenPlayArrival(selected)));
  useEffect(() => { setAcknowledged(false); setPartyConfirmed(false); }, [slotId, privateClosing, selected?.has_shared_party]);
  useEffect(() => {
    if (!data?.reservations) return;
    const id = new URLSearchParams(window.location.search).get('manage');
    const row = data.reservations.find(row => row.id === id && row.status === 'reserved' && row.slot && Date.parse(row.slot.starts_at) > Date.now());
    if (row) { setEditing(row.id); setDate(day(row.slot!.starts_at)); document.getElementById('open-play-visits')?.scrollIntoView({ block: 'start' }); }
  }, [data?.reservations]);
  async function mutate(id: string, action: string) {
    setBusy(true); setError(''); setSuccess('');
    try {
      if (preview) { setSuccess('Preview: your reservation has been updated.'); setEditing(''); return; }
      const response = await fetch(`/api/open-play-reservations/${encodeURIComponent(id)}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action, ...(action === 'update_contact' ? { contact_email: emails[id] ?? (data?.reservations?.find(row => row.id === id)?.contact_email || data?.contact_email || '') } : {}), ...(action === 'reschedule' ? { slot_id: slotId, ...(selected?.has_shared_party && partyConfirmed ? { party_overlap_confirmed_slot: selected.id } : {}), ...(privateClosing && acknowledged ? { private_closing_confirmed_at: privateClosing } : {}) } : {}) }) });
      const json = await response.json();
      if (!response.ok || !json.ok) throw new Error(json.error || 'Please try again.');
      setEditing(''); setSlotId('');
      const url = new URL(window.location.href); url.searchParams.delete('manage'); window.history.replaceState({}, '', url);
      await refresh();
      setSuccess(action === 'reschedule' ? 'Your visit has been changed. Any online payment stays with this reservation.' : action === 'update_contact' ? 'Your reminder email has been saved.' : 'Your reservation has been canceled.');
    } catch (e) { setError(e instanceof Error ? e.message : 'Please try again.'); }
    finally { setBusy(false); }
  }
  if (!data && !error) return <p>Loading your upcoming visits…</p>;
  return <section id="open-play-visits" className={styles.visits} aria-label="Your upcoming Open Play visits" style={{ scrollMarginTop: 100 }}>
    <h2>Your upcoming Open Play visits</h2>
    <p>Plans changed? No worries. Choose a new date and arrival window below.</p>
    {error && <p className={styles.error} role="alert">{error}</p>}{success && <p role="status">{success}</p>}
    {data && !reservations.length && <p>No upcoming visits. <Link href="/landing/open-play">Reserve Open Play</Link></p>}
    {reservations.map(row => <section key={row.id} className={styles.card}>
      <span className={styles.eyebrow}>Your visit is reserved</span><h3>{dateLabel(row.slot!.starts_at)}</h3>
      <p>ARRIVAL WINDOW: {hour(row.slot!.starts_at)}–{hour(row.slot!.ends_at)} Eastern · {row.child_count} child{row.child_count === 1 ? '' : 'ren'} · {row.adult_count} adult{row.adult_count === 1 ? '' : 's'}</p>
      <p><strong>UNLIMITED STAY until closing.</strong></p>
      {data?.private_party_days?.filter(d => d.date === day(row.slot!.starts_at) && (!d.reopens_at || overlapsPrivateParty(row.slot!, [d]))).map(d => <p className={styles.closingNotice} key={d.date}>{overlapsPrivateParty(row.slot!, [d]) ? 'Your arrival window overlaps a private-party closure. Please choose another time below.' : `Open Play closes at ${hour(d.starts_at)} for a private party.`}</p>)}
      {!data?.private_party_days?.some(d => !d.reopens_at && d.date === day(row.slot!.starts_at)) && isLastOpenPlayArrival(row.slot!) && <p>{lastOpenPlayArrivalNotice(row.slot!)}</p>}
      <p>{row.payment_status === 'paid' ? 'Paid online' : row.payment_status === 'covered' ? 'Admission included' : row.payment_status === 'review' ? 'Payment under review — please contact us before paying again.' : `$${(row.amount_cents / 100).toFixed(2)} · ${row.payment_choice === 'now' ? 'Online payment pending' : 'Pay at the counter'}`}</p>
      <div className={styles.actions}>
        {Date.parse(row.slot!.starts_at) > Date.now() && <button type="button" disabled={busy} onClick={() => { setEditing(row.id); setDate(day(row.slot!.starts_at)); setSlotId(''); setError(''); setSuccess(''); }}>Change reservation</button>}
        {onPay && row.payment_status === 'due' && <button type="button" disabled={busy} onClick={() => void onPay(row.id)}>Pay now</button>}
        {row.payment_choice !== 'now' && row.payment_status !== 'paid' && <button type="button" disabled={busy} onClick={() => void mutate(row.id, 'cancel')}>Cancel reservation</button>}
      </div>
      {(row.payment_choice === 'now' || row.payment_status === 'paid') && <p>Changing your date keeps your payment. To cancel a visit with online checkout, <Link href="/landing/contact">contact us</Link>.</p>}
      <form onSubmit={event => { event.preventDefault(); void mutate(row.id, 'update_contact'); }} style={{ display: 'grid', gap: 10, marginTop: 16 }}>
        <label>Email for reservation reminders<input type="email" required autoComplete="email" maxLength={254} value={emails[row.id] ?? (row.contact_email || data?.contact_email || '')} onChange={event => setEmails(current => ({ ...current, [row.id]: event.target.value }))}/></label>
        {!row.contact_email && !data?.contact_email && <p>No reminder email is saved. Add one to receive your 24-hour reminder.</p>}
        <div className={styles.actions}><button type="submit" disabled={busy}>Save reminder email</button></div>
      </form>
      {edit?.id === row.id && <form onSubmit={event => { event.preventDefault(); void mutate(row.id, 'reschedule'); }} style={{ display: 'grid', gap: 12, marginTop: 16 }}>
        <label>New visit date<select id={`visit-date-${row.id}`} required value={date} onChange={event => { setDate(event.target.value); setSlotId(''); }}>{[...new Set([day(row.slot!.starts_at), ...(data?.slots ?? []).filter(slot => Date.parse(slot.starts_at) > Date.now() && !slot.is_closed && !slot.is_full && slot.remaining_children >= row.child_count).map(slot => day(slot.starts_at))])].sort().map(value => <option key={value} value={value}>{dateLabel(`${value}T12:00:00-05:00`)}</option>)}</select></label>
        <label>New arrival window<select id={`visit-time-${row.id}`} required value={slotId} onChange={event => setSlotId(event.target.value)}><option value="">Choose an arrival window</option>{(data?.slots ?? []).filter(slot => day(slot.starts_at) === date && Date.parse(slot.starts_at) > Date.now() && !slot.is_closed && !slot.is_full && slot.remaining_children >= row.child_count && (slot.remaining_total == null || slot.remaining_total >= row.child_count + row.adult_count) && slot.id !== row.slot!.id && !reservations.some(other => other.id !== row.id && other.slot?.id === slot.id)).map(slot => <option key={slot.id} value={slot.id}>{hour(slot.starts_at)}–{hour(slot.ends_at)} Eastern</option>)}</select></label>
        {selected && getOpenPlayBookingNotice(selected.notes) && <p className={styles.closingNotice}>{getOpenPlayBookingNotice(selected.notes)}</p>}
        {selected && privateDay && <p>Open Play closes at {hour(privateDay.starts_at)} for a private party.</p>}
        {selected?.has_shared_party && <div className={styles.closingNotice}><p>{SHARED_PARTY_NOTICE}</p><label className={styles.check}><input type="checkbox" required checked={partyConfirmed} onChange={event => setPartyConfirmed(event.target.checked)} />Yes, sharing the play space with birthday party guests works for our family.</label></div>}
        {needsAcknowledgment && <label className={styles.check}><input type="checkbox" required checked={acknowledged} onChange={event => setAcknowledged(event.target.checked)}/>{privateClosing ? `Yes, finishing our visit by ${hour(privateClosing)} works for us.` : lastOpenPlayArrivalNotice(selected!)}</label>}
        {row.payment_choice !== 'now' && row.payment_status !== 'paid' && <p>Your admission total will reflect your children’s ages and membership coverage on the new date.</p>}
        <div className={styles.actions}><button type="submit" disabled={busy || !selected || (selected.has_shared_party && !partyConfirmed) || (needsAcknowledgment && !acknowledged)}>{busy ? 'Saving…' : 'Save new date & time'}</button><button type="button" disabled={busy} onClick={() => setEditing('')}>Keep current visit</button></div>
      </form>}
    </section>)}
  </section>;
}
