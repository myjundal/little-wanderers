# January 2027 Music registration

The owner approved opening Music registration on December 28, 2026: January
4, 11, 18 and 25, Mondays at 9:30 AM Eastern; ages 0–2; eight children per
occurrence. The established Baby Music format remains 45 minutes (30 minutes
of guided music and 15 minutes of instrument free play), ending at 10:15 AM.
Existing instructor metadata is retained as Ms. Sabrina.

Prices match Theatre & Tales: $30 per drop-in, $120 for all four Music dates,
and $100 for an additional sibling purchasing all four Music dates after one
child in the household has confirmed all four. Eligibility is specific to the
same program: Theatre registrations cannot discount Music, and mixed baskets,
unpaid interest, cancelled registrations and partial Music selections do not
qualify. Server pricing allocates a qualified sibling's $20 reduction equally
across the four Music dates. The old Theatre pricing policy remains compatible
with existing checkouts; Music uses `january-series-sibling-v1`.

`src/lib/january-music.ts` releases exactly four approved class IDs, titles and
start times. The public catalog, customer date selector, legacy registration
and verified Square checkout use the existing shared availability policy.
Other unconfirmed winter programs remain closed. The public Music card now
shows dates, age, capacity, prices and the registration link.

Production setup creates four independent $30 Square variations and four
class rows, with no shared catalog `program_key`. The existing checkout RPC
can therefore reserve one drop-in or all four dates without double charging.
Capacity and completed-payment confirmation use the existing atomic holds and
receipt verification. No schema migration is required. Setup snapshots and
provider IDs are retained outside the repository. General-interest emails
are not published or dispatched by saving this schedule.

Validation: 89 targeted tests pass, including six Music regressions for full
and sibling payments, partial pricing, unpaid/cancelled records, cross-program
eligibility, exact release dates/prices and the eighth-seat hold. Changed
application/test files pass ESLint, and the production build passes with only
public configuration. Square's non-persisting calculation endpoint confirms
$120/$100/$30 with zero tax; no live customer test registration or charge is
created.
