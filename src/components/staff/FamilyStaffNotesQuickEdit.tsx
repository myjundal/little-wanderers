'use client';

import { useEffect, useRef, useState } from 'react';
import FamilyStaffNotes from './FamilyStaffNotes';

export default function FamilyStaffNotesQuickEdit({ familyId, familyName, onSaved }: { familyId: string; familyName: string; onSaved?: () => void }) {
  const [open, setOpen] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { if (open) dialog.current?.showModal(); }, [open]);
  return <>
    <button type="button" aria-label={`Edit private flags & notes for ${familyName}`} title="Edit flags & notes" aria-haspopup="dialog" onClick={() => setOpen(true)} style={{ position: 'absolute', top: 8, right: 8, width: 30, height: 30, minHeight: 30, padding: 0, border: '1px solid #ded5e8', borderRadius: 8, background: '#fff', color: '#654879', fontSize: 22, fontWeight: 700, lineHeight: 1, cursor: 'pointer' }}>⋯</button>
    <dialog ref={dialog} aria-label={`${familyName} private flags and notes`} onClose={() => setOpen(false)} style={{ width: 'min(640px, calc(100vw - 48px))', maxHeight: '85dvh', overflowY: 'auto', border: '1px solid #b4a1ce', borderRadius: 16, padding: 20 }}>
      {open && <>
        <h2>{familyName} · Private flags &amp; notes</h2>
        <p>Shared with Family Management. Staff &amp; owner only.</p>
        <FamilyStaffNotes key={familyId} familyId={familyId} initiallyEditing onSaved={onSaved} />
        <button type="button" onClick={() => dialog.current?.close()}>Close</button>
      </>}
    </dialog>
  </>;
}
