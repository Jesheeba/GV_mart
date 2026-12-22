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
        resolved_at: null,
        resolved_by: null,
        resolved_note: null,
        created_at: "2026-11-10T00:00:00Z",
        updated_at: "2026-11-10T00:00:00Z",
        item: { name: "RO Filter", sku: "RF-1" },
      },
    ],
    ...overrides,
  }
}

function returnLine(qty_returned: number, qty_received: number | null, reason: "unused" | "damaged" = "unused") {
  return {
    id: "ri1", org_id: "org1", return_id: "r1", spare_id: "s1", item_type: "spare" as const, item_id: "s1", qty_returned, qty_received,
    reason, note: null, photo_url: null, created_at: "2026-11-09T00:00:00Z", item: { name: "RO Filter", sku: "RF-1" },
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
    status: "received",
    requested_by_technician: false,
    request_key: null,
    received_by: "staff1",
    received_at: "2026-11-09T00:00:00Z",
    rejected_by: null,
    rejected_at: null,
    rejected_reason: null,
    tech_sign_url: null,
    staff_sign_url: null,
    technicians: { id: "t1", profiles: { full_name: "Ravi" } },
    spare_return_items: [returnLine(2, 2)],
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

  const line = (received_qty: number | null, resolved_at: string | null = null) => ({
    id: "i1", org_id: "org1", handover_id: "h1", spare_id: "s1", item_type: "spare" as const, item_id: "s1",
    qty_given: 5, qty_returned: 0, received_qty, dispute_note: null, created_at: "", updated_at: "", item: { name: "RO Filter", sku: "RF-1" },
    resolved_at, resolved_by: resolved_at ? "ops1" : null, resolved_note: resolved_at ? "counted" : null,
  })

  it("step D: a short line the office closed is no longer flagged, the received qty still logged", () => {
    const log = buildStockLog([makeHandover({ status: "confirmed", spare_handover_items: [line(3, "2026-12-22T10:00:00Z")] })], [])
    expect(log[0]).toMatchObject({ disputed: false, items: [{ name: "RO Filter", qty: 3 }] })
  })

  it("step D: one closed and one open short line -> still flagged", () => {
    const log = buildStockLog(
      [makeHandover({ status: "confirmed", spare_handover_items: [line(3, "2026-12-22T10:00:00Z"), { ...line(1), id: "i2" }] })],
      []
    )
    expect(log[0]?.disputed).toBe(true)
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

  it("step C: a requested (not yet received) or rejected return is left out of the log (nothing moved)", () => {
    expect(buildStockLog([], [makeReturn({ status: "requested" }), makeReturn({ id: "r2", status: "rejected" })])).toEqual([])
  })

  it("step C: a received return logs what the office received, not what was asked; a 0 line is left out", () => {
    const log = buildStockLog([], [makeReturn({ spare_return_items: [returnLine(3, 2), { ...returnLine(1, 0, "damaged"), id: "ri2" }] })])
    expect(log[0]?.items).toEqual([{ name: "RO Filter", qty: 2 }])
  })
})
