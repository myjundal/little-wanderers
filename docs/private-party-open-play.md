# Private party setting and Open Play availability

Owner/admin users get a **Private party · exclusive use 4–6pm** checkbox in All bookings & requests and Today's parties. Staff can see the private-party badge but cannot save the setting. Checking it closes Open Play at 4pm on the party's Eastern calendar date and blocks overlapping 4–6pm arrival windows. It does not change the party's price, invoice, payment, attendance, or customer notes.

The block is derived from `party_bookings.is_private` and its active status/date. Unchecking, cancelling, or moving a party releases/moves that block automatically; another private party on the old date can still keep it blocked. Manual `open_play_reservation_slots.status` values are never changed by this feature, so an owner's separate manual closure remains closed.

Existing Open Play reservations are never cancelled. The checkbox returns the overlapping families and links to their records, and existing private parties reload that list after a date move. A failed conflict read is explicitly shown as unavailable instead of reporting zero conflicts. Earlier arrivals see the 4pm closing in the reservation calendar and new confirmation email; a reserved arrival that actually overlaps the private period is told to contact the studio to arrange a change. No automatic change/refund/outreach is sent to existing families.

## Required activation order

1. Apply `db/migrations/20261112_private_party_open_play.sql` to the existing production database.
2. Verify the boolean column and service-only functions/triggers. The migration has been tested in isolated PostgreSQL, including direct customer write denial, existing reservation preservation, cancellation, date moves, DST, manual closures, and boundary overlaps.
3. Deploy the application change only after the schema is verified. Without the new availability source, new reservation requests fail closed rather than bypass the private-party check.
4. Mark existing private parties explicitly. In particular, the already identified December 11, 2026 party needs its checkbox enabled. Its previously manually closed 4–6pm slots remain closed; after the private flag is saved, the owner may explicitly change their configured slot status back to open while the derived private block remains active. This lets a later uncheck release them without reopening unrelated manual closures.

Production schema was applied and verified on November 12, 2026 after the owner unlocked the Mac. The required boolean column, two guard triggers, service-only availability function and anonymous access denial were verified. The existing 64 parties and 54 Open Play reservations were preserved. The application also integrates the newer public guest calendar and family booking tools; manual slot statuses remain separate from derived private-party blocks.

## Concurrency and access

A database guard rejects new, restored, or expanded reservations during a private period, including requests that passed an earlier browser/API check. Day advisory locks serialize reservation allocation against private-flag changes, date moves, and cancellation. Existing reservations may still be checked in, reduced, or cancelled. The guard runs before the existing household/slot capacity locks.

The owner endpoint validates authenticated role, boolean input, original flag, original start time, active lifecycle, and a compare-and-save predicate. Direct `anon`/`authenticated` changes to private flags (or movement/cancellation of a private block) are rejected by the database trigger even if old table-level grants exist. Availability helpers are service-only and public responses expose dates/closing times rather than private party identity.

Run `node --test tests/*.test.mjs`, `npm run lint`, and `npm run build` before release. No real customer signature, booking, payment, or email is needed for validation.

## January 24, 2027 morning exception

The owner authorized exclusive use for the existing 10am–1pm morning booking, with Open Play unavailable 9am–2pm and reopening at 2pm. This is a one-off start-time exception, not a new rule for other morning parties. The 3–6pm Syrus party remains shared. The application and `20261219_jan24_private_morning.sql` apply the same boundaries to current and future arrival windows; pricing, invoice state, and attendance are unchanged. Morning closures show reopening notices instead of an early closing time.


## January 3, 2027 earlier private play

The owner requested Open Play departure by 10:30 AM for this morning party. The private flag still blocks new arrivals from 10 AM–1 PM, with only 9–10 AM arrivals available beforehand. Those reservations require explicit agreement to the 10:30 AM departure, including members and reschedules. Existing 10 AM reservations remain active for owner outreach. The afternoon private party and other morning parties retain their existing hours. The party booking's 10 AM setup start and 1 PM end remain unchanged.

The owner subsequently closed the 1–3 PM gap for cleaning and rest. Those two arrival slots are manually closed, and January 3 no longer advertises a 1 PM reopening. Open Play operates only 9–10:30 AM; the former 10 AM reservation was moved to 9 AM after the owner confirmed customer agreement by email, preserving its identity, payment and party size. Other morning dates still reopen at 1 PM.
