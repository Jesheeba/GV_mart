import { describe, expect, it } from "vitest"
import { mapServiceOverview } from "@/services/reportMappers"
import { parsePrimaryFilter } from "@/lib/ticketFilters"
import { exportRows, serviceLink, statusChips } from "./serviceOverview"

const overview = mapServiceOverview({
  calls: {
    amc: 2, open: 2, paid: 4, total: 10, rework: 1, overdue: 1, pending: 4, assigned: 1, ftf_base: 4, warranty: 2, cancelled: 1,
    completed: 4, converted: 1, ftf_count: 1, sla_hours: 24, in_progress: 1, not_yet_due: 0, other_types: 2, resolved_within_sla: 3,
    avg_resolution_hours: 8.8,
  },
  money: { gst: 243, bills: 2, labour: 700, revenue: 1993, discount: 150, subtotal: 1900, spare_cost: 600, net_revenue: 1750, missing_cost_count: 1 },
  operating_costs: 11000,
  can_see_costs: true,
})

describe("service overview links (acceptance criterion 7: figures open the filtered Service page)", () => {
  it("builds Service page URLs the list page understands", () => {
    expect(serviceLink("overdue")).toBe("/admin/service?filter=overdue")
    expect(serviceLink(null, true)).toBe("/admin/service?rework=1")
    for (const f of ["pending", "completed", "cancelled", "overdue"] as const) {
      const q = new URL(serviceLink(f), "http://x").searchParams
      expect(parsePrimaryFilter(q.get("filter"))).toBe(f)
    }
  })

  it("every status chip but 'converted' links to a filter; counts come from the report", () => {
    const chips = statusChips(overview)
    expect(chips.map((c) => c.key)).toEqual(["open", "assigned", "inProgress", "pending", "completed", "cancelled", "overdue", "rework", "converted"])
    expect(chips.filter((c) => !c.to).map((c) => c.key)).toEqual(["converted"])
    expect(Object.fromEntries(chips.map((c) => [c.key, c.count]))).toEqual({
      open: 2, assigned: 1, inProgress: 1, pending: 4, completed: 4, cancelled: 1, overdue: 1, rework: 1, converted: 1,
    })
  })

  it("chips have no counts before data loads", () => {
    expect(statusChips(undefined).every((c) => c.count === undefined)).toBe(true)
  })
})

describe("service overview CSV (acceptance criterion 8)", () => {
  const rows = exportRows(overview, (k) => k)

  it("has one row per tile with value and percent", () => {
    expect(rows).toHaveLength(21)
    expect(rows.every((r) => r.length === 3)).toBe(true)
    expect(rows.find((r) => r[0] === "revenue")).toEqual(["revenue", 1993, ""])
    expect(rows.find((r) => r[0] === "ftf")).toEqual(["ftf", 1, 25])
    expect(rows.find((r) => r[0] === "netProfit")).toEqual(["netProfit", -9850, -562.9])
  })

  it("non-master export leaves expense figures blank instead of 0", () => {
    const nm = exportRows(mapServiceOverview({ ...structuredClone(rowsSource()), operating_costs: null, can_see_costs: false }), (k) => k)
    expect(nm.find((r) => r[0] === "netProfit")).toEqual(["netProfit", "", ""])
    expect(nm.find((r) => r[0] === "avgCostPerCall")).toEqual(["avgCostPerCall", "", ""])
  })
})

function rowsSource() {
  return {
    calls: {
      amc: 0, open: 0, paid: 0, total: 1, rework: 0, overdue: 0, pending: 0, assigned: 0, ftf_base: 1, warranty: 0, cancelled: 0,
      completed: 1, converted: 0, ftf_count: 1, sla_hours: 24, in_progress: 0, not_yet_due: 0, other_types: 1, resolved_within_sla: 1,
      avg_resolution_hours: 2,
    },
    money: { gst: 0, bills: 1, labour: 100, revenue: 100, discount: 0, subtotal: 100, spare_cost: 0, net_revenue: 100, missing_cost_count: 0 },
  }
}
