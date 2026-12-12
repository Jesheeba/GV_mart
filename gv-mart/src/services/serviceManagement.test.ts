import { describe, expect, it } from "vitest"
import type { ServiceOverview } from "./reportMappers"
import { categoryRows, comparisonRows, drillRows, mapServiceByProduct, sumRows, totalRow, type ServiceByProduct } from "./serviceManagement"

const DOM = "c-dom", ALK = "c-alk", OLD = "c-old", COM = "c-com"
const row = (o: Record<string, unknown>) => ({
  kind: "category", category_id: DOM, brand_id: "b1", brand: "Kent", model_id: "m1", model: "M1",
  calls: 0, completed: 0, pending: 0, cancelled: 0, rework: 0, amc: 0, warranty: 0, paid: 0,
  ftf_count: 0, ftf_base: 0, resolved: 0, resolution_hours_sum: 0, within_sla: 0,
  bills: 0, revenue: 0, net_revenue: 0, spare_cost: 0, missing_cost_lines: 0, ...o,
})
// mirrors the SQL rehearsal fixture (supabase/tests/report_service_by_product.test.sql)
const fixture: ServiceByProduct = mapServiceByProduct({
  sla_hours: 24,
  categories: [
    { id: ALK, name: "Alkaline RO", active: true },
    { id: COM, name: "Commercial RO", active: true },
    { id: DOM, name: "Domestic RO", active: true },
    { id: OLD, name: "Old line", active: false },
  ],
  rows: [
    row({ calls: 1, completed: 1, paid: 1, ftf_count: 1, ftf_base: 1, resolved: 1, resolution_hours_sum: 2, within_sla: 1, bills: 1, revenue: 1180, net_revenue: 1000, spare_cost: 400 }),
    row({ model_id: "m2", model: "M2", calls: 1, completed: 1, warranty: 1, ftf_base: 1, resolved: 1, resolution_hours_sum: 30, bills: 1, revenue: 500, net_revenue: 500, missing_cost_lines: 1 }),
    row({ brand_id: "b2", brand: "Aqua", model_id: "m3", model: "M3", calls: 1, pending: 1, amc: 1, bills: 1, revenue: 300, net_revenue: 300 }),
    row({ kind: "uncategorised", category_id: null, brand_id: "b2", brand: "Aqua", model_id: "m3", model: "M3", calls: 1, pending: 1 }),
    row({ kind: "unlisted", category_id: null, brand_id: null, brand: null, model_id: null, model: null, calls: 1, cancelled: 1, paid: 1 }),
    row({ kind: "none", category_id: null, brand_id: null, brand: null, model_id: null, model: null, calls: 1, pending: 1, rework: 1 }),
  ],
})

describe("service by product — category rows (AC4)", () => {
  const rows = categoryRows(fixture)

  it("lists active categories in the owner's order (Domestic RO first), hides switched-off ones with no activity, then the extra rows", () => {
    expect(rows.map((r) => r.name ?? r.kind)).toEqual(["Domestic RO", "Alkaline RO", "Commercial RO", "uncategorised", "unlisted", "none"])
  })

  it("keeps a switched-off category that had calls", () => {
    const d = { ...fixture, rows: [...fixture.rows, ...mapServiceByProduct({ rows: [row({ category_id: OLD, calls: 2 })] }).rows] }
    expect(categoryRows(d).map((r) => r.name)).toContain("Old line")
  })

  it("Domestic RO sums its three brand/model rows and derives rates like the headline", () => {
    const dom = rows[0]
    expect(dom).toMatchObject({ calls: 3, completed: 2, pending: 1, revenue: 1980, bills: 3, spareCost: 400, missingCostLines: 1 })
    expect(dom.ftfPct).toBe(50) // 1 of 2
    expect(dom.avgResolutionHours).toBe(16) // (2 + 30) / 2
    expect(dom.withinSlaPct).toBe(50) // 1 within SLA of 2 completed
    expect(dom.grossMargin).toBe(77.8) // (1800 − 400) / 1800
    expect(dom.avgBill).toBe(660)
    expect(dom.callShare).toBe(50) // 3 of 6 calls
    expect(dom.revenueShare).toBe(100)
  })

  it("zero-activity category shows zeros and null rates, never NaN", () => {
    const alk = rows[1]
    expect(alk).toMatchObject({ calls: 0, revenue: 0, ftfPct: null, avgBill: null, grossMargin: null, avgResolutionHours: null, withinSlaPct: null, callShare: 0 })
  })

  it("every column of the rows adds up to the total row", () => {
    const total = totalRow(fixture)
    const summed = sumRows(rows)
    for (const k of ["calls", "completed", "pending", "cancelled", "rework", "amc", "warranty", "paid", "bills", "revenue", "netRevenue", "spareCost", "missingCostLines"] as const) {
      expect(summed[k], k).toBe(total[k])
    }
    expect(total.calls).toBe(6)
  })

  it("a category id missing from the list still counts (under uncategorised), so totals reconcile", () => {
    const d = { ...fixture, rows: [...fixture.rows, ...mapServiceByProduct({ rows: [row({ category_id: "ghost", calls: 4 })] }).rows] }
    expect(sumRows(categoryRows(d)).calls).toBe(totalRow(d).calls)
    expect(categoryRows(d).find((r) => r.kind === "uncategorised")?.calls).toBe(5)
  })

  it("empty period: active categories with zeros, no extra rows", () => {
    const d = { ...fixture, rows: [] }
    expect(categoryRows(d).map((r) => r.kind)).toEqual(["category", "category", "category"])
    expect(totalRow(d)).toMatchObject({ calls: 0, revenue: 0, ftfPct: null, avgBill: null })
  })
})

describe("service by product — brand → model drill (AC6)", () => {
  it("Domestic RO: Kent (2 calls, M1 + M2) then Aqua (1 call, M3); models sum to the brand", () => {
    const brands = drillRows(fixture, DOM)
    expect(brands.map((b) => [b.name, b.calls])).toEqual([["Kent", 2], ["Aqua", 1]])
    expect(brands[0].models.map((m) => m.name)).toEqual(["M1", "M2"])
    expect(sumRows(brands[0].models).revenue).toBe(brands[0].revenue)
    expect(sumRows(brands).calls).toBe(categoryRows(fixture)[0].calls)
  })

  it("uncategorised drills into its own rows", () => {
    expect(drillRows(fixture, "uncategorised").map((b) => b.name)).toEqual(["Aqua"])
  })

  it("empty category gives no brands", () => {
    expect(drillRows(fixture, ALK)).toEqual([])
  })
})

describe("mapServiceByProduct — bad input", () => {
  it("null / missing fields map to empty lists and zeros; unknown kind becomes 'none'", () => {
    expect(mapServiceByProduct(null)).toEqual({ slaHours: 24, categories: [], rows: [] })
    const m = mapServiceByProduct({ rows: [{ kind: "weird", calls: "3", revenue: null }] })
    expect(m.rows[0]).toMatchObject({ kind: "none", calls: 3, revenue: 0, brand: null })
  })
})

const overview = (o: Partial<ServiceOverview> & { total?: number; completed?: number; ftf?: number; rework?: number }): ServiceOverview => ({
  revenue: 0, netRevenue: 0, bills: 0, avgCallValue: null, grossProfit: 0, grossMarginPct: null, canSeeCosts: true, operatingCosts: 0,
  netProfit: 0, netMarginPct: null, avgCostPerCall: null, spareCost: 0, spareCostPct: null, missingCostCount: 0, discount: 0, discountPct: null,
  labour: 0, avgResolutionHours: null, resolvedWithinSlaPct: null, slaHours: 24,
  calls: { total: o.total ?? 0, completed: o.completed ?? 0, pending: 0, cancelled: 0, converted: 0, notYetDue: 0, open: 0, assigned: 0, inProgress: 0, overdue: 0, rework: 0, amc: 0, warranty: 0, paid: 0, otherTypes: 0, ftf: 0 },
  callPct: { completed: null, pending: null, cancelled: null, rework: o.rework ?? null, overdue: null, amc: null, warranty: null, paid: null, ftf: o.ftf ?? null },
  ...o,
})

describe("comparison table (AC7)", () => {
  it("amounts compare in %, percentages in points; rework and resolution time are lower-is-better", () => {
    const cur = overview({ total: 12, completed: 10, revenue: 15000, ftf: 60, rework: 5, avgResolutionHours: 10 })
    const prev = overview({ total: 10, completed: 8, revenue: 10000, ftf: 50, rework: 10, avgResolutionHours: 20 })
    const rows = Object.fromEntries(comparisonRows(cur, prev).map((r) => [r.key, r]))
    expect(rows.calls.growth).toEqual({ kind: "pct", value: 20 })
    expect(rows.revenue.growth).toEqual({ kind: "pct", value: 50 })
    expect(rows.ftfPct.growth).toEqual({ kind: "pp", value: 10 })
    expect(rows.reworkPct).toMatchObject({ lowerIsBetter: true, growth: { kind: "pp", value: -5 } })
    expect(rows.avgResolution).toMatchObject({ lowerIsBetter: true, growth: { kind: "pct", value: -50 } })
  })

  it("compared period with no calls and no bills: no prev values, growth 'noData'", () => {
    const rows = comparisonRows(overview({ total: 3, revenue: 900 }), overview({}))
    expect(rows.every((r) => r.prev === null && r.growth.kind === "noData")).toBe(true)
  })

  it("no compared period at all", () => {
    expect(comparisonRows(overview({ total: 1 }), undefined).every((r) => r.growth.kind === "noData")).toBe(true)
  })
})
