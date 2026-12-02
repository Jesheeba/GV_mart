import { describe, expect, it } from "vitest"
import en from "@/lib/i18n/en.json"
import ta from "@/lib/i18n/ta.json"
import { FOLLOWUP_MIN_BALANCE, needsPaymentFollowup, paymentFollowupError } from "./types"

const TODAY = "2026-12-02"

describe("AC1 a follow-up date is asked only when the bill is part-paid", () => {
  it("fully paid (0 due) -> not asked", () => {
    expect(needsPaymentFollowup(0)).toBe(false)
    expect(paymentFollowupError(0, "", TODAY)).toBeNull()
  })
  it("edge: ₹1 or less left (rounding) -> not asked, same rule as create_sale", () => {
    expect(FOLLOWUP_MIN_BALANCE).toBe(1)
    expect(needsPaymentFollowup(0.01)).toBe(false)
    expect(needsPaymentFollowup(1)).toBe(false)
    expect(needsPaymentFollowup(1.01)).toBe(true)
  })
  it("part-paid or nothing collected -> asked", () => {
    expect(needsPaymentFollowup(6000)).toBe(true)
  })
})

describe("AC5 the date is required and can't be in the past", () => {
  it("missing date -> required", () => expect(paymentFollowupError(6000, "", TODAY)).toBe("sales.payment.followupRequired"))
  it("past date -> refused", () => expect(paymentFollowupError(6000, "2026-12-01", TODAY)).toBe("sales.payment.followupPast"))
  it("today or later -> fine", () => {
    expect(paymentFollowupError(6000, TODAY, TODAY)).toBeNull()
    expect(paymentFollowupError(6000, "2026-12-09", TODAY)).toBeNull()
  })
  it("edge: malformed date -> required", () => expect(paymentFollowupError(6000, "09-12-2026", TODAY)).toBe("sales.payment.followupRequired"))
})

describe("en + ta strings", () => {
  it("payment step + task dialog keys exist in both", () => {
    for (const k of ["followupDate", "followupHint", "followupRequired", "followupPast"] as const) expect(ta.sales.payment[k] && en.sales.payment[k]).toBeTruthy()
    for (const k of ["paymentFollowupTitle", "paymentFollowupHint", "paymentFollowupOpenBill"] as const) expect(ta.tasks[k] && en.tasks[k]).toBeTruthy()
  })
})
