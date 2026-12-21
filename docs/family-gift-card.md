# Consented saved gift-card admission

A private `webhook_log` record with provider `family-gift-card-consent` and key `production:<household UUID>` records the owner's verified caregiver consent, card/customer IDs, permitted people, and maximum daily admission. It contains no full card number. Staff cannot create or change consent through a public endpoint. Disable the record's `enabled` flag to stop new automatic payments.

Only an authenticated successful check-in POST triggers payment, after waiver and final admission pricing. Free/member/prepaid visits have nothing to debit. Unconsented people, fees above the daily cap, unavailable cards, inadequate balances, and conflicting iPad checkouts stop automatic payment. The existing global admission POS payment flag also applies.

The service freezes the exact unpaid family in the existing admission POS ledger, binds it to a `gift:<sale UUID>` marker, and freezes its consent/card/customer/amount in a separate `family-gift-card-payment` journal. Square order/payment idempotency keys remain within 45 characters. On an uncertain response, the same frozen order is read again before considering a debit, and a completed tender is verified without a second payment request. No GET or polling request initiates a payment.

The existing provider receipt verifier marks the exact check-ins paid. Existing signed payment webhooks send the owner gift-card payment email. A payment failure does not erase a successful check-in: staff see an explicit review/do-not-collect warning and the frozen checkout remains available for reconciliation. Direct customer email is not sent by this feature.

Operational recovery: never remove a pending journal or change its card/amount to retry. Reconcile its frozen Square order and sale first. If no payment exists and the checkout is closed, the existing staff-reviewed POS recovery can cancel the pending sale before a different tender is taken. Disabling consent does not reverse completed payments; a refund requires the existing explicit owner process.
