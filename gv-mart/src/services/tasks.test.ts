import { beforeEach, describe, expect, it, vi } from "vitest"

/**
 * tasks_update_assign (20261101100000) grants UPDATE to `assignee_id = auth.uid() or assigned_by = auth.uid()`.
 * updateTask() must never write assigned_by except on an actual reassignment — writing it on every save (even to
 * the same value) silently moves that update right from the task's original assigner to whoever last saved it.
 * This pins the exact payload sent to Postgres, since that's the only thing that can regress here; the RLS
 * consequence itself is covered end to end in supabase/tests/task_completion_rule.test.sql.
 */
const state: { calls: { method: string; args: unknown[] }[] } = { calls: [] }

function builder(): unknown {
  const handler: ProxyHandler<object> = {
    get(_t, prop: string) {
      if (prop === "then") {
        return (resolve: (v: unknown) => void) => resolve({ data: { id: "task-1" }, error: null })
      }
      return (...args: unknown[]) => {
        state.calls.push({ method: prop, args })
        return proxy
      }
    },
  }
  const proxy: unknown = new Proxy({}, handler)
  return proxy
}

vi.mock("@/lib/supabase", () => ({
  supabase: {
    from: () => builder(),
    rpc: async (...args: unknown[]) => {
      state.calls.push({ method: "rpc", args })
      return { data: null, error: null }
    },
  },
}))

import { runTaskAction, taskActionPatch, taskProofProblem, updateTask, type UpdateTaskInput } from "@/services/tasks"

const baseInput: UpdateTaskInput = {
  id: "task-1",
  title: "Title",
  description: null,
  assigneeId: "assignee-1",
  priority: "normal",
  dueDate: null,
  dueAt: null,
  isRecurring: false,
  proofRequired: false,
}
const updatePayload = () => state.calls.find((c) => c.method === "update")?.args[0] as Record<string, unknown>

beforeEach(() => {
  state.calls = []
})

describe("updateTask: assigned_by is written only on a real reassignment", () => {
  it("an unrelated edit (assignedBy omitted) does not touch assigned_by at all", async () => {
    await updateTask(baseInput)
    const payload = updatePayload()
    expect("assigned_by" in payload).toBe(false)
    expect(payload.title).toBe("Title")
  })

  it("a reassignment (assignedBy provided) writes assigned_by", async () => {
    await updateTask({ ...baseInput, assigneeId: "assignee-2", assignedBy: "assigner-1" })
    const payload = updatePayload()
    expect(payload.assigned_by).toBe("assigner-1")
    expect(payload.assignee_id).toBe("assignee-2")
  })
})

describe("updateTask: the assignee hands a task on (owner D1, audit 2026-12-01)", () => {
  it("AC1 edits are saved with the assignee unchanged, then hand_off_task moves it; assigned_by is never sent", async () => {
    await updateTask({ ...baseInput, assigneeId: "assignee-1", handOffTo: "assignee-2" })
    const payload = updatePayload()
    expect(payload.assignee_id).toBe("assignee-1")
    expect("assigned_by" in payload).toBe(false)
    const rpc = state.calls.find((c) => c.method === "rpc")
    expect(rpc?.args).toEqual(["hand_off_task", { p_task_id: "task-1", p_assignee_id: "assignee-2" }])
    expect(state.calls.findIndex((c) => c.method === "update")).toBeLessThan(state.calls.findIndex((c) => c.method === "rpc"))
  })
  it("no hand-off requested: hand_off_task is never called", async () => {
    await updateTask(baseInput)
    expect(state.calls.some((c) => c.method === "rpc")).toBe(false)
  })
})

describe("lifecycle actions (guard_task_transitions)", () => {
  const STAMPS = ["assigned_at", "completed_at", "verified_by", "cancelled_at", "cancelled_by", "verification_required", "assigned_by"]
  it("AC1 Start only asks for started_at; AC2 Complete only sets status done; AC3 Verify only asks for verified_at", () => {
    expect(Object.keys(taskActionPatch({ kind: "start" }))).toEqual(["started_at"])
    expect(taskActionPatch({ kind: "complete" })).toEqual({ status: "done" })
    expect(Object.keys(taskActionPatch({ kind: "verify" }))).toEqual(["verified_at"])
  })
  it("never sends a database-owned stamp or assigned_by", () => {
    for (const a of [{ kind: "start" }, { kind: "complete" }, { kind: "verify" }, { kind: "sendBack", reason: "r" }, { kind: "cancel", reason: "r", stopRepeating: true }] as const) {
      const keys = Object.keys(taskActionPatch(a))
      expect(keys.filter((k) => STAMPS.includes(k))).toEqual([])
    }
  })
  it("AC4/AC5 send back and cancel carry a trimmed reason; blank or too long is refused before the request", () => {
    expect(taskActionPatch({ kind: "sendBack", reason: "  photo missing " })).toEqual({ status: "open", status_reason: "photo missing" })
    expect(taskActionPatch({ kind: "cancel", reason: "paid already" })).toEqual({ status: "cancelled", status_reason: "paid already" })
    expect(taskActionPatch({ kind: "cancel", reason: "x", stopRepeating: true })).toEqual({ status: "cancelled", status_reason: "x", is_recurring: false })
    expect(() => taskActionPatch({ kind: "cancel", reason: "   " })).toThrow()
    expect(() => taskActionPatch({ kind: "sendBack", reason: "" })).toThrow()
    expect(() => taskActionPatch({ kind: "cancel", reason: "a".repeat(501) })).toThrow()
  })
  it("runTaskAction updates by id and never deletes (AC6)", async () => {
    await runTaskAction("task-1", { kind: "complete" })
    expect(state.calls.find((c) => c.method === "eq")?.args).toEqual(["id", "task-1"])
    expect(state.calls.some((c) => c.method === "delete")).toBe(false)
  })
  it("proof files: photos or PDF up to 10 MB", () => {
    expect(taskProofProblem({ type: "image/jpeg", size: 1000 })).toBeNull()
    expect(taskProofProblem({ type: "application/pdf", size: 10 * 1024 * 1024 })).toBeNull()
    expect(taskProofProblem({ type: "image/gif", size: 10 })).toBe("type")
    expect(taskProofProblem({ type: "image/png", size: 10 * 1024 * 1024 + 1 })).toBe("size")
  })
})
