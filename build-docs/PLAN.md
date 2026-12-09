# PLAN — Reports → Sales Management dashboard (2026-12-09)

Branch `feat/sales-dashboard` (from main 5d9f70e), worktree `_local_only/worktrees/sales-dashboard`. Previous plans are in git history.
Feature doc: `features/sales-management-dashboard.md`.

## Goal and scope
- Combine the owner's KPI dashboard, revenue-pillar table and sales docx into one "Sales Management" tab, replacing "Sales & Service".
- In scope: headline KPIs, pillar table, category table with brand/model drill, high/low margin ranking, leakage cards, YoY table + chart.
- Out of scope: service operations (Service Overview), expense-allocation per pillar/category, entering past-year history, cost-price data entry (owner fills masters), new product categories.

## Project memory
- Keeps the shipped period + Compare With filter (sales-report-compare decisions).
- DB: new read-only functions only; apply waits for the owner's exact "go apply" (no-DB-write rule). Rehearsal must end in RAISE.
- Worktree-only policy; branch pushed, merged to main only on owner OK; DB applied before app merge (else "Could not load").

## Things I'm pushing back on (owner to confirm or overrule)
- **Average Invoice Value "% chip"** (KPI html shows 1%): an average as a % of total revenue means nothing (it's just 1 ÷ invoice count). Dropped.
- **8 separate count/value cards** in the KPI html (and "Total Outstanding" appears twice): merged into 4 leakage cards showing ₹, %, and count together, matching docx §07.
- **Category list mismatch**: docx lists 10 categories; masters have 8. Missing: Under Sink RO, Alkaline RO, 20-inch Jumbo Filter. "Softener" vs "Water Softener"; "UV / Non-RO Filter" isn't in the docx. Dashboard shows the master's categories; add/rename them in masters (no code change).
- **Cost prices**: only 1 of 34 products and 1 of 170 spares have a cost price, so GP/GM will mostly say "cost missing" until those are entered.
- **`purchase` expenses** are left out of Net Profit, because the cost of goods sold already counts stock when it's sold.

## Build order (one feature; stops marked ⏸)
1. Migration: 3 report functions + SQL rehearsal on fixture data (rolled back, ends in RAISE). ⏸ owner "go apply".
2. Service + mappers + hooks; vitest for mappers/growth/no-data rules.
3. Tab UI: cards, pillar table, category table + drill dialog, ranking, leakage, YoY table + chart; en/ta.
4. tsc + full vitest + local preview check; docs; commit `feat(sales-management): …`; push branch. ⏸ owner OK → apply then merge.
