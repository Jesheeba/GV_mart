# task-assign-everyone (fix, 2026-12-01)

## Purpose
Owner: "everyone can assign tasks to everyone, and the task flow must work as intended." A technician's Assign Task picker listed only themself, and other people's names showed as "Unknown user".

## Root cause
- Picker, task-card names and huddle name maps read `profiles` directly from the client.
- profiles RLS: `profiles_select_own` + `profiles_select_staff` (is_staff() = master/operation_admin/sales_admin only). A technician can read only their own row.
- Task writes were already open: `tasks_insert_assign` allows any active technician; `_notify_task_assigned` is security definer. So only the read was broken.

## Architecture
- DB: `list_task_people()`, security definer, stable. Returns `id, full_name, role, task_color, is_active` for internal roles (master/operation_admin/sales_admin/technician) in `current_org_id()`. Callable only by an active staff user or an active technician, otherwise no rows. EXECUTE revoked from public/anon.
- A technician is "active" only if BOTH `technicians.is_active` (Technicians screen) and `profiles.is_active` (login) are on. `current_technician_id()` checks only the first. The rehearsal caught this (a login-deactivated technician still got the list), and the fix is in the migration.
- Rejected: widening profiles RLS for technicians. That would expose every profile column (phone, address, ...).
- Client:
  - `services/tasks.ts`: `listTaskPeople()` (RPC). `listAssignableProfiles()` = active people only. `fillTaskPeople()` fills null assignee/assigner embeds. `listOrgTasks` uses it and falls back to plain embeds if the RPC fails.
  - `hooks/useTasks.ts`: `useAssignableProfiles` (same key, active only), new `useTaskPeople` (all, for names).
  - Huddle (admin + technician): names from `useTaskPeople`. Linked-task assignee name falls back to that map (`listIssueTasks` now selects `assignee_id`).
  - TaskDetailDialog: a deactivated current assignee stays visible in the select instead of the select showing someone else.
  - useHr: HR changes also invalidate `["tasks","people"]`.

## Impact map
- Pickers using `useAssignableProfiles`: AssignTaskDialog, TaskDetailDialog, IssueDialog (huddle owner), CustomerOutstandingPage, AccountsOutstandingSettingsCard, StaffSalaryTab (reminder coverage). Behaviour change: deactivated people no longer offered (they can't log in to act on a task).
- Task lists (admin + technician TasksPage, TaskCalendar colours): names/colours now filled for technicians. Staff unchanged (embed already returned).
- No change to tasks RLS, triggers, notifications or the completion guard.
- Parallel stream `task-accountability` (worktree, uncommitted) also edits `listOrgTasks` and adds `verifier`/`canceller` embeds. Those will be null for technicians too and need the same fill. Expect a small merge conflict in `listOrgTasks`.

## Edge cases
- Customer / deactivated user / anon / other org: RPC returns nothing or isn't executable.
- Deactivated person: name still shown on old tasks and huddle issues, not pickable.
- RPC not yet deployed or erroring: task list still loads (names as before). The picker shows the error state (empty list), not stale data.
- Unknown id: stays null, so the card shows "Unknown user".

## Acceptance criteria
1. AC1: picker data comes from `list_task_people`, never a direct profiles read.
2. AC2: a technician's picker lists every active internal person of their org; deactivated people excluded.
3. AC3: task cards show real assignee/assigner names for technicians; existing embeds kept; deactivated names shown.
4. AC4: the task list still loads if the directory call fails.
5. AC5 (DB): technician/sales/master each see the org's internal people. Customers, deactivated users and other orgs see none. anon cannot execute. profiles RLS is not widened.
6. AC6 (DB flow): a technician assigns to the master and to another technician, both are notified, the assignee sees the task, and the assigner can still edit it.
