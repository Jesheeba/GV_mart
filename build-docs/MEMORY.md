# MEMORY — build-docs project memory

## AMC and warranty bookings (2026-12-29)
- No technician on an AMC or warranty visit before `booking_status = 'confirmed'`; the gate sits in `_auto_assign_ticket_internal`, so no caller can skip it. Putting a technician on the job by hand counts as the confirmation.
- Moving a visit without a technician asks for a new confirmation.
- Before merging, check main for the same migration number: accounts-upgrade and amc-automation both used 20270329100000.

## AMC renewal (2026-12-28)
- Which AMC a sale renews is decided by the database trigger `aa_amc_renewal_link`, never by the app: same customer + product, at most 60 days left, open ones before declined, oldest first. `renew_amc_contract` names it exactly.
- Renewal tasks are closed, cancelled and moved only through `log_amc_renewal_followup` or a renewal, so none ends without a result.

## WhatsApp timer (2026-12-28)
- Timed jobs run from pg_cron, never from GitHub schedules (they start hours late). See features/whatsapp-timer.md.
- LIVE since 2026-12-28. To change the password, run `supabase/ops/set_wa_cron_secret.mjs` again; nothing else holds it. The GitHub repo secret `CRON_SECRET` is unused now.

## Service ledger (2026-12-28)
- `service_commitments` is the truth for promised AMC/warranty visits; job cards come and go. Never delete rows or edit original dates; change dates only through `reschedule_service_visit` or existing server functions.
- An AMC pairs with one warranty only, at the time the AMC is sold: two warranties on one product are two units.

## Decisions 2026-12-26 (service-filter-chips)
- Service page: "Open" = no technician yet, "Assigned" = technician given and not finished, Pending = both together. URL key for Open stays `unassigned`.

## Decisions 2026-12-22 (delivery hand-over, step F)
- Units = every unit of the delivery ticket's sale (`coalesce(source_invoice_id, invoice_id)`): each active warranty + one row per unit sold without warranty. The sale does not store which lines were ticked for delivery, so the office form starts with all ticked and unticks what is not going.
- Serial rules applied inline (not via `set_warranty_serial`): it lets only master / sales_admin change serials and operation_admin hands over. Empty -> filled, same -> confirmed, different -> master only, never one on another active warranty; audit_log row per change. Serial required for warranty units.
- Stock moves on technician accept (D6). Source technician_stock: his stock -1, warehouse +1 (movement `delivery_from_technician`). Warehouse source: nothing moves.
- Reassignment (no open appointment of that technician on the ticket) voids the hand-over and clears `delivery_picked_up_at/by`. Fix round 2026-12-22 (CHANGES the doc's 'accepted -> return via step C'): NO stock moves, accepted or not, either source. Why: the units are sold (sale took them off the warehouse; an accept from his stock already put one back). The old stock-back (his +1, warehouse -1 with D2 floor) gave a false recount alert when the warehouse was 0 and the step C return then counted a sold unit in the warehouse. Alert (ops + master) says: collect them from him (or he passes them to the new technician), hand over again from the warehouse. Movement `delivery_back_to_technician` removed.
- `_release_unstarted_jobs` (break / vehicle / not checked in / check-out) re-issued (20270130130000 prosrc md5 19737c10 pinned): skips a delivery whose products he accepted, like rework. A pending (not accepted) delivery is still released and its hand-over voided.
- D5 'Delivery pay to approve' notice goes to operation_admin AND master; approval stays master-only (`approve_installation_credit`).
- Admin panel: legacy pick-up (old tap, no hand-over) shows 'Picked up at ... (before hand-over records)' and hides the form; a serial a warranty already has is read-only unless master / sales_admin.
- Open for owner: `cancel_sale` cancels only open/assigned tickets; a sale cancelled while the delivery is in_progress keeps the ticket + accepted hand-over alive (no ticket_cancelled void). Options: include in_progress delivery tickets, or refuse cancel while a delivery is in progress.
- Known pre-existing gap: 13 outbox kinds have no `technician.sync.jobKind` label (listed in outboxContract.test.ts); new kinds must have one.
- DEVIATION from the feature doc: a CANCELLED ticket/sale voids the hand-over WITHOUT moving stock. Sale cancellation restocks through Returns -> Cancellations ("Add to inventory"); doing the step C return too would count the unit twice. Alert tells the office to record it there.
- Close gate: `verify_visit_otp` + `admin_override_visit_completion` refuse `handover_missing`, AND a BEFORE UPDATE OF status trigger refuses completing a delivery ticket with no pick-up (create_service_invoice completes the ticket before the OTP step; same pattern as the old-unit trade-in trigger). Legacy tickets picked up with the old tap pass.
- `tech_mark_delivery_picked_up` no longer records anything: returns the accepted time, else refuses `handover_required`.
- D5: `settings.delivery_job_pay` (0 = off). Credit made by an AFTER UPDATE OF status trigger on delivery-only tickets (type delivery) completed with a technician visit: one pending `installation_incentive_credits` row (product null), master approves/voids it, `compute_incentives` sums it with installation credits (incentives_earned credit_source 'installation_ticket'). No parallel payroll path; create_service_invoice not re-issued.
- Office can cancel a PENDING hand-over (wrong unit) - `cancel_delivery_handover`.

## Decisions 2026-12-22 (technician-stock 1.5 suggested quantities, step E)
- "Use" = movements `service_use_van` + `service_use_shortfall` with his technician_id in the last 30 days (rolling, now() - 30 days). Shortfall counts: he fitted the part, it just came from the warehouse - that is exactly what he should carry. `service_use_no_stock` writes no movement, so it is not counted (known gap); typed spares are inactive rows and excluded.
- Spares only (owner spec); products / gifts are not suggested.
- Suggest never overwrites the office's work: filled lines (and their qty) stay, blank lines go, only spares not on the form are added. Technician picker locked while the request runs, so the answer matches the technician on the form.
- Technician cannot call it (ops staff only), even for himself.
- Fix round: stock on his PENDING hand-overs (not accepted yet, so not in his balance under D1/D6) is subtracted too (`on_the_way`), else a second Suggest re-offers the same stock. A flagged pending line counts what he said he received. Cancelled / confirmed do not count (confirmed is already in balance). Requested-but-not-received returns are NOT subtracted (still in his balance) - open for lead.
- Fix round: item lines + Add item are locked (fieldset) while Suggest loads, so the merge uses the lines as they were and no edit is lost. Line note shows the suggested qty and is linked to the qty box (aria-describedby).
- Open for owner/lead: `service_use_no_stock` bills (no movement) are not counted, so heavy no-stock billers get low suggestions. Not changed.

## Decisions 2026-12-22 (technician-stock 1.4 disputes + ledger, step D)
- Dispute close = record only (resolved_at / by / note, note required <= 500, ops staff, accepted hand-over, line still short). No stock moves: the part not received never left the warehouse. `resolved_by` no FK (profiles embed ambiguity).
- Ledger view keeps its old column names (`spare_id/spare_name/spare_sku` = item id/name/sku of any type) and `qty_returned` = unused + damaged; `qty_damaged` + `item_type` appended. Reason: old SQL tests + readers keep working; handed - used - returned = balance holds.
- Known gap kept (pre-existing, 20261114100000 design): `qty_used` also counts `service_use_shortfall` (parts billed from the warehouse), so a technician with shortfall bills does not reconcile in the staff ledger. `my_stock_ledger` leaves shortfall out (not his stock). Owner/lead to decide whether the staff ledger should split it.
- `my_stock_ledger`: IST days, default last 30, max 366, technician only; app keeps the last answer on the phone (`<techId>:ledger` in myStockCache).
- `technician_stock_levels_write_ops` dropped after audit: every writer is SECURITY DEFINER (create/accept/confirm hand-over, create_service_invoice, create/receive return); low-stock trigger is definer. Select policies stay.
- 24h alert `handover_pending` re-worded "waiting for technician to accept", deduped per role, to operation_admin + master; refresh_operational_alerts re-issued from live body (md5 67958225 pinned), only that block changed.
- Inventory technician-only rows were already built in step B; step D only adds product/gift tests.
- Fix round: `resolve_handover_dispute` refuses a line whose hand-over moved more than was received (sum of `spare_handover` movements <> sum of received per item): pre-step-A creates moved the full qty_given, so closing would hide an overstated balance. Office takes the part back with a return. Checked on movements, not `accepted_at`, so an old create accepted later is caught too.
- Fix round: 24h alert for an old pending hand-over with no office signature says "waiting for office signature" (technician cannot accept it). One-time catch-up alert to master for already-alerted hand-overs accepted (live had 0 hand-over rows at step A build).
- Fix round: `my_stock_ledger` limit = 366 calendar days including both ends (to - from <= 365).
- Open (owner): Inventory header counts (total / low / out) still warehouse-only; items held only by technicians are listed but not counted there.

## Decisions 2026-12-22 (technician-stock 1.3 returns, step C)
- Spares-only gate on hand-over create LIFTED (owner D4): products, spares, gifts can be handed over and returned. Known gap: sales / service-to-sale / gift redemption still draw from the warehouse, so a product or gift handed to a technician must come back through a return (or the delivery hand-over, step F) - otherwise his balance stays and the warehouse dropped twice.
- Damaged return rule: a photo OR a note (at least one). Reason: the camera can fail on site; a note is always possible. Office direct entry has no photo, so a note is needed there.
- Return statuses requested -> received | rejected. Nothing moves until received; the office enters what actually came back per line (0..asked), the rest stays with the technician. Unused -> warehouse (movement `return_unused`); damaged -> written off (`return_damaged`, change -qty, warehouse untouched) + one alert to operation_admin and master. Rejecting moves nothing and needs a reason.
- Open-request rule (request and direct entry): per item, qty <= balance minus his other open requests. One advisory lock per technician serialises requests + direct entries.
- Offline replay key = phone-made request id (`spare_returns.request_key`, unique per technician). `rejected_by` has no FK (second FK to profiles would make embeds ambiguous).
- Ops FOR ALL write policies on spare_returns / spare_return_items dropped; create_spare_return is now SECURITY DEFINER (same signature, old `{spare_id, qty_returned}` lines still accepted). `technician_stock_levels_write_ops` still exists (other invoker writers not audited yet).
- Ledger view: "Returned" = unused + damaged (+ old `return` rows) so balance reconciles; separate Damaged column is step D.
- Fix round (2026-12-22): OPEN QUESTION for owner - products/gifts handed over still double-count when sold / gifted (sales, service-to-sale, gift_logs trigger take from the warehouse). Developer did NOT re-add the gate (owner D4 stands); the hand-over form now shows a warning when a product or gift line is added ("take it back with a return before selling/giving it"). Owner to choose: (a) re-gate products/gifts until step F, or (b) keep D4 + warning (current build).
- Delete guards: gift_has_references / product_has_references now also see technician stock, hand-over lines, return lines (+ gift movements), so an item a technician holds or one on a pending hand-over cannot be hard-deleted. Guards pinned to the 20260923100100 body md5 (repo text; live md5 not captured - no DB access).
- Return photo and signatures must be `data:image/...` (server refuses outside URLs; admin shows the photo in a dialog, never as a link). Received returns get `date` = IST day received (the request day stays in created_at), so the daily stock log is right.
- Rollback keeps step C's ledger view (superset) and folds qty_received into qty_returned before dropping columns; also aborts while a pending hand-over has product/gift lines.

## Decisions 2026-12-22 (technician-stock 1.1 fix round)
- Hand-over create is SPARES ONLY for now (developer call on a QA finding; owner to confirm). Reason: nothing takes a product or gift back out of `technician_stock_levels` (sales, service-to-sale and gift redemption draw from the warehouse; returns and `create_service_invoice` are spare-only), so a product hand-over would leave a phantom balance and the warehouse would drop twice. Lift the gate in create_spare_handover + the admin ITEM_TYPES list in the step that makes those paths draw from technician stock. Owner D4 (any item) is deferred, not dropped.
- Ops can no longer write `spare_handovers` / `spare_handover_items` directly (FOR ALL policies dropped): with stock moving on accept, re-opening a confirmed row would move stock twice. `admin_sign_spare_handover` is now definer, pending + unsigned only, never confirms.
- Offline accept: the screen says "saved on your phone, sent when online" and marks the hand-over as waiting to send (outbox lookup), never "stock moved".
## Decisions 2026-12-22 (technician-unsent-work-report)
- Owner "fix them" = approval of the office-visibility step. Alerts go to operation_admin + master (master page lists role=master only). Only visit/bill/AMC-sale/convert jobs are reported, never location pings, so the alert stays about money and jobs. 20270302100000 LIVE.
- G.PRIYA (#5) went back to open at 11:20 IST 22 Dec: dispatch tick released it because Aakash had not checked in that day (by design, not a bug).

## Decisions 2026-12-21 (technician-sync-reliability)
- Owner: last 3-4 services' spares + charges never reached the bill. Server shows the phone sent nothing (no failed requests); root cause is the outbox giving up (stuck) on weak signal and never retrying. Fix is app-only. A failure with no server answer never counts toward stuck; stuck jobs retry on every app open.
- Open: the office cannot see what is still on a phone. Proposed (needs DB, owner not yet asked): phone reports its unsent jobs to the server so the office gets an alert with the figures.
## Decisions 2026-12-21 (wa-wire-remaining-stages, approved; steps 1-3 built, nothing applied/deployed)
- Owner: wire every remaining customer template except the job-completion OTP. Doc: features/wa-wire-remaining-stages.md.
- AMC and warranty visit confirmation: 2 days before each visit. Visit no. = "k of n" within the contract or warranty (owner).
- Paid service due = a completed paid service on an RO product + 3 months, sent 3 days before (owner: "3 months after").
- Warranty service reminder only for a missed or cancelled visit (owner).
- Found: scheduled warranty/rental visit tickets each fire `booked` ("complaint registered") at sale. AMC visits were already excluded by `WHEN (contract_id IS NULL)`.
- Fix A changes only that WHEN clause, so `_milestone_ticket_notify` is untouched and `waOutboxSentGuard` needs no exception.
- B/D/E run every tick outside quiet hours (not the daily slot), because the GitHub cron can fire at night.
- The button handler runs before the supplier branch and the kill switch (same as STOP); the test phone is also a supplier.
- Live wasi-webhook source = fa967188. A redeploy ships only 2 customer-visible bot changes (feature doc §9).
- gvm_invoice_pdf / gvm_login_code still don't exist in Wasi; the owner creates them in the dashboard.

## Decisions 2026-12-21 (service-override-bill-check)
- Owner: "yes block the office override OTP too". The override now needs the bill on the ticket, like the technician's OTP step. A visit whose bill is truly lost stays open (visible) until a bill is made; it can no longer be closed with no bill. 20270228100000 LIVE (md5 6a74fba1). Closes the open item below.

## Decisions 2026-12-21 (service-bill-replay-conflict)
- Owner: "make sure this won't happen again" (Neduncheliyan Rs 0 bill). A replay that differs from the bill on record alerts operation_admin + master with the figures instead of an error: an error keeps the figures on one phone only. Doc: features/service-bill-replay-conflict.md.
- Alert also goes to role master because the master's Notifications page only lists role = master rows.
- 2026-12-21: 20270225100000 APPLIED live + registered (create_service_invoice md5 d6917f7b). Backup `_local_only/backups/2026-12-21_bill_replay_conflict/`. Open: office "override OTP" (admin_override_visit_completion) still closes a visit with no bill; never used (0); owner not yet asked to decide.

## Decisions 2026-12-19 (doc-numbering)
- Tickets: plain `#1, #2 …` per org (owner). Before this they showed the uuid prefix; no number column existed.
- Invoices: GST serial, restarts every 1 April (IST), shown `2026-27/1` (owner). All existing bills numbered in date order; old 8-char code stays searchable (owner).
- Numbers come from a DB trigger + `doc_counters` row lock (no gaps, no duplicates), so the invoice/ticket-creating RPCs are not re-issued.
- Re-issued functions are copied from the LIVE body (pg_get_functiondef), not the newest repo file: `list_my_tickets_filtered`'s IST date filter (20261006170000) was missing from its 20260804210000 copy; the rehearsal md5 pin caught it.
- Approved by owner 2026-12-19 with the plan: test-customer bills in a `TEST/n` series; real invoices are cancelled, never deleted (a delete leaves a GST gap).

## Decisions 2026-12-19 (tech-adhoc-spares)
- Technician can bill a spare not in inventory: name on Spares step, price typed at Invoice, normal invoice flow (owner).
- Scope = ALL jobs, not only "Not in inventory" product tickets (owner chose it knowing a technician could skip catalog/stock; control = master notification per bill).
- No master price approval; master just sees it on the bill + notification (owner).
- Stored as hidden `spares` rows (`is_active false`, `added_by_technician`) so every invoice/report reader keeps working; no stock movement; cost null -> reports list them as missing-cost lines.
- Alert stays role operation_admin even though the master's notification page doesn't list it (owner "leave the alert as is"); E2E test job 29866554 kept for owner review.
- `customSpares` outbox key is optional on purpose (not in OUTBOX_REQUIRED_FIELDS): assertRequiredFields runs at replay, so a required key would fail jobs queued before the update.

## Decisions 2026-12-09 (sales-report-compare)
- Day/Week + Compare With only on Reports → Sales & Service (owner). Other screens keep Month/Year/Custom via `PeriodFilter` default `modes`.
- Week = Monday–Sunday (owner). Change shown as one line under each figure (owner).
- Running period compares to-date (1–9 Dec vs 1–9 Dec last year); same-period-last-year shifts dates (29 Feb→28 Feb), not ISO week numbers.
- Serial lock 20270211100000 applied live 2026-12-09 (owner "go apply"): serial_no only via set_warranty_serial.

## Decisions made (2026-11-10)
- TDS field is the water-TDS domain concept, same as elsewhere in the app — not tax. No renaming needed; column `tds_status`, label "TDS". (My initial read of the requirements doc as "Tax Deducted at Source" was wrong — corrected by user.)
- Referral: **correction 2026-11-10** — verified in code before building feature 5; there is no `referred_by_user_id` column on `leads` and no `ReferrerPicker` component (the earlier codebase survey was wrong on this point). The existing "referral" UI on `LeadDetailPanel.tsx` is just a manual "Award referral points" action (search a customer via Autocomplete, give points) — nothing is persisted on the lead record itself. So there's no coexistence to manage: `referred_by_name`/`referred_by_phone` are simply new, free-text columns, added without touching the existing points-award flow.
- "Followed by" ships as a new, additive filter based on `lead_activities.created_by`; existing assignment filter stays unchanged, unrenamed. Confirmed after checking the actual RLS/RPCs: follow-up *logging* (`log_lead_outcome`, `add_lead_note`) is not restricted to the assignee today — only *scheduling* (`set_lead_followup`) is ownership-gated — so assignee and follow-up-actor genuinely diverge in practice; this isn't just a hypothetical distinction.
- Document upload: single file per lead for v1 (`report_storage_path`), not a multi-file table.
- `leads.kind`/`kind_key` = lead category; no new `lead_category` column (confirmed by codebase survey).
- Reuse `tasks` table for reminders; no new reminder table (confirmed by codebase survey).
- Follow-up history stays append-only in `lead_activities`/`lead_followups`; no overwritable notes field.

## Constraints
- `leads.assigned_to` writable only via `assign_lead` RPC (trigger-enforced) — never write it directly from new code.
- `lead_followups` has no insert/update RLS by design — all writes go through RPCs (`log_lead_outcome`, `reschedule_followup`, `set_lead_followup`, `reopen_lead`, `add_lead_note`). Follow this pattern for any new sensitive table.
- Migration `20261204145000_customers_leads_rls_initplan_and_dup_contacts_definer*` recently restructured `leads`/`customers` RLS — re-read it before writing any new RLS on `leads`.
- `alternate_mobile`/`address_text` columns from `20261201110000_lead_edit_details.sql` were noted in a hand-comment as "not applied yet" as of the survey — verify current migration status before assuming they exist in prod.
- `set_lead_followup` is ownership-gated via `_lead_set_followup_allowed()` (sales_admin can't schedule on someone else's lead; master can). `log_lead_outcome`/`add_lead_note` are not gated this way — any sales staff in the org can log on any lead. This asymmetry is pre-existing, not something this feature should "fix" unless separately asked.

## Open questions (business, not technical)
- None blocking — all 4 flagged decisions confirmed 2026-11-10. See PLAN.md §3.

## Live-DB divergence found 2026-11-10 (before applying the feature 4/5 migrations)
- This worktree's `supabase/migrations/` only went up to `20261103120000` locally, but the live DB's `supabase_migrations.schema_migrations` already had migrations up to `20261204190000` — applied by other concurrent sessions (expected per [[gv-mart-deliberate-parallel-sessions]]), not yet reflected in this branch's git history or hand-patched `database.ts`.
- Concretely: `leads.referred_by_user_id` and `leads.referral_type` exist live today but are absent from this worktree's `database.ts` — the earlier "no referred_by_user_id exists" claim in this doc (and in referral-details.md) was checked against the stale local checkout, not the live schema, and was wrong for live reality. Harmless here (my new columns were independent and additive regardless), but **next time, verify assumptions about "does X column exist" against the live DB with a direct query, not just the local `database.ts`/migrations folder** — they can and do diverge.
- Confirmed no collision before applying (checked `leads` columns, `lead-reports` bucket, `record_lead_document` function, `leads_update_sales` policy, and the three helper functions my RPC/policies use — all either absent-as-expected or present-and-compatible).

## Merged main into this branch 2026-11-10 (356 commits behind, now reconciled)
- Before attempting to merge into `main`, found this branch's base was 356 commits behind — `main` had meanwhile added a real `ReferrerPicker`/`referred_by_user_id` lead-creation flow (`365ea9d feat(referrals): add Referred-by picker to customer + lead forms`), confirming the live-DB finding above and superseding my earlier "doesn't exist" claim for good.
- Merged `origin/main` into `feat/lead-dashboard-enhancement` (not a rebase — one conflict-resolution pass covering all 7 feature commits at once). 4 real conflicts: `NewLeadForm.tsx`, `lib/validation/automation.ts`, `services/automation.ts`, `types/database.ts` — all resolved by keeping both sides' fields (main's `referredByUserId`/`ReferrerPicker` + this branch's `referred_by_name`/`referred_by_phone`, both coexisting as originally planned). 6 other files auto-merged cleanly.
- Post-merge: `tsc --noEmit` clean, full suite 1066/1066 passing (0 failures — the earlier pre-existing `testCustomerGuard.test.ts` failure about `customer_filter_counts` is also gone, resolved by main's own later work).
- This branch is now current with `main` and should be mergeable cleanly.

## Known issues / risks
- `CreateTaskInput` in `workspace.ts` may not yet expose `ref_type`/`ref_id` params even though the `tasks` table has the columns — must verify before building feature 6 (followup-workspace-reminders).
- Rescheduling an existing follow-up with an active reminder task could orphan a stale task if not explicitly handled — flagged in followup-workspace-reminders.md, needs a small design check during implementation.

## Lead referral redesign (2026-11-11)
- origin/main (64272a9) already had the full lead-dashboard-enhancement branch merged and its DB migration applied live — local `main` ref in Desktop/GV_mart was just stale (fast-forwarded, no new merge needed).
- Found a working way around this machine's no-outbound-IPv6 DB limitation: the Supabase Management API SQL endpoint (`POST https://api.supabase.com/v1/projects/{ref}/database/query`, Bearer SUPABASE_ACCESS_TOKEN) runs arbitrary SQL over HTTPS — read queries worked fine from here, but the harness's auto-mode classifier blocks actual DDL/migration-apply calls through it ("Production Deploy"). Reads are fine; writes need the owner or a differently-permissioned session.
- Migration for this feature (tds_status check drop, reporting_staff source seed, when_needed on two RPCs) is at gv-mart/supabase/migrations/20261111100000_lead_referral_redesign.sql — APPLIED live 2026-11-11 on owner's "GO APPLY", via the Management API (not a direct pg connection, which doesn't reach from this machine). Hit and fixed a real gotcha: CREATE OR REPLACE FUNCTION cannot add an output column to an existing RETURNS TABLE(...) function -- needs an explicit DROP FUNCTION first (exact old arg signature) for any live RPC whose return columns are changing. Apply ran as one transaction via the SQL endpoint -- the first (failing) attempt left zero partial state, confirmed by live re-query before retrying.

## Postgres gotcha: DROP FUNCTION drops its GRANTs (2026-11-11)
- When a RETURNS TABLE(...) function's output columns change, DROP FUNCTION + CREATE OR REPLACE is required (plain CREATE OR REPLACE errors: "cannot change return type of existing function"). But DROP FUNCTION makes a brand-new function object -- any prior explicit GRANT EXECUTE is gone, falling back to schema defaults. This broke list_followups/list_leads_without_followup's authenticated execute grant and took down Daily Follow Up for every role. **Lesson: whenever a live RPC signature change requires DROP FUNCTION, re-grant execute to whatever roles it had before (check with has_function_privilege(role, func, 'execute') before AND after) in the same migration -- never assume CREATE OR REPLACE alone preserves permissions once a DROP happened.**

## Sidebar "Frequently used" pins (2026-11-25)
- Pins are manual (user-chosen), not auto-ranked by usage.
- Storage: localStorage `gv_mart_admin_sidebar_pins:<profile.id>` — user chose browser-only over a DB prefs table (no migration; pins don't sync across devices).
- Pinned items stay in their original group too (user's choice) — nothing moves.

## Vendor flow fixes (2026-11-25)
- Payment separate from delivery: `purchase_orders.paid_at`; `status` is delivery only (`paid` enum value kept, no longer written). Owner said "fix them all" → recommended option (a).
- Quote-request resolution already runs every 5 min via GH Actions `wa-scheduled-tasks` → `wa_resolve_purchase_quote_requests`; no pg_cron added (earlier review claim was wrong).
- Supplier WhatsApp queue writes `pending` when `wa_dispatch_v2_enabled`, else `sent` (legacy dispatcher needs it). Migration added to `waOutboxSentGuard` frozen list — OPEN: owner to confirm or choose "pending only" (would stop supplier quote messages while v2 is off).
- Known, not fixed here: `purchase_order` outbox rows are never dispatched (not in `MILESTONE_REF_TYPES`); PO WhatsApp to suppliers does not actually go out.
## Customer water & household (2026-11-26, owner decisions)
- Single store: the `customers` row. `addresses.water_*` and the health objects are dropped (owner chose "Drop from DB").
- Problems faced are visible to all (plain column), unlike the old protected health table.
- Follow-up date has no customer column: the open `customer_water_followup` task's `due_date` IS the date, so postponing on Tasks and the customer form can't disagree.
- Recommended solution is free text. Postpone requires a reason and a later date.
- Customer edit UI is master + sales_admin (route guard). The DB guard still also allows operation_admin.

## Pin auto-correct (2026-11-26, owner: "automate and skip the manual work")
- REVERSES the 2026-09-15 "Reached is a hard block outside the radius" decision for the band radius..pin_autocorrect_max_m (2 km) and for no-pin addresses. Beyond it, or for a locked pin, the hard block stands.
- No office approval: the pin moves automatically, the office gets an FYI only. Safety comes from not locking. Two visits must agree (the next in-radius arrival locks it).
- WhatsApp "share your location" to customers is deferred (phase 2; Wasi inbound location is unverified).
- Doc: `features/pin-autocorrect.md`.

## Arrival location lock (2026-11-26, owner decisions)
- First confirmed technician arrival locks an address's pin as final; later arrivals never move it. Doc: `features/arrival-location-lock.md`.
- Only master can reset (reason required); next arrival re-locks.
- Arrival at a secondary address no longer makes it primary (replaces swap+copy, which also dropped full_address/sub_area/zone/water_*).
- Address text edits never clear a locked pin.
- Arrival-mismatch alert migration 20261212120000 verified LIVE 2026-11-26 (function md5 matches file, trigger enabled, 0 block rows so far).

## UX pass build decisions + open bugs (2026-11-26)
- Admin address type/ownership are required only when the address has details (text or pin), mirroring the RPC's has_address.
- Two-option selects that were already selects (role, availability, bike ownership, adjustments) keep the select + "Select…" (not converted to buttons).
- An outcome's configured default_followup_type still pre-fills the next follow-up type (it's master config, not a UI guess).
- FIXED 2026-11-26 (owner: "fix both", fix/onsite-payment-method): method moved to the invoice step, unselected + required. Was: OnSiteVisitPage payment method is still pre-set to cash. The invoice is queued on the invoice step BEFORE the payment step shows the method, so every on-site invoice records cash (and no transfer txn id) whatever the technician picks later. Fix = move method + txn onto the invoice step, unchosen + required.
- FIXED 2026-11-26: `servicePaymentSchema` now accepts upi. Was: accepts only cash/transfer, but the on-site page offers UPI when payment_enabled, so a UPI visit can't be completed.
- Known, not from this pass: Leads page at 390px clips an inner container (document doesn't overflow).

## UX pass decisions (2026-11-26)
- Owner asked for every either/or to be a dropdown with "Not set". Challenged: the bug is pre-selection, and dropdowns add taps. Owner approved: 2–3 options = buttons with nothing selected + required; 4+ = "Select…" dropdown; optional = "Not set". Existing data untouched.
- 2026-11-26 (later): owner overrode the buttons rule for the customer form: Address type, Ownership (admin + customer app) and Water source are now dropdowns (shared `ChoiceSelect`; required = disabled "Select…", water source optional = "Not set"). Other 2–3 option button groups (payment method, follow-up type, etc.) stay buttons until the owner says otherwise. Water TDS/pH/hardness inputs have no up/down stepper (`NO_SPINNER`).
- 2026-11-26 (later still): owner asked for EVERY either/or data-entry choice to be a dropdown with a visible "Not set" (plan: features/choice-dropdowns-not-set.md). Decisions: (1) address type/ownership save "Not set" as null (migration 20261229100000). (2) lead source, follow-up type, complaint/task priority and every other field the record needs: "Not set" is shown but Save is blocked ("must show as not saved"), with no DB change. (3) GST Extra/Included keeps the org-setting default. Out of scope: filters/tabs/view modes, Campaigns.
- Input density: fix widths, not heights (40px touch targets kept).
- Plan: PLAN.md "UX pass" section; docs features/choice-no-preselect.md, input-density.md, date-display.md.

## Batch 2026-11-26 decisions (owner)
- D1 Spreadsheet brand: **code fix only** — labels hide `RO (spreadsheet import)` and repeated model text; no DB rename/archive.
- D2 GST: **org default in Settings + per-bill Included/Extra switch** on sale, service invoice, AMC, quotation. Old invoices stay exclusive (column default false).
- D3 Complaint quick-add: **master + operation_admin**, via a narrow SECURITY DEFINER RPC (needs GO APPLY). No broadening of master-table RLS.
- D4 Quick-add scope: **"wherever possible"** — every picker of a master list whose user could reasonably need a new value; non-master roles go through narrow RPCs, never RLS widening.
- GST incl/excl never existed in any branch (checked `git log --all -S`); it is new work, not a regression.

## Referral sources batch (2026-11-26)
- Owner: Walk-in/Lead stay Sources, not referrers (would count walk-ins as referrals).
- Owner: referrer options on all 6 screens (leads, New Customer, Sale, Complaint, AMC); customer referrer linked by id (`referred_by_customer_id`), not free text.
- Owner: customer referrers get auto-credited points (amount + trigger still open, see PLAN.md Q1/Q2).
- Supersedes 2026-11-11 "Referred-by fully source-driven": the Referral source now shows a referrer-type chooser.
- Owner (approval, 2026-11-26): auto-credit is a master **toggle** in Settings + master-set amount; OFF by default. Credit on the referred customer's first invoice (my recommendation, owner did not object). Q3 (other-window ownership) treated as cleared by plan approval.
- Owner (2026-11-26): "turn on the 50 points referal" -> live settings row for the real org (b6822905…, 15,849 customers) set to enabled=true, 50 points. Empty test org 7fde8bf5… left OFF/0. Changeable in Masters -> Settings.
- 2026-11-26: owner sent "go apply" before R2 existed — not treated as approval of the unseen file; R2 built + rehearsed, waiting for "go apply" on 20261228100000 by name.
- Billing RPCs wrapped (*_with_referrer), not edited — keeps the 18 KB create_sale untouched; same-transaction call keeps it atomic.

## i18n JSON convention (2026-11-26)
- en.json/ta.json must not contain duplicate keys. Merges had pasted whole blocks twice, and JSON.parse silently keeps only the last copy. Enforced by `src/lib/i18n/keysComplete.test.ts`.
- zod messages in `src/lib/validation/*` are i18n keys, so any dotted string there must exist in en+ta (same test).

## gst-everywhere (2026-11-26, owner)
- "fix them all": per-bill GST switch on technician on-site invoice/AMC, rentals (per contract) and admin Sell AMC. Customers get no switch (org default).
- AMC: owner chose "Create GST invoice". Admin Sell AMC asks for the payment method; customer renewal invoice is DUE because the app payment is simulated (never record fake revenue).
- Technician screen omitted GST from the total it collected (server added it). Fixed; any total shown before payment must come from `billBreakdown` with the bill's GST mode.
- Test lead sources "ro / WATER purifier" + "service" deleted on owner's word (0 leads used them).
## Rework decisions (2026-11-26, owner)
- Linked rework ticket (`type='rework'`, `rework_of_ticket_id`); original stays completed. Reopening rejected: would rewrite invoice/AMC/warranty/incentive history.
- Technician invoice on a rework → rework-paid, no approval/reason (owner override of the conflict-of-interest warning). Any spare ⇒ paid.
- Window 30 days, master-only Settings. Penalty: after X reworks deduct ₹Y, X/Y master-set; unset ⇒ flag to master.
- Responsible technician fixed at raise, survives reassign. Review incentive on rework visits unchanged.
- "Not my fault" escalation only on free reworks, master-only decision.
- Penalty needs a `compute_salary` change ⇒ separate migration under the incentive-stream APPROVED pipeline.
- P1: rework-paid does NOT count toward X (owner kept it after the loophole warning). P2: each rework after the Xth in a salary month deducts ₹Y.
- Owner: X is master-set (10 was an example); "every deduction can be added or omitted by master" -> monthly_adjustments targets late_deduction/rework_deduction (Exclude = omit, Top up = add, master-only, removable).
- Build: outcome derived server-side from the bill (no client flag, no offline op); escalations reuse approvals (type 'rework'); pending escalations still count until approved; auto-pickers skip rework; guard triggers lock rework columns to the RPCs.
- Apply order (Postgres enum rule): 20270102100000 enums COMMITTED first, then rehearse/apply 100100 core, then 100200 salary (incentive-stream APPROVED pipeline).
- Owner 2026-11-26: low-rating "Mark as rework" shortcut not needed (dropped).

## No-GST bill (2026-11-26, owner decisions)
- Owner chose a real no-GST bill (GST 0 on the invoice) on every staff GST switch, after being told that a GST-registered shop may only do this for exempt goods (audit risk accepted by the owner).
- Control: a 3-way switch, GST extra | GST included | No GST. Never the default. Everyone who bills may choose it, technicians included.
- Customer-app AMC renewal is out of scope (the customer doesn't choose).

## Quotation edit + ₹ discount (2026-11-27, owner decisions, design only)
- Reverses the 2026-09-16 "valid-until only" edit scope: Open quotes can now edit items, qty and a ₹ discount (on/off switch + reason). Converted/Lost are locked. Every edit is kept in quotation_revisions.
- A direct quotation always creates a new lead (owner's choice; this can duplicate a customer's existing open lead).
- Convert-to-sale bills the quoted prices, not today's master price.
- The discount stays under the same cap as sales (settings.discount_admin_max). Spec: features/quotation-edit-discount.md.

## Customer detail tabs (2026-11-30)
- Owner: tabs History/Product/Spare/Service/AMC, Invoices removed, other tabs kept after AMC; header name/address unchanged.
- Family + Google-review counters use `customers.family_size` as denominator; no total → "Not set" for both (owner chose this over falling back to recorded members).
- Family total may exceed the 5-member cap; must be ≥ members on record (client check only — DB can't enforce cross-table).
- Direct `customers` UPDATE works only for master/sales_admin (RLS) → family-total editor hidden for other roles.
- getCustomerTimeline no longer applies a final merged cap (only caller is this page; Service/AMC tabs filter it).
- 2026-11-30 customer detail counters: show family + Google-review ratio ONCE, in the Family tab label (owner rejected header + History duplicates; review count kept off the master-only Google Account tab so every role sees it).

## Complaint product-first (2026-11-30, owner)
- New Complaint "New" tab: product search first, Brand/Model auto-filled read-only (owner chose this over a plain reorder). Reason: every product has exactly one brand + model.
- Referrer search hides the form's own customer by design; UI now says so (owner's "number not found" report was this).

## Complaints page removed (2026-11-30, owner)
- Owner asked to remove the whole Complaints section. Overrides the 2026-10-28 nav decision (tests said "not removed, not redirected"); tests updated to the new rule.
- Old URL redirects to /admin/service (same pattern as Workspace). Overdue-SLA top 3 still on the Dashboard Escalations card; the full overdue list and the repeat-complaint list are no longer shown anywhere.

## Task assign-everyone (2026-12-01, owner)
- Owner: everyone (staff + technicians) can assign tasks to everyone. Fixed with list_task_people() (security definer, minimal columns) instead of widening profiles RLS, so technicians never get other profiles' phone/address.
- Pickers offer active people only. Deactivated people's names still show on old records.

## Product categories (2026-11-30, owner)
- Keep both: products.category enum = "Product line" (RO/AC/Inverter/Battery, drives technician skills etc.); new per-org `product_categories` = "Category". Owner chose this over replacing the enum.
- Scope "in all": Masters (Phase 1), pickers (2), inventory (3), reports (4); each phase stops for review.
- Only master adds categories; 7 defaults renamable/switch-off, never deletable; existing products start Not set.
- Known issue (pre-existing, found 2026-11-30): purge_test_organisation fails on any fresh org — expense_categories system-row guard blocks the cascade. Not fixed; owner to decide.
- 2026-11-30: owner approved the salary migration (applied) and asked to fix both review gaps → 20270111100000 guards (direct API writes only; RPCs unaffected). Ops invoice DELETE is already blocked by RLS (0 rows), not by the guard.
## Task accountability (2026-11-30, owner decisions)
- Overdue / Pending / Late are derived, never stored (owner's note listed them as statuses; challenged, accepted). Stored: open, in_progress, done, cancelled (+ verified_at).
- `done` kept as Completed value: PO-paid, outstanding-sync, water follow-up depend on it.
- System tasks (assigned_by null) and self-assigned tasks: no verification.
- Reassign: the person who reassigns becomes accountable partner (assigned_by).
- Start required before Complete for signed-in users; definer/service paths exempt.
- Send back (assigner → In Progress, reason) added.
- No delete for anyone; cancel only (reason + who), cancel = assigner or ops, final.
- Scope: Tasks only; complaints keep their own flow.
- 2026-12-01: deadline (due_date/due_at), priority and proof_required on a delegated task: assigner or ops only (reverses the 20261101 "assignee may edit priority/due" regression rule). Self tasks unaffected.
- In Progress = status open + started_at (not an enum value): system closers filter status='open' and must keep closing started tasks.
- UI: the Active tab is labelled "Pending" (owner's word). Overdue is time-aware: due_at exact, date-only = end of IST day. Proof files live only in storage (task-proofs/<org>/<task>/), no table.
- Deploy order: the frontend must not ship before migration B is live (listOrgTasks embeds tasks_verified_by_fkey / tasks_cancelled_by_fkey).

## purge-test-organisation-fix (2026-12-01)
- Expense-category system guard lets a system row go only during purge_test_organisation's org cascade: owner role + app.audit_purge_ok='1' + org row already gone. Reused the audit_log gate instead of a new flag. APPLIED live 2026-12-01 (owner "apply").

## Referrer two categories (2026-12-01, owner)
- "Referred by" = GV staff or Customer only, app-wide. Free-text "someone else" dropped: a non-customer referrer is added via quick-add (becomes a customer record, which is also what customer-referral points need).
- Quick-add Profession is optional (like Area) — not forced, so a referral can still be logged when it's unknown.
- Customer app AMC booking keeps its free-text "referred by technician" box (customers can't search staff/customers).
- Owner accepted 2026-12-01: "change everywhere, leave the lead section" — whole lead Referred-by block stays as before (`legacyChooser`); all other screens use GV staff / Customer.

## Sale warranty/AMC discussed check (2026-12-01, owner)
- Screen check only, not saved — owner chose it knowing "No" reasons are lost after billing.
- Once per sale; AMC skipped when a plan is added.

## Audit gap fixes (2026-12-01, owner decisions)
- Source: full audit of main d64aa69. Plan: PLAN.md "Batch 2026-12-01".
- D1 refines the 2026-11-30 reassign rule: if the *assignee* reassigns, `assigned_by` is unchanged (original assigner keeps cancel/verify). Assigner/ops reassign → they become accountable, as before. Reason: the old rule let an assignee become their own assigner and cancel or arrange verification of their own task.
- D2 AMC renewal in the customer app = renewal request, staff collect payment via the normal payment flow. The SIMULATED payment reference is removed. No gateway.
- D3 Technician check-in times: device time accepted up to 12 h back (offline queue), future or other-date times rejected, technicians can't delete attendance, > 10 min off server time is flagged to the master.
- D4 Returns, Rentals, Automation Flows tab stay. Campaigns removal (decided 2026-11-12) goes ahead.
- WhatsApp message types still go out only when their `whatsapp_event_templates` row is active (owner Q1).
- Lesson (audit item 2): when a migration redefines a live function, copy the body from the LIVE definition (`pg_get_functiondef` / prosrc), not from the first migration file found. The normaliser had been redefined in 20261016330000; a copy of 20261016310000 would have silently undone the per-number v2 rollout. The control run (test without migration) caught it.
- D1 is implemented with `hand_off_task` (SECURITY DEFINER): after a hand-off the old assignee is neither assignee nor assigner, so RLS hides the row and a plain UPDATE is rejected. Consequence (intended): the old assignee no longer sees the task.
- Deploy order for this batch: migrations 20270125120000 (AMC renewal) and 20270125130000 (tasks) must be live before the frontend ships.
- Constraint (audit item 7): invoices / invoice_items are client read-only. Any new invoice edit must be a SECURITY DEFINER RPC with its own role/org/discount checks.
- D3 refinement while testing: "future" means more than 10 min ahead (not 2): phone clocks often run fast and a fast clock never helps avoid a late mark.
- Note: 20270125160000 rewrites create_sale (text-only: â€” → —), so create_sale's md5 recorded in earlier notes changes once it is applied. supabase/migrations is now forward-only (rollbacks in supabase/rollbacks, apply/dry-run/verify records in supabase/ops; guarded by migrationsFolder.test.ts).
## Login Activity decisions (2026-11-23)
- No login history exists before this feature: `auth.audit_log_entries` is empty on this project, `auth.sessions` deletes rows on sign-out. Capture via triggers on `auth.sessions` → `public.login_sessions`.
- Owner chose: login+logout+last active+duration; device only, **no IP**; **90-day** retention; customers in same HR tab with role filter.
- Trigger must swallow its own errors: a failing trigger on `auth.sessions` would block every login.
- Audit item 13b (2026-12-02): feat/login-activity (60f2a7b, migration 20261213100000 already LIVE) merged into fix/audit-gaps-2026-12-01; only build-docs conflicted (union for CHANGELOG/TESTING/MEMORY, PLAN kept as this batch's plan). Full suite 1648 passed.
- 2026-12-02 APPLIED LIVE (owner: "Apply DB, then merge"): 20270125100000..20270125160000, each in its own transaction with its schema_migrations row. Drift check first (renew/guard/normaliser md5 = rehearsal). Postcheck = every test file re-run alone against live: 82/82 PASS. No test rows left. 20270125170000 (drop campaigns) waits until the frontend is deployed.
- Merge note: main's unapplied 20270124100000_payment_followup_tasks.sql copied create_sale with the old "â€”" text (3 places); corrected in the file at merge so applying it later does not bring the mojibake back. Its rollback file moved to supabase/rollbacks.

## Sale cancellation (2026-12-02, owner)
- Existing Returns page (ADM-37) only logs a status; nothing reverses. New feature builds on it (doc: features/sale-cancellation.md).
- Accounting: refund month (credit note). Original bill stays in its month; "Sales returns"/"Refunds" deducted in the cancellation month. Reason: closed months, filed GST, paid salaries never change.
- Flow: sales admin requests (proposes deductions), master approves + records the refund at approval. App never moves money, only records it.
- Refund = amount paid − deductions (usage, delivery/travel, installation, damage, other; note required). Deductions capped at amount paid (customer never owes after a cancel). Deducted money kept as income; unpaid balance written off.
- Incentives reversed (sales attributed / referral bonus); technician work already done stays paid.
- Pick-up: tick per cancel → pickup ticket (new ticket_type `pickup`).
- Sale key = (customer_id, created_at) of create_sale's bills (same transaction → same now()). No link column added.
- Phase 2 (not now): partial return, replacement/exchange, service/rent bill cancel.
- Returned stock (owner): master chooses per line "Add to inventory" or "Needs service first". Service = a task (ref_type sale_return_service) with assignee + due date; completing it restocks once, cancelling it never restocks (scrapped), postponing is normal task due-date change.

## Customer primary member (2026-12-01, owner)
- Every customer must have a primary member row (it IS the customer for editing). Enforced by a deferred DB rule, not per screen. Owner chose "both" (app fallback + backfill); app fallback dropped as dead code once the rule exists.
- 72 customers with members but no primary left for the Family panel's "make primary".
## Technician day flow (2026-12-02, owner)
- Audit (read-only, live): no carry-over existed. 0 check-ins on 2 Dec, 1 in the past 7 days. 3 technicians at capacity 5 min. The Today list/Map ignored dates. Warranty/rental visits were assigned months ahead.
- Owner decisions: timer = work left (drops per ticked item) + time spent. A passed job stays with the same tech, next working day, priority. Pass needs no approval, office notified. Break holds the un-started job, released past the lunch red threshold. vehicle_issue releases at once.
- `service_visits.needs_revisit` belongs to rework (counts as not on time). A passed visit uses a new `outcome = 'passed'` instead.
- Limitation kept: home/job-detail/admin overrun still uses the server spares sum (spares reach the server only at invoice).
- Owner 2026-12-02: Aakash, V.A.Subash, P.Barathan are TEST technicians in the real org. → F6 `technicians.is_test`: real tickets never go to test techs, test tickets only to test techs. Aakash holds ticket 96838702 for a customer not flagged test: the office decides whether it's test or real.
- Owner 2026-12-02: "handle all types of problems on site" → F7 catalogue of 15 situations behind one "Problem?" button, plus F8 on-site part payment (owner's 2026-12-01 choice, previously not built).
- F6 (2026-12-02): test/real split lives in the engine via `_ticket_is_test(ticket) = technicians.is_test`. Any future engine re-issue must keep it (and G1). Pickers label instead of hiding. Salary/tier functions deliberately untouched.
- F5 (2026-12-02): late binding is enforced inside `_auto_assign_ticket_internal` (notYetDue beyond `amc_assign_window_days`), so every caller is covered. The 06:30 `assign_due_amc_visits` now binds all non-delivery types for future days. An open visit = busy (in `_tech_conflict_appt`). Apply order: F6 migration → F6 data → F5 migration → F5 data.

- Build (2026-12-02): pick-up is a TASK (ref_type sale_return_pickup), not a `pickup` ticket type. As a ticket it would send the "service completed" WhatsApp milestone, create a post-service follow-up, and need the 8-step visit/bill flow. No enum change.
- Service-task restock fires on FINAL completion (done + verified when verification is required; self-assigned = on done). A send-back after restock reverses it, and is refused if the units are already gone.
- Approval is blocked while the sale has a pending (uncleared) cheque (payment modes is live).
- Pre-existing, not fixed: create_sale `v_gift is not null` is false when any gifts column is null → a gift without cost_price is never given. Live gifts all have a cost price.
- C3 decisions: returns are negative rows in `_report_invoice_base` (is_return), so every report built on it nets them; counts and "first/last purchase" skip them. Deductions split across a sale's bills by amount paid (largest bill takes the paisa remainder). Technician attributed sales clamp at 0 (threshold rule; a negative month has nothing to take back, so the excess isn't carried). Known limits: a scrapped return's stock loss and a returned gift's cost aren't in item profit.
- C4: refund methods offered = cash / transfer / UPI. Card + cheque exist in the live enum but not in the app's types yet (payment-modes UI stream); add them to REFUND_METHODS when that lands.
- C4: a master's "Cancel sale" = request + approve. If the approve step fails, the request stays and a retry approves only (never a second request).
## New Sale simplifications (2026-12-02, owner)
- Delivery details: date only, no time. create_sale still requires a time, so the UI sends 09:00 IST (AMC-visit precedent) — no DB change. If the time must truly be optional, change create_sale later.
- "Did you discuss the warranty?" question removed; AMC + Google review questions stay.

## Second FK between two tables breaks PostgREST embeds (2026-12-02)
- Adding a 2nd foreign key between tables A and B makes every un-hinted `B(...)` embed from A (and vice versa) fail with PGRST201. Before adding one, grep `src` for embeds between them; prefer no FK for bookkeeping links, or hint embeds with `!constraint_name`.
- 2026-12-02 version collision: other sessions had applied 20270128100000 (sale_cancellation) … 20270129100300 live. The technician day-flow migrations were renumbered to 20270130100000/110000/120000 before apply. Always check `supabase_migrations.schema_migrations` for the version before applying.
- 2026-12-02 apply lesson: SQL files built with Python `open(p, "w")` on Windows get CRLF, and function bodies would be stored with 
. Write apply files with `newline="
"`. The md5 post-check caught it.
- 2026-12-04: `appointments_technician_no_overlap` is an EXCLUDE constraint (one technician, no overlapping scheduled/in_progress ranges). Any code that moves or creates a technician appointment must pick a free slot (see `_pass_job_internal`), or it will fail.

- Typecheck: `npx tsc -b`, never `tsc --noEmit -p .` (solution tsconfig → checks nothing).
- 2026-12-02: the 4 WA/OTA test files fail on main eecdf12 (mocks lack `.abortSignal`, from the service-to-sale merge). Not this stream's; tell the owner.

## Google review → family member (2026-12-04)
- Sale review "Yes" must name the member + stars (owner). No screenshot proof (owner). Staff + sale saved too (owner).
- "Sale" = primary invoice (product ?? spare ?? AMC); no sales table.
- Attribution set by a BEFORE trigger on customer_members, not an RPC: covers all write paths, client can't fake logged_by. Re-log without an invoice clears the old sale link.
- Saved after create_sale, not inside it (create_sale is shared across sessions). Failure = warning, sale stands.
- Deploy order: migration 20270205100000 before app, else the sale-screen review save fails (warning shown).

## Address type: Institutional + Industrial (2026-12-04, owner)
- Added as address types (not ownership). Single source `ADDRESS_TYPES` in lib/validation/customer.ts — add future types there + enum migration + 3 i18n blocks.
- Enum values can't be removed; apply DB before merging app.

## Service Overview report (2026-12-04/07, owner)
- Net profit / cost per call = spare cost + technician salary expenses (staff_id is a non-test technician) + all petrol + parking expenses. Master only (like P&L).
- Resolution rate = % of completed calls fixed within `settings.ops_resolution_sla_hours`.
- Calls counted by call date: created_at, but an AMC contract visit counts on its due date (else selling a contract dumps a year of visits into one month). Delivery tickets excluded. Converted + not-yet-due AMC shown separately so statuses add up to total.
- Average call value = revenue ÷ billed calls (not ÷ all calls: free AMC/warranty calls would drag it down).
- Apply DB before merging the app; the tab calls `report_service_overview`.
- Owner 2026-12-08: status chip strip removed (not needed); tiles compact.

## Product serial numbers (2026-12-07, owner)
- Serial lives on `warranties.serial_no` (existing column), not on the invoice line. Added later on the warranty because the invoice is write-locked.
- Owner: 1 warranty per unit (qty N → N warranties + N visit plans). Earlier create_sale made 1 per line.
- Owner: handheld scanner + phone camera both. Camera in the Android app needs the CAMERA permission → new APK (OTA can't add it).
- Owner: serials can be added later. Duplicate serials are refused across active (non-voided) warranties, case-insensitive.
- Technicians don't bill products. Owner D5: serials added later by master + sales person (sales_admin) + the technician on the delivery/installation job (empty serials only). operation_admin excluded.

## Decisions 2026-12-09 (sales-management dashboard)
- Replaces Reports → Sales & Service tab ("Sales Management"); keeps period + Compare With filter. `report_sales_service` stays (other screens use it).
- Net Profit/NM company-level only, master only; pillar/category NM "—" until an allocation rule exists.
- Pillar GM: Product/Spare item cost; Service = revenue − spares used; AMC/Rent "—".
- YoY with no history → "No sales recorded last year" (data starts Nov 2026).
- GP excludes uncosted lines (flagged); NP excludes expense category `purchase` (double count with COGS) — pending owner confirm in plan.
- Built: ₹0 cost = missing; AMC/Rent zero direct cost at company level; outstanding master only; owner's 3 missing categories added LIVE 2026-12-09 (Under Sink RO, Alkaline RO, 20-inch Jumbo Filter); "Softener" rename and Innovica Alkaline recategorise NOT done (not asked).
- Layout fix 2026-12-09 (owner "UI very congested"): NM % column dropped from pillar/category tables (supersedes "show — with note"; owner told, can restore); whole-rupee display on this tab only (other reports keep paise).
- Round 2 layout 2026-12-11: YoY growth with no history shows "—" + one note (not "No data" per row) — same intent as the "no data" decision, less noise. Visual checks must use the real app shell (Card has no side padding; sidebar takes ~300px), not a mock preview.
- 20270213100000 APPLIED LIVE 2026-12-09 on owner "go apply"; merged to main. Live Dec GP 65.4% is AMC-only (all 6 product bills lack a real cost) — owner told; fills in once cost prices are entered.

## Service Management dashboard (2026-12-11, owner)
- Scope: rebuild the Service Overview tab only, in the Sales Management style (Compare filter, stat cards, product-category table with brand → model drill). Other report tabs unchanged.
- Category table shows calls + status, money, call types and speed (owner picked all four).
- All 20 existing Service KPIs stay.
- 2026-12-12 owner "build as per the service dashboard": keep the Service tab's rules — revenue GST-inclusive (category table too), GP/spare cost/category GM visible to all staff, NP + avg cost per call master only. Category GM uses the headline rule (net − spare cost over all bills), not Sales' covered-only rule. Live product-coverage count not run (not asked).
- Migration 20270215100000 rehearsed 17/17, NOT applied; apply before merging the app.

## Service Management phase 1 redesign (2026-12-14)
- Owner sent sheets (KPI boxes, Service 1B, 1C, Ageing) + ChatGPT 7-section spec; "keep the rest from ChatGPT"; agreed 3 phases, "yes start to build them".
- Defaults I chose (questions unanswered; change on owner's word): service cost = spares + tech salary + petrol/parking; non-per-call costs split by completed calls; gifts = service bills only; outstanding = period's service bills as of today; gift/discount/outstanding % of service revenue (discount % was of pre-discount bill value — changed on the card, CSV keeps the old one).
- Avg Call Value card removed (owner crossed out); kept in tables/YoY.
- Rework split into its own row (needed for the leakage "rework service cost" line).
- Travel time and pending reasons are not recorded by the app → phase 3 data capture first.
- Percentage cards get no change line (ChangeLine has no points mode); YoY table compares them in points.
- Still missing: owner's "Service 1A" photo.

## Technician scorecard (2026-12-15) — plan awaiting approval
- Source: owner's 5 client photos. ChatGPT share link dead (503); its scoring rules NOT used.
- Owner picks: fixed monthly per-tech cost items (accommodation/food/ESI-PF/other, versioned) + per-month overtime/travel/rewards; overhead shared by revenue share of company revenue; editable linear targets (14 metrics, total 100), grades A+≥90/A≥80/B≥70/C≥60/D; master full card, technician own score only (no money).
- My calls (owner may correct): profit ex-GST; gross = rev − spares − employee cost, net = gross − overhead (photo 3 example numbers don't add up); "paid call average" = avg bill per paid call; "Ideal hours" = idle; travel hours estimated from km log; no-data metric excluded + rescaled; scorecard never computes payroll; score not linked to pay.
- 2026-12-16: scorecard migrations 20270217100000..100300 applied live (owner's words). Calls on a test technician are in neither a technician's figures nor the unassigned count (Service tab counts them): open question for the owner.
- 2026-12-16: owner decided: count test-technician calls in "unassigned" (not inactive technicians'). Migration 20270217100400 applied live 2026-12-16 (owner "go apply 20270217100400 and merge it to main").

## Decisions (2026-12-17) — location permission flow
- Owner chose **both** web fix (A) and installed-app fix (B), ASAP. Plan: PLAN.md "Technician location permission flow".
- Told the owner plainly: a website can never re-ask after "Don't Allow". Only the installed app can offer one-tap "Open Settings".
- Open-settings uses `capacitor-native-settings` (no built-in Capacitor API; avoids custom Swift/Kotlin).
- Plan approved 2026-12-17: web (A) first, then the installed app (B).
- Permission state is one module-level store (`useSyncExternalStore`), not a React provider, so shell/Map/Attendance see the tap at once.
- On native, `useLocationPermission` already reads `Geolocation.checkPermissions()`, so Part A does not make the installed app show the explainer forever.
- Open: iOS build route (Mac/Apple account) undecided.

## Decisions (2026-12-19) — location timeout help
- Owner approved: a failed Attendance recheck drops an earlier reading, even an "inside" one (fresh fix required to mark). Steps shown on Map too.
- Not changed on purpose: geo.ts timeouts / maximumAge (accepting older fixes would weaken the attendance check).
- Likely cause of iPhone timeouts while Apple Maps works: Safari Websites "Precise Location" OFF (separate from Maps' own permission). Unconfirmed.


## Decisions (2026-12-19) — check-out confirm
- Technician check-out needs a confirm tap (owner asked). Reason: a stray tap checks the technician out, which hands today's jobs to others and blocks assignment.
- Aakash's 2026-12-19 check-out was cleared live on owner request (backup in `_local_only/backups/2026-12-19_aakash_undo_checkout`).

## Decisions (2026-12-19) — Service page time filter
- Filter by raised date (created_at, IST), not appointment date (owner). Opens on All time so old open/overdue stay visible (owner).
- After a designer/usability/QA review: added an All status chip, URL-kept period + status chip, period in the subtitle. Step arrows / "Today" tag left out (would change the shared picker on every screen).

## Decisions (2026-12-19) — service bill refused for zero stock
- Owner: a spare with no recorded stock is billed anyway + staff alert (not blocked). Why: 163/171 spares show 0 stock, so blocking would stop almost every job.
- Owner: remove the Copilot wrapper (applied live 19 Dec, never registered, untracked file 20261219160500 in the shared checkout).
- OTP close requires the bill on the server (bill_missing). Doc: features/service-bill-stock-shortfall.md.
- 2026-12-21: owner "run the rehearsal and apply the fix". Run 2 17/17; 20270220100000 APPLIED live + registered (create_service_invoice md5 d3a01fb1, verify_visit_otp md5 c757f681, grants unchanged). Backup `_local_only/backups/2026-12-21_bill_stock_shortfall/`. Rollback file restores the 19 Dec state.
## Customer WhatsApp rating (2026-12-19)
- Owner decision: Google review link only for 5-star ratings (via `settings.review_link_min_stars = 5`). Replaces the 12 Oct "every customer, no condition" answer. Warned it is review gating under Google policy; owner chose it.
- Technician rating screen is removed; the customer rates from a no-login WhatsApp link. A customer rating credits the technician (`google_review_clicked = true`), whatever the stars.
- Public page uses an edge function (service_role), not anon RPCs. Keeps anon EXECUTE at zero.
- Found: `runFeedbackRequests` passes `rating_link`, but the template wants `feedback_link` → feedback sends are likely failing (`missing_param`). Unverified live.

## Sales KPI cards + monthly target (2026-12-21)
- Owner: monthly total-sales target (master sets); Outstanding = unpaid on the period's bills; With/Without GST toggle; new row on top of Sales Management, existing cards kept.
- Owner approved the plan 2026-12-21 ("start building"), so these are agreed: target stores its own GST basis; running month compares MTD vs full target; Collected = paid so far on the period's bills.
- Build calls: phone shows 1 card per row (₹ amounts never wrap); toggle defaults to With GST; `sales_targets` has no client access at all (definer RPCs only).
- New RPC `report_sales_kpi`, not a redefinition of `report_sales_management` (parallel clobber rule).
- Migration renumbered 20270223100000 → 20270224100000: a parallel session applied `customer_cards` under the same number minutes before. Re-check the version is free right before applying, not only at pre-check.

## Customer Management upgrade (2026-12-21, owner approved Section 0 defaults)
- Legacy Optech imports (16 Oct 2026, notes "Legacy Optech customer…") count as EXISTING customers: their first purchase = Reactivated/Existing revenue, not New (Phase 5). Owner may supply the old product/purchase history; pending.
- Active = non-cancelled invoice or completed service in the last `settings.customer_inactive_months` (default 12). An active AMC or rental alone does not count. This replaces the 2026-12-09 rule, so the spec wins.
- Dormant (180 days, registration-gated) → Inactive (12-month rule): live 0 → ~15,843; owner approved the switch.
- App Installed = signed up via the app OR has an app login (`primary_profile_id`). "Installed" itself is not trackable.
- Incomplete Profile = `needs_review` in Phase 1; from Phase 2, `needs_review` OR a required field missing (keeps the auto-onboarding safety queue).
- Google review stays per family member; a customer counts if any current member has a review logged. Phase 2 adds only a "review requested" date.
- Product checklist rows = `product_categories` (all 11 spec types exist). GV price = the price of the chosen product in that category; "No data" when the category has no product.
- An AMC covers every unit of its product for that customer (no unit link added).
- Property type: residential shown as "Individual House", plus a new 'apartment' value; read from the primary address. Existing `water_source` = drinking source; external source is a new column.
- "Latest water test" includes technician visit readings (`ro_checklists`).
- A lead removed by move_lead_to_customer → its opportunity is marked Won.
- Rewards box = customer referral-points ledger. Escalations = open tickets past SLA plus rework escalations.
- No branch filter (the app has no branches). Export = CSV + browser print to PDF, with no new dependency. Dissatisfaction reason goes on low ratings (≤3★). Customer Dashboard is master-only.
- Card lists and counts leave out test and archived customers, which changes the 2026-10-26 "test customers visible" rule. No test customers exist live.

### Phase 2 decisions (Customer Data form, 2026-12-21)
- **Units:** stored in the existing `customer_installed_products` with `source` lifecycle/sale/staff (owner's reuse-tables rule).
  - The three lifecycle functions (apply-schedule preview/apply, `get_customer_installed_products`) are limited to `source='lifecycle'`. Reason: sale/staff units must never get part schedules or reminder messages (no new sending).
  - `product_id` and `installation_date` became nullable only for non-lifecycle rows (a check keeps lifecycle rows' old shape).
- **GV sale -> units:** an `invoice_items` trigger adds one unit per qty for product lines (not rent); a cancelled invoice marks them removed. The 9 existing lines are backfilled. Sale units only allow "want service" to be edited.
- **Water problems:** a per-org master, seeded with 6 problems linked by category name; an org without Jumbo Filter / Alkaline RO gets fewer links. Create Problem: master + sales_admin. Create Product: master only, through the existing category RLS. Old free text stays read-only as "Earlier notes".
- **Required fields:** `settings.customer_required_fields`, default mobile, area, family_size, property_type, ownership, drinking source, water_problems, products. This makes all 15,850 real customers Incomplete until data is captured (flagged to the owner).
- **Water tests:** history table plus a private bucket `water-test-reports/<org>/<customer>/`. The newest test is copied to the customer's TDS/pH/hardness. A test request is one master task (`customer_water_test_request`) that closes when a result is added.
- **Customers and addresses have no audit trigger:** the RPCs write explicit `audit_log` rows.
- Internal helpers are `_`-prefixed (`definerOrgGuard.test` exempts only those). `storage.protect_delete` blocks SQL bucket deletes, so the rollback drops only the policies.
- **Version clash:** parallel sessions applied 20270225100000/20270226100000 while this was being built, so the migration was renumbered to 20270227100000. Recheck the live max before applying.
- Left unchanged (follow-up): the New/Edit Customer form's water step and the technician screens.


### Phase 3 decisions (customer interest / opportunities, 2026-12-21)
- Suggestions are computed live (`_customer_suggestions`), never stored, so recalculation can't overwrite staff answers (rule 7).
- Interest row = category + optional product (the spec example has two MGF rows). GV price = the chosen product's price; none or 0 → "No data".
- Hardness rule applies to problem-derived Softener / Scale Remover only; unknown hardness → both, labelled "not tested". An explicit Section 3 "needs it" always stays.
- Section 3 "needs it" pre-fills the Section 5 answer (Yes, budget, date); staff add the mandatory reason. One path to an opportunity.
- Categories matched by name (softener, scale remover, domestic ro; RO family = "RO" as its own word), as in Phase 2.
- Opportunity types sales/service/amc exist; Phase 3 creates Sales only (Service/AMC with Phase 4). Owner = who recorded the Yes.
- Move to Lead = master/sales_admin (existing lead-insert rule). Lead source `customer_data` (system row, also created on use). Leads go through the normal insert, so auto-assign / first follow-up / is_test / automation all run.
- `move_lead_to_customer` sets `app.lead_moved_to_customer` so the delete trigger marks the opportunity Won (owner Section 0 answer 11); other deletes re-open it.
- No FK on owner_id / created_by; lead_id FK has no action and the delete trigger clears it (avoids audited cascade updates during an org purge).

### Phase 6 decisions (Customer reports, 2026-12-26)
- One shared place: `_customer_report_keys` = `_customer_metrics` + every report bucket as a key. Each number is a key count and its list pages that key (AC2 by construction). Segment cells combine keys (`seg:area:X` + `active`).
- The reports live in a separate "Customer Reports" tab (master only) next to the Customer Dashboard, with 5 sections. 3A/3B/5/6A/6C are not built (AC12).
- Filters: Area (primary address) / Product (owned category) / Customer type (primary address type) / Source / Status (active at the as-of date). No Branch (decision 13). The dashboard got the same filters (optional `p_filters`); with a filter set, its revenue total = the filtered customers' revenue only.
- Value bands: exactly 4 thresholds that fall from first to last (DB check), so 5 ranges with no gap or overlap; each range includes its lower bound. "No purchase yet" is a 6th row so the bands sum to Total. The spec's ranges are configurable; a fixed count of ranges was chosen to keep "no gaps / overlaps" provable.
- Upgrade eligible = an active unit installed or bought more than `settings.upgrade_eligible_years` ago (default 5) [ASSUMED, spec].
- Active Units = unit count (not customers), so it has no list; every other ownership cell counts customers.
- Purchase frequency / year = bills ÷ transacting customers × 365 ÷ days [ASSUMED].
- Inactivity reason (free text ≤200) + next follow-up date are plain columns on customers, edited only from the report through an audited master RPC. They do not create a task (no new automation; a possible follow-up).
- Dissatisfaction reason = 5 fixed values on `ratings`; only for ≤3★; recorded by the master from the 6D list. "Reason not recorded" is shown as its own row.
- Export = CSV + browser print (decision 14), logged as audit_log `EXPORT` before the download. The inactive-list CSV holds the whole list (one call, ≤20,000 rows).
- Column re-ordering was added to the shared `useColumnPrefs`/`ColumnPicker` (optional; other reports unchanged).

### Phase 5 decisions (Customer Dashboard, 2026-12-26)
- One shared place: `_customer_metrics(org, from, to)` gives per-customer metric keys; the dashboard counts them and the list pages them (AC2). Base = `_customer_card_facts` at the as-of date (period end cut at today), so the dashboard matches the Working Dashboard.
- New = first non-cancelled invoice (any type) in the period. Legacy imports are matched by notes starting "Legacy Optech" (Section 0 #1) and are never New.
- Reactivated = existed before the period, inactive the day before it, activity in it, not New. Retention = active at start and still active ÷ active at start.
- Existing revenue amount = all period net revenue − New; its list = customers with bills who are not New. So the amount also covers bills with no customer or archived customers (sales-report total).
- Service Due = paid due (Phase 4 rule) or an active AMC with next_service_date within the same window. Cross-sell = sales opportunity open at the as-of date (open or moved to lead). Escalation = past SLA and unresolved, or a pending rework approval, at the as-of date.
- Referral status [ASSUMED]: converted = the referred customer has a non-cancelled bill. Rewards = the referral_points ledger (0 rows live).
- Master only: `_customer_dashboard_org` checks is_master(); the tab is hidden for others. Area / product / type / source / status filters and export are left for Phase 6 (spec build order).

### Phase 4 decisions (paid service schedule, 2026-12-26)
- The due is calculated live (`_paid_service_units`), not stored in a `paid_service_dues` table as Section 0 proposed. Every Part D rule is a time event or a change elsewhere, so a stored table would need 4 triggers plus a cron. Owner to confirm at review.
- No unit link on service tickets: a completed ticket matches the unit by customer + product (or category when the unit has no product), consistent with "one AMC covers every unit of its product".
- Service history = completed paid / warranty / amc / installation / rework tickets. Delivery and rental don't count.
- No backlog: the due is never before the day want service became Yes (`paid_service_from`, trigger) or the day after AMC / warranty cover ended. After that it is fixed, so a missed service stays overdue once.
- Any active non-voided warranty = free service [ASSUMED]; all 3 live warranties have visits.
- Card window = 7 days in settings [ASSUMED]. Interval per category (default 3), not per product, as approved in Section 0.
- Paid Service Due itself is the "service opportunity"; no service / AMC rows are written to customer_opportunities (would duplicate). AMC prospects = the AMC Eligible card.
- The WhatsApp `paid_service_due` reminder (another session, RO only) keeps its own rule; aligning it is a later item (no new sending in this spec).

## Decisions (2026-12-21) — New Sale quick-create product
- Quick-create asks for opening stock, because a product with 0 stock can't be sold (UI + create_sale block it).
- Master only, so no DB change. Allowing sales_admin later needs a SECURITY DEFINER RPC (that would also make the product insert + stock atomic).

## Sales KPI cards → Sales & Invoices (2026-12-21)
- Owner: cards belong on Sales & Invoices, not Reports; Reports back to before. 6 month cards replace the 4 sales cards, Today line per card, Quotation → Sale kept, Collected/Outstanding master only.
- Build calls: Quotation → Sale shown as a toolbar line (keeps 3×2 grid); "vs yesterday" chip and service-invoices note dropped; old i18n keys left.

## Decisions (2026-12-21) — WhatsApp stage messages fix (owner: "go with your recommendations for D1 to D5")
- D1: no bill message for service, AMC or rental bills; sales (product/spare) keep gvm_purchase_confirmation. A service bill = invoice an earlier ticket points at; checked at commit (deferred trigger). AMC/rent added by me because the "purchasing" wording does not fit (AMC already gets gvm_amc_registration).
- D2: rating message uses gvm_service_rating.
- D3: AMC/warranty visit + service-due reminders: later, separate feature.
- D4: customer-app login code needs a new Authentication template. Feature is OFF and unused, so not urgent; the owner creates it in the Wasi dashboard, then we map it.
- D5: invoice PDF template `gvm_invoice_pdf` (Header = Document) is created by the owner in the Wasi dashboard; Wasi's API drops header fields. invoice-share already points at that name.
- Only the two dispatcher functions are redeployed; the webhooks keep their 13 Oct build (it already includes delivery-status handling; redeploying would ship unrelated bot changes).

## Decisions (2026-12-24) — one product name + quick-add everywhere
- Owner: one full product name, no separate Brand/Model; "+ Add" wherever a product or spare is chosen.
- Add allowed for master, sales_admin, operation_admin; New Sale and Rent out master only because opening stock is created there.
- brand_id/model_id stay (tickets, reports, segments read them) and are filled by a DB trigger from the name.
- Approved rename of existing products turned out unnecessary (all 34 names are already complete).
## Decisions 2026-12-22 (technician-stock 1.2 own-stock switch)
- Switch stored as `settings.technicians_own_stock_only` (same mechanism as other org toggles: settings column, master-only by `settings_write_master`, edited in Masters > Settings > Inventory). Technician app reads it from the cached settings row, so it works offline.
- One alert per bill: new type `spare_not_own_stock` (operation_admin + master rows) lists every line not taken from his own stock, incl. typed spares. Replaces per-line `spare_use_shortfall` / `spare_billed_no_stock` and `custom_spare_billed` for new bills (old rows untouched).
- Installation cap is per SALE (fix round): create_sale makes one ticket per cart line and a product may be on two lines, so a per-ticket cap leaked. New `service_tickets.source_invoice_id` (insert trigger copies invoice_id; billing overwrites invoice_id, not this; NO FK - a 2nd FK to invoices breaks PostgREST embeds). Units left = sold on the sale - logged on every installation ticket from that sale; no sale / product not on it = 1 per ticket. Back-fill: open installation tickets only (completed ones already lost the link). Advisory lock per sale while billing.
- Inventory page lists warehouse rows + items only technicians hold (warehouse 0, no adjust/threshold controls). Other screens (sale stock gate, dashboard, limits) still get warehouse rows only (`includeTechnicianOnly` flag).
- "My stock" in the job picker subtracts spares of bills for other visits still waiting in the outbox (stops two offline bills passing for the same held spare).
- Deploy order: migration 20270311100000 before the app; rollback: app first. Settings save also leaves the switch out when the loaded settings row has no such column.

## Decisions (2026-12-26) — product form
- Owner: remove Product line, call Price "Selling price". The line is still stored and filled in automatically; existing products keep theirs.

## Decision 2026-12-26 (split-amc-warranty)
- Owner chose to split the sidebar "AMC & Warranty" page into two items (not a customer, Reports or Service tab). Roles unchanged: master only.

## Quotation builder (2026-12-26, owner approved)
- Unit price is editable per quote. Replaces the 2026-11-27 D2 rule (no per-line price override).
- Price cuts + discount together stay within `settings.discount_admin_max`.
- Quote-only items allowed (`quotation_items.item_id` null); must be matched/added to the catalogue before converting to a sale.
- Only master saves quote changes back to the catalogue.
- Solar was only an example (owner 2026-12-26): no solar product line or GST rate needed.

## Decisions (2026-12-26) — sale date
- Owner: New Sale takes a sale date; staff 30 days back, master within the current financial year; the bill carries that date and the entry time is kept.
- Old sales (2020 onwards) do not go through New Sale (stock, GST bills, WhatsApp); Excel import proposed, open.

## Decisions (2026-12-26) — AMC working module
- Decisions: PLAN.md section 6. Sales persons call, round robin (own rotation table, not the lead one); all call results in features/amc-call-outcomes.md; AMC page = master + operation_admin; one visit counts for AMC and warranty on the same product; Mohanraj and Marimuthu are real.
- Consent guard: a customer's STOP is enforced only in `sendMessage` (`_shared/wa-consent.ts`). A new event key is treated as non-job until it is added to the JOB list there.
- Found: no automatic WhatsApp message checks STOP. `runAmcReminders` also does not skip renewed or cancelled contracts, and runs inside quiet hours. Fixed in feature whatsapp-consent-guard.
- Found: both live AMC contracts have 0 visit tickets (deleted in the 2026-12-19 clean-up).
- Found: a product sold with AMC and warranty gets both visit schedules, often on the same day. Decision D7.
- 2026-12-28 automation: one rule "whatever is due by Sunday" instead of a Monday batch plus daily catch-up; AMCs ended over 30 days ago get no call; one alert per person, not per call.
- `tasks.agreed_due_date` is set by the system only. Lateness of AMC calls is measured from it, never from `due_date`.
- Go-live of features 3-5: mark the test sales accounts `is_test` first, else they get real customer calls.

## Accounts upgrade (2026-12-28, plan approved)
- Source is the owner's shared chat; his own words ask for simple categories, sales / service revenue, asset cost per month, break-even, few sections. Plan: PLAN.md "Accounts upgrade".
- Found: Accounts P&L subtracts stock when bought, Sales Management when sold, so the app shows two net profits.
- Approved: A1 stock counts when sold, no GST. A2 AMC and rental under Service. A3 common costs split by revenue share. A4 cash, bank, loans in release 2, balances typed. No live DB change until named.
- Built on `feat/accounts-upgrade`. Items without a cost price take the cost share of that source's other bills and are shown as an estimate. In the running month, fixed costs still expected come from last month: added to break-even, shown as a note under net profit.
- Deploy order: migration before the app.
- Open: asset lives need the owner's / auditor's confirmation (computers 3 y; interior, CCTV, office equipment, name board, tools 5 y; vehicles 8 y; furniture, electrical 10 y). Owner dashboard top cards and Sales Management keep their older profit calculation. The year comparison still includes stock purchases. Technician ESI, PF, food and stay reach Accounts only if logged.
