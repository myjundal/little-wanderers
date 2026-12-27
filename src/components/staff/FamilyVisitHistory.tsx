import { admissionDate, admissionTime, stayLabel, stayMinutes } from '@/lib/admission-stays';

export type FamilyVisit = {
  id: string;
  person_id: string;
  person_name: string;
  checked_in_at: string;
  checked_out_at: string | null;
  checked_out: boolean;
};

const visitDate = (value: string) => new Date(value).toLocaleDateString('en-US', {
  timeZone: 'America/New_York', year: 'numeric', month: 'short', day: 'numeric',
});
const cell = { padding: '10px 12px', textAlign: 'left' as const, borderBottom: '1px solid #efe6ff', whiteSpace: 'nowrap' as const };

export default function FamilyVisitHistory({ visits, error }: { visits: FamilyVisit[]; error?: string | null }) {
  return <section aria-label="Visit history" style={{ marginTop: 16, border: '1px solid #eadfff', borderRadius: 16, padding: 14, background: '#fff' }}>
    <h3 style={{ marginTop: 0 }}>Visit history</h3>
    {error ? <p role="alert">{error}</p> : !visits.length ? <p>No visits recorded.</p> : <>
      <p style={{ color: '#6d6480', fontSize: 13 }}>All times Eastern. Duration uses recorded check-in and check-out times.</p>
      <div style={{ overflow: 'auto', maxHeight: 400 }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 14 }}>
          <thead style={{ position: 'sticky', top: 0, background: '#faf7ff' }}><tr>
            {['Date', 'Visitor', 'Check-in', 'Check-out', 'Duration'].map(label => <th key={label} scope="col" style={cell}>{label}</th>)}
          </tr></thead>
          <tbody>{visits.map(visit => <tr key={visit.id}>
            <td style={cell}>{visitDate(visit.checked_in_at)}</td>
            <td style={cell}>{visit.person_name}</td>
            <td style={cell}><time dateTime={visit.checked_in_at}>{admissionTime(visit.checked_in_at)}</time></td>
            <td style={cell}>{visit.checked_out_at ? <time dateTime={visit.checked_out_at}>
              {admissionDate(visit.checked_out_at) !== admissionDate(visit.checked_in_at) && `${visitDate(visit.checked_out_at)} · `}{admissionTime(visit.checked_out_at)}
            </time> : visit.checked_out ? 'Departure time unknown' : 'Not recorded'}</td>
            <td style={cell}>{stayLabel(stayMinutes(visit.checked_in_at, visit.checked_out_at))}</td>
          </tr>)}</tbody>
        </table>
      </div>
    </>}
  </section>;
}
