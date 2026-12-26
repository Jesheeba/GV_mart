# PLAN — Quotation builder (2026-12-26, APPROVED by owner)

Status: all 4 features BUILT 2026-12-26.

Branch `feat/quotation-builder` (from origin/main 8f99c29f), worktree `_local_only/worktrees/quotation-builder`. Clickable mockup: [quotation-builder-mockup.html](features/quotation-builder-mockup.html).

## 1. Goal and scope
- Sales staff build a detailed quotation: product with its spec list, price editable on the quote, quantity-only extra lines, inclusions, exclusions, terms, advance; any block can be switched off. It prints as a clean PDF.
- Extends the existing Quotations module. No second quotation module.
- **Out of scope:** recording an advance as money received (payments attach to invoices only), sending the PDF by WhatsApp (today's share is a text message), customer e-sign/accept, a Solar product line and per-product GST (see Q4), quote versions as separate PDFs.

## 2. What exists today
| Need | Today |
|---|---|
| Product/spare picker, "+ Add" (creates a catalogue item), ₹ discount with cap, GST choice, edit with reason + history, print, convert at quoted price | Built, reused |
| Editing the unit price | Not possible. The server always takes the catalogue price |
| Specs, qty-only lines, inclusions, exclusions, terms, advance, toggles, quote-only items | Missing |
| Product name on a quote | Read live from the catalogue, so a rename changes old quotes |
| Quote made from a lead without a customer | Prints a blank customer name (bug, fixed in feature 4) |

## 3. Project memory respected or changed
- **Changes** 2026-11-27 D2 ("discount in ₹, not a per-line price override"): the unit price becomes editable. Needs Q1.
- Kept: open-only edits with a reason and history; convert bills the quoted price; discount cap `settings.discount_admin_max`; products written by master only; no live DB write until the owner names it; worktree only; migration first, then app.

## 4. Features (build order)
1. [quote-line-pricing](features/quote-line-pricing.md): DB + server rules. Name/catalogue-price snapshot, price override, quote-only items, convert guard.
2. [quote-templates](features/quote-templates.md): product spec bundle and default clauses/advance in Masters.
3. [quote-builder-editor](features/quote-builder-editor.md): one full-page editor for New and Edit.
4. [quote-print](features/quote-print.md): PDF/print layout.

## 5. Decisions (owner 2026-12-26: approved with the recommendations; Q4: solar is only an example, nothing to build)
- **Q1 Does a lowered price count towards the discount limit?** Yes: price cuts + discount together stay within the limit. Otherwise anyone can skip the limit by typing a lower price. At a 10% limit, ₹2,000 off is allowed on items of ₹20,000 or more. Alt: price cuts are free, limit covers only the discount.
- **Q2 Quote-only items (typed, not in the catalogue).** Allowed on the quote; before converting to a sale each one must be matched to a catalogue item or added. Reason: a bill line needs a real item for stock, warranty and serial numbers. Alt: Quick Add always creates a catalogue item (today's behaviour).
- **Q3 Who can save changes back to the catalogue** (price, specs, clauses)? Master only, as product editing is today. Alt: sales admin too (needs a new server function).
- **Q4 Is solar a real product for you, or only an example?** The app has product lines RO/AC/Inverter/Battery and one GST rate for everything. Solar would need its own line and probably a different GST rate (confirm with your accountant). Recommend a separate feature before the first solar quote.

## 6. Main risks
- `create_quotation` / `update_quotation` are re-issued: copy from the live definition and pin md5 at apply. `create_sale` is NOT touched.
- An old browser tab must not wipe the new content: a field missing from the request means "keep what is stored".
- The app stores no MRP, so it cannot warn when a raised price goes above a printed MRP.

---

# PLAN — Technician stock + delivery hand-over (2026-12-21, APPROVED by owner)

## 0. Owner decisions 2026-12-21
- D1–D4, D6 = my recommendations. D5 = fixed ₹ per delivery-only job, amount set by master in Settings (owner 2026-12-22).
- New: master setting "Technicians bill only from own stock", default OFF; while OFF every spare billed without own stock is flagged to master. When ON: picker = own stock only, hand-typed spares hidden, server refuses others. (Changes the 2026-12-19 "billed anyway" rule only when ON.)
- New: installation units logged per ticket capped at units sold on the source sale (1 when no sale) — stops inflated installation incentive.
- Team: lean per step (developer + tester + QA; UI/UX on screen steps; intern on docs/i18n/types), steps run one after another.

Branch `feat/tech-stock-handover` (from origin/main 675d78cd), worktree `_local_only/worktrees/tech-stock-handover`.

## 1. Goal and scope
- Master / operation admin hand any inventory item to a technician; he signs; he uses it on jobs from his own stock; he returns unused or damaged stock; everyone sees who holds what.
- Sold products going out for delivery are handed over unit-by-unit (serials, both signatures).
- **Out of scope:** technician-to-technician transfers, stock counts/audits of a technician's van, supplier claims for damaged stock, changing when a sale takes stock out.

## 2. Project memory respected
- No live DB write until the owner names it; SQL tests in a transaction I open and roll back.
- Re-issued live functions copied from their live definition, md5 pinned at apply (parallel-session clobber rule).
- EXECUTE revoked from anon on every new function.
- 2026-12-19 rule kept: a spare with no stock is still billed + staff alert.
- Worktree only; push the branch; merge/apply only on the owner's word.

## 3. Features (build order)
1. **[technician-stock](features/technician-stock.md)**
   1. Bug fixes + accept flow: admin signs at create, stock moves on technician accept, admin signature never taken from the technician's phone, all pending hand-overs listed (two-a-day crash fixed), any item type.
   2. Job picker "My stock" + Inventory Warehouse / With technicians / Total.
   3. Returns requested by the technician (Unused / Damaged), received by staff.
   4. Dispute close + ledger with Damaged + technician's own ledger.
   5. Suggested quantities.
2. **[delivery-handover](features/delivery-handover.md)** (needs 1.1).

Each step: migration (rehearsed, not applied) → app → tests → commit + push branch.

## 4. Bugs found (fixed in 1.1)
- Technician's Confirm is enabled before the admin signs; it then fails with "Action failed".
- `confirm_spare_handover` stores whatever admin signature the technician's phone sends, so a technician can confirm alone.
- Technician screen reads only today's hand-over (`maybeSingle`): two in one day errors; an older unsigned one can't be reached.
- Stock moves to the technician before he accepts.

## 5. Decisions needed (my recommendation first)
- **D1 Stock model.** Keep: hand-over moves warehouse → technician; use takes from the technician; Inventory shows Warehouse / With technicians / Total, and Total drops on use. (Taking it off the main inventory again at use would count it twice.)
- **D2 Warehouse shows less than handed** (163/171 spares show 0 today). Allow; warehouse stops at 0; master alerted to recount. Alt: refuse until stock is entered.
- **D3 Damaged return.** Written off (leaves stock), listed under Damaged, master alerted. Alt: kept as separate damaged stock.
- **D4 Items.** Every inventory item (products, spares, gifts) can be handed over and returned; spares are used on job bills; products can be delivered from his stock. Alt: spares only.
- **D5 Delivery-only incentive.** Amount per delivery job, or none.
- **D6 When stock moves.** On technician accept. Alt: on admin create (today).

---

# PLAN — Move Sales KPI cards to Sales & Invoices (2026-12-21, approved, SHIPPED main 957b5206)
- Feature doc: [sales-kpi-on-sales-page](features/sales-kpi-on-sales-page.md). Branch `feat/sales-kpi-on-sales-page`.
- Owner: Reports back to before; 6 month cards replace the 4 sales cards on Sales & Invoices with Today lines; Quotation→Sale kept; Collected/Outstanding master only. No DB change.

---

# PLAN — Sales KPI cards + monthly sales target (2026-12-21, approved, LIVE + merged 2026-12-21)

Branch `feat/sales-kpi-cards` (from origin/main 5157d276), worktree `_local_only/worktrees/sales-kpi-cards`. Previous plans are in git history.

## 1. Goal and scope
- Reports → Sales Management gets 6 cards at the top: Total Sales (with target + % achieved), Product Sales (units), Spare Sales (invoices), AMC Sales (AMC sold), Collected, Outstanding.
- A With GST / Without GST toggle on the cards.
- Master sets one total-sales target per month.
- **Out of scope:** per-person or per-pillar targets, target alerts or WhatsApp, targets on the Owner/Sales home dashboards, any change to the existing sections of the tab.

## 2. Project memory respected
- No live DB write until the owner names it. SQL tests run in a transaction I open and roll back.
- New RPC `report_sales_kpi` instead of re-issuing `report_sales_management` (parallel-session clobber rule).
- EXECUTE revoked from `anon` explicitly (default-privileges leak).
- Collected / Outstanding stay master only, like today's Outstanding on this tab.
- Same bill set as every report (`_report_invoice_base`).
- Worktree only. Push the branch. Merge or apply only on the owner's word.

## 3. Features (build order)
1. **[sales-kpi-cards](features/sales-kpi-cards.md)**: migration (table + 2 RPCs) → service + hook → cards + GST toggle → target dialog → tests → screenshots.

## 4. Owner decisions (2026-12-21)
1. Monthly total target, set by master. Year view = sum of months. Day/Week/Custom show no target.
2. Outstanding = unpaid on bills raised in the period (Collected + Outstanding = Total).
3. GST: toggle, see both.
4. New row at the top; existing cards kept below.

## 5. Proposed (my call, owner can change)
- The target stores its own GST basis (picked when setting it), so % achieved doesn't jump when the toggle flips.
- Running month: % = month-to-date sales ÷ full-month target (as in the screenshot).
- Collected = payments recorded **so far** on the period's bills (not "payments received during the period").

---

# Customer Management upgrade (2026-12-21, owner spec, Section 0 approved with defaults)
- Goal: staff working cards, Customer Data form, suggestion engine → opportunities → Move to Lead, paid 3-month service schedule, management Customer Dashboard, approved reports (1, 2, 3C, 4A–D, 6B, 6D). Out of scope: Reports 3A/3B/5/6A/6C, new message sending, a rewards rules engine, branches.
- Phases (stop for review after each): 1 cards (`features/customer-cards.md`, LIVE) → 2 data form (`features/customer-data-form.md`, LIVE) → 3 suggestions/opportunities/lead (`features/customer-opportunities.md`, LIVE) → 4 paid service (`features/paid-service-schedule.md`, LIVE) → 5 shared metrics + dashboard (`features/customer-dashboard.md`, LIVE) → 6 reports (`features/customer-reports.md`, BUILT, migration not applied).
- Supersedes the 2026-12-09 customer-dashboard plan (worktree `customer-dashboard`, never built).
- Data reality: 15,706 of 15,850 customers are 16 Oct legacy imports with no history, so most metrics start near zero until data is captured or imported.

---

# One product name + quick-add (2026-12-24, approved)
- `features/product-one-name.md`. Built; migration 20270304100000 LIVE 2026-12-26, merged to main.
