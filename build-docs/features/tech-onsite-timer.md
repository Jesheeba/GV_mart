# F1 On-site timer: work left + time spent (2026-12-02, owner)

## Purpose
Owner bug: the header only counts up (e.g. "100:00"). Ticking a checklist item ("Fix ink", 10 min) never lowers anything, and the red overrun limit uses parts' times only.

## Root causes (OnSiteVisitPage.tsx)
- The header shows only elapsed `mm:ss` (line ~1030). No "work left" exists. Past 99 minutes it shows "100:00", which reads like a budget.
- The allowed limit (`computeAllowedDurationMinutes`) sums only `selectedSpares` that have a standard time. It skips untimed spares (although the checklist shows them as 10 min), the brand-sticker step (10 min) and steps added from templates. So the checklist total and the red limit disagree.
- A step's "completed late" start time = the previous step in list order, or the visit start when that one isn't done. Ticking out of order measures from the visit start, so a 10-min step done 40 min into the visit shows "30 min late".

## Owner decision
Big number = **work left** (sum of the expected minutes of not-done steps). Ticking a 10-min step: 100 → 90. A small line shows **time spent** (h:mm:ss) and a progress bar "of N min".

## Architecture (client only, no DB)
- New pure `src/lib/onsite-timer.ts`:
  - `planMinutes(steps)` = Σ expectedMinutes of all steps.
  - `workLeftMinutes(steps)` = Σ expectedMinutes of not-done steps.
  - `stepStartMs(steps, step, visitStartMs)` = latest `doneAt` among other done steps that is before now, else the visit start. Order-independent.
  - `formatElapsed(sec)` → `m:ss` under 1 h, `h:mm:ss` after.
- Allowed limit for red overrun = planMinutes when any spare/template step exists, else the ticket estimate (same fallback as today). + enquiry allowance as today. job-overrun.ts unchanged.
- Header: "Work left 90 min" (turns red when time spent > limit), "Time spent 1:02:14", bar.

## Impact map
- OnSiteVisitPage only. `computeTicketAllowedDuration` (home list / job detail / admin map) stays server-spares-based. Limitation: those screens get the full checklist sum only after the invoice. Recorded in MEMORY.
- `sop_step.complete` payload unchanged (overdueMinutes value is now correct).

## Edge cases
- No steps yet → work left = ticket estimate (or "—" if none).
- A step is removed → totals recompute. A done step is never removed (existing rule).
- Work left 0 but invoice not done → shows "0 min". The stepper already shows the billing steps left.
- Draft restore keeps doneAt → work left is correct after reload.

## Status
BUILT 2026-12-02 (see TESTING.md). Extra fix found while building: spare steps used per-unit time even at qty 2. Now time × qty.

## Acceptance
1. 2 spares × 10 + sticker 10 → plan 30. Tick one spare → work left 20.
2. Red overrun fires at plan + buffer, counting untimed spares (10) and template steps.
3. Ticking step 2 before step 1: step 2's lateness is measured from the visit start or the last tick, never double-counted.
4. Elapsed shows 1:40:00, not "100:00".
