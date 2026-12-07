'use client';
import { useEffect,useState } from 'react';
export default function ClassPosReturnPage() {
  const [retry,setRetry]=useState(0),[message,setMessage]=useState('Checking the Square class receipt…'),[paid,setPaid]=useState(false);
  useEffect(()=>{
    let active=true;
    void(async()=>{try {
      const raw=new URLSearchParams(window.location.search).get('data');
      const callback=JSON.parse(raw??'null');
      if(callback?.status!=='ok'||!callback?.transaction_id)throw Error('Square payment was cancelled or interrupted. Reopen your staff app and check payment status before trying again.');
      const response=await fetch('/api/square/class-pos-return',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({state:callback.state,transaction_id:callback.transaction_id})});
      const result=await response.json();
      if(!response.ok||!result.ok||result.status!=='paid')throw Error('Class payment verification is pending. Reopen your staff app to check payment status; do not charge again.');
      if(active){setPaid(true);setMessage('Class payment confirmed and saved as Paid. Return to the class roster or reopen your Little Wanderers Home Screen app to check in the child.');}
    }catch(error){if(active)setMessage(error instanceof Error?error.message:'Payment verification is pending.');}})();
    return()=>{active=false;};
  },[retry]);
  return <main style={{maxWidth:620,margin:'8vh auto',padding:24,color:'#4f3f82'}}><h1>Class payment</h1><p role="status">{message}</p>{!paid&&<button onClick={()=>setRetry(value=>value+1)}>Retry receipt verification</button>}<p><a href="/staff/classes">Return to class management</a></p></main>;
}
