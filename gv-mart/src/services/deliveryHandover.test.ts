import { beforeEach, describe, expect, it, vi } from "vitest"

// Delivery hand-over step F (build-docs/features/delivery-handover.md) - office side: AC1 units + serials built from the
// sale's choices, AC4 "from the technician's stock" warns when he does not hold enough, server refusals in plain words,
// RPC arguments, and the ticket card shows the open hand-over before an older voided one.
let rpcResult: { data?: unknown; error: { message: string } | null } = { data: null, error: null }
const rpc = vi.fn(async (_fn: string, _args?: Record<string, unknown>) => rpcResult)
let rows: unknown[] = []
const calls: { method: string; args: unknown[] }[] = []
function builder() {
  const b: Record<string, unknown> = {}
  for (const m of ["select", "eq", "order", "limit"]) {
    b[m] = (...args: unknown[]) => {
      calls.push({ method: m, args })
      return b
    }
  }
  b.then = (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => Promise.resolve({ data: rows, error: null }).then(ok, bad)
  return b
}
vi.mock("@/lib/supabase", () => ({ supabase: { rpc: (f: string, a?: Record<string, unknown>) => rpc(f, a), from: () => builder() } }))

import {
  buildDeliveryUnits,
  choiceKey,
  createDeliveryHandover,
  deliveryHandoverErrorKey,
  deliveryStockShort,
  getTicketDeliveryHandover,
  type DeliveryChoice,
} from "./deliveryHandover"

const ro1: DeliveryChoice = { warranty_id: "w1", product_id: "p1", product_name: "RO unit", serial_no: null, held_by_technician: 0 }
const ro2: DeliveryChoice = { warranty_id: "w2", product_id: "p1", product_name: "RO unit", serial_no: "SN-OLD", held_by_technician: 0 }
const stand: DeliveryChoice = { warranty_id: null, product_id: "p2", product_name: "Stand", serial_no: null, held_by_technician: 1 }
const choices = [ro1, ro2, stand]
const all = new Set(choices.map((c, i) => choiceKey(c, i)))

beforeEach(() => {
  vi.clearAllMocks()
  rpcResult = { data: null, error: null }
  rows = []
  calls.length = 0
})

describe("AC1 buildDeliveryUnits", () => {
  it("warranty units carry their serial (typed, trimmed, or the one already on the warranty); a unit with no warranty carries the product", () => {
    const r = buildDeliveryUnits(choices, all, { w1: "  SN-1 " })
    expect(r).toEqual({ units: [{ warranty_id: "w1", serial: "SN-1" }, { warranty_id: "w2", serial: "SN-OLD" }, { product_id: "p2", serial: null }] })
  })
  it("a warranty unit without a serial blocks Save with a reason", () => {
    expect(buildDeliveryUnits(choices, all, {})).toEqual({ error: "deliveryHandover.errors.serialRequired" })
  })
  it("unticked units are left out; none ticked blocks Save", () => {
    expect(buildDeliveryUnits(choices, new Set(["p2:2"]), {})).toEqual({ units: [{ product_id: "p2", serial: null }] })
    expect(buildDeliveryUnits(choices, new Set(), {})).toEqual({ error: "deliveryHandover.errors.unitsRequired" })
  })
  it("edge: the same serial typed on two units is caught before the server (case-insensitive)", () => {
    expect(buildDeliveryUnits(choices, all, { w1: "sn-old" })).toEqual({ error: "deliveryHandover.errors.serialTwice" })
  })
  it("keys: a warranty is its own key; units without one are told apart by position", () => {
    expect(choiceKey(ro1, 0)).toBe("w1")
    expect(choiceKey(stand, 2)).toBe("p2:2")
  })
})

describe("AC4 deliveryStockShort (from the technician's stock)", () => {
  it("names each product he holds fewer of than ticked", () => {
    expect(deliveryStockShort(choices, all)).toEqual(["RO unit"])
    expect(deliveryStockShort(choices, new Set(["p2:2"]))).toEqual([])
  })
})

describe("server refusals in plain words", () => {
  it.each([
    ["create_delivery_handover: already handed over — cancel the pending hand-over first", "deliveryHandover.errors.alreadyOpen"],
    ["create_delivery_handover: assign a technician to this delivery first", "deliveryHandover.errors.noTechnician"],
    ["create_delivery_handover: serial number X is already on another warranty", "deliveryHandover.errors.serialTaken"],
    ["create_delivery_handover: serial number already set (SN) - ask the master or sales to change it", "deliveryHandover.errors.serialLocked"],
    ["create_delivery_handover: the technician holds only 0 of Stand (0 already promised to other deliveries)", "deliveryHandover.errors.notHeld"],
    ["create_delivery_handover: 2 unit(s) of Stand picked, but the sale has 1", "deliveryHandover.errors.moreThanSold"],
    ["create_delivery_handover: the sale for this delivery is missing or cancelled", "deliveryHandover.errors.saleCancelled"],
    ["cancel_delivery_handover: the technician already accepted these products", "deliveryHandover.errors.alreadyAccepted"],
    ["create_delivery_handover: only master or operation admin can hand over a delivery", "deliveryHandover.errors.notAllowed"],
    ["create_delivery_handover: your signature is required", "deliveryHandover.errors.signRequired"],
    ["boom", "deliveryHandover.errors.saveFailed"],
  ])("%s -> %s", (message, key) => {
    expect(deliveryHandoverErrorKey(new Error(message))).toBe(key)
    expect(deliveryHandoverErrorKey({ message })).toBe(key)
  })
})

describe("RPC calls", () => {
  it("createDeliveryHandover sends ticket, units, office signature and source", async () => {
    await createDeliveryHandover({ ticketId: "t1", units: [{ product_id: "p2", serial: null }], staffSignUrl: "data:image/png;base64,S", source: "technician_stock" })
    expect(rpc).toHaveBeenCalledWith("create_delivery_handover", {
      p_ticket_id: "t1",
      p_units: [{ product_id: "p2", serial: null }],
      p_staff_sign_url: "data:image/png;base64,S",
      p_source: "technician_stock",
    })
  })
  it("a refusal is thrown (the form shows it)", async () => {
    rpcResult = { error: { message: "create_delivery_handover: already handed over" } }
    await expect(createDeliveryHandover({ ticketId: "t1", units: [], staffSignUrl: "x", source: "warehouse" })).rejects.toMatchObject({ message: expect.stringContaining("already handed over") })
  })
})

describe("AC5 getTicketDeliveryHandover", () => {
  it("the open hand-over wins over an older voided one", async () => {
    rows = [{ id: "v", status: "voided" }, { id: "open", status: "pending" }]
    expect((await getTicketDeliveryHandover("t1"))?.id).toBe("open")
    expect(calls).toContainEqual({ method: "eq", args: ["ticket_id", "t1"] })
  })
  it("only voided ones -> the latest voided (the office sees why it must hand over again); none -> null", async () => {
    rows = [{ id: "v2", status: "voided" }, { id: "v1", status: "voided" }]
    expect((await getTicketDeliveryHandover("t1"))?.id).toBe("v2")
    rows = []
    expect(await getTicketDeliveryHandover("t1")).toBeNull()
  })
})
