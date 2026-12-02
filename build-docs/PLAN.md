# PLAN — 2026-12-02: Service → Sale conversion, old-unit exchange, used stock

Feature docs: `features/service-to-sale.md` (A), `features/old-unit-exchange.md` (B), `features/used-stock.md` (C).

## 1. Goal and scope
When a customer would rather buy a new product than repair the old one, the job becomes a sale in one tap, the old unit can be taken in exchange, and every unit we take back is tracked until it is refurbished and resold or scrapped.
- Out of scope: technician billing products on site (the office keeps stock, discount, delivery, payment); repair-cost estimates (owner 2026-12-02: technicians don't know costs while working); customer-app self-service conversion; GST margin scheme for refurbished sales (later, after the accountant).

## 2. Findings (live + code, 2026-12-02)
- Spares on a visit are only a selection until the service bill: `create_service_invoice` is the ONLY place that deducts stock and completes the ticket. Converting before the bill needs no stock reversal.
- The only way today to end a visit without a bill is `cancel_service_ticket` (ops) → it looks like a cancelled job.
- Technicians can already raise a visit-linked enquiry lead (`leads.visit_id`, finder credit on win). Leads have product_id, qty, assigned_to (round robin), lost_reason.
- A sale links to a lead only through a quotation today.
- `returns` (ADM-37) is for items WE sold (needs our invoice), never touches stock, 0 rows — not reused.
- Stock is quantity-only (warehouse/van; item_type product/spare/gift); no condition, no per-unit tracking.
- 43 tickets live, 2 for products not in our catalogue (`unlisted_product_name`).

## 3. Decisions (owner asked for the smoothest flow; defaults chosen, editable in Settings where marked)
| # | Question | Default |
|---|---|---|
| D1 | Visit charge when converted | ₹0, nothing billed on site (a Settings fee can come later if wanted). |
| D2 | AMC / warranty tickets | Allowed, never blocked; ticket, lead and New Sale show "Active AMC/warranty on this product" and the master is notified. |
| D3 | Exchange value limit | Settings "Max exchange value %" (default 30% of the new product bill). Sales staff capped; a master may go above. |
| D4 | GST on exchange | GST on the full new-product price; exchange value taken off the payable after tax (same mechanism as referral-point redemption). Accountant to confirm before B goes live. |

## 4. Memory respected
- Check-before-build: reuses leads (round robin, finder credit, lost reason), New Sale, delivery + installation, tasks, notifications; no second sales pipeline.
- No DB write until "go apply"; md5-pinned re-issues (create_sale live 81a35e23…); rehearsals end in RAISE; worktree only; rollbacks in supabase/rollbacks.

## 5. Build order (each phase: doc → DB rehearsal → "go apply" → app → tests → commit → main on the owner's word)
1. **A — Convert to sale** (most of the value).
2. **B — Old-unit exchange on the bill + collection on the delivery trip.**
3. **C — Used stock: per-unit tracking, refurbishment, resale, reports.**

## 6. Open (owner/accountant later)
- Accountant confirmation of D4 before B goes live; refurbished-sale GST during C.
