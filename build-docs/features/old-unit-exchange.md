# B — Old-unit exchange on the bill + collection on delivery (2026-12-02)

## Purpose
Take the customer's old unit as part payment, and make sure it actually comes back to us.

## Flow
1. **New Sale** (any sale; prefilled "yes" when the conversion said the customer will hand it over): **Old unit exchange** — description (brand/model, free text since it may not be ours), serial (optional), condition (Working / Not working / Parts only), exchange value.
2. Exchange value ≤ Settings "Max exchange value %" of the product bill for sales staff; a master may exceed (server-enforced).
3. Bill: GST on the full new-product price; exchange value shown as its own line and taken off the payable after tax (D4, accountant to confirm). Payment, follow-up and cheque rules work on the reduced payable.
4. **Delivery trip**: the delivery task gets **"Collect old unit"**. The delivery technician must choose **Collected** (photo required) or **Customer kept it** (reason) before finishing the job.
5. Collected → the unit enters Used stock (C) as "Received". Customer kept it → master notified (the exchange was already given — recover it or bill the difference).
6. Sale without delivery (counter sale) → the unit is collected at the counter; the same Collected/Kept step sits on the invoice page.

## Architecture
- `trade_ins` (sale invoice, customer, source ticket?, description, serial, condition, value, status awaiting_collection/collected/kept_by_customer, collected_by/at, photo, reason). One per sale (MVP).
- create_sale: `p_cart.exchange` block → validation + limit → trade_in row; invoice `exchange_value` deducted after GST (same place as redemption).
- Delivery ticket: `collect_old_unit` + trade_in link; RPC `record_old_unit_collection(trade_in, collected, photo?, reason?)` (assigned technician or staff).
- Invoice print: "Exchange: <description> −₹X".

## Edge cases
- Exchange above the cap by sales staff → refused with the cap shown. Exchange ≥ payable → refused (no negative bills).
- Bill paid by a cheque that bounces → the exchange stays (the unit is ours); only the cheque amount comes back as due.
- Delivery rescheduled → collection follows the task. Customer kept it → never silently lost: master notified + report.

## Acceptance criteria
1. The exchange line reduces the payable after GST; cap enforced for sales staff, master can exceed.
2. A delivery job can't be finished without Collected/Kept; Collected creates a Used-stock unit.
3. Kept → master notified; a report lists exchanges not collected.
