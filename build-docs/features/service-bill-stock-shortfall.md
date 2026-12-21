# Service bill refused for zero stock (fix plan, 2026-12-19)

## Purpose
Technician jobs "come back" after they are finished (REVATHI, GUNAVARTHAN, Neduncheliyan, all on 19 Dec).

## Root cause (checked live, read-only)
1. `create_service_invoice` refuses the bill when neither the technician's van stock nor warehouse stock covers a spare ("insufficient stock for spare … (need n)"). Live: 163 of 171 active spares have warehouse stock 0, and no technician has any van stock. So almost every bill with a spare is refused.
2. The bill goes through the phone's offline queue. The OTP step is a live call and `verify_visit_otp` does not check for a bill, so the visit closes while the ticket stays open with no invoice. The job then shows again, and the real bill sits in the phone's queue, retried and then `stuck`.
3. A repair that sets the ticket to completed by hand makes it worse: the phone's next replay gets `already_completed`, returns OK, and the queue deletes the real bill.

## Changes
- **S1, migration: bill with a stock shortfall.** Van first, then warehouse, as now. If neither covers the qty, still bill. Take no stock (`stock_qty >= 0` is a check constraint, and no partial take). Write the invoice line and `service_spares_used` as normal, with no `inventory_movements` row. Notify `operation_admin`/master: "billed n x <spare> with no stock recorded, correct stock". This is the same pattern as technician-added spares.
- **S2, migration: OTP needs the bill.** `verify_visit_otp` raises `bill_missing` when the ticket has no `invoice_id`. Every OTP path already passes the Invoice step (`stepDone("invoice")`), and OTP is online-only, so no offline flow breaks.
- **S3, migration: drop the Copilot wrapper.** Rename `create_service_invoice_v20261114` back to `create_service_invoice`. It was applied live on 19 Dec as `20261219160500_recover_completed_ticket_invoice.sql`, which is untracked and unreviewed. After S2, "completed ticket without an invoice" cannot happen again.
- **C1, app: OTP step.** Before verifying, flush the outbox. If this visit's `service_invoice.create` job is still queued, failed or stuck, show its server error and don't call verify.

## Impact map
- `create_service_invoice`: every technician bill, AMC covered spares, rental, installations, custom spares, part payment, follow-up task. Only the stock branch changes; the body is otherwise copied verbatim from live (md5 pinned before apply).
- `verify_visit_otp`: OTP and admin-bypass completion. The admin bypass path (`otp_bypassed`) is separate and untouched.
- Reports: invoice lines and spares-used are unchanged. Stock reports will show fewer deductions, plus alerts for shortfalls.
- `sync.ts` / outbox: read-only use (status lookup).
- Stuck jobs: Neduncheliyan (ticket 420e836b, ₹0 hand-made invoice 47b5d2cc) needs a separate, named data fix.

## Edge cases
- Spare id not in the org: unchanged (price null → existing error path).
- A partial van balance (van 1, need 2): falls to warehouse as now; if the warehouse is short too, it is billed as a shortfall with no take.
- A replayed bill after S1 succeeds instead of failing. It is idempotent via the existing `already_completed` guard.
- Offline at OTP: unchanged; the OTP was already online-only.

## Acceptance criteria
- AC1: a bill with a zero-stock spare succeeds, makes the invoice line and spares-used row, leaves stock at 0 with no movement row, and makes one shortfall notification.
- AC2: van stock is still taken first; warehouse stock is taken when the van is short; the movement reasons are unchanged.
- AC3: `verify_visit_otp` with no invoice raises `bill_missing` and the visit stays open.
- AC4: the app shows the bill's error at OTP and does not close the visit while the bill is unsent.
- AC5: only one `create_service_invoice` exists after apply; its grants match before.
