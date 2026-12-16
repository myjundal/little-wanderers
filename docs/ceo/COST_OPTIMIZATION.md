# Reporting cost controls — review candidate, not deployed

Keep real measurements, source URLs, business results, usage records and audit
findings in ignored private storage. This document describes generic behavior.
No new service, dependency, schedule, subscription or paid API is required.

## Prepared changes

`report-content.ts` defines a separate, versioned content hash. It excludes only
the report generation clock, package delivery deadline, valid source fetch clocks
and the observation's closed-business-date clock. All values, exact periods,
source versions, missing/null data, source completeness/staleness, coverage,
definitions, approvals, reconciliation and unknown future fields remain hashed.
Invalid/absent source timestamps do not become valid timestamps by reuse.

Delivery compares the newest generated revision of the same report and exact
period, never an arbitrary older matching revision. A real A → B → A correction
therefore remains publishable. Original JSON/Markdown bytes, checksums and history
remain immutable. Clock-only changes update `latest.last_checked_at` and
`latest.latest_validation` under existing lease/conflict/readback safeguards.
The original file generation time is never rewritten. Failed or stale source
states are retained, not converted to successful freshness checks. Financial
payloads include the exact canonical ledger content hash used for calculation.

Consumers must distinguish index refresh, report generation, source fetch time
and source coverage. `latest_validation` is a new observation, not a newer
immutable report, reconciled close, approved target or financial transaction.
Legacy entries receive a content hash on the next actual publication; historical
entries are not retroactively rewritten or deleted. This does not stop source
reads or report calculations. The canonical index retains its complete history.

`scripts/ceo/compact-report-input.mjs` is an offline utility. With just an index
path it prints a compact current projection and history count. With an exact
key, start/end and original JSON path, it verifies SHA-256, actual/non-synthetic
identity, exact period and required metadata, then prints a reporting input.
All metrics and limitations remain present. Checksum/identity validation is not
a financial close or a freshness approval. Output explicitly requires freshness
review. The utility does not publish, fetch sources or change the canonical index.

```sh
node scripts/ceo/compact-report-input.mjs /private/index.json
node scripts/ceo/compact-report-input.mjs /private/index.json Financial_Performance/daily YYYY-MM-DD YYYY-MM-DD /private/report.json
```

## Next steps requiring separate implementation/release review

1. Publish a small current manifest separately, retaining immutable historical
   manifests and exact-period lookup. Do not remove history from the current
   production contract until all readers migrate and rollback is demonstrated.
2. Materialize deterministic report inputs once per source/config revision.
   Share an invocation's source snapshot across report calculations. Preserve
   correction windows, deletions, late refunds, retries and incomplete reads.
3. Use private durable document summaries keyed by source ID, revision/hash,
   effective dates, approval state, parser and summary versions. Check live
   metadata and amendment inventory before reuse; inaccessible or changed
   metadata invalidates reuse. A stable offer letter does not prove no amendment.
   Never assume a previous AI conversation is a durable cache.
4. Collect marketing once per exact period/source revision; reuse comparable
   baselines. Refresh provisional provider data with bounded correction windows.
   Unique-user/reach metrics still require provider period aggregation.
5. Bookkeeping already uses deterministic source-category hints and preserves
   approved same-transaction decisions while fingerprints match. Future merchant
   rules need explicit owner-approved scope, stable merchant/account/currency
   keys, effective dates, evidence and rule versions. Similar merchant names
   alone must not approve business purpose. Conflicts/new merchants, personal or
   mixed use, splits, refunds, transfers, pending transactions and discrepancies
   stay in review. AI is optional for explaining exceptions; never auto-post.

Before release, run CEO/finance/delivery, bookkeeping and revenue regressions,
TypeScript, scoped lint and a synthetic production build. Then test staging
unchanged runs, actual corrections, missing/stale sources, permission failures,
crashes, concurrent edits, retries and reader compatibility. Obtain founder
approval for production rollout; deployment may be automatic on a main push.
Rollback code only; retain evidence and all existing business safety controls.

Measure bytes fetched, source reads, new immutable uploads, index size, runtime,
scheduled AI runs and actual input/output usage before/after. Do not convert a
byte reduction into a token or dollar saving without measured billing evidence.
Targeted repository exploration and tests are preferred during development;
avoid unrelated refactors or delegation. Comprehensive release validation remains
required before production.
