# Audit item 5: task accountability gaps (Medium)

## Purpose
From the review of the last 20 changes: an assignee who reassigned their task became its assigner (2026-11-30 rule) and could then cancel it or have a colleague verify it; tasks of an inactive assigner waited forever (no Verify button); proof-required Complete was dead in My Day; a completed task's deadline could be moved ("late" → "on time"); a verified task could be rewritten; creating a task in My Day left other views stale.

## Architecture
- Migration `20270125130000` (guard body from LIVE = 20270120100100):
  - D1: `assigned_by` changes on reassign only when the reassigner is NOT the current assignee.
  - Completed task: due_date/due_at locked (send back first). Verified task: title/description locked.
  - New `hand_off_task(task, assignee)` SECURITY DEFINER: needed because after a hand-off the old assignee can't see the row (RLS select), so Postgres rejects their plain UPDATE. Checks: caller is the assignee, task open/rolled, new person in the `list_task_people` active pool, not self. Log keeps the real actor (auth.uid()).
- App: `updateTask({handOffTo})` saves edits then calls the RPC (dialog uses it for assignee who is neither assigner nor ops). `canVerifyTask`/`awaitsVerificationBy`/To-verify tab: ops when the assigner's profile `is_active === false` (embedded now). My Day passes `onOpen` so Complete opens the detail for proof. `useCreateTask` invalidates all `["tasks"]`.

## Impact map
- guard_task_transitions (every task write), task_logs (reassigned rows), TaskDetailDialog, TasksPage (counts/tabs), MyDayTab, tasks service, task-rules, technician Tasks page (shares TasksPage).
- Deploy order: migration before the frontend (the app calls hand_off_task).

## Edge cases
- Self task handed on: assigner stays me (I delegated it). Ops or assigner who is also the assignee: plain update, assigner unchanged.
- Hand-off to self / inactive / customer / other org → refused. Old assignee loses sight of the task after hand-off (intended by D1).
- Unknown assigner (directory row without is_active) treated as active in the UI; DB allows ops if profile missing.

## Acceptance criteria
- AC1 assignee hand-off keeps the original assigner; only the assignee may hand off; refusals for self/inactive; logged with real actor.
- AC2 old assignee cannot cancel afterwards. AC3 only the original assigner verifies. AC4 ops reassign still makes ops accountable.
- AC5 completed task deadline locked; send back with new deadline allowed. AC6 verified task title locked.
- AC7 ops see To verify + Verify for inactive assigners only. AC8 proof-required Complete in My Day opens detail. AC9 new task refreshes all task views.
