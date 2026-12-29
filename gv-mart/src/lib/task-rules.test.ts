import { describe, expect, it } from "vitest"
import {
  awaitsVerificationBy,
  canCancelTask,
  canCompleteTask,
  canEditTaskPlan,
  canSendBackTask,
  canStartTask,
  canVerifyTask,
  compareTasksOverdueFirst,
  completeBlockReason,
  completedLateByMs,
  formatDurationShort,
  isCallResultTask,
  isTaskActive,
  isTaskOverdue,
  taskDueDay,
  taskDurations,
  taskLateFromDay,
  taskStage,
  taskTabCounts,
  tasksForTab,
  type TaskLike,
} from "./task-rules"

const task = (p: Partial<TaskLike> = {}): TaskLike => ({ status: "open", due_date: null, due_at: null, assignee_id: "u1", ref_type: null, ...p })
const tech = { id: "u1", role: "technician" }
const assigner = { id: "a1", role: "sales_admin" }
const other = { id: "x9", role: "sales_admin" }
const ops = { id: "o1", role: "operation_admin" }
const HOUR = 3_600_000

describe("stage (owner's labels)", () => {
  it("Open / Assigned / In Progress / Completed / Verified / Cancelled", () => {
    expect(taskStage(task({ assignee_id: null }))).toBe("open")
    expect(taskStage(task())).toBe("assigned")
    expect(taskStage(task({ started_at: "2026-12-01T04:00:00Z" }))).toBe("in_progress")
    expect(taskStage(task({ status: "done", started_at: "x" }))).toBe("completed")
    expect(taskStage(task({ status: "done", verified_at: "x" }))).toBe("verified")
    expect(taskStage(task({ status: "cancelled", started_at: "x" }))).toBe("cancelled")
  })
  it("Pending = active: not completed, not cancelled", () => {
    expect(isTaskActive(task())).toBe(true)
    expect(isTaskActive(task({ started_at: "x" }))).toBe(true)
    expect(isTaskActive(task({ status: "done" }))).toBe(false)
    expect(isTaskActive(task({ status: "cancelled" }))).toBe(false)
  })
})

describe("overdue (AC7)", () => {
  it("date-only deadline: overdue from the next IST day; finished or cancelled never overdue", () => {
    expect(isTaskOverdue(task({ due_date: "2026-10-14" }), "2026-10-15")).toBe(true)
    expect(isTaskOverdue(task({ due_date: "2026-10-15" }), "2026-10-15")).toBe(false)
    expect(isTaskOverdue(task({ due_date: "2026-10-14", status: "done" }), "2026-10-15")).toBe(false)
    expect(isTaskOverdue(task({ due_date: "2026-10-14", status: "cancelled" }), "2026-10-15")).toBe(false)
    expect(isTaskOverdue(task(), "2026-10-15")).toBe(false)
  })
  it("timed deadline ('pay EB by 2 PM'): overdue the minute it passes, In Progress tasks included", () => {
    const due = "2026-12-02T08:30:00Z" // 2 PM IST
    const before = new Date("2026-12-02T08:29:00Z").getTime()
    const after = new Date("2026-12-02T08:31:00Z").getTime()
    expect(isTaskOverdue(task({ due_at: due }), "2026-12-02", before)).toBe(false)
    expect(isTaskOverdue(task({ due_at: due }), "2026-12-02", after)).toBe(true)
    expect(isTaskOverdue(task({ due_at: due, started_at: "x" }), "2026-12-02", after)).toBe(true)
  })
  it("uses the IST day of due_at for the due day", () => {
    // 2026-10-14T19:00Z is 2026-10-15 00:30 IST
    expect(taskDueDay(task({ due_at: "2026-10-14T19:00:00Z" }))).toBe("2026-10-15")
  })
  it("completed on time vs late by N", () => {
    const due = "2026-12-02T08:30:00Z"
    expect(completedLateByMs(task({ status: "done", due_at: due, completed_at: "2026-12-02T08:00:00Z" }))).toBe(0)
    expect(completedLateByMs(task({ status: "done", due_at: due, completed_at: "2026-12-02T11:30:00Z" }))).toBe(3 * HOUR)
    // date-only: on time until the end of that IST day
    expect(completedLateByMs(task({ status: "done", due_date: "2026-12-02", completed_at: "2026-12-02T18:00:00Z" }))).toBe(0)
    expect(completedLateByMs(task({ status: "done", due_date: "2026-12-02", completed_at: "2026-12-02T19:30:00Z" }))).toBeGreaterThan(0)
    expect(completedLateByMs(task({ status: "done", completed_at: "2026-12-02T08:00:00Z" }))).toBeNull()
    expect(completedLateByMs(task({ due_at: due }))).toBeNull()
  })
  it("sorts overdue first (oldest first), then upcoming, undated, finished and cancelled last", () => {
    const today = "2026-10-15"
    const now = new Date("2026-10-15T06:00:00Z").getTime()
    const list = [
      task({ due_date: "2026-10-20" }),
      task({ status: "done", due_date: "2026-10-01" }),
      task({}),
      task({ due_date: "2026-10-10" }),
      task({ status: "cancelled", due_date: "2026-10-02" }),
      task({ due_date: "2026-10-13" }),
    ]
    const sorted = [...list].sort((a, b) => compareTasksOverdueFirst(a, b, today, now))
    expect(sorted.slice(0, 4).map((t) => t.due_date ?? "none")).toEqual(["2026-10-10", "2026-10-13", "2026-10-20", "none"])
    expect(sorted.slice(4).every((t) => !isTaskActive(t))).toBe(true)
  })
})

describe("Start and Complete (AC1, AC2)", () => {
  it("only the assignee starts, once, while active", () => {
    expect(canStartTask(task(), tech)).toBe(true)
    expect(canStartTask(task(), assigner)).toBe(false)
    expect(canStartTask(task({ started_at: "x" }), tech)).toBe(false)
    expect(canStartTask(task({ status: "cancelled" }), tech)).toBe(false)
    expect(canStartTask(task(), null)).toBe(false)
  })
  it("Complete needs Start first, and only the assignee; master and operations do not finish for someone else", () => {
    const started = { assignee_id: "u1", ref_type: null, started_at: "x" }
    expect(canCompleteTask(started, tech)).toBe(true)
    expect(completeBlockReason({ ...started, started_at: null }, tech)).toBe("not_started")
    expect(canCompleteTask(started, { id: "u2", role: "master" })).toBe(false)
    expect(canCompleteTask(started, { id: "u2", role: "operation_admin" })).toBe(false)
    expect(canCompleteTask({ assignee_id: null, ref_type: null }, ops)).toBe(true)
    expect(canCompleteTask({ assignee_id: null, ref_type: null }, other)).toBe(false)
    expect(canCompleteTask(started, null)).toBe(false)
  })
  it("says why a task cannot be finished", () => {
    expect(completeBlockReason({ assignee_id: "u1", ref_type: null, started_at: "x" }, { id: "u2", role: "master" })).toBe("not_assignee")
    expect(completeBlockReason({ assignee_id: null, ref_type: null }, other)).toBe("unassigned")
    expect(completeBlockReason({ assignee_id: "u1", ref_type: "purchase_order", started_at: "x" }, { id: "u1", role: "operation_admin" })).toBe("po_needs_master")
    expect(completeBlockReason({ assignee_id: "u1", ref_type: "purchase_order", started_at: "x" }, { id: "u1", role: "master" })).toBeNull()
  })
})

describe("Verify, Send back, Cancel, plan lock (AC3-AC5)", () => {
  const done = task({ status: "done", assigned_by: "a1", verification_required: true, started_at: "s", completed_at: "c" })
  it("only the assigner verifies a completed task that needs it; never the assignee", () => {
    expect(canVerifyTask(done, assigner)).toBe(true)
    expect(canVerifyTask(done, tech)).toBe(false)
    expect(canVerifyTask(done, ops)).toBe(false)
    expect(canVerifyTask({ ...done, verified_at: "v" }, assigner)).toBe(false)
    expect(canVerifyTask({ ...done, verification_required: false }, assigner)).toBe(false)
    expect(canVerifyTask({ ...done, status: "open" }, assigner)).toBe(false)
  })
  it("To verify lists the assigner's completed, unverified tasks only", () => {
    expect(awaitsVerificationBy(done, "a1")).toBe(true)
    expect(awaitsVerificationBy(done, "u1")).toBe(false)
    expect(awaitsVerificationBy({ ...done, verified_at: "v" }, "a1")).toBe(false)
    expect(awaitsVerificationBy({ ...done, verification_required: false }, "a1")).toBe(false)
  })
  it("audit AC7: operations verify (and see To verify) only when the assigner's profile is inactive", () => {
    const orphan = { ...done, assigner: { is_active: false } }
    expect(canVerifyTask(orphan, ops)).toBe(true)
    expect(canVerifyTask(orphan, { id: "m1", role: "master" })).toBe(true)
    expect(canVerifyTask(orphan, tech)).toBe(false) // the assignee never verifies their own work
    expect(canVerifyTask(orphan, { id: "s9", role: "sales_admin" })).toBe(false)
    expect(canVerifyTask({ ...done, assigner: { is_active: true } }, ops)).toBe(false)
    expect(canVerifyTask({ ...done, assigner: null }, ops)).toBe(false) // unknown counts as active
    expect(awaitsVerificationBy(orphan, "o1", true)).toBe(true)
    expect(awaitsVerificationBy(orphan, "o1")).toBe(false)
    expect(awaitsVerificationBy({ ...orphan, assignee_id: "o1" }, "o1", true)).toBe(false)
    expect(taskTabCounts([orphan], "o1", true).verify).toBe(1)
    expect(tasksForTab([orphan], "verify", "o1", "2026-12-01", Date.now(), "all", true)).toHaveLength(1)
    expect(tasksForTab([orphan], "verify", "o1", "2026-12-01")).toHaveLength(0)
  })
  it("send back: assigner or operations; the assignee only while unverified", () => {
    expect(canSendBackTask(done, assigner)).toBe(true)
    expect(canSendBackTask(done, ops)).toBe(true)
    expect(canSendBackTask(done, tech)).toBe(true)
    expect(canSendBackTask({ ...done, verified_at: "v" }, tech)).toBe(false)
    expect(canSendBackTask(done, other)).toBe(false)
    expect(canSendBackTask(task(), assigner)).toBe(false)
  })
  it("cancel: assigner or operations, active tasks only; the assignee cannot", () => {
    const open = task({ assigned_by: "a1" })
    expect(canCancelTask(open, assigner)).toBe(true)
    expect(canCancelTask(open, ops)).toBe(true)
    expect(canCancelTask(open, tech)).toBe(false)
    expect(canCancelTask(done, assigner)).toBe(false)
    expect(canCancelTask({ ...open, status: "cancelled" }, ops)).toBe(false)
  })
  it("deadline/priority/proof: assigner or operations; a self-assigned task stays editable by its owner", () => {
    expect(canEditTaskPlan(task({ assigned_by: "a1" }), tech)).toBe(false)
    expect(canEditTaskPlan(task({ assigned_by: "a1" }), assigner)).toBe(true)
    expect(canEditTaskPlan(task({ assigned_by: "a1" }), ops)).toBe(true)
    expect(canEditTaskPlan(task({ assigned_by: "u1" }), tech)).toBe(true)
  })
})

describe("time tracking (AC9)", () => {
  it("waited, worked, verification lag", () => {
    const d = taskDurations(task({
      assigned_at: "2026-12-01T04:00:00Z", started_at: "2026-12-01T05:30:00Z",
      completed_at: "2026-12-01T08:30:00Z", verified_at: "2026-12-02T08:30:00Z",
    }))
    expect(d).toEqual({ waitMs: 1.5 * HOUR, workMs: 3 * HOUR, verifyLagMs: 24 * HOUR })
    expect(taskDurations(task({ assigned_at: "2026-12-01T04:00:00Z" }))).toEqual({ waitMs: null, workMs: null, verifyLagMs: null })
  })
  it("formats durations", () => {
    expect(formatDurationShort(30_000)).toBe("0m")
    expect(formatDurationShort(45 * 60_000)).toBe("45m")
    expect(formatDurationShort(3 * HOUR + 20 * 60_000)).toBe("3h 20m")
    expect(formatDurationShort(2 * HOUR)).toBe("2h")
    expect(formatDurationShort(52 * HOUR)).toBe("2d 4h")
  })
})

describe("tabs: completed and cancelled leave the working list (AC8)", () => {
  const now = new Date("2026-12-01T06:00:00Z").getTime()
  const today = "2026-12-01"
  const list: TaskLike[] = [
    task({ due_date: "2026-12-05" }), // mine, active
    task({ assignee_id: "u2", due_date: "2026-11-20" }), // someone else's, overdue
    task({ status: "done", assigned_by: "a1", verification_required: true, completed_at: "2026-11-30T05:00:00Z", due_date: "2026-11-30" }), // on time, awaiting a1
    task({ status: "done", assigned_by: "a1", verification_required: true, verified_at: "v", completed_at: "2026-12-01T05:00:00Z", due_date: "2026-11-29" }), // late, verified
    task({ status: "cancelled", cancelled_at: "2026-11-28T00:00:00Z" }),
  ]
  it("Active holds only open work (overdue first); Mine only mine; finished and cancelled never appear there", () => {
    const active = tasksForTab(list, "active", "u1", today, now)
    expect(active.map((t) => t.due_date)).toEqual(["2026-11-20", "2026-12-05"])
    expect(tasksForTab(list, "mine", "u1", today, now)).toHaveLength(1)
  })
  it("To verify: the assigner's completed, unverified tasks", () => {
    expect(tasksForTab(list, "verify", "a1", today, now)).toHaveLength(1)
    expect(tasksForTab(list, "verify", "u1", today, now)).toHaveLength(0)
  })
  it("Completed splits into on time / late / awaiting / verified; newest first", () => {
    expect(tasksForTab(list, "completed", "u1", today, now).map((t) => t.completed_at)).toEqual(["2026-12-01T05:00:00Z", "2026-11-30T05:00:00Z"])
    expect(tasksForTab(list, "completed", "u1", today, now, "onTime")).toHaveLength(1)
    expect(tasksForTab(list, "completed", "u1", today, now, "late")).toHaveLength(1)
    expect(tasksForTab(list, "completed", "u1", today, now, "awaiting")).toHaveLength(1)
    expect(tasksForTab(list, "completed", "u1", today, now, "verified")).toHaveLength(1)
  })
  it("Cancelled tab and counts", () => {
    expect(tasksForTab(list, "cancelled", "u1", today, now)).toHaveLength(1)
    expect(taskTabCounts(list, "a1")).toEqual({ active: 2, mine: 0, verify: 1, completed: 2, cancelled: 1 })
  })
})

describe("a carried-over AMC call is late from its agreed date (amc-automation AC8)", () => {
  const NOW = new Date("2026-12-29T05:00:00Z").getTime()
  const moved = task({ ref_type: "amc_renewal", due_date: "2026-12-29", agreed_due_date: "2026-12-26" })
  it("stays overdue on the day it was moved to, counted from the agreed day", () => {
    expect(isTaskOverdue(moved, "2026-12-29", NOW)).toBe(true)
    expect(taskLateFromDay(moved)).toBe("2026-12-26")
    expect(completedLateByMs({ ...moved, status: "done", completed_at: "2026-12-27T18:30:00Z" })).toBeGreaterThan(23 * HOUR)
  })
  it("a new agreed date, and every other task, keep the normal rule", () => {
    expect(isTaskOverdue({ ...moved, agreed_due_date: "2026-12-29" }, "2026-12-29", NOW)).toBe(false)
    expect(isTaskOverdue(task({ due_date: "2026-12-29" }), "2026-12-29", NOW)).toBe(false)
    expect(isTaskOverdue(task({ due_date: "2026-12-28" }), "2026-12-29", NOW)).toBe(true)
    expect(taskLateFromDay(task({ due_date: "2026-12-28" }))).toBe("2026-12-28")
  })
  it("an agreed time later today is not late yet", () => {
    const at = task({ due_date: "2026-12-29", due_at: "2026-12-29T09:00:00Z", agreed_due_date: "2026-12-29" })
    expect(isTaskOverdue(at, "2026-12-29", NOW)).toBe(false)
    expect(isTaskOverdue(at, "2026-12-29", NOW + 5 * HOUR)).toBe(true)
  })
  it("a booked visit is started and finished on its job: the technician's task has no buttons of its own (amc-booking-gate)", () => {
    const booked = task({ ref_type: "service_visit" })
    expect(canStartTask(booked, tech)).toBe(false)
    expect(completeBlockReason(booked, tech)).toBe("closes_with_job")
    expect(completeBlockReason(booked, ops)).toBe("needs_result")
  })
  it("a service call is worked only through its result too", () => {
    expect(isCallResultTask({ ref_type: "service_visit" })).toBe(true)
    expect(isCallResultTask({ ref_type: "lead" })).toBe(false)
  })
})

describe("renewal calls close and move only through a call result (amc-renewal G1)", () => {
  const renewal = task({ ref_type: "amc_renewal", started_at: "2026-12-28T05:00:00Z", assigned_by: "u1" })
  it.each([["the assignee", { id: "u1", role: "sales_admin" }], ["operations", ops], ["the master", { id: "m1", role: "master" }]])("%s cannot finish, cancel, move or send one back by hand", (_n, actor) => {
    expect(completeBlockReason(renewal, actor)).toBe("needs_result")
    expect(canCancelTask(renewal, actor)).toBe(false)
    expect(canEditTaskPlan(renewal, actor)).toBe(false)
    expect(canSendBackTask({ ...renewal, status: "done" }, actor)).toBe(false)
  })
  it("the assignee can still press Start", () => {
    expect(canStartTask({ ...renewal, started_at: null }, { id: "u1", role: "sales_admin" })).toBe(true)
  })
})
