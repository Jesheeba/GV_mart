import { describe, expect, it } from "vitest"
import en from "@/lib/i18n/en.json"
import ta from "@/lib/i18n/ta.json"
import { billBreakdown } from "@/lib/sale-calc"
import { gstinValid, normaliseGstin } from "@/lib/gstin"
import {
  EMPTY_DELIVERY,
  combinedSubtotal,
  deliveryCharge,
  deliveryComplete,
  deliveryErrors,
  deliveryPayload,
  hasDeliveryLines,
  payableTotal,
  productBillSubtotal,
  type CartProductLine,
  type SaleCartState,
  type SaleDelivery,
} from "./types"

const line = (price: number, over: Partial<CartProductLine> = {}): CartProductLine => ({
  productId: `p-${price}`,
  name: "P",
  brandName: "B",
  modelName: "M",
  category: "ro",
  price,
  qty: 1,
  warranty: false,
  warrantyMonths: 12,
  installation: false,
  ...over,
})
const TODAY = "2026-12-01"
const ok: SaleDelivery = { date: "2026-12-02", time: "10:30", addressId: "a-1", charge: "500", description: " Gate 2 " }
const cart = (over: Partial<SaleCartState> = {}): SaleCartState => ({ productLines: [], spareLines: [], amc: null, ...over })

describe("AC1 delivery tick + charge default ₹0", () => {
  it("no ticked line = no delivery, charge 0, nothing sent", () => {
    const c = cart({ productLines: [line(10000)], delivery: ok })
    expect(hasDeliveryLines(c)).toBe(false)
    expect(deliveryCharge(c)).toBe(0)
    expect(deliveryPayload(c)).toBeNull()
    expect(deliveryComplete(c, TODAY)).toBe(true)
  })
  it("the default form charge is 0 and blank counts as 0", () => {
    expect(EMPTY_DELIVERY.charge).toBe("0")
    const c = cart({ productLines: [line(10000, { delivery: true })], delivery: { ...ok, charge: "" } })
    expect(deliveryCharge(c)).toBe(0)
    expect(deliveryErrors(c, TODAY).charge).toBeUndefined()
  })
})

describe("AC3 charge on the product bill with discount + GST (same maths as create_sale)", () => {
  // DB rehearsal case: RO 10000 + AC 20000, charge 500, 5% off, 18% GST extra -> 34190.50
  const c = cart({ productLines: [line(10000, { delivery: true, installation: true }), line(20000, { installation: true })], delivery: ok })
  it("product bill base = goods + charge", () => {
    expect(productBillSubtotal(c)).toBe(30500)
    expect(billBreakdown(productBillSubtotal(c), 5, 18)).toEqual({ subtotal: 30500, discount: 1525, gst: 5215.5, total: 34190.5 })
  })
  it("payable preview matches the bill the DB writes", () => {
    expect(payableTotal(c, 5, 18, 0)).toBe(34190.5)
  })
  it("gift threshold base (combinedSubtotal) never counts the charge", () => {
    expect(combinedSubtotal(c)).toBe(30000)
  })
  it("payload trims the description and sends the numeric charge", () => {
    expect(deliveryPayload(c)).toEqual({ date: "2026-12-02", time: "10:30", address_id: "a-1", charge: 500, description: "Gate 2" })
  })
  it("blank description is sent as null", () => {
    expect(deliveryPayload(cart({ productLines: [line(1, { delivery: true })], delivery: { ...ok, description: "  " } }))?.description).toBeNull()
  })
})

describe("AC7 delivery form refusals (Next stays blocked)", () => {
  const ticked = (d: Partial<SaleDelivery>) => cart({ productLines: [line(100, { delivery: true })], delivery: { ...ok, ...d } })
  it("a complete form passes", () => {
    expect(deliveryErrors(ticked({}), TODAY)).toEqual({})
  })
  it("old draft with ticked line but no delivery block -> every required field flagged", () => {
    const e = deliveryErrors(cart({ productLines: [line(100, { delivery: true })] }), TODAY)
    expect(Object.keys(e).sort()).toEqual(["addressId", "date", "time"])
  })
  it("past date refused; today allowed", () => {
    expect(deliveryErrors(ticked({ date: "2026-11-30" }), TODAY).date).toBe("sales.delivery.errors.datePast")
    expect(deliveryErrors(ticked({ date: TODAY }), TODAY).date).toBeUndefined()
  })
  it("missing time / address refused", () => {
    expect(deliveryErrors(ticked({ time: "" }), TODAY).time).toBeTruthy()
    expect(deliveryErrors(ticked({ addressId: "" }), TODAY).addressId).toBeTruthy()
  })
  it("negative, non-number or over ₹1,00,000 charge refused", () => {
    for (const charge of ["-1", "abc", "100000.01"]) expect(deliveryErrors(ticked({ charge }), TODAY).charge).toBeTruthy()
    expect(deliveryErrors(ticked({ charge: "100000" }), TODAY).charge).toBeUndefined()
  })
  it("description over 500 characters refused", () => {
    expect(deliveryErrors(ticked({ description: "x".repeat(501) }), TODAY).description).toBeTruthy()
  })
})

describe("AC6 customer GSTIN (optional)", () => {
  it("blank is allowed", () => expect(gstinValid("")).toBe(true))
  it("spaces removed + upper-cased before checking and sending", () => {
    expect(normaliseGstin(" 33aaaca1234b1z5 ")).toBe("33AAACA1234B1Z5")
    expect(gstinValid(" 33aaaca1234b1z5 ")).toBe(true)
  })
  it("wrong length / shape refused (same rule as the DB check)", () => {
    for (const v of ["33AAACA1234B1Z", "33AAACA1234B1Y5", "AAAAAAAAAAAAAAA"]) expect(gstinValid(v)).toBe(false)
  })
})

describe("en + ta strings", () => {
  it("every delivery + GST key exists in both", () => {
    const flat = (o: object, p = ""): string[] =>
      Object.entries(o).flatMap(([k, v]) => (typeof v === "object" && v ? flat(v, `${p}${k}.`) : [`${p}${k}`]))
    const get = (o: unknown, path: string) => path.split(".").reduce((n: unknown, k) => (n as Record<string, unknown>)?.[k], o)
    for (const key of flat(en.sales.delivery)) expect(get(ta.sales.delivery, key), key).toBeTruthy()
    for (const k of ["customerGst", "customerGstHint", "customerGstInvalid"] as const) expect(ta.sales.review[k]).toBeTruthy()
    expect(ta.service.type.delivery && ta.technician.jobType.delivery).toBeTruthy()
  })
})
