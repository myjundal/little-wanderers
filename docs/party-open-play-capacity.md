# Open Play limits on party dates

Active parties (pending, confirmed, or early-access hold) automatically adjust Open Play arrival capacity in Eastern time.

- Morning parties starting before 1 PM cap the 9 AM arrival window at four children and arrivals from 10 AM until the party ends at three children.
- Afternoon parties cap the 2 PM arrival window at four children and arrivals from 3 PM until the party ends at three children. Arrivals before 2 PM are unchanged unless a morning party also applies.
- Normal capacity is saved separately and restored when the last relevant party is cancelled, removed, or moved. A lower explicitly configured limit remains lower.
- Existing reservations, notes, slot status, total-person capacity, check-ins, and payments are preserved. An arrival window with reservations already at or above the new cap accepts no additional children.

The database triggers also handle new arrival windows and later party schedule changes. Historical windows remain unchanged. `20261216_party_arrival_lead_in_limits.sql` sets the current four-then-three rule; earlier migrations record the previous deployed rules.

Party-limited arrival windows now display a birthday-party notice on the public calendar and require an unchecked acknowledgment when customers reserve or reschedule. The server rechecks the slot's party-capacity marker and requires an acknowledgment for that exact slot before saving. Accepted acknowledgments are appended to the reservation notes with the arrival window and server timestamp. Changing the selected window resets the checkbox. If the party calendar changes before submission, the booking screen refreshes availability and asks for confirmation. Existing reservations are never marked as acknowledged automatically.
