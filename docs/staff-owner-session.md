# Owner iPad login persistence

On registered iPads, a current `owner` may keep using or recover an open PIN
session after its original 12-hour expiry. This applies to primary and additional
owner roles. Staff, instructors and admins retain the existing expiry behavior.
An owner who forgets to clock out can use their PIN to recover the same timecard,
preserving its ID and original clock-in time.

PIN kiosk sessions still provide staff access, including when the account belongs
to the owner. This persistence exception does not enable owner-only controls.
Device revocation, inactive profiles, PIN-version changes, session revocation and
closed timecards still prevent access. Expired-session checks read current database
roles; removing the owner role restores the original session expiry immediately.

Both owner cookies use a rolling 365-day lifetime because browser cookies need a
finite expiry. The login and access endpoints renew the registered-device and
session cookies during owner use. The session bar also refreshes access every six
hours while visible and on return to the app. Clearing browser data or leaving the
app unused past the cookie lifetime requires PIN login/device setup again.

Manual **Log out & clock out** still closes the timecard and revokes the session.
There is no data migration and no automatic change to recorded work hours.
