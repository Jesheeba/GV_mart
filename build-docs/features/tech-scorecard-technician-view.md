# Feature 5 — Technician's own scorecard (app Profile)

## Purpose
The Profile "KPI score" card has been a placeholder ("A composite KPI score isn't computed yet"). This feature fills it with the technician's own score, grade and 6 pillar bars, so they can see where they lose points. It shows no money.

## Architecture
- RPC `technician_my_scorecard(p_month date)`. It is SECURITY DEFINER, resolves the caller's own `technicians` row from `auth.uid()` and refuses if there isn't one.
  - It returns only score, grade, `points_available`, the 6 pillar points/max, and non-money metric values: attendance %, late days, completion %, calls/day, productive %, rework %, first-time-fix %, pending %, average rating, reviews, leads/converted/conversion %.
  - It shares scoring with the report via an internal `_technician_scorecard_rows(org, month, tech_filter)`. Both RPCs call it, so the two can't disagree.
  - Money (profit margins, revenue, costs) is never returned; only the Profitability pillar points are.
- `ProfilePage.tsx`: replaces the placeholder card. It has a month toggle (this month / last month), a score ring, a grade, and 6 bars, and tapping a pillar shows its metric lines with "how to improve" text, e.g. "Rework 6% — full marks at 2%".
- Service `getMyScorecard(month)` in `src/services/technician.ts`.

## Impact map
- `ProfilePage.tsx` and the `technician.profile.kpiNote` i18n key, which is replaced.
- The internal row function is refactored out of feature 3's RPC. A test checks that both RPCs return the same points for the same technician and month.
- Technician dark mode is scoped to /technician (memory: UI council), so the card needs both themes.

## Edge cases
- A caller who isn't a technician → refused, and the card is hidden.
- A test technician → still sees their own card, so it can be tested in the app.
- Config missing → "Scorecard not set up yet".
- No data at all early in the month → "Not enough data yet".
- Offline → the existing Profile error and retry pattern.

## Acceptance criteria
1. A technician calling with another technician's id is impossible: there is no parameter, and the RPC uses only their own row.
2. The response JSON contains no revenue, cost, profit or ₹ fields. A test asserts the exact key set.
3. Points equal the master report's points for the same technician and month.
4. The card renders in light and dark themes at 360 px, and the bars have text equivalents.
5. Non-technician staff calling the RPC get an error.

## As built (2026-12-16)
- Migration `20270217100300_technician_my_scorecard.sql`. Result is an allow-list: `{month, as_of, config_missing, scorecard: {score, grade, points_available, pillars, metrics}}`; net/gross margin and referral metrics carry key/pillar/points/earned only. Leads/converted counts are not returned (only the conversion metric).
- Technician row resolved from `auth.uid()` (no parameter); master and office staff are refused; a test or inactive technician gets their own card; a technician who joined after the month gets `scorecard: null` ("Not enough data yet").
- `getMyScorecard` lives in `src/services/technicianScorecard.ts` (with the report's schema), not `technician.ts`.
- `src/app/technician/MyScorecardCard.tsx`: This month / Previous month, shared `ScoreCard`, per pillar a native `<details>` list with value, points and "Full marks at ..." when points are missing. Replaces the `technician.profile.kpiNote` placeholder (key removed).
