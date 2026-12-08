import { describe, expect, it } from "vitest"
import { mapServiceOverview } from "@/services/reportMappers"
import en from "@/lib/i18n/en.json"
import ta from "@/lib/i18n/ta.json"
import { parsePrimaryFilter } from "@/lib/ticketFilters"
import { exportRows, serviceLink } from "./serviceOverview"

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

describe("owner 2026-12-08: no bills / no completed calls says why instead of a bare dash", () => {
  it("averages are empty (not 0) when there is nothing to divide by", () => {
    const src = structuredClone(rowsSource())
    src.money = { ...src.money, bills: 0, revenue: 0, net_revenue: 0, subtotal: 0, labour: 0 }
    src.calls = { ...src.calls, completed: 0, ftf_base: 0, ftf_count: 0 }
    const d = mapServiceOverview({ ...src, operating_costs: 0, can_see_costs: true })
    expect(d.bills).toBe(0)
    expect(d.avgCallValue).toBeNull()
    expect(d.calls.completed).toBe(0)
    expect(d.avgCostPerCall).toBeNull()
  })
  it.each([en, ta])("noBillsYet + noCompletedYet text exists", (dict) => {
    const so = (dict as unknown as { reports: { serviceOverview: Record<string, string> } }).reports.serviceOverview
    expect(so.noBillsYet).toBeTruthy()
    expect(so.noCompletedYet).toBeTruthy()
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
