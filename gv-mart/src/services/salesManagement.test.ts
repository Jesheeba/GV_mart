// Sales Management dashboard — tests mapped to build-docs/features/sales-management-dashboard.md (AC = acceptance
// criterion). The SQL side (AC3–AC10 figures) is covered by the rehearsal; these cover the mapping and screen rules.
import { describe, expect, it } from "vitest"
import en from "@/lib/i18n/en.json"
import ta from "@/lib/i18n/ta.json"
import {
  DEFAULT_CATEGORY_ORDER, PILLARS, avg, categoryRows, discountPct, formatRupees, formatRupeesShort, growth, mapDrill, mapMonthly, mapSalesManagement,
  marginRanking, niceTicks, pctOf, pillarRows, yoyRows, type SalesManagement,
} from "./salesManagement"

/** The rehearsal fixture's master result (20270213100000 rehearsal, 33/33), as the RPC returns it. */
const rpc = () => ({
  can_see_costs: true,
  totals: { revenue: 58800, invoices: 8, avg_invoice: 7350, covered_revenue: 22800, uncovered_bills: 2, uncovered_revenue: 36000,
    gross_profit: 10850, gross_margin: 47.6, expenses: 4000, net_profit: 6850, net_margin: 30.0 },
  pillars: [
    { pillar: "product", revenue: 54000, bills: 4, qty: 4, uncovered_bills: 2, gross_margin: 38.9 },
    { pillar: "spare", revenue: 1500, bills: 1, qty: 3, uncovered_bills: 0, gross_margin: 60.0 },
    { pillar: "service", revenue: 800, bills: 1, qty: 1, uncovered_bills: 0, gross_margin: 87.5 },
    { pillar: "amc", revenue: 2000, bills: 1, qty: 1, uncovered_bills: 0, gross_margin: null },
    { pillar: "rent", revenue: 500, bills: 1, qty: 1, uncovered_bills: 0, gross_margin: null },
  ],
  categories: [
    { id: "c-com", name: "Commercial RO", qty: 1, revenue: 30000, missing_cost_lines: 1, gross_margin: null },
    { id: "c-dom", name: "Domestic RO", qty: 2, revenue: 15000, missing_cost_lines: 1, gross_margin: 40.0 },
    { id: "c-uv", name: "UV / Non-RO Filter", qty: 0, revenue: 0, missing_cost_lines: 0, gross_margin: null },
    { id: "c-alk", name: "alkaline ro", qty: 0, revenue: 0, missing_cost_lines: 0, gross_margin: null },
    { id: null, name: null, qty: 1, revenue: 8000, missing_cost_lines: 0, gross_margin: 37.5 },
  ],
  products: [
    { product_id: "p3", name: "P3", brand: "Aqua", model: "M3", category: "Commercial RO", qty: 1, revenue: 30000, gross_margin: null },
    { product_id: "p1", name: "P1", brand: "Kent", model: "M1", category: "Domestic RO", qty: 1, revenue: 10000, gross_margin: 40.0 },
    { product_id: "p4", name: "P4", brand: "Aqua", model: "M3", category: null, qty: 1, revenue: 8000, gross_margin: 37.5 },
    { product_id: "p2", name: "P2", brand: "Kent", model: "M2", category: "Domestic RO", qty: 1, revenue: 5000, gross_margin: null },
  ],
  leakage: { discount: 1200, discounted_bills: 2, gifts: 2, gift_cost: 250, gifts_missing_cost: 1, returns: 1, return_value: 9000,
    outstanding: 7000, outstanding_bills: 2, outstanding_customers: 2, overdue: 2000, overdue_customers: 1 },
})
const report = (over: (r: ReturnType<typeof rpc>) => void = () => {}): SalesManagement => {
  const r = rpc()
  over(r)
  return mapSalesManagement(r as unknown as Record<string, unknown>)
}

describe("mapSalesManagement", () => {
  it("maps snake_case to the screen model, keeps nulls as null (no fake 0)", () => {
    const r = report()
    expect(r.totals).toMatchObject({ revenue: 58800, invoices: 8, avgInvoice: 7350, grossProfit: 10850, grossMargin: 47.6, netMargin: 30 })
    expect(r.pillars.map((p) => p.pillar)).toEqual([...PILLARS])
    expect(r.pillars[3].grossMargin).toBeNull()
    expect(r.categories[4]).toEqual({ id: null, name: null, qty: 1, revenue: 8000, missingCostLines: 0, grossMargin: 37.5 })
    expect(r.leakage.overdue).toBe(2000)
  })

  it("AC10 non-master: cost fields null, products null, outstanding null", () => {
    const r = report((x) => {
      x.can_see_costs = false
      Object.assign(x.totals, { covered_revenue: null, gross_profit: null, gross_margin: null, expenses: null, net_profit: null, net_margin: null })
      ;(x as Record<string, unknown>).products = null
      Object.assign(x.leakage, { gift_cost: null, outstanding: null, outstanding_bills: null, outstanding_customers: null, overdue: null, overdue_customers: null })
    })
    expect(r.canSeeCosts).toBe(false)
    expect(r.totals.grossProfit).toBeNull()
    expect(r.products).toBeNull()
    expect(r.leakage.outstanding).toBeNull()
    expect(marginRanking(r.products)).toEqual({ high: [], low: [] })
  })
})

describe("calculation rules (docx §10)", () => {
  it("pctOf: one decimal; null when the base is 0 or negative (never NaN / ∞)", () => {
    expect(pctOf(1, 3)).toBe(33.3)
    expect(pctOf(5, 0)).toBeNull()
    expect(pctOf(5, -10)).toBeNull()
    expect(pctOf(null, 10)).toBeNull()
  })
  it("avg: null for an average of nothing", () => {
    expect(avg(54000, 4)).toBe(13500)
    expect(avg(100, 0)).toBeNull()
  })
  it("AC8 discount % is of pre-discount sales (revenue + discount)", () => {
    expect(discountPct(1200, 58800)).toBe(2)
    expect(discountPct(0, 0)).toBeNull()
  })
  it("layout: money shows whole rupees, Indian grouping, real minus sign", () => {
    expect(formatRupees(53498)).toBe("₹53,498")
    expect(formatRupees(6192.76)).toBe("₹6,193")
    expect(formatRupees(1234567.4)).toBe("₹12,34,567")
    expect(formatRupees(-1500)).toBe("−₹1,500")
    expect(formatRupees(0)).toBe("₹0")
  })
  it("layout: chart axis labels are short whole rupees, lakh and crore", () => {
    expect(formatRupeesShort(53498)).toBe("₹53,498")
    expect(formatRupeesShort(120000)).toBe("₹1.2L")
    expect(formatRupeesShort(5000000)).toBe("₹50L")
    expect(formatRupeesShort(34500000)).toBe("₹3.5Cr")
    expect(formatRupeesShort(-250000)).toBe("−₹2.5L")
  })
  it("layout: chart ticks are round numbers from 0 that reach the max", () => {
    expect(niceTicks(0, 53498)).toEqual([0, 20000, 40000, 60000])
    expect(niceTicks(0, 5000000)).toEqual([0, 2000000, 4000000, 6000000])
    expect(niceTicks(0, 1000)).toEqual([0, 250, 500, 750, 1000])
    expect(niceTicks(-1000, 3000)).toEqual([-1000, 0, 1000, 2000, 3000])
    expect(niceTicks(0, 0)).toEqual([0])
  })
})

describe("AC3 pillar table", () => {
  it("contributions add up to 100% (±0.1); avg bill and qty average per pillar", () => {
    const rows = pillarRows(report())
    const sum = rows.reduce((s, r) => s + (r.contribution ?? 0), 0)
    expect(Math.abs(sum - 100)).toBeLessThanOrEqual(0.1 + 1e-9)
    expect(rows[0]).toMatchObject({ avgBill: 13500, qtyAvg: 13500, contribution: 91.8 })
    expect(rows[1]).toMatchObject({ qtyAvg: 500 })
  })
  it("pillar revenues add up to total revenue", () => {
    const r = report()
    expect(r.pillars.reduce((s, p) => s + p.revenue, 0)).toBe(r.totals.revenue)
  })
})

describe("AC5 category table", () => {
  it("owner's default order (case-insensitive), unlisted A–Z after, uncategorised then other items last", () => {
    const rows = categoryRows(report())
    expect(rows.map((r) => r.key)).toEqual(["c-dom", "c-alk", "c-com", "c-uv", "uncategorised", "other"])
    expect(DEFAULT_CATEGORY_ORDER.indexOf("Domestic RO")).toBe(0)
  })
  it("adds an 'other items on product bills' row so categories reconcile with the Product pillar", () => {
    const r = report()
    const rows = categoryRows(r)
    const other = rows.find((c) => c.kind === "other")!
    expect(other.revenue).toBe(1000)
    expect(rows.reduce((s, c) => s + c.revenue, 0)).toBe(r.pillars[0].revenue)
  })
  it("no other-items row when categories already add up", () => {
    const rows = categoryRows(report((x) => { x.pillars[0].revenue = 53000 }))
    expect(rows.some((c) => c.kind === "other")).toBe(false)
  })
  it("share % is of total company revenue; zero-sale categories listed with avg —", () => {
    const rows = categoryRows(report())
    expect(rows.find((c) => c.key === "c-com")!.share).toBe(51)
    expect(rows.find((c) => c.key === "c-alk")).toMatchObject({ revenue: 0, avgValue: null, share: 0 })
  })
})

describe("high & low margin ranking", () => {
  it("only products with a known margin; a product is never in both lists", () => {
    const { high, low } = marginRanking(report().products)
    expect(high.map((p) => p.productId)).toEqual(["p1", "p4"])
    expect(low).toEqual([])
  })
  it("top n by margin, bottom n from the rest, lowest first", () => {
    const products = Array.from({ length: 12 }, (_, i) => ({ productId: `p${i}`, name: `P${i}`, brand: null, model: null, category: null, qty: 1, revenue: 100, grossMargin: i * 5 }))
    const { high, low } = marginRanking(products, 5)
    expect(high.map((p) => p.grossMargin)).toEqual([55, 50, 45, 40, 35])
    expect(low.map((p) => p.grossMargin)).toEqual([0, 5, 10, 15, 20])
  })
  it("zero-revenue products are left out (margin of nothing)", () => {
    const { high } = marginRanking([{ productId: "x", name: "X", brand: null, model: null, category: null, qty: 0, revenue: 0, grossMargin: 50 }])
    expect(high).toEqual([])
  })
})

describe("AC9 growth and year-on-year", () => {
  it("growth % = (cur − prev) ÷ prev × 100, one decimal; margins in points", () => {
    expect(growth(50, 40, true)).toEqual({ kind: "pct", value: 25 })
    expect(growth(30, 40, true)).toEqual({ kind: "pct", value: -25 })
    expect(growth(35, 30, true, true)).toEqual({ kind: "pp", value: 5 })
  })
  it("no bills in the compared period → 'noData', never 0% or ∞", () => {
    expect(growth(50, 0, false)).toEqual({ kind: "noData" })
    expect(growth(50, 0, true)).toEqual({ kind: "none" })
    expect(growth(null, 10, true)).toEqual({ kind: "none" })
  })
  it("yoy rows: revenue, five pillars, GP, NP, GM, NM — in the docx order", () => {
    const rows = yoyRows(report(), report())
    expect(rows.map((r) => r.key)).toEqual(["revenue", "product", "spare", "service", "amc", "rent", "grossProfit", "netProfit", "grossMargin", "netMargin"])
    expect(rows.every((r) => r.growth.kind === "pct" || r.growth.kind === "pp" || r.growth.kind === "none")).toBe(true)
    expect(rows.find((r) => r.key === "grossMargin")!.growth).toEqual({ kind: "pp", value: 0 })
  })
  it("yoy with an empty compared period: compared values hidden, every row 'noData'", () => {
    const empty = report((x) => { x.totals.invoices = 0; x.totals.revenue = 0 })
    const rows = yoyRows(report(), empty)
    expect(rows.every((r) => r.prev === null && r.growth.kind === "noData")).toBe(true)
  })
  it("yoy with no comparison loaded yet: noData, no crash", () => {
    expect(yoyRows(report(), undefined)[0]).toMatchObject({ prev: null, growth: { kind: "noData" } })
  })
})

describe("drill-down and monthly mapping", () => {
  it("maps brand → model rows", () => {
    const d = mapDrill([{ brand_id: "b1", name: "Kent", qty: 2, revenue: 15000, missing_cost_lines: 1, gross_margin: 40,
      models: [{ model_id: "m1", name: "M1", qty: 1, revenue: 10000, missing_cost_lines: 0, gross_margin: 40 }] }])
    expect(d[0]).toMatchObject({ id: "b1", name: "Kent", revenue: 15000, models: [{ id: "m1", revenue: 10000 }] })
    expect(mapDrill(null)).toEqual([])
  })
  it("maps months; a brand-new org with no SQL rows gives []", () => {
    const m = mapMonthly([{ month: "2026-01", through: "2026-01-15", to_date: true, this_year: 58800, this_year_bills: 8, last_year: 4000, last_year_bills: 1 }])
    expect(m[0]).toEqual({ month: "2026-01", through: "2026-01-15", toDate: true, thisYear: 58800, thisYearBills: 8, lastYear: 4000, lastYearBills: 1 })
    expect(mapMonthly(null)).toEqual([])
  })
})

// AC11: every reports.salesMgmt key the new screens use exists in en and ta with the same placeholders.
type Tree = { [key: string]: string | Tree }
const get = (tree: Tree, path: string): string | undefined => {
  let cur: string | Tree | undefined = tree
  for (const part of path.split(".")) {
    if (cur === undefined || typeof cur === "string") return undefined
    cur = cur[part]
  }
  return typeof cur === "string" ? cur : undefined
}
const placeholders = (s: string) => [...s.matchAll(/\{\{\s*(\w+)\s*\}\}/g)].map((m) => m[1]).sort()
const sources = import.meta.glob(
  ["../app/admin/reports/SalesManagementReportTab.tsx", "../app/admin/reports/SalesCategoryDrillDialog.tsx", "../app/admin/reports/SalesYoyChart.tsx"],
  { query: "?raw", import: "default", eager: true },
) as Record<string, string>
const usedKeys = () => {
  const keys = new Set<string>()
  for (const [file, src] of Object.entries(sources)) {
    // the chart's k() is already scoped to reports.salesMgmt.chart
    const prefix = file.endsWith("SalesYoyChart.tsx") ? "chart." : ""
    for (const m of src.matchAll(/\bk\("([\w.]+)"/g)) keys.add(prefix + m[1])
  }
  // dynamic keys: k(`pillar.${…}`), k(`yoy.${…}`), k(`ranking.${side}`)
  for (const p of PILLARS) keys.add(`pillar.${p}`)
  for (const y of ["revenue", ...PILLARS, "grossProfit", "netProfit", "grossMargin", "netMargin"]) keys.add(`yoy.${y}`)
  keys.add("ranking.high").add("ranking.low")
  return [...keys]
}

describe("AC11 i18n: en / ta complete for Sales Management", () => {
  const keys = usedKeys()
  it("finds the keys the screens use", () => expect(keys.length).toBeGreaterThan(60))
  it.each(keys)("reports.salesMgmt.%s exists in both locales with the same placeholders", (key) => {
    const e = get(en as Tree, `reports.salesMgmt.${key}`)
    const t = get(ta as Tree, `reports.salesMgmt.${key}`)
    expect(e, `en ${key}`).toBeTruthy()
    expect(t, `ta ${key}`).toBeTruthy()
    expect(placeholders(t!)).toEqual(placeholders(e!))
  })
  it("the tab label exists in both locales", () => {
    expect(get(en as Tree, "reports.tabs.salesManagement")).toBe("Sales Management")
    expect(get(ta as Tree, "reports.tabs.salesManagement")).toBeTruthy()
  })
  it.each(["up", "down", "new", "same"])("layout: short change line reports.compare.changeShort.%s exists in both locales", (key) => {
    const e = get(en as Tree, `reports.compare.changeShort.${key}`)
    const t = get(ta as Tree, `reports.compare.changeShort.${key}`)
    expect(e).toBeTruthy()
    expect(t).toBeTruthy()
    expect(placeholders(t!)).toEqual(placeholders(e!))
    expect(e).not.toContain("{{range}}")
  })
})
