# Feature: service-cancelled-columns (Service > Cancelled table)

## Purpose
In the Cancelled list the owner wants to see what was cancelled, why, by whom and when. Booking details are not needed there.

## Scope (owner 2026-12-21)
- Only the **table view** with the **Cancelled** chip selected. Other chips and Kanban do not change.
- Columns: Ticket · Customer · Type · **Product** · **Cancellation reason** · **Cancelled by** · **Cancelled on**.
- Removed here only: Complaint, Priority, Appointment, SLA.
- Also removed: **Technician**. Owner chose to drop it: cancelling clears the appointment's technician, so it would always read "Unassigned".
- Customer sub-line shows only the area here, because product has its own column.
- No DB change.

## Data
- `service_tickets.cancellation_reason / cancelled_at / cancelled_by` are already in the list (`*`).
  - Both cancel paths set all three: `cancel_service_ticket` and the AMC contract cancel, which writes the reason "AMC contract cancelled: …".
- Canceller name: `cancelled_by_profile:profiles!service_tickets_cancelled_by_fkey(full_name)` is added to `TICKET_SELECT`.
  - The FK is named explicitly because service_tickets has several FKs to profiles.
  - Readable by staff (`profiles_select_staff`). Verified live: 200.
- Product: `products.name`, else `unlisted_product_name`.

## Impact map
- `services/service.ts`: `TICKET_SELECT` gets one hinted embed. Every `listTickets`/`getTicket` caller receives one extra nullable field, and nothing reads it except this table.
- `TicketsListPage.tsx`: `cancelledMode` headers, grid and cells. New helper `lib/cancelledTicketCells.ts`. i18n `en`/`ta`: 3 keys.

## Edge cases
- Missing reason, product, canceller or time: `—`.
- Canceller's profile deleted: FK is `on delete set null`, so it shows `—`.
- Long reason: 2 lines, with the full text in the tooltip.

## Acceptance criteria
1. Cancelled chip shows exactly the 7 columns above. Other chips are unchanged.
2. Product, reason, canceller name and cancel date/time show (IST).
3. Unlisted product name is used when there is no product.
4. Missing values show `—`.
5. The query names the `cancelled_by` FK explicitly.
