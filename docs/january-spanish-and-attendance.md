# January Spanish and attendance-focused class management

The owner's December 29 poster confirms Juega en Español on January 11, 18
and 25, Mondays 10:30–11:00 AM Eastern, ages 2–4, drop-off, with Señora Lauren.
The three-class series is $75 and each drop-in is $25. Existing Spanish capacity
of eight children is retained. The poster's 30-minute duration and 2–4 age range
supersede the previous term's 45 minutes and ages 3–5. No Spanish sibling
discount was supplied or introduced.

Three independent $25 Square variations map to the new dated classes with
`program_key = null`. The shared availability policy explicitly releases their
IDs, titles and start times; server pricing enforces $25 per date. Verified
Square fulfillment confirms either one drop-in or all three dates atomically.
Production setup snapshots are outside the repository. Existing Music, Theatre
and staged Ballet class metadata are preserved. No migration, live customer
test registration, charge or general-interest email is required.

All four confirmed January programs now show an explicit full-series button
beside individual drop-in date checkboxes. Spanish has three dates; Music,
Theatre and Ballet have four. The series selector is unavailable if any date
is missing, full or already confirmed for the selected child. It never silently
turns a full-series action into a partial selection. Family prices remain
server-calculated under each program's existing eligibility policy.

Class Management now contains weekly rosters and attendance. Removed from this
page: class creation/editing/repetition controls, active/cancelled management
lists, announcement setup and instructor assignment panels. Schedule &
attendance uses the existing class check-in view: class and session filters,
registered children, Paid/Pay at counter labels, checked-in counts and check-in
actions. Weekly roster Open session selects that exact session in check-in.
Attendance/payment authorization and existing records remain intact. Staff's
existing walk-in family link and counter payment flow are retained.

Validation: 146 targeted checkout, registration, presentation, interest, series,
staff-access, roster, instructor, navigation, webhook and party tests pass.
Coverage includes Spanish $75 fulfillment and $25 drop-ins, eight-seat holds,
explicit series selectors, a full occurrence disabling a series purchase,
removed owner setup panels, session navigation and paid-only check-in actions.
Targeted ESLint and production build pass. Connected Square calculations verify
$75/$25 with zero tax without persisting an order.
