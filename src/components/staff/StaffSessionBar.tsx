'use client';
import { useEffect, useState } from 'react';
import { loadOperatorAccess, useOperatorAccess } from '@/lib/use-owner-dashboard-access';
import { startVisiblePolling } from '@/lib/visible-polling';
import styles from './StaffPortal.module.css';
export default function StaffSessionBar() {
  const { canUseOwnerDashboard, isInstructor, isKiosk, isOwnerKiosk, displayName } = useOperatorAccess();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!isOwnerKiosk) return;
    return startVisiblePolling(() => loadOperatorAccess(), 6 * 3600000, { immediate: false });
  }, [isOwnerKiosk]);
  if (!isKiosk || (!canUseOwnerDashboard && !isInstructor)) return null;
  async function logout() {
    setBusy(true); setError('');
    try {
      const res = await fetch('/api/staff/kiosk', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'logout' }) });
      const json = await res.json();
      if (!res.ok || !json.ok) throw new Error(json.error ?? 'Clock-out failed. Try again.');
      window.location.replace('/staff-login?clocked_out=1');
    } catch (e) { setError(e instanceof Error ? e.message : 'Clock-out failed.'); setBusy(false); }
  }
  return <div className={styles.session}>
    <div className={styles.sessionIdentity}>
      <strong className={styles.sessionName}>{displayName || 'Staff'} <span>· Signed in</span></strong>
      <span>{isOwnerKiosk ? 'Owner iPad login stays active until you log out' : 'iPad shift is active'}</span>
    </div><button disabled={busy} onClick={() => void logout()}>{busy ? 'Recording clock-out…' : 'Log out & clock out'}</button>
    {error && <p role="alert">{error}</p>}
  </div>;
}
