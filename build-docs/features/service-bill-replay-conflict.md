# Bill replay conflict (2026-12-21)

## Purpose
Neduncheliyan (ticket #4, 19 Dec) shows a Rs 0 bill although the technician entered a service charge and spares. The phone's real bill was refused (zero stock), a Copilot session then made a Rs 0 bill by hand, and any later replay of the real bill gets `already_completed`, which the phone treats as success and deletes. The technician's figures are then lost. Owner: "make sure this won't happen again".

Already fixed by 20270220100000: zero-stock refusal (S1) and OTP closing a visit with no bill (S2). This closes the last gap: a replay that does not match the bill on record.

## Architecture
- `create_service_invoice`, replay branch only (ticket completed, same technician). Compare the replay with the bill on record:
  - effective service charge (`p_is_chargeable` or rework → `p_service_charge`, else 0) vs `service_visits.service_charge`;
  - catalogue spares: `{spare_id: sum qty}` of `p_spares` vs `service_spares_used` rows whose spare has `added_by_technician is null`;
  - technician-added spares: line count + `sum(price*qty)` vs `service_spares_used` rows whose spare has `added_by_technician` set.
- Same → plain replay, as before. Different → no error (the bill on record is untouched), `conflict: true` in the result, and a `service_bill_replay_conflict` notification to `operation_admin` and `master` with the technician's figures (service charge, spares x qty, custom spares, discount, payment, amount paid). Same body twice is not inserted again.
- Why a notification and not an error: an error leaves the job failing on the phone until it is `stuck`, and the figures stay on one phone. The notification puts them on the server for the office, even on old app versions.
- No app change. No new table.

## Impact map
- `create_service_invoice`: only the replay branch + 9 variables; rest verbatim from live (md5 d3a01fb1 pinned). Grants kept by CREATE OR REPLACE.
- `notifications`: new type `service_bill_replay_conflict`, rows for role `master` (the master page lists only role = master rows) and `operation_admin`.
- `sync.ts`: unchanged; it ignores the extra `conflict` key.
- Not compared: installations (no money on the bill), payment method/amount (not stored per line). Listed in the alert.

## Edge cases
- Lines in a different order or one spare split over two lines: summed per spare → no conflict.
- Non-chargeable ticket: effective charge 0 on both sides.
- `p_spares`/`p_custom_spares` not an array: treated as empty. Bad spare id: unknown spare in the text; a malformed uuid errors as before.
- Custom spare names: cut to 80 characters in the alert.
- Another technician: still refused (unchanged).

## Acceptance criteria
- AC1: replaying the same bill (any line order) returns the same invoice, `conflict` false, writes nothing, no alert.
- AC2: replaying a different bill returns no error, `already_completed` + `conflict` true, and leaves the bill on record untouched.
- AC3: one alert each for operation_admin and master, with service charge, spare names x qty, custom spares, payment and amount paid.
- AC4: the same different replay again adds no duplicate alerts.
- AC5: a spare quantity difference alone is a conflict.
- AC6: another technician is still refused.
- AC7: one `create_service_invoice`; authenticated + service_role can execute, anon cannot.
