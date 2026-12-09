# PLAN — Sales & Service report: period + Compare With filter (2026-12-09)

Branch `feat/sales-report-compare` (from main 047423a), worktree `_local_only/worktrees/service-overview`. Previous plans (serial numbers etc.) are in git history.
Feature doc: `features/sales-report-compare-filter.md`.

## Goal and scope
- Reports → Sales & Service tab only: Day/Week/Month/Year/Custom period + Compare With (same period last year / previous period / custom). Each KPI tile shows ▲/▼ % vs the compared period and its value.
- Out of scope: other report tabs and dashboards, the KPI strip at the top of the tab, comparison in tables/CSV, any DB/RPC change.

## Project memory
- Reuses `PeriodFilter`/`PeriodValue` (shared by ~17 screens): additive only, defaults unchanged.
- No DB write needed, so the "go apply" rule is not touched.

## Build order (one feature, one commit)
1. Pure helpers (`periodToRange` day/week, `compareRange`, `percentChange`) + tests.
2. `PeriodFilter` `modes` prop + Day/Week pickers; `CompareWithFilter`.
3. Tab: second query, change lines on 8 tiles; en/ta.
4. Full suite + tsc, local preview check, docs, commit, merge on owner OK.
