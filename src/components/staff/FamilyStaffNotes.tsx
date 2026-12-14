'use client';

import { useEffect, useState } from 'react';

type Notes = { support_flag: boolean; concern_flag: boolean; support_notes: string; concern_notes: string; notes: string; updated_at?: string };
const empty: Notes = { support_flag: false, concern_flag: false, support_notes: '', concern_notes: '', notes: '' };

// Mount with key={familyId} so unsaved notes never carry over to another family.
export default function FamilyStaffNotes({ familyId, onSaved, initiallyEditing = false }: { familyId: string; onSaved?: () => void; initiallyEditing?: boolean }) {
  const [item, setItem] = useState<Notes>(empty);
  const [draft, setDraft] = useState<Notes>(empty);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [editing, setEditing] = useState(initiallyEditing);
  const [message, setMessage] = useState('');
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setFailed(false);
    void (async () => {
      try {
        const response = await fetch(`/api/admin/families/${familyId}/staff-notes`, { cache: 'no-store' });
        const result = await response.json();
        if (!response.ok || !result.ok) throw new Error(result.error || 'Unable to load private notes.');
        if (!cancelled) { setItem(result.item ?? empty); setDraft(result.item ?? empty); setMessage(''); }
      } catch (error) {
        if (!cancelled) { setFailed(true); setMessage(error instanceof Error ? error.message : 'Unable to load private notes.'); }
      } finally { if (!cancelled) setLoading(false); }
    })();
    return () => { cancelled = true; };
  }, [familyId, retry]);

  useEffect(() => {
    const refresh = () => { if (!editing) setRetry(value => value + 1); };
    const saved = (event: Event) => { if ((event as CustomEvent<string>).detail === familyId) refresh(); };
    window.addEventListener('focus', refresh);
    window.addEventListener('private-family-notes-saved', saved);
    return () => { window.removeEventListener('focus', refresh); window.removeEventListener('private-family-notes-saved', saved); };
  }, [familyId, editing]);

  async function save() {
    setSaving(true);
    setMessage('');
    try {
      const { updated_at: _updatedAt, ...body } = draft;
      void _updatedAt;
      const response = await fetch(`/api/admin/families/${familyId}/staff-notes`, {
        method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      });
      const result = await response.json();
      if (!response.ok || !result.ok) throw new Error(result.error || 'Unable to save private notes.');
      setItem(result.item); setEditing(false); setMessage('Private notes saved.'); onSaved?.();
      window.dispatchEvent(new CustomEvent('private-family-notes-saved', { detail: familyId }));
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Unable to save private notes.'); }
    finally { setSaving(false); }
  }

  return <aside aria-label="Private family notes" style={{ border: '2px solid #b4a1ce', borderRadius: 12, padding: 16, margin: '16px 0', background: '#faf7ff' }}>
    <strong>Staff &amp; owner only · Private family notes</strong>
    {loading ? <p role="status">Loading private notes…</p> : failed ? <p role="alert">{message} <button type="button" onClick={() => setRetry(value => value + 1)}>Retry</button></p> : <>
      {item.support_flag && <p><strong>◉ Support / accessibility</strong><br /><span style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{item.support_notes}</span></p>}
      {item.concern_flag && <p><strong>⚠ Attention / follow-up</strong><br /><span style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{item.concern_notes}</span></p>}
      {item.notes && <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{item.notes}</p>}
      {!item.support_flag && !item.concern_flag && !item.notes && <p>No private flags or notes.</p>}
      <button type="button" disabled={saving} onClick={() => { setDraft(item); setEditing(value => !value); }}>{editing ? 'Close editor' : 'Edit private flags & notes'}</button>
      {editing && <fieldset disabled={saving} style={{ display: 'grid', gap: 12, marginTop: 12 }}>
        <legend>Private flags &amp; notes</legend>
        <label><input type="checkbox" checked={draft.support_flag} onChange={event => setDraft({ ...draft, support_flag: event.target.checked })} /> Support / accessibility</label>
        <label>Support needed / communication preferences
          <textarea maxLength={2000} rows={3} value={draft.support_notes} onChange={event => setDraft({ ...draft, support_notes: event.target.value })} style={{ display: 'block', width: '100%', boxSizing: 'border-box' }} />
        </label>
        <label><input type="checkbox" checked={draft.concern_flag} onChange={event => setDraft({ ...draft, concern_flag: event.target.checked })} /> Attention / follow-up</label>
        <label>Concern details (date, facts, review link, follow-up)
          <textarea maxLength={2000} rows={3} value={draft.concern_notes} onChange={event => setDraft({ ...draft, concern_notes: event.target.value })} style={{ display: 'block', width: '100%', boxSizing: 'border-box' }} />
        </label>
        <label>Other private notes
          <textarea maxLength={4000} rows={3} value={draft.notes} onChange={event => setDraft({ ...draft, notes: event.target.value })} style={{ display: 'block', width: '100%', boxSizing: 'border-box' }} />
        </label>
        <button type="button" onClick={() => void save()}>{saving ? 'Saving…' : 'Save private notes'}</button>
      </fieldset>}
      {item.updated_at && <p><small>Updated {new Date(item.updated_at).toLocaleString()}</small></p>}
      {message && <p role="status">{message}</p>}
    </>}
  </aside>;
}
