# C — Used stock: per-unit tracking, refurbishment, resale (2026-12-07)

**Status (2026-12-08):** C1 DB built (`20270209100000_used_stock.sql`), rehearsal 54/54, NOT applied — waits for "go apply". C2 screens next.

## Purpose
Know exactly how many old units we hold, where each came from, what it cost us, and turn them into money (resale or spare parts).

## Owner decisions (2026-12-07)
- **Selling:** a quick **Sell** on the Used stock page (customer, price, GST mode, payment) makes a normal bill. New Sale is untouched (bill lines stay product/spare/gift — that list feeds 41 DB functions).
- **Warranty:** Settings "Refurbished warranty (months)", default 3, editable per unit when it's marked Ready.
- **Cancelled sale that took an exchange:** if we still hold the unit (received / refurbishing / ready) it is **returned to the customer**; if it's already sold / scrapped / stripped, the master gets a **task to pay the customer the exchange value** (see "Changed from plan").
- **Stripping for parts:** pick spares + qty to add back to warehouse stock (no cost added).

## Flow
1. **In:** a trade-in marked **Collected** (phase B) creates a unit automatically (status Received, cost = exchange value). Walk-in buybacks: **Add used unit** (description / catalogue product, serial, condition, price paid).
2. **Refurbish:** Start → add spares used (taken from warehouse stock at their cost price; refused if not in stock) → **Mark ready** with resale price + warranty months.
3. **Sell:** Sell → customer, price (prefilled), GST mode, payment mode + details, amount paid (+ follow-up date if part-paid) → a bill "Refurbished <unit> (SN …)", warranty until date on the unit. Cheque/payment follow-up/outstanding rules apply as for any bill.
4. **Scrap** (reason) or **Strip for parts** (reason + spares back to stock).
5. Every status change is kept as history (who, when, note).

## Architecture
### DB (one migration, C1)
- `settings.refurb_warranty_months` (default 3).
- `used_units`: source (exchange/manual), trade_in_id (unique), product_id?, description, serial?, condition, status (received/refurbishing/ready/sold/scrapped/parts_harvested/returned_to_customer), cost_basis, refurb_cost, resale_price, warranty_months, warranty_until, sold_invoice_id, sold_at, notes, created_by. One FK to each related table (no ambiguous embeds).
- `used_unit_events` (status history) and `used_unit_parts` (spares used / harvested, qty, unit cost).
- Trigger: trade_ins → collected ⇒ unit created (idempotent).
- RPCs (master / sales staff; ops for refurbish): `add_used_unit`, `start_used_refurbish`, `add_used_unit_parts`, `mark_used_unit_ready`, `sell_used_unit`, `scrap_used_unit`, `strip_used_unit`.
- `sell_used_unit` makes an invoice (type product, no stock lines) with GST via `_gst_amount`, payment fields (card/cheque checks + cheque clearance fire automatically through the existing invoice triggers), and payment follow-up tasks when part-paid (same rule as New Sale).
- Sale cancellation integration by **one trigger** on `sale_cancellations` status → approved: (a) a cancelled used-unit sale puts the unit back to Ready; (b) a cancelled sale with a trade-in: unit held → `returned_to_customer`; unit gone → master task "Pay <customer> ₹X for the exchanged old unit"; trade-in not collected → nothing.
### App (C2)
- **Used stock** page (Inventory menu): status tabs with counts, value held (cost + refurb), age; Add used unit; unit panel with history, parts and the actions above; Sell dialog (shared PaymentModeFields).
- Bill page: "Refurbished <unit> (SN …) · warranty until …" line for a used-unit bill.
- Settings: refurbished warranty months.
- Reports on the page: units in per month, held now by status + age, sold margin (price − cost − refurb).

## Impact map
- trade_ins (phase B): new AFTER UPDATE trigger only.
- sale_cancellations (other session): two AFTER UPDATE triggers; their functions + refund rule untouched.
- inventory: refurb parts −, harvested parts + (warehouse, spares only).
- invoices: used-unit bills have no invoice_items → item-based reports don't list them (revenue/GST totals do). Known limit.
- tasks: new ref_type `used_unit_exchange_payout`.

## Edge cases
- Part not in stock → refused. Unit already sold/scrapped → actions refused. Sell price ≤ 0 → refused. Double sell → refused (row lock).
- Trade-in collected twice / replayed → one unit (unique trade_in_id).
- Cancellation after the unit was refurbished: still returned (refurb cost written off, shown in history).

## Acceptance criteria
1. Collected trade-in ⇒ exactly one Received unit with its cost.
2. Refurb parts reduce warehouse stock and add to the unit's cost; refused when short.
3. Ready ⇒ Sell makes a correct GST bill, unit Sold with warranty-until; can't be sold twice.
4. Scrap / strip (parts back to stock) work and are final.
5. Cancelling a used-unit sale ⇒ unit back to Ready; cancelling a sale with an exchange ⇒ unit returned or payout task.
6. Page counts/value/margin match the units.

## Changed from plan
- Exchange value "added to the refund" → a master payout task instead: the sale-cancellation feature (other session) enforces refund = paid − deductions in a table rule and its approval function; changing either would rewrite another live, active feature. The task gives the same outcome without touching it.
- Unit returned to the customer also notifies the master (someone has to hand it back).
- Roles: add / refurbish / parts / ready = any office staff; sell / scrap / strip = master or sales admin.
