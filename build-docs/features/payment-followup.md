# Payment follow-up task on a part-paid sale (2026-12-01, owner)

## Purpose
A bill created with less than full payment must get a follow-up date at billing, and become a task for the person who made the bill (and the master), so the balance is chased on a known date.

## Owner decisions (2026-12-01)
- Task to the bill's creator; if the creator is not a master, the master also gets a task (two tasks). Master = settings.default_accounts_owner_id, else the org's oldest active master (same rule as the daily outstanding sync).
- Separate per-bill task (not the daily one-per-customer task). It closes itself when that bill is fully paid. The daily customer-outstanding sync skips customers who have an open per-bill follow-up, so the same money isn't chased twice.
- Screens: New Sale. (On-site visit was also chosen, but on-site bills can't be part-paid today — full cash/transfer, or UPI at ₹0 until confirmed — so there is nothing to hook; recorded, not built.)

## Architecture
### DB (one migration, md5-pinned re-issues)
- `create_sale` (live md5 126851e2…): reads `p_cart.payment_followup_date`. After payments are allocated, for every invoice of this sale with a balance > 0: date required (≥ today IST) or the sale is refused; creates task(s) `ref_type = 'invoice_payment_followup'`, `ref_id = invoice id`, `due_date = date`, title "Collect ₹<balance> from <customer> — bill <no>", assignee = creator (+ master copy). A date sent for a fully paid sale is ignored.
- Trigger on invoices (AFTER UPDATE OF amount_paid, payment_status): balance ≤ 0 → open/rolled follow-up tasks for that invoice set `done`, reason "Paid in full".
- `_sync_outstanding_tasks_for_org` (live md5 3c5698c0…): does not OPEN a new customer-outstanding task for a customer who has an open per-bill follow-up (existing tasks untouched).
- Server-side inserts/updates run as the definer, so the client task guard (start-before-done etc.) doesn't block them; `assigned_by` = the bill creator.

### App
- New Sale payment step: when "Amount collected" < payable, a required **Payment follow-up date** (min today) appears; Continue blocked until set; kept in the draft; sent as `payment_followup_date`.
- Tasks list/detail: label "Payment follow-up" and a link to the invoice for this ref_type.

## Impact map
- create_sale (+ create_sale_with_referrer wrapper, unchanged signature). Quotation → sale uses the same page.
- tasks: new ref_type only; notify-assigned trigger fires for each new task (the assignee is told). Task-accountability guard: server-side only.
- invoices: new AFTER UPDATE trigger; record_additional_payment and any other payment path close tasks automatically.
- Daily outstanding sync: one extra skip condition.
- WhatsApp/automation: none (internal tasks only).

## Edge cases
- Fully paid → no date asked, no task. ₹0 collected → treated as part-paid (whole bill due).
- Sale makes several invoices (spare/product/AMC): payment fills them in order; one task per still-unpaid bill per person.
- Creator is master → one task only. No active master → creator's task only.
- Date in the past / missing on a part-paid sale → refused (UI + server).
- Later payment clears the bill → tasks close; partial later payment → tasks stay open (title keeps the original due amount).
- Old drafts without the date → asked again on the payment step.

## Acceptance criteria
1. Part-paid sale needs a follow-up date; fully paid doesn't ask.
2. Task(s) created due that date, for the creator (+ master when creator isn't master), linked to the bill.
3. Paying the bill in full closes its follow-up tasks.
4. Daily outstanding sync doesn't open a duplicate customer task while a per-bill follow-up is open.
5. Missing/past date refused server-side.

## Status
- P1 BUILT, NOT APPLIED: `20270124100000_payment_followup_tasks.sql` (+ rollback). Rehearsal 14/14. **Apply AFTER the app (P2) is live**: once applied, a part-paid sale without a date is refused, and today's app doesn't send one (the current DB ignores the extra field, so app-first is safe).
- Changed from plan: closing a task writes no "Paid in full" reason (task guard rule).
- Changed from plan: "part-paid" = more than ₹1 owed (screen + server), so paise rounding between the preview and the server totals never blocks a sale.
- P2 BUILT: payment step shows a required "Payment follow-up date" (min today) when >₹1 is left; kept in the draft; Generate re-checks (restored drafts / date passed). Task dialog: "Payment follow-up" box with "Open the bill" link.
- Deploy order: merge the app to main first (old DB ignores the date), THEN "go apply".
- APPLIED LIVE 2026-12-02 (owner "go apply" + "main"; app confirmed live first — NewSalePage chunk served the follow-up field). First attempt refused by the md5 guard: another session's 20270125160000 (audit small DB fixes) had re-created create_sale (mojibake dashes → now U+FFFD "�", cosmetic). Rebased on the live body (md5 212b4b6a…), re-rehearsed 15/15, rollback exercised, applied. New create_sale md5 **81a35e230c249eacb948109d7419d0fc**, sync md5 1bed97ea…. Post-apply test 15/15, leak clean.
