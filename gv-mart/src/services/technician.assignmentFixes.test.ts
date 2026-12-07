import { describe, expect, it } from "vitest"
import { isDueByToday } from "@/services/technician"
import { isValidDailyCapacity, technicianEditSchema } from "@/lib/validation/techniciansAdmin"

// F5 (build-docs/features/tech-assignment-fixes.md)
const END_OF_TODAY = Date.parse("2026-12-02T23:59:59.999+05:30")

describe("F5 acceptance 4: Today's list has no future-dated jobs", () => {
  it("job later today -> Today", () => expect(isDueByToday({ scheduled_at: "2026-12-02T16:00:00+05:30" }, END_OF_TODAY)).toBe(true))
  it("overdue / carried over from yesterday -> Today", () => expect(isDueByToday({ scheduled_at: "2026-12-01T09:15:00+05:30" }, END_OF_TODAY)).toBe(true))
  it("untimed ('always') job -> Today", () => expect(isDueByToday({ scheduled_at: null }, END_OF_TODAY)).toBe(true))
  it("tomorrow 00:00 IST -> Upcoming", () => expect(isDueByToday({ scheduled_at: "2026-12-03T00:00:00+05:30" }, END_OF_TODAY)).toBe(false))
  it("warranty visit in 2027 -> Upcoming", () => expect(isDueByToday({ scheduled_at: "2027-03-01T09:15:00+05:30" }, END_OF_TODAY)).toBe(false))
})

describe("F5 acceptance 1: daily capacity 60..1440 (form + schema)", () => {
  it.each(["5", "0", "59", "1441", "", " ", "4.5", "-60", "abc"])("rejects %j", (v) => expect(isValidDailyCapacity(v)).toBe(false))
  it.each(["60", "480", " 480 ", "1440"])("accepts %j", (v) => expect(isValidDailyCapacity(v)).toBe(true))
  it("edit schema rejects 5 and accepts 480", () => {
    const base = { zone: "", skills: [], is_active: true }
    expect(technicianEditSchema.safeParse({ ...base, daily_capacity_minutes: 5 }).success).toBe(false)
    expect(technicianEditSchema.safeParse({ ...base, daily_capacity_minutes: 480 }).success).toBe(true)
  })
})
