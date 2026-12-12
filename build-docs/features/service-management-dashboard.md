# Feature: Service Management dashboard (Reports → Service tab)

Source: owner request 2026-12-11 — "build the service section like the sales section, include service product-wise (Domestic RO and all the products); keep all existing KPIs and the sales Compare".
Branch `feat/service-management-dashboard` (rebased on main 56b1291), worktree `_local_only/worktrees/service-mgmt`.
Status 2026-12-12: **built, branch pushed; migration 20270215100000 NOT applied** (needs owner's words); not merged. Apply DB before merging the app, else the product table shows "Could not load".

## Owner decisions (2026-12-11)
- Scope: the **Service Overview tab only** is rebuilt in the Sales Management style. Other report tabs unchanged.
- Product-wise table shows all four groups: calls + status, money, call types, speed.
- Every existing Service Overview KPI stays (20 figures, same definitions, see `service-overview.md`).
- 2026-12-12 "build as per the service dashboard" → keep the Service tab's own rules: revenue **GST-inclusive** (not ex-GST like Sales) and cost visibility **as today** (gross profit, spare cost, category GM visible to all staff; net profit + avg cost per call master only). The live count of tickets without a product was not run (not asked).

## Purpose
Today the Service tab shows totals only, for one period, with no comparison. The owner can't see which product line (Domestic RO, Under Sink RO, Softener …) brings the calls, the revenue, the rework or the slow fixes, or whether things are better than last year.

## Screen layout (top to bottom)
1. **Filters** — the shared `PeriodFilter` (Day/Week/Month/Year/Custom) + `CompareWithFilter` (default same period last year; running period compares to-date). Same components and behaviour as Sales Management. One note when the compared period has no data.
2. **Headline cards** (`StatCard`, like Sales) — Service Revenue, Bills, Avg Call Value, Gross Profit (₹ + GM %), Net Profit (₹ + NM %). Each with a change line vs the compared period.
3. **Calls** cards — Total, Completed, Pending, Cancelled, Rework, First-time fix, Avg cost per call, Spare cost. Completed/Pending/Cancelled/Rework stay links to the filtered Service page.
4. **Call types** cards — AMC, Warranty, Paid, Overdue (Overdue stays a link).
5. **Charges & speed** cards — Discount, Labour, Avg resolution time, Resolution rate (within SLA).
6. **Service by product category** table — one row per product category (all active categories, zero rows included, master order), plus "Uncategorised product", "Unlisted product" (ticket typed a name not in masters) and "Product not recorded". Total row. A view switch above the table picks the column set (the full set is ~17 columns and would not fit):
   - **Calls**: Calls, Completed, Pending, Cancelled, Rework, FTF %, Share of calls %, Growth (calls).
   - **Money**: Revenue, Bills, Avg bill, Share of revenue %, Spare cost, GM %, Growth (revenue).
   - **Types & speed**: AMC, Warranty, Paid, Avg resolution, Within SLA %.
   Click a row → dialog: brand rows, each expandable to model rows, same view switch and columns.
7. **Comparison table** (like Sales YoY) — Calls, Completed, Revenue, Gross Profit, Net Profit, FTF %, Rework %, Within SLA %, Avg resolution: compared / this period / growth (% for amounts, pp for percentages). Built from the two headline queries, no extra RPC.
8. "How these numbers are calculated" — collapsed notes.

## Calculation rules
- Headline/calls/type/speed figures: unchanged `report_service_overview` definitions (calls by call date; money by bill date; FTF, SLA, costs as shipped 2026-12-07).
- Category of a call = `products.product_category_id` of the ticket's `product_id`. No product but `unlisted_product_name` → "Unlisted product". Neither → "Product not recorded".
- Category of service money = category of the ticket that bill belongs to (`service_tickets.invoice_id`). If one bill is linked to several tickets, the earliest ticket decides (no double count). Cancelled-sale return rows follow their bill.
- Brand/model in the drill = ticket's `brand_id`/`model_id`, else the product's.
- Category revenue is GST-inclusive, like the headline card. Category rows sum exactly to the Total row, which equals the headline revenue (SQL + unit tests).
- GM % per category = (net revenue − spare cost on its bills) ÷ net revenue — the same rule as the headline Gross Profit card (not Sales' covered-only rule), so the Total row's GM equals the card. Lines without a cost are flagged with `*`.
- Within-SLA % = resolved within SLA ÷ completed (same base as the headline Resolution rate).
- Growth: (cur − prev) ÷ |prev| × 100; percentages compare in pp; prev 0 → "—"; compared period empty → one note, growth hidden.
- **Pending and Overdue get no change line**: they are "as of now" states of the period's calls, so last year's figure is almost always 0 and the growth would mislead.
- Change lines are coloured by meaning: a rise in cancelled, rework, discount, avg cost per call or resolution time shows red (`lowerIsBetter` on `ChangeLine` / `GrowthText`).
- Card layout: Revenue & Profitability (revenue, avg call value, GP, NP, spare cost, avg cost/call), Call Performance (total, completed, pending, overdue, cancelled, rework, FTF, resolution rate), Contracts (AMC, warranty, paid), Charges (discount, labour, avg resolution). Table growth column = calls (Calls view) or revenue (Money view); none in Types & speed.

## Architecture
- **DB (one migration, new function only, nothing existing changed):** `report_service_by_product(p_from date, p_to date) → jsonb`:
  `categories[]` (id, name, active; app orders them with Sales' owner order) and `rows[]` at (category key, brand_id, model_id) grain with **additive** fields only — calls, completed, pending, cancelled, rework, amc, warranty, paid, ftf_count, ftf_base, resolved_count, resolution_hours_sum, within_sla, bills, revenue, net_revenue, spare_cost, missing_cost_lines — plus brand/model names. The app sums rows up to category and total, so one call serves the table, the drill and the compared period. Same patterns as `report_service_overview` (security definer, `_report_org()`, IST window, test customers + delivery tickets excluded, EXECUTE to `authenticated` only).
- **App:** `services/serviceManagement.ts` (RPC + pure aggregation/growth helpers), hook in `useReports.ts`, `ServiceOverviewReportTab.tsx` rebuilt, `ServiceCategoryDrillDialog.tsx` (works from the already-loaded rows, no extra RPC), `serviceProductColumns.tsx` (column sets shared by table + dialog). Reuses `PeriodFilter`, `CompareWithFilter`, `ChangeLine`, `DataTable`, and moves `StatCard`/`Block`/`GrowthText` from `SalesManagementReportTab` into `ReportTiles.tsx` so both tabs share them (no copy). en + ta keys. CSV export: headline figures + category rows.
- Data flow: tab → overview(current) + overview(compared) + by_product(current) + by_product(compared) → mappers → cards / table / comparison.

## Impact map
- `ServiceOverviewReportTab.tsx`, `serviceOverview.ts` (CSV rows extended; links unchanged) — rewritten/extended.
- `SalesManagementReportTab.tsx` — only the moved `StatCard`/`Block`/`GrowthText` imports; risk: Sales layout regression → re-check Sales tab.
- `ReportTiles.tsx` — gains the shared pieces; `MiniTile` users unaffected.
- `useReports.ts`, `reportMappers.ts` — one hook, one mapper added; `report_service_overview` + `useServiceOverviewReport` unchanged.
- `TicketsListPage` URL filters — reused, unchanged.
- i18n `en.json`/`ta.json` — new `reports.serviceMgmt.*` keys; `keysComplete.test.ts` must stay green.
- DB: one read-only function; no table, policy or existing function change. Apply only on the owner's words.

## Edge cases and failure modes
- Empty period → zeros and "—", never NaN/∞.
- Compared period before the shop's data starts → one note, no per-row growth, no change lines.
- Category switched off but had calls → still listed; switched off with none → hidden.
- Ticket with no product / unlisted product → their own rows, never dropped (totals must reconcile).
- Bill linked to several tickets → counted once (earliest ticket).
- Returns larger than bills in a category → negative revenue shown; GM "—" when base ≤ 0.
- Drill for "Unlisted/Not recorded" rows → not clickable (no brand/model).
- RPC failure → "Could not load" + Retry per section; compared-query failure keeps current figures.
- Non-master → same figures as today's Service tab (spare cost / GP visible; NP and avg cost per call stay master only via report_service_overview).
- Many tickets → all aggregation in SQL (no 1000-row cap); rows grain is category × brand × model, small.
- Narrow screens → container queries like Sales; table scrolls horizontally inside its border.

## Acceptance criteria
1. Service tab has the Sales filter set: Day/Week/Month/Year/Custom + Compare With; default compares same period last year.
2. All 20 existing KPIs are shown with the same values as before for the same period (parity test against `report_service_overview`).
3. Every money/count card except Pending and Overdue has a change line; compared period with no data shows one note.
4. Category table lists every active category (incl. Domestic RO) + Uncategorised / Unlisted / Not recorded when non-zero; rows sum to the Total row for every column; Total calls = headline Total calls; Total revenue = headline ex-GST revenue.
5. View switch shows Calls / Money / Types & speed column sets.
6. Clicking a category opens brand → model breakdown that sums to that category.
7. Comparison table shows compared / current / growth for the listed figures.
8. Cost figures follow today's Service tab visibility (owner 2026-12-12).
9. en + ta complete; tsc clean; full vitest green; SQL rehearsal assertions pass (rolled back, ends in RAISE).
