'use client';

import { useCallback, useEffect, useState } from 'react';
import styles from './january-series.module.css';
type Session={id:string;title:string;start_time:string;age_range:string|null};
type Snapshot={sessions:Session[];digest:string;interested:{email:string;name:string|null;deliverable:boolean}[];release:{published_at:string;digest:string;sessions:Session[]}|null;preview:{subject:string;body_html:string};delivery:{pending:number;review:number}};
const date=(iso:string)=>new Date(iso).toLocaleString('en-US',{timeZone:'America/New_York',weekday:'short',month:'short',day:'numeric',hour:'numeric',minute:'2-digit'});
export default function JanuarySeriesAdmin() {
  const [snapshot,setSnapshot]=useState<Snapshot|null>(null);
  const [confirmed,setConfirmed]=useState(false);
  const [busy,setBusy]=useState(false);
  const [message,setMessage]=useState('');
  const [error,setError]=useState('');
  const load=useCallback(async()=>{
    const response=await fetch('/api/admin/classes/january-announcement',{cache:'no-store'});
    const data=await response.json();if(!response.ok||!data.ok)throw Error(data.error||'Unable to load January announcement.');
    setSnapshot(data);setConfirmed(false);
  },[]);
  useEffect(()=>{void load().catch(reason=>setError(reason.message));},[load]);
  const send=async()=>{
    if(!snapshot)return;
    setBusy(true);setError('');
    try {
      const response=await fetch('/api/admin/classes/january-announcement',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(snapshot.release?{action:'send_pending'}:{action:'publish',confirm:confirmed,digest:snapshot.digest})});
      const data=await response.json();if(!response.ok||!data.ok)throw Error(data.error||'Some email deliveries need review.');
      setMessage(`Dates confirmed. ${data.sent} email(s) sent in this batch; ${data.pending} pending. Pending messages are retried automatically.`);
      await load();
    } catch(reason){setError(reason instanceof Error?reason.message:'Unable to send January announcement.');}
    finally{setBusy(false);}
  };
  const sessions=snapshot?.release?.sessions??snapshot?.sessions??[];
  return <section className={styles.admin} aria-label="January series interest and announcement">
    <h2>January 2027 · Interest & announcement</h2>
    <p>Customers who choose “I’m interested” appear here. Saving class dates does not send email. After reviewing the dates below, confirm the schedule once to publish it and automatically email interested families.</p>
    <button disabled={busy} onClick={()=>void load().catch(reason=>setError(reason.message))}>Refresh dates & interest</button>
    {snapshot&&<>
      <p><strong>{snapshot.interested.length} interested</strong> · {snapshot.interested.filter(row=>row.deliverable).length} can receive email</p>
      <details><summary>Interested families</summary><ul>{snapshot.interested.map(row=><li key={row.email}>{row.name?`${row.name} · `:''}{row.email}{!row.deliverable?' · Email suppressed':''}</li>)}</ul></details>
      <h3>{snapshot.release?'Published January dates':'January dates to confirm'}</h3>
      {sessions.length?<ul>{sessions.map(row=><li key={row.id}>{row.title} · {date(row.start_time)} Eastern{row.age_range?` · Ages ${row.age_range}`:''}</li>)}</ul>:<p>Add your January classes in the schedule manager, then refresh here. No announcement is sent until you confirm.</p>}
      {sessions.length>0&&<details><summary>Preview announcement email · {snapshot.preview.subject}</summary><iframe title="January announcement email preview" sandbox="" srcDoc={snapshot.preview.body_html}/></details>}
      {snapshot.release?<p>Schedule published {date(snapshot.release.published_at)}. {snapshot.delivery.pending} pending · {snapshot.delivery.review} need delivery review. Changing class rows does not send another announcement.</p>:<label><input type="checkbox" checked={confirmed} disabled={busy||!sessions.length} onChange={event=>setConfirmed(event.target.checked)}/> I have reviewed all January dates above and am ready to publish them and email interested families.</label>}
      <button className={styles.primary} disabled={busy||(!snapshot.release&&(!confirmed||!sessions.length))||(Boolean(snapshot.release)&&snapshot.delivery.pending===0)} onClick={()=>void send()}>{busy?'Processing…':snapshot.release?'Retry pending announcements':'Confirm January dates & email interested families'}</button>
    </>}
    {message&&<p role="status">{message}</p>}{error&&<p role="alert">{error}</p>}
  </section>;
}
