# Feature 2 — Scorecard targets (scoring rules)

## Purpose
This feature turns raw monthly figures into the photo-4 points: Attendance /10, Productivity /20, Profitability /25, Service Quality /25, Customer Experience /10, Sales Contribution /10. The ChatGPT rules were lost, so every target is data the owner can edit, not code.

## Architecture
- Table `scorecard_metrics(id, org_id, key text, pillar text, points numeric(5,2) > 0, zero_at numeric, full_at numeric, is_active bool, updated_by, updated_at)`, unique(org_id, key).
  - `zero_at` gives 0 points and `full_at` gives full points. Values in between are linear and clamped.
  - If `full_at < zero_at`, lower is better (e.g. rework %).
- Seeded per org by `_seed_scorecard_metrics(org)`. It is called in the migration for existing orgs and by the existing org-seed path for new orgs.
- RPC `set_scorecard_metrics(p_rows jsonb)`:
  - Master only.
  - Saves all rows in one transaction.
  - Rejects the save unless the active points total exactly 100, each pillar keeps at least one active metric, and `zero_at ≠ full_at`.
- Grades are fixed in code: A+ ≥ 90, A ≥ 80, B ≥ 70, C ≥ 60, D < 60. The owner can change these later on request.
- UI: Settings → Masters → new "Scorecard targets" tab. It has one row per metric (points, zero-at, full-at, active), a live total that must read 100, and Save.

## Default metrics (proposed, all editable)
| Pillar | Metric (key) | Points | 0 pts at | Full at |
|---|---|---|---|---|
| Attendance 10 | attendance_pct | 6 | 80 | 100 |
| | late_days | 4 | 6 | 0 |
| Productivity 20 | completion_pct | 8 | 70 | 95 |
| | calls_per_day | 6 | 2 | 5 |
| | productive_hours_pct | 6 | 40 | 70 |
| Profitability 25 | net_margin_pct | 15 | 0 | 20 |
| | gross_margin_pct | 10 | 10 | 40 |
| Service Quality 25 | rework_pct | 12 | 10 | 2 |
| | first_time_fix_pct | 8 | 70 | 95 |
| | pending_pct | 5 | 25 | 5 |
| Customer Experience 10 | avg_rating | 7 | 3.5 | 4.8 |
| | review_count | 3 | 0 | 20 |
| Sales Contribution 10 | referral_revenue | 5 | 0 | 100000 |
| | lead_conversion_pct | 5 | 0 | 25 |

Score per metric = points × clamp((value − zero_at) / (full_at − zero_at), 0, 1).
- Metric with no data (denominator 0: no calls, no ratings, no leads) → excluded. Total = earned ÷ available × 100, and the card shows "scored on X of 100".
- Profitability with costs but no revenue → margin is treated as −100%, which scores 0 (not "no data").

## Impact map
- New table, seed function and RPC only; nothing existing reads them except feature 3.
- `MastersPage` tab list: adds one tab.
- Org-seed function: one call added. Check which function seeds a new org's masters (e.g. the one calling `seed_expense_categories`) before editing it.
- Audit trigger on `scorecard_metrics`.

## Edge cases
- The owner sets the total to 99 or 101 → save refused with "Points must total 100 (now 99)".
- A whole pillar deactivated → refused.
- `zero_at = full_at` → refused (it would divide by zero).
- Concurrent edits → last save wins; the rows are atomic per save.
- An org with no rows (seed missed) → the report seeds lazily? **No.** The report returns `config_missing` and the UI shows "Set up scorecard targets". Read paths make no hidden writes.

## Acceptance criteria
1. After migration every org has 14 rows totalling 100.
2. Saving a 99-point set is refused; nothing changes.
3. A non-master can't save (refused) and the Masters tab is not shown to them.
4. The scoring maths, unit-tested in TS (shared helper) and SQL:
   - value at zero_at gives 0, at full_at gives full, and midway gives half;
   - beyond either end, the value is clamped;
   - a lower-is-better metric works the same way in reverse;
   - a no-data metric is excluded and the rest rescaled.
5. Grade boundaries: 89.99 → A, 90 → A+, 59.99 → D.
