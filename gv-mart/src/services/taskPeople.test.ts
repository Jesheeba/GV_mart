import { beforeEach, describe, expect, it, vi } from "vitest"

/**
 * task-assign-everyone (build-docs/features/task-assign-everyone.md). The picker and task names come from the
 * list_task_people RPC, never a direct `profiles` read (profiles RLS hides everyone but yourself from a technician).
 * The RPC's own access rules are covered in supabase/tests/task_people_directory.test.sql.
 */
const state = {
  rpcCalls: [] as string[],
  fromCalls: [] as string[],
  rpcResult: { data: [] as unknown[] | null, error: null as unknown },
  taskRows: [] as unknown[],
}

function taskQuery(): unknown {
  const proxy: unknown = new Proxy(
    {},
    {
      get(_t, prop: string) {
        if (prop === "then") return (resolve: (v: unknown) => void) => resolve({ data: state.taskRows, error: null })
        return () => proxy
      },
    }
  )
  return proxy
}

vi.mock("@/lib/supabase", () => ({
  supabase: {
    rpc: (name: string) => {
      state.rpcCalls.push(name)
      return Promise.resolve(state.rpcResult)
    },
    from: (table: string) => {
      state.fromCalls.push(table)
      return taskQuery()
    },
  },
}))

import { fillTaskPeople, listAssignableProfiles, listOrgTasks, listTaskPeople, type TaskPerson } from "@/services/tasks"

const master: TaskPerson = { id: "m1", full_name: "Owner", role: "master", task_color: "#f00", is_active: true }
const tech: TaskPerson = { id: "t1", full_name: "Karthik", role: "technician", task_color: null, is_active: true }
const tech2: TaskPerson = { id: "t2", full_name: "Ravi", role: "technician", task_color: null, is_active: true }
const formerStaff: TaskPerson = { id: "x1", full_name: "Left Co", role: "sales_admin", task_color: null, is_active: false }

beforeEach(() => {
  state.rpcCalls = []
  state.fromCalls = []
  state.rpcResult = { data: [master, tech, tech2, formerStaff], error: null }
  state.taskRows = []
})

describe("AC1 picker source: list_task_people RPC, not a direct profiles read", () => {
  it("listTaskPeople calls the RPC and never reads the profiles table", async () => {
    const people = await listTaskPeople()
    expect(state.rpcCalls).toEqual(["list_task_people"])
    expect(state.fromCalls).not.toContain("profiles")
    expect(people.map((p) => p.id)).toEqual(["m1", "t1", "t2", "x1"])
  })

  it("an RPC error is surfaced, not swallowed into an empty picker", async () => {
    state.rpcResult = { data: null, error: new Error("boom") }
    await expect(listTaskPeople()).rejects.toThrow("boom")
  })
})

describe("AC2 a technician's picker lists every active internal person, not just themself", () => {
  it("returns all active people (other technicians and the master included)", async () => {
    const pool = await listAssignableProfiles()
    expect(pool.map((p) => p.id)).toEqual(["m1", "t1", "t2"])
  })

  it("edge: deactivated people are not offered for new work", async () => {
    const pool = await listAssignableProfiles()
    expect(pool.find((p) => p.id === "x1")).toBeUndefined()
  })
})

describe("AC3 task cards show real names for other people's tasks", () => {
  const row = (over: Record<string, unknown>) => ({ assignee_id: null, assigned_by: null, assignee: null, assigner: null, ...over })

  it("fills a null (RLS-hidden) assignee and assigner from the directory", () => {
    const [r] = fillTaskPeople([row({ assignee_id: "m1", assigned_by: "t1" })], [master, tech])
    expect(r.assignee).toMatchObject({ id: "m1", full_name: "Owner", task_color: "#f00" })
    expect(r.assigner).toMatchObject({ id: "t1", full_name: "Karthik" })
  })

  it("keeps an embed that RLS already returned", () => {
    const embedded = { id: "t1", full_name: "Embedded name" }
    const [r] = fillTaskPeople([row({ assignee_id: "t1", assignee: embedded })], [tech])
    expect(r.assignee).toBe(embedded)
  })

  it("edge: unknown or empty ids stay null (UI shows 'Unknown user')", () => {
    const [r] = fillTaskPeople([row({ assignee_id: "nobody", assigned_by: null })], [master])
    expect(r.assignee).toBeNull()
    expect(r.assigner).toBeNull()
  })

  it("edge: a deactivated person's name still shows on their old tasks", () => {
    const [r] = fillTaskPeople([row({ assignee_id: "x1" })], [formerStaff])
    expect(r.assignee).toMatchObject({ full_name: "Left Co" })
  })
})

describe("AC4 the task list never breaks because of the name directory", () => {
  it("listOrgTasks fills names from the directory", async () => {
    state.taskRows = [{ id: "task-1", assignee_id: "m1", assigned_by: "t1", assignee: null, assigner: null }]
    const [task] = await listOrgTasks("org-1")
    expect(task.assignee?.full_name).toBe("Owner")
    expect(task.assigner?.full_name).toBe("Karthik")
  })

  it("edge: directory RPC failure (e.g. migration not yet live) still returns the tasks", async () => {
    state.rpcResult = { data: null, error: new Error("function list_task_people does not exist") }
    state.taskRows = [{ id: "task-1", assignee_id: "m1", assigned_by: "t1", assignee: null, assigner: null }]
    const tasks = await listOrgTasks("org-1")
    expect(tasks).toHaveLength(1)
    expect(tasks[0].assignee).toBeNull()
  })
})
