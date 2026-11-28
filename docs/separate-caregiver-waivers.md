# Separate caregiver waivers

Family waiver status checks each required child against current, non-future signed records. Separate originals may cover different children; every child still needs coverage. Old versions, future signatures, missing children and expiration remain blocking. Family expiration is the earliest applicable child expiration, with permanent coverage preserved independently.

Production web deployment updates the check-in desk, family directory/detail, account waiver and reservation displays through their shared status helper. The original signatures, child lists, photo choices and timestamps are never combined or rewritten.

**Database deployment remains required:** apply `db/migrations/20261128_separate_caregiver_waivers.sql` in the authenticated Supabase SQL Editor. It changes only the installed check-in waiver predicate, retaining the current function signature and staff, payment, pricing, membership, duplicate and occupancy checks. The transaction refuses an unfamiliar installed predicate or multiple overloads. It is safe to repeat. Web deployment does not apply this migration. Until applied, the existing database check-in rule can still reject families covered by multiple separate waivers even when the display is completed.

Related-family merges preserve each distinct child's person ID and each caregiver's original covered children. Existing paid admissions and recorded checkout times remain unchanged. No new attendance, charges or refunds are inferred from a merge.
