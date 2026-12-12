# PLAN — Reports → Service Management dashboard (2026-12-11)

Branch `feat/service-management-dashboard` (from main 662a206), worktree `_local_only/worktrees/service-mgmt`. Previous plans are in git history.
Feature doc: `features/service-management-dashboard.md`.

## Goal and scope
- Rebuild the Service Overview tab in the Sales Management style: period + Compare With filter, stat cards with change lines, a product-category table (Domestic RO and every other category) with brand → model drill, and a comparison table.
- Keep all 20 existing Service Overview KPIs and their definitions.
- Out of scope: other report tabs (owner: Service tab only), a 6-month service chart (Sales has one; can follow later), expense allocation per category (NM per category), cost-price data entry.

## Project memory
- Reuses the shipped Compare filter and Sales Management pieces; same "running period compares to-date" rule.
- DB: one new read-only function; applied only on the owner's words; rehearsal rolled back and ends in RAISE.
- Worktree-only; branch pushed, merged to main only on owner OK; DB applied before the app merge (else "Could not load").
- Visual check in the real app shell (local Vite + master test login), not a mock (lesson from Sales round 2).

Status 2026-12-12: owner approved ("build as per the service dashboard") — points 1 and 2 resolved as **keep the Service tab's current rules** (GST-inclusive revenue, cost visibility as today); point 3 count not run. Steps 1–4 done; migration waits for the owner's words to apply.

## Things I pushed back on (resolved above)
1. **Revenue basis differs between tabs.** Service Overview's revenue card is **GST-inclusive**; Sales Management is **ex-GST**. So today Service revenue ≠ the Service row on Sales Management. Recommend: switch the Service card to ex-GST so the two tabs agree (the category table must be ex-GST anyway to reconcile). This changes one existing KPI's number.
2. **Cost visibility is inconsistent.** On Service, Gross Profit and Spare Cost are visible to every role; on Sales, all cost/profit figures are master only. Recommend: master only on Service too. Keeping it as today is also fine — your call.
3. **Product data may be thin.** Calls are grouped by the product on the ticket. Older tickets may have no product, or a typed (unlisted) name. Those land in "Product not recorded" / "Unlisted product" rows (never dropped). If that row is large, the table is less useful until tickets carry a product. I can run one read-only count on the live DB to tell you how big it is — only if you say so.
4. **Pending and Overdue get no change line** — they are "as of now" states, so comparing with last year would almost always show a fake jump from 0.
5. **Table width:** 17 columns per category don't fit; one table with a Calls / Money / Types & speed switch instead of three tables.

## Build order (one feature; stops marked ⏸)
1. Migration `report_service_by_product` + SQL rehearsal on fixture data (rolled back, ends in RAISE). ⏸ owner words to apply.
2. Service + mapper + aggregation helpers + hook; vitest (sum-up, growth, no-data, reconciliation, unlisted/not-recorded rows).
3. Move `StatCard`/`Block`/`GrowthText` to `ReportTiles.tsx`; rebuild the Service tab (filters, cards, category table + view switch, drill dialog, comparison table, notes); en/ta.
4. tsc + full vitest + real-app check (Service and Sales tabs); docs; commit `feat(service-management): …`; push branch. ⏸ owner OK → apply, then merge.
