# Open Play reminders and changes

Owner authorized on December 5, 2026. Active reserved production visits are
eligible regardless of paid, unpaid, pending online, membership or free admission.
The GitHub workflow checks every five minutes and sends once the arrival start
is within 24 hours. Scheduler delays can make delivery later than the threshold.
Late bookings inside 24 hours are eligible on the next run. All email dates and
times are Eastern, with explicit dates so delayed runs never say "tomorrow"
incorrectly. Cancelled, checked-in, no-show, past and sandbox bookings are excluded.

The transactional email includes the arrival window, closing information, waiver
link and a **Change my reservation** button to the signed-in family dashboard.
Phone-only accounts must add an email in booking or the dashboard before an email
can be sent. Booking contact, household contact and verified booking-account email
are used in that order; missing email is included in the review count and skipped until an address
is added. Scheduled results expose counts only in GitHub logs.

`POST /api/open-play-reminders` requires a dedicated HMAC trigger credential,
production Vercel environment and an explicit boolean `dry_run`. GitHub secret
`OPEN_PLAY_REMINDER_TRIGGER_TOKEN` stores only that purpose-bound credential.
`dry_run: true` reads data without sending emails or creating reminder log rows.

`webhook_log` provider `open_play_reminder_email` records a deterministic UUID per
reservation and arrival start, a CAS sending lease, frozen email, first attempt,
provider ID and sent time. Simultaneous/repeated runs do not resend a sent email.
Uncertain submissions retry the same payload and Resend idempotency key within
23 hours. Changed recipient/details after a submission require review. Cancellation
and moves are rechecked before the provider call; a move to another start gets a
new reminder identity. A provider acceptance is not proof of inbox delivery.

The customer dashboard shows upcoming visits with a date/time editor and reminder
email. Moves update the original reservation and keep its guests and all online
payment/receipt fields. Uncommitted counter or membership quotes are recalculated
for the new date. Existing database triggers enforce capacity, duplicate windows
and private-party closures atomically; earlier closing needs acknowledgment.
Paid cancellation still uses the contact flow for payment review.

Validation: `node --test tests/open-play-reminders.test.mjs tests/open-play-reschedule.test.mjs`
and the existing Open Play, private-party and payment tests; TypeScript, ESLint and
production build.
