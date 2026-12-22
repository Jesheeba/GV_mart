import { beforeEach, describe, expect, it, vi } from "vitest"
import type { OutboxJob } from "./db"

// Technician stock step 1.1 — offline replay of hand-over jobs. The new accept job replays to accept_spare_handover;
// jobs queued by OLD app versions (confirm with a phone-sent admin signature, report_discrepancy) still replay to the
// kept RPCs. In-memory stand-ins for Dexie + Supabase; flushOutbox itself is real.
const h = vi.hoisted(() => {
  const jobs: OutboxJob[] = []
  const rpc = vi.fn()
  const outbox = {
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

const { flushOutbox } = await import("./sync")

const job = (id: number, kind: OutboxJob["kind"], payload: Record<string, unknown>): OutboxJob => ({
  id, kind, payload, status: "pending", attempts: 0, createdAt: id, updatedAt: id,
})
// supabase-js 2.x returns PostgrestError, an Error subclass; sync.ts stores err.message.
const pgError = (message: string) => Object.assign(new Error(message), { code: "P0001" })
const acceptPayload = { handoverId: "h1", techSignUrl: "data:T", lines: [{ itemId: "l1", receivedQty: 2 }, { itemId: "l2", receivedQty: 0 }] }

beforeEach(() => {
  h.jobs.length = 0
  h.rpc.mockReset()
  h.rpc.mockResolvedValue({ error: null })
  vi.stubGlobal("navigator", { onLine: true })
})

describe("outbox replay: spare_handover.accept", () => {
  it("replays to accept_spare_handover with the lines mapped to the RPC shape, then leaves the queue", async () => {
    h.jobs.push(job(1, "spare_handover.accept", acceptPayload))
    await flushOutbox()
    expect(h.rpc).toHaveBeenCalledWith("accept_spare_handover", {
      p_handover_id: "h1",
      p_tech_sign_url: "data:T",
      p_lines: [{ item_id: "l1", received_qty: 2 }, { item_id: "l2", received_qty: 0 }],
    })
    expect(h.jobs).toHaveLength(0)
  })

  it("idempotent: the same accept queued twice replays twice (server returns already_accepted) and both clear", async () => {
    h.jobs.push(job(1, "spare_handover.accept", acceptPayload), job(2, "spare_handover.accept", acceptPayload))
    await flushOutbox()
    expect(h.rpc).toHaveBeenCalledTimes(2)
    expect(h.rpc.mock.calls[0]).toEqual(h.rpc.mock.calls[1])
    expect(h.jobs).toHaveLength(0)
  })

  it("a refusal (hand-over cancelled by the office) keeps the job as failed with the server's plain message", async () => {
    h.rpc.mockResolvedValue({ error: pgError("accept_spare_handover: this hand-over was cancelled by the office") })
    h.jobs.push(job(1, "spare_handover.accept", acceptPayload))
    await flushOutbox()
    expect(h.jobs[0]).toMatchObject({ status: "failed", attempts: 1 })
    expect(h.jobs[0].lastError).toContain("cancelled by the office")
  })
})

describe("outbox replay: jobs queued by old app versions", () => {
  it("old spare_handover.confirm (with the phone's adminSignUrl) still replays to confirm_spare_handover", async () => {
    h.jobs.push(job(1, "spare_handover.confirm", { handoverId: "h1", techSignUrl: "data:T", adminSignUrl: "data:FROM_PHONE" }))
    await flushOutbox()
    expect(h.rpc).toHaveBeenCalledWith("confirm_spare_handover", { p_handover_id: "h1", p_tech_sign_url: "data:T", p_admin_sign_url: "data:FROM_PHONE" })
    expect(h.jobs).toHaveLength(0)
  })

  it("old report then confirm replay in queue order (report first, so confirm uses the reported qty)", async () => {
    h.jobs.push(
      job(1, "spare_handover.report_discrepancy", { orgId: "o1", itemId: "l1", receivedQty: 1 }),
      job(2, "spare_handover.confirm", { handoverId: "h1", techSignUrl: "data:T", adminSignUrl: "" }),
    )
    await flushOutbox()
    expect(h.rpc.mock.calls.map((c) => c[0])).toEqual(["report_spare_handover_discrepancy", "confirm_spare_handover"])
    expect(h.rpc.mock.calls[0][1]).toEqual({ p_org_id: "o1", p_item_id: "l1", p_received_qty: 1, p_note: null })
    expect(h.jobs).toHaveLength(0)
  })

  it("old report on an already-accepted hand-over fails with the server's clear message instead of vanishing", async () => {
    h.rpc.mockResolvedValue({ error: pgError("report_spare_handover_discrepancy: this hand-over is already confirmed, nothing to flag") })
    h.jobs.push(job(1, "spare_handover.report_discrepancy", { orgId: "o1", itemId: "l1", receivedQty: 1, note: "late" }))
    await flushOutbox()
    expect(h.jobs[0]).toMatchObject({ status: "failed" })
    expect(h.jobs[0].lastError).toContain("already confirmed")
  })
})

// Technician stock 1.3 — return requests queued offline.
describe("outbox replay: spare_return.request", () => {
  const items = [{ item_type: "spare", item_id: "s1", qty: 2, reason: "damaged", note: "cracked", photo_url: "data:P" }]
  const payload = { requestId: "req-1", items, techSignUrl: "data:T" }

  it("replays to request_spare_return with the stored items unchanged, then leaves the queue", async () => {
    h.jobs.push(job(1, "spare_return.request", payload))
    await flushOutbox()
    expect(h.rpc).toHaveBeenCalledWith("request_spare_return", { p_request_id: "req-1", p_items: items, p_tech_sign_url: "data:T" })
    expect(h.jobs).toHaveLength(0)
  })

  it("replay: the same request sent twice uses the same request id both times (server answers already=true)", async () => {
    h.jobs.push(job(1, "spare_return.request", payload), job(2, "spare_return.request", payload))
    await flushOutbox()
    expect(h.rpc.mock.calls[0]).toEqual(h.rpc.mock.calls[1])
    expect(h.jobs).toHaveLength(0)
  })

  it("over-return refused on replay (stock used meanwhile) stays failed with the server's plain message", async () => {
    h.rpc.mockResolvedValue({ error: pgError("request_spare_return: cannot return 2 of Filter (held 1, already in open return requests 0)") })
    h.jobs.push(job(1, "spare_return.request", payload))
    await flushOutbox()
    expect(h.jobs[0]).toMatchObject({ status: "failed", attempts: 1 })
    expect(h.jobs[0].lastError).toContain("cannot return 2")
  })
})

// Delivery hand-over (step F) - the technician's accept queued offline.
describe("outbox replay: delivery_handover.accept", () => {
  const payload = { handoverId: "d1", ticketId: "t1", techSignUrl: "data:T" }

  it("replays to accept_delivery_handover, then leaves the queue", async () => {
    h.jobs.push(job(1, "delivery_handover.accept", payload))
    await flushOutbox()
    expect(h.rpc).toHaveBeenCalledWith("accept_delivery_handover", { p_handover_id: "d1", p_tech_sign_url: "data:T" })
    expect(h.jobs).toHaveLength(0)
  })

  it("idempotent: queued twice replays twice with the same arguments and both clear (server answers already=true)", async () => {
    h.jobs.push(job(1, "delivery_handover.accept", payload), job(2, "delivery_handover.accept", payload))
    await flushOutbox()
    expect(h.rpc.mock.calls[0]).toEqual(h.rpc.mock.calls[1])
    expect(h.jobs).toHaveLength(0)
  })

  it("a hand-over the office voided meanwhile (job reassigned) fails with the server's clear message", async () => {
    h.rpc.mockResolvedValue({ error: pgError("accept_delivery_handover: this hand-over was cancelled by the office") })
    h.jobs.push(job(1, "delivery_handover.accept", payload))
    await flushOutbox()
    expect(h.jobs[0]).toMatchObject({ status: "failed", attempts: 1 })
    expect(h.jobs[0].lastError).toContain("cancelled by the office")
  })
})
