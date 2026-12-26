# AMC automation and escalation (feature 3)

## Purpose
Renewal and service work appears in My Tasks on its own, always has an owner, and reaches the Operations Head when it is unowned or late.

## Architecture
### Job
`amc_daily_tick()` by pg_cron at 07:05 IST (01:35 UTC), after the existing 06:30 visit assignment. Uses the existing `cron_job_heartbeats` + stuck-job alert. Steps per organisation, each in its own error block:
1. **Refresh contract statuses** (today this only happens when someone opens the AMC page).
2. **Weekly batch**, on Monday or the first run after a missed Monday: create this week's tasks
   - renewal: contracts whose expiry - 7 days falls Monday to Sunday; due = that day
   - service: pending visits with `current_due_date` Monday to Sunday; due = that date
3. **Daily catch-up**: same rules for contracts and visits that entered the window since Monday (new sales, reschedules) and for overdue visits with no task.
4. **Assign**: see below.
5. **Alert** the Operations Head about unassigned tasks; one unread alert per task.
6. **Escalate** tasks overdue by the set number of days.

Renewal rule 1 (7 days before) and rule 3 (every Monday) overlap. Resolved: Monday creates the week's tasks dated on their own day; daily only fills gaps. My Tasks shows a task on its due date, earlier ones under Upcoming.

### Idempotency and audit
- Unique indexes are the guarantee: one renewal task per contract; one service task per commitment (`ref_type = 'amc_service'`, `ref_id = commitment id`), any status.
- `amc_automation_runs (org_id, kind, period_key, started_at, finished_at, counts jsonb, error)`, unique `(org_id, kind, period_key)`; period = `2026-W52` or the date. Advisory lock per org stops two runs at once.
- `run_amc_automation_now()` for master, safe to press repeatedly.

### Assignment
- Renewal: Settings "AMC renewals handled by" -> if empty, the staff member who sold the AMC (active, not a technician) -> else unassigned + alert.
- Service: the technician on the visit; follows later reassignment. No technician yet -> unassigned + alert.

### Service task and job stay one piece of work
- The service task is a mirror of the job: "Open job" button, no Start/Complete of its own.
- Job completed -> task done. Visit rescheduled -> task due date moves, original kept. Visit or contract cancelled -> task cancelled with that reason. Completed job reopened -> task reopened.

### Overdue and escalation
- Overdue = open and due date before today (existing rule, nothing auto-rolls).
- Escalation: overdue by N days (default 2) -> in-app alert to every active `operation_admin`; to master if there is none. `tasks.escalated_at` stops repeats; cleared when the due date moves.

### Settings (master, Masters > Settings > AMC)
| Setting | Default | Allowed |
|---|---|---|
| Renewal task, days before expiry | 7 | 1-60 |
| Renewal WhatsApp, days before expiry | 7, 3, 1 | up to 5 values, 0-60 |
| Service reminder, days before visit | 2 | 0-14 |
| Escalate after days overdue | 2 | 1-30 |
| AMC renewals handled by | empty | active office staff |

## Impact map
- `tasks`: two ref_types, a small guard trigger for them (the live `guard_task_transitions` is not re-issued). Task lists, My Day, calendar, proofs and logs read them as normal tasks.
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
- AC1: contract expiring in 7 days gets exactly one task, assigned per the rule.
- AC2: Monday batch covers Monday to Sunday; a missed Monday is caught up on the next run.
- AC3: running weekly + daily + manual together creates no duplicates.
- AC4: unassigned task alerts every active operation admin once.
- AC5: overdue by N days escalates once; moving the date and missing it again escalates again.
- AC6: completing the job closes the task; a service task cannot be completed by hand.
- AC7: changing a setting changes the next run; bad values are refused by the server.
