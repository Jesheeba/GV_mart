import { beforeEach, describe, expect, it, vi } from "vitest"
import type { OutboxJob } from "./db"

// AC4 of build-docs/features/service-bill-stock-shortfall.md: the OTP step sends this visit's bill first and only
// lets the visit close once it has landed. In-memory stand-ins for Dexie + Supabase; flushOutbox itself is real.
const h = vi.hoisted(() => {
  const jobs: OutboxJob[] = []
  const rpc = vi.fn()
  const outbox = {
    filter: (fn: (j: OutboxJob) => boolean) => ({ first: async () => jobs.find(fn) }),
    update: async (id: number, patch: Partial<OutboxJob>) => {
      const j = jobs.find((x) => x.id === id)
      if (j) Object.assign(j, patch)
    },
    delete: async (id: number) => {
      const i = jobs.findIndex((x) => x.id === id)
      if (i >= 0) jobs.splice(i, 1)
    },
    where: () => ({
      anyOf: (statuses: string[]) => ({
        sortBy: async () => jobs.filter((j) => statuses.includes(j.status)).sort((a, b) => a.createdAt - b.createdAt),
      }),
    }),
  }
  return { jobs, rpc, outbox }
})

vi.mock("./db", () => ({ db: { outbox: h.outbox } }))
vi.mock("@/lib/supabase", () => ({ supabase: { rpc: h.rpc } }))
vi.mock("@/services/whatsapp", () => ({ triggerWaDispatchNow: () => {} }))

const { flushVisitBill } = await import("./sync")

function billJob(id: number, visitId: string, status: OutboxJob["status"], extra: Partial<OutboxJob> = {}): OutboxJob {
  return {
    id,
    kind: "service_invoice.create",
    status,
    attempts: status === "pending" ? 0 : 8,
    createdAt: id,
    updatedAt: id,
    payload: {
      orgId: "org", visitId, serviceCharge: 350, discountPercent: 0, spares: [{ spare_id: "s1", qty: 1 }],
      paymentMethod: "cash", txnId: null, paymentDescription: null, isChargeable: true, amountPaid: null,
      installations: [], paymentFollowupDate: null,
    },
    ...extra,
  }
}

beforeEach(() => {
  h.jobs.length = 0
  h.rpc.mockReset()
  vi.stubGlobal("navigator", { onLine: true })
})

describe("flushVisitBill (AC4: OTP waits for the bill)", () => {
  it("AC4 no queued bill for the visit: reports sent and calls nothing", async () => {
    expect(await flushVisitBill("v1")).toEqual({ sent: true })
    expect(h.rpc).not.toHaveBeenCalled()
  })

  it("AC4 queued bill the server accepts: sent now, job removed", async () => {
    h.jobs.push(billJob(1, "v1", "pending"))
    h.rpc.mockResolvedValue({ error: null })
    expect(await flushVisitBill("v1")).toEqual({ sent: true })
    expect(h.rpc).toHaveBeenCalledWith("create_service_invoice", expect.objectContaining({ p_visit_id: "v1", p_service_charge: 350 }))
    expect(h.jobs).toHaveLength(0)
  })

  it("AC4 bill the server refuses: not sent, server reason returned, job kept for retry", async () => {
    h.jobs.push(billJob(1, "v1", "pending"))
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
