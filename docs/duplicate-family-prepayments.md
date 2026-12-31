# Prepaid reservations on duplicate family records

The desk and every admission collection path now check for an online-paid reservation saved on a duplicate household. Matching requires a shared normalized email or phone with no conflicting populated contact fields, the same guardian's full name, and a unique full-name/birthdate match for every reserved child. The reservation must be paid, in the same Square environment, not cancelled, carry an order reference, and be for the check-in's Eastern calendar day.

The projection labels matching due visits prepaid without moving people, changing account access, editing signed waivers or rewriting receipts. It applies to historical views, Square/card/cash preparation, admission invoices, payment confirmation and consented gift-card collection. Multiple matching reservations or attendance on both family records stop collection for review. Missing and conflicting identity evidence never transfers payment coverage. Saved gift-card collection now runs the same prepayment guard before preparing a sale or debiting a card.

The owner-requested historical correction preserves original rows and verified provider payment evidence in `webhook_log` under `admission-prepayment-reconciliation`, keyed by check-in ID. Only the specifically verified due child visits were linked to their original reservation order and marked prepaid; attendance and occupancy were preserved.

Validation: focused prepayment, duplicate identity, Square POS, invoices, confirmation and gift-card tests; TypeScript; ESLint; production build. The duplicate regression includes historical visits, contact conflicts, mismatched birthdays, unreserved children, ambiguous reservations, duplicate attendance, lookup failures and unchanged source records.
