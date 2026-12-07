# PLAN — 2026-12-04: Reports → Service Overview tab

Feature doc: `features/service-overview.md`. Status: **BUILT 2026-12-07** (approved 2026-12-04; answers in MEMORY.md). Migration NOT applied — waits "go apply".

## Goal and scope
- Build the owner's mockup (`service_management_dashboard.html`) as a new Reports tab "Service Overview", fed by real data for the chosen period, every tile/status linking to the filtered Service page.
- Out of scope: new data capture (no new columns/forms), per-technician breakdowns (Performance tab has them), charts.

## Memory respected
- Check-before-build: reuses `_report_invoice_base` (service revenue = Sales & Service tab), `report_ops_resolution` SLA setting, `_ticket_is_future_amc_visit` (Pending = Service page), `isTicketOverdue` rule, `PeriodFilter`, `KpiCard`.
- No DB write until the owner says "go apply"; SQL test rehearsed rolled back, ends in RAISE. Worktree only. EXECUTE revoked from anon.

## Mockup points challenged
- "Average Call Value = revenue ÷ all calls" would be dragged down by free AMC/warranty calls → use revenue ÷ billed calls (existing figure).
- Mockup "Spare cost ₹40,000 = 40%" and "Cost per call" need a cost definition the app doesn't have yet → owner question 1.
- "Average Resolution Rate" is ambiguous → owner question 2.

## Build order
1. RPC + SQL rehearsal test (needs "go apply").
2. Service/mapper/hook + tab UI + i18n.
3. Service page URL filters (end-to-end links).
One commit: `feat(service-overview): ...`.

---

# PLAN — 2026-12-02: Technician day flow (pass job, breaks, dispatch tick, timer, assignment fixes)

Source: QA audit of live assignment on 2026-12-02 (read-only) + owner request "fix all the issues in the technician side". Status: **SHIPPED 2026-12-04**: F1–F8 built, all DB migrations live, app merged to main.

## Goal and scope
- A technician can pass a job he can't finish (with a reason), take breaks without being given jobs, and see an on-site timer that drops as checklist items are ticked. Assignment stops leaving jobs with absent, on-break or on-site technicians.
- Out of scope: customer WhatsApp "rescheduled"/"running late" messages (no approved templates; office alert + call button instead), route optimisation, admin bulk re-plan screen, returns/sale cancellation (separate plan, owner questions pending).

## Memory respected
- G1: skill never gates assignment. Every engine re-issue is copied from the LIVE body (md5 pinned: `_auto_assign_ticket_internal` d14e7265…, `_auto_assign_next_ticket_to_technician` f5f57451…, `_next_ticket_available_for_technician`, `_tech_conflict_appt`, `create_service_invoice` not touched).
- No DB write until the owner says "go apply". SQL tests run in a rolled-back rehearsal and end in RAISE. Worktree only.
- Check-before-build: reuses `next_day_priority`/`rescheduled_from_date`, `_visit_working_day`/`_visit_start_ts`, attendance lunch columns, the outbox, notifications, cron heartbeats + deadman.

## Owner decisions (2026-12-02)
1. Timer: big "work left" (drops when items are ticked) + small "time spent".
2. Passed job: same technician, next working day, top priority. The office can override.
3. Break: hold the un-started job. Past the lunch red threshold, release it to another present technician.
4. Pass needs no approval. The office is notified with the reason.

## Features (build order = dependency order)
1. **F1 [tech-onsite-timer](features/tech-onsite-timer.md)**: client only. Fixes the reported timer bug. Ship first.
2. **F6 [tech-test-technicians](features/tech-test-technicians.md)**: `technicians.is_test`. Real jobs never go to test techs, test jobs only to test techs, test techs are kept out of KPIs. Done early so every later test runs on a clean split.
3. **F5 [tech-assignment-fixes](features/tech-assignment-fixes.md)**: capacity range, busy-while-on-site, late-binding of far-future visits, Today list/Map date filter, offline in_progress.
4. **F2 [tech-pass-job](features/tech-pass-job.md)**: pass RPC + log + UI.
5. **F3 [tech-breaks](features/tech-breaks.md)**: break table/RPCs + engine checks + UI.
6. **F4 [tech-dispatch-tick](features/tech-dispatch-tick.md)**: 10-min tick (morning release, long-break release, idle pull), check-out release, 23:30 end-of-day auto-pass.
7. **F7 [tech-onsite-problems](features/tech-onsite-problems.md)**: one "Problem?" button covering 15 situations (catalogue in the doc). Builds on F2/F3/F4.
8. **F8 [tech-onsite-part-payment](features/tech-onsite-part-payment.md)**: amount collected + follow-up date on site (owner's 2026-12-01 choice, never built).

Each feature: migration(s) + rollback + SQL rehearsal tests + vitest, its own commit. DB applies wait for "go apply".

## Data changes needing "go apply"
- Flag Aakash, V.A.Subash, P.Barathan as test technicians (owner 2026-12-02) and set their capacity to 480 so they can take test jobs.
- Ticket 96838702 / appt dc7fdf74: held by test tech Aakash, but the customer is not flagged test. **Office decides**: test work (flag customer test + close) or real (reassign to Karthik).
- Un-assign not-started visits dated beyond the 7-day window (warranty/rental, 10 rows for Karthik/ranjan).

---

# PLAN — 2026-12-02: Payment modes (Cash/Transfer/Card/Cheque) + cheque clearance; Google review already given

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
