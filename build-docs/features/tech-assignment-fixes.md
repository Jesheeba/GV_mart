# F5 Assignment correctness fixes (2026-12-02 QA audit, owner "fix all")

## Purpose
The audit items that make assignment wrong even when everyone is present.

## Items
1. **Capacity typo**: Aakash, V.A.Subash, P.Barathan (test technicians, see F6) have `daily_capacity_minutes = 5`. Min job = 15, so they are never eligible. The form accepted it.
   - DB: their capacity → 480 (in F6's data step), then `check (daily_capacity_minutes between 60 and 1440)`.
   - UI/zod: same range, hint "480 = 8 hours".
2. **Busy while on site**: `_tech_conflict_appt` uses only the booked slot. An appointment with an open visit (timer_start set, timer_end null) gets its range end extended to `greatest(ends_at, now() + 15 min)`. An overrunning technician, or one with an old job still open, is busy now. One-line change, all callers benefit.
3. **Future visits assigned months ahead**: warranty (create_sale) and rental (create_service_invoice) visits are assigned at creation (e.g. Karthik holds 4 visits in 2027). Fix in one place: `_auto_assign_ticket_internal` returns `notYetDue` (no alert) when the appointment date > today + `amc_assign_window_days`. The daily 06:30 job is generalised from AMC-only to every open unassigned scheduled appointment inside the window (`assign_due_visits`, AMC cron entry repointed). Existing far-future assignments (> window, not started) are un-assigned by the migration (data change, listed for GO APPLY).
4. **Today's list / Map show every open job**: `listTodaysJobs` filters `scheduled_at <= end of today IST or null`. Home gets an "Upcoming (n)" link to a read-only list. The Map route uses the same filtered list.
5. **Offline start doesn't mark the job in progress**: queue `appointment.status_in_progress` in the outbox instead of an online-only update.
6. **Pre-assigned priority bucket**: the home sort puts `next_day_priority` (carried over) right after overdue.

Not code (office action, listed in the hand-off): ranjan active but unused since 29 Oct → deactivate or keep. Today's stuck rows clear themselves once F4 runs (or the office reassigns them).

## Status / deviations (2026-12-02 build)
- APPLIED LIVE 2026-12-02 (migration renumbered to 20270130*). Post-apply tests in TESTING.md. App not deployed yet.
- Item 5 done with a DB trigger on service_visits insert instead of a new outbox kind: it covers online and offline-replayed starts with no outbox contract change. The online client update stays (harmless, immediate).
- Item 3: the daily run leaves deliveries alone (assign_due_deliveries keeps owning them) and handles non-AMC work only for future days, so the 06:30 run doesn't alert on today's/overdue jobs before anyone checks in.
- Data step: 9 rows (8 warranty + 1 rental), not 10. The 10th was today's AMC visit, inside the window.
- Extra fix: the offline jobs cache was never pruned, so completed jobs reappeared offline. It is now replaced on each online fetch.
- Customers get the normal "technician assigned" WhatsApp when the visit is re-bound about 7 days before. Un-assigning sends nothing (checked: the milestone triggers fire only on →assigned / →completed).

## Impact map
- `_tech_conflict_appt` (used by `_tech_busy_at` → all engine paths, `assign_ticket_technician` manual assign: manual assign onto an on-site tech now warns "busy", force still allowed).
- `_auto_assign_ticket_internal` (all callers: create_sale, sell AMC, rental, booking, reschedule trigger, crons). Copy the body from LIVE (md5 d14e7265…) per the MEMORY lesson.
- technicians constraint (TechniciansListPage/TechnicianDetailPage forms), technician.ts listTodaysJobs + counts, MapPage/JobRoutePage, outbox contract.
- Customer app: a far-future booking shows "technician will be assigned closer to the date" (the existing unassigned state).

## Edge cases
- Window setting null → default 7 (as the AMC code does).
- Booking moved from far future into the window by the office → the reschedule trigger (AMC) / daily job assigns.
- A tech's only job is far future → it disappears from Today, visible under Upcoming.

## Acceptance
1. Capacity < 60 rejected by form and DB. The three technicians are eligible after the fix.
2. A tech with an open visit is never auto-assigned a job starting before now+15 min.
3. A warranty visit 3 months out stays unassigned. Inside 7 days it is assigned by the daily job.
4. Today's list has no future-dated jobs. Upcoming shows them.
5. Offline start → appointment in_progress after sync.
