import { describe, expect, it } from "vitest"
import { billCell, summarizeCompletedTicket, type CompletedVisit } from "./completedTicketSummary"

const settings = { reviewLinkMinStars: 5, reviewAllowanceMinutes: 0, enquiryAllowanceMinutes: 0 }
const visit = (over: Partial<CompletedVisit> = {}): CompletedVisit => ({
  ticket_id: "t1",
  timer_start: "2026-12-19T04:00:00Z",
  timer_end: "2026-12-19T04:50:00Z",
  actual_duration_minutes: null,
  ratings: null,
  service_spares_used: [],
  leads: [],
  ...over,
})
const rating = (stars: number, created_at = "2026-12-19T06:00:00Z") => ({ stars, google_review_clicked: true, created_at })

describe("AC2 rating", () => {
  it("shows the stars of a rated ticket", () => {
    expect(summarizeCompletedTicket({ estimated_duration_minutes: 46 }, [visit({ ratings: rating(4) })], null, settings).stars).toBe(4)
  })
  it("is null when the customer has not rated", () => {
    expect(summarizeCompletedTicket({ estimated_duration_minutes: 46 }, [visit()], null, settings).stars).toBeNull()
  })
  it("revisit: uses the latest rated visit", () => {
    const s = summarizeCompletedTicket(
      { estimated_duration_minutes: 46 },
      [visit({ ratings: rating(5, "2026-12-20T00:00:00Z") }), visit({ ratings: rating(2, "2026-12-18T00:00:00Z") })],
      null,
      settings
    )
    expect(s.stars).toBe(5)
  })
})

describe("AC3 Google review dot", () => {
  const sent = (stars: number | null, min = 5) =>
    summarizeCompletedTicket({ estimated_duration_minutes: 46 }, [visit({ ratings: stars == null ? null : rating(stars) })], null, {
      ...settings,
      reviewLinkMinStars: min,
    }).sentToGoogle
  it("green at or above review_link_min_stars", () => {
    expect(sent(5)).toBe(true)
    expect(sent(5, 4.5)).toBe(true)
  })
  it("red below the minimum, even though google_review_clicked is true", () => expect(sent(4)).toBe(false))
  it("red when not rated", () => expect(sent(null)).toBe(false))
})

describe("AC4 bill", () => {
  const inv = (total: number, amount_paid: number, cancelled_at: string | null = null) => ({ id: "i", total, amount_paid, cancelled_at })
  it("fully paid -> paid", () => expect(billCell(inv(1200, 1200))).toEqual({ kind: "paid", total: 1200 }))
  it("overpaid counts as paid", () => expect(billCell(inv(1200, 1500)).kind).toBe("paid"))
  it("part paid -> pending = total - paid", () => expect(billCell(inv(1200, 500))).toEqual({ kind: "pending", total: 1200, pending: 700 }))
  it("no paise rounding noise", () => expect(billCell(inv(100.3, 100.1))).toEqual({ kind: "pending", total: 100.3, pending: 0.2 }))
  it("numeric strings from Postgres", () => expect(billCell(inv("590" as unknown as number, "0" as unknown as number))).toEqual({ kind: "pending", total: 590, pending: 590 }))
  it("zero total -> paid", () => expect(billCell(inv(0, 0)).kind).toBe("paid"))
  it("cancelled", () => expect(billCell(inv(1200, 0, "2026-12-19")).kind).toBe("cancelled"))
  it("no invoice -> none", () => {
    expect(billCell(null)).toEqual({ kind: "none" })
    expect(billCell(undefined)).toEqual({ kind: "none" })
  })
})

describe("AC5 productivity = allowed / actual", () => {
  it("46 allowed, 50 taken -> 92%", () => {
    const p = summarizeCompletedTicket({ estimated_duration_minutes: 46 }, [visit()], null, settings).productivity
    expect(p).toEqual({ pct: 92, actualMinutes: 50, allowedMinutes: 46 })
  })
  it("prefers persisted actual_duration_minutes over the timer gap", () => {
    expect(summarizeCompletedTicket({ estimated_duration_minutes: 40 }, [visit({ actual_duration_minutes: 40 })], null, settings).productivity?.pct).toBe(100)
  })
  it("item standard times override the ticket estimate (same formula as ticket page)", () => {
    const v = visit({ service_spares_used: [{ qty: 2, spares: { standard_time_minutes: 25 } }] })
    expect(summarizeCompletedTicket({ estimated_duration_minutes: 10 }, [v], null, settings).productivity?.allowedMinutes).toBe(50)
  })
  it("adds review and enquiry allowances when earned", () => {
    const v = visit({ ratings: rating(5), leads: [{ id: "l" }] })
    const p = summarizeCompletedTicket({ estimated_duration_minutes: 40 }, [v], null, { ...settings, reviewAllowanceMinutes: 5, enquiryAllowanceMinutes: 5 }).productivity
    expect(p?.allowedMinutes).toBe(50)
  })
  it("sums over all closed visits and skips open ones", () => {
    const p = summarizeCompletedTicket(
      { estimated_duration_minutes: 30 },
      [visit({ actual_duration_minutes: 30 }), visit({ actual_duration_minutes: 30 }), visit({ timer_end: null })],
      null,
      settings
    ).productivity
    expect(p).toEqual({ pct: 100, actualMinutes: 60, allowedMinutes: 60 })
  })
  it("null without any estimate", () => {
    expect(summarizeCompletedTicket({ estimated_duration_minutes: null }, [visit()], null, settings).productivity).toBeNull()
  })
  it("null without a closed visit or with zero minutes", () => {
    expect(summarizeCompletedTicket({ estimated_duration_minutes: 30 }, [], null, settings).productivity).toBeNull()
    expect(summarizeCompletedTicket({ estimated_duration_minutes: 30 }, [visit({ actual_duration_minutes: 0 })], null, settings).productivity).toBeNull()
  })
})
