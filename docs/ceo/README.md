# Executive reporting prototype

This additive feature reuses the existing private revenue policy, receipt calculator and admin application. It is disabled by default. Internal business plans, actual results, targets, source exports, screenshots and reconciliation notes belong in ignored `.private/`, never this public documentation.

The implementation provides partial management reporting behind disabled-by-default release flags. It includes closed-period facts, aggregate reports, a compact initiative register, operational logging and a hosted trigger adapter. It does not yet implement immutable target/report history, all financial integrations, or the expanded reporting-delivery contract. Do not deploy it as a completed management system.

## Code map

- `src/lib/ceo/`: date/period rules, typed report contract, deterministic metric calculators, validated private input, source reads, report storage, job leases/retries and opt-in owner failure alerts.
- `/staff/ceo` and `/api/admin/ceo`: existing personal-owner authorization required. Executive exports are aggregate JSON and private/no-store.
- `/staff/operations` and `/api/staff/operations`: authenticated staff checklists/issues. Private owner-time entries are excluded from staff reads.
- `/api/internal/ceo/tick`: strong dedicated bearer token plus explicit activation flags and private config.
- `20261210_ceo_command_center.sql`: additive schema/functions, service-role access only. No jobs or business data are inserted.
- `db/manual/ceo-scheduler.sql`: commented, unexecuted example; not an activation migration.

See [hosted private delivery](./SERVER_DELIVERY.md) for selected-file OAuth, durable delivery completion, scheduled synthetic acceptance, activation and rollback. The delivery adapter is implemented; server credentials and an observed scheduled acceptance run are still required before live operation.

## Validation

Run `node --test tests/ceo/*.test.mjs` for offline synthetic metric/API/Postgres tests. Existing revenue regressions must also pass. Run scoped ESLint, TypeScript and a Next production build with synthetic configuration. `node scripts/ceo/sample-reports.mjs` creates five offline synthetic reports in ignored `.private/ceo/samples`; it never reads production.

The backend reuses the application's service-role client. It is not a dedicated least-privilege read-only database credential. New reporting tables revoke browser-role access; source access remains a deployment hardening decision. Failed/capped source reads remain incomplete. No raw household evidence is returned in executive report exports.

See [the additive financial ledger](./FINANCE.md) for the separate financial-first view, immutable data revisions and synthetic samples. Executive preview and saved reports read the canonical financial ledger revision. Missing ledger data never falls back to the legacy close-input estimate; the legacy POST action returns 409. The archived close-input shape below is retained only as a reference for old records.

## Private inputs

Config is validated by `configSchema`. Targets are keyed `cadence:METRIC_ID`, private and ignored until approved. An optional private `cafe_extra_labels` list conserves totals when approved food labels move from `other` into `cafe`; the existing revenue parser is unchanged. The current config is not effective-dated and cannot satisfy target-history requirements yet.

Financial inputs follow `financeSchema` and apply to an exact closed period. All required monetary fields are safe integer cents; missing data is not zero. Required fields are `earned_net_cents`, `cogs_cents`, `operating_expenses_cents`, `financing_cost_cents`, `operating_receipts_cents`, `operating_payments_cents`, `debt_service_cents`, `opening_cash_cents`, `ending_cash_cents`, `capex_cents`, `owner_transfers_cents`, `financing_inflows_cents`, `tax_payments_cents`, `restricted_cash_cents` and `essential_monthly_cents`, plus period/source/verified/finalized metadata. `forecast` accepts up to thirteen weekly base/downside inflow/outflow entries. Do not mark inputs verified without source reconciliation.

Existing receipt totals must not be treated as complete accounting revenue. Instructor share, gifts, deferred service payments, unknown allocations, inventory timing and payroll require separate verified accounting definitions.

## Release and rollback

Before approval: complete requirements reconciliation, source definitions, target/report history, integration testing, actual-history reconciliation, private staging UI checks, hosted duration/load limits, provider read permissions, cost assessment and alert/retention policy. No secrets should be printed or copied into source.

A separately approved release would apply the additive schema to staging, configure server-only flags, validate private reads, then authorize reporting writes. Deployment and scheduler activation are separate approvals. The default values of `CEO_COMMAND_CENTER_ENABLED`, `CEO_COMMAND_CENTER_WRITES_ENABLED`, `CEO_REPORT_SCHEDULES_ENABLED` and `CEO_REPORT_ALERTS_ENABLED` are false; the database schedule flag is false. Changing planning inputs cannot activate schedules through the UI.

Rollback: disable all feature/trigger flags and unschedule only the approved executive-report trigger, retaining private records for audit. Existing booking/payment tables and customer communications are independent of this feature. Do not drop financial evidence as a rollback step. Review generation uses existing transactions and never rewrites payment dates, charges, refunds or invoices.
