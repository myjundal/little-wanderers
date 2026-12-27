'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import FamilyStaffNotes from './FamilyStaffNotes';
import styles from './family-card-menu.module.css';

export default function FamilyStaffNotesQuickEdit({ familyId, familyName, onSaved, onCheckoutWithoutTime, checkoutDisabled = false }: { familyId: string; familyName: string; onSaved?: () => void; onCheckoutWithoutTime?: () => void; checkoutDisabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const menu = useRef<HTMLDivElement>(null);
  const menuButton = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => { if (open) dialog.current?.showModal(); }, [open]);
  useEffect(() => {
    if (!menuOpen) return;
    const outside = (event: PointerEvent) => { if (!menu.current?.contains(event.target as Node)) setMenuOpen(false); };
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') { setMenuOpen(false); menuButton.current?.focus(); } };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => { document.removeEventListener('pointerdown', outside); document.removeEventListener('keydown', escape); };
  }, [menuOpen]);
  return <>
    <div ref={menu} className={styles.container} onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setMenuOpen(false); }}>
      <button ref={menuButton} type="button" className={styles.trigger} aria-label={`More actions for ${familyName}`} title="More family actions" aria-expanded={menuOpen} onClick={() => setMenuOpen(value => !value)}>
        <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" focusable="false"><circle cx="5" cy="12" r="2" /><circle cx="12" cy="12" r="2" /><circle cx="19" cy="12" r="2" /></svg>
      </button>
      {menuOpen && <div className={styles.actions} aria-label={`${familyName} actions`}>
        <Link href={`/staff/families/${familyId}`} prefetch={false} onClick={() => setMenuOpen(false)}>Open family info</Link>
        {onCheckoutWithoutTime && <button type="button" disabled={checkoutDisabled} onClick={() => { setMenuOpen(false); onCheckoutWithoutTime(); }}>Check out without recording time</button>}
        <button type="button" onClick={() => { setMenuOpen(false); setOpen(true); }}>Edit flags &amp; notes</button>
      </div>}
    </div>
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
