import { describe, expect, it } from "vitest"
import { checkPartPayment } from "./partPayment"

const TODAY = "2026-12-04"

describe("F8 acceptance: part payment on site", () => {
  it("empty amount = paid in full, nothing extra sent", () =>
    expect(checkPartPayment("", 500, "", TODAY)).toEqual({ ok: true, amountPaid: undefined, followupDate: null, balance: 0 }))
  it("paid in full typed out -> no date needed", () => expect(checkPartPayment("500", 500, "", TODAY)).toMatchObject({ ok: true, amountPaid: 500, followupDate: null }))
  it("within Rs 1 of the total (rounding) -> no date needed", () => expect(checkPartPayment("499.50", 500, "", TODAY)).toMatchObject({ ok: true, followupDate: null }))
  it("part paid without a date -> refused (acceptance 2)", () => expect(checkPartPayment("200", 500, "", TODAY)).toEqual({ ok: false, error: "technician.onsite.partPay.errors.dateRequired" }))
  it("part paid with a past date -> refused", () =>
    expect(checkPartPayment("200", 500, "2026-12-03", TODAY)).toEqual({ ok: false, error: "technician.onsite.partPay.errors.datePast" }))
  it("part paid with today or later -> amount + date + balance (acceptance 1)", () => {
    expect(checkPartPayment("200", 500, TODAY, TODAY)).toEqual({ ok: true, amountPaid: 200, followupDate: TODAY, balance: 300 })
    expect(checkPartPayment("0", 500, "2026-12-10", TODAY)).toMatchObject({ ok: true, amountPaid: 0, balance: 500 })
  })
  it("more than the total -> refused", () => expect(checkPartPayment("600", 500, "", TODAY)).toEqual({ ok: false, error: "technician.onsite.partPay.errors.amountTooHigh" }))
  it.each(["-5", "abc", "1e3", "12.345", "1,000"])("invalid amount %j -> refused", (v) =>
    expect(checkPartPayment(v, 5000, TODAY, TODAY)).toEqual({ ok: false, error: "technician.onsite.partPay.errors.amountInvalid" }))
})
