# Campaign delivery

The send endpoint processes at most 25 contacts per request, yielding after about 30 seconds of delivery work. The campaign page submits the next batch automatically and shows the remaining count. Keep the page open until completion. If the page closes or a request fails, preview the remaining audience and choose Resume remaining recipients. Previously completed sends are excluded.

A compare-and-swap on the campaign update timestamp prevents concurrent batches. A request interrupted by the hosting platform leaves a lease that can be recovered after six minutes. A normal batch releases the lease immediately. Errors pause the campaign instead of marking it complete.

Every new send stores its exact sender, recipient, subject, HTML and provider idempotency key before contacting Resend. A retry replays this snapshot. The campaign/contact unique database index and sent status preserve completed deliveries indefinitely. Provider keys protect uncertain deliveries for 24 hours; automatic recovery stops at 23 hours. Queued legacy sends without a saved key also require provider reconciliation. Never clear those rows to force a resend.

Each recipient's current unsubscribe, bounce and complaint status is rechecked immediately before delivery. Staff and internal addresses remain excluded. A provider failure or a receipt storage failure stops the batch; do not mark uncertain sends as successful without provider evidence.

Validation: `node --test tests/campaign-delivery.test.mjs tests/campaign-members.test.mjs` covers bounded batches, continuation, concurrent acquisition, stale leases, opt-outs, provider failure, uncertain acceptance, expiry and transport retries.

Delivery also requires an HTTPS site URL on `www.thelittlewanderers.com` or `thelittlewanderers.com` before acquiring a lease. Localhost, preview deployments, credentials, ports and unexpected paths are rejected. Saved pending payloads must retain a production unsubscribe link before replay. When using an operations runner, supply the verified production origin explicitly; local development defaults are never suitable for customer mail.
