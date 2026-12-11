'use client';

import { useEffect, useRef } from 'react';
import styles from '@/app/landing/waiver/waiver.module.css';

export type WaiverNotice = {
  kind: 'success' | 'incomplete' | 'error';
  message: string;
  details?: string[];
};

export default function WaiverSubmissionDialog({ notice, onDismiss }: {
  notice: WaiverNotice | null;
  onDismiss: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (notice && !dialog.current?.open) dialog.current?.showModal();
    if (!notice && dialog.current?.open) dialog.current.close();
  }, [notice]);

  return <dialog ref={dialog} className={styles.confirmation}
    role={notice?.kind === 'success' ? 'dialog' : 'alertdialog'}
    aria-labelledby="waiver-confirmation-title" aria-describedby="waiver-confirmation-message"
    onCancel={event => { event.preventDefault(); onDismiss(); }}>
    {notice && <>
      <p className={styles.eyebrow}>LITTLE WANDERERS</p>
      <h2 id="waiver-confirmation-title">{notice.kind === 'success' ? 'Waiver completed' : notice.kind === 'incomplete' ? 'Waiver not completed yet' : 'Waiver could not be confirmed'}</h2>
      <p id="waiver-confirmation-message">{notice.message}</p>
      {!!notice.details?.length && <ul>{notice.details.map(detail => <li key={detail}>{detail}</li>)}</ul>}
      <button type="button" className={styles.submit} autoFocus onClick={onDismiss}>
        {notice.kind === 'success' ? 'OK · view confirmation' : 'OK · back to waiver'}
      </button>
    </>}
  </dialog>;
}
