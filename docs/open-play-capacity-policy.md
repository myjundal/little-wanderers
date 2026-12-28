# Normal Open Play arrival capacity

Owner-approved defaults apply from December 29, 2026 in America/New_York:

| Arrival | Weekday | Saturday/Sunday |
| --- | ---: | ---: |
| 9 AM | 10 | 10 |
| 10 AM | 10 | 10 |
| 11 AM | 7 | 8 |
| Noon | 6 | 8 |
| 1–4 PM, each | 6 | 7 |
| Daily normal booking capacity | 57 | 64 |

These are normal arrival-booking limits, not simultaneous safety or legal occupancy limits. Unlimited play until the existing closing time, flexible arrival, prices and staffing are unchanged. Existing party lead-in/overlap limits, private-party blocks and holiday closures remain in force. Day-specific custom limits remain in place.

`20261228_open_play_capacity_57_64.sql` updates recognized legacy normal capacities on published future hourly slots and the saved restoration base on party-limited slots. It preserves all reservations, historical rows, closed/hidden windows, notes, total-person fields and custom values. New slots with an omitted capacity receive the date/time default before existing party triggers run; an explicitly supplied capacity is preserved as the normal value. The owner API uses the same schedule.

This change does not create a two-week automatic reversion or a monitoring job. The proposed observation period is reviewed separately; party counts and staffing remain operational decisions.
