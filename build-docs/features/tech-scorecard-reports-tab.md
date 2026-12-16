# Feature 4 — Reports → "Technician Scorecard" tab

## Purpose
The master's monthly view: who is performing, why, and what each technician costs and earns the business.

## Architecture
- A new tab key `technicianScorecard` in `ReportsPage.tsx`, placed after `performance`. Reports is master-only (nav.ts).
- **Changed 2026-12-16 (owner):** no separate tab any more. The scorecard is shown inside the Technician (`performance`) tab, below the performance scoreboard, under a "Technician Scorecard" heading. Each part keeps its own date filter (any period on top, one month below).
- `src/services/technicianScorecard.ts`: `getTechnicianScorecard(month)` uses `callReport()`, with a zod-checked mapper (pattern of `serviceManagement.ts`). Scoring helpers (`pointsFor`, `gradeFor`) are shared with feature 5 and unit-tested.
- `src/app/admin/reports/TechnicianScorecardTab.tsx`:
  - Month picker (default: current month, to date).
  - **Ranked list:** rank, technician, score /100, grade chip, and 6 thin pillar bars. Click a row to select it.
  - **Score card** (photo 4): score ring, grade, "Monthly Performance Score", and 6 labelled bars with x / max.
  - **5 sections below**, matching the photos:
    1. Attendance & Work-time.
    2. Call Productivity (with Paid call average).
    3. Employee Cost (11 lines + total, a "payroll not computed" warning, and a link to Technician → Costs).
    4. Cost & Profitability (₹ and %).
    5. Tech Contribution (ratings, reviews, incentive, average cost, leads/converted/conversion, referral revenue split AMC / Service / Product).
  - Each metric that feeds a score shows its points, e.g. "Rework 3% · 10.5 / 12".
  - Notices: "scored on X of 100", "N spares without cost price", "N unassigned calls", "estimate" tags on travel and idle hours, and "config missing → set targets" with a link to Masters.
- Reuses existing pieces: the MiniTile and stat-card styles from the Service tab, and the `formatINR` / date helpers. There is no new chart library; the bars are plain divs with ARIA attributes.
- i18n: all keys go in en.json (and the other locale files that `keysComplete.test.ts` checks).

## Impact map
- `ReportsPage.tsx` tab list. It's a merge-conflict risk with other report branches, so rebase before merging.
- en.json and the other locales, plus `keysComplete.test.ts`.
- The existing Performance tab is unchanged.

## Edge cases
- Loading → skeleton. RPC error → "Could not load" with Retry. No technicians → empty state.
- `can_see_costs=false` → sections 3–4 are hidden and the money in 5 is hidden.
- A long name or 12+ technicians → the list scrolls, and it is readable on a 360 px mobile width.
- Accessibility: score ring and bars have text equivalents, the grade isn't conveyed by colour alone, and rows are keyboard-selectable.

## Acceptance criteria
1. With the fixture RPC response, every figure from the fixture appears in the right section.
2. The list is sorted by score descending; a technician with a null score is last, marked "no score".
3. Non-master fixture → no ₹ values rendered.
4. Grade chip text matches `gradeFor`, and the bars' widths match points / max.
5. vitest, tsc and build pass. A real-app check uses local vite with a master test login, the Playwright route fixture, and screenshots at desktop and mobile widths.

## As built (2026-12-15/16)
- Grade comes from the RPC (`_scorecard_grade`), not a client `gradeFor`: one rule, no drift. AC4 checks the chip shows the RPC grade.
- Shared `src/components/shared/ScoreCard.tsx` (ring, grade chip, pillar bars) is reused by feature 5.
- "Missing cost price" note sits on the selected technician's Spare cost tile (it is per technician), not in the page notices.
- Technician -> Costs link uses `/admin/technicians/:id?tab=costs` (TechnicianDetailPage opens the Costs tab for the master).
- `MiniTile` value row now wraps (value + % no longer clipped at 360 px); affects the Service tab tiles the same way.
