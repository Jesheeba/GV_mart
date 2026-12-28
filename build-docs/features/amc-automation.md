# AMC automation and escalation (feature 3)

## Purpose
Renewal and service work appears in My Tasks on its own, always has an owner, and reaches the Operations Head when it is unowned or late.

## Architecture
### Job
`amc_daily_tick()` by pg_cron at 00:10 IST (18:40 UTC), so the day's list is ready before anyone starts, and after the 23:30 technician end-of-day job. Uses the existing `cron_job_heartbeats` + stuck-job alert. Steps per organisation, each in its own error block:
1. **Carry over** unfinished calls: see below.
2. **Refresh contract statuses** (before, only when someone opened the AMC page).
3. **Renewal calls** due by this Sunday: on Monday that is the whole week; a missed Monday or a new sale is caught the next night. A call date on a non-working day moves to the next working day. AMCs that ended more than 30 days ago get no call.
4. **Service calls** (AMC and warranty): pending visits due by this Sunday or within "service call days", and late visits without a call. A pair is one call, titled "AMC + Warranty".
5. **Share again** calls whose person is missing, inactive, paused or a test account.
6. **Alerts**: one message per person with the number of new calls; the operations manager is told once when calls go to the master because no sales person can take them.
7. **Escalate** calls that are late by the set number of days.

Changed from the first design: the weekly batch and the daily catch-up are one rule ("whatever is due by Sunday"), so nothing depends on Monday's run. My Tasks shows a call on its due date, earlier ones under Upcoming.

### Idempotency and audit
- Unique indexes are the guarantee: one renewal task per contract; one service task per commitment (`ref_type = 'service_visit'`, `ref_id = commitment id`), any status.
- `amc_automation_runs`: one row per run with counts and errors; office can read it, nobody can change it. A lock per organisation makes two runs wait for each other.
- One bad record is reported in the run and does not stop the others.
- `run_amc_automation_now()` for master, safe to press repeatedly.

### Assignment
- Service calls and renewals: round robin over active sales persons (`sales_admin`) who are not paused (`profiles.receives_new_leads`, the existing pause switch).
  - Same idea as `_lead_rr_pick`: whoever got a call longest ago is next. Own table `amc_call_rotation`, so AMC calls do not change whose turn it is for leads. Same per-organisation lock.
  - One customer with several items due in the same week goes to one person, so the customer gets one call.
  - A task keeps its person through call-backs and carry-over. Reassigning by hand does not move the rotation.
  - Person paused or deactivated: their open AMC calls are shared out again on the next run.
  - Accounts with the test mark are left out (new mark on the profile, set at go-live; not set today).
  - No sales person available: the call goes to the master.
- Service, after approval: the technician chosen by the office; follows later reassignment.

### Daily carry-over (AMC and warranty tasks only)
- An open task whose date has passed moves to the next working day (Saturday -> Monday). If the job missed some days, it moves straight to today and counts the days missed.
- Kept: `original_due_date`; `agreed_due_date` (new column, last date a person set); `rolled_count`; one history line per move.
- Overdue is measured from `agreed_due_date`, never from the moved date. So a carried-over task stays red and still escalates. Other tasks keep today's rule: they do not move by themselves.
- Only the task moves. The visit's promised date does not, and no WhatsApp message is sent again.
- "No answer" and "call back" set a new agreed date; giving the call to someone else does not.
- Feature 4: a visit past its date asks for the reason and the next date.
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
| Service call, days before visit | 3 | 0-14 |
| Escalate after days overdue | 2 | 1-30 |

The WhatsApp days come with feature 6, the unpaid-renewal minutes with feature 7.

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
- A renewal task cannot be cancelled by hand; "Customer said no" closes it and it is not recreated.
- Sunday or non-working due date: visits already move to a working day; renewal calls move to the next working day, so they are not late from the start.
- Calls the master got while no sales person was available stay with the master; hand them over with "Give to".

## Acceptance criteria
- AC1: contract expiring in 7 days gets exactly one task, assigned by round robin.
- AC9: with 2 sales persons and 6 customers due, each gets 3; one paused person and test accounts get none; lead rotation is unchanged; with no sales person the master gets all 6.
- AC2: the run on Monday covers Monday to Sunday; a missed Monday is caught up on the next run.
- AC3: running it again, by the timer or by "Run now", creates no second call or message.
- AC4: calls that fall to the master because no sales person is available: the operations manager is told once.
- AC5: overdue by N days escalates once, even while the task is being carried over; a new agreed date that is missed escalates again.
- AC6: completing the job closes the task; a service task cannot be completed by hand.
- AC8: an unfinished task is on the next working day's list, still overdue, original date unchanged; two runs move it once.
- AC7: changing a setting changes the next run; bad values are refused by the server.
