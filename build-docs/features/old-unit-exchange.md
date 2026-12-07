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

## Status
- B DB APPLIED LIVE 2026-12-04 (owner "go apply"): md5 pin 991b43d4… held, invoices/tickets unchanged, grants + no ticket FK checked, cap 30% in every org. New create_sale md5 **28a88aee7ec646f504d487ac2be83a2f**. Post-apply 22/22, leak clean.
- ORDER: apply the DB BEFORE the app — today's create_sale ignores an unknown `exchange` key, so the screens going first would bill without the exchange.
- Changed from plan: trade_ins has no FK to service_tickets (two ticket links → ambiguous embeds, 2026-12-02 lesson); photo on Collected is optional in the DB.
- Open: accountant to confirm D4 (GST on full price, exchange after tax). Sale cancellation (other session) doesn't yet know about exchanges — a cancelled sale keeps its trade-in; to handle in C or with that session.
- B SCREENS BUILT (see CHANGELOG). Photo on Collected not asked in the UI yet (DB column ready) — follow-up if wanted.
