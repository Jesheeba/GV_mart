// Task rules shared by every task screen. The database is the authority (guard_task_transitions, migration 20270120100100);
// these helpers only keep the screen from offering what the database will refuse, derive the shown stage
// (Open / Assigned / In Progress / Completed / Verified / Cancelled), overdue and on-time, and order the lists.

import { AMC_RENEWAL_TASK, AMC_SERVICE_TASK } from "./amcRenewal"
import { istDayEndIso } from "./ist"

export type TaskLike = {
  status: string
  due_date: string | null
  due_at: string | null
  /** AMC calls only: the date a person agreed. The nightly carry-over moves due_date, never this one, so lateness is measured from it. */
  agreed_due_date?: string | null
  assignee_id: string | null
  ref_type: string | null
  assigned_by?: string | null
  assigned_at?: string | null
  started_at?: string | null
  completed_at?: string | null
  verification_required?: boolean
  verified_at?: string | null
  cancelled_at?: string | null
  /** The assigner's profile as embedded by listOrgTasks; `is_active === false` lets operations verify in their place. */
  assigner?: { is_active?: boolean | null } | null
}

export type ActorLike = { id: string; role: string }

const isOps = (actor: ActorLike) => actor.role === "master" || actor.role === "operation_admin"
/** Same roles as public.is_ops_staff(). */
export const isOpsActor = (actor: ActorLike | null | undefined): boolean => !!actor && isOps(actor)

/** Mirrors guard_task_transitions: operations verify in place of an assigner whose profile is inactive (audit
 *  2026-12-01 — before, the screen offered Verify to the assigner only, so such tasks waited forever). Only an
 *  explicit `is_active === false` counts; an unknown assigner is treated as active. */
const assignerInactive = (task: TaskLike) => task.assigner?.is_active === false

export type TaskStage = "open" | "assigned" | "in_progress" | "completed" | "verified" | "cancelled"

/** What the owner sees. In Progress is status open + started_at (not a stored status, see the migration header). */
export function taskStage(task: TaskLike): TaskStage {
  if (task.status === "cancelled") return "cancelled"
  if (task.status === "done") return task.verified_at ? "verified" : "completed"
  if (task.started_at) return "in_progress"
  return task.assignee_id ? "assigned" : "open"
}

/** Not finished and not cancelled: the working ("Pending") list. */
export function isTaskActive(task: Pick<TaskLike, "status">): boolean {
  return task.status !== "done" && task.status !== "cancelled"
}

/** The calendar day (YYYY-MM-DD) a task is due, in IST, from due_at when it has one, else due_date. */
export function taskDueDay(task: Pick<TaskLike, "due_date" | "due_at">): string | null {
  if (task.due_at) {
    const d = new Date(task.due_at)
    if (!Number.isNaN(d.getTime())) {
      // IST = UTC+5:30, fixed offset, no DST
      const ist = new Date(d.getTime() + 330 * 60_000)
      return ist.toISOString().slice(0, 10)
    }
  }
  return task.due_date
}

/** The agreed day of a call that was carried over to a later day, else null. */
const missedAgreedDay = (task: Pick<TaskLike, "due_date" | "due_at" | "agreed_due_date">): string | null => {
  const due = taskDueDay(task)
  return task.agreed_due_date && due && task.agreed_due_date < due ? task.agreed_due_date : null
}

/** The day lateness counts from: the agreed day of a carried-over call, else the due day. */
export const taskLateFromDay = (task: Pick<TaskLike, "due_date" | "due_at" | "agreed_due_date">): string | null => missedAgreedDay(task) ?? taskDueDay(task)

/** The deadline instant: due_at, else the end of due_date (IST). Null when the task has no deadline. */
export function taskDeadlineMs(task: Pick<TaskLike, "due_date" | "due_at" | "agreed_due_date">): number | null {
  const missed = missedAgreedDay(task)
  if (missed) return new Date(istDayEndIso(missed)).getTime()
  if (task.due_at) {
    const ms = new Date(task.due_at).getTime()
    if (!Number.isNaN(ms)) return ms
  }
  return task.due_date ? new Date(istDayEndIso(task.due_date)).getTime() : null
}

/** Active and past its deadline: the exact time when due_at is set ("pay by 2 PM"), else the end of the due day (IST). */
export function isTaskOverdue(task: TaskLike, todayIst: string, nowMs: number = Date.now()): boolean {
  if (!isTaskActive(task)) return false
  const missed = missedAgreedDay(task)
  if (missed) return missed < todayIst
  if (task.due_at) {
    const ms = new Date(task.due_at).getTime()
    if (!Number.isNaN(ms)) return nowMs > ms
  }
  return task.due_date != null && task.due_date < todayIst
}

/** For a completed task with a deadline: how late it was finished (0 = on time). Null without a deadline or completion time. */
export function completedLateByMs(task: TaskLike): number | null {
  if (task.status !== "done" || !task.completed_at) return null
  const deadline = taskDeadlineMs(task)
  if (deadline == null) return null
  return Math.max(0, new Date(task.completed_at).getTime() - deadline)
}

/** Overdue first (oldest due day first), then the rest by due day, undated last; finished/cancelled tasks always last. */
export function compareTasksOverdueFirst(a: TaskLike, b: TaskLike, todayIst: string, nowMs: number = Date.now()): number {
  const rank = (t: TaskLike) => (!isTaskActive(t) ? 3 : isTaskOverdue(t, todayIst, nowMs) ? 0 : taskDueDay(t) ? 1 : 2)
  const ra = rank(a)
  const rb = rank(b)
  if (ra !== rb) return ra - rb
  const da = taskDeadlineMs(a) ?? Number.MAX_SAFE_INTEGER
  const db = taskDeadlineMs(b) ?? Number.MAX_SAFE_INTEGER
  return da - db
}

/** AMC calls (renewal and service visit) are closed and moved only by saving a call result (_trg_guard_amc_renewal_task). */
export const isCallResultTask = (task: Pick<TaskLike, "ref_type">): boolean => task.ref_type === AMC_RENEWAL_TASK || task.ref_type === AMC_SERVICE_TASK

export type CompleteBlockReason = "needs_result" | "closes_with_job" | "not_assignee" | "po_needs_master" | "unassigned" | "not_started"

/** Why the Complete control is disabled for this person (null when they may complete it), so the screen can explain instead of failing silently. */
export function completeBlockReason(
  task: Pick<TaskLike, "assignee_id" | "ref_type" | "started_at">,
  actor: ActorLike | null | undefined
): CompleteBlockReason | null {
  if (task.ref_type === AMC_SERVICE_TASK && actor?.role === "technician") return "closes_with_job"
  if (isCallResultTask(task)) return "needs_result"
  if (!actor) return "not_assignee"
  if (task.assignee_id) {
    if (task.assignee_id !== actor.id) return "not_assignee"
  } else if (!isOps(actor)) {
    return "unassigned"
  }
  if (task.ref_type === "purchase_order" && actor.role !== "master") return "po_needs_master"
  if (task.assignee_id && !task.started_at) return "not_started"
  return null
}

/** Mirrors guard_task_transitions: only the assignee completes, after Start (operations, when it has no assignee);
 *  a purchase-order task additionally needs a master. */
export function canCompleteTask(task: Pick<TaskLike, "assignee_id" | "ref_type" | "started_at">, actor: ActorLike | null | undefined): boolean {
  return completeBlockReason(task, actor) === null
}

/** Start: the assignee, on an active task not yet started. */
export function canStartTask(task: TaskLike, actor: ActorLike | null | undefined): boolean {
  // a booked visit is started on its job, not on the task
  if (task.ref_type === AMC_SERVICE_TASK && actor?.role === "technician") return false
  return !!actor && isTaskActive(task) && !task.started_at && task.assignee_id === actor.id
}

/** Verify: the assigner (never the assignee) on a completed task that needs it; operations when the assigner is inactive. */
export function canVerifyTask(task: TaskLike, actor: ActorLike | null | undefined): boolean {
  return (
    !!actor && task.status === "done" && !!task.verification_required && !task.verified_at &&
    task.assignee_id !== actor.id && (task.assigned_by === actor.id || (isOps(actor) && assignerInactive(task)))
  )
}

/** Waiting for this person's tick: what the To verify tab lists (operations also see tasks of inactive assigners). */
export function awaitsVerificationBy(task: TaskLike, actorId: string | null | undefined, actorIsOps = false): boolean {
  return (
    !!actorId && task.status === "done" && !!task.verification_required && !task.verified_at && task.assignee_id !== actorId &&
    (task.assigned_by === actorId || (actorIsOps && assignerInactive(task)))
  )
}

/** Send back (done -> In Progress, with a reason): the assigner or operations; the assignee while it is unverified. */
export function canSendBackTask(task: TaskLike, actor: ActorLike | null | undefined): boolean {
  if (!actor || task.status !== "done" || isCallResultTask(task)) return false
  return isOps(actor) || task.assigned_by === actor.id || (task.assignee_id === actor.id && !task.verified_at)
}

/** Cancel (with a reason): the assigner or operations, on an active task. */
export function canCancelTask(task: TaskLike, actor: ActorLike | null | undefined): boolean {
  return !!actor && isTaskActive(task) && !isCallResultTask(task) && (isOps(actor) || task.assigned_by === actor.id)
}

/** Deadline, priority and the proof rule: the assigner or operations (owner 2026-12-01). */
export function canEditTaskPlan(task: TaskLike, actor: ActorLike | null | undefined): boolean {
  return !!actor && !isCallResultTask(task) && (isOps(actor) || task.assigned_by === actor.id)
}

export type TaskDurations = { waitMs: number | null; workMs: number | null; verifyLagMs: number | null }

/** Assigned -> Started (waited), Started -> Completed (worked), Completed -> Verified (verification lag). */
export function taskDurations(task: TaskLike): TaskDurations {
  const span = (from?: string | null, to?: string | null) => (from && to ? Math.max(0, new Date(to).getTime() - new Date(from).getTime()) : null)
  return {
    waitMs: span(task.assigned_at, task.started_at),
    workMs: span(task.started_at, task.completed_at),
    verifyLagMs: span(task.completed_at, task.verified_at),
  }
}

/** "45m", "3h 20m", "2d 4h". Under a minute -> "0m". */
export function formatDurationShort(ms: number): string {
  const mins = Math.floor(ms / 60_000)
  const days = Math.floor(mins / 1440)
  const hours = Math.floor((mins % 1440) / 60)
  const rest = mins % 60
  if (days > 0) return hours > 0 ? `${days}d ${hours}h` : `${days}d`
  if (hours > 0) return rest > 0 ? `${hours}h ${rest}m` : `${hours}h`
  return `${rest}m`
}

// ── Lists: the working list holds only active work; completed and cancelled tasks sit in their own tabs (owner 2026-11-30) ──
export type TaskTab = "active" | "mine" | "verify" | "completed" | "cancelled"
export type CompletedFilter = "all" | "onTime" | "late" | "awaiting" | "verified"

const desc = (a?: string | null, b?: string | null) => (b ?? "").localeCompare(a ?? "")

/** Rows for a tab, already ordered: active work overdue-first, To verify oldest-waiting first, history newest first. */
export function tasksForTab<T extends TaskLike>(
  tasks: T[],
  tab: TaskTab,
  userId: string | null | undefined,
  todayIst: string,
  nowMs: number = Date.now(),
  completedFilter: CompletedFilter = "all",
  actorIsOps = false
): T[] {
  switch (tab) {
    case "active":
    case "mine":
      return tasks
        .filter((t) => isTaskActive(t) && (tab === "active" || t.assignee_id === userId))
        .sort((a, b) => compareTasksOverdueFirst(a, b, todayIst, nowMs))
    case "verify":
      return tasks.filter((t) => awaitsVerificationBy(t, userId, actorIsOps)).sort((a, b) => -desc(a.completed_at, b.completed_at))
    case "completed":
      return tasks
        .filter((t) => t.status === "done" && matchesCompletedFilter(t, completedFilter))
        .sort((a, b) => desc(a.completed_at, b.completed_at))
    case "cancelled":
      return tasks.filter((t) => t.status === "cancelled").sort((a, b) => desc(a.cancelled_at, b.cancelled_at))
  }
}

function matchesCompletedFilter(t: TaskLike, f: CompletedFilter): boolean {
  if (f === "all") return true
  if (f === "verified") return !!t.verified_at
  if (f === "awaiting") return !!t.verification_required && !t.verified_at
  const late = completedLateByMs(t)
  return f === "late" ? (late ?? 0) > 0 : late === 0
}

export function taskTabCounts(tasks: TaskLike[], userId: string | null | undefined, actorIsOps = false): Record<TaskTab, number> {
  const c: Record<TaskTab, number> = { active: 0, mine: 0, verify: 0, completed: 0, cancelled: 0 }
  for (const t of tasks) {
    if (isTaskActive(t)) {
      c.active++
      if (t.assignee_id === userId) c.mine++
    } else if (t.status === "done") c.completed++
    else c.cancelled++
    if (awaitsVerificationBy(t, userId, actorIsOps)) c.verify++
  }
  return c
}
