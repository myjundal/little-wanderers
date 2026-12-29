# January 2027 Ballet registration

The owner requested opening Ballet on December 29: January 6, 13, 20 and 27,
Wednesdays at 4 PM, with $25 drop-ins, a $100 four-date series and a $90
additional sibling series. Established PreK+ Ballet settings are retained:
ages 3–5, drop-off, 45 minutes (4:00–4:45 PM Eastern), eight children per
occurrence and Ms. Nadia.

The additional sibling price requires another child in the same household to
have confirmed registrations for all four January Ballet dates, then selecting
all four for the next child. Each qualified sibling date costs $22.50. Partial
selections and drop-ins remain $25; unpaid, cancelled or incomplete sibling
registrations, Music/Theatre registrations and mixed-program four-date baskets
do not qualify. The historical Ballet 20% per-date discount explicitly excludes
these four January sessions, so it cannot stack with or replace the new policy.
Existing historical payments and Music/Theatre policies remain unchanged.

`src/lib/january-ballet.ts` releases only the four exact class IDs, titles and
start times. Shared date availability covers public catalog reads, customer
registration, pay-at-counter interest and verified Square checkout. Four
independent $25 Square catalog variations map to the dates without a shared
program key, allowing either drop-ins or the four-date purchase. Existing atomic
checkout holds enforce capacity; completed, verified payment confirms seats.
The public card and date cart state program-specific prices and ages.

No database schema migration is needed. Production setup receipts and before/
after snapshots are retained outside the repository. No live customer test
registration, charge or general-interest announcement is created.

Validation: 95 targeted checkout, registration, presentation, interest, series
payment, staff-access and Square webhook tests pass, including six new Ballet
regressions. Targeted ESLint and production build pass. The connected Square
plugin's non-persisting order calculation confirms $100/$90/$25 with zero tax.
