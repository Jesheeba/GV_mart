import { beforeEach, describe, expect, it, vi } from "vitest"
import en from "@/lib/i18n/en.json"
import ta from "@/lib/i18n/ta.json"

// Technician stock 1.4 (build-docs/features/technician-stock.md, step D) — admin side: close a short-received
// hand-over line (resolve_handover_dispute), plain refusals, the ledger with every item type + Damaged.
let rpcResult: { data?: unknown; error: { message: string } | null } = { error: null }
const rpc = vi.fn(async (_fn: string, _args: Record<string, unknown>) => rpcResult)
let ledgerRows: unknown[] = []
const calls: { method: string; args: unknown[] }[] = []
function builder() {
  const b: Record<string, unknown> = {}
  for (const m of ["select", "eq", "order"]) {
    b[m] = (...args: unknown[]) => {
      calls.push({ method: m, args })
      return b
    }
  }
  b.then = (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => Promise.resolve({ data: ledgerRows, error: null }).then(ok, bad)
  return b
}
vi.mock("@/lib/supabase", () => ({
  supabase: { rpc: (f: string, a: Record<string, unknown>) => rpc(f, a), from: () => builder() },
}))

import { handoverErrorKey, isOpenDifference, listTechnicianSpareLedger, resolveHandoverDispute } from "./techniciansAdmin"

beforeEach(() => {
  vi.clearAllMocks()
  calls.length = 0
  rpcResult = { error: null }
  ledgerRows = []
})

describe("resolveHandoverDispute (step D dispute close)", () => {
  it("sends the line id and the note to resolve_handover_dispute", async () => {
    await resolveHandoverDispute({ itemId: "i1", note: "2 still in the warehouse" })
    expect(rpc).toHaveBeenCalledWith("resolve_handover_dispute", { p_item_id: "i1", p_note: "2 still in the warehouse" })
  })

  it("a refusal is thrown to the screen", async () => {
    rpcResult = { error: { message: "resolve_handover_dispute: this difference is already closed" } }
    await expect(resolveHandoverDispute({ itemId: "i1", note: "x" })).rejects.toMatchObject({ message: expect.stringContaining("already closed") })
  })
})

describe("isOpenDifference", () => {
  const line = (received_qty: number | null, resolved_at: string | null = null) => ({ qty_given: 5, received_qty, resolved_at })
  it("short and not closed -> open", () => expect(isOpenDifference(line(3))).toBe(true))
  it("edge: received 0 of 5 -> open", () => expect(isOpenDifference(line(0))).toBe(true))
  it("closed by the office -> not open", () => expect(isOpenDifference(line(3, "2026-12-22T10:00:00Z"))).toBe(false))
  it("received in full, or no figure yet -> not open", () => {
    expect(isOpenDifference(line(5))).toBe(false)
    expect(isOpenDifference(line(null))).toBe(false)
  })
})

describe("dispute refusals -> plain keys (not the generic 'no longer waiting')", () => {
  const cases: [string, string][] = [
    ["resolve_handover_dispute: this difference is already closed", "technicians.spares.disputeErrors.alreadyClosed"],
    ["resolve_handover_dispute: this line has no difference to close", "technicians.spares.disputeErrors.noDifference"],
    ["resolve_handover_dispute: a note is required", "technicians.spares.disputeErrors.noteRequired"],
    ["resolve_handover_dispute: note is too long (500 characters at most)", "technicians.spares.disputeErrors.noteTooLong"],
    ["resolve_handover_dispute: only master or operation_admin can close a difference", "technicians.spares.disputeErrors.notAllowed"],
    ["resolve_handover_dispute: hand-over line 123 not found", "technicians.spares.disputeErrors.notFound"],
    [
      "resolve_handover_dispute: this older hand-over moved the full quantity to the technician; take the missing part back with a return",
      "technicians.spares.disputeErrors.legacyFullMove",
    ],
  ]
  it.each(cases)("%s", (message, key) => expect(handoverErrorKey(new Error(message))).toBe(key))

  it("existing hand-over refusals keep their keys", () => {
    expect(handoverErrorKey(new Error("cancel_spare_handover: hand-over is already confirmed"))).toBe("technicians.spares.errors.notWaiting")
    expect(handoverErrorKey(new Error("create_spare_handover: your signature is required"))).toBe("technicians.spares.errors.signRequired")
  })

  it("every key used (dispute close, ledger, technician ledger) exists in en and ta", () => {
    const get = (o: unknown, k: string) => k.split(".").reduce<unknown>((a, p) => (a as Record<string, unknown> | undefined)?.[p], o)
    const keys = [
      ...cases.map(([, k]) => k),
      "technicians.spares.closeDifference", "technicians.spares.closeDifferenceTitle", "technicians.spares.closeDifferenceHint",
      "technicians.spares.closeDifferenceNote", "technicians.spares.differenceClosed", "technicians.spares.differenceClosedOn",
      "technicians.spares.ledgerDamaged", "technicians.spares.itemColumn",
      "technician.myStock.ledgerTitle", "technician.myStock.ledgerFailed", "technician.myStock.ledgerEmpty",
      "technician.myStock.kinds.handed_over", "technician.myStock.kinds.used", "technician.myStock.kinds.returned", "technician.myStock.kinds.damaged",
      "notifications.types.handover_pending", "common.retry",
      "technician.spareHandover.itemType.spare", "technician.spareHandover.itemType.product", "technician.spareHandover.itemType.gift",
    ]
    for (const k of keys) {
      expect(typeof get(en, k), `en ${k}`).toBe("string")
      expect(typeof get(ta, k), `ta ${k}`).toBe("string")
    }
  })

  it("the hand-over alert label says it waits for the technician", () => {
    expect(en.notifications.types.handover_pending).toBe("Hand-over waiting for technician")
  })
})

describe("listTechnicianSpareLedger (AC8, every item type + Damaged)", () => {
  it("reads the org's ledger rows, product / gift rows included, Damaged inside Returned", async () => {
    ledgerRows = [
      { org_id: "o", technician_id: "t1", profile_id: "p1", technician_name: "Ravi", spare_id: "p1", spare_name: "RO unit", spare_sku: null,
        item_type: "product", qty_handed_over: 2, qty_used: 0, qty_returned: 0, qty_damaged: 0, balance: 2 },
      { org_id: "o", technician_id: "t1", profile_id: "p1", technician_name: "Ravi", spare_id: "g1", spare_name: "Bottle", spare_sku: null,
        item_type: "gift", qty_handed_over: 2, qty_used: 0, qty_returned: 1, qty_damaged: 1, balance: 1 },
    ]
    const rows = await listTechnicianSpareLedger("o")
    expect(calls).toContainEqual({ method: "eq", args: ["org_id", "o"] })
    expect(rows.map((r) => r.item_type)).toEqual(["product", "gift"])
    for (const r of rows) {
      expect(r.qty_damaged).toBeLessThanOrEqual(r.qty_returned)
      expect(r.qty_handed_over - r.qty_used - r.qty_returned).toBe(r.balance)
    }
  })
})
