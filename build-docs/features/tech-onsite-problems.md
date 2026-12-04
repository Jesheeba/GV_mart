# F7 "Report a problem": every on-site / on-the-way problem has a path (2026-12-02, owner)

## Purpose
Owner: "handle all the types of problems technicians face on site or while doing jobs". Today a technician with a problem can only phone the office. Nothing is recorded, and the job either sits open or gets falsely completed.

## Problem catalogue (audit of the current app)
| # | Situation | Today | After |
|---|---|---|---|
| 1 | Running late to the next customer | nothing | **Running late**: office alert with ETA + one-tap call to the customer |
| 2 | Customer not home / no answer / locked | nothing | **Customer not available**: 2 logged call attempts + door/location photo → pass (F2, reason customer_unavailable). Office sees the proof |
| 3 | Wrong address / pin far away | arrival-block alert exists | unchanged |
| 4 | Vehicle breakdown | nothing | break `vehicle_issue` (F3), jobs released |
| 5 | Parts short / wrong part in van | nothing | pass `parts_short` (F2) + pick the parts → task to the office "arrange parts for <customer>" |
| 6 | Job bigger than estimated, needs more time today | red overrun popup only | **Need more time**: +15/30/60 min with reason. Extends the plan (F1), no red. Office alerted when the total extra exceeds 30 min |
| 7 | Needs a second technician / heavy lift | nothing | **Need help**: office task (urgent). Optional pass with reason `needs_helper` |
| 8 | Not repairable / replacement advised | enquiry + invoice exist | unchanged (enquiry → sales lead, visit charge on invoice) |
| 9 | Customer refuses / cancels on site | nothing (tech can't cancel) | **Customer cancelled**: reason + optional visit charge → visit closed (outcome `customer_cancelled`), job leaves his list, office task "confirm cancellation" (ops runs the existing cancel_service_ticket) |
| 10 | Unsafe site (wiring, dog, abuse) / personal emergency | nothing | **Emergency, leave now**: open visit auto-passed (reason `safety` / `emergency`), un-started jobs released, check-out, urgent alert to master. No overrun or late mark |
| 11 | Job details wrong (product/model/complaint) | nothing | **Wrong job details**: note + photo → office task to correct. He can continue |
| 12 | Customer can't pay in full now | not possible on site | part payment (F8) |
| 13 | Customer has no phone for the OTP | OTP optional | unchanged |
| 14 | No network / app closed | outbox + draft restore | pass/break/problems queued too |
| 15 | Customer asks for another product/service on site | nothing | **Extra job**: creates a request for the office. The office makes the ticket and can assign it to him for now |

## Architecture
### DB
- `technician_issue_reports` (id client uuid, org, technician, ticket, appointment, visit, kind, note, photo_url, call_attempts jsonb, extra_minutes, spare_ids uuid[], status open/resolved, resolved_by/at, created_at). Read: staff + own tech. Write: RPC only.
- `technician_report_issue(p_id, p_appointment_id, p_kind, p_note, p_photo_url, p_call_attempts, p_extra_minutes, p_spare_ids)`, SECURITY DEFINER, idempotent on id. Per kind:
  - creates a task (existing tasks system, `ref_type = 'technician_issue'`, ops assignee as in arrival-mismatch alerts) + notification. Urgent kinds go to master too.
  - `customer_unavailable` / `emergency` / `safety` / `needs_helper` (with pass): calls F2's `_pass_job_internal`.
  - `customer_cancelled`: closes the visit (outcome `customer_cancelled`); an optional visit charge raises a service invoice through the existing invoice path (≥ 0, normal discount rules), then `_auto_assign_next`.
  - `emergency`: also releases un-started jobs + check-out (F4 helpers).
  - `more_time`: stores extra minutes on the visit (`service_visits.extra_minutes`), read by F1's limit.
- `service_visits.outcome` gains `customer_cancelled`.
### App
- One **"Problem?"** button on JobDetailPage, MapPage and OnSiteVisitPage → a sheet listing only the kinds valid at that moment (e.g. "Customer cancelled" only after arrival; "Running late" only before). Each kind asks only what it needs. Queued via the outbox (`issue.report`).
- Admin: the task dialog shows the report (photo, calls, parts). TicketDetailPage timeline lists reports.

## Status / deviations (2026-12-04 build)
- APPLIED LIVE + merged to main 2026-12-04 (post-apply 23/23).
- Customer cancelled on site = the job is passed (same tech, next working day) with reason `customer_cancelled` + an urgent office task to cancel or rebook. An un-assigned job would have been picked up again by the dispatch tick.
- "Customer not available" proof is checked server-side against `call_logs` (the existing call button logs), not a count sent by the phone.
- Parts short: the parts are written in the note. There is no spare picker yet, to keep it small; the office task carries the note.
- Needs a helper: urgent task only. To leave the job as well, the technician also uses "Can't finish today".
- Visit charge on a cancelled-on-site job is not built; the office can bill it from the ticket if needed.

## Impact map
- F2 (pass internal), F3/F4 (release, check-out), F1 (extra minutes), tasks + notifications, service_visits (+outcome value, + extra_minutes), invoice path for the visit charge, reports (cancelled visits are not completed jobs), outbox, i18n en/ta, 3 technician screens, task dialog, ticket timeline.

## Edge cases
- Photo upload offline → stored in the outbox like other images.
- Same problem reported twice (retry) → idempotent.
- "Customer not available" needs ≥ 2 call attempts ≥ 2 min apart (from the call button's log), or a note explaining why not.
- Emergency while offline → local check-out + queued. The server applies it in order.
- Report on someone else's job → refused.

## Acceptance
1. Each of rows 1, 2, 5, 6, 7, 9, 10, 11, 15 creates the right record + task/alert, and does the job change described.
2. Kinds not valid at that step are hidden and rejected by the server.
3. Works offline and is idempotent.
4. Cancelled / passed visits are not counted as completed jobs.
