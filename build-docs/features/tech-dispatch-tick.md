# F4 Dispatch tick: morning release, check-out release, end-of-day carry-over (2026-12-02, owner "fix all")

## Purpose
Assignment today only happens on events (check-in, job completed, shift-end "continue"). A missed event, an absent technician or a long break leaves jobs stuck. Live 2 Dec: Karthik's 09:15 AMC visit held by an absent technician; the 09:30 delivery run failed with "0 checked in". This was the unbuilt spec Phase 6/7.

## Architecture (DB)
- `technician_dispatch_tick()` every 10 min (pg_cron, heartbeat `technician_dispatch`, deadman alert like AMC). Each part in its own exception block so one failure doesn't stop the rest:
  1. **Morning release** (once now ≥ late_cutoff + very_late_threshold): today/overdue appointments, status scheduled, no open visit, held by a technician with no check-in today (or approved leave) → unassign + `_auto_assign_ticket_internal`. Notify ops + the technician. Only once per appointment per day (`appointments.released_on date`).
  2. **Long break release**: F3.
  3. **Idle pull**: each present, not on break, not busy technician holding **zero** open jobs dated ≤ today → `_auto_assign_next_ticket_to_technician`. Keeps one-at-a-time (no hoarding), and replaces the missed-event cases (break end, failed trigger).
- **Check-out release**: trigger on attendance check-out → today's un-started jobs released the same way. Check-out with an open visit is refused in the UI ("pass or finish first"). The server auto-passes it instead of leaving it open.
- **End-of-day carry-over** (cron 23:30 IST): open visits from today → `_pass_job_internal(auto => true, reason 'end_of_day')` (F2): timer closed at now, job to next working day with the same tech and priority, ops alerted. Past-day open visits (e.g. Aakash's) are handled on first run. Their real duration is unknown, so `actual_duration_minutes` is capped at plan length and flagged `auto` in the pass log.
- `reset_stale_shift_end_prompts` is called from the 23:30 job (today it isn't scheduled in pg_cron; its heartbeat last ran 1 Dec).

## Status / deviations (2026-12-04 build)
- APPLIED LIVE 2026-12-04 (post-apply 16/16). The first tick at 12:40 IST was ok.
- The tick runs every 5 min (not 10) because it also took over F3's long-break release.
- The morning release needs no `released_on` column: once released, an absent tech holds no today job, and the engine never gives today's work to someone not checked in, so re-runs are no-ops.
- "Very late point" = late_cutoff + very_late_threshold (live: 09:20 + 120 = 11:20). Approved leave or an inactive tech releases at once.
- Check-out is never blocked. An open visit is auto-passed instead (same as end of day).

## Impact map
- appointments (+ `released_on`), attendance trigger, engine functions (called), notifications, cron.job (+2), cron_job_heartbeats, F2 internal pass.
- Delivery 09:30 and AMC 06:30 crons stay. Their failures for today's jobs are now picked up by the tick instead of waiting forever.

## Edge cases
- No technician present → nothing assigned, one "needs manual assignment" alert per ticket (existing dedupe).
- A technician checks in after the release → the job may come back through the normal pull (distance order). Acceptable.
- Ticks overlapping → `for update skip locked` in the engine + advisory lock on the tick.
- Test org / test customers: the engine already runs for them. The tick sends no WhatsApp itself.

## Acceptance
1. Absent tech's 09:15 job released after cutoff to a present tech, once. Absent tech + ops notified.
2. Present idle tech with 0 jobs gets one within 10 min. A tech already holding a today job gets none.
3. Check-out → un-started today jobs released.
4. 23:30 → open visit auto-passed. Next working day, same tech, priority, ops alerted.
5. Tick survives a failing part (others still run, heartbeat records the error).
