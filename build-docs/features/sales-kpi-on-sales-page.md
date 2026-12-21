# Feature: Sales KPI cards move to Sales & Invoices (owner 2026-12-21)

Follows [sales-kpi-cards](sales-kpi-cards.md) (LIVE, main 42c31e8e). Branch `feat/sales-kpi-on-sales-page` off origin/main d82dd7c8.

## Purpose
The owner wants the 6 cards (target, GST switch, Collected, Outstanding) on the page they use every day, **Sales & Invoices**, not in Reports.

## Owner decisions (2026-12-21)
- Reports → Sales goes back to how it was before the cards (the 6-card row is removed; everything else unchanged).
- Sales & Invoices: the 6 month cards **replace** Today's Sales + Product/Spares/AMC "Today" cards. Each card also shows a "Today: ₹x" line. The Quotation → Sale card stays.
- Collected / Outstanding stay master only (same rule as before). No DB change.

## Design
- Cards follow the page's existing **Month** picker (`sales-kpi-month`, max = this month). Target line shows that month's target.
- Toolbar on the card row: With GST / Without GST switch + "Set monthly target" (master only); same dialog as before.
- "Today: ₹x" = the same figure for today (IST), on the same GST basis; one extra `report_sales_kpi` call for today. Collected/Outstanding today lines follow the master-only rule.
- No change lines (this page has no Compare With).
- Layout: 1 card per row on phone, 2 on tablet, 3 on desktop (3×2). Quotation → Sale became one line in the toolbar ("Quotation → Sale: 0% (0 of 1 decided)") so the grid stays 3×2. Toolbar: GST switch · Quotation → Sale · Month picker · Set monthly target.
- Removed from the page: the "▲ x% vs yesterday" chip and the "Technician service invoices (not in Spares)" note (service bills stay inside Total sales).

## Architecture / impact map
- `SalesKpiCards.tsx`: becomes reusable — props `range`, `period` (month), `compared` (null here), new optional `today` range for the Today lines. Moves nowhere; Sales page imports it.
- `SalesListPage.tsx`: drops `KindKpiCard`, today/yesterday/month `useSalesServiceReport` calls; keeps `thisMonthQ` for the page subtitle and table count. Quotation→Sale card kept.
- `SalesManagementReportTab.tsx`: remove the `<SalesKpiCards>` line + import (back to pre-42c31e8e).
- DB: none. `report_sales_kpi`, `set_sales_target`, `sales_targets` reused as they are.
- i18n: reuse `reports.salesMgmt.kpi.*`; add `today` ("Today: {{amount}}"). Old `sales.list.kpi.*` keys left in place (several were already unused before this change; removing them is cosmetic and some names overlap other screens).
- OwnerDashboard / Reports others: not touched.

## Edge cases
- Month picker on a past month: Today lines hidden (today isn't in that month).
- No target for the month: "No target set". Non-master: Collected/Outstanding "Master only", Today lines for them hidden.
- RPC failure: card row shows "Couldn't load · Retry"; invoice table below unaffected.

## Acceptance criteria
1. Reports → Sales shows no Sales KPIs row; the rest of the tab is unchanged.
2. Sales & Invoices shows the 6 cards for the picked month with the same numbers Reports showed (Dec 2026 incl: 68,684 / 58,090 / 2,312 / 2,832 / 61,604 / 7,080) and the Dec target ₹10,00,000 → 7%.
3. GST switch changes all 6 cards and their Today lines.
4. Today lines show only when the picked month is the current month.
5. Quotation → Sale card still shows conversion %.
6. Master sees "Set monthly target"; others don't, and see "Master only" on Collected/Outstanding.
7. tsc clean, vitest green, desktop + phone screenshots on the real app.

## Status (2026-12-21)
- MERGED main 957b5206 (2026-12-21) after merging main twice (doc conflicts only; TESTING.md line endings changed on main → took main's copy + this section). Merged tree: 2452 pass / 17 skipped, tsc clean. Production (gv-mart.vercel.app, master test login, writes blocked, none attempted): Sales & Invoices shows the 6 cards with live Dec figures + target 7%; Reports → Sales has 0 "Sales KPIs" sections. No DB change. Reports → Sales tab is byte-identical to before the cards (diff vs 5157d276 empty).
