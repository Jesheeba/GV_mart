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
