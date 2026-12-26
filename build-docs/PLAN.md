# PLAN — AMC Working Module (2026-12-26, WAITING FOR APPROVAL)

Branch `feat/amc-working-module` (from main 218e4c8b), worktree `_local_only/worktrees/amc-working-module`.

## 1. Goal and scope
- AMC becomes three sections (Plans, Renewal, Service Tracking). Daily work reaches staff through My Tasks; the 8 buttons are for checking by management.
- For: master, Operations Head (`operation_admin`), sales, technicians.
- **Out of scope:** Warranty page, customer app screens, AMC prices and plan editing, payment gateway, staff WhatsApp alerts, importing old AMCs.

## 2. What exists and is reused
- Visit schedule at sale, 06:30 technician assignment, contract cancel with reason, tasks with Start / Complete / history, My Day, in-app alerts, WhatsApp sender with approved templates, STOP handling.
- Missing: fixed original dates, delay history, link between old and new contract, renewal and service tasks, escalation, AMC settings.

## 3. Project memory respected
- Worktree only; no live database write until the owner names it; SQL rehearsed in a rolled-back transaction with a rollback file.
- Staff alerts in-app only; quiet hours 9 pm - 8 am; STOP stops renewal reminders (2026-10-12).
- System tasks need no verification (2026-11-30). An overdue task never moves by itself.
- **Changed by this plan:** renewal messages 30 / 15 / 7 -> 7 / 3 / 1; AMC page roles (D6).

## 4. Features (build order)
1. [amc-service-ledger](features/amc-service-ledger.md): fixed dates, delays, reasons
2. [amc-renewal](features/amc-renewal.md): link, outcomes, follow-up, renew. Independent of 1
3. [amc-automation](features/amc-automation.md): Monday + daily job, assignment, escalation, settings. Needs 1, 2
4. [amc-screens](features/amc-screens.md): three sections, 8 buttons, My Tasks panels. Needs 1-3
5. [amc-whatsapp](features/amc-whatsapp.md): reminders, video, consent. Needs 2, 3

Database changes go live before the app is merged. Migration numbers start above 20270322100000 (used on feat/customer-management); recheck before apply.

## 5. The 12 rules
| Rule | Feature | Rule | Feature |
|---|---|---|---|
| 1 renewal task at 7 days | 3 | 7 stays overdue | 3 |
| 2 WhatsApp + video, stop on renewal | 5 | 8 escalate to Operations Head | 3 |
| 3 Monday preparation | 3 | 9 original date + delay history | 1 |
| 4 daily My Tasks | 3, 4 | 10 pending visits kept | 1 |
| 5 auto-assign | 3 | 11 auto-close | 2, 3 |
| 6 unassigned alert | 3 | 12 no duplicates | 3 |

## 6. Problems in the request, with proposed answers
- **Rules 1 and 3 would both create the same renewal task.** Monday prepares the week, the daily run only fills gaps, the database allows one task per contract.
- **"Not Renewed -> follow-up / overdue" never ends.** A customer who refuses would stay overdue and escalate for ever. Added: "Customer declined" with a reason closes the task; the AMC stays in Expired - Not Renewed.
- **A service task beside the technician's job is the same work twice.** The task mirrors the job and closes with it; it cannot be ticked off separately.
- **Three sections leave no place for the contract list and Sell AMC.** Both go in 02 AMC Renewal.

## 7. Decisions needed (recommendation first)
- **D1 Renewal owner.** One named person in Settings; if empty, whoever sold the AMC; else Operations Head is alerted. Alt: always the seller.
- **D2 Customer declined** as a final result. Alt: keep following up without end.
- **D3 Service task mirrors the job.** Alt: separate office task per visit to confirm with the customer.
- **D4 WhatsApp days** 7, 3, 1. Alt: keep 30 and 15 as well.
- **D5 Two live AMCs (Mohanraj, Marimuthu)** have no visits since the 19 December clean-up. If real: create the remaining visits. If test: remove them.
- **D6 Who opens the AMC page.** Master + Operations Head; sales work from My Tasks. Alt: master only, as now.

## 8. Needed from the owner
- The awareness video link, English and Tamil if both. `video_library` is empty.
- Approval to submit a new WhatsApp template with the video link; Meta must approve it.
- When to open WhatsApp to real customers. Test mode is on, so no reminder reaches them today.

## 9. Main risks
- Ledger triggers sit on every job: rehearsed against all 4 sale paths, completion, pass job and end-of-day release.
- A reason becomes compulsory for moving an AMC visit: every screen that moves one is changed in the same release.
- Rollback: app first, then migrations in reverse. Ledger data is exported before a rollback.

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
- Phases (stop for review after each): 1 cards (`features/customer-cards.md`, LIVE) → 2 data form (`features/customer-data-form.md`, LIVE) → 3 suggestions/opportunities/lead (`features/customer-opportunities.md`, LIVE) → 4 paid service (`features/paid-service-schedule.md`, LIVE) → 5 shared metrics + dashboard → 6 reports.
- Supersedes the 2026-12-09 customer-dashboard plan (worktree `customer-dashboard`, never built).
- Data reality: 15,706 of 15,850 customers are 16 Oct legacy imports with no history, so most metrics start near zero until data is captured or imported.

---

# One product name + quick-add (2026-12-24, approved)
- `features/product-one-name.md`. Built; migration 20270304100000 LIVE 2026-12-26, merged to main.
