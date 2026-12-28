import { admissionDate, admissionTime, stayLabel } from '@/lib/admission-stays';
import { familyHistoryDays, type FamilyVisit, type FamilyReservation } from '@/lib/family-visit-history';
export type { FamilyVisit, FamilyReservation } from '@/lib/family-visit-history';

const visitDate = (value: string) => new Date(value).toLocaleDateString('en-US', {
  timeZone: 'America/New_York', year: 'numeric', month: 'short', day: 'numeric',
});
const cell = { padding: '10px 12px', textAlign: 'left' as const, borderBottom: '1px solid #efe6ff', whiteSpace: 'nowrap' as const };

export default function FamilyVisitHistory({ visits, reservations = [], error, reservationError, departureError }: {
  visits: FamilyVisit[]; reservations?: FamilyReservation[]; error?: string | null; reservationError?: string | null; departureError?: string | null;
}) {
  const days = familyHistoryDays(error ? [] : visits, reservationError ? [] : reservations);
  const visitDays = days.filter(day => day.visits.length).length;
  return <section aria-label="Open Play & visit history" style={{ marginTop: 16, border: '1px solid #eadfff', borderRadius: 16, padding: 14, background: '#fff' }}>
    <h3 style={{ marginTop: 0 }}>Open Play &amp; visit history</h3>
    {error && <p role="alert">{error}</p>}
    {reservationError && <p role="alert">{reservationError}</p>}
    {departureError && <p role="alert">{departureError}</p>}
    {!days.length ? !error && !reservationError && <p>No reservations or visits recorded.</p> : <>
      <p style={{ color: '#6d6480', fontSize: 13 }}>
        {reservationError ? 'Reservation count unavailable' : `${reservations.length} reservation${reservations.length === 1 ? '' : 's'} (including cancellations)`} · {error ? 'Visit count unavailable' : `${visitDays} recorded visit day${visitDays === 1 ? '' : 's'}`}.
        {' '}All times Eastern. One row per family per day. Duration requires recorded arrival and departure times.
      </p>
      <div style={{ overflow: 'auto', maxHeight: 400 }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 14 }}>
          <thead style={{ position: 'sticky', top: 0, background: '#faf7ff' }}><tr>
            {['Date', 'Open Play reservation', 'Actual check-in', 'Check-out', 'Duration', 'Visitors'].map(label => <th key={label} scope="col" style={cell}>{label}</th>)}
          </tr></thead>
          <tbody>{days.map(day => <tr key={day.date}>
            <td style={cell}>{visitDate(`${day.date}T12:00:00-05:00`)}</td>
            <td style={cell}>{reservationError ? 'Unavailable' : day.reservations.length ? day.reservations.map(reservation => <div key={reservation.id} style={{ marginBottom: 4 }}>
              <span style={{ textDecoration: reservation.status === 'cancelled' ? 'line-through' : undefined }}>
                <time dateTime={reservation.slot!.starts_at}>{admissionTime(reservation.slot!.starts_at)}</time> – <time dateTime={reservation.slot!.ends_at}>
                  {admissionDate(reservation.slot!.ends_at) !== day.date && `${visitDate(reservation.slot!.ends_at)} · `}{admissionTime(reservation.slot!.ends_at)}
                </time>
              </span>{' '}<small>({reservation.status.replaceAll('_', ' ')})</small>
              {reservation.child_count != null && <small style={{ display: 'block', color: '#6d6480' }}>
                {reservation.child_count} children / {reservation.adult_count ?? 0} adults
                {reservation.payment_status && ` · ${reservation.payment_status === 'covered' ? 'Included with membership' : reservation.payment_status === 'paid' ? 'Paid' : reservation.amount_cents != null ? `$${(reservation.amount_cents / 100).toFixed(2)} at counter` : reservation.payment_status.replaceAll('_', ' ')}`}
              </small>}
            </div>) : 'No Open Play reservation'}</td>
            <td style={cell}>{error ? 'Unavailable' : day.checked_in_at ? <time dateTime={day.checked_in_at}>{admissionTime(day.checked_in_at)}</time> : 'No check-in recorded'}</td>
            <td style={cell}>{error || departureError ? 'Unavailable' : day.checked_out_at ? <time dateTime={day.checked_out_at}>
              {admissionDate(day.checked_out_at) !== day.date && `${visitDate(day.checked_out_at)} · `}{admissionTime(day.checked_out_at)}
            </time> : !day.visits.length ? '—' : day.departed ? 'Departed · time not recorded' : 'Not recorded'}</td>
            <td style={cell}>{error || departureError ? 'Unavailable' : day.minutes !== null ? stayLabel(day.minutes) : day.visits.length ? 'Not available' : '—'}</td>
            <td style={{ ...cell, whiteSpace: 'normal', minWidth: 140 }}>{[...new Set(day.visits.map(visit => visit.person_name))].join(', ') || '—'}</td>
          </tr>)}</tbody>
        </table>
      </div>
    </>}
  </section>;
}
