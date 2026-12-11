# Feature: Sales Management dashboard (Reports)

Source: owner files 2026-12-09 — `KPI_Dashboard.html`, `Revenue_Pillar_Performance.html`, `GV MARTCRM SALES DASHBOARD IN REPORTS.docx` (sections 01, 05, 07, 08, 09, 10).
Branch `feat/sales-dashboard` off main 5d9f70e, worktree `_local_only/worktrees/sales-dashboard`.

## Purpose
One screen that answers: what sells most, what earns most, where profit leaks, where money is stuck, how much we grew vs last year. Revenue/profit only; service operations stay in Service Overview.

## Owner decisions (2026-12-09)
- Replaces the "Sales & Service" tab, renamed "Sales Management". Period + Compare With filter (shipped 5d9f70e) is kept as-is.
- Net Profit / NM % are company-level only (master only). Pillar and category NM % show "—" with a note: needs an expense-allocation rule.
- Gross margin per pillar: Product/Spare = item cost price; Service = service revenue − cost of spares used on those bills; AMC/Rent = "—" (no direct cost defined).
- Year-on-year with no history (first sale Nov 2026) shows "No sales recorded last year", never 0% / ∞.

## Screen layout (top to bottom)
1. **Filters** — existing `PeriodFilter` (Day/Week/Month/Year/Custom) + `CompareWithFilter` (default same period last year; running period compares to-date).
2. **Headline KPIs (5 cards)** — Total Revenue, Total Invoices, Average Invoice Value, Gross Profit (₹ + GM %), Net Profit (₹ + NM %). Each card: change line vs compared period (existing `ChangeLine`).
3. **Revenue pillar performance table** — rows Product, Spare, Service, AMC, Rent + Total. Columns: Revenue, No. of Bills, Avg Bill Value, Qty Sold, Qty Average, Contribution %, GM %, NM %, Compared revenue, Growth %.
4. **Product category sales table** — one row per product category (zero-sale categories included), owner's default order. Columns: Qty, Revenue, Avg Value, Share % (of total company revenue), GM %, NM %, Compared revenue, Growth %. Total row. Click a row → dialog with Brand-wise rows, each expandable to Model-wise rows (same columns).
5. **High & low margin products** — top 5 and bottom 5 products by GM % (only products whose cost is known; master only).
6. **Revenue leakage (4 cards)** — Discount (₹, % of pre-discount sales, bills discounted), Gift cost (₹ at actual cost, % of revenue, gifts given), Sales returns (₹, % of revenue, returns), Outstanding (₹ as of today, bills, overdue ₹).
7. **Year-on-year comparison** — table: Total Revenue, Product, Spares, Service, AMC, Rental, Gross Profit, Net Profit (₹: compared / this / growth %), Gross Margin, Net Margin (%: growth in pp). Bar chart: net revenue per month, last 6 months, this year vs last year (running month to-date on both sides).
- Removed from the old tab (not lost): KPI tile strip (streams = pillar table; tickets → Service Overview), technician service counts (→ Performance tab), sales calls / avg per service call (→ Service Overview), invoice-type ratio (→ pillar table bills column).

## Calculation rules (docx §10, plus decisions)
- Revenue = GST-excluded net (bill total − GST), after returns (refund-month negative rows from `_report_invoice_base`).
- Pillar = existing bill class: product bill → Product; spare bill not tied to a service visit → Spare; bill tied to a service visit → Service (its spares count here only — no double count); amc → AMC; rent → Rent.
- Qty: Product/Spare = item units; Service/AMC/Rent = bills. Qty Average = Revenue ÷ Qty. Avg Bill Value = Revenue ÷ Bills. Avg Invoice Value = Net revenue ÷ invoice count.
- Category/brand/model revenue = the bill's net revenue split across its item lines by line value, so category totals reconcile with the Product pillar (line sums ≠ bill subtotal today: 83,856 vs 89,496).
- Contribution % / Share % = row revenue ÷ total company revenue × 100.
- Direct cost = item cost snapshot (`invoice_items.cost`) + gift cost snapshot (`gift_logs.cost`). Gross Profit = covered revenue − direct cost. Lines with no cost are excluded from GP and from its base, and flagged ("Cost missing on N lines, ₹x revenue").
- Net Profit = Gross Profit − non-voided expenses in the period, **excluding category `purchase`** (stock bought is already counted as cost of goods when sold; counting both would double-subtract).
- GM % = GP ÷ covered revenue; NM % = NP ÷ covered revenue. Growth % = (cur − prev) ÷ prev × 100; margins compare in percentage points.
- Discount % = discount ÷ (net revenue + discount). Gift % and Return % are of net revenue.
- Outstanding = point in time (today), same figure as Accounts → Outstanding; overdue = outstanding with an open payment reminder past its date. Not period-filtered, so no change line.
- Costs, GP, NP, margins and the ranking are master only (same rule as Service Overview `can_see_costs`). Other roles see "—".

## Architecture
- DB (one migration, new functions only, nothing existing changed):
  - `report_sales_management(p_from date, p_to date) → jsonb`: totals, pillars[], categories[], products[] (for ranking), leakage{}, cost_coverage{}, can_see_costs. Built on `_report_invoice_base`, `_sales_return_lines`, `_sales_returns_summary`, `_report_org`, `_report_ist_start`.
  - `report_sales_category_drill(p_from, p_to, p_category uuid) → jsonb`: brand rows with nested model rows.
  - `report_sales_monthly_revenue(p_as_of date, p_months int) → jsonb`: per month net revenue this year and last year, running month to-date.
  - SECURITY DEFINER, org from session, `revoke` from anon/public; grant execute to authenticated only (anon default-privilege leak, see memory).
- App: `services/salesManagement.ts` (RPC + mapper), hooks in `useReports.ts`, `SalesManagementReportTab.tsx` replaces `SalesServiceReportTab` in `ReportsPage`; drill dialog component; chart per dataviz skill using the chart library already installed (check before adding any). en + ta i18n keys.
- Data flow: tab → current period query + compared period query (same RPC) → mapper → cards/tables. Chart query independent of compare selection.

## Impact map
- `ReportsPage.tsx` — tab swap/rename. Parallel worktree `customer-dashboard` also edits this file and i18n → expect a merge conflict, resolve on merge.
- `SalesServiceReportTab.tsx` — deleted. `report_sales_service` RPC + `useSalesServiceReport` **kept** (used by OwnerDashboard, SalesListPage, huddle).
- `KpiTileStrip` — unchanged; just no longer on this tab.
- i18n `en.json`/`ta.json` — new keys; `keysComplete.test.ts` must stay green.
- DB: read-only functions; no table, policy or existing-function change. Apply needs owner's exact "go apply" words.

## Edge cases and failure modes
- Empty period → zeros and "—", never NaN/∞; growth with prev 0 or no data → "No data last year".
- Cost missing (today: cost on 1/34 products, 1/170 spares, 9/11 gifts) → GP/GM marked incomplete with count; ranking shows only costed products, empty state otherwise.
- Returns larger than sales in a period → negative revenue shown as negative, margins "—" when base ≤ 0.
- Category with no products / product with no category → "Uncategorised" row.
- Test customers excluded (existing `is_test_customer`).
- RPC failure → per-section "Could not load" + Retry; compared query failure doesn't blank the current figures.
- Non-master → cost-derived numbers "—" ("Master only"); no cost values leave the DB for them.
- Large orgs → aggregation in SQL, no PostgREST 1000-row cap.

## Acceptance criteria
1. Tab is named Sales Management and is the default Reports tab; old service-operations blocks are gone.
2. Five headline cards with values and change lines for the selected compare period.
3. Pillar table: five pillars + Total; pillar revenues sum to Total Revenue (to the paisa); contributions sum to 100% (±0.1).
4. Service-bill spares appear in Service only, not Spare.
5. Category table lists every category in default order; category revenues sum to the Product pillar revenue; clicking a row shows brand → model breakdown that sums to the category.
6. All revenue figures exclude GST.
7. GP/GM exclude uncosted lines and show the missing-cost note; NP excludes `purchase` expenses; NM shown at company level only.
8. Leakage cards: discount %, gift cost (actual cost), returns, outstanding = Accounts → Outstanding total.
9. YoY table + 6-month chart; running month compares to-date; no-history shows "No sales recorded last year".
10. Non-master sees no cost, GP, NP, margin or ranking values.
11. en + ta complete; tsc clean; vitest full suite green; SQL rehearsal assertions all pass.

## Build notes (2026-12-09)
- Cost ₹0 counts as missing (live ₹8,500 ROs carry cost 0 → would read as 100% margin). Owner can overrule.
- Company GP/NP: AMC and Rent bills count with zero direct cost (their costs are in expenses); their pillar GM stays "—".
- Outstanding card is master only (same as Accounts → Outstanding, which is master only).
- Compared value and growth share one column (table fits at laptop width).
- Comparison/drill labels use the to-date end (1–9 Dec, not 1–31 Dec) for a running period.
- `MiniTile`/`Section` moved to `ReportTiles.tsx` (shared with Service Overview).

## Layout fix (2026-12-09, owner: "UI is very congested")
- Money in whole rupees (`formatRupees`, Indian grouping) — paise removed everywhere on this tab, drill dialog and chart.
- Headline/leakage: larger stat cards (2 per row phone, 3 laptop, 5 wide) instead of 6-per-row mini tiles; change line is short ("▲ 25% (₹27,84,000)") — the compared range is shown once under the filter.
- Pillar and category tables: **NM % column removed** (always "—"; changes the earlier "show — with a note" decision — company NM stays on the Net Profit card and YoY table). "Qty average" relabelled "Per unit".
- Per-table notes moved into one collapsed "How these numbers are calculated" section.
- Ranking hidden for non-masters (was an empty box).
- Round 2 (2026-12-11, owner: "margins missing, KPIs lack space") — checked in the REAL app (login + live data), not a mock:
  - Root cause of "no margins": Reports `Card` pads only top/bottom (sides come from `CardContent`), tabs sat flush to the border. `ReportsPage` Card now `px-(--card-spacing)` — fixes every report tab.
  - Grids use container queries (`@container`), not window breakpoints — the sidebar leaves ~1000px at 1366. Summary: 1 col → 2 (revenue across) → 3 sales cards over 2 wider profit cards. Leakage 1 → 2 → 4. YoY table and chart stacked (side by side only ≥ 80rem).
  - Compared period with no sales: one note under the filter, per-row growth column and card change lines hidden (was ~50 "No data").
  - Chart drawn at measured pixel width (text no longer shrinks to ~6px), round ticks (`niceTicks`), whole-rupee axis (`formatRupeesShort`), every-other month label when narrow.
  - GP card states coverage: "Covers ₹X of ₹Y — cost price missing on N bill(s)". Live: 0 of 33 active products have a cost price.
  - Report tab strip: fixed height let "Referral Bonus" spill out of the pill; now grows to two rows.
- Phone overflow fixed: chart's screen-reader `<table class=sr-only>` stretched the page to 514px → `sr-only` now on a wrapper div. `PeriodFilter` buttons scroll instead of being cut off in Tamil (shared, all report tabs).
- Chart: plain SVG (no chart library in repo); colours validated light + dark.
