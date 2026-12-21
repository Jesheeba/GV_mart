import { describe, expect, it } from "vitest"
import { complaintDateOrToday } from "./service"

describe("new complaint: date defaults to the day the ticket is created", () => {
  const today = "2026-12-21"
  it("empty date -> today", () => {
    expect(complaintDateOrToday("", today)).toBe(today)
    expect(complaintDateOrToday(undefined, today)).toBe(today)
    expect(complaintDateOrToday(null, today)).toBe(today)
  })
  it("stale draft date from a past day -> today (never a past date)", () => {
    expect(complaintDateOrToday("2026-12-19", today)).toBe(today)
  })
  it("staff-changed future date is kept", () => {
    expect(complaintDateOrToday("2026-12-24", today)).toBe("2026-12-24")
  })
  it("today stays today", () => {
    expect(complaintDateOrToday(today, today)).toBe(today)
  })
})
