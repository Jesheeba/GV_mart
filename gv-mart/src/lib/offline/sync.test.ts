import { beforeEach, describe, expect, it, vi } from "vitest"
import type { OutboxJob } from "./db"

// build-docs/features/technician-sync-reliability.md (AC1-AC6) and service-bill-stock-shortfall.md (AC4).
// In-memory stand-ins for Dexie + Supabase; flushOutbox / flushVisitBill / the engine itself are real.
const h = vi.hoisted(() => {
  const jobs: OutboxJob[] = []
  const rpc = vi.fn()
  const write = vi.fn() // every table write: (table, row-or-patch) => { error }
  const coll = (pred: (j: OutboxJob) => boolean) => ({
    first: async () => jobs.find(pred),
    count: async () => jobs.filter(pred).length,
    sortBy: async () => jobs.filter(pred).sort((a, b) => a.createdAt - b.createdAt),
    modify: async (change: Partial<OutboxJob> | ((j: OutboxJob) => void)) => {
      for (const j of jobs.filter(pred)) typeof change === "function" ? change(j) : Object.assign(j, change)
    },
  })
  const outbox = {
    filter: (fn: (j: OutboxJob) => boolean) => coll(fn),
    where: () => ({
      anyOf: (statuses: string[]) => coll((j) => statuses.includes(j.status)),
      equals: (status: string) => coll((j) => j.status === status),
    }),
    update: async (id: number, patch: Partial<OutboxJob>) => {
      const j = jobs.find((x) => x.id === id)
      if (j) Object.assign(j, patch)
    },
    delete: async (id: number) => {
      const i = jobs.findIndex((x) => x.id === id)
      if (i >= 0) jobs.splice(i, 1)
    },
  }
  const from = (table: string) => ({
    upsert: async (row: unknown) => write(table, row),
    insert: async (row: unknown) => write(table, row),
    update: (patch: unknown) => ({ eq: async () => write(table, patch) }),
  })
  return { jobs, rpc, write, outbox, from }
})

vi.mock("./db", () => ({ db: { outbox: h.outbox } }))
vi.mock("@/lib/supabase", () => ({ supabase: { rpc: h.rpc, from: h.from } }))
vi.mock("@/services/whatsapp", () => ({ triggerWaDispatchNow: () => {} }))

const sync = await import("./sync")
const { flushOutbox, flushVisitBill, isTransientSyncError, requeueStuckJobs, startSyncEngine, stopSyncEngine } = sync

// What supabase-js really returns: plain objects, not Errors.
const NO_SIGNAL = { message: "TypeError: Load failed", details: "", hint: "", code: "" }
const TIMEOUT = { message: "AbortError: The operation was aborted.", details: "", hint: "Request was aborted (timeout or manual cancellation)", code: "" }
const GATEWAY = { message: "<html><body>502 Bad Gateway</body></html>" }
const JWT_EXPIRED = { message: "JWT expired", details: null, hint: null, code: "PGRST303" }
const REFUSED = { message: "create_service_invoice: visit v1 is not yours", details: null, hint: null, code: "P0001" }
const FK_MISSING = { message: 'insert or update on table "service_sop_steps" violates foreign key constraint', details: null, hint: null, code: "23503" }

const BILL = {
  orgId: "org", serviceCharge: 350, discountPercent: 0, spares: [{ spare_id: "s1", qty: 1 }],
  paymentMethod: "cash", txnId: null, paymentDescription: null, isChargeable: true, amountPaid: null,
  installations: [], paymentFollowupDate: null,
}

function job(id: number, kind: OutboxJob["kind"], payload: Record<string, unknown>, status: OutboxJob["status"] = "pending", extra: Partial<OutboxJob> = {}): OutboxJob {
  return { id, kind, status, attempts: status === "stuck" ? 8 : 0, createdAt: id, updatedAt: Date.now(), payload, ...extra }
}
const billJob = (id: number, visitId: string, status: OutboxJob["status"] = "pending", extra: Partial<OutboxJob> = {}) =>
  job(id, "service_invoice.create", { ...BILL, visitId }, status, extra)
const startJob = (id: number, visitId: string, status: OutboxJob["status"] = "pending", extra: Partial<OutboxJob> = {}) =>
  job(id, "service_visit.start", { id: visitId, org_id: "org", ticket_id: "t1", technician_id: "tech", timer_start: "2026-12-21T05:00:00Z" }, status, extra)
const sopJob = (id: number, visitId: string, status: OutboxJob["status"] = "pending") =>
  job(id, "sop_step.complete", { id: `sop${id}`, org_id: "org", visit_id: visitId, step_name: "Filter", expected_minutes: 10, done_at: "2026-12-21T05:10:00Z", overdue_minutes: 0 }, status)

beforeEach(() => {
  h.jobs.length = 0
  h.rpc.mockReset()
  h.write.mockReset()
  h.write.mockResolvedValue({ error: null })
  vi.stubGlobal("navigator", { onLine: true })
})

describe("flushVisitBill (bill-stock-shortfall AC4: OTP waits for the bill)", () => {
  it("AC4 no queued bill for the visit: reports sent and calls nothing", async () => {
    expect(await flushVisitBill("v1")).toEqual({ sent: true })
    expect(h.rpc).not.toHaveBeenCalled()
  })

  it("AC4 queued bill the server accepts: sent now, job removed", async () => {
    h.jobs.push(billJob(1, "v1"))
    h.rpc.mockResolvedValue({ error: null })
    expect(await flushVisitBill("v1")).toEqual({ sent: true })
    expect(h.rpc).toHaveBeenCalledWith("create_service_invoice", expect.objectContaining({ p_visit_id: "v1", p_service_charge: 350 }))
    expect(h.jobs).toHaveLength(0)
  })

  it("AC4 bill the server refuses: not sent, server reason returned, job kept for retry", async () => {
    h.jobs.push(billJob(1, "v1"))
    h.rpc.mockResolvedValue({ error: new Error("create_service_invoice: insufficient stock for spare s1 (need 1)") })
    expect(await flushVisitBill("v1")).toEqual({ sent: false, error: "create_service_invoice: insufficient stock for spare s1 (need 1)" })
    expect(h.jobs).toHaveLength(1)
    expect(h.jobs[0].status).toBe("failed")
  })

  it("AC4 a stuck bill is retried straight away, not left waiting for a manual retry", async () => {
    h.jobs.push(billJob(1, "v1", "stuck", { lastError: "old" }))
    h.rpc.mockResolvedValue({ error: null })
    expect(await flushVisitBill("v1")).toEqual({ sent: true })
    expect(h.rpc).toHaveBeenCalledTimes(1)
  })

  it("AC4 a failed bill still in backoff is retried now, not after its next retry time", async () => {
    h.jobs.push(billJob(1, "v1", "failed", { nextRetryAt: Date.now() + 600_000 }))
    h.rpc.mockResolvedValue({ error: null })
    expect(await flushVisitBill("v1")).toEqual({ sent: true })
  })

  it("AC4 another visit's unsent bill does not block this visit", async () => {
    h.jobs.push(billJob(1, "other", "stuck"))
    expect(await flushVisitBill("v1")).toEqual({ sent: true })
    expect(h.jobs).toHaveLength(1)
  })
})

describe("isTransientSyncError (AC1: no answer from the server is not a refusal)", () => {
  it("AC1 no signal, timeout, gateway page, expired login and a thrown TypeError are transient", () => {
    for (const err of [NO_SIGNAL, TIMEOUT, GATEWAY, JWT_EXPIRED, new TypeError("Failed to fetch"), { message: "x", code: "08006" }]) {
      expect(isTransientSyncError(err)).toBe(true)
    }
  })

  it("AC1 a database refusal, a missing parent row and our own payload check are real failures", () => {
    for (const err of [REFUSED, FK_MISSING, new Error('outbox job "service_invoice.create" payload is missing required field(s): orgId')]) {
      expect(isTransientSyncError(err)).toBe(false)
    }
  })
})

describe("flushOutbox retry rules", () => {
  it("AC1 weak signal for hours: the job keeps retrying about once a minute and never goes stuck", async () => {
    h.jobs.push(billJob(1, "v1"))
    h.rpc.mockResolvedValue({ error: NO_SIGNAL })
    for (let i = 0; i < 20; i++) {
      h.jobs[0].nextRetryAt = undefined // let every pass try it
      await flushOutbox()
    }
    expect(h.jobs[0].status).toBe("failed")
    expect(h.jobs[0].attempts).toBe(20)
    expect(h.jobs[0].nextRetryAt! - Date.now()).toBeLessThanOrEqual(60_000)
  })

  it("AC1 eight real refusals still mark the job stuck, as before", async () => {
    h.jobs.push(billJob(1, "v1"))
    h.rpc.mockResolvedValue({ error: REFUSED })
    for (let i = 0; i < 8; i++) {
      h.jobs[0].nextRetryAt = undefined
      await flushOutbox()
    }
    expect(h.jobs[0].status).toBe("stuck")
  })

  it("AC4 the stuck panel shows the server's words, not [object Object]", async () => {
    h.jobs.push(billJob(1, "v1"))
    h.rpc.mockResolvedValue({ error: REFUSED })
    await flushOutbox()
    expect(h.jobs[0].lastError).toBe(REFUSED.message)
  })

  it("AC3 a job left 'syncing' by a send iOS cut off is sent again after 2 minutes; a fresh one is left alone", async () => {
    h.jobs.push(billJob(1, "v1", "syncing", { updatedAt: Date.now() - 3 * 60_000 }), billJob(2, "v2", "syncing", { updatedAt: Date.now() }))
    h.rpc.mockResolvedValue({ error: null })
    await flushOutbox()
    expect(h.rpc).toHaveBeenCalledTimes(1)
    expect(h.jobs.map((j) => j.id)).toEqual([2])
  })

  it("AC3 a caller arriving mid-flush waits for the same flush instead of returning early", async () => {
    let release!: () => void
    h.rpc.mockReturnValueOnce(new Promise((r) => (release = () => r({ error: null }))))
    h.jobs.push(billJob(1, "v1"))
    const first = flushOutbox()
    const second = flushOutbox()
    let secondDone = false
    void second.then(() => (secondDone = true))
    await Promise.resolve()
    expect(secondDone).toBe(false)
    release()
    await Promise.all([first, second])
    expect(h.jobs).toHaveLength(0)
  })

  it("offline: nothing is attempted", async () => {
    vi.stubGlobal("navigator", { onLine: false })
    h.jobs.push(billJob(1, "v1"))
    await flushOutbox()
    expect(h.rpc).not.toHaveBeenCalled()
  })
})

describe("stuck jobs come back on their own (AC2)", () => {
  it("AC2 requeueStuckJobs gives every stuck job one more try; a refusal sends it straight back to stuck", async () => {
    h.jobs.push(billJob(1, "v1", "stuck"), billJob(2, "v2", "stuck"))
    h.rpc.mockResolvedValueOnce({ error: null }).mockResolvedValueOnce({ error: REFUSED })
    await requeueStuckJobs()
    await flushOutbox()
    expect(h.rpc).toHaveBeenCalledTimes(2)
    expect(h.jobs).toHaveLength(1)
    expect(h.jobs[0]).toMatchObject({ id: 2, status: "stuck", attempts: 9 })
  })

  it("AC2 opening the app sends stuck jobs (e.g. bills refused before a server fix) without the Retry button", async () => {
    const listeners: Record<string, () => void> = {}
    vi.stubGlobal("window", { addEventListener: (e: string, fn: () => void) => (listeners[e] = fn), removeEventListener: vi.fn() })
    vi.stubGlobal("document", { visibilityState: "visible", addEventListener: (e: string, fn: () => void) => (listeners[e] = fn), removeEventListener: vi.fn() })
    h.jobs.push(billJob(1, "v1", "stuck"))
    h.rpc.mockResolvedValue({ error: null })
    startSyncEngine()
    await vi.waitFor(() => expect(h.jobs).toHaveLength(0))
    expect(Object.keys(listeners).sort()).toEqual(["online", "visibilitychange"])
    stopSyncEngine()
  })
})

describe("closing a visit sends the whole visit (AC5)", () => {
  it("AC5 a stuck visit start no longer blocks the bill forever: start, SOP step and bill all land, in order", async () => {
    h.jobs.push(startJob(1, "v1", "stuck"), sopJob(2, "v1", "stuck"), billJob(3, "v1", "stuck"))
    h.rpc.mockResolvedValue({ error: null })
    expect(await flushVisitBill("v1")).toEqual({ sent: true })
    expect(h.write.mock.calls.map((c) => c[0])).toEqual(["service_visits", "service_sop_steps"])
    expect(h.write.mock.invocationCallOrder[1]).toBeLessThan(h.rpc.mock.invocationCallOrder[0])
    expect(h.jobs).toHaveLength(0)
  })

  it("AC5 when the visit start is refused, the technician is told the start's reason, not the bill's", async () => {
    h.jobs.push(startJob(1, "v1", "stuck"), billJob(2, "v1", "stuck"))
    h.write.mockResolvedValue({ error: REFUSED })
    h.rpc.mockResolvedValue({ error: FK_MISSING })
    expect(await flushVisitBill("v1")).toEqual({ sent: false, error: REFUSED.message })
  })

  it("AC5 another visit's stuck jobs are not touched", async () => {
    h.jobs.push(startJob(1, "other", "stuck"), billJob(2, "v1"))
    h.rpc.mockResolvedValue({ error: null })
    expect(await flushVisitBill("v1")).toEqual({ sent: true })
    expect(h.jobs).toMatchObject([{ id: 1, status: "stuck" }])
  })
})
