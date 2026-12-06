# Recognizing an approved prior membership visit

Billing activation normally requires an enrolled child's admission on or after
the membership consent date. A reservation or an accompanying adult does not qualify.

When the owner explicitly recognizes an earlier actual visit, store a separate
`membership_events` record with the ID from `approvedFoundingVisitEventId` and
action `founding_first_visit_authorization`. The personal owner's ID and role,
family, enrollment, environment, original consent timestamp, exact check-in ID
and timestamp, and reason must all be recorded. This is an owner-reviewed data
operation; no customer or staff approval endpoint is exposed.

The activation review verifies that the named attendance still belongs to a
currently enrolled child in that family and environment and has actually occurred.
Changing consent, the child, attendance, or the approval invalidates the exception.
The original consent and attendance remain unchanged. The earliest recognized
visit appears in the review, while billing still begins on the owner's activation
day. Existing saved-card, amount, and duplicate-subscription checks still apply.
Saving or reading this approval does not charge a card or start a subscription.
