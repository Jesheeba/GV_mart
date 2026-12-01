# PLAN — 2026-12-01: Sale delivery + customer GSTIN

Feature doc: `build-docs/features/sale-delivery.md` (architecture, impact map, edge cases, acceptance criteria).

## 1. Goal and scope
- Delivery option per product on New Sale (with Warranty, Installation): date, time, address, charge (₹0 default, on the invoice), description.
- Technician picks the product up at the office, then delivers; Delivery + Installation = one task.
- Optional customer GST number on the invoice.
- Out of scope: delivery incentives for technicians, a WhatsApp template per delivery, delivery on the technician on-site sale screen, rentals (already have their own delivery status).

## 2. Findings (origin/main b5b2900+)
- Installation tickets are created in `create_sale` with **no address** and assigned at once to a free on-duty technician, no date.
- Customers have no GST field; only the business GSTIN (`organizations.gst_no`) exists.
- `invoices` has no delivery/charge column; `item_type` is product/spare/gift.
- AMC visits already solve "future job, assign on the day" (`assign_due_amc_visits`, pg_cron) — reused as the pattern.

## 3. Project memory respected
- No DB write until the owner names it ("go apply"); migration + rollback + rolled-back SQL test ending in RAISE; md5-pin live `create_sale` first.
- Worktree only; Ponytail; every either/or = "Not set" dropdown where it is a choice (ticks stay checkboxes like Warranty/Installation).

## 4. Build order
1. D1 DB: enum value (own file) + columns + `create_sale` + pick-up RPC + daily job; SQL test (rolled back). → owner review, then "go apply".
2. D2 New Sale UI: Delivery tick, Delivery details card, summary/review charge, GSTIN field; lib tests.
3. D3 Invoice print + customer form GSTIN.
4. D4 Technician "Picked up from office" step + admin ticket labels/filters.
Each phase: tests → commit → push branch; main only on owner's word.

## 5. Open decisions (owner)
- Delivery-only task incentive for technicians: none for now?
- Should the customer get a WhatsApp message with the delivery date? (Not in this plan.)
