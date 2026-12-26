import { describe, expect, it } from "vitest"
import { addDays, addMonths, isAmcRenewed, isMissedWarrantyVisit, isRoCategory, isScheduledVisitTitle, istDate, paidServiceDueToday, visitNumberFromTitle } from "./wa-visit-reminders"

describe("scheduled visit titles (AC1/AC2, same test as the SQL trigger)", () => {
  it("recognises the titles our scheduling functions write", () => {
    expect(isScheduledVisitTitle("AMC scheduled service 1 of 6")).toBe(true)
    expect(isScheduledVisitTitle("Warranty scheduled service 2 of 4")).toBe(true)
    expect(isScheduledVisitTitle("Rental scheduled service")).toBe(true)
  })
  it("rejects complaints and titles that only start the same way", () => {
    expect(isScheduledVisitTitle("Water leakage")).toBe(false)
    expect(isScheduledVisitTitle("AMC scheduled service 1 of 4 - leak")).toBe(false)
    expect(isScheduledVisitTitle(null)).toBe(false)
  })
  it("AC2 visit number is 'k of n' (owner D2)", () => {
    expect(visitNumberFromTitle("AMC scheduled service 1 of 6")).toBe("1 of 6")
    expect(visitNumberFromTitle("Warranty scheduled service 3 of 4")).toBe("3 of 4")
  })
  it("AC6 no count in the title gives null, never a blank or a guess", () => {
    expect(visitNumberFromTitle("Rental scheduled service")).toBeNull()
    expect(visitNumberFromTitle("Water leakage")).toBeNull()
  })
})

describe("dates", () => {
  it("istDate uses the IST day: 20:00 UTC is already the next day in India", () => {
    expect(istDate(Date.parse("2026-12-21T20:00:00Z"))).toBe("2026-12-22")
    expect(istDate(Date.parse("2026-12-21T10:00:00Z"), 2)).toBe("2026-12-23")
  })
  it("addMonths clamps to month end like Postgres", () => {
    expect(addMonths("2026-11-30", 3)).toBe("2027-02-28")
    expect(addMonths("2027-11-30", 3)).toBe("2028-02-29")
    expect(addMonths("2026-10-15", 3)).toBe("2027-01-15")
  })
  it("addDays crosses months", () => {
    expect(addDays("2026-12-30", 3)).toBe("2027-01-02")
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28")
  })
})

describe("paid service due (AC5, owner D3: paid service + 3 months, 3 days before)", () => {
  // completed 21 Sep 2026 10:00 IST -> due 21 Dec 2026 -> send on 18 Dec (or 19 Dec if 18 was missed)
  const base = { completedAt: "2026-09-21T04:30:00Z", today: "2026-12-18", categoryName: "Domestic RO", hasActiveCover: false, hasNewerService: false }
  it("sends 3 days before the due date, with the due date", () => {
    expect(paidServiceDueToday(base)).toBe("2026-12-21")
  })
  it("a run missed yesterday still sends the next day (2 days before)", () => {
    expect(paidServiceDueToday({ ...base, today: "2026-12-19" })).toBe("2026-12-21")
  })
  it("not 4 days before, not 1 day before", () => {
    expect(paidServiceDueToday({ ...base, today: "2026-12-17" })).toBeNull()
    expect(paidServiceDueToday({ ...base, today: "2026-12-20" })).toBeNull()
  })
  it("the completion day is the IST day (23:00 IST on 20 Sep counts as 20 Sep)", () => {
    expect(paidServiceDueToday({ ...base, completedAt: "2026-09-20T17:30:00Z", today: "2026-12-17" })).toBe("2026-12-20")
  })
  it("only RO categories (template says RO water purifier)", () => {
    expect(paidServiceDueToday({ ...base, categoryName: "Commercial RO" })).toBe("2026-12-21")
    expect(paidServiceDueToday({ ...base, categoryName: "UV / Non-RO Filter" })).toBeNull()
    expect(paidServiceDueToday({ ...base, categoryName: "Softener" })).toBeNull()
    expect(paidServiceDueToday({ ...base, categoryName: null })).toBeNull()
  })
  it("skipped with an active AMC or warranty, or a newer service, or no completion time", () => {
    expect(paidServiceDueToday({ ...base, hasActiveCover: true })).toBeNull()
    expect(paidServiceDueToday({ ...base, hasNewerService: true })).toBeNull()
    expect(paidServiceDueToday({ ...base, completedAt: null })).toBeNull()
  })
  it("isRoCategory matches the word RO only", () => {
    expect(isRoCategory("Under Sink RO")).toBe(true)
    expect(isRoCategory("Alkaline RO")).toBe(true)
    expect(isRoCategory("Scale Remover")).toBe(false)
  })
})

describe("missed warranty visit (AC4, owner D4)", () => {
  const base = { status: "open", visitDate: "2026-12-18", cancelledAt: null, today: "2026-12-21", warrantyValid: true, laterVisitCompleted: false }
  it("open 3 days after its date: missed", () => {
    expect(isMissedWarrantyVisit(base)).toBe(true)
    expect(isMissedWarrantyVisit({ ...base, status: "assigned" })).toBe(true)
  })
  it("only 2 days late: not yet", () => {
    expect(isMissedWarrantyVisit({ ...base, visitDate: "2026-12-19" })).toBe(false)
  })
  it("cancelled recently: missed", () => {
    expect(isMissedWarrantyVisit({ ...base, status: "cancelled", visitDate: "2027-01-10", cancelledAt: "2026-12-20T06:00:00Z" })).toBe(true)
  })
  it("never for a completed or converted visit", () => {
    expect(isMissedWarrantyVisit({ ...base, status: "completed" })).toBe(false)
    expect(isMissedWarrantyVisit({ ...base, status: "converted" })).toBe(false)
  })
  it("never when the warranty expired/voided or a later visit was completed", () => {
    expect(isMissedWarrantyVisit({ ...base, warrantyValid: false })).toBe(false)
    expect(isMissedWarrantyVisit({ ...base, laterVisitCompleted: true })).toBe(false)
  })
  it("old history is never sent when the job is first switched on (10-day lookback)", () => {
    expect(isMissedWarrantyVisit({ ...base, visitDate: "2026-12-10" })).toBe(false)
    expect(isMissedWarrantyVisit({ ...base, visitDate: "2026-12-11" })).toBe(true)
    expect(isMissedWarrantyVisit({ ...base, status: "cancelled", cancelledAt: "2026-12-01T06:00:00Z" })).toBe(false)
  })
})

describe("isAmcRenewed (consent guard AC6: no reminder once renewed)", () => {
  const old = { id: "a", customer_id: "c", product_id: "p", expiry_date: "2027-12-01" }
  const next = { id: "b", customer_id: "c", product_id: "p", expiry_date: "2028-12-01" }
  it("a later contract for the same customer and product counts as renewed", () => {
    expect(isAmcRenewed(old, [old, next])).toBe(true)
  })
  it("itself, an earlier one, another product or another customer does not", () => {
    expect(isAmcRenewed(old, [old])).toBe(false)
    expect(isAmcRenewed(next, [old, next])).toBe(false)
    expect(isAmcRenewed(old, [{ ...next, product_id: "x" }, { ...next, customer_id: "x" }])).toBe(false)
  })
})
