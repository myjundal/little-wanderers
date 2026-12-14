'use client';
import { useEffect, useState } from 'react';

type Flags = { household_id: string; support_flag: boolean; concern_flag: boolean; preview?: string };

export function useFamilyStaffFlags(ids: string[], refresh = 0): { flags: Record<string, Flags>; error: string } {
  const key = [...new Set(ids)].sort().join(',');
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const refreshFlags = () => setRevision(value => value + 1);
    window.addEventListener('focus', refreshFlags);
    window.addEventListener('private-family-notes-saved', refreshFlags);
    return () => { window.removeEventListener('focus', refreshFlags); window.removeEventListener('private-family-notes-saved', refreshFlags); };
  }, []);
  const [state, setState] = useState<{ key: string; flags: Record<string, Flags>; error: string }>({ key: '', flags: {}, error: '' });
  useEffect(() => {
    if (!key) return;
    const controller = new AbortController();
    void (async () => {
      try {
        const allIds = key.split(',');
        const batches: string[][] = [];
        for (let index = 0; index < allIds.length; index += 100) batches.push(allIds.slice(index, index + 100));
        const rows = (await Promise.all(batches.map(async batch => {
          const response = await fetch(`/api/admin/families/staff-flags?ids=${batch.join(',')}`, { cache: 'no-store', signal: controller.signal });
          const result = await response.json();
          if (!response.ok || !result.ok) throw new Error('Private flags unavailable. Open family details to check notes.');
          return result.items as Flags[];
        }))).flat();
        if (!controller.signal.aborted) setState({ key, flags: Object.fromEntries(rows.map(row => [row.household_id, row])), error: '' });
      } catch {
        if (!controller.signal.aborted) setState({ key, flags: {}, error: 'Private flags unavailable. Open family details to check notes.' });
      }
    })();
    return () => controller.abort();
  }, [key, refresh, revision]);
  return state.key === key ? state : { flags: {}, error: '' };
}

export default function FamilyStaffFlags({ flags }: { flags?: Flags }) {
  if (!flags?.preview && !flags?.support_flag && !flags?.concern_flag) return null;
  return <p aria-label="Staff-only family notes" style={{ margin: '4px 0', fontSize: 12, lineHeight: 1.4, fontWeight: 700, color: '#756581', overflowWrap: 'anywhere' }}>
    {flags.preview || [flags.support_flag && 'Support / accessibility', flags.concern_flag && 'Attention / follow-up'].filter(Boolean).join(' · ')}
  </p>;
}
