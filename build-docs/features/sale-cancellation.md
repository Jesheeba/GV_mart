# Sale cancellation + full refund (2026-12-02, owner)

## Purpose
- Today a sale can't be undone. Admin → Returns only logs a status. Nothing is reversed: money, stock, warranty, AMC, scheduled visits, points or incentives.
- New: cancel a whole sale after (or before) delivery. The full amount paid is refunded. The refund comes off Accounts in the month of cancellation. Every record the sale created is reversed or closed. The data is kept in Returns.

## Owner decisions (2026-12-02)
- Accounts: refund month (credit-note way). The original bill stays in its own month. "Sales returns" and "Refunds" are deducted in the month of cancellation.
- Flow: sales admin (or master) **requests**, and the master **approves** and records the refund. A master's own request can be approved in the same step.
- Incentives: **reverse**. A cancelled sale stops counting toward the salesperson's sales incentive and the referral bonus. Technician installation and delivery work that's already done stays paid.
- Pick-up: a **tick on each cancel**. When it's ticked, a technician pick-up job is created. When it isn't, the customer brings the product to the shop.
- Scope: whole-sale cancel only. Partial return and replacement come in phase 2.
- Refund (owner, 2026-12-02, later): **not automatic**. The app never moves money; it records the refund the master pays outside the app.
  - Refund = amount paid − deductions.
  - Deduction lines are usage, delivery/travel, installation, damage/missing, or other. Each has an amount and a note.
  - The sales admin proposes deductions; the master's figure at approval is final.
  - Deductions are **capped at the amount paid**: refund ≥ ₹0, and the customer never owes more after a cancel.
  - The refund is recorded **at approval** (method + reference) in the same step.
  - Deducted money is kept as income: it stays on the original bill, and only the rest is reversed.

## What a "sale" is
- `create_sale` makes up to 3 invoices (spare, product, amc) in one transaction. They share `customer_id` and exactly the same `created_at`, because `now()` is the transaction time. That pair is the sale key; no new link column is needed.
- Cancellable: invoices of type product, spare or amc that are **not** a technician service bill. A service bill is an invoice set as `invoice_id` on a completed ticket by `create_service_invoice`. Rent invoices are out of scope.
- An installation ticket completed by `create_service_invoice` has its `invoice_id` overwritten with the service bill. So the sale's own open tickets are the ones where `invoice_id` = a sale invoice, plus warranty tickets found via `warranty_id`.

## Architecture
### DB
- `sale_cancellations` (new). Columns:
  - `id`, `org_id`, `customer_id`, `sale_created_at`, `invoice_ids uuid[]`
  - `status` requested | approved | rejected
  - `reason` (required), `requested_by`/`_at`, `decided_by`/`_at`, `reject_reason`
  - `bill_total` = sum of the bills' `total`; `amount_paid` = sum of `amount_paid` (both snapshotted at approval)
  - `deductions jsonb` = [{type: usage|delivery_travel|installation|damage|other, amount > 0, note (required)}]; `deduction_total` ≤ `amount_paid`
  - `refund_amount` = amount_paid − deduction_total; `refund_method` (payment_method), `refund_reference`, `refunded_at`
  - `written_off` = bill_total − amount_paid (the unpaid balance)
  - `credit_note_no` (CN-0001, per org, given at approval), `credit_total` = bill_total − deduction_total (= refund + written off), `credit_gst` in proportion
  - The proposed deductions from the request are kept separately (`proposed_deductions`), so a master change can be seen
  - `gift_returned`, `pickup_ticket_id`, `points_restored`
  - Unique open request per sale. RLS: staff select only; writes go through RPCs.
- `returns` gains `cancellation_id`, `stock_action` (restock | service | null = not decided yet), `service_task_id` and `restocked_at`. Approval writes one row per invoice line.
- `invoices` gains `cancelled_at` and `cancellation_id`. Only the RPC writes them (the invoice write lock still applies).
- `warranties` gains `voided_at` and `void_reason`.
- `ticket_type` gains `pickup`. It's an enum change in its own migration file, applied first.
- RPCs (SECURITY DEFINER; org and role checked; invoices locked `for update`):
  - `request_sale_cancellation(invoice_id, reason, proposed_deductions, pickup, pickup_date, pickup_address_id)`
    - Allowed for master and sales_admin.
    - Rejects the request if the sale is already cancelled or has an open request, if it's a service bill, or if any of its tickets is `in_progress` (a technician is on site).
    - Notifies the masters.
  - `approve_sale_cancellation(id, deductions, refund_method, refund_reference, item_conditions, gift_returned)`, master only. It re-reads the current amounts, rejects deductions over the amount paid or without a note, then:
    1. Sets `cancelled_at` on every bill. Writes the credit note number and the refund and deduction values.
    2. Cancels open tickets and appointments of the sale: installation, delivery and warranty visits. Completed tickets stay as history.
    3. Voids warranties. Cancels the AMC contract (reusing `cancel_amc_contract` logic: tickets, appointments, `cancelled_at`).
    4. Stock:
       - Pick-up not ticked: the master chooses per line (see "Returned stock" below), and the stock action runs now.
       - Pick-up ticked: the return row is `approved` (awaiting the product), and the master chooses on "Mark received".
       - Gift returned: +1 gift stock (`gift_returned`).
    5. Points: restores redeemed points (+N, `restored_on_cancel`). Takes back the referrer's customer-referral points if the customer has no other paid, uncancelled bill.
    6. Referral bonus event qualified by these bills: voided if not yet paid. If already paid, the master is told.
    7. Cancels payment follow-up tasks and pending discount approvals. The quotation and lead are left as history.
    8. When ticked, creates the pick-up ticket (type `pickup`, date and address) and auto-assigns it the same way as delivery.
    - Refund method and reference are required when `refund_amount` > 0; a bank transfer needs a reference.
  - `reject_sale_cancellation(id, reason)`, master only.
  - `mark_return_received(return_id, stock_action, service_assignee, service_due_date)`, master only. Runs the stock action.
- Returned stock (owner, 2026-12-02). For each returned line the master is asked: **"Add to inventory"** or **"Needs service first"**.
  - Add to inventory: warehouse stock +qty, movement `sale_return` (ref = return row). The return row is `completed`.
  - Needs service first:
    - A task is created (`ref_type 'sale_return_service'`, ref = return row, title "Service returned <product> before restock"). The master picks the assignee (anyone, as with tasks today) and the due date.
    - The task works like any task. It can be completed, cancelled (reason) or moved to a follow-up date; that's up to them.
    - **Completed:** a trigger on tasks adds the stock (+qty, `sale_return`) once, and sets `restocked_at`. The return row becomes `completed`.
    - **Cancelled:** no stock is added (product not repairable / scrapped). The return row is `rejected` with the task's reason.
    - Restock happens once only, guarded by `restocked_at`.
- Guards: `record_additional_payment` and `record_upi_payment` refuse cancelled bills.
- Readers:
  - Outstanding (written-off balance disappears): `_sync_outstanding_tasks_for_org`, `report_customer_outstanding` (+ `_detail`), `close_outstanding_reminders_*`, `accountsFollowup.ts`, `customers.ts`, `sales.ts`. These exclude cancelled bills.
  - Period money reports: `report_kpi_tiles`, `report_pnl`, `report_sales_service`, `report_product_sales`.
    - The original bill stays in its month.
    - In the month of `decided_at`, two lines are deducted: "Sales returns" (credit_total, billed value) and "Refunds" (refund_amount, money paid out).
    - Deductions are kept as income and are shown as "Cancellation charges kept" (deduction_total). It's an info line only; nothing is subtracted for it.
    - Returned units are subtracted from product sales in that month.
  - Lifetime customer figures (`report_top_customers`, `report_customer_totals`, customer detail totals) exclude cancelled bills.
  - Incentives: `technician_attributed_sales` subtracts the cancelled subtotal in the cancellation month. Before that month is computed, the effect is automatic. After it's computed, the reduction lands in the next computed month. Check during build that the master can override it with monthly adjustments; if not, add an adjustment target.

### App
- Invoice page:
  - "Cancel sale" (master, sales_admin) opens a dialog. It lists all the bills of the sale, the amount to refund and the balance to write off. It has a reason field and a pick-up tick (date and address).
  - A pending request shows a banner.
  - A cancelled bill shows a CANCELLED stamp, the credit note number and date, and the refund. "Record payment" is hidden.
  - The credit note prints from the same page.
- Returns page: new **Cancellations** tab (pending, approved, rejected).
  - The master approves with the refund method, reference, "Add to inventory / Needs service first" per line (assignee + due date for service) and "Gift returned", or rejects with a reason.
  - Return rows show "Mark received" while they're waiting for the pick-up, and "In service" with a link to the task.
  - The old manual return form is unchanged.
- Sales list, customer detail and customer app: a "Cancelled" badge.
- Reports and Accounts: "Sales returns" and "Refunds" lines.
- Technician app: the job shows "Return pick-up" with the product list. It's completed without a bill.

## Impact map (what could break)
- `create_sale`: not changed.
- Invoice write lock: kept. All writes go through the new RPCs.
- `invoices_customer_referral_points` and automation triggers fire on `payment_status`. Cancelling never changes `payment_status`, so no "paid" events or WhatsApp messages go out.
- `audit_invoices` logs the cancel update, which is wanted.
- Reports parity tests (`reports.parity.test.ts`, `reports.opsResolutionParity.test.ts`) must be updated for the returns line.
- Warranty readers (customer warranty list, expiry automations) must skip voided warranties.
- New ticket type `pickup`:
  - Every TS `Record<ticket_type, …>` map, the skill/duration derivation trigger, the technician completion flow (no bill) and the auto-assign engine.
  - Installation incentive credits only apply to `installation`, so pick-ups earn nothing (no incentive decided).
- `inventory_auto_draft_po` fires only on a stock drop. A restock never triggers it.
- `compute_incentives` flat rows are written once per period, so the incentive is reversed only through the attributed-sales function (see above).
- `customer_installed_products`: not created by sales, so not touched.

## Edge cases
- Unpaid or part-paid bill: refund = amount paid − deductions (can be ₹0, in which case no method is needed). The unpaid rest is written off and leaves Outstanding.
- Deductions larger than the amount paid are refused, with a message giving the maximum. Deductions are capped, so the customer never owes money after a cancel.
- Example: ₹20,000 bill, fully paid, deductions usage ₹2,000 + travel ₹500 → refund ₹17,500, sales returns ₹17,500, ₹2,500 kept as income.
- GST on the kept amount: shown as its own line. The owner's accountant confirms the treatment; the app doesn't decide it.
- Points were redeemed: the bill total already excludes the points' value. The refund is the cash paid and the points are given back.
- A payment is recorded while a request is pending: approval re-reads `amount_paid`, and the master sees the final refund before confirming.
- Two approvals at once: the row lock plus the status check make the second one fail cleanly.
- A ticket is in progress: the request is blocked with a message saying to finish or cancel the job first.
- AMC-only sale (Sell AMC): it cancels the contract and refunds.
- The referrer has already spent the points: their balance can go negative, which only blocks further redemption.
- A referral bonus has already been paid out: the bonus isn't clawed back automatically, and the master gets a notification.
- Bills of a test customer: same flow.
- Security: every RPC checks the role, the org and `p_org_id = current_org_id()`. EXECUTE is revoked from anon (default-privileges leak).

## Acceptance criteria
1. A sales admin can request a cancellation on a sale bill. A technician or customer can't, and a second open request is refused.
2. Only the master can approve or reject. Rejecting needs a reason.
3. On approval:
   - all bills of the sale are cancelled;
   - the credit note number is sequential per org;
   - refund = sum paid − deductions;
   - written-off = bill total − sum paid;
   - credit = bill total − deductions;
   - deductions over the amount paid, or without a note, are refused.
4. Open installation, delivery and warranty tickets and their appointments are cancelled, and completed ones are untouched. Warranties are voided and the AMC contract is cancelled.
5. "Add to inventory" lines go back to warehouse stock with a `sale_return` movement. "Needs service first" lines create a task: completing it restocks once, cancelling it never restocks, and a changed due date doesn't restock. With pick-up ticked, nothing happens until "Mark received".
6. Redeemed points are restored. The referrer's points are reversed when no other paid bill remains.
7. Payment follow-up tasks are cancelled. Outstanding and the outstanding task sync no longer show the bill, and "Record payment" is refused.
8. KPI tiles and P&L for the cancellation month show Sales returns and Refunds deducted. The sale's own month is unchanged.
9. A cancelled sale no longer counts toward technician-attributed sales for the cancellation month.
10. The pick-up ticket is created with the chosen date and address, and is completed without a bill.
11. One `returns` row exists per line, linked to the cancellation and visible on the Returns page.
12. The invoice page shows the CANCELLED stamp and credit note, and the credit note prints.
