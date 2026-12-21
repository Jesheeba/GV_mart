import { describe, expect, it } from "vitest"
import { mapSalesKpi, monthStart, parseTarget, sharePct, targetSummary, todayRangeIn, type SalesTarget } from "./salesKpi"

const t = (month: string, amount: number, achieved: number, basis: "incl" | "excl" = "incl"): SalesTarget => ({
  month, amount, achieved, basis, setByName: "M", updatedAt: "2026-12-21T05:00:00Z",
})

describe("mapSalesKpi", () => {
  it("maps both GST bases, counts and targets", () => {
    const r = mapSalesKpi({
      can_see_money: true,
      incl: { total: "19940.00", product: 15300, spare: 1280, amc: 2360, collected: 15440, outstanding: 4500 },
      excl: { total: 17600, product: 13500, spare: 1100, amc: 2000, collected: 13100, outstanding: 4500 },
      bills: 8, units: 3, spare_bills: 2, amc_bills: 1, outstanding_bills: 2,
      targets: [{ month: "2026-01-01", amount: 25000, basis: "incl", achieved: 19940, set_by_name: "Owner", updated_at: "x" }],
    })
    expect(r.incl.total).toBe(19940)
    expect(r.excl.total).toBe(17600)
    expect(r.units).toBe(3)
    expect(r.targets[0]).toMatchObject({ month: "2026-01-01", amount: 25000, basis: "incl", achieved: 19940, setByName: "Owner" })
  })

  it("non-master: collected / outstanding / outstanding bills stay null (not 0)", () => {
    const r = mapSalesKpi({ can_see_money: false, incl: { total: 10, collected: null, outstanding: null }, excl: { total: 9 }, outstanding_bills: null, targets: [] })
    expect(r.canSeeMoney).toBe(false)
    expect(r.incl.collected).toBeNull()
    expect(r.excl.outstanding).toBeNull()
    expect(r.outstandingBills).toBeNull()
  })

  it("missing targets → empty list", () => {
    expect(mapSalesKpi({ incl: {}, excl: {} }).targets).toEqual([])
  })
})

describe("targetSummary (AC5)", () => {
  it("month view: target, achieved and whole % (85%)", () => {
    expect(targetSummary([t("2026-12-01", 1000000, 850000)], "month")).toEqual({
      amount: 1000000, achieved: 850000, pct: 85, basis: "incl", monthsSet: 1, monthsTotal: 1,
    })
  })

  it("over target shows more than 100%", () => {
    expect(targetSummary([t("2026-12-01", 1000, 1234)], "month")?.pct).toBe(123)
  })

  it("year view sums the set months and reports N of 12", () => {
    const s = targetSummary([t("2026-01-01", 25000, 19940), t("2026-02-01", 12000, 3000, "excl")], "year")
    expect(s).toMatchObject({ amount: 37000, achieved: 22940, pct: 62, basis: "mixed", monthsSet: 2, monthsTotal: 12 })
  })

  it("day / week / custom show no target", () => {
    for (const mode of ["day", "week", "range"] as const) expect(targetSummary([t("2026-12-01", 1000, 500)], mode)).toBeNull()
  })

  it("no target set → null", () => {
    expect(targetSummary([], "month")).toBeNull()
  })
})

describe("sharePct", () => {
  it("collected as a whole % of sales", () => expect(sharePct(800000, 850000)).toBe(94))
  it("no sales → null, never divide by zero", () => expect(sharePct(0, 0)).toBeNull())
  it("hidden (null) value → null", () => expect(sharePct(null, 100)).toBeNull())
})

describe("parseTarget (bad input)", () => {
  it("accepts plain and Indian-grouped amounts", () => {
    expect(parseTarget("1000000")).toBe(1000000)
    expect(parseTarget("10,00,000")).toBe(1000000)
    expect(parseTarget("₹ 2,50,000.50")).toBe(250000.5)
  })
  it("rejects 0, negatives, text, 3 decimals and over ₹100 crore", () => {
    for (const bad of ["", "0", "-5", "abc", "1.234", "1000000001", "1e6"]) expect(parseTarget(bad)).toBeNull()
  })
  it("₹100 crore exactly is allowed", () => expect(parseTarget("1000000000")).toBe(1000000000))
})

it("monthStart turns the month picker value into the DB month", () => {
  expect(monthStart("2026-12")).toBe("2026-12-01")
})

describe("todayRangeIn (sales page AC4: Today lines only in the current month)", () => {
  it("current month → today as a one-day range", () => expect(todayRangeIn("2026-12", "2026-12-21")).toEqual({ from: "2026-12-21", to: "2026-12-21" }))
  it("past month → null", () => expect(todayRangeIn("2026-11", "2026-12-21")).toBeNull())
  it("first day of a month still counts", () => expect(todayRangeIn("2027-01", "2027-01-01")).toEqual({ from: "2027-01-01", to: "2027-01-01" }))
})
