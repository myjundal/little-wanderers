'use client';
import { useEffect,useRef,useState } from 'react';
export default function ClassCounterPayment({classId,registrationId,onPaid}:{classId:string;registrationId:string;onPaid:()=>void|Promise<void>}) {
  const [busy,setBusy]=useState(false),[pending,setPending]=useState(false),[error,setError]=useState(''),[confirmed,setConfirmed]=useState(false);
  const inFlight=useRef(false),callback=useRef(onPaid);callback.current=onPaid;
  const request=async(mode:string)=>{
    if(inFlight.current)return;
    if(mode==='start'&&!/iPad|iPhone|iPod/.test(navigator.userAgent)&&!(navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1)){setError('Open this page in Safari on the Square iPad to take a card payment.');return;}
    inFlight.current=true;setBusy(true);setError('');
    try {
      const response=await fetch(`/api/admin/classes/${classId}/payment`,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({mode,registration_id:registrationId,confirm_no_payment:confirmed})});
      const result=await response.json();if(!response.ok||!result.ok)throw Error(result.error||'Unable to check Square payment.');
      if(result.status==='paid') {try{sessionStorage.removeItem(`lw-class-pos-${registrationId}`);}catch{}setPending(false);await callback.current();return;}
      setPending(result.status==='pending'||result.status==='review');
      if(result.status==='review')throw Error('Payment received and awaiting review. Do not charge again.');
      if(result.url){try{sessionStorage.setItem(`lw-class-pos-${registrationId}`,'pending');}catch{}window.location.assign(result.url);}
      if(result.status==='unpaid')try{sessionStorage.removeItem(`lw-class-pos-${registrationId}`);}catch{}
    }catch(reason){setError(reason instanceof Error?reason.message:'Unable to check Square payment.');}
    finally{inFlight.current=false;setBusy(false);}
  };
  const latestRequest=useRef(request);latestRequest.current=request;
  useEffect(()=>{
    try{if(sessionStorage.getItem(`lw-class-pos-${registrationId}`)==='pending'){setPending(true);void latestRequest.current('status');}}catch{}
  },[registrationId]);
  useEffect(()=>{
    if(!pending)return;
    const verify=()=>{if(!document.hidden)void latestRequest.current('status');};
    const timer=window.setInterval(verify,15000);window.addEventListener('focus',verify);
    return()=>{window.clearInterval(timer);window.removeEventListener('focus',verify);};
  },[pending]);
  return <div><button type="button" disabled={busy} onClick={()=>void request(pending?'status':'start')} style={{border:'1px solid #d9bd82',background:'#fff3dc',color:'#805a19',borderRadius:9,padding:'8px 10px',fontWeight:700}}>{busy?'Checking Square…':pending?'Check Square payment':'Pay at counter'}</button>
    {pending&&<details style={{fontSize:12,marginTop:8}}><summary>Square cancelled or did not open?</summary><p>Check Transactions on this iPad first. Wait at least one minute after launch.</p><label><input type="checkbox" checked={confirmed} onChange={event=>setConfirmed(event.target.checked)}/> No completed, pending or offline payment in Square.</label><button disabled={busy||!confirmed} onClick={()=>void request('reset')}>Reconcile & reset unpaid checkout</button></details>}
    {error&&<p role="alert" style={{color:'#9a3c59',fontSize:12,maxWidth:320}}>{error}</p>}
  </div>;
}
