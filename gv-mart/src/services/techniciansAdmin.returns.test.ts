import { beforeEach, describe, expect, it, vi } from "vitest"
import en from "@/lib/i18n/en.json"
import ta from "@/lib/i18n/ta.json"

// Technician stock 1.3 (step C) — admin Returns tab services: receive / reject / direct entry RPC shapes, any item type,
// item names on return lines, plain-language refusals.
let rpcResult: { data?: unknown; error: { message: string; code?: string } | null } = { error: null }
const rpc = vi.fn(async (_fn: string, _args: Record<string, unknown>) => rpcResult)
const calls: { table: string; method: string; args: unknown[] }[] = []
const tableData: Record<string, unknown[]> = {}

function builder(table: string) {
  const b: Record<string, unknown> = {}
  for (const m of ["select", "eq", "in", "order", "gt", "limit"]) {
    b[m] = (...args: unknown[]) => {
      calls.push({ table, method: m, args })
      return b
    }
  }
  b.then = (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) =>
    Promise.resolve({ data: tableData[table] ?? [], error: null }).then(ok, bad)
  return b
}
vi.mock("@/lib/supabase", () => ({
  supabase: { rpc: (f: string, a: Record<string, unknown>) => rpc(f, a), from: (t: string) => builder(t) },
}))

import { createSpareReturn, listSpareReturns, listTechnicianStock, receiveSpareReturn, rejectSpareReturn, returnErrorKey } from "./techniciansAdmin"

beforeEach(() => {
  vi.clearAllMocks()
  calls.length = 0
  for (const k of Object.keys(tableData)) delete tableData[k]
  rpcResult = { error: null }
})

describe("receive / reject / direct entry RPCs", () => {
  it("receive sends every line's received qty (0..asked) and the office signature", async () => {
    await receiveSpareReturn({ returnId: "r1", staffSignUrl: "data:S", lines: [{ lineId: "l1", qtyReceived: 2 }, { lineId: "l2", qtyReceived: 0 }] })
    expect(rpc).toHaveBeenCalledWith("receive_spare_return", {
      p_return_id: "r1",
      p_staff_sign_url: "data:S",
      p_lines: [{ item_id: "l1", qty_received: 2 }, { item_id: "l2", qty_received: 0 }],
    })
  })

  it("reject sends the reason", async () => {
    await rejectSpareReturn({ returnId: "r1", reason: "Not brought in" })
    expect(rpc).toHaveBeenCalledWith("reject_spare_return", { p_return_id: "r1", p_reason: "Not brought in" })
  })

  it("D4 direct entry sends any item type with its reason and note", async () => {
    rpcResult = { data: "ret-1", error: null }
    const id = await createSpareReturn({
      orgId: "o1", technicianId: "t1", date: "2026-12-22",
      items: [{ itemType: "product", itemId: "p1", qty: 1, reason: "unused", note: null }, { itemType: "gift", itemId: "g1", qty: 2, reason: "damaged", note: "wet" }],
    })
    expect(id).toBe("ret-1")
    expect(rpc).toHaveBeenCalledWith("create_spare_return", {
      p_org_id: "o1", p_technician_id: "t1", p_date: "2026-12-22",
      p_items: [
        { item_type: "product", item_id: "p1", qty: 1, reason: "unused", note: null },
        { item_type: "gift", item_id: "g1", qty: 2, reason: "damaged", note: "wet" },
      ],
    })
  })

  it("a refusal is thrown, not swallowed", async () => {
    rpcResult = { error: { message: "receive_spare_return: this return request was rejected", code: "P0001" } }
    await expect(receiveSpareReturn({ returnId: "r1", staffSignUrl: "x", lines: [] })).rejects.toMatchObject({ message: expect.stringContaining("rejected") })
  })
})

describe("lists", () => {
  it("D4 a technician's holdings for direct entry include every item type (no spare-only filter), with names", async () => {
    tableData.technician_stock_levels = [
      { id: "a", item_type: "product", item_id: "p1", stock_qty: 1 },
      { id: "b", item_type: "spare", item_id: "s1", stock_qty: 4 },
    ]
    tableData.products = [{ id: "p1", name: "RO unit" }]
    tableData.spares = [{ id: "s1", name: "Filter", sku: "F1" }]
    const rows = await listTechnicianStock("o1", "t1")
    expect(calls.some((c) => c.table === "technician_stock_levels" && c.method === "eq" && c.args[0] === "item_type")).toBe(false)
    expect(rows.map((r) => r.spares?.name)).toEqual(["RO unit", "Filter"])
  })

  it("return lines get product / spare / gift names (no spares embed, which is null for products and gifts)", async () => {
    tableData.spare_returns = [{ id: "r1", status: "requested", spare_return_items: [{ id: "i1", item_type: "gift", item_id: "g1" }] }]
    tableData.gifts = [{ id: "g1", name: "Bottle" }]
    const rows = await listSpareReturns("o1")
    expect(rows[0].spare_return_items[0].item?.name).toBe("Bottle")
    expect(calls.find((c) => c.table === "spare_returns" && c.method === "select")?.args[0]).not.toContain("spares(")
  })

  it("open requests are read on their own (an old one never drops off past the newest 100); only they carry photos", async () => {
    tableData.spare_returns = [
      { id: "r2", status: "received", created_at: "2026-12-22T10:00", spare_return_items: [] },
      { id: "r1", status: "requested", created_at: "2026-12-01T10:00", spare_return_items: [] },
    ]
    const rows = await listSpareReturns("o1")
    expect(rows.map((r) => r.id)).toEqual(["r2", "r1"]) // merged once, newest first
    expect(calls).toContainEqual({ table: "spare_returns", method: "eq", args: ["status", "requested"] })
    expect(calls).toContainEqual({ table: "spare_returns", method: "limit", args: [100] })
    const selects = calls.filter((c) => c.table === "spare_returns" && c.method === "select").map((c) => String(c.args[0]))
    expect(selects.filter((sel) => sel.includes("photo_url"))).toHaveLength(1)
    expect(selects.some((sel) => sel.includes("spare_return_items(*)"))).toBe(false)
  })
})

describe("returnErrorKey", () => {
  it.each([
    ["receive_spare_return: your signature is required", "technicians.spares.errors.signRequired"],
    ["create_spare_return: cannot return 1 of Filter (held 5, already in open return requests 5)", "technicians.spares.returnErrors.overHeld"],
    ["spare return: the technician holds only 3 of Filter now, cannot take back 4", "technicians.spares.returnErrors.heldChanged"],
    ["create_spare_return: a damaged item needs a photo or a note", "technicians.spares.returnErrors.damagedNote"],
    ["create_spare_return: an item is listed twice with the same reason", "technicians.spares.returnErrors.duplicate"],
    ["reject_spare_return: a reason is required", "technicians.spares.returnErrors.rejectReason"],
    ["receive_spare_return: nothing received; reject the request instead", "technicians.spares.returnErrors.nothingReceived"],
    ["receive_spare_return: this return request was rejected", "technicians.spares.returnErrors.notWaiting"],
    ["reject_spare_return: this return is already received", "technicians.spares.returnErrors.notWaiting"],
    ["receive_spare_return: return 3f2a not found", "technicians.spares.returnErrors.notWaiting"],
    ["reject_spare_return: return 3f2a not found", "technicians.spares.returnErrors.notWaiting"],
    ["create_spare_return: technician not found", "technicians.spares.errors.technicianNotFound"],
    ["receive_spare_return: signature must be drawn in the app", "technicians.spares.errors.signRequired"],
    ["create_spare_return: item spare 3f is not a product, spare or gift of this business, or its quantity is not above 0 (qty 0)", "technicians.spares.errors.itemInactive"],
    ["boom", "technicians.spares.errors.saveFailed"],
  ])("%s -> %s", (message, key) => {
    expect(returnErrorKey({ message, code: "P0001" })).toBe(key)
  })

  it("every key used by the Returns tab exists in en and ta", () => {
    const get = (o: unknown, k: string) => k.split(".").reduce<unknown>((a, p) => (a as Record<string, unknown> | undefined)?.[p], o)
    const keys = [
      "overHeld", "heldChanged", "damagedNote", "duplicate", "rejectReason", "nothingReceived", "notWaiting",
    ].map((k) => `technicians.spares.returnErrors.${k}`).concat([
      "technicians.spares.incomingTitle", "technicians.spares.incomingEmpty", "technicians.spares.receiveReturn", "technicians.spares.rejectReturn",
      "technicians.spares.askedQty", "technicians.spares.receiveHint", "technicians.spares.staffSignTitle", "technicians.spares.rejectReason",
      "technicians.spares.noteRequired", "technicians.spares.returnReceived", "technicians.spares.freeToReturn", "technicians.spares.returnSource",
      "technicians.spares.returnByTechnician", "technicians.spares.returnByOffice",
      "technicians.spares.returnRejected", "technicians.spares.returnSaved", "technicians.spares.rejectReasonNeeded", "technicians.spares.openPhoto",
      "technicians.spares.returnLoadFailed", "technicians.spares.productGiftWarning", "technicians.spares.errors.technicianNotFound",
      "technician.returnStock.status.requested", "technician.returnStock.status.received", "technician.returnStock.status.rejected",
      "technician.returnStock.reasons.unused", "technician.returnStock.reasons.damaged",
      "notifications.types.return_requested", "notifications.types.return_damaged",
    ])
    for (const k of keys) {
      expect(typeof get(en, k), `en ${k}`).toBe("string")
      expect(typeof get(ta, k), `ta ${k}`).toBe("string")
    }
  })
})
