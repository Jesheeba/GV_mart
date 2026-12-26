# Paid service schedule + Paid Service Due card (Customer Management Phase 4)

Status: BUILT on branch feat/customer-management, migration 20270317100000 NOT applied.

## Purpose
A customer who owns a product, wants service, and has no AMC or warranty cover gets a paid service every N months (spec Part D). Staff see who is due on the Paid Service Due card (spec Part A card 8) and on each customer's Existing products block.

## Design decision: the due is calculated, not stored (deviation from Section 0)
- Section 0 proposed a `paid_service_dues` table. Every Part D rule is either a time event (AMC or warranty ends, a due passes) or a change made somewhere else (ticket completed, AMC sold, want-service flipped). A stored table needs triggers on 4 tables plus a daily cron, and it goes stale when one is missed.
- Calculated from current data instead: one due per unit by construction (rule 3); an AMC or warranty hides it the same day and it comes back the day cover ends (rules 4, 5, 7); want service = No hides it (rule 6); completing a service moves it (rule 3). No cron, nothing to drift.
- Jobs are the existing service tickets (rule 8). The "Book service" button opens the existing New Complaint page for that customer.

## Rules (one function: `_paid_service_units(org, as_of)`)
Per active unit (`customer_installed_products`) of a non-test, non-archived customer:
- `interval` = category's `service_interval_months` (default 3, 1–24). Category = unit's category, else its product's category.
- **Status, first match wins:**
  1. `off`: want_service is not Yes.
  2. `amc`: an AMC for that customer is active today (not cancelled, start ≤ today ≤ expiry) on the unit's product, or on any product of the unit's category when the unit has no product. Per Section 0 decision 8, one AMC covers every unit of its product.
  3. `warranty`: same matching for a non-voided GV Mart warranty active today. [ASSUMED] every live warranty has free visits; all 3 live warranties do.
  4. `due`: a due date exists.
  5. `needs_first_due`: no service history, no purchase date and no staff first due. Staff are asked for one (rule 2).
- **Last service:** the latest completed ticket (paid, warranty, amc, installation or rework) for that customer on the same product (or the same category when the unit has no product). It completes at its latest visit end, else its last update, in IST.
- **Anchor:** the last service, else the purchase date, else the staff first due (used as-is).
- **Start:** the later of (a) the day want service became Yes (`paid_service_from`, set by trigger) and (b) the day after the last AMC or warranty covering the unit ended.
- **Due** = anchor + k × interval, with the smallest k ≥ 1 that is on or after the start. Months are always added to the anchor, so the day of month holds (29/30/31 clamp to the month end).
- After the start the due is fixed, so a missed service stays overdue and is never repeated (rule 3). Before the start there is no backlog (AC8).
- **Card `paidServiceDue`:** customers with at least one `due` unit whose due ≤ today + `settings.paid_service_due_window_days` (default 7, 0–60) [ASSUMED]. It includes overdue units.

## Data changes (migration 20270317100000; adds only)
- `product_categories.service_interval_months smallint not null default 3 check 1..24`
- `customer_installed_products.paid_service_from date`: set to today (IST) when want service turns Yes. Backfilled from created_at for want_service = true rows (live: 0 rows).
- `customer_installed_products.first_service_due date`: staff-entered; kept only while want = Yes, the purchase date is unknown and it is a staff unit.
- `settings.paid_service_due_window_days int not null default 7 check 0..60`
- `_paid_service_units` (invoker, no grants), `get_customer_paid_service(p_customer_id)` (definer, staff, own org)
- Re-issued (md5-pinned): `_customer_card_keys`, `_customer_card_facts` (adds the `paidServiceDue` card only; no column change), `save_customer_unit` (adds `p_first_service_due date default null`, so old app calls still resolve)

## Impact map
- Customers page cards: one new card. `customer_card_counts` and `customer_card_list` read the keys and facts unchanged; card count = list rows (AC2).
- Customer Data → Products: the unit dialog gets a "First service due" date when want = Yes and there is no purchase date. Existing products gets a Paid service column and a Book service link.
- Masters → Product categories: "Service every (months)" field. Settings → Customer profile: due-window field.
- Not touched: tickets, AMC, warranty, sales and lead flows, the WhatsApp `paid_service_due` reminder (a separate rule, RO only; aligning it is a later item, and no new sending per the spec).

## Edge cases
- Two units of the same product: each shows a due; one completed ticket moves both (tickets carry no unit link, same as the AMC decision).
- Ticket on an unlisted product (no product id): not matched.
- A rental invoice or cancelled sale gives no unit (Phase 2 trigger).
- Staff first due must be today to 2 years ahead; it is ignored once a purchase date or service exists.
- An AMC that is cancelled or expired brings the paid schedule back from the last service (rule 5), never earlier than the cover end.

## Acceptance criteria
- AC7: purchase 2026-10-10, no history, entered 2026-12-21 → due 2027-01-10.
- AC8: purchase 2024-03-10, no history, entered 2026-12-21 → due 2027-03-10, with no backlog.
- AC9: an active AMC on that product → status amc, not on the card; it returns after the AMC ends.
- Completed paid ticket on 2027-01-12 → next due 2027-04-12, and only one due.
- Missed due stays overdue (as-of moves on, due unchanged).
- want = No → off; Yes again → restarts from that day.
- Active warranty → warranty status, not on the card.
- No purchase date → needs_first_due; with a staff first due → that date.
- Interval 6 on the category → 6-month steps.
- AC1: 11 cards on the page (Location covers pinned and notPinned). AC2: card count = list total.
- Authorisation: anon is refused, another org's customer is not found, a technician is refused (same gate as Customer Data).
