# Private bookkeeping on the existing site

Owner route: `/staff/ceo/bookkeeping`; access reuses the exact personal owner ID in revenue-access, rejecting other owners/admins/staff/kiosk identities. The screen, script and every JSON endpoint independently authorize access. Existing production database is not modified.

## Storage / credentials

Use a dedicated **private** Vercel Blob store in the existing Vercel Pro team, connected to Production only. No new paid plan. Blob remains usage billed under the existing plan; do not promise zero incremental cost. State and per-day pre-sync backups are AES-256-GCM encrypted; keep `BOOKKEEPING_ENCRYPTION_KEY` as a separate Production Secret. The read body ETag is matched against a fresh metadata HEAD; weak CDN prefixes are compared only for version equality, and writes use the strong HEAD ETag. A change between body and metadata reads fails closed. Strong ETag conditional writes and uncached private reads prevent lost updates across serverless instances. The Blob read/write token is server-only. Never expose it, access tokens, or blob URLs to clients. Do not put raw financial data in a public Blob store.

Production secrets: `BOOKKEEPING_BLOB_READ_WRITE_TOKEN`, `BOOKKEEPING_ENCRYPTION_KEY` (base64, 32 random bytes), `BOOKKEEPING_PLAID_CLIENT_ID`, `BOOKKEEPING_PLAID_SECRET`. Flags: `BOOKKEEPING_ENABLED`, `BOOKKEEPING_SYNC_ENABLED`, `BOOKKEEPING_EVALUATION_UNTIL` (explicit UTC timestamp). Use existing `CRON_SECRET`; never copy it to client code or logs. No preview financial secrets unless a separate owner-approved preview store is configured.

## One-time migration

After the dedicated private store and secrets are approved, run `scripts/bookkeeping-seed.mjs` with private source/review directories and cloud credentials. The script refuses to overwrite an existing state, checks the expected four Items, and uploads encrypted data only. Output contains counts, never keys or raw records. No new Plaid Item or bank call occurs. Restore test must decrypt the server-side read and compare counts before activation. Existing source artifacts remain private backups.

## Daily operation

Cron: `0 11 * * *`, once per day at 11:00 UTC (06:00 Eastern standard / 07:00 daylight time). Browser manual refresh is throttled to once per hour; it does not create connections. Background sync uses a ten-minute lease, re-reads before merging to preserve concurrent owner reviews, and commits source data/cursors atomically with ETags. A failed institution keeps its last successful data and displays its error; it is not changed to zero. Owner-only view displays bank-specific last sync and global errors. Daily backups are create-only, not overwritten. No automatic deletion/retention truncation yet; size limit fails closed at 15MB, so monitor growth and archive securely before reaching it.

Trial permissions: public trial documentation allows real-data projects but currently accessible developer Terms describe internal evaluation. Indefinite business production use is not independently confirmed. Initial daily sync is therefore an explicitly dated evaluation window, recommended seven days, and fails closed after `BOOKKEEPING_EVALUATION_UNTIL`. Display the configured deadline in the UI. Never imply perpetual free operating permission, auto-renew the deadline, or silently upgrade to paid access. Verify the accepted agreement / obtain Plaid clarification before extending ongoing service. Stored owner review remains available after sync stops. This is an evaluation ledger, not a closed financial ledger or filing service.

## Review behavior / limits

The imported 814 records stay unreviewed until a human confirms business purpose. Suggestions are not approvals. Purchases, repayment transfers, splits, personal-card owner funding and personal charges on business accounts are distinct. Currency, pending status, source corrections, partner reuse and unknown account ownership are guarded. Statement math is not transaction completeness; original statement reconciliation remains required. Incoming receipts/refunds and mixed personal-account repayments require a later linked accounting workflow and remain blocked from generic expense posting. CEO finance canonical reports are unchanged.

## Validation

12 tests cover review journal semantics, pending/unknown/currency guards, source invalidation, statement math, owner-only screen/script/data, origin and input validation, encrypted private Blob + ETag options, sync concurrency/throttling/no Item creation and cron authorization. TypeScript and scoped ESLint pass. Full build requires public Supabase URL/anon-key settings already present in the real Vercel project; local build uses placeholders only, not copied credentials. No real financial records appear in source, fixtures or git.
