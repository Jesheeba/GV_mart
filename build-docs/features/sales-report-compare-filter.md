# Sales & Service report: period + "Compare With" filter (2026-12-09)

## Purpose
Owner wants the Reports → Sales & Service tab to answer "how are we doing against before?", not only "what happened". Replace the Month/Year/Custom picker on that tab with Day / Week / Month / Year / Custom, plus Compare With: Same period – last year (default) / Previous period / Custom comparison. Owner choices 2026-12-09: this tab only; the change shows under each figure; week = Monday–Sunday.

## Architecture
- `services/reports.ts`:
  - `PeriodValue` gets `day` (`{ mode: "day"; date }`) and `week` (`{ mode: "week"; date }`, any date in the week).
  - `periodToRange` handles both (week → Mon..Sun around that date).
  - New pure `compareRange(period, compare, today)` → `DateRange`; `CompareValue = { kind: "lastYear" } | { kind: "previous" } | { kind: "custom"; range }`.
  - New pure `percentChange(cur, prev)` → `{ pct } | "new" | "same" | null`.
- `PeriodFilter.tsx` gets optional `modes` (default stays Month/Year/Custom, so the 16 other screens are unchanged), a Day date picker, and a Week date picker that shows "Mon 7 Dec – Sun 13 Dec".
- New `CompareWithFilter.tsx`: a radio group (3 options) plus from/to pickers when Custom is chosen, and a line naming the compared dates ("Compared with 1–9 Dec 2025").
- `SalesServiceReportTab.tsx`:
  - Calls the existing `useSalesServiceReport` twice, once for the current range and once for the compared range. No RPC or DB change.
  - The 8 KPI tiles each get one line: `▲ 13% vs 1–9 Dec 2025 (₹1,10,000)`, green when up, red when down.
  - Uses the existing `KpiCard` `delta` slot, extended with an optional compared-value text. The Total tile (`HighlightKpiCard`) gets the same line in its caption.

## Rules
- **Same period – last year:** every date shifted back 1 year. 29 Feb becomes 28 Feb. A week is compared by the same dates last year, not the same ISO week number.
- **Previous period:**
  - Day → the day before.
  - Week → the week before.
  - Month → the whole previous month.
  - Year → the previous year.
  - Custom → a range of the same length ending the day before it starts.
- **Period still running** (it includes today): the comparison is cut to the same point. Dec 1–9 2026 is compared with Dec 1–9 2025, not the full month, so a half-finished month never looks like a fall.
- **Change:**
  - Before 0 and now 0 → "No change".
  - Before 0 and now above 0 → "New" with no %.
  - Otherwise the %, rounded to a whole number. "Avg per call" uses the same rule.

## Impact map
| Touches | Risk |
|---|---|
| `PeriodValue` / `periodToRange` (used by about 17 screens) | New modes only add cases. Existing month/year/range results must stay byte-identical; covered by tests. |
| `PeriodFilter.tsx` (same callers) | `modes` defaults to the current 3. Other screens must not show Day/Week. |
| `KpiCard` `delta` (CustomerDetailPage, dashboards) | Optional new field only. Existing delta rendering unchanged. |
| `useSalesServiceReport` | Second call with a different range: separate cache key, no change to the hook. |
| `KpiTileStrip` on this tab | Stays single-period (other RPC). Out of scope; noted. |
| Revenue-by-type table, invoice ratio, technician table, CSV export | Unchanged: no comparison in v1. |

## Edge cases
- **Custom comparison:** empty, or "from" after "to" → inline error, and the change lines show "—" until it is fixed.
- **Future dates:** a future period returns 0s. A comparison range ending in the future is also cut to today.
- **Comparison request fails:** current figures still show; change lines show "—" with a retry link. One failing call never hides the other.
- **Loading:** the change line shows a small skeleton, not "0%".
- **Role limits:** both calls go through the same RPC, so a role that can't see a figure can't see it for the compared period either.
- **Export:** unchanged; still exports the current period's technician table.

## Acceptance criteria
1. The Sales & Service tab shows Day / Week / Month / Year / Custom. Every other screen still shows Month / Year / Custom.
2. Week picks Monday–Sunday around any chosen date, and the label shows both dates.
3. Compare With defaults to "Same period – last year". All 3 options work; Custom shows from/to pickers with validation.
4. Each of the 8 KPI tiles shows ▲/▼ %, the compared period and its value. Up is green, down is red; "New" and "No change" cases are handled.
5. A running period is compared to the same point last time (to-date).
6. Month/year/range results of `periodToRange` are unchanged (regression).
7. en + ta text for every new label.
8. If the comparison fails, the current figures still show.

## As built (2026-12-09)
- Owner approved the plan as written ("yes build and merge it to main").
- Helpers in `services/reports.ts`: `weekStartIso`, the `day`/`week` cases in `periodToRange`, `compareRange`, `percentChange`, `rangeLabel`.
- `PeriodFilter` takes an optional `modes`; the default is `DEFAULT_MODES` = month/year/range. Day/Week use a date picker. Week also shows "Mon–Sun · 7–13 Dec 2026".
- New files:
  - `CompareWithFilter.tsx`: native radios. Custom shows from/to pickers, a "choose dates" hint while either is blank, and an error when "from" is after "to".
  - `ChangeLine.tsx`: the change line under each card.
- **Deviation from design:** `KpiCard`'s `delta` slot was not extended. Its fixed "this month" caption and absolute % didn't fit. `ChangeLine` goes in the existing `subValue` slot instead.
  - `HighlightKpiCard.caption` widened from `string` to `ReactNode`. This is additive; existing string callers are unchanged.
- The comparison query is `useSalesServiceReport` with the compared range. It is off while a custom range is invalid.
- Checked in a local preview with sample data at desktop width: Month vs last year (to-date 1–9 Dec 2025), Week vs previous (30 Nov – 2 Dec), Custom pickers. Not checked on the live site or at phone width.
