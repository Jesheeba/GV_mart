# service-override-bill-check

## Purpose
- The office "Override OTP" button (Ticket detail → `admin_override_visit_completion`) closed a technician's visit with no check that the bill had arrived. The bill is queued offline on the phone, so the override could leave a closed visit on a job with no bill, which is how a real bill gets lost (Neduncheliyan, 19 Dec).
- Owner, 2026-12-21: "yes block the office override OTP too".

## Architecture
- `admin_override_visit_completion` gets the same rule as `verify_visit_otp` (20270220100000): if `service_tickets.invoice_id` is null → raise `bill_missing`. It runs after the role/org/reason/visit/already-closed checks and before any write.
- Migration 20270228100000 = the live def (md5 8c35c9c6) verbatim plus that one check; it aborts if the live def or overload count changed. Rollback: `supabase/rollbacks/20270228100000_*`.
- App: `TicketDetailPage` `confirmOverrideOtp` onError shows `service.detail.overrideBillMissing` (en + ta) when the error has `bill_missing`, otherwise the old "Action failed".

## Impact map
- `admin_override_visit_completion`: only caller is `services/service.ts#adminOverrideVisitCompletion` → `useAdminOverrideVisitCompletion` → TicketDetailPage. Grants unchanged (authenticated, service_role; no anon).
- `service_visit_otps`, `service_visits`, `notifications` (service_delay): written only after the new check, unchanged otherwise.
- `verify_visit_otp`, `create_service_invoice`, offline outbox: not touched.
- Used 0 times so far, so no past data is affected.

## Edge cases
- Bill still on the phone (offline/stuck): refused; the office sees "ask the technician to open the app with data on". Nothing written.
- Bill landed: override works as before (bypass row with reason, `otp_verified` stays unset, duration + late alert).
- Visit already closed: still "already closed" (that check comes first).
- Technician or other org calls it: still refused as before.
- Genuinely lost phone/bill: office cannot close the visit until a bill exists; the job stays open, which is visible, instead of closed with no bill.

## Acceptance criteria
- AC1 Override on a visit whose ticket has no bill → error containing `bill_missing`; visit still open, no bypass row.
- AC2 After the bill lands → override succeeds; visit closed, bypass logged with reason, `otp_verified` not set.
- AC3 Existing refusals unchanged: already-closed visit, technician caller.
- AC4 Grants unchanged: authenticated + service_role execute, anon not.
- AC5 Office screen shows the bill-missing message (en + ta), not "Action failed".
