import { describe, expect, it } from "vitest"
import en from "@/lib/i18n/en.json"
import ta from "@/lib/i18n/ta.json"
import {
  OFFICE_PAYMENT_MODES,
  bounceFormError,
  modeNeedsDetails,
  paymentDetailErrors,
  paymentDetailPayload,
  paymentSummaryParts,
  technicianPaymentModes,
} from "./paymentModes"
import { paymentDetailsSchema } from "./validation/sale"
import { servicePaymentSchema } from "./validation/technician"
import { sellAmcSchema } from "./validation/amc"
import { rentOutSchema } from "./validation/rentals"

const uuid = "00000000-0000-4000-8000-000000000001"

describe("AC1 the modes offered", () => {
  it("office screens: exactly Cash / Transfer / Card / Cheque", () => expect([...OFFICE_PAYMENT_MODES]).toEqual(["cash", "transfer", "card", "cheque"]))
  it("technician: UPI only when online payments are on, plus Card + Cheque", () => {
    expect([...technicianPaymentModes(true)]).toEqual(["cash", "transfer", "upi", "card", "cheque"])
    expect([...technicianPaymentModes(false)]).toEqual(["cash", "transfer", "card", "cheque"])
  })
})

describe("AC2 what each mode needs (same rules as the DB check)", () => {
  it("cash / UPI need nothing", () => {
    expect(paymentDetailErrors("cash", "", "")).toEqual({})
    expect(paymentDetailErrors("upi", null, null)).toEqual({})
    expect(modeNeedsDetails("cash")).toBe(false)
  })
  it("transfer keeps its existing messages, per app", () => {
    expect(paymentDetailErrors("transfer", "", "")).toEqual({ ref: "sales.errors.txnIdRequired", desc: "sales.errors.paymentDescriptionRequired" })
    expect(paymentDetailErrors("transfer", "", "", "technician").ref).toBe("technician.errors.txnIdRequired")
  })
  it("card: reference + exactly 4 digits", () => {
    expect(paymentDetailErrors("card", "R9", "1234")).toEqual({})
    expect(paymentDetailErrors("card", " ", "1234").ref).toBe("payment.errors.cardRefRequired")
    for (const d of ["123", "12345", "12a4", ""]) expect(paymentDetailErrors("card", "R9", d).desc).toBe("payment.errors.cardLast4")
  })
  it("cheque: number + bank", () => {
    expect(paymentDetailErrors("cheque", "000123", "SBI")).toEqual({})
    expect(paymentDetailErrors("cheque", "", "SBI").ref).toBe("payment.errors.chequeNoRequired")
    expect(paymentDetailErrors("cheque", "000123", " ").desc).toBe("payment.errors.chequeBankRequired")
  })
})

describe("the four screens' checks all use the shared rules", () => {
  it("New Sale / Record Payment", () => {
    expect(paymentDetailsSchema.safeParse({ method: "card", txnId: "R9", description: "12", amountPaid: 0 }).success).toBe(false)
    expect(paymentDetailsSchema.safeParse({ method: "cheque", txnId: "1", description: "SBI", amountPaid: 0 }).success).toBe(true)
    expect(paymentDetailsSchema.safeParse({ method: "upi", amountPaid: 0 }).success).toBe(false)
  })
  it("technician visit (UPI still allowed there)", () => {
    expect(servicePaymentSchema.safeParse({ method: "upi" }).success).toBe(true)
    expect(servicePaymentSchema.safeParse({ method: "cheque", txnId: "", description: "SBI" }).success).toBe(false)
  })
  it("Sell AMC + Rent Out: UPI no longer offered at the office; card checked", () => {
    const amc = { customerId: uuid, productId: uuid, planId: uuid, startDate: "2026-12-03" }
    expect(sellAmcSchema.safeParse({ ...amc, paymentMethod: "upi" }).success).toBe(false)
    expect(sellAmcSchema.safeParse({ ...amc, paymentMethod: "card", txnId: "R", paymentDescription: "9999" }).success).toBe(true)
    const rent = { customerId: uuid, productId: uuid, planId: uuid, addressId: uuid, startDate: "2026-12-03" }
    expect(rentOutSchema.safeParse({ ...rent, paymentMethod: "card", txnId: "R", paymentDescription: "99" }).success).toBe(false)
  })
})

describe("what is sent and shown", () => {
  it("details are sent trimmed for transfer/card/cheque, never for cash (no stale text)", () => {
    expect(paymentDetailPayload("card", " R9 ", " 1234 ")).toEqual({ txnId: "R9", paymentDescription: "1234" })
    expect(paymentDetailPayload("cash", "old", "old")).toEqual({ txnId: null, paymentDescription: null })
  })
  it("invoice summary", () => {
    expect(paymentSummaryParts("card", "R9", "1234")).toEqual(["••••1234", "ref R9"])
    expect(paymentSummaryParts("cheque", "000123", "SBI")).toEqual(["#000123", "SBI"])
    expect(paymentSummaryParts("cash", "x", "y")).toEqual([])
  })
})

describe("AC4 bounced cheque form (same rules as mark_cheque_bounced)", () => {
  const today = "2026-12-03"
  it("reason + a follow-up date today or later", () => {
    expect(bounceFormError("", today, today)).toBe("payment.errors.bounceReasonRequired")
    expect(bounceFormError("Insufficient funds", "", today)).toBe("payment.errors.bounceFollowupRequired")
    expect(bounceFormError("Insufficient funds", "2026-12-02", today)).toBe("payment.errors.bounceFollowupPast")
    expect(bounceFormError("Insufficient funds", today, today)).toBeNull()
  })
})

describe("en + ta", () => {
  it("every payment key + Card/Cheque labels exist in both", () => {
    const flat = (o: object, p = ""): string[] => Object.entries(o).flatMap(([k, v]) => (typeof v === "object" && v ? flat(v, `${p}${k}.`) : [`${p}${k}`]))
    const get = (o: unknown, path: string) => path.split(".").reduce((n: unknown, k) => (n as Record<string, unknown>)?.[k], o)
    for (const key of flat(en.payment)) expect(get(ta.payment, key), key).toBeTruthy()
    expect(ta.sales.payment.card && ta.sales.payment.cheque && ta.technician.onsite.payment.card && ta.technician.onsite.payment.cheque).toBeTruthy()
  })
})
