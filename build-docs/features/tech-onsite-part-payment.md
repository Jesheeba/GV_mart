# F8 Part payment on site (2026-12-02, owner)

## Purpose
A customer who can't pay the full amount on site blocks the job: the on-site bill is full payment only (or UPI at ₹0 until confirmed). Owner already chose on-site part payment on 2026-12-01 (payment-followup.md: "recorded, not built").

## Architecture
- `create_service_invoice` already accepts `p_amount_paid`. Re-issue it (live body, md5 pinned at build) with `p_payment_followup_date date default null`: when amount paid < total, a date ≥ today is required. Creates the same `invoice_payment_followup` task(s) as create_sale (creator = the technician; master copy). The existing "paid in full closes follow-ups" trigger already covers later payments.
- Payment step: "Amount collected" (default = total, editable, ≤ total). Below the total, a required follow-up date appears. The OTP/UPI rules are unchanged.

## Status / deviations (2026-12-04 build)
- APPLIED LIVE + merged to main 2026-12-04 (post-apply 10/10).
- The date is checked on the phone before the bill is queued: the bill goes through the offline outbox, so a server refusal would only show up as a stuck job. The server checks again.
- Within Rs 1 of the total counts as paid (same paise rule as create_sale).
- The amount / date are not kept in the visit draft; the technician re-enters them if the app restarts mid-invoice.

## Impact map
- create_service_invoice (big function: only the amount/date/task block is added, the rest is copied from LIVE), payment follow-up tasks, invoices payment_status, outbox payload (`service_invoice.create` + 2 fields; old queued jobs still valid), technician payment step, i18n.
- Technician cash-in-hand: the amount collected becomes the real cash figure (today it's assumed = total).

## Edge cases
- ₹0 collected = whole bill due (needs a date). More than the total → refused.
- UPI at ₹0 path unchanged (confirmed later by the office).
- A rework that is free → no payment step, unchanged.

## Acceptance
1. Pay less + date → invoice part-paid, follow-up task due that date for the tech + master.
2. Pay less without a date → refused (UI + server).
3. Paying the balance later closes the task.
