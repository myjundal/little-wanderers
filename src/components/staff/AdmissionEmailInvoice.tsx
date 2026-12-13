'use client';
import { useEffect, useRef, useState } from 'react';

type Invoice = { id:string; email:string; amount_cents:number; status:string; url:string|null; sent_at:string|null };
type Preview = { email:string; amount_cents:number; items:{checkin_id:string;name:string;amount_cents:number}[]; invoice:Invoice|null };
const money=(n:number)=>`$${(n/100).toFixed(2)}`;
export default function AdmissionEmailInvoice({familyId,date,disabled,onUpdated}:{familyId:string;date:string;disabled:boolean;onUpdated:()=>void}) {
  const [preview,setPreview]=useState<Preview|null>(null),[email,setEmail]=useState(''),[confirmed,setConfirmed]=useState(false);
  const [loading,setLoading]=useState(true),[sending,setSending]=useState(false),[error,setError]=useState('');
  const context=useRef('');context.current=familyId+date;
  async function load(key=familyId+date) {
    setLoading(true);setError('');
    try {const r=await fetch(`/api/admin/admission/invoices?household_id=${encodeURIComponent(familyId)}&date=${date}`,{cache:'no-store'}),j=await r.json();
      if(context.current!==key)return;if(!r.ok||!j.ok)throw new Error(j.error||'Unable to load the invoice.');setPreview(j);setEmail(j.email);setConfirmed(false);
    }catch(e){if(context.current===key)setError(e instanceof Error?e.message:'Unable to load the invoice.');}finally{if(context.current===key)setLoading(false);}
  }
  useEffect(()=>{setPreview(null);setEmail('');setConfirmed(false);setSending(false);void load(); // Reload only when the selected family or service date changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[familyId,date]);
  async function send() {
    if(sending||!confirmed)return;const key=familyId+date;setSending(true);setError('');
    try {const r=await fetch('/api/admin/admission/invoices',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({household_id:familyId,date,email:email.trim(),confirmed:true})}),j=await r.json();
      if(context.current!==key)return;if(!r.ok||!j.ok)throw new Error(j.error||'Unable to send. Refresh to resume the same invoice.');
      setPreview(p=>p?{...p,email:j.invoice.email,invoice:j.invoice}:p);setConfirmed(false);onUpdated();
    }catch(e){if(context.current===key)setError(e instanceof Error?e.message:'Unable to send. Refresh to resume the same invoice.');}finally{if(context.current===key)setSending(false);}
  }
  if(!loading&&!error&&!preview?.amount_cents)return null;
  const invoice=preview?.invoice,unfinished=invoice&&['PREPARING','DRAFT'].includes(invoice.status),locked=disabled||loading||sending;
  return <section style={{marginTop:20,padding:20,border:'1px solid #d9c8f7',borderRadius:16,background:'#fffdf9'}} aria-label="Email admission invoice">
    <h2>Email admission invoice</h2><p>Open Play visits on {date}. Send a payment link without opening the Square app.</p>
    {loading&&<p role="status">Checking admission and invoice status…</p>}{error&&<p role="alert">{error}</p>}
    {preview&&<><ul>{preview.items.map(item=><li key={item.checkin_id}>{item.name} — {money(item.amount_cents)}</li>)}</ul>
      <p><strong>Invoice total: {money(preview.amount_cents)}</strong></p>
      {invoice&&!unfinished?<div role="status"><p>{invoice.status==='PAID'?'Paid — admission records updated.':`Invoice ${invoice.status.toLowerCase().replaceAll('_',' ')} — sent to ${invoice.email}.`}</p>
        {invoice.url&&<p><a href={invoice.url} target="_blank" rel="noreferrer">Open existing invoice</a></p>}
      </div>:<><label>Recipient email <input type="email" value={email} onChange={e=>setEmail(e.target.value)} disabled={locked} style={{padding:12,maxWidth:'100%'}} /></label>
        <p><label><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)} disabled={locked}/> I reviewed the recipient and these unpaid admissions, including any payment made directly in Square.</label></p>
        <button type="button" disabled={locked||!confirmed||!email.trim()} onClick={()=>void send()} style={{padding:'12px 18px'}}>{sending?'Sending invoice…':unfinished?'Finish sending existing invoice':`Send ${money(preview.amount_cents)} invoice`}</button></>}
      <p>Card payment updates the original visits automatically. No new admission is created.</p></>}
    <button type="button" disabled={locked} onClick={()=>void load()}>Refresh invoice status</button>
  </section>;
}
