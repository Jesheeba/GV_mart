# Feature: Service Overview (Reports tab)

Source: owner mockup `service_management_dashboard.html` (2026-12-04). Status: **SHIPPED 2026-12-07**: migration LIVE (fn md5 f5f1c467…), merged to main.

## Purpose
One screen that answers "how is the service side doing this period?": revenue and profit, how many calls came in and what happened to them, the AMC / warranty / paid mix, discounts and labour, and how fast calls get resolved. Today these numbers are scattered (Sales & Service tab, KPI tiles, P&L) or don't exist (profit, first-time fix, rework rate, resolution time).

## Architecture
- **DB:** one new read-only RPC `report_service_overview(p_from date, p_to date) returns jsonb`. Same pattern as the other `report_*` functions: `security definer`, `_report_org()`, IST window via `_report_ist_start`, test customers excluded (`is_test_customer`), EXECUTE to `authenticated` only (revoke from `public`/`anon` — default-privileges leak). Master-only data (expenses) gated with `is_master()` like `report_pnl`.
- **Service layer:** `getServiceOverview(orgId, range)` in `src/services/reports.ts` + pure mapper in `reportMappers.ts` (snake → camel, numbers coerced, missing → 0).
- **Hook:** `useServiceOverviewReport` in `src/hooks/useReports.ts` (react-query, keyed by org + range).
- **UI:** `src/app/admin/reports/ServiceOverviewReportTab.tsx` (+ pure `serviceOverview.ts` for links/CSV), tab "Service Overview" added to `ReportsPage.tsx`. Reuses `PeriodFilter` (period + CSV export), `KpiCard`, existing tokens (no new colours). Five sections in the mockup's order.
- **End-to-end links:** each tile and status chip opens the Service page already filtered. `TicketsListPage` learns to read `?filter=overdue|pending|unassigned|cancelled|completed` and `?rework=1` from the URL (today these are only in component state).

## Metric definitions (one source each)
Calls = `service_tickets` **created** in the period (same basis as `report_ops_resolution`). Money = service invoices **dated** in the period (`_report_invoice_base` class `service`, same as the Sales & Service tab, so the revenue figure matches it exactly).

| Tile | Definition |
|---|---|
| Total Service Revenue | Σ service-invoice total (GST incl.) — identical to Sales & Service "Service revenue" |
| Average Call Value | Service revenue ÷ number of service invoices (existing `avg_value_per_service_call`) |
| Gross Profit (%) | Net service revenue (ex GST) − spare cost (Σ qty × `invoice_items.cost` on service invoices). % of net revenue |
| Net Profit (%) | Gross profit − (technician salary expenses + petrol + parking expenses in the period) — owner 2026-12-07. Master only |
| Total Service Calls | tickets whose call date is in the period (created_at; AMC contract visits: earliest appointment), excluding `delivery` tickets and test customers. Converted and not-yet-due AMC visits are part of the total and shown in a note |
| Completed / Pending / Cancelled | current status of those tickets; Pending = open + assigned + in_progress, minus not-yet-due AMC visits (`_ticket_is_future_amc_visit`, same as Service page) |
| Overdue Calls | not closed and `sla_due_at < now()` (same rule as `isTicketOverdue`). Shown in the Service Call Performance section right after Pending (owner 2026-12-11; was under Contracts) |
| Rework Calls | tickets of type `rework` in the period; % of total calls |
| First Time Fix | completed tickets with one visit, `needs_revisit = false`, no `passed` visit, and no rework raised against them; % of completed |
| Average Cost per Call | (spare cost + technician salary + petrol + parking) ÷ completed calls. Master only |
| Total Spare Cost | Σ qty × cost on service invoices; % of service revenue |
| AMC / Warranty / Paid Calls | count by `service_tickets.type`, % of total calls; installation/rental/rework shown as "Other" in a note |
| Total Discount | Σ `invoices.discount` on service invoices; % of pre-discount subtotal |
| Service & Labour Charges | Σ (subtotal − spare lines) on service invoices = labour + installation charges |
| Average Resolution Time | completed tickets: last visit `timer_end` (fallback `updated_at`) − `created_at`; shown in hours/days |
| Resolution Rate | % of completed tickets resolved within `settings.ops_resolution_sla_hours` (existing setting, default 24h) — owner 2026-12-07 |
| Status chips | live count per status with link to the filtered Service page |

## Impact map
- `supabase/migrations/<new>_report_service_overview.sql` — new function only; no table, trigger or existing function changes. Risk: none to other reports.
- `src/services/reports.ts`, `reportMappers.ts`, `hooks/useReports.ts` — additive exports. Risk: none (no existing signatures changed).
- `src/app/admin/reports/ReportsPage.tsx` — one more tab. Route is already master-only (`MASTER_ONLY` in `router.tsx`).
- `src/app/admin/service/TicketsListPage.tsx` — initial filter state read from URL. Risk: default view must stay "pending" when no param; invalid param ignored.
- `src/types/database.ts` — hand-patched `Functions.report_service_overview` (no Docker for gen types).
- `src/i18n/en.json`, `ta.json` — new `reports.serviceOverview.*` keys; `keysComplete.test.ts` guards parity. Tamil strings DRAFT.
- Depends on: rework columns (live), `service_visits.outcome` (live), `_report_invoice_base` (live, md5 not changed).

## Edge cases and failure modes
- Empty period / no service data (live today: 42 tickets, 3 visits): every tile shows 0 / "—", percentages show "—" not `NaN`/`Infinity` (all divisions guarded in SQL).
- Spare line with `cost is null`: excluded from spare cost and counted in `missing_cost_count`; tile shows a "n lines missing cost" note so profit isn't silently overstated.
- Cancelled sale refund rows (`is_return`) are netted like every other report; counts exclude them.
- Non-master caller: RPC returns `null` for net profit / cost per call (expense data), UI shows "Master only".
- RPC error / network failure: inline "Couldn't load" + Retry (same as other tabs).
- Bad dates: RPC raises if `p_from`/`p_to` null; UI only sends `PeriodFilter` ranges.
- Test customers/technicians excluded everywhere.
- Large data: all aggregation in SQL (no 1000-row cap issue).

## Acceptance criteria
1. Reports shows a "Service Overview" tab with the five mockup sections, in order, at phone and desktop widths.
2. Service revenue equals the Sales & Service tab's Service revenue for the same period.
3. Completed + Pending + Cancelled (+ Converted) = Total calls.
4. Each metric matches its definition above on a seeded rehearsal org (SQL test, rolled back, ends in RAISE).
5. Zero data → no NaN/Infinity, percentages "—".
6. Non-master can't read expense-derived figures (SQL test).
7. Clicking Overdue / Pending / Completed / Cancelled / Rework opens the Service page with that filter applied; no param → Pending as today.
8. CSV export downloads all tile values for the period.
9. `tsc` clean, new vitest (mapper, URL filter) + i18n key test pass; no new failures in the full suite.

## As built (2026-12-07)
- Migration `20270207100000_report_service_overview.sql`; test `supabase/tests/report_service_overview.test.sql` (21/21 rolled back).
- `report_service_overview` added to `supabase/test-customer-guard.manifest.json` must_exclude.
- Non-master staff get `operating_costs: null`; the UI shows "Visible to the owner only" and CSV leaves those cells blank (never 0).
- Service list links are not period-scoped (the list has no date filter); the footnote says so.

## Change 2026-12-08 (owner)
- Removed the "Service Call Status" chip strip: owner said it isn't needed (same counts are in the tiles above).
- Tiles now compact (`KpiCard compact`), 2 per row on phone / 4 on desktop.
- 2026-12-08 owner: still too big -> own small `MiniTile` in the tab (not shared `KpiCard`, CustomerDetailPage uses its compact mode): label, value with % beside it, no icon, 2-line note max; 2 per row phone / 3 tablet / 6 laptop. Checked in a local preview with sample data (desktop); phone width not screenshot.
- 2026-12-08 owner: circled "—" tiles looked disconnected. Verified live Dec data (read-only): 0 service bills, 0 completed calls, 23 calls = 21 + 2 AMC visits due in Dec (warranty 16 / paid 1 / installation 4 match). Averages stay empty (no divide by 0) but the note now says why: noBillsYet / noCompletedYet (also FTF).
- Fixed the % pill rendering as a pill inside a pill (the tab wrapped it and KpiCard wraps it again).
