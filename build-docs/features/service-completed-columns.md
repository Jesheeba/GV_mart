# Feature: service-completed-columns (Service > Completed table)

## Purpose
In the Completed list the owner wants results, not booking details. Complaint, priority, appointment and SLA are still on the ticket page. The new columns show how the job went: rating, Google review, money collected, time taken.

## Scope
- Only the **table view** with the **Completed** chip selected. Other chips and the Kanban view do not change.
- Columns: Ticket · Customer · Type · Technician · **Rating** · **Google review** · **Bill** · **Productivity**.
- Removed here only (still on the ticket detail page): Complaint, Priority, Appointment, SLA.
- No DB change, no migration.

## Data (read-only, one extra fetch, only while Completed is selected)
- `service_visits` where `ticket_id in (visible completed ids)`, in batches of 100 ids: `ticket_id, timer_start, timer_end, actual_duration_minutes, ratings(stars, created_at), service_spares_used(qty, spares(standard_time_minutes)), leads(id)`.
- `invoices` where `id in (tickets' invoice_id)`: `total, amount_paid, payment_status, cancelled_at`.
- `settings`: `review_link_min_stars`, `review_incentives_enabled`, `review_time_allowance_minutes`, `enquiry_time_allowance_minutes`. These are already loaded on the page.

## Column rules
- **Rating**: stars from the latest rated visit, e.g. `★ 4`. `—` if the customer has not rated.
- **Google review**: green dot if the latest rating is at least `review_link_min_stars`, meaning the customer was sent to the Google review page. Red dot if they rated lower or have not rated.
  - `ratings.google_review_clicked` is not usable: since 2026-12-19 every WhatsApp rating sets it to true.
  - We cannot know whether the customer actually posted a review on Google. Tooltip: "Sent to Google review".
- **Bill**: `₹ total`. Green `Paid` when `amount_paid >= total`. Red `₹X pending` otherwise, where X = total − amount_paid. `Cancelled` (grey) if `cancelled_at` is set. `No bill` (grey) when there is no invoice (AMC, warranty or free visit).
  - An installation ticket created from a sale links to the sale invoice, so it shows that sale's bill.
- **Productivity**: allowed time ÷ actual time, summed over the ticket's closed visits.
  - Allowed time is `computeAllowedDurationMinutes`, the same formula as the ticket page and technician screens: item standard times, else the ticket estimate, plus the review/enquiry allowances.
  - Actual time is `actual_duration_minutes`, else `timer_end − timer_start`.
  - Shown as `92%` with tooltip `50 min taken / 46 min allowed`. Green when ≥ 100%, red when below. `—` when there is no estimate or no closed visit.

## Impact map
- `TicketsListPage.tsx`: the table's headers, grid and cells switch when `primaryFilter === "completed"`.
- `services/service.ts`: new `listCompletedTicketExtras(ticketIds, invoiceIds)`. `TICKET_SELECT` is unchanged, so dashboards and other users of `listTickets` are untouched.
- `hooks/useService.ts`: new hook, disabled unless Completed is active.
- New pure helper `lib/completedTicketSummary.ts`, which turns visits + invoice + settings into the 4 cells. Unit-tested.
- i18n `en`/`ta`: new `service.table.*` keys.
- Risk: none to the DB. RLS already lets admins read visits, ratings and invoices (the ticket page reads them).

## Edge cases
- No completed tickets: the existing empty state.
- Extras still loading: skeletons in the 4 new cells only. Extras fail: the cells show `—`, and the base table still renders.
- Many completed tickets (hundreds): ids are sent in batches of 100, so no URL overflow.
- A revisit ticket with 2 visits: rating from the latest rated visit, productivity summed over both.
- Invoice with total 0: shows `₹0 · Paid`. `amount_paid > total` counts as Paid.

## Acceptance criteria
1. With Completed selected, the table shows exactly the 8 columns above. Every other chip keeps the old 8 columns.
2. A rated ticket shows its stars. An unrated one shows `—`.
3. The Google dot is green iff the latest stars ≥ `review_link_min_stars`.
4. Fully paid bill: green Paid. Part-paid: red pending amount = total − amount_paid. No invoice: `No bill`. Cancelled: `Cancelled`.
5. Productivity matches allowed/actual from the shared formula. `—` when there is no estimate.
6. Clicking a row still opens the ticket page.

## Known data gap (found 2026-12-21)
- Productivity is only as good as the allowed time. Live: most items have no `standard_time_minutes`, and completed tickets have `estimated_duration_minutes = null`. So the % is often `—` or very low (#2: 2 min allowed vs 55 min taken = 4%).
- The same allowed time drives the technician overrun badge, so this is not specific to this table. Fix in data (item times / type defaults), not in this column.
