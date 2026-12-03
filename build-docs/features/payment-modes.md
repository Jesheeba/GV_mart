# Payment modes: Cash / Transfer / Card / Cheque + cheque clearance (2026-12-02, owner)

## Purpose
Office billing offers exactly Cash, Transfer, Card, Cheque, each asking what it needs. A cheque is chased until the bank clears it.

## Owner decisions (2026-12-02)
- Office screens (New Sale, Sell AMC, Rent Out, Record Payment): Cash / Transfer / Card / Cheque. Technician on-site keeps Cash / Transfer / UPI-QR and also gets Card and Cheque.
- Cheque counts as paid when taken. A "Has cheque #… cleared?" task is due 3 days after it was taken, with Cleared / Bounced. Bounced puts the amount back as due and creates a payment follow-up task.
- Cheque task: creator + master (same rule as payment follow-up).
- Card: last 4 digits + machine reference number, both required.

## Fields per mode (same two columns transfer already uses, so the 6 save functions don't change shape)
| Mode | txn_id | payment_description |
|---|---|---|
| Cash | — | — |
| Transfer | transaction ID | description (unchanged) |
| Card | reference / approval no. | last 4 digits (exactly 4 digits) |
| Cheque | cheque number | bank name |

## Architecture
### DB
- `payment_method` enum + `card`, `cheque` (own file, commits first).
- Validation trigger (BEFORE INSERT/UPDATE) on `invoices` and `payments`: card/cheque must carry their two fields. Covers create_sale, sell_amc_plan(+_with_referrer, _onsite), create_rental, create_service_invoice without re-issuing them (each already stores txn_id/payment_description).
- `payments.payment_description` column; `record_additional_payment` re-issued (same signature) to store `gateway_reference = txn`, description — today it drops both (existing gap: later transfer IDs are lost).
- `cheque_clearances` table (invoice, payment row if a later payment, amount, cheque no, bank, taken_by, taken_at, status pending/cleared/bounced, decided_by/at, bounce_reason). Created by: a deferred trigger on invoices (cheque at billing; reads the final amount_paid at commit) and a trigger on payments (cheque as a later payment).
- Tasks `ref_type = 'cheque_clearance'`, due taken date + 3 days, for the taker + master copy.
- RPCs `mark_cheque_cleared(id)`, `mark_cheque_bounced(id, reason, followup_date)` (sales staff/master): cleared → tasks done. Bounced → invoice amount_paid − amount (status recomputed), tasks done, payment follow-up tasks (ref_type invoice_payment_followup) due the chosen date.
### App
- Shared `PAYMENT_MODES` + per-mode fields/validation in one place (`lib/paymentModes.ts`), used by the 4 office screens and the 2 technician screens (+ UPI there).
- Invoice page shows "Card ••••1234, ref …" / "Cheque #…, <bank>" and the cheque status.
- Task dialog: cheque task shows Cleared / Bounced (Bounced asks reason + follow-up date).

## Impact map
- 6 save functions untouched (validation by trigger); record_additional_payment re-issued (md5 pin). Offline technician queue: same payload fields.
- Payment follow-up feature: bounced cheque reuses its task type; the invoices "paid in full closes follow-ups" trigger keeps working.
- Reports grouping by payment_method get two new values.
- Customer app (booking detail) shows the method label: needs card/cheque labels.

## Edge cases
- Cheque for ₹0 collected → no cheque row/task. Cheque split across 2 bills of one sale → one row per bill, tasks per bill.
- Marking twice / after bounce → refused. Bounce larger than what's still paid (later refund) → reverses only what was paid by that cheque, never below 0.
- Card last 4 not 4 digits / missing reference → refused (UI + DB).

## Acceptance criteria
1. Office screens list exactly Cash, Transfer, Card, Cheque; technician adds Card, Cheque to Cash/Transfer/UPI.
2. Card needs last 4 + reference; Cheque needs number + bank; enforced server-side on every save path.
3. Cheque → task "Has cheque #… cleared?" due +3 days, creator + master.
4. Cleared closes it; Bounced reverses the amount, closes it, creates a payment follow-up.
5. Later-payment transfer/card/cheque details are stored.

## Status
- P1 DB BUILT, NOT APPLIED: `20270127100000_payment_method_card_cheque.sql` (enum, apply first) + `20270127100100_payment_modes.sql` (+ rollback). Rehearsal 27/27. Apply order: DB first (today's app never sends card/cheque), then the app.
- `_check_payment_details` takes the mode as text so it can be tested before the enum values are committed.
- P2 SCREENS BUILT 2026-12-03 (feat/payment-modes-ui). Cheque/card details: transfer/card/cheque reuse txn_id + payment_description; refund methods in the sale-cancellation form (other session) left as they are.
