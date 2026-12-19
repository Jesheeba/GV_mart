import { afterEach, describe, expect, it, vi } from "vitest"
import { periodToRange } from "@/services/reports"
import { todayPeriodValue } from "./dashboardMath"

describe("dashboard default period = Today", () => {
  afterEach(() => vi.useRealTimers())

  it("is a Custom range from today to today (IST)", () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date("2026-12-19T06:00:00Z"))
    expect(todayPeriodValue()).toEqual({ mode: "range", range: { from: "2026-12-19", to: "2026-12-19" } })
    expect(periodToRange(todayPeriodValue())).toEqual({ from: "2026-12-19", to: "2026-12-19" })
  })

  it("edge: uses the IST date just after midnight IST while UTC is still the previous day", () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date("2026-10-31T19:00:00Z")) // 00:30 IST Nov 1
    expect(todayPeriodValue()).toEqual({ mode: "range", range: { from: "2026-11-01", to: "2026-11-01" } })
  })
})
