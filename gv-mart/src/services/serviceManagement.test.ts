import { describe, expect, it } from "vitest"
import type { ServiceOverview } from "./reportMappers"
import {
  allocate, categoryRows, comparisonRows, completionAgeing, drillRows, headlineExtras, mapServiceByProduct, mapServiceDashboard,
  costPerCompleted, pendingAgeing, productMoney, sumRows, totalRow, typeRows, type ServiceByProduct,
} from "./serviceManagement"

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

// ── Service Management dashboard, phase 1 (feature doc §Phase 1 acceptance criteria P1-*) ─────────────────────
// mirrors the SQL rehearsal fixture (supabase/tests/report_service_dashboard.test.sql), period 15–20 Jan 2026
const dash = (o: Record<string, unknown> = {}) => mapServiceDashboard({
  groups: [
    { grp: "paid", calls: 3, completed: 2, cancelled: 1, ftf_count: 2, ftf_base: 2, resolved: 2, resolution_hours_sum: 77, age_d0: 1, age_d3_4: 1,
      responded: 2, response_hours_sum: 74, work_minutes: 105, work_calls: 2, on_time: 1, on_time_base: 1, rated_calls: 1, rating_n: 1, rating_stars: 5,
      bills: 1, revenue: 1180, net_revenue: 1000, spare_cost: 400, discount: 100, gift_cost: 50, outstanding: 180 },
    { grp: "warranty", calls: 1, completed: 1, ftf_base: 1, resolved: 1, resolution_hours_sum: 30, age_d1: 1, responded: 1, response_hours_sum: 0.5,
      work_minutes: 90, work_calls: 1, on_time_base: 1, rated_calls: 1, rating_n: 1, rating_stars: 3, bills: 1, spare_cost: 150 },
    { grp: "amc", calls: 1, pending: 1, pend_d7p: 1 },
    { grp: "rework", calls: 1, pending: 1, rework: 1, pend_d7p: 1 },
    { grp: "other" },
  ],
  company_revenue: 3180, technician_salary: 3000, travel_cost: 250, can_see_costs: true, ...o,
})

describe("allocate — costs split to the paisa", () => {
  it("shares add back exactly; left-over goes to the heaviest weight", () => {
    expect(allocate(100, [1, 1, 1])).toEqual([33.34, 33.33, 33.33])
    expect(allocate(3250, [2, 1, 0]).reduce((a, b) => a + b, 0)).toBe(3250)
  })
  it("all-zero weights or zero amount allocate nothing", () => {
    expect(allocate(500, [0, 0])).toEqual([0, 0])
    expect(allocate(0, [1, 2])).toEqual([0, 0])
  })
})

describe("P1-1B/1C type rows (Paid / Warranty / AMC / Rework / Other)", () => {
  const { rows, total, unallocated } = typeRows(dash())
  const paid = rows[0], war = rows[1]
  it("order and keys", () => expect(rows.map((r) => r.key)).toEqual(["paid", "warranty", "amc", "rework", "other"]))
  it("1B: technician salary and travel split by completed calls (2:1), service cost = spares + both shares", () => {
    expect(paid.technicianCost).toBe(2000)
    expect(war.technicianCost).toBe(1000)
    expect(paid.serviceCost).toBe(400 + 2000 + 166.67)
    expect(war.serviceCost).toBe(150 + 1000 + 83.33)
    expect(paid.avgSpareCost).toBe(200)
    expect(paid.avgServiceCost).toBe(1283.34)
    expect(unallocated).toBe(false)
  })
  it("total row carries the full costs and reconciles with the rows", () => {
    expect(total.serviceCost).toBe(550 + 3000 + 250)
    expect(rows.reduce((a, r) => a + (r.serviceCost ?? 0), 0)).toBeCloseTo(3800, 2)
    expect(total.grossProfit).toBe(1000 - 550)
    expect(total.netProfit).toBe(1000 - 3800)
  })
  it("1C: response, work time, feedback, rating, FTF, on time, same day", () => {
    expect(paid.avgResponseHours).toBe(37)
    expect(paid.workHours).toBe(1.8)
    expect(paid.avgWorkHours).toBe(0.9)
    expect(paid.workShare).toBe(53.8)
    expect(paid.feedbackRate).toBe(50)
    expect(paid.rating).toBe(5)
    expect(total.rating).toBe(4)
    expect(paid.ftfPct).toBe(100)
    expect(war.onTimePct).toBe(0)
    expect(paid.sameDayPct).toBe(50)
    expect(total.within2Pct).toBe(66.7)
  })
  it("empty group: nulls, not zeros, for averages and rates", () => {
    const other = rows[4]
    expect(other).toMatchObject({ calls: 0, completionPct: null, avgResponseHours: null, rating: null, sameDayPct: null, avgServiceCost: null })
  })
  it("costs hidden (non-master): technician/service cost and net profit are null; gross profit still shown", () => {
    const r = typeRows(dash({ technician_salary: null, travel_cost: null, can_see_costs: false }))
    expect(r.total).toMatchObject({ technicianCost: null, serviceCost: null, netProfit: null, grossProfit: 450 })
  })
  it("no completed call: costs stay in the total only and are flagged unallocated", () => {
    const d = mapServiceDashboard({ groups: [{ grp: "paid", calls: 2, pending: 2 }], technician_salary: 900, travel_cost: 0, can_see_costs: true })
    const r = typeRows(d)
    expect(r.unallocated).toBe(true)
    expect(r.rows[0].technicianCost).toBe(0)
    expect(r.total.serviceCost).toBe(900)
  })
})

describe("P1-01 sheet 1/2 extras", () => {
  it("service revenue share of GV Mart revenue; gifts, discounts, outstanding as % of service revenue", () => {
    expect(headlineExtras(dash())).toEqual({
      revenueShareOfCompany: 37.1, giftCost: 50, giftPct: 4.2, discount: 100, discountPct: 8.5, outstanding: 180, outstandingPct: 15.3,
    })
  })
  it("no revenue: percentages are null, not 0 or NaN", () => {
    const e = headlineExtras(mapServiceDashboard({ groups: [], company_revenue: 0 }))
    expect(e).toMatchObject({ revenueShareOfCompany: null, giftPct: null, outstandingPct: null })
  })
})

describe("P1-03 ageing", () => {
  it("completion ageing buckets are shares of the row's completed calls", () => {
    const paid = typeRows(dash()).rows[0]
    expect(completionAgeing(paid).map((b) => b.pct)).toEqual([50, 0, 0, 50, 0, 0])
  })
  it("pending ageing totals the groups; shares of all pending calls", () => {
    expect(pendingAgeing(dash()).find((b) => b.key === "d7p")).toEqual({ key: "d7p", calls: 2, pct: 100 })
  })
})

describe("P1-02 product money columns", () => {
  it("salary + travel at one rate per completed call (3250 ÷ 3); service cost, GP and net margin", () => {
    const rate = costPerCompleted(dash())!
    expect(productMoney({ ...sumRows([]), completed: 2, spareCost: 400, netRevenue: 1000 }, rate)).toEqual({ serviceCost: 2566.67, grossProfit: 600, netMargin: -156.7 })
    expect(productMoney({ ...sumRows([]), completed: 0, spareCost: 150 }, rate)).toEqual({ serviceCost: 150, grossProfit: -150, netMargin: null })
  })
  it("costs hidden: rate null, service cost and net margin null; nothing completed: rate 0", () => {
    expect(costPerCompleted(dash({ technician_salary: null, can_see_costs: false }))).toBeNull()
    expect(costPerCompleted(undefined)).toBeNull()
    expect(productMoney({ ...sumRows([]), completed: 1 }, null)).toMatchObject({ serviceCost: null, netMargin: null })
    expect(costPerCompleted(mapServiceDashboard({ groups: [], technician_salary: 10, travel_cost: 0, can_see_costs: true }))).toBe(0)
  })
  it("category rows carry completed / pending / rework %", () => {
    const dom = categoryRows(fixture).find((r) => r.key === DOM)!
    expect(dom).toMatchObject({ completedPct: 66.7, pendingPct: 33.3, reworkPct: 0 })
  })
})

describe("mapServiceDashboard — bad input", () => {
  it("null maps to five zero groups and hidden costs", () => {
    const d = mapServiceDashboard(null)
    expect(d.groups.map((g) => g.grp)).toEqual(["paid", "warranty", "amc", "rework", "other"])
    expect(d.groups.every((g) => g.calls === 0 && g.revenue === 0)).toBe(true)
    expect(d).toMatchObject({ technicianSalary: null, travelCost: null, canSeeCosts: false, companyRevenue: 0 })
  })
  it("string numbers are read; can_see_costs without a salary value counts as hidden", () => {
    const d = mapServiceDashboard({ groups: [{ grp: "paid", calls: "4" }], can_see_costs: true })
    expect(d.groups[0].calls).toBe(4)
    expect(d.canSeeCosts).toBe(false)
  })
})

describe("comparison table — same-day row from the dashboards", () => {
  it("same-day % compares in points", () => {
    const cur = overview({ total: 4, revenue: 100 })
    const prev = overview({ total: 2, revenue: 50 })
    const rows = Object.fromEntries(comparisonRows(cur, prev, dash(), mapServiceDashboard({ groups: [{ grp: "paid", resolved: 4, age_d0: 1 }] })).map((r) => [r.key, r]))
    expect(rows.sameDayPct).toMatchObject({ cur: 33.3, prev: 25, growth: { kind: "pp", value: 8.3 } })
  })
})
