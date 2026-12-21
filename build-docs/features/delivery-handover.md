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
- Sale cancellation: cancelled sale with a pending hand-over → hand-over cancelled; accepted → unit must come back via return (technician stock path) — checked in the impact pass.

## Edge cases
- Reassigned ticket after hand-over → hand-over follows the technician? No: void it, new hand-over to the new technician.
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
