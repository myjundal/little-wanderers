'use client';

import { useEffect, useRef, useState } from 'react';
import styles from './january-series.module.css';

type Session = { id:string; title:string; start_time:string; end_time:string; age_range:string|null };
type State = { authenticated:boolean; interested:boolean; release:{sessions:Session[]}|null };
const date=(iso:string)=>new Date(iso).toLocaleString('en-US',{timeZone:'America/New_York',weekday:'short',month:'short',day:'numeric',hour:'numeric',minute:'2-digit'});
export default function JanuarySeriesInterest() {
  const [state,setState]=useState<State|null>(null);
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState('');
  const [error,setError]=useState('');
  const autoSaved=useRef(false);
  const save=async (interested:boolean) => {
    setBusy(true);setError('');setMessage('');
    try {
      const response=await fetch('/api/classes/january-interest',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({interested})});
      const data=await response.json();
      if(!response.ok||!data.ok) throw Error(data.error||'Unable to save your interest.');
      setState(current=>current?{...current,interested:data.interested}:current);
      setMessage(interested?(data.email_updates_enabled?'Interest saved! We’ll email your account address when the January dates are confirmed.':'Interest saved. Email updates are disabled for your account; contact us to receive the announcement.'):'Your January interest has been removed.');
      const url=new URL(window.location.href);url.searchParams.delete('january_interest');window.history.replaceState({},'',url);
    } catch(reason) {setError(reason instanceof Error?reason.message:'Unable to save your interest.');}
    finally {setBusy(false);}
  };
  useEffect(()=>{
    let active=true;
    fetch('/api/classes/january-interest',{cache:'no-store'}).then(async response=>{
      const data=await response.json();if(!response.ok||!data.ok) throw Error(data.error||'Unable to load January updates.');
      if(!active) return;
      setState(data);
      if(!autoSaved.current && data.authenticated && !data.release && new URLSearchParams(window.location.search).get('january_interest')==='1') {
        autoSaved.current=true;void save(true);
      }
    }).catch(reason=>{if(active)setError(reason.message);});
    return ()=>{active=false;};
  },[]);
  const join=()=>{
    if(!state?.authenticated) {
      const next='/classes?january_interest=1#january-series';
      sessionStorage.setItem('post_login_redirect',next);
      window.location.assign(`/login?mode=new&next=${encodeURIComponent(next)}`);return;
    }
    void save(true);
  };
  return <section id="january-series" className={styles.panel} aria-labelledby="january-series-title">
    <p className={styles.eyebrow}>Coming in January 2027</p>
    <h2 id="january-series-title">New year, new series</h2>
    {state?.release ? <><p>Our January class dates are confirmed! All times below are Eastern.</p><ul className={styles.schedule}>{state.release.sessions.map(row=><li key={row.id}><strong>{row.title}</strong><span>{date(row.start_time)}{row.age_range?` · Ages ${row.age_range}`:''}</span></li>)}</ul></> : <>
      <p>Our current classes run through December 17. We’ll be back in January with new series!</p>
      <p>Interested? Let us know below, and we’ll email you when the dates are confirmed.</p>
      <button type="button" className={styles.primary} disabled={busy||!state||state.interested} onClick={join}>{busy?'Saving…':state?.interested?'✓ Interested in January':'I’m interested in January series'}</button>
      <small>Interest only — no registration, payment, or seat reservation.{state&&!state.authenticated?' Sign in with your email to save your interest.':''}</small>
      {state?.interested&&<button type="button" className={styles.remove} disabled={busy} onClick={()=>void save(false)}>Remove my interest</button>}
    </>}
    {message&&<p role="status">{message}</p>}{error&&<p role="alert">{error}</p>}
  </section>;
}
