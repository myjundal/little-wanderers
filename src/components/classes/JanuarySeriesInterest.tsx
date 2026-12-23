'use client';

import { useEffect, useRef, useState } from 'react';
import styles from './january-series.module.css';

type Session = { id:string; title:string; start_time:string; end_time:string; age_range:string|null };
type State = { authenticated:boolean; interested:boolean; release:{sessions:Session[]}|null };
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
      setMessage(interested?(data.email_updates_enabled?'Interest saved! We’ll email your account address when new class dates and registration are announced.':'Interest saved. Email updates are disabled for your account; contact us to receive the announcement.'):'Your interest has been removed.');
      const url=new URL(window.location.href);url.searchParams.delete('january_interest');window.history.replaceState({},'',url);
    } catch(reason) {setError(reason instanceof Error?reason.message:'Unable to save your interest.');}
    finally {setBusy(false);}
  };
  useEffect(()=>{
    let active=true;
    fetch('/api/classes/january-interest',{cache:'no-store'}).then(async response=>{
      const data=await response.json();if(!response.ok||!data.ok) throw Error(data.error||'Unable to load class updates.');
      if(!active) return;
      setState(data);
      if(!autoSaved.current && data.authenticated && new URLSearchParams(window.location.search).get('january_interest')==='1') {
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
    <p className={styles.eyebrow}>Stay in the loop</p>
    <h2 id="january-series-title">Interested in our upcoming series?</h2>
    <p>We’ll email you when new class dates and registration are announced.</p>
    <button type="button" className={styles.primary} disabled={busy||!state||state.interested} onClick={join}>{busy?'Saving…':state?.interested?'✓ You’re on the interest list':'I’m interested in upcoming classes'}</button>
    <small>Interest only — no registration, payment, or seat reservation. Sign in with your email to save your interest.</small>
    {state?.interested&&<button type="button" className={styles.remove} disabled={busy} onClick={()=>void save(false)}>Remove my interest</button>}
    {message&&<p role="status">{message}</p>}{error&&<p role="alert">{error}</p>}
  </section>;
}
