import { describe, expect, it } from "vitest"
import { compareRange, percentChange, periodToRange, rangeLabel, weekStartIso } from "./reports"

// sales-report-compare-filter.md
const TODAY = "2026-12-09" // a Wednesday

describe("AC6 regression: month / year / custom ranges unchanged", () => {
  it("month, year, range", () => {
    expect(periodToRange({ mode: "month", month: "2026-02" })).toEqual({ from: "2026-02-01", to: "2026-02-28" })
    expect(periodToRange({ mode: "year", year: 2026 })).toEqual({ from: "2026-01-01", to: "2026-12-31" })
    expect(periodToRange({ mode: "range", range: { from: "2026-03-04", to: "2026-03-10" } })).toEqual({ from: "2026-03-04", to: "2026-03-10" })
  })
})

describe("AC2: day and Monday–Sunday week", () => {
  it("day is one date", () => {
    expect(periodToRange({ mode: "day", date: "2026-12-09" })).toEqual({ from: "2026-12-09", to: "2026-12-09" })
  })
  it("week runs Monday to Sunday around any date, across month/year ends", () => {
    expect(periodToRange({ mode: "week", date: "2026-12-09" })).toEqual({ from: "2026-12-07", to: "2026-12-13" })
    expect(periodToRange({ mode: "week", date: "2026-12-07" })).toEqual({ from: "2026-12-07", to: "2026-12-13" }) // Monday itself
    expect(periodToRange({ mode: "week", date: "2026-12-13" })).toEqual({ from: "2026-12-07", to: "2026-12-13" }) // Sunday
    expect(weekStartIso("2027-01-01")).toBe("2026-12-28")
  })
})

describe("AC3: same period last year", () => {
  const ly = { kind: "lastYear" } as const
  it("past month / year / custom shift back one year", () => {
    expect(compareRange({ mode: "month", month: "2026-11" }, ly, TODAY)).toEqual({ from: "2025-11-01", to: "2025-11-30" })
    expect(compareRange({ mode: "year", year: 2025 }, ly, TODAY)).toEqual({ from: "2024-01-01", to: "2024-12-31" })
    expect(compareRange({ mode: "range", range: { from: "2026-03-01", to: "2026-03-15" } }, ly, TODAY)).toEqual({ from: "2025-03-01", to: "2025-03-15" })
  })
  it("29 Feb becomes 28 Feb", () => {
    expect(compareRange({ mode: "month", month: "2028-02" }, ly, "2029-01-01")).toEqual({ from: "2027-02-01", to: "2027-02-28" })
    expect(compareRange({ mode: "day", date: "2028-02-29" }, ly, "2029-01-01")).toEqual({ from: "2027-02-28", to: "2027-02-28" })
  })
})

describe("AC3: previous period", () => {
  const pv = { kind: "previous" } as const
  it("day before, week before, whole previous month, previous year", () => {
    expect(compareRange({ mode: "day", date: "2026-12-01" }, pv, TODAY)).toEqual({ from: "2026-11-30", to: "2026-11-30" })
    expect(compareRange({ mode: "week", date: "2026-11-25" }, pv, TODAY)).toEqual({ from: "2026-11-16", to: "2026-11-22" })
    expect(compareRange({ mode: "month", month: "2026-03" }, pv, TODAY)).toEqual({ from: "2026-02-01", to: "2026-02-28" })
    expect(compareRange({ mode: "month", month: "2026-01" }, pv, TODAY)).toEqual({ from: "2025-12-01", to: "2025-12-31" })
    expect(compareRange({ mode: "year", year: 2025 }, pv, TODAY)).toEqual({ from: "2024-01-01", to: "2024-12-31" })
  })
  it("custom: same length, ending the day before", () => {
    expect(compareRange({ mode: "range", range: { from: "2026-03-11", to: "2026-03-20" } }, pv, TODAY)).toEqual({ from: "2026-03-01", to: "2026-03-10" })
  })
})

describe("AC5: a running period is compared to the same point", () => {
  it("this month to date", () => {
    expect(compareRange({ mode: "month", month: "2026-12" }, { kind: "lastYear" }, TODAY)).toEqual({ from: "2025-12-01", to: "2025-12-09" })
    expect(compareRange({ mode: "month", month: "2026-12" }, { kind: "previous" }, TODAY)).toEqual({ from: "2026-11-01", to: "2026-11-09" })
  })
  it("this year and this week to date", () => {
    expect(compareRange({ mode: "year", year: 2026 }, { kind: "lastYear" }, TODAY)).toEqual({ from: "2025-01-01", to: "2025-12-09" })
    expect(compareRange({ mode: "week", date: TODAY }, { kind: "previous" }, TODAY)).toEqual({ from: "2026-11-30", to: "2026-12-02" })
  })
  it("31 Mar to date vs a 28-day Feb does not run past Feb", () => {
    expect(compareRange({ mode: "month", month: "2027-03" }, { kind: "previous" }, "2027-03-31")).toEqual({ from: "2027-02-01", to: "2027-02-28" })
  })
})

describe("AC3 + edge cases: custom comparison", () => {
  it("valid range used as is; future end cut to today", () => {
    expect(compareRange({ mode: "month", month: "2026-12" }, { kind: "custom", range: { from: "2026-06-01", to: "2026-06-30" } }, TODAY)).toEqual({ from: "2026-06-01", to: "2026-06-30" })
    expect(compareRange({ mode: "month", month: "2026-11" }, { kind: "custom", range: { from: "2026-12-01", to: "2026-12-31" } }, TODAY)).toEqual({ from: "2026-12-01", to: "2026-12-09" })
  })
  it("empty or from after to → null (shown as an error, no comparison)", () => {
    expect(compareRange({ mode: "month", month: "2026-12" }, { kind: "custom", range: { from: "", to: "2026-06-30" } }, TODAY)).toBeNull()
    expect(compareRange({ mode: "month", month: "2026-12" }, { kind: "custom", range: { from: "2026-07-01", to: "2026-06-30" } }, TODAY)).toBeNull()
  })
})

describe("AC4: change rules", () => {
  it("up, down, new, no change, missing", () => {
    expect(percentChange(124500, 110000)).toEqual({ pct: 13 })
    expect(percentChange(42000, 51000)).toEqual({ pct: -18 })
    expect(percentChange(500, 0)).toBe("new")
    expect(percentChange(0, 0)).toBe("same")
    expect(percentChange(10, 10)).toBe("same")
    expect(percentChange(10, null)).toBeNull()
    expect(percentChange(undefined, 10)).toBeNull()
  })
})

describe("compared-period label", () => {
  it("one day, same month, across months, across years", () => {
    expect(rangeLabel({ from: "2025-12-09", to: "2025-12-09" })).toBe("9 Dec 2025")
    expect(rangeLabel({ from: "2025-12-01", to: "2025-12-09" })).toBe("1–9 Dec 2025")
    expect(rangeLabel({ from: "2025-11-28", to: "2025-12-09" })).toBe("28 Nov – 9 Dec 2025")
    expect(rangeLabel({ from: "2025-12-28", to: "2026-01-03" })).toBe("28 Dec 2025 – 3 Jan 2026")
  })
})

describe("AC1 + AC7: other screens keep Month/Year/Custom; every new label in en + ta", async () => {
  const { DEFAULT_MODES } = await import("@/app/admin/reports/PeriodFilter")
  const en = (await import("@/lib/i18n/en.json")).default as unknown as Dict
  const ta = (await import("@/lib/i18n/ta.json")).default as unknown as Dict
  type Dict = { reports: { filters: { mode: Record<string, string>; weekRange: string }; compare: Record<string, string> & { change: Record<string, string> } } }
  it("PeriodFilter default is still month / year / custom", () => {
    expect(DEFAULT_MODES).toEqual(["month", "year", "range"])
  })
  it.each([["en", en], ["ta", ta]] as const)("%s has day/week, weekRange and all compare text", (_l, d) => {
    expect(d.reports.filters.mode.day && d.reports.filters.mode.week && d.reports.filters.weekRange).toBeTruthy()
    for (const k of ["title", "lastYear", "previous", "custom", "pickDates", "invalid", "comparedWith", "failed"]) expect(d.reports.compare[k]).toBeTruthy()
    for (const k of ["up", "down", "new", "same"]) expect(d.reports.compare.change[k]).toContain("{{range}}")
  })
})
