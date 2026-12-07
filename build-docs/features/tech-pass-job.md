# F2 Pass job ("Can't finish today") (2026-12-02, owner)

## Purpose
A technician can't finish because parts are short, more work is needed, or the customer isn't available. Today the job stays "in progress" with its timer running overnight, and nobody is told. Example: Aakash, job dc7fdf74, open since 1 Dec 10:45.

## Owner decisions
- Reason is required: `parts_short`, `more_work`, `customer_unavailable`, `customer_asked_later`, `other`. A note is required for `other` and `parts_short` (which parts).
- No approval needed. The office gets an alert with the reason.
- The job stays with the **same technician**, moves to the **next working day**, and goes to the top of his list (`next_day_priority`). The office can still change the date or technician.
- His next job is assigned automatically right after the pass.

## Architecture
### DB (one migration)
- `appointment_passes` (id = client uuid for idempotency, org, appointment, ticket, technician, visit null, reason, note, from_date, to_date, auto boolean, created_at). RLS: staff + own technician read. Writes via RPC only.
- `service_visits.outcome text null check in ('passed')`. A passed visit is closed work, not a completed job.
- RPC `technician_pass_job(p_pass_id, p_appointment_id, p_reason, p_note)` SECURITY DEFINER:
  - caller = the appointment's technician. Appointment scheduled/in_progress. Ticket not completed/cancelled.
  - refuses if the invoice exists (ticket completed).
  - closes the open visit: timer_end = now, outcome 'passed', actual_duration_minutes.
  - new date = `_visit_working_day(org, today + 1)`, scheduled_at = `_visit_start_ts`. Sets `next_day_priority = true`, `rescheduled_from_date = old date`, status scheduled. The technician is kept. If the new slot overlaps another of his jobs, the passed job still goes first; the conflict check is skipped for it (the one-open-untimed index doesn't apply because the time is set).
  - logs the pass row and notifies operation_admin + master (reason, note, pass count). On the 3rd pass of the same ticket the title says "passed 3 times, please review".
  - then `_auto_assign_next_ticket_to_technician`.
  - Idempotent: the same p_pass_id returns the stored result.
- Internal `_pass_job_internal(..., p_auto)` is shared with F4's end-of-day auto-pass.
- Reports: the performance "jobs done / on time" query excludes `outcome = 'passed'` visits (their time still counts as worked time).
### App
- "Can't finish today" button on OnSiteVisitPage (hidden once the invoice is queued) and on JobDetailPage (no visit open, e.g. the customer called).
- Sheet: reason radio + note + confirm. Queued through the outbox (`appointment.pass`), so it works offline.
- Success: clears the local visit draft (spares are not deducted: stock moves only at invoice) and goes home. Home sorts `next_day_priority` jobs first with a "Carried over: reason" chip.
- Admin TicketDetailPage: pass history (who, when, reason, note).

## Status / deviations (2026-12-02 build)
- APPLIED LIVE 2026-12-02 (migration renumbered to 20270130*). Post-apply tests in TESTING.md. App not deployed yet.
- Technician reasons now: parts_short, more_work, customer_unavailable, customer_asked_later, other. The DB also accepts needs_helper / safety / emergency (F7's problem menu) and end_of_day (system-only, F4).
- Passing a job already dated tomorrow moves it to the working day after that date (never backwards).
- A ticket in the new `converted` status (service-to-sale, merged from main 2026-12-02) counts as closed and cannot be passed.
- Ticket status is deliberately left alone: going back to 'assigned' would re-send the customer the "technician assigned" WhatsApp.
- 2026-12-04 fix (20270130135000): the new slot is his first free slot that day, else the next working day. The technician no-overlap EXCLUDE constraint refused clashes before.
- SLA is not extended, so a carried-over job usually also shows as overdue. That is honest, and it sorts first.

## Impact map
- appointments (date/flags), service_visits (closing), notifications, `_auto_assign_next_ticket_to_technician` (called), reports performance function (one filter), offline outbox contract (+1 type), OnSiteVisitPage/JobDetailPage/TechnicianHomePage/TicketDetailPage, i18n en/ta.
- AMC/warranty `next_service_date` uses min open appointment date → follows the new date automatically.
- Customer WhatsApp milestone: nothing new sent. (Owner can ask for a "rescheduled" message later; no template exists.)

## Edge cases
- Pass while offline → queued; the server applies it in order before the later start of the next job.
- Double tap / retry → idempotent on pass id.
- Job is a rework → same rules; rework ownership is unchanged.
- Next working day is a holiday or leave for him → `_visit_working_day` skips holidays. If he's on approved leave that day, F4's morning release hands it on.
- Another technician's job → refused. Completed/cancelled → refused.

## Acceptance
1. Pass with parts_short + note → visit closed (outcome passed), appointment next working day 09:15, same tech, priority flag, ops notified, next job assigned.
2. Offline pass syncs once. Retry gives the same result.
3. Not the owner / completed ticket / missing note for other → refused with a clear message.
4. Passed visit not counted as a completed job in the performance report.
