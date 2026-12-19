import { beforeEach, describe, expect, it, vi } from "vitest"

// Technician-added spares (build-docs/features/tech-adhoc-spares.md). AC numbers match the feature doc.
const rpcCalls: { name: string; args: Record<string, unknown> }[] = []
const queued: { kind: string; payload: Record<string, unknown> }[] = []
const fromCalls: { table: string; isFilters: [string, unknown][] }[] = []
let outboxJobs: { id: number; kind: string; payload: Record<string, unknown>; attempts: number }[] = []

vi.mock("@/lib/supabase", () => ({
  supabase: {
    rpc: (name: string, args: Record<string, unknown>) => {
      rpcCalls.push({ name, args })
      return Promise.resolve({ data: null, error: null })
    },
    from: (table: string) => {
      const call = { table, isFilters: [] as [string, unknown][] }
      fromCalls.push(call)
      const q: Record<string, unknown> = {}
      for (const m of ["select", "eq", "order", "in"]) q[m] = () => q
      q.is = (col: string, v: unknown) => (call.isFilters.push([col, v]), q)
      q.then = (res: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(res)
      return q
    },
  },
}))
vi.mock("@/services/whatsapp", () => ({ triggerWaDispatchNow: () => undefined }))
vi.mock("@/lib/offline/db", () => ({
  db: {
    outbox: {
      where: () => ({ anyOf: () => ({ sortBy: async () => outboxJobs }) }),
      update: async () => 1,
      delete: async () => undefined,
    },
  },
}))

import {
  clampCustomSpareQty,
  cleanCustomSpareName,
  customSparesPriced,
  customSparesTotal,
  parseCustomSparePrice,
  toCustomSparesPayload,
  type CustomSpare,
} from "./customSpares"
import { OUTBOX_REQUIRED_FIELDS } from "./offline/outboxContract"
import { flushOutbox } from "./offline/sync"
import { listSpares } from "@/services/masters"
import { listCatalogForLinking } from "@/services/suppliers"

beforeEach(() => {
  rpcCalls.length = 0
  queued.length = 0
  fromCalls.length = 0
  outboxJobs = []
  Object.defineProperty(globalThis, "navigator", { value: { onLine: true }, configurable: true })
})

const line = (over: Partial<CustomSpare> = {}): CustomSpare => ({ id: "c1", name: "Pressure switch", qty: 1, price: "", ...over })

describe("AC4 name / qty / price limits match the server", () => {
  it("name: trimmed, 1 to 80 characters", () => {
    expect(cleanCustomSpareName("  Pump 24V ")).toBe("Pump 24V")
    expect(cleanCustomSpareName("   ")).toBeNull()
    expect(cleanCustomSpareName("x".repeat(80))).toHaveLength(80)
    expect(cleanCustomSpareName("x".repeat(81))).toBeNull()
  })
  it("qty: clamped to 1..999, junk -> 1", () => {
    expect([clampCustomSpareQty(0), clampCustomSpareQty(-3), clampCustomSpareQty(NaN), clampCustomSpareQty(2.7), clampCustomSpareQty(5000)]).toEqual([1, 1, 1, 2, 999])
  })
  it.each([
    ["450", 450],
    ["0", 0],
    ["99.5", 99.5],
    ["100000", 100000],
    [" 12.25 ", 12.25],
  ])("price %j is accepted", (input, expected) => expect(parseCustomSparePrice(input)).toBe(expected))
  it.each(["", "  ", "-1", "100000.01", "12.345", "abc", "1e3"])("price %j is refused", (input) => expect(parseCustomSparePrice(input)).toBeNull())
})

describe("AC1 / AC4 invoice total and Create Invoice gate", () => {
  it("every line needs a valid price before the invoice can be created", () => {
    expect(customSparesPriced([])).toBe(true)
    expect(customSparesPriced([line({ price: "300" }), line({ id: "c2", price: "" })])).toBe(false)
    expect(customSparesPriced([line({ price: "300" }), line({ id: "c2", price: "0" })])).toBe(true)
  })
  it("total = price x qty across lines (unpriced lines count 0 until typed)", () => {
    expect(customSparesTotal([line({ price: "250", qty: 2 }), line({ id: "c2", price: "99.5" }), line({ id: "c3", price: "" })])).toBe(599.5)
  })
  it("payload is the p_custom_spares shape: trimmed name, qty, numeric price", () => {
    expect(toCustomSparesPayload([line({ name: " Pump ", qty: 3, price: "120.50" })])).toEqual([{ name: "Pump", qty: 3, price: 120.5 }])
  })
})

describe("AC1 the queued invoice carries the technician's spares", () => {
  it("queueCreateServiceInvoice puts customSpares in the outbox payload ([] when none)", async () => {
    vi.resetModules()
    vi.doMock("@/lib/offline/outbox", () => ({
      enqueue: (kind: string, payload: Record<string, unknown>) => (queued.push({ kind, payload }), Promise.resolve()),
    }))
    const { queueCreateServiceInvoice } = await import("@/services/technician")
    const base = { orgId: "o", visitId: "v", serviceCharge: 0, discountPercent: 0, spares: [], paymentMethod: "cash" as const, isChargeable: true }
    await queueCreateServiceInvoice({ ...base, customSpares: [{ name: "Pump", qty: 1, price: 450 }] })
    await queueCreateServiceInvoice(base)
    expect(queued.map((q) => q.payload.customSpares)).toEqual([[{ name: "Pump", qty: 1, price: 450 }], []])
    vi.doUnmock("@/lib/offline/outbox")
  })
})

describe("AC7 offline replay", () => {
  const payload = (extra: Record<string, unknown> = {}) => ({
    ...Object.fromEntries(OUTBOX_REQUIRED_FIELDS["service_invoice.create"].map((f) => [f, null])),
    orgId: "o",
    visitId: "v",
    spares: [],
    installations: [],
    ...extra,
  })

  it("customSpares is optional in the contract, so jobs queued before this change are never rejected", () => {
    expect(OUTBOX_REQUIRED_FIELDS["service_invoice.create"]).not.toContain("customSpares")
  })
  it("an old job without customSpares replays with p_custom_spares = []", async () => {
    outboxJobs = [{ id: 1, kind: "service_invoice.create", payload: payload(), attempts: 0 }]
    await flushOutbox()
    expect(rpcCalls).toHaveLength(1)
    expect(rpcCalls[0]).toMatchObject({ name: "create_service_invoice", args: { p_custom_spares: [] } })
  })
  it("a new job sends its lines to the RPC unchanged", async () => {
    const lines = [{ name: "Pump", qty: 2, price: 450 }]
    outboxJobs = [{ id: 2, kind: "service_invoice.create", payload: payload({ customSpares: lines }), attempts: 0 }]
    await flushOutbox()
    expect(rpcCalls[0].args.p_custom_spares).toEqual(lines)
  })
})

describe("AC6 technician-added rows stay out of catalog lists", () => {
  it("Masters spares list filters added_by_technician is null", async () => {
    await listSpares("o")
    expect(fromCalls.find((c) => c.table === "spares")?.isFilters).toContainEqual(["added_by_technician", null])
  })
  it("supplier catalog linking filters them out too", async () => {
    await listCatalogForLinking("o")
    expect(fromCalls.find((c) => c.table === "spares")?.isFilters).toContainEqual(["added_by_technician", null])
  })
})
