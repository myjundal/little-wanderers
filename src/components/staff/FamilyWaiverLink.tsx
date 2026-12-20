'use client';
import { useState } from 'react';

type Candidate = { id: string; parent_name: string; signature: string; signed_at: string; expires_at: string; children: { name: string; birthdate: string }[] };
export default function FamilyWaiverLink({ familyId, onLinked }: { familyId: string; onLinked: () => void | Promise<void> }) {
  const [items, setItems] = useState<Candidate[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [confirmed, setConfirmed] = useState<string | null>(null);
  const review = async () => {
    setBusy(true); setMessage(''); setItems([]); setConfirmed(null);
    try {
      const response = await fetch(`/api/admin/families/${familyId}/waiver-link`, { cache: 'no-store' });
      const result = await response.json();
      if (!response.ok || !result.ok) throw Error(result.error || 'Unable to review waivers.');
      setItems(result.items);
      if (!result.items.length) setMessage('No matching current signed waiver found. Check guardian contact details and children’s names and birthdays, or ask an owner for help.');
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Unable to review waivers.'); }
    finally { setBusy(false); }
  };
  const link = async (waiverId: string) => {
    setBusy(true); setMessage('');
    try {
      const response = await fetch(`/api/admin/families/${familyId}/waiver-link`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ waiver_id: waiverId, confirmed: true }) });
      const result = await response.json();
      if (!response.ok || !result.ok) throw Error(result.error || 'Unable to link waiver.');
      setItems([]); setMessage('Signed waiver linked.'); await onLinked();
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Unable to link waiver.'); }
    finally { setBusy(false); }
  };
  return <div style={{ marginTop: 12 }}>
    <button type="button" disabled={busy} onClick={() => void review()} style={{ minHeight: 44, padding: '10px 16px' }}>{busy ? 'Checking…' : 'Already signed? Find & link waiver'}</button>
    {items.map(item => <div key={item.id} style={{ padding: 14, marginTop: 10, background: '#fff', border: '1px solid #d5c6e8', borderRadius: 12 }}>
      <p><strong>Signed by {item.parent_name}</strong> · {new Date(item.signed_at).toLocaleString()}</p>
      <p>Signature: {item.signature} · Expires: {new Date(item.expires_at).toLocaleDateString()}</p>
      {item.children.map((child, index) => <p key={index}>{child.name} · Birthday: {child.birthdate}</p>)}
      <label style={{ display: 'flex', alignItems: 'center', gap: 10, minHeight: 44 }}><input type="checkbox" checked={confirmed === item.id} disabled={busy} onChange={event => setConfirmed(event.target.checked ? item.id : null)} />I checked the signed waiver and confirmed these are this family’s children.</label>
      <button type="button" disabled={busy || confirmed !== item.id} onClick={() => void link(item.id)} style={{ minHeight: 44, padding: '10px 16px' }}>Confirm &amp; link signed waiver</button>
    </div>)}
    {message && <p role="status">{message}</p>}
  </div>;
}
