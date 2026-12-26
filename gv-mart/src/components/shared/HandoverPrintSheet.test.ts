import { describe, expect, it } from "vitest"
import { handoverPrintItems } from "./HandoverPrintSheet"

// Technician stock 1.1 — the signed receipt must show what the technician accepted, not only what was handed over.
const line = (id: string, qty_given: number, received_qty: number | null) => ({ id, qty_given, received_qty, item: { name: `Item ${id}`, sku: null } })

describe("handoverPrintItems", () => {
  it("confirmed hand-over: carries received qty per line (short accept prints Received)", () => {
    expect(handoverPrintItems({ status: "confirmed", spare_handover_items: [line("a", 4, 3), line("b", 2, 2)] })).toEqual([
      { id: "a", name: "Item a", sku: null, qty: 4, receivedQty: 3 },
      { id: "b", name: "Item b", sku: null, qty: 2, receivedQty: 2 },
    ])
  })

  it("pending hand-over: no received qty (nothing signed for yet, even if an old report set one)", () => {
    expect(handoverPrintItems({ status: "pending", spare_handover_items: [line("a", 4, 1)] })[0].receivedQty).toBeNull()
  })

  it("missing item name prints ?", () => {
    expect(handoverPrintItems({ status: "confirmed", spare_handover_items: [{ id: "x", qty_given: 1, received_qty: 1, item: null }] })[0].name).toBe("?")
  })
})
