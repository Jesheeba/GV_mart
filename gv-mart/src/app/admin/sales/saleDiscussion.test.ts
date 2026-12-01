import { describe, expect, it } from "vitest"
import en from "@/lib/i18n/en.json"
import ta from "@/lib/i18n/ta.json"
import { discussionComplete, discussionGaps, reviewComplete, needsAmcQuestion, needsWarrantyQuestion, type CartProductLine, type SaleCartState, type SaleDiscussion } from "./types"

const line = (category: CartProductLine["category"]): CartProductLine => ({
  productId: `p-${category}`,
  name: "P",
  brandName: "B",
  modelName: "M",
  category,
  price: 100,
  qty: 1,
  warranty: true,
  warrantyMonths: 12,
  installation: true,
})
const amc = { productId: "p-ro", productName: "P", planId: "a", planName: "Gold", price: 500 }
const cart = (over: Partial<SaleCartState> = {}): SaleCartState => ({ productLines: [], spareLines: [], amc: null, ...over })
const d = (over: Partial<SaleDiscussion>): SaleDiscussion => ({ warranty: "", warrantyReason: "", amc: "", amcReason: "", review: "", reviewReason: "", ...over })

describe("sale discussion: which questions are asked", () => {
  it("spares-only sale asks nothing and is complete", () => {
    const c = cart({ spareLines: [{ spareId: "s", name: "S", price: 10, qty: 1 }] })
    expect(needsWarrantyQuestion(c)).toBe(false)
    expect(needsAmcQuestion(c)).toBe(false)
    expect(discussionComplete(c)).toBe(true)
  })
  it("any product asks warranty once, however many products", () => {
    expect(needsWarrantyQuestion(cart({ productLines: [line("ro"), line("ro")] }))).toBe(true)
  })
  it("AMC is asked only for an RO sale", () => {
    expect(needsAmcQuestion(cart({ productLines: [line("ro")] }))).toBe(true)
    expect(needsAmcQuestion(cart({ productLines: [line("ac")] }))).toBe(false)
  })
  it("an added AMC plan counts as Yes — AMC not asked", () => {
    const c = cart({ productLines: [line("ro")], amc, discussion: d({ warranty: "yes" }) })
    expect(needsAmcQuestion(c)).toBe(false)
    expect(discussionComplete(c)).toBe(true)
  })
})

describe("sale discussion: Yes continues, No needs a reason", () => {
  const ro = { productLines: [line("ro")] }
  it("unanswered blocks (incl. old drafts with no discussion field)", () => {
    expect(discussionComplete(cart(ro))).toBe(false)
    expect(discussionGaps(cart(ro))).toEqual({ warranty: true, amc: true, review: true })
  })
  it("Yes to both continues", () => {
    expect(discussionComplete(cart({ ...ro, discussion: d({ warranty: "yes", amc: "yes" }) }))).toBe(true)
  })
  it("No without a reason blocks; blank or under 3 chars counts as none", () => {
    for (const r of ["", "   ", "ab"]) {
      expect(discussionGaps(cart({ ...ro, discussion: d({ warranty: "no", warrantyReason: r, amc: "yes" }) })).warranty).toBe(true)
    }
  })
  it("No with a reason continues", () => {
    expect(discussionComplete(cart({ ...ro, discussion: d({ warranty: "no", warrantyReason: "Customer in a hurry", amc: "no", amcReason: "Will decide later" }) }))).toBe(true)
  })
  it("only the unanswered question is flagged", () => {
    expect(discussionGaps(cart({ ...ro, discussion: d({ warranty: "yes" }) }))).toEqual({ warranty: false, amc: true, review: true })
  })
})

describe("Google review question (Review step, every sale)", () => {
  const spares = { spareLines: [{ spareId: "s", name: "S", price: 10, qty: 1 }] }
  it("is asked even on a spares-only sale and blocks Generate until answered", () => {
    expect(reviewComplete(cart(spares))).toBe(false)
  })
  it("Yes completes it; it does not affect the Items-step check", () => {
    const c = cart({ ...spares, discussion: d({ review: "yes" }) })
    expect(reviewComplete(c)).toBe(true)
    expect(discussionComplete(cart(spares))).toBe(true)
  })
  it("No needs a reason of 3+ characters", () => {
    expect(reviewComplete(cart({ ...spares, discussion: d({ review: "no", reviewReason: " x " }) }))).toBe(false)
    expect(reviewComplete(cart({ ...spares, discussion: d({ review: "no", reviewReason: "No smartphone" }) }))).toBe(true)
  })
  it("edge: a draft saved before this question existed reads as unanswered, not a crash", () => {
    const old = { warranty: "yes", warrantyReason: "", amc: "yes", amcReason: "" } as unknown as SaleDiscussion
    expect(reviewComplete(cart({ ...spares, discussion: old }))).toBe(false)
  })
})

describe("sale discussion: en + ta strings", () => {
  it("every key has both languages", () => {
    for (const k of Object.keys(en.sales.discussion) as (keyof typeof en.sales.discussion)[]) {
      expect(en.sales.discussion[k]).toBeTruthy()
      expect(ta.sales.discussion[k]).toBeTruthy()
    }
  })
})
