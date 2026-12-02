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
# PLAN — Sale cancellation + full refund (2026-12-02)

Branch `feat/sale-return`. Worktree `_local_only/worktrees/sale-return`, base origin/main 6885298. The previous plan (audit gap fixes) is in git history.

## 1. Goal and scope
- Let the shop cancel a completed (even delivered) sale. The customer gets back the amount paid, less any deductions the master sets (usage, travel, installation, damage). The refund is deducted from Accounts in the month it happens. Everything the sale set up is undone: warranty, AMC, visits, stock, points, incentives and payment tasks. The record is kept in Returns.
- For: master (approves and refunds) and sales admin (requests).
- Out of scope (phase 2, after this ships):
  - partial return of one line or part of the quantity;
  - replacing a product, or swapping it for a different one;
  - cancelling technician service bills and rent bills;
  - WhatsApp messages to the customer.

## 2. Project memory respected
- DB writes only on "go apply". Each migration is rehearsed in a rolled-back transaction ending in RAISE. The enum file is applied and committed first.
- Invoice write lock (audit item 7): the new writes go only through SECURITY DEFINER RPCs.
- When a live function is redefined, the body is copied from the LIVE definition (`pg_get_functiondef`) and md5-pinned before applying.
- `DROP FUNCTION` re-grants execute. EXECUTE is revoked from anon on new functions.
- Worktree-only git. `database.ts` is hand-patched. Nothing goes to main without your word.
- D4 (2026-12-01) said the Returns page stays; this plan builds on it.

## 3. Feature
- `features/sale-cancellation.md` holds the design, impact map, edge cases and acceptance criteria.

## 4. Build order
| Step | What | Needs go apply |
|---|---|---|
| C1 | Dropped (2026-12-02): the pick-up is a task, so no enum change | — |
| C2 | Migration B: `sale_cancellations`, the new columns, the 4 RPCs, payment-RPC guards, outstanding readers. SQL tests for acceptance criteria 1–7, 10, 11 | yes |
| C3 | Migration C: report functions (KPI, P&L, sales/service, product sales, customer totals), attributed sales, voided-warranty readers. SQL tests for criteria 8–9 | yes |
| C4 | App: invoice page cancel dialog + stamp + credit note print; Returns "Cancellations" tab; badges; report lines; pick-up/service tasks. Vitest + tsc + build | no |
| C5 | Regression: full vitest suite, report parity tests, rolled-back SQL suite | — |

- Each step gets its own commit (`feat(sale-cancellation): …`) and stops for your review, the same as before.

## 5. Decisions (owner, 2026-12-02), see MEMORY.md
- Refund-month accounting; sales admin requests and master approves; incentives reversed; pick-up is a tick on each cancel.
