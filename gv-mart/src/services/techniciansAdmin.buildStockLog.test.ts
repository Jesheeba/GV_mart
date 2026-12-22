import { describe, expect, it } from "vitest"
import { buildStockLog, type SpareHandoverListItem, type SpareReturnListItem } from "./techniciansAdmin"

// Requirement 2 (2026-11-14 gap fix) — "who gave it" + dispute flagging must survive into
// the merged chronological log the admin Stock tab renders.
function makeHandover(overrides: Partial<SpareHandoverListItem> = {}): SpareHandoverListItem {
  return {
    id: "h1",
    org_id: "org1",
    technician_id: "t1",
    date: "2026-11-10",
    admin_sign_url: null,
    tech_sign_url: null,
    // Confirmed by default: only an accepted hand-over is in the log (stock moves on accept).
    status: "confirmed",
    given_by: "staff1",
    accepted_at: null,
    cancelled_at: null,
    cancelled_by: null,
    created_at: "2026-11-10T00:00:00Z",
    updated_at: "2026-11-10T00:00:00Z",
    technicians: { id: "t1", profiles: { full_name: "Ravi" } },
    given_by_profile: { full_name: "Admin Priya" },
    spare_handover_items: [
      {
        id: "i1",
        org_id: "org1",
        handover_id: "h1",
        spare_id: "s1",
        item_type: "spare",
        item_id: "s1",
        qty_given: 5,
        qty_returned: 0,
        received_qty: null,
        dispute_note: null,
        created_at: "2026-11-10T00:00:00Z",
        updated_at: "2026-11-10T00:00:00Z",
        item: { name: "RO Filter", sku: "RF-1" },
      },
    ],
    ...overrides,
  }
}

function makeReturn(overrides: Partial<SpareReturnListItem> = {}): SpareReturnListItem {
  return {
    id: "r1",
    org_id: "org1",
    technician_id: "t1",
    date: "2026-11-09",
    created_at: "2026-11-09T00:00:00Z",
    updated_at: "2026-11-09T00:00:00Z",
    technicians: { id: "t1", profiles: { full_name: "Ravi" } },
    spare_return_items: [
      { id: "ri1", org_id: "org1", return_id: "r1", spare_id: "s1", item_type: "spare", item_id: "s1", qty_returned: 2, created_at: "2026-11-09T00:00:00Z", spares: { name: "RO Filter", sku: "RF-1" } },
    ],
    ...overrides,
  }
}

describe("buildStockLog", () => {
  it("carries given_by_profile into givenByName for a hand-over entry", () => {
    const log = buildStockLog([makeHandover()], [])
    expect(log[0]).toMatchObject({ kind: "handover", givenByName: "Admin Priya", disputed: false })
  })

  it("falls back to null givenByName when given_by_profile is missing (pre-2026-11-14 rows)", () => {
    const log = buildStockLog([makeHandover({ given_by_profile: null })], [])
    expect(log[0]?.givenByName).toBeNull()
  })

  const line = (received_qty: number | null) => ({
    id: "i1", org_id: "org1", handover_id: "h1", spare_id: "s1", item_type: "spare" as const, item_id: "s1",
    qty_given: 5, qty_returned: 0, received_qty, dispute_note: null, created_at: "", updated_at: "", item: { name: "RO Filter", sku: "RF-1" },
  })

  it("flags disputed = true when the technician received less than given, and logs the received qty", () => {
    const log = buildStockLog([makeHandover({ status: "confirmed", spare_handover_items: [line(3)] })], [])
    expect(log[0]).toMatchObject({ disputed: true, items: [{ name: "RO Filter", qty: 3 }] })
  })

  it("does not flag disputed when the technician received everything given", () => {
    const log = buildStockLog([makeHandover({ status: "confirmed", spare_handover_items: [line(5)] })], [])
    expect(log[0]?.disputed).toBe(false)
  })

  it("leaves cancelled hand-overs out of the stock log (nothing moved)", () => {
    expect(buildStockLog([makeHandover({ status: "cancelled" })], [])).toEqual([])
  })

  it("B4/D6 leaves pending (not yet accepted) hand-overs out of the stock log (nothing moved yet)", () => {
    expect(buildStockLog([makeHandover({ status: "pending" })], [])).toEqual([])
  })

  it("does not flag disputed when received_qty is null on every item", () => {
    const log = buildStockLog([makeHandover()], [])
    expect(log[0]?.disputed).toBe(false)
  })

  it("a return entry always has givenByName null and disputed false", () => {
    const log = buildStockLog([], [makeReturn()])
    expect(log[0]).toMatchObject({ kind: "return", givenByName: null, disputed: false })
  })

  it("sorts newest-first across handovers and returns combined", () => {
    const log = buildStockLog([makeHandover({ date: "2026-11-10" })], [makeReturn({ date: "2026-11-09" })])
    expect(log.map((l) => l.kind)).toEqual(["handover", "return"])
  })
})
