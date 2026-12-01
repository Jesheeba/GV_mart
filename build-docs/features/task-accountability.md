# Feature: Task accountability workflow

Source: owner's handwritten note + voice clips, 2026-11-30.

## Purpose
- An assigned task today is only open or done. Nobody sees when work started, how long it took, or whether it was finished on time, and nobody checks it.
- Goal: every task has an accountable partner (the person who assigned it) who must verify (tick) it. Start, completion, overdue and verification times are recorded and visible.
- Completed and cancelled tasks leave the working list. Tasks can't be deleted, only cancelled with a reason and the name of who cancelled.

## What exists already (origin/main 5255d76)
- `tasks`: `assignee_id`, `assigned_by`, `priority` (`very_urgent|urgent|normal`), `due_date` + `due_at` (deadline time), `ref_type/ref_id`, `is_recurring`.
- `task_status` enum is `open|done|rolled`. `rolled` is never written.
- `guard_task_completion` trigger: only the assignee can mark a task done (a PO task needs a master). Reopening a task is limited to the assignee or ops.
- `task_logs`: an append-only history (reassigned / status / due_moved / note), written by the DB.
- Delete is ops-only (`tasks_delete_ops`), with a Delete button in `TaskDetailDialog`.
- System tasks (`assigned_by` null): PO payment reminders, outstanding reminders, water follow-ups. These are closed by SECURITY DEFINER functions setting `done`.
- Recurring tasks: each cycle is a new row, so per-cycle timestamps work.
- `payment-proofs` bucket pattern: permanent, no delete policy. Proof storage reuses this pattern.

## Status model
The database stores only real states. Labels the owner listed that can be computed are derived from those states, never stored, so they can't go stale.

| Owner's label | How it is represented |
|---|---|
| Open | `status=open`, `assignee_id` null |
| Assigned | `status=open`, `assignee_id` set (not started) |
| In Progress | `status=open` + `started_at` set, by **Start**. Not an enum value: system closers filter `status='open'` and must still close started tasks |
| Completed | `status=done`, `completed_at` set |
| Verified | `status=done` + `verified_at/verified_by` set |
| Cancelled | `status=cancelled` (the only new enum value) + `status_reason` + `cancelled_by/at` |
| Overdue | derived: deadline passed and status open/in_progress; a red badge on any active task |
| Completed late / on time | derived: `completed_at` > deadline |
| Pending | derived: the Active list (Open + Assigned + In Progress), a filter, not a status |

`done` stays the "completed" value, so PO-paid, outstanding-sync and water follow-up code that depends on `done` keeps working.

## Architecture
**DB (A `20270120100000` adds `cancelled`; B `20270120100100` uses it, because Postgres can't use a new enum value in the transaction that adds it):**
- `tasks` new columns: `assigned_at`, `started_at`, `completed_at`, `verification_required`, `verified_at/by`, `cancelled_at/by`, `status_reason` (the cancel or send-back reason), `proof_required`.
- Proofs: `task-proofs/<org>/<task>/<file>` storage bucket only (no table; `storage.objects` already records the owner and time). Only the assignee of an open task can upload. Permanent: no update or delete policy.
- The client asks to Start by setting `started_at` and to Verify by setting `verified_at`. The trigger replaces all stamps with its own values.
- `guard_task_completion` becomes `guard_task_transitions` (BEFORE trigger, which also stamps times):
  - open→in_progress (**Start**): assignee only. Stamps `started_at`.
  - in_progress→done (**Complete**): assignee only. Stamps `completed_at`. Needs ≥1 proof if `proof_required`. The PO-task master rule is kept.
  - open→done directly: blocked for signed-in users, so Start is required. System paths (definer/service role) stay exempt and can still auto-close.
  - **Verify**: only the assigner, only when done, never by the assignee. Stamps `verified_at/by`.
  - **Send back**: assigner/ops (or the assignee while unverified), done→open with a reason. `started_at` is kept, so the task goes back to In Progress.
  - **Cancel**: assigner or ops, from any non-final state, reason required (non-blank). Final.
  - Reassign: the reassigner becomes `assigned_by`. The task resets to Assigned. A completed task can't be reassigned.
  - Deadline/priority/proof rule on a delegated task: assigner or ops only (owner 2026-12-01).
  - Insert with an assignee stamps `assigned_at`.
- Drop `tasks_delete_ops` policy and revoke DELETE from authenticated. Org purge still cascades.
- `task_logs.kind` gains `started|verified`. Cancel and send back are `status` entries with the reason in the note.
- Notifications (in-app, existing table): assigner on Complete ("verify this"); assignee on Cancel and Send back.

**Frontend (`src/app/admin/tasks/*`, `src/app/technician/TasksPage.tsx`, `services/tasks.ts`, `hooks/useTasks.ts`):**
- Tabs: **Active** (overdue first) · **To verify** (my assigned tasks awaiting a tick, with a count badge) · **Completed** (filter: on time / late / verified / awaiting) · **Cancelled**. My Day and Calendar stay.
- Buttons: assignee gets Start, then Complete (with proof upload). Assigner gets Verify ✓ and Send back. Assigner/ops get Cancel (reason dialog). The Delete button is removed.
- Colors: status chip (grey Open, amber Assigned, blue In Progress, green Completed, green + tick Verified, muted Cancelled). Priority shows as a left border (red very urgent, orange urgent). Red **Overdue** badge. Completed rows get an "On time" or "Late by 3h" tag.
- Detail timeline: Assigned → Started (waited X) → Completed (worked Y) → Verified by Z (after W).

## Impact map
| Touches | Risk |
|---|---|
| `guard_task_completion` trigger | Replaced. The PO master rule and system exemptions must carry over. |
| `_po_task_completed_marks_paid` / `vendor_flow_fixes` | Keys on `done`, so unchanged. The system path stays exempt from the Start rule. |
| `sync_outstanding_tasks`, `water_solution_followup`, `mark_po_paid` | Filter `status='open'`, so they never touch cancelled tasks and still close started ones. No change needed. |
| `advance_recurring_tasks` | Spawns a new row per cycle (stamped `assigned_at`). Cancelling one instance doesn't stop the series. The cancel dialog offers "stop repeating" (sets `is_recurring=false` in the same update). |
| `task_logs` trigger + kind check | New kinds. The check constraint changes. |
| `services/workspace.ts:52,65` (`neq done`) | Would show cancelled tasks in My Day. Change to an active-status filter. |
| `TasksPage` (admin + technician) `!== "done"` | Same. Replaced by the tabs. |
| `services/reports.ts:1051` (`eq open`) | Would miss in_progress tasks. Must use the active set. |
| `huddle.ts` / `task_minute_totals` | Verify they treat in_progress/cancelled correctly. |
| `accountsFollowup.ts` (`task_status`) | Check the label mapping. |
| `types/database.ts` | Hand-patch the enum + columns (no Docker). |
| i18n (en/ta JSON) | New keys. `keysComplete.test.ts` guard. |
| RLS `tasks_update_assign` | Unchanged. The trigger enforces the per-transition rules. |

## Edge cases / failure modes
- Self-assigned (assigner = assignee) and system tasks (no assigner): no verification (owner 2026-11-30).
- Assigner deactivated or left: ops can verify in their place.
- System tasks (no assigner): see the open question.
- Concurrent Verify and Cancel: the BEFORE trigger checks the current row state, so the second one errors with a clear message.
- Complete without Start (old app versions or offline): the DB rejects it with a message telling the user to press Start.
- Proof upload fails mid-complete: the upload must succeed before the status changes, otherwise the task stays In Progress.
- Deadline with only a date (no time): overdue counts from the end of that day (IST).
- Blank or whitespace cancel reason: rejected by the DB.
- Legacy rows: `done` rows get `completed_at` = last status log time, else `updated_at`. They keep `verification_required=false` so they don't flood To verify. Open rows with an assignee get `assigned_at` = `created_at`.

## Acceptance criteria
1. Assignee sees Start on an Assigned task. Pressing it moves the task to In Progress and records the time.
2. Complete is only possible from In Progress, only by the assignee, and records the time. A proof-required task can't complete without an upload.
3. The assigner sees the task in To verify with a count. Verify records who and when. The assignee and others can't verify.
4. Send back returns the task to In Progress with a logged reason, and the assignee is notified.
5. Cancel needs a reason and records who and when. The assignee can't cancel. Cancelled tasks are read-only.
6. No delete anywhere: no UI button, and an API delete is rejected by RLS.
7. A task past its deadline shows a red Overdue badge in Active. In Completed it shows On time or Late by N.
8. Completed and cancelled tasks never appear in Active or My Day.
9. The detail view shows assigned, started, completed and verified times plus the waited, worked and verification-lag durations.
10. PO-paid, outstanding-sync, water follow-up and recurring flows still pass their existing tests.
