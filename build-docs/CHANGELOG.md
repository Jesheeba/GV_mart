# CHANGELOG — Leads Dashboard Enhancement

## 2026-12-29 — amc-booking-gate (migration 20270402100000, NOT LIVE: goes live with features 3 and 5)
- No technician is sent to an AMC or warranty visit until someone has called the customer and booked date, time and technician. Paid, installation, delivery and rental jobs are unchanged.
- Task window for a visit: customer, history of the date, booking form, nine other call results. A sales person's "already serviced" / "not wanted" is confirmed by the operations manager.
- AMC and warranty visits leave the My Day confirmation calls; the task replaces them.
- Migrations of features 3 and 4 renumbered to 20270401100000 and 20270402100000: main already uses 20270329100000 for accounts-upgrade.

## 2026-12-28 — amc-automation (migration 20270401100000, NOT LIVE: goes live with features 4 and 5)
- Every night at 00:10 IST: renewal and service calls are added to My Tasks, shared between sales persons in turn, unfinished calls move to the next working day, late calls are reported to the operations manager. 06:30 check alerts the master when it did not run.
- A moved call stays red: lateness counts from the agreed date (`tasks.agreed_due_date`).
- Masters > Settings > AMC calls: three numbers and "Run now" (master). Test mark on staff accounts (`profiles.is_test`, master only).
- Service calls cannot be closed by hand; their result form comes with feature 4.

## 2026-12-28 — accounts-upgrade, release 1 (migration 20270329100000 LIVE 2026-12-28)
- Accounts has five tabs: Dashboard, Revenue, Expenses, Assets, Reports. Break-even on top; sales and service apart; add an expense from any tab.
- Expense categories carry group, side, direct/indirect, fixed/variable. Big purchases become assets with a monthly share.
- One profit calculation (`report_accounts`) for Accounts and the owner dashboard's profit chart. Old P&L tab removed.
- While some revenue has no known cost, break-even says it is not reliable and hides the bar.

## 2026-12-28 — amc-renewal (migration 20270328100000 LIVE 2026-12-28)
- A new AMC is linked to the one it renews, on all sale paths. Renewal task with ten call results, reasons for no, reopen, renewal with bill (`renew_amc_contract`), list with six views (`list_amc_renewals`).
- Renewal tasks close and move only by saving a call result. Task window: customer, plan, price, call result form, Renew form (en + ta).
- No tasks are created automatically yet (feature 3); no Renewal page yet (feature 5).

## 2026-12-28 — whatsapp-timer (migration 20270327100000 LIVE 2026-12-28 10:23 UTC)
- pg_cron + pg_net start the WhatsApp jobs every 5 minutes; the master is alerted if they stop. The three GitHub schedules are removed.

## 2026-12-28 — amc-service-ledger (migration 20270326100000 LIVE 2026-12-28)
- Every promised AMC/warranty visit kept with original, current and actual date, status and a permanent move log. AMC + warranty visits of one product within 15 days share one job.
- New actions `reschedule_service_visit`, `create_service_visit_job`; `delete_service_ticket` refuses the open job of a promised visit (clear message, en + ta).
- Backfill rebuilds the visits of existing contracts and warranties; it creates no jobs.

## feat(quote-pick-list): pick Included / Not included lines used before (2026-12-28, no migration)
- Each row on a quotation suggests lines from active products and the latest 300 quotations: own box first, then the other box (marked), most used first. New text is still allowed and is suggested once saved.
- On phones the row's text takes the full width.

## 2026-12-26 — whatsapp-consent-guard (LIVE 2026-12-26: wa-milestone-dispatch v20, wa-dispatch-now v18, wa-scheduled-tasks v33, invoice-share v5; on main d4dde460)
- STOP / STOP ALL are now checked in `sendMessage`, for every sender and retry.
- AMC renewal reminders skip cancelled and already renewed contracts and go out only 8 am - 9 pm.

## feat(service-filter-chips): status and type buttons on the Service page (2026-12-26)
- Row 1: All, Open (was Unassigned), Assigned (new), Pending, Completed, Cancelled, Overdue. Row 2: Paid, Warranty, AMC, Rent, Rework. Missing product and Repeat complaint buttons removed. No DB change.

## feat(quote-builder-editor): one page to build and edit quotations, with the print layout (2026-12-26, no migration)
- New and Edit share one page with a live preview of the printed sheet. Per quote: price, specs, quantity-only items, inclusions, exclusions, terms, advance; each block can be hidden without losing its text.
- Quick Add for product, specification, additional item, inclusion, exclusion, clause. Only master can also save to the catalogue.
- Quote-only items must be matched to a product before Convert to Sale. New Sale shows the agreed advance; it is never filled in automatically.
- The Edit popup is removed. Lead-only quotes now print the lead's name and mobile.

## feat(quote-templates): quotation details per product, saved terms, default advance (2026-12-26, migration 20270323100000 LIVE)
- Masters > Products: "Quotation details" (specifications, included, not included, terms, advance). Masters > Settings: "Quotations" (default advance, saved terms). Master only.
- Used by quote-builder-editor.

## feat(quote-line-pricing): price per quote, quote-only items, frozen names (2026-12-26, migration 20270321100000 LIVE)
- Server side of the quotation builder: a price can differ from the catalogue on one quote; price cuts + discount share the discount limit; items outside the catalogue allowed until conversion; storage for specs, quantity-only items, inclusions, exclusions, terms, advance.
- Convert to Sale is switched off with a note while a quote has such an item. Quotation lines can be written only through the two quotation functions.
- Screens to edit all this come with quote-builder-editor.

## feat(sale-date): choose the sale date on New Sale (2026-12-26)
- Sale date box on the first step (default today). Bills, bill lines, warranty, AMC and the customer's product run from it. Staff 30 days back, master to 1 April, no future dates; checked on the server too.
- Migration 20270318100000 (create_sale, _sale_create_line_invoice, invoices.entered_at). Applied live 2026-12-26. Doc: features/sale-date.md.

## feat(product-form): Category comes first (2026-12-26)
- Field order is now Category, Product name (full name: product / brand / model), Selling price, in Masters → Products and every "+ Add product" box. No DB change.

## feat(split-amc-warranty): AMC and Warranty are separate sidebar pages (2026-12-26)
- "AMC & Warranty" replaced by "AMC" (/admin/amc: plans, Sell AMC, contracts) and "Warranty" (/admin/warranty: list, serial add/edit). Both master only, as before.
- Android: `technician-test` build 6 published 2026-12-26 (checksum, signature and packed app checked). Production build 7 (identical files) published the same day on the owner's go; next build on either channel = 9.
- /admin/amc and its nav key are unchanged, so old links and sidebar pins still work. No database change. Doc: features/split-amc-warranty.md.

## feat(product-form): no Product line box; "Price" is now "Selling price" (2026-12-26)
- Product line removed from Masters → Products and "+ Add product". `products.category` is still saved, because AMC, technician skill matching and reports read it: `productLineFor` takes it from the name / product category words, else a known brand, else water (RO). Editing a product never changes its line.
- "Selling price" (en + ta) for products and spares. No DB change.
- Android build 8 on both channels, includes "+ Add" inside the picker list.

## fix(ota): Android update bundle no longer contains earlier bundles (2026-12-26)
- `scripts/ota-publish.mjs` leaves `ota/` out of the zip: 1.8 MB instead of 40 MB (each release used to pack all earlier ones).
- `technician-test` build 4 published (main 9b0a5c46: one product name + quick-add, tech stock hand-over, everything since 17 Nov); needs native build 5. Production build 5 (identical content) published the same day on the owner's go; next build on either channel = 6.
- Serial barcode scan needs the CAMERA permission, so it only works after a new Play Store build.
- Checks: full suite 2861 pass / 17 skipped; checksum + signature verified; packed app opened, technician and master logins OK, 0 page errors.

## feat(product-one-name): one full product name, and "+ Add" in every product/spare picker (2026-12-24, migration LIVE 2026-12-26)
- Brand and Model boxes removed from every form; products show as one name (name + model + brand, nothing repeated) in the admin, technician and customer apps.
- "+ Add product" / "+ Add spare" in New Sale, Quotations, Purchase, Bill entry, New Complaint, ticket editor, Convert to sale, Sell AMC, Rent out, spare hand-over, Suppliers and the Masters panels. The new item is selected at once.
- 2026-12-26: labels "Product Category" (New Complaint, Masters, Add product) and "Product/Brand/Model" (New Complaint, ticket editor), English + Tamil. "Selling price" on the invoice and quotation screens (print sheets too, was "Rate") and in the invoice PDF, which now also prints the one-line product name (was placeholder brand · model · name); `invoice-share` v4 deployed 2026-12-26. Same labels in Rentals (Rent out, list) and in the Sales / Service report category columns and CSV.
- 2026-12-26: "+ Add" moved into the picker's own list (always in view), so existing items and adding are in one place.
- Who: master, sales_admin, operation_admin; New Sale and Rent out are master only (they also ask opening stock).
- Migration 20270304100000: brand/model trigger + `quick_add_item`; must be live before this UI. Doc: features/product-one-name.md.

## feat(delivery-handover) step F: delivery hand-over + delivery pay (2026-12-22, NOT live)
- Migration 20270315100000 + rollback + `supabase/tests/delivery_handover.test.sql` (NOT applied, SQL test not run). Pins (live md5): verify_visit_otp c757f681, admin_override_visit_completion 6a74fba1, tech_mark_delivery_picked_up 4a724346, set_warranty_serial c1e57756 (read only); step D my_stock_ledger prosrc 7491294a. Apply after A..E, before the app.
- `delivery_handovers` + `delivery_handover_units`; `create_delivery_handover`, `accept_delivery_handover` (idempotent), `cancel_delivery_handover`, `delivery_handover_choices`, `deliveries_due`; reassign / cancel triggers; close gates (OTP, override, completion trigger); `tech_mark_delivery_picked_up` refuses; D5 `settings.delivery_job_pay` -> pending installation credit; ledgers count the two delivery reasons.
- Fix round: reassignment void moves no stock (no false recount alert, no sold unit counted back); `_release_unstarted_jobs` re-issued to keep an accepted delivery on breaks / check-out; D5 notice to ops + master; panel shows legacy pick-ups, locks set serials for non-master, labelled signature group; Deliveries tab links unassigned rows to the ticket; accept card shows server-accepted state; Settings 'Technician pay' subheading; labels for 'delivered' ledger kind, outbox kind, 2 notification types, 3 refusals.
- App: admin ticket detail "Delivery hand-over" card + Technician stock "Deliveries due" tab (units, serials, source, office signature, cancel pending); technician job "Accept products" with signature replaces "Picked up from office" (offline queued, outbox op `delivery_handover.accept`), route stays hidden until accepted; Settings "Delivery-only job pay (₹)"; credits list labels delivery pay; OTP / override show handover_missing. en + ta, types, vitest.


## feat(technician-stock) step E: suggested quantities (2026-12-22, NOT live)
- Migration 20270314100000 + rollback + `supabase/tests/tech_stock_suggest.test.sql` (NOT applied, SQL test not run). New function only, no pin. Apply after A..D, before the app.
- `suggest_handover_qty(technician_id)`: ops staff; per active spare, his last-30-days use (service_use_van + service_use_shortfall) minus his balance minus qty on his pending hand-overs (`on_the_way`), > 0 only, biggest first.
- App: hand-over form "Suggest" button (needs a technician; picker locked while loading) adds editable spare lines, keeps lines already filled, locks the item lines while loading, shows "Suggested Q: used X, holds Y, Z waiting" (linked to the qty box) under suggested lines and a plain status (added N / already on the form / nothing to suggest / error). en + ta, types, vitest.

## feat(technician-stock) step D: disputes, ledger, cleanups (2026-12-22, NOT live)
- Migration 20270313100000 + rollback + `supabase/tests/tech_stock_ledger.test.sql` (NOT applied, SQL test not run). Pin: refresh_operational_alerts live md5 67958225. Apply after A + B + C, before the app; roll back app first.
- `resolve_handover_dispute(item_id, note)`: ops staff close a line accepted short (`resolved_at/by/note`); no stock moves.
- `technician_spare_ledger`: every item type, + `item_type`, `qty_damaged` (part of returned). `my_stock_ledger(from, to)`: technician's own movements (handed over / used / returned / damaged), default last 30 days.
- `technician_stock_levels_write_ops` dropped: balances change only through the definer RPCs.
- 24h hand-over alert: "Hand-over waiting for technician", technician named, to operation_admin + master.
- App: "Close difference" + note on the short line (admin hand-over list; closed lines show date + note, Stock log flag clears); ledger Item (with type) + Damaged columns; technician My Stock shows "My stock movements (last 30 days)" (cached offline). Inventory technician-only rows (step B) confirmed for product / gift with tests. i18n en + ta, types.
- Fix round: dispute close refused for old hand-overs that moved the full qty (office takes the part back with a return; UI shows the hint); 24h alert says "waiting for office signature" for old unsigned ones; my_stock_ledger max 366 calendar days; own error keys notFound / legacyFullMove; stale refusals close the form with a toast; note form focus/Escape; movements list wraps names, shows item type, Retry. SQL test 62 checks, NOT run.

## feat(technician-stock) step C: returns requested by the technician + all item types (2026-12-22, NOT live)
- Migration 20270312100000 + rollback + `supabase/tests/tech_stock_returns.test.sql` (82 checks; NOT applied, SQL test not run). Pins: create_spare_return live md5 9de755e8; create_spare_handover step A prosrc md5 3b467d28. Apply after steps A + B, before the app; roll back app first.
- D4: create_spare_handover accepts product / spare / gift; admin item type picker shows all three.
- New `request_spare_return` (idempotent on a phone-made request id), `receive_spare_return` (office signature, received qty per line, row lock), `reject_spare_return` (reason). `create_spare_return` re-issued SECURITY DEFINER: any item type + reason, same stock rule. Unused -> warehouse (`return_unused`); damaged -> written off (`return_damaged`) + alert to operation_admin + master; request alert `return_requested` to both.
- Ops direct-write policies on return tables dropped. Ledger "Returned" counts the new reasons.
- App: technician Return screen (item, qty, Unused / Damaged, note + photo, signature; offline outbox op `spare_return.request`) and his returns list with status on My Stock; admin Returns tab: incoming requests (receive with signature + qty / reject with reason), direct entry (any item, reason, note), history with status + source. i18n en + ta, types.
- Fix round: open requests unpaged; no photo download in lists; offline cache for My Stock / My Returns; photo shown in a dialog, server accepts only `data:image/` photo + signatures; gift/product delete guards see technician stock + hand-over/return lines; received returns dated the IST receive day; stuck return op named in the sync panel; hand-over form warns on product/gift lines (double-count open question for owner); rollback folds qty_received and keeps step C ledger view.

## feat(technician-stock) step B: own-stock switch, one alert per bill, installation cap per sale (2026-12-22, NOT live)
- Migration 20270311100000 + rollback + `supabase/tests/tech_stock_own_stock_switch.test.sql` (NOT applied, SQL tests not run). `create_service_invoice` re-issued (live md5 d6917f7b pinned). Apply migration before the app; roll back app first.
- `settings.technicians_own_stock_only` (default OFF, master-only). OFF: same stock order, one `spare_not_own_stock` alert per bill to operation_admin + master. ON: refuses spares he does not hold and typed spares.
- Installation cap per sale: `service_tickets.source_invoice_id` (insert trigger, no FK), `installation_units_left`, advisory lock per sale.
- App: Settings switch, "My stock" first in the job spare picker (offline cache, queued bills subtracted, retry), installation cap UI, Inventory Warehouse / With technicians / Total. Old SQL tests updated for the alert + cap change. i18n en + ta.

## feat(technician-stock) step A: hand-over accept, stock moves when the technician accepts (2026-12-22, NOT live)
- Migration 20270310100000 + rollback + `supabase/tests/tech_stock_handover_accept.test.sql` (NOT applied, SQL test not run). Pinned live md5s in the header.
- Office signs at create (`create_spare_handover` + `p_admin_sign_url`); new `accept_spare_handover` (technician signs, received qty per line, idempotent replay) and `cancel_spare_handover`; warehouse-short / received-short alerts to operation_admin + master.
- Spares only for now (products/gifts refused until they can leave technician stock). Ops direct-write policies on hand-over tables dropped; `admin_sign_spare_handover` definer, pending + unsigned only.
- App: technician accept screen (offline via outbox, "waiting to send" marker), history "N of M received", home badge, admin create/sign/cancel with plain errors, print sheet "Received" column, Stock-tab log lists accepted only. `ReportDiscrepancyDialog` removed; old queued confirm/report ops still replay. i18n en + ta.
## feat(technician-unsent-work-report): office is alerted when a phone can't send visit work (2026-12-22, LIVE)
- Phone reports stuck visit/bill jobs (or ones failing 30+ min) at most every 15 min; staff get "Work not reaching the office: <technician>" with ticket, customer and the bill figures (service Rs, spares x qty, spares not in inventory, payment).
- Migration 20270302100000 (new function `report_technician_unsent_work`) + rollback; applied live 2026-12-22 (md5 a12f0359, authenticated + service_role, no anon). Doc: features/technician-unsent-work-report.md.

## fix(technician-sync-reliability): technician work no longer stays stuck on the phone (2026-12-21)
- Weak signal / no server answer / expired login never makes a queued job `stuck` any more (retries about once a minute); only real server refusals count (8 → stuck).
- Stuck jobs are sent again every time the app opens (and on reconnect / back to foreground, max every 5 min), so bills refused before a server fix recover without the Retry button.
- Jobs cut off mid-send (`syncing`) are picked up after 2 min and counted as pending; the OTP step sends the whole visit (start, photos, SOP, checklist, bill) and names the job that blocked it; stuck panel shows the server's reason instead of "[object Object]".
- App only (sync.ts, outbox.ts); no DB change. Doc: features/technician-sync-reliability.md.
## wa-wire-remaining-stages steps 1-2 (2026-12-21, branch feat/wa-wire-remaining-stages, NOT applied/deployed)
- Migration 20270303100000:
  - Warranty and rental visits scheduled at sale no longer queue "complaint registered" (insert trigger WHEN clause only).
  - Adds 4 template mappings: visit_confirm.amc, visit_confirm.warranty, warranty_missed_visit, paid_service_due.
- wa-scheduled-tasks gains 3 jobs (every tick, quiet hours respected):
  - AMC/warranty visit confirmation 2 days before ("visit no. k of n").
  - Missed warranty visit.
  - Paid service due (RO, +3 months, 3 days before).
- New `_shared/wa-visit-reminders.ts` (pure rules).
- Confirm Date / Change Date taps:
  - Confirm marks the visit confirmed (drops off the office call list) and replies with the date.
  - Change, or a paid-service tap, raises one call-back task and replies.
  - The webhook accepts all 3 likely tap shapes. Strings in en + ta.

## fix(service-override-bill-check): office "Override OTP" can no longer close a visit with no bill (2026-12-21, LIVE)
- `admin_override_visit_completion` refuses with `bill_missing` while the ticket has no invoice (same rule as `verify_visit_otp`). Ticket detail shows "The technician's bill hasn't reached the office yet…" (en + ta) instead of "Action failed".
- Migration 20270228100000 + rollback (supabase/rollbacks), applied live 2026-12-21 (md5 8c35c9c6 -> 6a74fba1, grants unchanged). Doc: features/service-override-bill-check.md.

## feat(sales-kpi-on-sales-page): sales KPI cards moved to Sales & Invoices (2026-12-21)
- Sales & Invoices: the 6 cards (target, GST switch, Collected, Outstanding) replace Today's Sales + Product/Spares/AMC Today cards; each card has a "Today: ₹x" line in the current month; follows the page's Month picker; Quotation → Sale kept as a toolbar line.
- Reports → Sales: Sales KPIs row removed (tab as before). No DB change.
- MERGED main 957b5206; live on production (checked with master test login, writes blocked).

## fix(whatsapp-stage-messages-fix): merged to main e6046a22 + 4 functions DEPLOYED (2026-12-21)
- Versions: wa-milestone-dispatch v18 and wa-scheduled-tasks v30 (no JWT, own secret); wa-dispatch-now v16 and invoice-share v3 (JWT). Same JWT settings as before; each answers 401 without a key.
- v2 is still OFF (scope = test phone), so customers get nothing new yet. invoice-share's business send needs `gvm_invoice_pdf` to exist in Wasi.
- Rollback: redeploy from `_local_only/backups/2026-12-21_wa_functions_deployed`.

## fix(whatsapp-stage-messages-fix): migration APPLIED LIVE as 20270226100000 (2026-12-21)
- Renumbered from 20270225100000: a parallel session had taken that version (service_bill_replay_conflict; it does not touch the invoice trigger or the mappings). Contents unchanged from the rehearsal.
- Post-apply: function md5 841de4b9…, deferrable initially-deferred constraint trigger, anon/auth cannot execute, 0 feedback mappings left on gvm_customer_feedback. Rollback: rollbacks/20270226100000_*.

## feat(whatsapp-stage-messages-fix) Phase 1: code + tests, nothing live (2026-12-21)
- Migration 20270226100000 + rollback (NOT applied): bill message for product/spare sales only (D1, deferred check at commit); rating → gvm_service_rating (D2).
- wa-scheduled-tasks: AMC renewal reminder now sends amc_number and a formatted date (was failing every time).
- invoice-share: template name → gvm_invoice_pdf (owner creates it in the Wasi dashboard with a Document header).
- Live dispatcher bundles (12 Oct) saved in `_local_only/backups/2026-12-21_wa_functions_deployed` as the rollback copy.

## fix(service-bill-replay-conflict): a technician's bill can no longer vanish behind another bill (2026-12-21, LIVE)
- `create_service_invoice` replay branch: a replay that differs from the bill on record (charge or spare lines) no longer passes silently; staff (operation_admin + master) get a `service_bill_replay_conflict` alert with the technician's figures. Same bill replayed = unchanged. Migration 20270225100000 + rollback (supabase/rollbacks), applied live 2026-12-21 (md5 d3a01fb1 -> d6917f7b, grants unchanged); no app change.

## feat(invoice-numbers): GST invoice numbers 2026-27/1 … (2026-12-21, LIVE)
- Migration 20270222100100: `invoices.invoice_fy/invoice_seq` set by trigger (financial year in IST, restarts 1 April; test customers in `TEST/n`), generated `invoice_no`, unique per org+year, unchangeable; existing bills numbered per year in creation order with their triggers off. Rollback included.
- Screens show `2026-27/5` (bill page + print, WhatsApp text, Sales list + search, cancellations, credit note, ticket "created from invoice", customer booking detail); share dialog + PDF use it (file `GV-MART-Invoice-2026-27-5.pdf`); WhatsApp invoice vars use it once the held functions deploy.
## feat(sales-kpi-cards): sales KPI cards + monthly target on Reports → Sales Management (2026-12-21, LIVE)
- 6 cards on top: Total sales (target bar + % achieved), Product (units), Spare (invoices), AMC (AMC sold), Collected (green), Outstanding (red); With/Without GST toggle; change lines vs Compare With.
- Master sets one total-sales target per month (dialog: month, amount, GST basis; remove). Year view sums months.
- Migration 20270224100000 (new only): `sales_targets`, `set_sales_target`, `report_sales_kpi`; rollback file; SQL test file. Applied live 2026-12-21 (renumbered from 20270223100000 after a parallel-session version clash); merged to main.

## feat(customer-reports): approved customer reports + common filters / export (Customer Management Phase 6, 2026-12-26; migration 20270325100000 LIVE 2026-12-26)
- Reports → Customer Reports (master only), with five sections:
  - Base & growth: Report 1 table and the new-customers-by-month chart.
  - Retention & loyalty: Report 2 table, inactivity analysis, and the inactive list with editable reason and follow-up.
  - Value segments: 3C.
  - Segmentation & intelligence: 4A ownership, 4B water, 4C matrix, 4D completeness.
  - Customer experience: 6B ratings and 6D reasons, which can be recorded on ratings of 3★ or fewer.
- Every number opens its customers (count = list). Tables sort on every column; columns can be shown, hidden and re-arranged. CSV and print export use the current filters and are logged.
- Area / Product / Customer type / Source / Status filters on the Customer Dashboard and on every report. There is no Branch filter, because the app has none.
- Migration 20270325100000:
  - 5 columns: 2 settings, 2 customers, 1 ratings.
  - `_customer_metrics` re-issued with `churned`, last activity and purchase count; 3 dashboard RPCs re-issued with optional `p_filters`.
  - 6 read RPCs and 3 audited writes, plus a rollback.
- Settings → Customer profile: value ranges (4 thresholds) and upgrade age (default 5 years).

## feat(customer-dashboard): shared customer metrics + Customer Dashboard (Customer Management Phase 5, 2026-12-26; migration 20270322100000 LIVE 2026-12-26)
- Reports → Customer Dashboard (master only): 14 KPI boxes + Referral Customer List + Rewards for Day / Week / Month / Year / Custom, compared with the same period last year. Every box opens its customers (paginated) → profile.
- One shared SQL place, `_customer_metrics`: per-customer metric keys, revenue, rating, points. Base = the Working Dashboard's card facts, so Total / Inactive / AMC Renewal Due match the cards. Revenue = the sales reports' net revenue (`_report_invoice_base`).
- Migration 20270322100000: new read-only functions only, plus rollback. Filters and export are left for Phase 6.

## feat(paid-service-schedule): paid service schedule + Paid Service Due card (Customer Management Phase 4, 2026-12-26; migration 20270317100000 APPLIED LIVE 2026-12-26, merged to main)
- Each owned unit with want service = Yes and no AMC / warranty cover gets a next paid service, calculated live (`_paid_service_units`): last completed service (or purchase date, or a staff first due) + N months, never earlier than the day the schedule started; a missed due stays overdue once.
- Customers page: card 8 "Paid Service Due" (overdue + next 7 days, window in Settings → Customer profile). Customer Data: Existing products shows each unit's paid service (date + Overdue / Due soon, or AMC / warranty / not wanted / needs first due) and Book service (existing New Complaint page); the unit dialog asks for a first due when there is no purchase date. Masters → Product categories: "Paid service every (months)", default 3.
- Migration 20270317100000 (additive; card keys / facts / save_customer_unit re-issued, md5-pinned) + rollback.

## feat(customer-opportunities): suggestions, customer interest, opportunities, Move to Lead (Customer Management Phase 3, 2026-12-21; migration 20270316100000 APPLIED LIVE 2026-12-26, merged to main)
- Customer Data tab gains Section 5 "Customer interest": the rules engine suggests product categories from ticked problems, products owned, Section 3 needs and the latest water reading (hardness ≥ 1500 → Scale Remover not Softener; TDS ≥ 500 with no RO → Domestic RO; thresholds in Settings → Customer profile). Staff record Yes/No + mandatory reason (+ date for Yes, optional budget and model). "Add product" for anything not suggested.
- A Yes is one open sales opportunity (GV price, budget, reason, date, owner, source). "Sales opportunities" block with product filter and **Move to Lead** (master/sales_admin): one lead even if pressed twice; an open lead for the same customer + product is linked instead. Lead won / lost / reopened / converted / deleted flows back to the opportunity.
- "Existing products" block: the customer's active units as a flat list.
- Migration 20270316100000 (additive; move_lead_to_customer re-issued with one set_config line, md5-pinned) + rollback. Rehearsal 81/81 on live (rolled back); rollback exercised; residue clean.

## feat(customer-data-form): Customer Data tab — Customer Management Phase 2 (2026-12-21, migration 20270227100000 APPLIED LIVE, merged to main)
- The customer page's "Water & household" tab becomes **Customer Data** for master/ops/sales_admin, with four sections that each save separately:
  1. Household: family size, property type (Individual House / Apartment / …) and own or rented on the primary address, drinking and external water source.
  2. Water problems: ticks from a master list, plus Create Problem.
  3. Products owned: a Yes/No per category; units (brand, variant, date, where bought, want service) or needs (budget, date, variant, notes); Create Product. GV sales show up automatically.
  4. Water tests: history, report upload, "want a test?" task.
- Also on the tab: recommended solution + follow-up date, and Google review "requested" date.
- Settings: "Customer profile" required fields drive the Incomplete Profile card.
- Migration 20270227100000 (additive; 5 re-issued functions md5-pinned) + rollback. Rehearsal 97/97 on live (rolled back).

## feat(customer-cards): Customers working cards — Customer Management Phase 1 (2026-12-21, LIVE)
- Admin → Customers has 10 cards: Total Customers, Active AMC, AMC Renewal Due, Inactive Customers, App Installed, Incomplete Profile, Location Pinned (Pinned / Not pinned toggle), AMC Expired, AMC Eligible, Google Reviews Received. Every card shows its count. Paid Service Due comes in Phase 4.
- Migration 20270223100000 (APPLIED LIVE 2026-12-21 on owner "go apply", guarded single transaction, version registered, post-check clean):
  - `settings.customer_inactive_months` (default 12, 1–60, on Masters → Settings).
  - `_customer_card_facts` is the one rule source.
  - `customer_card_counts` and `customer_card_list` (paged, filtered in SQL, exact total). Rollback file included.
- The list no longer builds ID sets in the browser (that broke above ~15k IDs). The CSV export pages 200 at a time.
- Card counts and lists both leave out test and archived customers.

## fix(service-bill-stock-shortfall): finished jobs no longer come back (2026-12-19)
- Bill no longer refused for a spare with no van/warehouse stock: billed, stock untouched, staff alert `spare_billed_no_stock` (migration 20270220100000, applied live 2026-12-21).
- OTP needs the bill: `verify_visit_otp` raises `bill_missing`; the app sends the visit's queued bill first (`flushVisitBill`) and shows the server's reason if it is refused.
- Removes Copilot's live wrapper (create_service_invoice -> create_service_invoice_v20261114); one function again. Rollback restores the 19 Dec live state.
## feat(service-cancelled-columns): Cancelled tab shows what/why/who/when (2026-12-21)
- Service > Cancelled (table view): Ticket · Customer · Type · Product · Cancellation reason · Cancelled by · Cancelled on.
- Technician is dropped there (it is cleared on cancel; owner's choice). Other tabs and Kanban are unchanged. `TICKET_SELECT` gets the canceller's name (hinted FK). No DB change.
- Status 2026-12-21: MERGED to main (owner "merge it into main"), fast-forward.

## feat(service-completed-columns): Completed tab shows results, not booking details (2026-12-21)
- Service > Completed (table view): Ticket · Customer · Type · Technician · Rating · Google review · Bill · Productivity. Complaint/Priority/Appointment/SLA stay on the ticket page; other tabs and Kanban unchanged.
- One extra read (`listCompletedTicketExtras`, ids in batches of 100) only while Completed is shown. Pure helper `lib/completedTicketSummary.ts`. No DB change.
- Status 2026-12-21: MERGED to main (owner "merge it into main"). No DB change.

## feat(sale-spare-quick-create): create a spare from New Sale (2026-12-21)
- Items → Spares picker: "+ Create spare" (master only). Dialog saves the spare plus its opening stock, then adds it to the cart. Duplicate names are blocked.
- Shared `QuickCreateItemDialog` now backs both the product and spare dialogs; `quickCreateProduct.ts` renamed to `quickCreate.ts`. No DB change.

## feat(sale-product-quick-create): create a product from New Sale (2026-12-21)
- Items → Product picker: "+ Create product" (master only) when the typed name isn't an active product. Dialog saves the product plus its opening stock, then adds it to the cart. Duplicates are blocked.
- New: `QuickCreateProductDialog.tsx`, `quickCreateProduct.ts` (+ test), `addOpeningStock` in services/inventory.ts; `CreatableSelectField` exported. No DB change.

## feat(ticket-numbers): tickets numbered #1, #2 … (2026-12-21, LIVE)
- Migration 20270222100000: `doc_counters` + `_next_doc_no` (row-locked, gapless), `service_tickets.ticket_no` set by trigger, unchangeable, unique per org; existing tickets numbered in creation order with their triggers off; customer `list_my_tickets_filtered` returns `ticket_no` and its Booking number filter matches `12`/`#12`. Rollback file included.
- Screens show `#n` (Service list/kanban/detail, header search, rework, lead, New Sale, New Complaint hint, system pages, customer bookings); admin + header search by number; old code still found.
- WhatsApp `ticket_ref` = `#12`, `complaint_number` = `12` (wa-event-context, wa-scheduled-tasks). Deployed: wa-scheduled-tasks v29. Held: wa-milestone-dispatch, wa-dispatch-now, wa-otp-dispatch, wasi-webhook, whatsapp-webhook (last deployed Oct/Nov; a deploy would also ship ~2 months of unrelated shared WhatsApp changes) — until deployed, their messages keep the old short code.
## feat(complaint-default-date): New Complaint date defaults to today (2026-12-21)
- Admin → Service → New Complaint: the appointment date now starts on the day the ticket is created (IST); staff can still pick another day.
- Saved drafts keep their date unless it is empty or already past (then today). Helper `complaintDateOrToday` in `src/lib/validation/service.ts`.
- Status 2026-12-21: SHIPPED. Main b9bbd09 (fast-forward), full suite 2279 pass / 17 skipped, tsc clean, Vercel deploy completed.
- No DB change.

## feat(customer-wa-rating): customer rates the service from WhatsApp (2026-12-19)
- Technician app: no rating screen after OTP; goes home with a "customer will get a WhatsApp to rate" toast. RatingPage, its route, hooks and queue functions removed; old queued rating items still drain (sync.ts unchanged).
- New public page `/rate/:token` (no login, en/ta): 1-5 stars + optional comment; Google review button only at or above `review_link_min_stars` (owner: 5). Below it: low_rating notification to operation_admin + master.
- Edge Function `rate-visit` + migration 20270221100000 (`rating_links`, three service_role-only functions). Customer rating credits the technician (`google_review_clicked = true`).
- Fix: feedback WhatsApp now passes `feedback_link` (template param), so the send no longer fails with missing_param, and creates a one-time 14-day link per visit.
- Customer app booking page: Google button follows the same threshold.
- Feedback runs on every 5-minute tick (soon after completion), honours the scheduled_tasks switch, holds 9 pm-8 am IST.
- Status 2026-12-21: SHIPPED. Main 47f1086, Vercel live, migration + `rate-visit` + `wa-scheduled-tasks` deployed.
- Template `gvm_service_rating` submitted to Meta (pending, not wired). The feedback event still uses the approved `gvm_customer_feedback`.

## fix(service-header-mobile): Service page header buttons wrap on phones (2026-12-19)
- Admin → Service: Table/Kanban, Appointments and New Complaint now wrap onto new lines instead of running off the screen (`flex-wrap` on the actions row). Desktop layout unchanged.

## feat(service-time-filter): time filter on the Service page (2026-12-19)
- Admin → Service: "Raised" All time / Day / Week / Month / Year / Custom by ticket raised date (IST), opens on All time; new All status chip; subtitle names the period; every count follows it; empty-period card with Show all time.
- Period, status chip and Rework kept in the URL (Back restores the view). Shared PeriodFilter: optional `all` + `label`; empty Month input no longer crashes. No DB change.

## feat(dashboard-today-default): dashboards open on Today (2026-12-19)
- Owner, Ops and Sales dashboards start in Custom with From = To = today (IST) via `todayPeriodValue()` in dashboard/dashboardMath.ts; was current month. Reports/Accounts unchanged. UI only, no DB change.

## feat(date-preset-today): "Today" quick filter (2026-12-19)
- Shared DateRangeFilter (Dashboard Custom + every Reports tab) gets a "Today" chip before "This month"; sets From = To = today (IST). UI + i18n (en/ta) only, no DB change.
## fix(attendance-checkout-confirm): ask before checking out (2026-12-19)
- Technician Attendance: Check Out opens a "Check out now?" dialog (Cancel / Yes, check out) that repeats the jobs hint; the write happens only on Yes. UI + i18n (en/ta) only, no DB change.
- Cause: a technician was checked out 1m51s after check-in on 2026-12-19 by one stray tap (two phones in use), which dropped him from duty and job assignment.
## feat(tech-adhoc-spares): technician can bill a spare not in inventory (2026-12-19)
- Spares step: "Spare not in the list? Add it" + "Add "<search>" as a spare not in inventory"; Invoice step: required price per such line, included in the total.
- DB 20270218100000 (APPLIED LIVE 2026-12-19): `spares.added_by_technician`, `create_service_invoice(..., p_custom_spares)` writes hidden spare rows + invoice lines, no stock, one master notification per bill.
- Masters spares list and supplier linking hide technician-added rows.

## fix(sop-checklist-tap): brand-sticker checklist item tappable + syncs (2026-12-19)
- Activities checklist: whole row (circle + text) is now the tap target; circle has a visible border. Before, only a borderless circle invisible on the overdue tint was tappable, so technicians could not tick "Pasted the brand sticker" and were stuck on Next.
- Sticker step now syncs with a fresh uuid (`toServerSopStepId`); its fixed local id `__brand_sticker__` failed every `service_sop_steps` upsert (uuid column). UI only, no DB change.

## fix(location-timeout-help): fresh-fix-only attendance verdict + "How to fix this" steps (2026-12-19)
- Attendance: a failed recheck clears the old reading -> "Location unknown" instead of a stale "outside the office".
- Attendance + Map: phone-specific steps under timeout/unavailable errors and (Attendance) when a fix is rougher than the geofence. iPhone step 1 = Safari Websites -> Precise Location.
- Blocked-card iPhone Safari step mentions Precise Location. UI + i18n only, no DB change.

## feat(myday-type-filter): Type filter on Daily Follow Up (2026-12-17)
- New Type select (All / Lead follow-ups / Post-service calls / Service reminders); lead-only filters disabled for other types. UI only, no DB change.

## fix(tech-scorecard-report): unassigned calls include test-technician calls (2026-12-16)
- Migration 20270217100400 re-issues `_technician_scorecard_rows`; notice wording (en/ta) updated. Applied live 2026-12-16.

## feat(reports): merge Technician Scorecard into the Technician tab (2026-12-16)
- Owner: one Technician tab. Performance scoreboard on top, monthly Technician Scorecard below with its own heading and month filter; the separate Scorecard tab is removed. Layout only, no data or DB change.

## feat(reports): rename report tabs (2026-12-16)
- Reports tabs renamed per owner: Sales Management -> Sales, Service Overview -> Service, Performance -> Technician, Feedback -> Review, Top Customers -> Customers (en + ta labels only; tab ids, URLs and contents unchanged). Technician Scorecard tab label kept.

## Technician scorecard migrations applied live (2026-12-16)
- 20270217100000..100300 LIVE (owner "go apply the 4 scorecard migrations"). Branch not merged to main yet.

## feat(tech-scorecard-technician-view): technician's own scorecard on Profile (2026-12-16)
- `technician_my_scorecard(p_month)` (own row only, no money) + Profile "KPI score" card: score ring, grade, pillar bars, per-pillar "how to gain points". Replaces the placeholder.
- Applied live 2026-12-16.

## feat(tech-scorecard-reports-tab): Reports -> Technician Scorecard tab (2026-12-16)
- Month picker, ranked list, photo-4 score card, the five sheets (attendance, calls, employee cost, profit, contribution) with points per metric; money master only.
- Migrations applied live 2026-12-16.

## feat(tech-scorecard-report): technician scorecard report RPC (2026-12-15)
- `report_technician_scorecard(p_month)`: per technician P1 attendance, P2 calls, P3 employee cost, P4 profit (overhead shared by revenue), P5 contribution (referral AMC/service/product), 14 metric points, 6 pillars, /100 score + grade. Money master only.
- Applied live 2026-12-16.

## feat(tech-scorecard-scoring): scorecard targets (2026-12-15)
- `scorecard_metrics` (14 metrics / 6 pillars, defaults per feature doc, seeded for every org + new orgs by trigger), `set_scorecard_metrics` RPC (master only, active points = 100, each pillar keeps a metric), `_scorecard_points` / `_scorecard_grade` helpers. Migration 20270217100100 — NOT applied.
- Masters → Scorecard Targets tab.

## feat(tech-scorecard-cost-inputs): technician cost inputs (2026-12-15)
- New tables `technician_cost_profile` (fixed monthly, versioned by effective month) and `technician_month_costs` (overtime/travel/rewards per month), master-only RLS, audit triggers; `technician_employee_cost(tech, month)` RPC + internal `_technician_employee_cost` (11 lines of the client's 3-B sheet). Migration 20270217100000 — NOT applied.
- Technician → Costs tab (master only): breakdown, this month's costs, fixed monthly costs + history.

## feat(service-management): phase 1 redesign per owner sheets + ChatGPT spec (2026-12-14)
- Overview cards per owner sheets 1/2 (revenue % of GV Mart, calls, GP %, NP %; gifts, discounts, outstanding %), Service 1B cost and 1C speed/quality tables by Paid/Warranty/AMC/Rework, product table with ChatGPT columns (completed/pending/rework %, service cost, GP, NM %), service ageing + pending ageing, service type & contract table, P&L, leakage, YoY additions, 12-month trend.
- New read-only RPCs `report_service_dashboard`, `report_service_monthly_revenue` (migration 20270216100000). Both 20270215100000 and 20270216100000 APPLIED LIVE 2026-12-14, merged to main.

## feat(service-management): Service tab in the Sales Management style (2026-12-12)
- Service Overview tab: Day/Week/Month/Year/Custom + Compare With, all 20 KPIs as cards with change lines (none on Pending/Overdue), product-category table (Domestic RO and every category, plus unlisted / not-recorded rows) with Calls / Money / Types & speed views and brand → model drill, comparison table.
- New read-only RPC `report_service_by_product` (migration 20270215100000, NOT applied). `StatCard`/`Block`/`GrowthText` shared via `ReportTiles.tsx`; `ChangeLine` gains `lowerIsBetter`.

## fix(service-overview): Overdue Calls moved to top row (2026-12-11)
- Overdue tile now sits after Pending in Service Call Performance, removed from Contracts & Call Tracking. Order-only change.

## fix(sales-management): spacing round 2 (2026-12-11)
- Side padding inside the Reports card (all tabs); space-aware grids; one "nothing to compare" note instead of per-row "No data"; readable full-width chart; GP card shows how much revenue it covers; report tab strip no longer spills. No DB change.

## fix(sales-management): decluttered layout (2026-12-09)
- Whole-rupee amounts, bigger summary cards, short change lines, NM column dropped from both tables, notes folded into one "How these numbers are calculated" section, ranking hidden for non-masters, phone width overflow fixed, period buttons scroll in Tamil. No DB change.

## sales-management dashboard (2026-12-09): APPLIED LIVE 2026-12-09 (20270213100000), merged to main
- Reports → "Sales Management" replaces "Sales & Service": 5 headline tiles (revenue, invoices, avg invoice, GP, NP) with change lines; revenue pillar table; product category table with brand→model drill; high/low margin products; discount/gift/returns/outstanding tiles; year-on-year table + 6-month chart. New read-only RPCs in migration 20270213100000.
- Live data 2026-12-09: categories Under Sink RO, Alkaline RO, 20-inch Jumbo Filter added to the real org (owner "add the Categories").

## sales-report-compare (2026-12-09)
- Reports → Sales & Service: Day/Week/Month/Year/Custom + Compare With (same period last year / previous / custom); ▲/▼ % vs the compared period under all 8 figures. No DB change.

## serial-numbers direct-write lock (2026-12-08): APPLIED LIVE 2026-12-09
- Trigger `warranties_serial_via_rpc_only`: serial can only be set/changed via set_warranty_serial (audited, role-checked). Migration 20270211100000.

## service-overview mini tiles (2026-12-08)
- Tiles much smaller (owner): label + value + % beside it, no icon, 6 per row on laptop. Whole report fits one screen.
- Empty averages (no bills / no completed calls) now say why instead of a bare dash.

## serial-numbers S5 technician fill-in (2026-12-08): DB applied live as 20270210100000, merged main 115be12
- Installation/delivery job: "Serial numbers" card lets the assigned technician fill empty serials (type or scan), offline-safe via the outbox. New read RPC `technician_job_warranties` (20270210100000).

## serial-numbers S4 office add-later + bill (2026-12-08)
- Warranty list: search by serial; master / sales person add, edit or remove a serial (type or scan). Invoice page and printed bill show "SN: …" per product; office can add/edit from the invoice too.

## serial-numbers S3 camera scan (2026-12-08)
- Scan button next to each serial box: phone camera reads the serial barcode (native BarcodeDetector); EAN/UPC product codes are refused with a hint. Android CAMERA permission added (new APK needed).

## fix(service-overview) compact tiles (2026-12-08)
- Service Overview: status chip strip removed (owner), tiles compact, % pill no longer double-wrapped. Unused status i18n keys removed (CSV keeps "Converted to sale").

## service-overview — SHIPPED 2026-12-07: migration 20270207100000 LIVE, merged to main
- Reports → new "Service Overview" tab from the owner's mockup: revenue/profit, call performance, AMC/warranty/paid mix, charges/discount/resolution, status chips. Tiles + chips open the Service page filtered (`?filter=`, `?rework=1`).
- Migration 20270207100000_report_service_overview.sql (new read-only fn, applied live 2026-12-07).

## serial-numbers S2 New Sale screens (2026-12-08) — merged to main 2026-12-08
- Items step: "Add serial numbers?" (Not set / Yes / No) when a product has Warranty; Yes shows one box per unit; scanner Enter jumps to the next empty box.
- In-cart duplicate / too-long / bad-character checks block Next; serials sent as `product_items[].serials`; Review lists them with "N of M entered".

## serial-numbers S1 database (2026-12-07) — APPLIED LIVE 2026-12-08
- create_sale: one warranty per unit (was one per line), each with its own visits; `product_items[].serials` saved on each unit's warranty; one notification per line.
- Serial unique per org across active warranties (case-insensitive DB index); `_normalize_serial` trims scanner CR/LF/tab.
- `set_warranty_serial`: master / sales person set, change or clear; the assigned delivery/installation technician fills empty serials only; audit_log entry.

## old-unit-exchange B (2026-12-04)
- New Sale Items: "Customer is giving an old unit in exchange" (description, serial, condition, value) — on automatically when the replacement lead said the old unit is handed over. Summary: "Old unit exchange −₹X" and "To pay after exchange". Cap checked at Generate (sales staff ≤ Settings %, master above).
- Bill (screen + print): "Exchange: <old unit> −₹X"; taxable value adds the exchange back. Old-unit card with status; counter sales: office records Collected / Customer kept it (reason).
- Technician delivery visit: old-unit card above Create invoice (queued offline); Create invoice disabled until recorded (DB enforces the same).
- Masters → Settings: "Max exchange value (% of product bill)", default 30.
## address-type-institutional-industrial — SHIPPED 2026-12-04: migration 20270206100000 LIVE, merged to main
- Address type adds Institutional + Industrial (admin form, customer app, customers filter, en/ta). Migration 20270206100000 adds the enum values.

## technician day-flow F1–F8 — SHIPPED 2026-12-04: all 8 DB migrations LIVE (20270130100000…160000), app merged to main

## tech-onsite-part-payment F8 — 2026-12-04 (built, NOT applied)
- Migration 20270130160000_onsite_part_payment.sql: create_service_invoice (from live, old signature dropped) + optional `p_payment_followup_date`. When more than Rs 1 is left unpaid (not UPI), a date ≥ today is required and "Collect … — bill …" tasks go to the technician + master (same rule as create_sale). Paying in full later closes them through the existing trigger.
- App:
  - on-site invoice step: "Amount collected now" (empty = full);
  - below the total, it shows the balance due and a required follow-up date;
  - checked before queueing (offline-safe);
  - outbox `service_invoice.create` + paymentFollowupDate (old queued jobs replay unchanged).

## tech-onsite-problems F7 — 2026-12-04 (built, NOT applied)
- Migration 20270130150000_technician_issues.sql:
  - `technician_issue_reports` (RLS read only);
  - `technician_report_issue` RPC with 10 kinds;
  - `_issue_task` (office task, ref_type technician_issue);
  - `service_visits.extra_minutes`;
  - pass reason `customer_cancelled` (constraint + `_pass_job_internal` re-issued from live).
- App:
  - "Problem?" on the job page (before / on-site lists) and on the on-site screen, next to "Can't finish today";
  - call-customer button logs calls (the server checks the call log);
  - photo for unavailable / wrong details / safety;
  - minutes pickers;
  - online = direct RPC, offline = outbox `issue.report`;
  - the on-site limit includes "more time" minutes ("+N min added");
  - office: task dialog shows the report, ticket page lists the problems.

## pass-job free-slot fix + F4 dispatch — APPLIED LIVE 2026-12-04 (post-apply 6/6, 27/27, 16/16)

## tech-dispatch-tick F4 + pass-job free-slot fix — 2026-12-04 (built, NOT applied)
- 20270130135000_pass_job_free_slot.sql: a passed job takes the technician's first free slot on the next working day (else the following one). Fixes the exclusion-constraint failure.
- 20270130140000_dispatch_tick.sql:
  - `technician_dispatch_tick()` every 5 min: absent / leave / inactive release after late_cutoff + very_late_threshold; long-break release (replaces F3's own cron); idle pull;
  - check-out (today) auto-passes an open visit and releases un-started jobs;
  - `technician_end_of_day()` at 23:30 IST passes any visit left open (time capped at the planned minutes) and resets stale shift-end prompts;
  - heartbeats technician_dispatch / technician_end_of_day.
- App: check-out hint explains what happens to his jobs; the job list refreshes after check-out.

## tech-breaks F3 — APPLIED LIVE 2026-12-04 (post-apply 35/35)

## tech-breaks F3 — 2026-12-04 (built, NOT applied)
- Migration 20270130130000_technician_breaks.sql:
  - `technician_breaks` (one open per tech, RLS read-only);
  - `technician_start_break` / `technician_end_break` (idempotent; device time within the D3 window; lunch keeps attendance.lunch_start/end);
  - `_tech_on_break` in `_auto_assign_ticket_internal` (today's work only), `_auto_assign_next_ticket_to_technician` (onBreak) and `_next_ticket_available_for_technician`;
  - `_release_unstarted_jobs` (shared with F4; skips rework and started jobs);
  - vehicle_issue releases at once;
  - `release_long_breaks()` on pg_cron every 5 min (past lunch_minutes_red_threshold);
  - check-out ends an open break.
- App:
  - Attendance "Break" card (kind dropdown + note, Start/End, red past the limit) replaces the lunch-only button;
  - "On break" banner with End on home;
  - office technician list shows "On break (Tea, 12 min)".
- Online = direct RPC (a refusal shows at once); offline/network failure = outbox (`break.start` / `break.end`). useLunchToggle/queueLunchToggle removed; the `attendance.lunch` outbox kind is still replayed for already-queued jobs.

## technician day-flow F6 + F5 + F2 — APPLIED LIVE 2026-12-02
- Migrations 20270130100000_test_technicians, 20270130110000_assignment_fixes and 20270130120000_pass_job are live, plus both data steps. These were renumbered from 20270128*, which other sessions had already used live. The app changes are on feat/technician-day-flow and are NOT deployed yet. The DB changes are backward compatible with the deployed app.

## tech-pass-job F2 — 2026-12-02 (built, NOT applied)
- Migration 20270130120000_pass_job.sql:
  - `service_visits.outcome` ('passed');
  - `appointment_passes` (RLS read only, writes via RPC);
  - `_pass_job_internal` (shared with F4 end-of-day) + `technician_pass_job`;
  - report_performance / report_performance_efficiency / get_technician_public_stats skip passed visits.
- Rollback in supabase/rollbacks.
- App:
  - "Can't finish today" on JobDetailPage and OnSiteVisitPage (hidden once the bill is queued): reason radios + note (required for parts / other);
  - queued through the outbox (`appointment.pass`), so it works offline;
  - the visit draft and the cached job are cleared;
  - office ticket page shows the pass history.
- i18n technician.pass.*, service.detail.passHistory.*, notifications.types.job_passed (en/ta).

## tech-assignment-fixes F5 — 2026-12-02 (built, NOT applied)
- Migration 20270130110000_assignment_fixes.sql (needs F6 live first):
  - capacity check 60..1440 (NOT VALID);
  - `_tech_conflict_appt`: an open visit = busy until ≥ now+15 min;
  - `_auto_assign_ticket_internal`: notYetDue beyond `amc_assign_window_days`;
  - `assign_due_amc_visits` also binds non-AMC, non-delivery visits for future days inside the window;
  - trigger `zz_visit_start_marks_appointment` (a visit start, online or replayed offline, sets the appointment in_progress).
- Rollback in supabase/rollbacks. Data step supabase/ops/20270130110000_assignment_fixes.data.sql un-assigns the 9 visits bound months ahead (guarded).
- App: Today list/counts/Map only show jobs dated ≤ today; collapsible "Upcoming (n)" on home; carried-over jobs sort right after overdue ones with a chip; dates shown for non-today jobs; the offline jobs cache is replaced on each online fetch (completed jobs no longer reappear offline); capacity 60..1440 with a hint on both technician forms (shared `isValidDailyCapacity`).

## tech-test-technicians F6 — 2026-12-02 (built, NOT applied)
- Migration 20270130100000_test_technicians.sql:
  - `technicians.is_test` + master-only guard trigger;
  - the test/real split in `_auto_assign_ticket_internal` (4 candidate queries), `_auto_assign_next_ticket_to_technician` and `_next_ticket_available_for_technician`;
  - `assign_ticket_technician` returns `service.assign.testMismatch` unless forced;
  - `_visit_is_test` also covers a test technician's visits (feeds 11 report/KPI/incentive readers).
- Rollback in supabase/rollbacks. Data step supabase/ops/20270130100000_test_technicians.data.sql: flags Aakash / V.A.Subash / P.Barathan, capacity 5 → 480, guarded to exactly those 3 rows.
- App: master-only "Technician type" on technician edit; TEST badge on the detail page, list and appointment lanes; " · TEST" in the ticket/appointment/new-complaint pickers; Force reassign also offered for testMismatch. i18n en/ta.

## tech-onsite-timer F1 — 2026-12-02
- On-site header now shows **Work left** (sum of not-ticked checklist steps; ticking a 10-min step drops it by 10) + **Time spent** (h:mm:ss) + a progress bar.
- Red overrun limit = the whole checklist (untimed spares at 10 min, template steps, brand sticker), not just timed spares. Spare steps now count per-unit time × qty.
- Step "completed late" is measured from the latest other tick (order-independent). Before, ticking out of order measured from the visit start.
- New src/lib/onsite-timer.ts. i18n technician.onsite.timer.* (en/ta). Client only, no DB.


## sale-review-member (2026-12-04)
- New Sale, Review step: Google review "Yes" now asks which family member gave it + stars; Generate locked until both set. Saved to that member after the sale is created, with the sale's main invoice. Save failure after the sale → warning, sale kept.
- "Already reviewed" message names the member. Customer Detail family card: "Logged {date} by {staff} · View sale".
- Migration 20270205100000 (APPLIED LIVE 2026-12-04, rehearsal 11/11, no leak): `customer_members.google_review_logged_by` + `google_review_invoice_id`, trigger sets staff from auth.uid() and rejects another customer's invoice. Apply BEFORE deploying the app (the sale screen writes the invoice column).

## sale AMC add-on price (2026-12-04, owner screenshot)
- New Sale AMC add-on now charges per-year rate × years (same rule `create_sale` bills and the technician screen uses). Before, it showed `plan.price` — e.g. Silver 4y @ ₹999/yr showed ₹999, invoice billed ₹3,996, so the screen total was wrong.
- Plan dropdown shows each scheme's real total; the cart line shows the duration ("Silver (4y)"). New `cartAmcFromPlan` in `sales/types.ts`. App-only, no DB change.

## sale-cancellation follow-ups (2026-12-02)
- Migration 20270129100400_create_sale_gift_check.sql (APPLIED LIVE 2026-12-04): `create_sale` tests the gift by its id, so a gift with an empty column (e.g. no cost price) is given again. One line changed vs live.
- Refunds can be recorded as card or cheque (with machine ref / cheque no.). Card/cheque now exist in the app's payment-method type (they were live since payment modes) and show on the Sales list.
## payment-modes P2 — screens (2026-12-03)
- Office (New Sale, Record Payment, Sell AMC, Rent Out): Cash / Transfer / Card / Cheque (UPI removed from Sell AMC + Rent Out, owner). Technician on-site visit: Cash / Transfer / UPI (when online payments on) / Card / Cheque; on-site AMC: Cash / Transfer / Card / Cheque.
- Card asks machine reference + last 4 digits; Cheque asks number + bank. One shared rule set (`lib/paymentModes.ts`) + one input component (`PaymentModeFields`) for every screen, same rules as the DB check.
- Invoice (screen + print): "Card ••••1234 · ref …", "Cheque #… · bank", each cheque's status (Waiting for bank / Cleared / Bounced + reason).
- "Has cheque #… cleared?" task: Cleared / Bounced (reason + follow-up date) buttons for master/sales.

## service-to-sale A — Convert to sale (2026-12-02)
- Technician visit: "Customer wants a new product" (reason, optional product, old unit Yes/No/Not sure, note) — before the service bill only; queued offline; the visit draft is dropped (no stock was taken).
- Ticket page: "Convert to sale" (master/ops/sales, also after a service bill), "Converted to sale" panel (reason, old unit, note, links to the replacement lead + sale), "Reopen service" once the lead is lost.
- Lead page: "Replacement for service ticket …", "Start sale" (any open lead with a customer), "Reopen service" for a lost replacement lead.
- New Sale `?leadId=`: customer + product prefilled, banner (+ AMC/warranty warning), sale linked to the lead (Won, finder credit).
- "Converted" status everywhere (labels en/ta, customer app "Closed — new product"); one shared closed-status rule replaces 8 scattered "completed || cancelled" checks.
- DB: 20270129100000 + 100100 LIVE, FK hotfix 100200 LIVE; 100300 (wa_identify_customer org guard) built.
- Note: commit 6bae484 ("docs: record FK hotfix") also carries the first half of these screens (technician button, offline op, closed-status rule, DB types) — `git commit -a` swept them in; 9ce77ec has the rest.
## sale-cancellation C4 — screens (2026-12-02)
- Bill page:
  - "Cancel sale" (sales admin asks; master cancels + records the refund in one step, confirms the amount once more).
  - Waiting-for-master banner (Review & approve / Reject / Withdraw).
  - CANCELLED card with credit note, refund, deductions and written-off amount; "Print credit note"; the printed bill says CANCELLED.
  - "Record payment" is hidden on a cancelled bill.
- Returns page:
  - New "Cancelled sales" tab (default): waiting / items to handle / cancelled / rejected.
  - Approve dialog; "Received at shop"; per item "Add to inventory" or "Needs service first" (assignee + due date); task status shown.
  - The old manual log is its own tab and hides cancellation rows.
- Elsewhere:
  - "Cancelled" badge on the sales list and in customer history; customer lifetime spend excludes cancelled bills.
  - Pick-up / service tasks link to Returns.
  - "Sales returns" KPI tile on the dashboard and P&L (needs C3 live).

## sale-cancellation C3 — reports (2026-12-02), APPLIED LIVE (post-apply 24/24 + C2 71/71)
- Migration 20270128100100_sale_cancellation_reports.sql (+ rollback).
  - `_report_invoice_base` adds negative return rows on the approval date (`is_return`). KPI tiles, P&L, sales & service, top customers and customer totals net them; counts skip them.
  - KPI + P&L get a `sales_returns` block. Product sales and item profit subtract returned lines in the refund month.
  - Technician attributed sales lose a cancelled sale in its cancellation month (never below 0).
  - A cancelled bill never qualifies a referral.

## sale-cancellation C2 — database (2026-12-02), APPLIED LIVE (post-apply 71/71)
- Migration 20270128100000_sale_cancellation.sql (+ rollback in supabase/rollbacks):
  - `sale_cancellations` table; `invoices.cancelled_at`; `warranties.voided_at`; `returns` gains stock/collection columns.
  - RPCs: request, approve, reject/withdraw, mark collected, decide returned stock.
  - Guards: a cancelled bill's money is frozen and takes no payments; returns rows of a cancellation can't be edited directly.
  - Task trigger: pick-up done → collected; service final → restock; send-back → unstock; cancel → scrapped.
  - The 5 Outstanding readers skip cancelled bills.
- Pick-up is a task, not a new ticket type (C1 dropped).
## complaint-category-filter (2026-12-02)
- New Complaint → Product (New mode): Category dropdown above the product search narrows the list; clears a picked product that no longer fits. UI only, no DB change.

## sale-delivery-no-time + sale-warranty-question-removed (2026-12-02)
- Owner: New Sale Delivery details asks only the date (no time); 09:00 IST is sent to create_sale, no DB change.
- Owner: "Did you discuss the warranty?" removed from New Sale; the AMC question stays.

## sale-stock-review (2026-12-02)
- Owner: an out-of-stock product or spare can't be picked on New Sale (still listed in red "0 in stock"; selecting it shows why). Adding more than what's left (counting the cart) is refused; cart line quantities are capped at stock.
- Owner: the Google review question is skipped when anyone in the family (not moved out) already has a review logged — shows "Already reviewed (n★ logged…)".

## audit-campaigns-removal (2026-12-02)
- Campaigns page removed as the owner decided on 2026-11-12 (old link opens Automation). Empty `campaigns` table drop: migration 20270125170000 built + rehearsed, NOT applied (apply after the frontend ships).

## audit-dependency-vulns (2026-12-02)
- Library security updates within current versions (router, vite, zod, shadcn): production advisories 31 → 4 moderate (build-time PWA tooling only).

## audit-small-fixes (2026-12-01)
- Technicians can only add leads to their own organisation; "â€”" garbage removed from staff notifications/errors; cron secrets compared in constant time; rollback/apply files moved out of the migrations folder; category shown/searchable in the last three product pickers; Sales insights Share % correct under a category filter and readable CSV; deactivated referrers stay visible. Migration 20270125160000 built + rehearsed, NOT applied.

## audit-row-cap (2026-12-01)
- 13 lists (invoices, quotations, rentals, AMC, warranties, tickets, leads, approvals, returns, expenses, technician ratings, customer address/dormant filters) now read every row instead of silently stopping at 1000. Customers list's id filter past ~300 matches still needs a SQL function (recorded).

## audit-ops-hardening (2026-12-01)
- Security headers on the web app (CSP report-only first); error messages + confirmations on Automation switches and Segment send/delete; allowance change can no longer leave someone with no allowance; Android backups off and unsigned release builds now fail loudly.

## audit-attendance-integrity (2026-12-01)
- Owner D3: technician attendance times are checked against the server clock (future > 10 min, older than 12 h, or another day are refused; > 10 min off is accepted but flagged "Time to check" for the master with a notification). Technicians can no longer delete attendance or clear a flag. Migration 20270125150000 built + rehearsed, NOT applied.

## audit-invoice-write-lock (2026-12-01)
- Invoices and invoice items are now read-only for every app user; they change only through the database functions (create_sale etc.) with their checks. Migration 20270125140000 built + rehearsed, NOT applied.

## audit-maps-key-split (2026-12-01)
- map-config now gives the Google Maps key to signed-in users only; geocode uses a separate server key (GOOGLE_MAPS_SERVER_KEY, falls back to the old key until set). Owner: create the server key and referrer-lock the browser key. Needs Edge Function deploy.

## audit-task-accountability-gaps (2026-12-01)
- Owner D1: an assignee handing their task on keeps the original assigner accountable (new hand_off_task); completed-task deadlines and verified-task text are locked; operations can verify tasks of an inactive assigner; proof-required Complete works from My Day; new tasks refresh every view. Migration 20270125130000 built + rehearsed, NOT applied (apply before shipping the frontend).

## audit-amc-renewal-request (2026-12-01)
- High fix (owner D2): customer AMC renewal no longer fakes a payment. Button "Confirm renewal", note says staff will collect ₹X (UPI/cash); the invoice stays unpaid with no transaction id; staff notification text fixed. Migration 20270125120000 built + rehearsed, NOT applied.

## audit-wa-event-context (2026-12-01)
- High fix: restored the deleted `invoiceFirstItemName` helper, so Segment Builder "send now" and invoice WhatsApp messages carry the product name again. New CI guard fails on any undeclared name in Edge Functions (tsc never checks them). Needs Edge Function redeploy.

## audit-wa-dispatch-ref-types (2026-12-01)
- High fix: dispatcher now scans lead, quotation, amc_contract, payment, Segment Builder and purchase-order rows (queued but never sent before); 24 h freshness cutoff so a backlog never goes out in a burst. Migration 20270125110000 (normaliser covers the same types) built + rehearsed, NOT applied; edge functions need redeploy. Messages reach customers only once v2 is switched on (owner step).

## audit-segment-rpc-guard (2026-12-01)
- Critical fix: Segment Builder count/preview/field-values RPCs now require the master of the same organisation; preview capped at 50. Before, any signed-in user could list every customer's name + mobile. Migration 20270125100000 APPLIED LIVE 2026-12-02 (postcheck 15/15).
## sale-delivery (2026-12-01)
- Owner: Delivery option on New Sale next to Warranty/Installation. One Delivery details box per sale: date, time, address (primary preselected, or pick/add another), charge (₹0 default, on the product bill with discount + GST), description.
- One task per sale: "Delivery + Installation" (type installation) or "Delivery" (new ticket type), scheduled at the chosen date/time and address. Today = assigned at sale; later = assigned on the day (check-in backlog + 09:30 IST job).
- Technician app: delivery jobs show the description and a "Picked up from office" button that must be pressed before Navigate; admin ticket shows the pick-up time.
- Optional customer GST number: Review step (prefilled), customer page, printed on the bill.
- Installation-only tickets now carry the customer's primary address (was empty).
- DB: 20270122100000 + 20270122100100 applied live.

## sale-google-review-check (2026-12-01)
- Owner: New Sale Review step has a mandatory "Google review" section — "Did the customer give a Google review?" Yes/No; No needs a reason. Generate Invoice(s) stays disabled until answered. Every sale (incl. spares-only). Screen check only, like the warranty/AMC check. No DB change.

## referrer-search-width (2026-12-01)
- Owner: "Referred by" → Customer search box is a quarter of the row on wider screens (min 12rem so "Search name, mobile…" fits); full width on phones. Lead section untouched.

## sale-warranty-amc-confirm (2026-12-01)
- Owner: New Sale asks once per sale "Did you discuss the warranty?" (any product) and "Did you discuss an AMC plan?" (RO sale with no plan added). Yes continues; No needs a reason. Screen check only, not saved. No DB change.

## referrer-two-types (2026-12-01)
- Owner: everywhere in the app, "Referred by" offers only two categories: **GV staff** (technicians + sales/office staff in one grouped list) and **Customer** (search + "Add new customer"). "Someone else" (free text) removed; separate Technician / Sales person options merged.
- Quick-add customer now asks Name, Mobile, Area, **Profession** (area + profession optional); profession saved on the customer and the primary member.
- Screens: New Customer, New Sale, New Complaint, Sell AMC. **Lead section unchanged** (owner: "leave the lead section") — it keeps the old Technician / Sales person / Existing customer / Someone else chooser via `ReferrerField legacyChooser`. Its customer quick-add shares the dialog, so it also shows the optional Profession. No DB change.

## task-accountability: technician parity (2026-12-01)
- Owner: the technician app should have what the master has. The technician Tasks route now renders the master's Tasks page (My Day, List, Calendar, the same tabs and actions), opening on "Assigned to me". The separate technician list is gone, so the two can't drift.
- My Day hides the confirmation-calls card for technicians (office work); its appointment query doesn't run for them.
- Calendar on phone widths opens on the week list with a compact toolbar (month / list).

## map-arrived-location-confirmed (2026-12-01)
- Owner: after arrival the technician Map screen showed "~0.0 km / ~0 min / straight-line estimate" warnings. Once arrived it now shows "This location is confirmed by you" (en + ta) instead of distance, ETA, accuracy/route warnings, expected arrival and scheduled time. Customer, address and Open in Maps kept. No DB change.
- Owner: the status label after arrival now reads "Arrived" instead of "On route" (key technician.map.statusOnRoute renamed statusArrived; admin Technicians map unchanged).

## task-assign-everyone (2026-12-01)
- Fix: technicians could only assign tasks to themselves, and other people's names showed "Unknown user" (profiles RLS hides others from technicians).
- New DB function list_task_people() (migration 20270112100000 + rollback, APPLIED LIVE 2026-12-01) returns only id/name/role/colour/active for internal people in the caller's org.
- Pickers (task assign/reassign, huddle owner, outstanding follow-up, salary reminders) now list active people only. Task cards, calendar and huddle show names for every role.

## remove-complaints-page (2026-11-30)
- Owner: Complaints page (Overdue SLA / Repeat Complaints tabs) removed — sidebar item, ComplaintsPage, listRepeatComplaintTickets + useRepeatComplaintTickets, complaints.* and nav.complaints i18n (en + ta).
- /admin/complaints now redirects to /admin/service (old bookmarks don't 404).
- Kept: listOverdueSlaTickets/useOverdueSlaTickets (Dashboard "Escalations" card, top 3). No DB change.
## task-accountability T2–T4 UI (2026-12-01)
- Tabs on admin + technician Tasks: Pending · Assigned to me · To verify · Completed (All / On time / Late / Awaiting verification / Verified) · Cancelled. Completed and cancelled work left the working list.
- Shared TaskListItem: stage chip, Overdue / On time / Late by N tag, priority (red/amber) or status (green/grey) left edge, one-tap next step (Start / Complete / Verify).
- Task dialog: all actions incl. Send back + Cancel with a reason dialog ("also stop repeating" for monthly tasks), timeline with waited / took / verified-after durations, proof files (photo/PDF, permanent), Proof required toggle, deadline/priority locked for non-assigners. Delete removed everywhere.
- My Day: Start/Complete instead of the done checkbox; "Move to today" only for whoever may move the deadline; cancelled tasks excluded. Huddle shows cancelled linked tasks as cancelled. Work log shows started / verified / sent back + reasons.

## task-accountability T1 DB (2026-12-01)
- Migration A 20270120100000: task_status + 'cancelled' (APPLIED live). Migration B 20270120100100 (+rollback): lifecycle stamps, transition guard (Start before Complete, assigner verifies, send back/cancel with reason, deadline/priority lock), started/verified log kinds, lifecycle notifications, no delete, task-proofs bucket, legacy backfill. B rehearsed 46/46; APPLIED live 2026-12-01 (owner "go apply"), postcheck clean.
- types/database.ts hand-patched for the new columns + enum value.

## customer-detail-tabs (2026-11-30)
- Customer detail tabs: History · Product · Spare · Service · AMC, then Water/Family/Exemptions/Rentals/WhatsApp/Google link. Invoices tab + getCustomerInvoices/useCustomerInvoices removed. New Spare tab = every spare line billed (incl. service bills).
- Header chips "Family: 1/5" and "Google review: 2/5" (members / reviews logged vs customers.family_size); "Not set" with no total.
- Family total: input in create form, editor in Family panel (detail tab + edit form), master/sales_admin only (customers write RLS).
- Migration 20270110100000_customer_family_size (+rollback) APPLIED live 2026-11-30; merged to main.

## remove-spare-sku (2026-11-27)
- Owner: SKU removed from the Add/Edit spare popup, the Spares table column and the Spares search. The spares.sku column and existing values are kept (bulk import + technician spare screens still read them). Create/update no longer send sku, so editing a spare never wipes a stored SKU.

## spare-stock-limits + productivity time (2026-11-27)
- Add/Edit spare popup: Min stock (reorder at) + Max stock (refill to) = the warehouse inventory.min_stock / max_stock the auto purchase order uses. Saving upserts the warehouse row (stock untouched; created with stock 0 if none). Both or neither; whole numbers; max >= min. Also still editable on Inventory.
- "Standard time" renamed "Productivity time" everywhere (en + ta, 8 strings). Label only, column unchanged.
- SKU field gets a placeholder ("Your item code, e.g. FLT-100").

## exact-rupee-discount (2026-11-27), migration 20270104100000 APPLIED LIVE
- New Sale: a discount typed in ₹ is sent as the exact % (8 decimals). create_sale keeps full precision (was numeric(5,2)), so the bill's discount equals the ₹ typed (was up to ~₹1.5 off). Quotation → sale carries the ₹ this way.
- Quotation ₹ cap now rounds DOWN to the paisa (DB trunc + screen), so a quote can't exceed the sale's % cap by a fraction.

## quotation-edit-discount (2026-11-27), migration 20270103100000 APPLIED LIVE 2026-11-27
- Open quotations: Edit popup for items, qty, ₹ discount (Yes/No switch + reason), valid-until + a required change reason; edit history on the quote. Converted/Lost locked (RPC + table trigger).
- A direct quotation creates a new lead (source "Direct quotation", status Quoted, follow-up call booked 2 days out).
- Convert to sale bills the quoted prices; the quote's ₹ discount is carried into the sale's discount step.
- `quotations.total` is now NET of the discount. Migration 20270103100000 (+ rollback) applied after a 21/21 rehearsal. The direct-quote lead is assigned to the quote's creator (best-effort, assign_lead).

## quotation-kpi-compact (2026-11-27)
- Quotations KPI cards are smaller (KpiCard `compact`) and show a corner pill: Open/Converted/Lost = % of all quotations; Conversion rate = converted/decided. Logic in lib/quotationStats.ts. KpiCard gains optional `corner` + `compact`; other 8 users unchanged.

## amc-card-total (2026-11-27)
- AMC plan cards show "₹per-year × N yr = ₹total". Total = price_per_year × years, or flat price when no per-year rate (same as technician Sell AMC). Helper `planTotalOf` in lib/amc-window.ts.

## edit-in-popup (2026-11-27)
- Shared EntityCrudTable (all Masters tabs, Suppliers, Automation tabs: 32 screens): Add/Edit form now opens in a popup Dialog instead of inline above the table. Esc/backdrop/X go through the same discard-confirm for edits. Delete errors still show above the table. Bespoke edit flows (customer detail, inventory, tickets, technicians) unchanged.

## amc-plan-cards-compact (2026-11-27)
- AMC & Warranty plan cards: one column per plan name (Silver / Gold / Platinum / ...), cheapest group first, price options stacked small inside it. One colour per column (was cycling by index, so one name showed in 3 colours); the table swatch follows the same colour. Cards show years + services + active count. Helper `groupPlansByName` in lib/amc-window.ts.

## sales-search-mobile (2026-11-27)
- Sales > Recent Invoices search now matches mobile numbers typed with +91, 0, spaces or dashes (was raw substring only). New `mobileSearchDigits` in lib/mobile.ts; text containing letters stays a name/item search. Placeholder now says "customer, mobile, items".

## sales-product-stock (2026-11-27)
- New Sale > Items > Product search: each suggestion now shows "(N in stock)" like the Spares picker; 0 stock shown in red. Display only, no DB change. Stock = warehouse qty from useInventoryList(org, "product").

## no-gst-bill (2026-11-26), migration APPLIED LIVE 2026-11-26
- The GST switch is now 3-way: GST extra | GST included | No GST. Screens: New Sale, Quotation (carried into the sale), Rent Out (+ monthly bills), Admin Sell AMC, technician on-site invoice + AMC.
- `20270101100000_no_gst_bill.sql` (+ rollback): `quotations.no_gst` and `rental_contracts.no_gst`, plus `p_no_gst` on 6 RPCs and `cart.no_gst` on create_sale. No GST = rate 0.

## build fix (2026-11-26)
- `npm run build` was broken on main by leadCustomerEmbed.test.ts (node:fs). Fixed with Vite raw glob; the guard behaves the same.

## gst-everywhere (2026-11-26)
- Fix: the technician on-site invoice and AMC screens now show and collect the GST-inclusive total (it was 18% short of the invoice).
- Per-bill GST Included/Extra switch on technician on-site invoice + AMC, Rent Out (kept per contract for monthly bills) and admin Sell AMC.
- Admin Sell AMC and customer AMC renewal now create a GST invoice (renewal invoice = due, because the app payment is simulated).
- Migration 20261230100000_gst_everywhere (+ rollback). Deleted the 2 test lead sources.

## missing-i18n-keys (2026-11-26)
- Added 37 missing en/ta keys and 3 missing Tamil job-kind labels.
- Removed duplicate JSON keys (leads.errors ×3, leads.edit ×2, auth.useDifferentAccount ×2) that had silently dropped `leads.errors.budgetNonNegative`.
- New guard: `src/lib/i18n/keysComplete.test.ts`. parity.test.ts allowlist removed. See features/missing-i18n-keys.md.

## referral-sources R3+R4 (2026-11-26)
- New Customer, New Sale, New Complaint, Sell AMC use `ReferrerField`; non-technician referrers go through the `*_with_referrer` RPCs, technician keeps the original finder-credit path. Old drafts with `referredByTechnicianId` restore as a technician referrer.
- Leads save `referred_by_customer_id`; customer + lead detail show a customer referrer (click opens that customer).
- Masters → Settings → AMC & referral: "Customer referral points" switch (OFF) + points per referred customer; on requires points > 0.
- Quick-add hidden for operation_admin on New Complaint (only master/sales can create customers).

## referral-sources R2 (2026-11-26) — migration APPLIED LIVE 2026-11-26 (owner "go apply")
- `20261228100000_referral_sources.sql` (+ `.rollback.sql`): `referred_by_customer_id` on customers + leads with guards; points toggle (`settings.customer_referral_points_enabled` / `customer_referral_points`, OFF / 0); once-per-customer award on first paid invoice; carry-over also carries a customer referrer; wrappers `create_customer_with_referrer`, `create_sale_with_referrer`, `create_complaint_ticket_with_referrer`, `sell_amc_plan_with_referrer`. create_sale / create_complaint_ticket / sell_amc_plan / create_customer_with_details bodies untouched.

## referral-sources R1 (2026-11-26)
- New `ReferrerField` (Technician / Sales person-staff / Existing customer / Someone else) and `QuickAddCustomerDialog` (Name, Mobile, Area optional; offers the existing customer when the mobile matches).
- Lead form: Referral source shows the full chooser; Customer app source gets quick-add. No DB change.
## choice-dropdowns-not-set (2026-11-26)
- Every either/or data-entry field is a `ChoiceSelect` dropdown with "Not set" first and nothing pre-selected (about 45 screens: sales/payments, purchase, accounts, leads, service, on-site, tasks, HR, expenses, masters, automation, family relation). Plan: features/choice-dropdowns-not-set.md.
- Optional fields save "Not set" as empty: on-site water source, tank cleaned, product explained; member relation; lead product category and kind; technician tier override (clears to base tier).
- Address type and ownership save "Not set" as null via migration `20261229100000_address_choice_not_set` (rehearsal 12/0). **APPLIED LIVE 2026-11-26** (backup in `_local_only/backups/2026-11-26_address_choice_not_set`).
- Required fields show "Not set" but block Save with an inline error and focus: payment methods, expense categories, lead source, follow-up type, channel, outcome, lost reason, complaint and task priority, enquiry fields, roles, statuses, item types, units, doc types, phrase category, segment rules.
- On-site payment method: merged with main's fix f8d0645 (chosen on the invoice step, UPI accepted); that chooser is now the dropdown.
- Removed pre-selections: enquiry type "online", complaint and task priority "normal", lead source "other", bill category "purchase", spare interval "months", bot phrase category, segment rule parts, ReorderableListCard first option.
- EntityCrudTable and ReorderableListCard show "Not set". ReorderableListCard now validates before save, like EntityCrudTable.
- i18n: added `common.notSet`, `service.errors.*` (missing before, so the complaint form showed raw keys) and `confirmedAvailability.reasonLabel`. Removed 4 unused keys.
- GST Extra/Included keeps the org-setting default (owner).

## choice-dropdowns (2026-11-26)
- Owner request: Address type, Ownership (admin customer form + customer app address form) and Water source are dropdowns instead of pill buttons. Shared `components/shared/ChoiceSelect.tsx`; nothing pre-selected (required: disabled "Select…"; water source: "Not set").
- Water TDS / pH / hardness inputs no longer show the up/down stepper arrows (`NO_SPINNER` in `lib/fieldWidth.ts`).
- New i18n key `common.notSet` (en/ta). No DB change.

## onsite-payment-method (2026-11-26)
- On-site payment method is chosen on the invoice step, unselected + required when the total is above 0, so the invoice records the real method and transfer reference (it always recorded "cash" before). Payment step shows it read-only.
- `servicePaymentSchema` accepts `upi`, so UPI visits can complete. Doc: `features/onsite-payment-method.md`.

## customer-data-sync (2026-11-26)
- See features/customer-data-sync.md for the 7 sweep fixes: primary member sync, one email box, app address no longer overwritten, profession no longer reverted, moved-out members never counted, drafts keep complaint type and referrer, lead fields card never stale.
- Migration `20261216120000_primary_member_sync.sql` + rollback. **APPLIED LIVE 2026-11-26.**
- Changed test: `address.test.ts` "treats a populated area alone as a structured field" was replaced. It asserted the behaviour that dropped customer-app addresses.

## customer-water-household + water-solution-followup (2026-11-26)
- Edit customer showed Water & household twice: step-1 panel (customers row) and step-3 form (addresses row). Now one step 3 in both modes, backed only by the customers row.
- Create no longer writes `addresses.water_*`, which nothing displayed. Water values typed at create now show on the detail page, technician job/history and customer app.
- Family count removed from every Water & household block. The customer app's members and count now exclude moved-out members.
- Added Total hardness and "Problems faced" (list, + add another). Health condition removed from all screens and dropped from the DB.
- Added Recommended solution and Follow-up date. The date creates one task for the master. Tasks gets Postpone (later date + reason) and Convert to lead (opens New Lead prefilled, closes the task when saved). Daily 09:00 IST due reminder.
- Shared `WaterHouseholdFields` (edit) / `WaterHouseholdSummary` (read-only) replace four hand-copied blocks.
- Migrations `20261216100000`, `20261216110000` + rollbacks + SQL tests. Rehearsal 90/90; **APPLIED LIVE 2026-11-26** (backup in `_local_only/backups/2026-11-26_customer_water_household_v2`).
- Also removed a pre-existing unused `fullAddress` variable in CustomerFormPage (failed `tsc` on main).

## UX pass (2026-11-26): choice-no-preselect, input-density, date-display, header wrap fix
- choice-no-preselect (ad28862): address type/ownership (admin + customer app, now the same buttons), payment method (New Sale, Record payment, Rent out, Sell AMC), follow-up type/channel, availability reason, HR/expenses selects, purchase/master item types start unchosen and are required. EntityCrudTable: "Select…" placeholder + required, `defaultValue` keeps Active/pending/No where the DB default matches. New `lib/crudForm.ts`.
- input-density (bc58f8c): `lib/fieldWidth.ts` width map; about 70 short-number inputs fitted, numeric keypads, maxLength where a strict rule exists; form selects unified to h-10.
- date-display (f312368): `formatShortDate/DateTime/DateTimeRange` (IST, year only if not current); dates nowrap; split date/time rows merged; device-TZ formatting replaced; 16 date pickers `w-44`; invoice print date now IST (DD/MM/YYYY).
- Customer header (c7b0851): language picker stays top-right under the action icons instead of wrapping below.

## pin-autocorrect (2026-11-26)
- A technician at the customer but outside a wrong (up to 2 km) or missing pin can start the job. Their GPS becomes the pin automatically, with no office approval. The next in-radius arrival locks it.
- Migration `20261216100000_pin_autocorrect.sql` APPLIED LIVE 2026-11-26 (owner: "go apply"), one transaction, version registered by hand; function md5 2bccb48abbcc71cb918e59bbdfdf32a2: `settings.pin_autocorrect_max_m`, event `corrected`, RPC `record_technician_pin_correction`, FYI notification `pin_autocorrected`. Rollback in `supabase/rollbacks/`.
- App: MapPage "pin is wrong" / "start here" flow plus a reason when blocked; new outbox kind; customer header pin chip (verified / corrected / pinned / not pinned). en/ta strings.

## arrival-location-lock (2026-11-26)
- Migration `20261214100000_arrival_location_lock.sql` APPLIED LIVE 2026-11-26 (owner: "go apply"), one transaction, version registered by hand. Rollback file alongside.
- First in-radius technician arrival locks the address pin (addresses.location_verified_at/by) and logs old vs new pin + distance in new `address_location_events`.
- Arrival RPC re-checks geofence + accuracy (<= 75m) server-side; no longer swaps a secondary address to primary (removes the copy bug that dropped full_address/sub_area/zone/water_*).
- `reset_address_location_verification` (master only, reason required). Guard trigger blocks every other change to a locked pin / verified_* columns.
- App: MapPage sends GPS accuracy; office form shows `VerifiedLocationCard` (read-only, master reset) and never sends lat/lng for a locked address; customer app hides re-pin and shows "Location verified by our technician". en/ta strings.
## customer-form-map-search-prefill (2026-11-25)
- Map search box on the customer Address step now mirrors the typed address fields (door/street/area/PIN/district/state) -- no retyping.
- Mirrored text never auto-opens suggestions or spends a Places call; focusing the pre-filled box searches it once. User-typed text searches live as before.
- Fixed (pre-existing): picking a map suggestion auto-filled blank fields (Main Area/Zone) AFTER the pin snapshot, so the pin was immediately cleared ("Exact location not pinned"). Snapshot now re-taken after the fill via shared `locationText()`.
- Files: `CustomerFormPage.tsx`, `AddressMapPicker.tsx` (also used by `AddressForm`, `AddressPinDialog` -- uncontrolled there, only change is no re-search after picking a result).

## customer-form-compact (2026-11-25)
- `CustomerFormPage.tsx`: Door no / Plot no / Building Name now share one 3-column row.
- All step cards use compact fields (inputs/selects h-8, labels text-xs) via one `COMPACT_CARD` class; page width max-w-2xl -> max-w-xl.
- Styling only; no logic/data changes. tsc clean; no existing tests cover this page.
- Branch: `feat/customer-form-compact`, worktree `_local_only/worktrees/customer-form-compact`.

## lead-category-chips (2026-11-10)
- Removed "All topics" filter and the hidden "Lead type" select from `LeadsPage.tsx`.
- Added a visible category chip bar (All leads / Service / Product / Spare / AMC) bound to the existing `kind` filter — no new column, reuses `leads.kind`/`kind_key`.
- Extracted chip ordering into `leadCategoryChips.ts` + unit tests.
- Removed now-unused `leads.filters.allTopics` i18n key (en/ta); reworded `allKinds` to "All leads".
- Branch: `feat/lead-dashboard-enhancement`, worktree `_local_only/worktrees/lead-dashboard`.

## lead-summary-tiles (2026-11-10)
- Replaced the 4-tile KPI block (Total/Won/Lost/Conversion rate) with 6 tiles: Total, New, Contacted, Quotation, Won, Lost — each shows count + percentage.
- Percentage formula changed to count/total*100 for every tile (previously Won%/Lost% were % of closed leads only); Total shows 100% when leads exist, 0% when none.
- Extracted to pure `leadSummaryTiles.ts` + unit tests; `conversionRate` i18n key and its only usage removed as dead code.

## followed-by-filter (2026-11-10)
- Added a new "Followed by" dropdown on the Leads list, separate from the existing assignment filter — filters by who actually logged a follow-up activity (`lead_activities.created_by`), not who the lead is assigned to.
- New read-only service/hook `listLeadFollowupActors`/`useLeadFollowupActors`; grouping/dedup logic extracted to `followedByFilter.ts` + unit tests (count = distinct leads, never activity-row count).
- No migration, no write path, no change to the existing assignment filter.

## lead-detail-fields (2026-11-10) — LIVE
- New columns on `leads`: `customer_requirement`, `special_description`, `user_source`, `budget`, `when_needed`, `tds_status`, `report_storage_path`; new `lead-reports` storage bucket + `record_lead_document` RPC.
- Caught and fixed before going live: original draft missed "When do they need it?" — added as `when_needed` across migration/types/schema/form/detail card.
- `NewLeadForm.tsx` gets the new optional create-time fields; `LeadDetailPage.tsx` gets a new `LeadDetailFieldsCard` (view/edit the fields + upload/view the document).
- Hand-patched `database.ts` (Docker/`gen types` unavailable in this environment).
- **Applied 2026-11-10 on owner's "GO APPLY"**, via direct `pg` connection (no psql in this environment), one transaction per migration file, versions registered in `supabase_migrations.schema_migrations`. Pre-apply check found the live DB had diverged from this branch (other sessions' migrations up to `20261204190000` not in this branch's history) — checked for collisions before applying; found none. Post-apply verified columns/bucket/function exist via direct query.

## referral-details (2026-11-10) — LIVE
- New columns on `leads`: `referred_by_name`, `referred_by_phone`.
- `NewLeadForm.tsx` and `LeadDetailFieldsCard.tsx` get the two new inputs, grouped as "Referral details."
- **Correction to an earlier correction:** this plan's original decision ("keep both the points-award flow and new freeform fields, don't merge") was right. A mid-build claim that `referred_by_user_id` didn't exist was based on this worktree's stale local checkout — the live-DB check before applying found it (and `referral_type`) genuinely do exist, added by another session. Doesn't change anything about this feature's own columns, which are independent and additive either way.
- Applied in the same run as lead-detail-fields above.

## followup-workspace-reminders (2026-11-10) — no migration needed
- "Today's conversation": relabeled the existing single-line "Add note" into a multiline textarea on the same `add_lead_note` RPC path — no new write path.
- "Next follow-up date/time": unchanged, already the existing `SetFollowupDialog`/`set_lead_followup` RPC.
- "Reminder": new selector in `SetFollowupDialog` (at / 15 min / 1 hour / 1 day before) creates a `tasks` row via the extended `createTask`/`CreateTaskInput` (now exposes `dueAt`/`refType`/`refId`/`description`, which already existed on the table).
- Known gap: reminders are not yet wired into `RescheduleDialog`, and there's no dedup if a lead is rescheduled after a reminder task already exists — documented, not solved in this pass.

## lead-referral-redesign (2026-11-11)
- TDS: dropdown -> free text input (3-preset check constraint dropped).
- Removed duplicate "User source / referred through" field from lead create/detail.
- when_needed surfaced on My Day (list_followups) and no-followup (list_leads_without_followup) cards.
- Referred-by redesigned: Technician/Staff picker, existing-customer search (prefills name/phone), or free-text, shown only for referral/customer_app sources.
- Migration (20261111100000_lead_referral_redesign.sql) APPLIED live 2026-11-11 (owner GO APPLY) — see entry below.
- Verified (not changed): referral-points award on conversion is still manual only, not automatic — see feature doc.

## lead-referral-redesign migration applied live (2026-11-11)
- 20261111100000_lead_referral_redesign.sql applied live on owner's "GO APPLY": tds_status check constraint dropped, reporting_staff source seeded (all orgs), list_followups/list_leads_without_followup redefined with when_needed. Fixed in-flight: CREATE OR REPLACE can't add an output column to a RETURNS TABLE function -- needed DROP FUNCTION first for both RPCs (committed fix matches what ran). Verified live: free-text TDS insert succeeds, reporting_staff rows present, both RPCs expose when_needed.

## regression fix: list_followups/list_leads_without_followup grants (2026-11-11)
- The DROP FUNCTION + CREATE OR REPLACE used earlier today to add when_needed silently dropped authenticated's execute grant on both RPCs (new function object, old GRANTs not carried over) -- broke Daily Follow Up for every role, reported as "not loading in master". Fixed live: granted execute back to authenticated on both. New migration 20261111110000_fix_list_followups_grants.sql records it.

## lead-unified-interaction-log (2026-11-11) — no migration needed
- Merged `LogOutcomeSheet.tsx` + `RescheduleDialog.tsx` + the inline "Add note" toggle on `LeadDetailPage.tsx` into one new `LogInteractionSheet.tsx` with a 3-way mode switch (Reached customer / Couldn't reach · push it / Just a note). Deleted the two old files — no lingering dead code.
- `LeadDetailPage.tsx`: one "Log interaction" button (+ a "Reschedule" quick button when a follow-up is already set) replaces the old three separate buttons/toggle.
- `MyDayPage.tsx` / `FollowupCard.tsx`: the two per-row quick-action buttons ("Log interaction", "Reschedule") now open the same merged sheet via one `onLogInteraction(item, mode)` callback instead of two separate dialogs/write paths.
- `CallReturnPrompt.tsx` (auto-opens after a staff member returns to the app post-call) repointed at the merged sheet, defaulted to Mode A with `defaultChannel="call"` — this entry point was missed in the first design-doc draft and fixed before building.
- No new RPC: all three modes call the pre-existing `log_lead_outcome` / `reschedule_followup` / `add_lead_note` RPCs exactly as before; `reschedule_followup`'s already-existing but previously-unused `note` parameter is now actually passed, so a reschedule's conversation note is captured instead of silently dropped.
- Added a stuck-threshold warning (Mode B only — reschedule's postpone rule is unambiguous; outcome-mode has no client-visible field to base a correct warning on, so none is shown there rather than guessing).
- New i18n keys: `leads.interaction.title`, `leads.interaction.mode.{outcome,reschedule,note}`, `leads.interaction.stuckWarning` (en + ta).

## lead-unified-interaction-log: drop the separate quick Reschedule button (2026-11-12)
- `LeadDetailPage.tsx` and `FollowupCard.tsx` (My Day) each had two buttons — "Log interaction" and a quick "Reschedule" — both opening the same merged sheet. Per owner request, collapsed to one "Log interaction" button everywhere; reschedule is now reached only via the mode switch inside the sheet.
- `LeadDetailPage.tsx`: removed `interactionMode` state and the `openInteraction(mode)` helper; the button and the `reopen` path both just call `setInteractionOpen(true)` and let the sheet default to "outcome". The "Set follow-up" button (for leads with no follow-up yet, a different RPC/dialog) is unchanged.
- `FollowupCard.tsx`: `onLogInteraction` prop dropped its `mode` argument; `MyDayPage.tsx` simplified to match (`onLogInteraction={setInteractionFor}`, no `interactionMode` state).
- Removed the now-orphaned i18n keys `leads.followup.logOutcome` and `leads.followup.reschedule` (en + ta) — nothing references them after the button merge; `leads.interaction.title` and the in-sheet mode labels replace them.

## sidebar-pinned-items (2026-11-25)
- Admin sidebar: pin any item to a "Frequently used" section below Dashboard (per user, localStorage). en + ta labels.

## vendor-flow-fixes (2026-11-25) — built, NOT applied, NOT pushed
- Approval before sending for over-threshold POs; reject cancels the draft.
- Payment tracked separately (paid_at) with confirm + undo; prepaid POs can be received.
- Bill Entry: only sent POs, PO prefill, supplier match, bill photo/PDF upload, bill date.
- Receipts: warehouse-only stock, per-line received qty + short alert, all-zero blocked.
- Low-stock trigger warehouse-only. Suppliers: active flag, unique item link, validated WhatsApp + admin alert, test mode respected.
- Price > 0, GST ≥ 0, item must belong to org — client + server.
## picker-search — 2026-11-26
- Spare picker in New Sale, Quotation, PO/Bill entry is now a type-to-search box (`SparePicker`), replacing a native select whose Space key blocked typing.
- Product/spare search matches every typed word in any order.
- Product labels no longer repeat the model or show the `RO (spreadsheet import)` placeholder brand (display only, data unchanged).

## quick-add F3a: complaint name — 2026-11-26
- `Autocomplete` gains optional `onCreate`/`createLabel`/`creating` ("+ Add" last option, keyboard reachable).
- New Complaint → Name of complaint: master/operation_admin can save a typed name to the product category's master list.
- Migration `20261226100000_quick_add_complaint_type.sql` (SECURITY DEFINER RPC, ops-only, dedupe + advisory lock, anon revoked): **applied live 2026-11-26**, version registered.
- Data: archived duplicate product "ROP WALLMOUNT FILTER (WITHOUT RO)" (c95e5351, zero references, 0 stock) on owner request; "ROP WALLMOUNT FILTER WITHOUT RO" kept.

## gst-inclusive-toggle — 2026-11-26 (migration APPLIED live, version 20261226110000 registered)
- Masters → Settings: "Prices include GST by default".
- New Sale + New Quotation: GST extra / GST included switch, starting at the default. The quotation's choice carries into the sale.
- Invoice print: taxable value = total − GST; "GST amount (included in price)" label for Included bills. The quotation print shows a GST line (new quotations only).
- DB: `settings.prices_include_gst`, `invoices.gst_inclusive`, `quotations.gst_inclusive` (nullable), `_gst_amount()`; 6 billing RPCs + create_quotation updated.
- 2026-11-26 follow-up: the same display rule (`productExtraParts`) is applied to AMC sell, customer detail, lead items, complaint/ticket equipment pickers, ticket detail and 4 customer-app pages. Masters tables still show the raw brand so it can be renamed there.

## 2026-11-26 fix(referral-sources): pin leads->customers embed to leads_customer_id_fkey
- Leads list/detail broke after referred_by_customer_id added a 2nd FK; queries now name the FK. Regression test added.

## 2026-11-26 fix(vendor-flow): approval before send, separate payment, safe receipts — LIVE
- Migration 20261231100000 applied live; branch merged to main. Also fixes tsc on main (embed regression test) and a duplicate purchase.errors i18n block.

## 2026-11-26 feat(rework): rework of completed complaints — built, NOT applied, NOT pushed
- Ops/master "Mark as rework" on a completed ticket (or from the New Complaint suggestion banner) creates a linked `type='rework'` ticket assigned to the original technician; the original stays completed.
- On site the technician picks Free rework (no spares, ₹0) or Paid (normal bill); the server derives the outcome from the bill.
- Technician "not my fault" escalation on a free rework → master decides in Approvals.
- Master Settings: rework window (default 30 days), free reworks per month (X), deduction per rework after X (Y). Unset ⇒ master notified per finished rework.
- Salary: rework deduction line; master can omit/add late and rework deductions per person per month (Adjustments).
- Reports: Rework card in Performance (free/paid, rate, time, escalations). Service list "Rework" chip; badges everywhere.
- Migrations 20270102100000 (enums), 20270102100100 (core), 20270102100200 (salary) + rollbacks + SQL tests.
- 2026-11-26: 20270102100000 (enums) + 20270102100100 (core) LIVE. Salary migration 20270102100200 not applied. Branch not merged: merge feat/no-gst-bill first.
- 2026-11-26 merge to main: deduction add/omit options (Adjustments) stay hidden and Settings shows "not switched on yet" until 20270102100200 is live (runtime check on salaries.rework_deduction), so nothing offered fails against the DB.
- 2026-11-30 customer-detail-tabs follow-up: Family x/y + Google review x/y counters also shown at the top of the History tab (owner). Fixed History invoice title showing raw key "invoiceType.product" → uses `reports.invoiceType.*`, added missing `rent` label (en/ta).
- 2026-11-30 follow-up 2 (owner: "same data shown 3 times"): removed Family/Google-review chips from header and History tab; counts now live only in the Family tab label "Family (1/5 · ★ 0/5)", or "Family (Not set)" with no total. Owner chose Family tab over Google Account tab (that tab is Google-login linking, master-only).

## 2026-11-30 feat(complaint-product-first): New Complaint picks product first, brand/model auto-fill; referrer search explains hidden own customer
- No DB change. Branch feat/complaint-product-first.
- 2026-11-30: rework marked COMPLETE; review fixes (e550bcf) merged to main. Salary deduction migration 20270102100200 rehearsed 18/18 + rollback 14/14 + 2 reviews, awaiting typed APPROVED.

## 2026-11-30 feat(product-categories): Phase 1 — category list (7 defaults + add new), Masters → Products field, column, filter, manage tab
- 2026-12-01: migration 20270115100000 APPLIED live (owner "apply"), version row registered; then merged to main.

## 2026-12-01 feat(product-categories): Phase 2 — category shown + searchable in every product picker
- Shared `productSearch.ts` (Complaint, Sale, Quotation, Purchase) + Rentals and Ticket detail dropdowns + Lead items list. No DB change.

## 2026-12-01 feat(product-categories): Phase 3 — Inventory shows category under brand, search + Category filter (Products tab)
- No DB change. Shown as a second line under Brand rather than a new grid column (keeps the table layout).

## 2026-12-01 feat(product-categories): Phase 4 — Sales insights Category column, filter, CSV field
- App merged. DB 20270115100100 (report_product_sales + product_category) rehearsed 10/10, APPLIED live 2026-12-01 (post-check: version row, 1 overload, product_category key present, anon no EXECUTE).
- 2026-11-30: salary deduction 20270102100200 LIVE (deductions apply when X/Y set). Integrity guards 20270111100000 LIVE: completed reworks, their invoices and finished visits can no longer be edited out of the count or re-attributed by direct API writes.

## 2026-12-01 fix(purge-test-organisation): test organisations can be purged again
- Migration 20270121100000 (+ rollback): expense-category system guard allows the purge's org cascade only. Rehearsed 19/19, APPLIED live 2026-12-01 (post-check: version row, 1 overload, gate present, 1 trigger, no anon/authenticated EXECUTE, 96 system rows intact).
## login-activity (2026-11-23)
- New `public.login_sessions` table filled by 3 triggers on `auth.sessions` (login / token refresh / sign-out); errors swallowed so logins can't be blocked. Backfills currently open sessions.
- Master-only `list_login_activity()` RPC (IST date range ≤366 days, role filter, search, paging ≤200).
- 90-day retention: `purge_login_sessions()` + pg_cron `purge-login-sessions` daily 02:30 IST.
- HR → new "Login Activity" tab (`LoginActivityTab.tsx`): Name/phone, Role, Login, Last active, Logout or "Signed in", Duration, Device. en + ta strings.
- No IP stored (owner decision). Migration applied live 2026-11-23.
- fix: HR tab bar + role chips wrap at phone width (E2E found sideways overflow at 390px).
- Branch `feat/login-activity`, worktree `_local_only/worktrees/login-activity`.

## location-permission-web (2026-12-17)
- Technician app no longer fires the browser's one-time location popup automatically at login. The shell, Map and Attendance auto-requests wait for permission or a tap on the new "Allow location" explainer card.
- Blocked card shows fix steps for the exact phone/browser (iPhone Safari/Chrome/other, in-app WhatsApp/Instagram/Facebook with Copy link, Android Chrome/Samsung/other, desktop) + "check again" (reload). en + ta.
- Map/Attendance denied text now points to the card (old text was Android-only).
- New: `lib/offline/locationPermission.ts`, `hooks/useLocationPermission.ts` (shared store), `technician/components/LocationPermissionCard.tsx`. No DB change.
- Branch `feat/location-permission-flow`, worktree `_local_only/worktrees/location-permission-flow`.

## 2026-12-26 Technician stock A-F LIVE
- 6 migrations applied + verified (14 new functions, no anon EXECUTE, old 4-arg create_spare_handover gone); main c1bd8b9f deployed.
