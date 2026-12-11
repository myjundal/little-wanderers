# Hosted private report delivery

The existing Vercel application is the runner. No active chat or local computer is needed after server authorization and activation. Server delivery remains disabled until the acceptance steps below pass. This code does not establish Google authorization by itself.

## Credentials and destination

Use a dedicated owner OAuth client, offline refresh token and **only** `https://www.googleapis.com/auth/drive.file`. Store the client secret and refresh token in sensitive Production environment variables, never source, logs, browser storage or ChatGPT connector credentials. The account must own the private destination and indexes. Select the existing folder **and each existing index** through Google Picker associated with this OAuth project; knowing their IDs is insufficient to grant access. New files created by the authorized app remain accessible to it. For a single owner, Google's [Personal mode](https://support.google.com/cloud/answer/15549945) binds authorization to the creator account and avoids the seven-day external Testing token expiration. Existing External projects cannot be converted to Personal mode; configure a new Personal project if appropriate. External Testing credentials are unsuitable for long-term unattended acceptance.

`CEO_DRIVE_FOLDER_ID`, `CEO_DRIVE_INDEX_ID` and `CEO_DRIVE_MARKDOWN_INDEX_ID` identify the actual destination. The JSON index is authoritative; the Markdown index is a readable companion. Create a separate private staging folder with a JSON index containing `{"latest":{},"history":[],"synthetic":true}`. Configure the corresponding `CEO_DRIVE_STAGING_*` variables. Production indexes must contain `synthetic:false`. Neither mode changes file sharing. Owner-only metadata must be verifiable or delivery fails closed.

## Scheduled staging acceptance

1. Apply the three additive reporting migrations in order. Verify RLS and revoked browser privileges, backup availability and disabled database schedules. They do not modify existing operations, payment or payroll tables.
2. Configure server OAuth and distinct staging IDs. Keep the live schedule and delivery flags false. Set `CEO_REPORT_MODE=staging`, `CEO_REPORT_STAGING_ENABLED=true`, a unique staging run ID and a fixed ISO timestamp in `CEO_REPORT_STAGING_AS_OF`.
3. The Vercel configuration registers `/api/internal/ceo/tick` at `*/15 * * * *`. Deploy it only after the staging configuration is saved. Native cron uses GET and the existing strong `CRON_SECRET`. Do not configure a conflicting dedicated bearer. The existing party reminder cron is unchanged. Vercel cron executes against Production, so this staging mode must use synthetic business inputs and the separate Drive destination.
4. Wait for an actual scheduled invocation. Retain the Vercel scheduled invocation timestamp, the `staging:<run-id>` successful run row, private uploaded JSON/Markdown checksums and readback, and matching authoritative index entry. Confirm the next scheduled invocation does not duplicate files or history. A manual HTTP call or mocked adapter test is insufficient.
5. Confirm actual source read permissions, duration, quotas, completed-period coverage and report limitations before live acceptance. Staging transport acceptance does not prove actual financial completeness or source correctness.

## Live activation and operation

After the accepted scheduled test, set `CEO_REPORT_MODE=production`, disable staging, enable command-center/write/report-schedule/Drive flags, and set `ceo_config.config.schedules_enabled=true`. Set an approved history floor using `CEO_REPORT_HISTORY_START`; bootstrap scans at most one missing historical day plus the latest completed day per tick and caps automatic history at one year. Daily facts are corrected within a bounded 90-day window. Missing dates and unavailable sources remain explicit.

The UTC dispatcher evaluates Eastern deadlines with DST: daily financial and operational 06:30, Monday business 07:30, Friday initiatives 08:00, monthly business on the 5th, expansion on the 15th, quarterly on the 10th, and the approved annual calendar. Generation begins 30 minutes ahead. Delayed invocations catch up and retain late status. Provider availability and Vercel scheduling are not an exact-time guarantee.

The global database lease serializes writers. Separate delivery leases, revision checks and publication state permit retry without losing undelivered snapshots. Immutable report files are verified by metadata checksum and exact readback before index replacement; filenames identify content revisions. The single server publisher must be the only automatic index writer. Preimage checks detect external edits, but Drive media updates are not treated as an atomic cross-system compare-and-swap. Markdown and JSON updates are not one transaction; consumers use JSON as authority.

A failed operation keeps the durable run ledger and retry backoff. Alert email is separately opt-in and sends only a generic owner notice, never metrics or provider errors. The synthetic transport path never reads live source systems. Actual exports omit customer/employee identifiers and raw statements; unknown financial close, payroll, cash, debt and target values remain unavailable rather than zero.

## Rollback

Disable the live schedule/Drive flags and the database schedule switch, then remove only the executive cron entry and redeploy. Preserve report files, source revisions, initiative records and run history. Revert the application release if necessary; do not drop reporting tables or restore the whole production database to undo an additive reporting release. The existing operational tables and party reminder schedule remain independent.

References: [Google offline OAuth](https://developers.google.com/identity/protocols/oauth2/web-server), [Drive scopes](https://developers.google.com/workspace/drive/api/guides/api-specific-auth), [Google Picker access selection](https://workspaceupdates.googleblog.com/2024/11/new-file-picker-method-for-pre-selecting-google-drive-files.html), [Vercel cron authentication](https://vercel.com/docs/cron-jobs/manage-cron-jobs).
