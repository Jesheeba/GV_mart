# PLAN — AMC Working Module (2026-12-26, revision 3, owner answers recorded)

Branch `feat/amc-working-module` (from main 218e4c8b), worktree `_local_only/worktrees/amc-working-module`.
Revision 2 adds the owner's change requests: carry-over, warranty visits, Book now + approval, online renewal, row actions, customer lookup. Files, endpoints, jobs and tests: [AMC_CHANGE_MAP.md](AMC_CHANGE_MAP.md).

## 1. Goal and scope
- AMC has three sections (Plans, Renewal, Service Tracking). Daily work reaches staff through My Tasks; the page is for checking and look-up.
- Service Tracking covers AMC **and** warranty visits. The Warranty page (list, serial numbers) stays.
- For: master, Operations Head (`operation_admin`), sales, technicians.
- **Out of scope:** AMC prices and plan editing, staff WhatsApp alerts, importing old AMCs, renewing a warranty.

## 2. Reused / missing
- Reused: visit schedule at sale, technician checks, contract cancel, tasks with history, alerts, WhatsApp templates and STOP records, public link pattern (`/rate/:token`), UPI details.
- Missing: fixed original dates, link between old and new AMC, carry-over, approval gate, escalation, settings, any payment gateway.

## 3. Project memory respected
- Worktree only; no live database write until the owner names it; every migration rehearsed and rolled back first.
- Staff alerts in-app only; quiet hours 9 pm - 8 am; no renewal marked paid without proof of money (2026-12-01).
- **Changed by this plan:**
  - automatic carry-over returns, for AMC and warranty tasks only. It was removed because it hid late work, so lateness now counts from the agreed date
  - AMC and warranty visits are no longer assigned automatically; the office approves first
  - renewal messages 30 / 15 / 7 -> 7 / 3 / 1; AMC page roles (D6)

## 4. Features (build order)
0. [whatsapp-consent-guard](features/whatsapp-consent-guard.md): STOP respected everywhere. Separate small release
1. [amc-service-ledger](features/amc-service-ledger.md): fixed dates, early / late, reasons
2. [amc-renewal](features/amc-renewal.md): link, outcomes, staff renewal
3. [amc-automation](features/amc-automation.md): Monday + daily job, carry-over, escalation, settings
4. [amc-booking-gate](features/amc-booking-gate.md): approval. Built before the screens that use it
5. [amc-screens](features/amc-screens.md): sections, filters, row actions, look-up, colours
6. [amc-whatsapp](features/amc-whatsapp.md): Book now, video and renewal messages
7. [amc-online-renewal](features/amc-online-renewal.md): 7a renewal page with staff check, 7b gateway

Release 1 = 0. Release 2 = 1-5. Release 3 = 6 and 7a. Release 4 = 7b, when a gateway account exists. Database goes live before the app in each release. Features 3, 4 and 5 go live together: the approval gate without its screens would stop visits being assigned.

## 5. Conflicts found, with proposed answers
- **Move to tomorrow vs keep as overdue.** Both: the task moves to the next working day, but stays red and escalates from the agreed date.
- **Book now approval vs automatic assignment.** Approval wins for AMC and warranty.
- **Message "on the due date" leaves no time to call and book.** Sent 3 days before, changeable in Settings.
- **"Expiring this week" vs 7 days before.** An AMC expiring on Monday would get no notice. 7 days before is kept; it covers the whole week.
- **Payment that renews by itself needs a gateway.** UPI alone cannot prove payment. The page comes first with a staff check, the gateway later.
- **A separate drop-off queue would duplicate the renewal task.** The same task moves to the top, marked "Started, not finished".
- **AMC and warranty on one product give two visits on the same day** (Mohanraj and Marimuthu: both schedules have 1 March 2027). See D7.
- **"Not Renewed" never ends.** "Customer declined" with a reason closes it (D2).

## 6. Owner decisions (2026-12-26)
- **D1 / D8 Calls:** sales persons make the service and renewal calls, shared by round robin. No named person in Settings.
  - All sales persons today are test accounts (owner). They stay in the rotation while the system is being tested; at go-live they get the test mark and drop out.
  - Master can do everything in AMC: save any call result, approve, assign, renew and close on any task, whoever it belongs to, without taking it over first. With no sales person available, calls go to the master.
- **D2 Customer says no:** can be closed with a reason, and every other result is available too: call back, another day, another person and more. Full lists in [amc-call-outcomes](features/amc-call-outcomes.md).
- **D5** Mohanraj and Marimuthu are real: restore their AMC and warranty visits.
- **D6 AMC page:** master and operations manager (`operation_admin`).
- **D7 AMC and warranty on one product:** one visit counts for both, and it is marked as covering both.
- Not objected to, taken as agreed: D3 one task per visit, D4 renewal messages 7, 3, 1 days before.
- Open: **D9** payment gateway (release 4 only).

## 7. Needed from the owner
- Awareness video link(s). `video_library` is empty.
- Three new WhatsApp templates, approved by Meta: `gvm_service_book_now` (button), `gvm_service_awareness_video`, `gvm_amc_renew_now`. The button one may have to be made in the Wasi dashboard. Meta may class the video as marketing, which costs more per message.
- Test mode off before real customers get anything.

## 8. Main risks
- The approval gate changes live assignment code: re-issued from the live version, other job types regression-tested.
- Office workload: every AMC and warranty visit now needs a call. If nobody approves, no technician is sent; escalation is the safety net.
- Ledger triggers run on every job: rehearsed on all sale paths, completion, pass job, end of day.
- Rollback: app first, then migrations in reverse; ledger exported first.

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
- Phases (stop for review after each): 1 cards (`features/customer-cards.md`, LIVE) → 2 data form (`features/customer-data-form.md`, LIVE) → 3 suggestions/opportunities/lead (`features/customer-opportunities.md`, LIVE) → 4 paid service (`features/paid-service-schedule.md`, LIVE) → 5 shared metrics + dashboard (`features/customer-dashboard.md`, LIVE) → 6 reports (`features/customer-reports.md`, LIVE).
- Supersedes the 2026-12-09 customer-dashboard plan (worktree `customer-dashboard`, never built).
- Data reality: 15,706 of 15,850 customers are 16 Oct legacy imports with no history, so most metrics start near zero until data is captured or imported.

---

# One product name + quick-add (2026-12-24, approved)
- `features/product-one-name.md`. Built; migration 20270304100000 LIVE 2026-12-26, merged to main.

# PLAN — Accounts upgrade (2026-12-28, owner requirement, APPROVED 2026-12-28, A1-A4 as recommended)

Branch `feat/accounts-upgrade` (from main 1dab1c9a). Source: owner's shared chat "Accounts section design" (Tamil): his two messages plus the structure and trial demo given to him there.

## 1. Goal and scope
- The owner opens Accounts and sees, in one look: earned, spent, profit, and how far the month is from break-even.
- **Owner's own asks:** simple expense categories; sales and service revenue apart; big purchases (interior, CCTV, laptop, name board) spread over their life per month; break-even; few sections, not many.
- For: master only, as today.
- **Out of scope:** balance sheet, GST / tax filing, bank statement matching, double-entry ledger, Water / Solar filter (no solar data exists; add it when solar starts), written-down-value depreciation.

## 2. Exists / missing
- Exists: Accounts page (overview + P&L), expenses, editable categories, salary posting, customer outstanding, supplier bills with paid date, Sales Management report with a correct net profit.
- Missing: sales / service / common tag, fixed / variable tag, assets, depreciation, break-even, cash position, loans, any way to correct a wrong expense.

## 3. Project memory respected
- Worktree only; no live database write until the owner names it; each migration rehearsed and rolled back first.
- Invoices stay read-only. Returns count in the refund month. Test customers are left out.
- Stock is a cost when sold, not when bought (sales-management dashboard rule).
- **Changed by this plan:** Accounts P&L moves to that same stock rule (A1). The old "no bank screen" guard is relaxed only for typed balances, if A4 is approved.

## 4. Problems found in today's Accounts
- **Two different net profits.** Accounts P&L subtracts every stock purchase in the month it is bought; Sales Management subtracts stock when sold. Break-even cannot be right on the first one.
- **GST is counted as income by default** in the P&L. Break-even must exclude it.
- **"This month" tile shows the selected period**, not this month.
- **Posted technician salary is one lump** that also holds petrol, bike repair, mobile and incentive. Logging petrol again by hand counts it twice.
- **Technician ESI/PF, food and accommodation** are typed for the scorecard and never reach Accounts.
- **A wrong expense cannot be corrected or removed** on screen.

## 5. Features (build order)
1. [accounts-expense-classes](features/accounts-expense-classes.md)
2. [accounts-fixed-assets](features/accounts-fixed-assets.md)
3. [accounts-profit-breakeven](features/accounts-profit-breakeven.md)
4. [accounts-screens](features/accounts-screens.md)
5. [accounts-cash-flow](features/accounts-cash-flow.md)

Release 1 = 1-4. Release 2 = 5. Database goes live before the app in each release.

## 6. Differences from the shared chat, with reasons
- **Direct / Indirect is not asked on every expense.** Each category carries a default; the form shows one line with a Change link. Three extra questions on a ₹50 entry would stop people logging.
- **"Mixed" cost is dropped.** Break-even needs every rupee to be fixed or variable. The chat's own trial had only these two.
- **Balance sheet is left to the auditor.** Without opening balances and a full ledger it would look official and be wrong.

## 7. Decisions (approved 2026-12-28)
- **A1 Profit rule:** count stock when sold, without GST, everywhere in Accounts. Past months will show different profit from today.
- **A2 AMC and rental:** AMC under Service, as in the chat. Rental is not in the chat; proposed under Service.
- **A3 Common costs (rent, office):** split between Sales and Service by revenue share.
- **A4 Cash, bank and loans:** build as release 2, with balances typed by the owner and no bank connection.
