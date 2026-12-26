import { beforeEach, describe, expect, it, vi } from "vitest"

// Delivery hand-over step F (build-docs/features/delivery-handover.md) - technician side: AC1 accept with signature,
// offline accept queued (server idempotent), AC5 a voided hand-over refuses with a plain message, the hand-over is
// read for this job only (pending / accepted) and kept on the phone for offline use.
const enqueue = vi.fn(async (_kind: string, _payload: unknown) => 1)
let rpcResult: { error: { message: string; code?: string } | null } = { error: null }
const rpc = vi.fn(async (_fn: string, _args: Record<string, unknown>) => rpcResult)
const calls: { table: string; method: string; args: unknown[] }[] = []
let tableRow: unknown = null
const cache = new Map<string, { data: unknown }>()

function builder(table: string) {
  const b: Record<string, unknown> = {}
  for (const m of ["select", "eq", "in", "order", "limit", "maybeSingle"]) {
    b[m] = (...args: unknown[]) => {
      calls.push({ table, method: m, args })
      return b
    }
  }
  b.then = (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => Promise.resolve({ data: tableRow, error: null }).then(ok, bad)
  return b
}

vi.mock("@/lib/offline/outbox", () => ({ enqueue: (k: string, p: unknown) => enqueue(k, p) }))
vi.mock("@/lib/offline/sync", () => ({ flushOutbox: async () => undefined }))
let outboxJobs: { kind: string; status: string; payload: unknown }[] = []
vi.mock("@/lib/offline/db", () => ({
  db: {
    myStockCache: {
      put: async (row: { technicianId: string; data: unknown }) => void cache.set(row.technicianId, { data: row.data }),
      get: async (key: string) => cache.get(key),
    },
    outbox: {
      where: (field: string) => ({
        equals: (value: string) => ({ toArray: async () => outboxJobs.filter((j) => (j as Record<string, unknown>)[field] === value) }),
      }),
    },
  },
}))
vi.mock("@/lib/supabase", () => ({
  supabase: { rpc: (f: string, a: Record<string, unknown>) => rpc(f, a), from: (t: string) => builder(t) },
}))

import { acceptDeliveryHandover, getMyDeliveryHandover, queuedDeliveryAcceptTicketIds } from "@/services/technician"
import { OUTBOX_REQUIRED_FIELDS } from "@/lib/offline/outboxContract"
import en from "@/lib/i18n/en.json"
import ta from "@/lib/i18n/ta.json"

const setOnline = (v: boolean) => Object.defineProperty(navigator, "onLine", { value: v, configurable: true })
const input = { handoverId: "d1", ticketId: "t1", techSignUrl: "data:image/png;base64,T" }

beforeEach(() => {
  vi.clearAllMocks()
  calls.length = 0
  cache.clear()
  tableRow = null
  rpcResult = { error: null }
  outboxJobs = []
  setOnline(true)
})

describe("AC1 acceptDeliveryHandover", () => {
  it("online: calls accept_delivery_handover with the hand-over and his signature, nothing queued", async () => {
    expect(await acceptDeliveryHandover(input)).toBe("sent")
    expect(rpc).toHaveBeenCalledWith("accept_delivery_handover", { p_handover_id: "d1", p_tech_sign_url: "data:image/png;base64,T" })
    expect(enqueue).not.toHaveBeenCalled()
  })

  it("offline: queued with the contract's fields (incl. ticketId so the job screen knows), no RPC", async () => {
    setOnline(false)
    expect(await acceptDeliveryHandover(input)).toBe("queued")
    expect(rpc).not.toHaveBeenCalled()
    const [kind, payload] = enqueue.mock.calls[0] as [string, Record<string, unknown>]
    expect(kind).toBe("delivery_handover.accept")
    for (const f of OUTBOX_REQUIRED_FIELDS["delivery_handover.accept"]) expect(payload).toHaveProperty(f)
  })

  it("network failure online falls back to the queue (the server ignores a repeat)", async () => {
    rpcResult = { error: { message: "TypeError: Failed to fetch" } }
    expect(await acceptDeliveryHandover(input)).toBe("queued")
    expect(enqueue).toHaveBeenCalledTimes(1)
  })

  it.each([
    ["accept_delivery_handover: this hand-over was cancelled by the office", "technician.delivery.acceptCancelled"],
    ["accept_delivery_handover: this delivery is no longer assigned to you", "technician.delivery.acceptNotYours"],
    ["accept_delivery_handover: you hold only 0 of Stand - ask the office", "technician.delivery.acceptNotHeld"],
    ["accept_delivery_handover: your signature is required", "technician.errors.signatureRequired"],
    ["something else", "technician.delivery.acceptFailed"],
  ])("AC5 refusal %s -> plain message %s, nothing queued", async (message, key) => {
    rpcResult = { error: { message, code: "P0001" } }
    await expect(acceptDeliveryHandover(input)).rejects.toThrow(key)
    expect(enqueue).not.toHaveBeenCalled()
  })
})

describe("getMyDeliveryHandover", () => {
  it("reads this job's open hand-over only (pending / accepted) with unit product names", async () => {
    tableRow = { id: "d1", status: "pending", delivery_handover_units: [] }
    const h = await getMyDeliveryHandover("t1")
    expect(h?.id).toBe("d1")
    const own = calls.filter((c) => c.table === "delivery_handovers")
    expect(own).toContainEqual({ table: "delivery_handovers", method: "eq", args: ["ticket_id", "t1"] })
    expect(own).toContainEqual({ table: "delivery_handovers", method: "in", args: ["status", ["pending", "accepted"]] })
    expect(String(own.find((c) => c.method === "select")?.args[0])).toContain("delivery_handover_units(*, products(name))")
  })

  it("offline: the last answer kept on the phone (so he can accept without signal)", async () => {
    tableRow = { id: "d1", status: "pending", delivery_handover_units: [] }
    await getMyDeliveryHandover("t1")
    setOnline(false)
    tableRow = null
    expect((await getMyDeliveryHandover("t1"))?.id).toBe("d1")
  })

  it("no hand-over yet -> null", async () => {
    expect(await getMyDeliveryHandover("t1")).toBeNull()
  })
})

describe("queuedDeliveryAcceptTicketIds", () => {
  it("lists tickets whose accept waits in the outbox; a stuck job is not counted", async () => {
    outboxJobs = [
      { kind: "delivery_handover.accept", status: "pending", payload: { handoverId: "d1", ticketId: "t1" } },
      { kind: "delivery_handover.accept", status: "stuck", payload: { handoverId: "d2", ticketId: "t2" } },
      { kind: "spare_handover.accept", status: "pending", payload: { handoverId: "h3", ticketId: "t3" } },
    ]
    expect([...(await queuedDeliveryAcceptTicketIds())]).toEqual(["t1"])
  })
})

describe("i18n", () => {
  it("every technician delivery + office hand-over string exists in en and ta", () => {
    const walk = (a: Record<string, unknown>, b: Record<string, unknown>, path: string) => {
      for (const [k, v] of Object.entries(a)) {
        if (v && typeof v === "object") walk(v as Record<string, unknown>, (b?.[k] ?? {}) as Record<string, unknown>, `${path}.${k}`)
        else expect(b?.[k], `${path}.${k}`).toBeTruthy()
      }
    }
    walk(en.technician.delivery, ta.technician.delivery as Record<string, unknown>, "technician.delivery")
    walk(en.deliveryHandover, ta.deliveryHandover as Record<string, unknown>, "deliveryHandover")
    expect(ta.technician.onsite.otp.errors.handoverMissing && ta.service.detail.overrideHandoverMissing).toBeTruthy()
    expect(ta.settings.deliveryJobPay && ta.settings.errors.deliveryPayMax && ta.technicians.spares.tabs.deliveries).toBeTruthy()
    expect(ta.hr.incentives.credits.deliveryJob).toBeTruthy()
  })
})
