# Unused admission credits

An owner can transfer an unused paid single-child Open Play reservation through
`POST /api/admin/admission/credits` with `reservation_id` and a reason. The server
verifies the original completed, unrefunded Square payment and checks that the
child has no attendance on the reserved date. It releases the reservation while
preserving its date, amount, payment IDs and paid status. No charge, refund, email
or attendance record is created by the transfer.

Credits are stored in the existing service-only `webhook_log` journal, with
provider `admission_credit:<environment>` and the household ID as its unique event
key. Each source reservation has one stable credit ID. Credits have no expiry and
apply once to the same child's next unpaid admission up to the credited amount.
Membership, included infant admission and already-paid visits do not spend them.
An admission costing more than the credit keeps the credit available for review.

QR and family check-in, payment confirmation and the shared payment desk apply
credits after normal pricing. The journal claims the exact check-in using a
compare-and-swap of its complete JSON document before marking that check-in
prepaid. Interrupted updates can finish from the saved claim on refresh; another
visit cannot reuse the credit. Existing launched payments are excluded from desk
application. A failed credit or provider check prevents another payment launch.

The prepaid check-in retains its fee and original Square order for accounting.
Revenue reporting moves that amount from the cancelled source reservation to the
actual visit, allocating the original receipt once. No schema migration is needed.
