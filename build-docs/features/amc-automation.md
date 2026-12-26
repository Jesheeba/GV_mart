# AMC automation and escalation (feature 3)

## Purpose
Renewal and service work appears in My Tasks on its own, always has an owner, and reaches the Operations Head when it is unowned or late.

## Architecture
### Job
`amc_daily_tick()` by pg_cron at 00:10 IST (18:40 UTC), so the day's list is ready before anyone starts, and after the 23:30 technician end-of-day job. Uses the existing `cron_job_heartbeats` + stuck-job alert. Steps per organisation, each in its own error block:
1. **Carry over** unfinished tasks: see below.
2. **Refresh contract statuses** (today this only happens when someone opens the AMC page).
3. **Weekly batch**, on Monday or the first run after a missed Monday: create this week's tasks
   - renewal: contracts whose expiry - 7 days falls Monday to Sunday; due = that day
   - service (AMC and warranty): pending visits with `current_due_date` Monday to Saturday, each on its own exact date. No levelling between days: the due date wins. A date on a Sunday or holiday is already moved to the next working day at sale.
4. **Daily catch-up**: same rules for contracts and visits that entered the window since Monday (new sales, reschedules), for overdue visits with no task, and for a visit next week whose WhatsApp message goes out this week (a Monday visit is messaged on Friday, so its task must exist by then).
5. **Assign**: see below.
6. **Alert** the Operations Head about unassigned tasks; one unread alert per task.
7. **Escalate** tasks overdue by the set number of days.

The first run records past dates it finds but creates tasks only for visits due from the go-live date and the visits the owner chose to restore.

Renewal rule 1 (7 days before) and rule 3 (every Monday) overlap. Resolved: Monday creates the week's tasks dated on their own day; daily only fills gaps. My Tasks shows a task on its due date, earlier ones under Upcoming.

### Idempotency and audit
- Unique indexes are the guarantee: one renewal task per contract; one service task per commitment (`ref_type = 'service_visit'`, `ref_id = commitment id`), any status.
- `amc_automation_runs (org_id, kind, period_key, started_at, finished_at, counts jsonb, error)`, unique `(org_id, kind, period_key)`; period = `2026-W52` or the date. Advisory lock per org stops two runs at once.
- `run_amc_automation_now()` for master, safe to press repeatedly.

### Assignment
- Service calls and renewals: round robin over active sales persons (`sales_admin`) who are not paused (`profiles.receives_new_leads`, the existing pause switch).
  - Same idea as `_lead_rr_pick`: whoever got a call longest ago is next. Own table `amc_call_rotation`, so AMC calls do not change whose turn it is for leads. Same per-organisation lock.
  - One customer with several items due in the same week goes to one person, so the customer gets one call.
  - A task keeps its person through call-backs and carry-over. Reassigning by hand does not move the rotation.
  - Person paused or deactivated: their open AMC calls are shared out again on the next run.
  - Test accounts are left out (a test mark on the profile; today only technicians and customers have one).
  - No real sales person available: the call goes to the operations manager (`operation_admin`); if there is none, unassigned + alert to master.
- Service, after approval: the technician chosen by the office; follows later reassignment.

### Daily carry-over (AMC and warranty tasks only)
- An open task whose date has passed moves to the next working day (Saturday -> Monday). If the job missed some days, it moves straight to today and counts the days missed.
- Kept: `original_due_date`; `agreed_due_date` (new column, last date a person set); `rolled_count`; one history line per move.
- Overdue is measured from `agreed_due_date`, never from the moved date. So a carried-over task stays red and still escalates. Other tasks keep today's rule: they do not move by themselves.
- Only the task moves. The visit's promised date does not, and no WhatsApp message is sent again.
- A visit past its date with no reason: the task asks for the pending reason and next date before anything else can be saved on it.
- Safe to repeat: after a move the date is no longer in the past, so a second run finds nothing.

### One task per visit, from call to job
- Before approval it is an office call task. Approval hands the same task to the technician; it is never a second task.
- After approval it mirrors the job: "Open job" button, no Start/Complete of its own.
- Job completed -> task done. Visit rescheduled -> task due date moves, original kept. Visit or contract cancelled -> task cancelled with that reason. Completed job reopened -> task reopened.

### Overdue and escalation
- Overdue = open and agreed date before today.
- Escalation: overdue by N days (default 2) -> in-app alert to every active `operation_admin`; to master if there is none. `tasks.escalated_at` stops repeats; cleared when a person agrees a new date, not by carry-over.

### Settings (master, Masters > Settings > AMC)
| Setting | Default | Allowed |
|---|---|---|
| Renewal task, days before expiry | 7 | 1-60 |
| Renewal WhatsApp, days before expiry | 7, 3, 1 | up to 5 values, 0-60 |
| Service message, days before visit | 3 | 0-14 |
| Escalate after days overdue | 2 | 1-30 |
| Renewal started but not paid, minutes until follow-up | 30 | 10-1440 |

## Impact map
- `isTaskOverdue` (`src/lib/task-rules.ts`), used by My Day, lists, calendar: reads `agreed_due_date` when present.
- `tasks`: one new column, two ref_types, a small guard trigger for them (the live `guard_task_transitions` is not re-issued). Task lists, My Day, calendar, proofs and logs read them as normal tasks.
- `_notify_task_assigned`: fires per task; the Monday batch sends one summary per person instead of many alerts.
- Technician app: AMC visits show in Jobs as now and in My Tasks. Installed Android builds list the task without the Open job button until the next update.
- `refresh_amc_statuses`: kept for the page; shares one internal function with the job.
- Customers flagged test: skipped, as in reports.

## Edge cases
- Job runs twice, or two at once: no second task, no second alert.
- Job down for days: next run catches up the week and overdue items.
- First run on live data: only current and future windows plus overdue visits; long-expired contracts get no renewal task.
- Ops cancels an AMC task by hand: not recreated.
- Sunday or non-working due date: visits already move to a working day; renewal tasks keep the date and simply show next day.

## Acceptance criteria
- AC1: contract expiring in 7 days gets exactly one task, assigned by round robin.
- AC9: with 2 sales persons and 6 customers due, each gets 3; one paused person and test accounts get none; lead rotation is unchanged; with no sales person the operations manager gets all 6.
- AC2: Monday batch covers Monday to Sunday; a missed Monday is caught up on the next run.
- AC3: running weekly + daily + manual together creates no duplicates.
- AC4: unassigned task alerts every active operation admin once.
- AC5: overdue by N days escalates once, even while the task is being carried over; a new agreed date that is missed escalates again.
- AC6: completing the job closes the task; a service task cannot be completed by hand.
- AC8: an unfinished task is on the next working day's list, still overdue, original date unchanged; two runs move it once.
- AC7: changing a setting changes the next run; bad values are refused by the server.
