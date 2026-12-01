# PLAN — Batch 2026-11-30: Task accountability workflow

Branch `feat/task-accountability` (worktree `_local_only/worktrees/task-accountability`, base origin/main 5255d76). Feature doc: `features/task-accountability.md`.

## 1. Goal and scope
- Tasks get a real lifecycle: Open → Assigned → In Progress (Start button) → Completed → Verified by the assigner, or Cancelled (reason + who). No delete.
- Record and show the assigned, started, completed and verified times, the durations between them, and on-time vs late against the deadline.
- Optional proof upload, which the assigner can make mandatory per task.
- Completed and cancelled tasks move to their own tabs. Status and priority colors.
- Out of scope: complaints / service tickets (they already have their own assign → start → complete flow), WhatsApp notifications (in-app only), a per-person task performance report (proposed as a follow-up, T5).

## 2. Findings (verified in code, origin/main)
- The task system exists: assign/reassign, priority, deadline date+time, recurring, audit log, completion guard. This builds on it rather than duplicating it.
- Overdue and Pending can't be statuses: they overlap with real states (an In Progress task can be overdue). They are derived. See the status table in the feature doc.
- `done` is kept as the Completed value because 5+ DB functions depend on it.

## 3. Project memory respected / changed
- DB writes only on the owner's exact words. Migrations are tested in a rolled-back transaction (verified, not just claimed) and applied on "go apply".
- Changes the existing rule "ops may delete tasks", which becomes "nobody deletes; cancel only".
- Changes "complete from open" to "Start first" for signed-in users. System auto-close paths are unchanged.
- types/database.ts is hand-patched (no Docker).

## 4. Build order
1. **T1 DB**: enum values (migration A) → columns, guard, proofs table/bucket, delete revoke, log kinds, notifications, legacy backfill (migration B). Plus a SQL test file that ends in RAISE. Waits for "go apply".
2. **T2 Lifecycle UI**: Start / Complete / Verify / Send back / Cancel buttons, delete removed, admin + technician.
3. **T3 Lists**: Active / To verify / Completed / Cancelled tabs, colors, Overdue + On time/Late tags, My Day + reports filter fixes.
4. **T4 Proof + timeline**: upload on complete, "proof required" toggle on assign, detail timeline with durations.
5. **T5 (optional, after approval)**: per-person report: completed count, % on time, average start delay, average work time, verification lag.

## 5. Open decisions (owner)
Resolved 2026-11-30, see MEMORY.md "Task accountability": system + self tasks need no verification; reassigner is accountable; Start required; Send back included.
