# Winter 2027 classes design preview

Prepared and approved for deployment on December 23, 2026. Paid registration remains closed.

The public /classes page replaces the December announcement and catalog with six winter programs, January and February sections, a featured confirmed Little Theatre & Tales card, and five non-bookable Coming Soon cards. Existing shared navigation, local fonts, and lavender/cream branding are retained. Program copy currently lives in the page source for design review; no class or customer database rows were created or changed.

The consolidated interest component keeps the existing /api/classes/january-interest endpoint, sign-in redirect, classes_2027_01_interest tag, normalized account email matching, idempotent upserts, suppression handling, and owner reporting. Its copy now covers upcoming classes generally. The old publication gate is removed so publishing January dates does not close the general list. No announcement publication or email dispatch was invoked.

## Verification

- Production read-only baseline and final comparison: the same 14 interest tags and 14 associated contact IDs remained intact. Private IDs were kept outside the repository and never displayed publicly.
- Existing interest/authentication, checkout, preregistration, series payments and staff access suite: 75 passed, including two additional regressions cover preserving fourteen contacts during repeated opt-in and accepting general interest after a January release (12 total interest tests).
- Changed TypeScript/TSX files pass ESLint.
- Browser preview: 6 program cards; 390px mobile viewport has 390px content width. Interest button preserves the original sign-in next URL. Desktop and mobile screenshots are under artifacts/.
- Screenshot previews use a mocked unsigned-in interest GET response, with no live opt-in POST or payment. Successful live sign-in/checkout was not exercised and no customer records were used for test writes.

## Before enabling registration or deployment

- The design was approved for deployment. Deploy only the informational page and existing general interest flow. No database migration, booking creation, payment request, or customer notification is part of this release.
- Connect the Theatre & Tales CTA to verified January sessions in the existing registration system after booking is explicitly enabled. The current registration catalog/term policy still targets December; January availability, four-class pricing, drop-in pricing, and additional-sibling pricing must be verified before opening checkout. Capacity has not been supplied and must not be invented.
- Move program promotion details into suitable existing administrative fields wherever practical when setting up real January sessions; this preview does not introduce an administrative editor or new schema.
- Spanish exact dates; Ballet/Music dates and times; Page to Stage/Art dates and times remain unconfirmed. Unprovided ages, prices and capacities are omitted.
- Existing January announcement tooling remains unchanged and sends only on its explicit owner action. Do not invoke publication merely to update the public page.

Release validation: all 75 targeted tests pass. Full lint encounters an existing `react/display-name` error in `tests/helpers/class-preregistration-harness.mjs` and an existing unused-variable warning in `tests/founding-membership.test.mjs`; neither file is changed by this release. Changed files pass ESLint.

Production build passed with public Supabase configuration only; privileged database, email, and payment credentials were excluded from the build environment.
