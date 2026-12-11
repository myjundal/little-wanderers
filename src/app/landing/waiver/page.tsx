'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import WaiverAgreements from '@/components/waivers/WaiverAgreements';
import WaiverSubmissionDialog, { type WaiverNotice } from '@/components/waivers/WaiverSubmissionDialog';
import { WAIVER_VERSION, WAIVER_TITLE, WAIVER_PARAGRAPHS, WAIVER_SIGNATURE_TEXT, getWaiverConsent } from '@/lib/waiver-content';
import type { WaiverStatusDetails } from '@/lib/waivers';
import styles from './waiver.module.css';

type Child = { id: string; first_name: string; last_name: string | null; birthdate: string | null };
type Data = { children: Child[]; family_revision: string; can_sign: boolean; waiver: WaiverStatusDetails };

export default function WaiverPage() {
  const [reservation, setReservation] = useState(false);
  const [returnTo, setReturnTo] = useState('/landing');
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const hasReservation = Boolean(params.get('reservation'));
    setReservation(hasReservation);
    const destination = params.get('return_to');
    setReturnTo(destination && ['/landing/open-play', '/landing/soft-opening', '/landing/classschedule'].includes(destination)
      ? destination : hasReservation ? '/landing/open-play' : '/landing');
  }, []);
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState<WaiverNotice | null>(null);
  const [saving, setSaving] = useState(false);
  const [renew, setRenew] = useState(false);
  const [agreed, setAgreed] = useState(false);
  const [photo, setPhoto] = useState('');
  const [signature, setSignature] = useState('');

  async function load() {
    setError('');
    try {
      const response = await fetch('/api/waivers', { cache: 'no-store' });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      setData(result);
      if (result.waiver.status !== 'completed') setNotice({ kind: 'incomplete', message: 'Your family waiver still needs to be completed. Please review the waiver, choose your photo preference, and sign before your visit.' });
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : 'Unable to load your waiver.';
      setError(message); setNotice({ kind: 'error', message: 'We could not check your family waiver. Please try again or ask the front desk for help.', details: [message] });
    }
  }
  useEffect(() => { void load(); }, []);

  async function sign(event: React.FormEvent) {
    event.preventDefault();
    if (!data || saving) return;
    const missing = [
      ...(!agreed ? ['Please review and agree to all waiver statements.'] : []),
      ...(!['yes', 'no'].includes(photo) ? ['Choose Yes or No for photo permission.'] : []),
      ...(signature.trim().length < 2 || signature.trim().length > 150 ? ['Enter your full legal name as your signature (2–150 characters).'] : []),
    ];
    if (missing.length) {
      setError(missing.join(' '));
      setNotice({ kind: 'incomplete', message: 'Your waiver has not been submitted. Complete these items, then sign and submit again.', details: missing });
      return;
    }
    setSaving(true); setError('');
    try {
      const response = await fetch('/api/waivers', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ version: WAIVER_VERSION, family_revision: data.family_revision, child_ids: data.children.map(child => child.id), signature, ...getWaiverConsent(agreed), photo_consent: photo === 'yes' }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      if (result.waiver?.status !== 'completed') throw new Error('Your waiver is not marked complete. Please try again or ask the front desk.');
      setData({ ...data, waiver: result.waiver }); setRenew(false); setAgreed(false); setPhoto(''); setSignature('');
      window.scrollTo({ top: 0, behavior: 'smooth' });
      setNotice({ kind: 'success', message: 'Your signed family waiver is saved. You are all done—no need to submit it again. Your confirmation will stay on this page.' });
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : 'Unable to save your waiver.';
      setError(message); setNotice({ kind: 'error', message: 'We could not confirm your waiver was saved. Your entries are still here. Please try submitting again or ask the front desk for help.', details: [message] });
    }
    finally { setSaving(false); }
  }

  return <main className={styles.main}>
    <WaiverSubmissionDialog notice={notice} onDismiss={() => setNotice(null)} />
    <Link href={returnTo}>{returnTo === '/landing' ? '← My dashboard' : '← My reservations'}</Link>
    {reservation && <p>Your visit is reserved. {data?.waiver.status === 'completed' ? 'Your family waiver is complete.' : 'Complete your waiver before arrival.'} <Link href={returnTo}>View my reservation</Link></p>}
    <h1>Family waiver</h1>
    <p>A parent or legal guardian must complete this waiver for all participating children before entering Little Wanderers. Valid for 90 days, unless replaced by an updated waiver.</p>
    {error && <div role="alert" className={styles.error}>{error} {!data && <button onClick={() => void load()}>Try again</button>}</div>}
    {!data && !error && <p role="status">Loading your family…</p>}
    {data?.waiver.status === 'completed' && !renew ? <section className={styles.success}>
      <h2>Waiver completed</h2>
      <p>Your family waiver is saved. {data.waiver.expiresAt ? <>Expires {new Date(data.waiver.expiresAt).toLocaleString('en-US', { timeZone: 'America/New_York' })} (Eastern).</> : 'You’re ready for check-in.'}</p>
      <p><Link href={returnTo}>{returnTo === '/landing' ? 'Back to my dashboard' : 'Back to my reservations'} →</Link></p>
      {data.can_sign && <button onClick={() => setRenew(true)}>Review and renew waiver</button>}
    </section> : data && <>
      <section className={styles.card}>
        <h2>Participating children</h2>
        {data.children.length ? <ul>{data.children.map(child => <li key={child.id}>{child.first_name} {child.last_name}{child.birthdate && ` · Born ${child.birthdate}`}</li>)}</ul> : <p>Add your children before signing.</p>}
        <Link href="/landing/people">Update My Info/People</Link>
      </section>
      {!data.can_sign ? <p>A parent or legal guardian with caregiver access must sign this waiver from their account.</p> : data.children.length > 0 && <form onSubmit={sign} noValidate>
        <section className={styles.card}>
          <h2>{WAIVER_TITLE}</h2>
          {WAIVER_PARAGRAPHS.map(paragraph => <p key={paragraph}>{paragraph}</p>)}
        </section>
        <WaiverAgreements checked={agreed} onChange={setAgreed} />
        <fieldset className={styles.card}>
          <legend>Photo/marketing preference</legend>
          <p>May Little Wanderers use photos or videos of your child for social media, website, or marketing purposes?</p>
          <label className={styles.check}><input type="radio" name="photo" required value="yes" checked={photo === 'yes'} onChange={() => setPhoto('yes')} />Yes, I give permission</label>
          <label className={styles.check}><input type="radio" name="photo" required value="no" checked={photo === 'no'} onChange={() => setPhoto('no')} />No, I do not give permission</label>
        </fieldset>
        <section className={styles.card}>
          <h2>Electronic signature</h2>
          <p>{WAIVER_SIGNATURE_TEXT}</p>
          <label htmlFor="signature">Your full legal name</label>
          <input className={styles.name} id="signature" autoComplete="name" required minLength={2} maxLength={150} value={signature} onChange={event => setSignature(event.target.value)} />
          <p>The date and time of signing will be recorded when you submit.</p>
          <button className={styles.submit} disabled={saving} type="submit">{saving ? 'Saving signed waiver…' : 'Sign and submit waiver'}</button>
          {error && <p role="alert" className={styles.error}>{error}</p>}
        </section>
      </form>}
    </>}
  </main>;
}
