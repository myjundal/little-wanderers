# January 2027 Theatre & Tales registration

The owner opened January Little Theatre & Tales registration on December 24,
2026, and confirmed a capacity of **8 children per occurrence**. The existing
winter preview supplies the approved schedule and prices: January 7, 14, 21 and
28, Thursdays 10:00–10:45 AM Eastern; ages 0–2 with caregivers; Meg Jabaily,
in partnership with Playhouse Theatre Academy.

Four independent dated sessions cost $30 each. Selecting all four costs $120.
After one child in the household has confirmed registrations for all four,
selecting all four for an additional child costs $100 ($25 per occurrence).
The first child's payment must finish before starting the sibling checkout.
Partial selections stay $30 per date. Unpaid interest, cancelled registrations,
another household, adult registrations, and dates split across multiple siblings
do not qualify. The server calculates and freezes the price before creating a
Square payment link. Verified full payment atomically confirms every selected
date; browser redirects never establish payment.

`src/lib/january-theatre.ts` identifies the four approved rows by ID, title and
exact start time. The public catalog, date cart, checkout and legacy registration
endpoint allow these January sessions in addition to the historical December
term. Other winter programs remain unavailable. The public Theatre & Tales
card links to `/landing/classschedule#class-date-booking`.

Production setup creates four $30 Square catalog variations without a shared
`program_key`: the existing checkout RPC must treat each date independently,
so a drop-in does not reserve or charge for the whole series. The existing
capacity locks and checkout holds enforce the eight-child limit. No schema
migration is necessary. Class and mapping IDs are captured in the setup receipt
outside the repository. No customer records or test payments are required to
set up the schedule.

The separate January announcement release is not published by this change.
Saving classes does not email the general interest list. The legacy minimum
enrollment cancellation workflow remains manually disabled; its previous
two-child policy has not been activated for this program.

Validation: 83 checkout, registration, class presentation, interest-list, series
payment, staff-access and Square webhook tests pass, including five January
regressions for exact prices, sibling eligibility, date restrictions and an
eighth-seat hold blocking a ninth payment. Changed application files pass
ESLint; production build passes with only public Supabase configuration.
