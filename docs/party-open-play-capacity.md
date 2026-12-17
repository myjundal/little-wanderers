# Open Play limits on party dates

Active parties (pending, confirmed, or early-access hold) automatically adjust Open Play arrival capacity in Eastern time.

- Morning parties starting before 1 PM cap arrival windows from 9 AM through noon at four children, including windows before the party begins. The cap ends when the party ends if it finishes earlier.
- Afternoon arrival windows starting at 3 PM or 4 PM remain capped at three children when they overlap an active party.
- Normal capacity is saved separately and restored when the last relevant party is cancelled, removed, or moved. A lower explicitly configured limit remains lower.
- Existing reservations, notes, slot status, total-person capacity, check-ins, and payments are preserved. An arrival window with reservations already at or above the new cap accepts no additional children.

The database triggers also handle new arrival windows and later party schedule changes. Historical windows remain unchanged. `20261213_party_open_play_capacity.sql` records the original deployed trigger setup; `20261216_morning_party_arrival_capacity.sql` extends morning coverage and changes its limit to four.
