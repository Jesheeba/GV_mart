# Delivery hand-over — sold product handed to the technician (2026-12-21, owner)

Builds on sale-delivery (`tech_mark_delivery_picked_up`, `service_tickets.delivery_picked_up_at/by`). Live 2026-12-21: 0 delivery tickets.

## Purpose
- Record who in the office handed which unit (serial) to which technician, with both signatures, before a delivery leaves.
- Replace the technician's own "Picked up from office" tap.

## Today
- Product stock leaves the warehouse at sale (`create_sale`), not at pick-up. Stays that way.
- Pick-up = technician's own tap; screen-only gate (map screen not blocked); no serial check; no office record.
- Delivery-only jobs earn no incentive.

## Architecture
- `delivery_handovers` (ticket_id unique, technician_id, given_by, given_at, staff_sign_url, tech_sign_url, accepted_at, source `warehouse | technician_stock`) + `delivery_handover_units` (warranty_id, product_id, serial).
- `create_delivery_handover(ticket_id, units[{warranty_id, serial}], staff_sign, source)`: ops staff; units = the sale's delivered warranties; serial filled/confirmed through `set_warranty_serial` rules.
- `accept_delivery_handover(id, tech_sign)`: assigned technician; sets `delivery_picked_up_at/by` (existing columns, so admin screens keep working).
- Source `technician_stock` (only if he holds the product, needs D4 = all items): his stock −1, warehouse +1 (the sale already took it from the warehouse).
- `tech_mark_delivery_picked_up` → refuses when the ticket needs a hand-over (kept for old queued outbox calls: returns a clear error).
- Server gate: `verify_visit_otp` refuses to close a delivery ticket with no accepted hand-over (same pattern as `bill_missing`).
- App: admin ticket detail + "Deliveries due today" list on Technician stock → "Hand over" (serials, signature); technician job → "Accept products" with signature instead of "Picked up".
- Incentive for delivery-only jobs: D5.

## Impact map
- `create_sale` untouched. `set_warranty_serial` reused (technician-fill rule unchanged).
- `verify_visit_otp` re-issued from live (md5 pinned). `tech_mark_delivery_picked_up` re-issued.
- `deliveryPickUpPending` (services/technician.ts), `JobDetailPage`, admin ticket detail, outbox ops, i18n, `database.ts`.
- Sale cancellation: cancelled sale → hand-over voided, no stock move (Returns → Cancellations restocks). Open: sale cancelled while the delivery is in_progress (cancel_sale skips in_progress tickets).
- `_release_unstarted_jobs` (breaks, check-out, not checked in) re-issued: keeps a delivery whose products he accepted.

## Edge cases
- Reassigned ticket after hand-over → hand-over follows the technician? No: void it, new hand-over to the new technician. No stock moves (fix round 2026-12-22): the office collects the units (or he passes them on) and hands over again from the warehouse; no step C return for a sold unit.
- Serial already on another active warranty → refused (existing unique rule).
- Offline accept → outbox replay idempotent.
- Product not in his stock but source `technician_stock` chosen → refused.

## Acceptance criteria
1. Staff hand over the sale's delivered units with serials and signature; technician accepts with signature.
2. Picked-up time/by on admin screens comes from the acceptance.
3. A delivery ticket can't be closed without an accepted hand-over.
4. From technician stock: his count −1, warehouse +1, totals unchanged.
5. Reassign / cancel handled as above.

## Status
- Plan written 2026-12-21, awaiting owner approval + decisions.
- Step F built + fix round 2026-12-22, committed on feat/tech-stock-handover (not pushed): migration 20270315100000 + rollback + `tests/delivery_handover.test.sql` (NOT applied / NOT run). Decisions + one deviation (cancelled sale: no stock move, Returns -> Cancellations restocks) in MEMORY.md. Units include units sold without warranty (product only). Completion also gated by a trigger (create_service_invoice completes before OTP). D5 via `settings.delivery_job_pay` -> pending installation credit (trigger on completion).
- Open for owner: cancel_sale while a delivery is in progress (options in MEMORY.md); reassignment moves no stock (finding 1 option 1) to confirm; `_release_unstarted_jobs` pin is from migration 20270130130000, not checked against live.
- Known gaps: map screen opened directly is still not UI-gated (server refuses completion); the sale does not record which lines were ticked for delivery (all units listed).

- **LIVE 2026-12-26:** migrations 20270310100000-20270315100000 applied (one transaction each, registered), main c1bd8b9f deployed on Vercel. Own-stock switch OFF, delivery pay 0.
