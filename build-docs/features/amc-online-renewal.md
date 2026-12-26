# Online renewal and payment (feature 7)

## Purpose
The customer renews from the WhatsApp message; a verified payment renews the AMC and issues the invoice without staff.

## Facts
- The app has no payment gateway. It has a UPI ID / QR, which cannot tell us that money arrived.
- Owner rule (2026-12-01): a renewal is never marked paid on the customer's word. This stays.

## Architecture
### 7a. Renewal page (no gateway needed)
- `/renew/:token`, no login, same pattern as `/rate/:token`: hashed one-contract token, expires 30 days after AMC expiry. Edge function `amc-renew`.
- Shows first name, product, plan, new dates, price with GST, UPI QR / pay button. "I have paid" (optional UPI reference) or "Call me".
- Either one puts the renewal task on today, at the top. Staff check the money and press Approve: `renew_amc_contract` creates the AMC and a paid invoice; the invoice goes out by WhatsApp.

### 7b. Automatic renewal (needs a gateway account)
- `amc_renewal_payments`: `id, org_id, contract_id, plan_id, amount, status (created | paid | renewed | failed | needs_review), gateway_order_id unique, gateway_payment_id unique, created_at, paid_at`.
- Edge function `payment-webhook`: checks the signature, then the amount against our own order, then renews and invoices in one transaction. Answers the same way to a repeated call. The browser's success page changes nothing.
- Amount and plan are fixed on the server when the order is made.
- `renew_amc_contract` shares one internal function with the webhook, so both create the same contract and invoice.

### Drop-off
- Page opened or payment started, not finished within the set minutes (default 30): task due today, marked "Started, not finished", assignee alerted once per attempt.
- No separate queue: every expiring AMC already has a renewal task, so nothing can fall between two lists. Staff finish it with the Renewal button.

## Impact map
- `invoices`, `payments.gateway_reference` (column already reserved), outstanding sync, sales KPIs: an online renewal is a normal paid AMC invoice; seller empty.
- `payment_method`: new value for online payments; check reports and closing screens that list methods.
- Gateway keys only in Supabase secrets. Router: public route before the login guard.

## Edge cases
- Paid twice, or paid after staff renewed: no second AMC; `needs_review` task to refund or adjust.
- Paid but renewal fails: money recorded, `needs_review` task, retry button.
- Wrong amount or unknown order: nothing renewed, alert.
- Payment confirmed late, after the drop-off alert: renews, closes the task.
- Plan price changed after the order: the paid price holds.
- Forwarded link: shows no mobile, address or history.

## Acceptance criteria
- AC1: verified payment gives one AMC, one paid invoice, a closed task and no more reminders.
- AC2: a repeated or forged webhook changes nothing. AC3: "I have paid" alone never renews.
- AC4: drop-off reaches My Tasks within 35 minutes, once. AC5: paid after staff renewal creates a review task only.
- AC6: a used, expired or invented link shows a plain message and no data.
