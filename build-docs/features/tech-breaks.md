# F3 On break (and other technician blocks) (2026-12-02, owner)

## Purpose
A technician can mark himself "On break". While he's on break the engine gives him no new jobs. A job already assigned to him but not started waits; if the break runs too long, it goes to someone else.

## Owner decisions
- Hold the un-started job during the break. Past `settings.lunch_minutes_red_threshold` (45 now), release it to another checked-in technician and alert the office.
- Break kinds: `lunch`, `tea`, `fuel`, `parts_pickup`, `vehicle_issue`, `other` (note required).
- `vehicle_issue` releases his un-started jobs **immediately**: he can't travel.

## "Blocks" the engine must respect (found in the audit)
| Block | Today | After |
|---|---|---|
| Not checked in | handled | + morning release (F4) |
| Checked out | ignored: his un-started jobs stay with him | released on check-out (F4) |
| On break / lunch | lunch is recorded but the engine ignores it | not given jobs; long break → release |
| On site (open visit), overrunning | looks free once his slot time passes | busy while a visit is open (F5) |
| Yesterday's job still open | looks free | busy + end-of-day auto-pass (F4) |
| Capacity 5 min typo | never gets jobs | min 60 + data fix (F5) |
| Approved leave | handled for future days | unchanged |

## Architecture
### DB
- `technician_breaks` (id client uuid, org, technician, attendance, kind, note, started_at, ended_at, released_at). Unique: one open break per technician.
- RPCs (caller = own technician, checked in today): `technician_start_break(p_id, p_kind, p_note)` and `technician_end_break(p_id)`.
  - Start is refused while a visit is open ("finish or pass the current job first").
  - kind `lunch` also writes `attendance.lunch_start/lunch_end` (the admin attendance page + reports keep working; a second lunch is refused, as today).
  - End → `_auto_assign_next_ticket_to_technician`.
- `_tech_on_break(tech)` helper. Added to the eligibility checks in `_auto_assign_ticket_internal` (all 3 candidate queries), `_auto_assign_next_ticket_to_technician` (reason `service.assign.onBreak`) and `_next_ticket_available_for_technician`.
- Release (in F4's tick): open break older than the threshold (or vehicle_issue) and `released_at` null → his today/overdue, scheduled, no-open-visit jobs → unassign + `_auto_assign_ticket_internal`; set released_at; notify ops + him.
### App
- AttendancePage: the lunch card becomes "Break" (kind picker + Start/End, live minutes, red past the threshold). Outbox types `break.start` / `break.end`.
- Home header chip "On break 12 min" + End button. Check-out is allowed during a break: it ends the break (trigger) instead of being refused, so nobody gets stuck.
- Admin technicians list: "On break (tea, 12 min)" status.

## Status / deviations (2026-12-04 build)
- APPLIED LIVE 2026-12-04 (post-apply 35/35). App not deployed yet.
- The long-break release runs on its own 5-minute cron (`technician-long-break-release`) instead of waiting for F4's tick. F4 can call `release_long_breaks()` from its tick and drop this job.
- Start/end go straight to the server when online, so "finish or pass the current job first" shows at once. They are queued only when offline / on network failure (a queued refusal would otherwise sit as a stuck outbox job).
- A break left open from an earlier day never blocks today (`_tech_on_break` only counts today's).

## Impact map
- attendance (lunch columns written by RPC), assignment engine (3 functions), reports using lunch columns (unchanged), AttendancePage, TechnicianHomePage, TechniciansListPage, outbox contract, i18n.
- Existing `attendance.lunch` outbox job stays for already-queued items (backward compatible), new UI uses break RPCs.

## Edge cases
- Offline start/end → queued. The server uses the device time within the existing D3 rule (≤ 12 h back, not future).
- Forgets to end the break → released jobs after the threshold. At check-out / end of day the break auto-ends.
- Break started, then a job is released and he returns → normal pull gives him the next job.

## Acceptance
1. On break → `auto_assign` never picks him. `_auto_assign_next` returns onBreak.
2. Un-started job held < threshold. Past threshold → released to another present tech, ops notified, once only.
3. vehicle_issue → released at once.
4. Lunch break still shows on the admin attendance page.
5. Can't start a break with an open visit. Can't check out with a break open.
