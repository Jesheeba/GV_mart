import { describe, expect, it } from "vitest"
import en from "@/lib/i18n/en.json"
import ta from "@/lib/i18n/ta.json"
import { discussionComplete, discussionGaps, reviewComplete, reviewToLog, needsAmcQuestion, type CartProductLine, type SaleCartState, type SaleDiscussion } from "./types"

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
const d = (over: Partial<SaleDiscussion>): SaleDiscussion => ({ amc: "", amcReason: "", review: "", reviewReason: "", reviewMemberId: "", reviewStars: 0, ...over })

describe("sale discussion: which questions are asked", () => {
  it("spares-only sale asks nothing and is complete", () => {
    const c = cart({ spareLines: [{ spareId: "s", name: "S", price: 10, qty: 1 }] })
    expect(needsAmcQuestion(c)).toBe(false)
    expect(discussionComplete(c)).toBe(true)
  })
  it("warranty is no longer asked (owner 2026-12-02): a non-RO product sale is complete with no answers", () => {
    expect(discussionComplete(cart({ productLines: [line("ac")] }))).toBe(true)
  })
  it("AMC is asked only for an RO sale", () => {
    expect(needsAmcQuestion(cart({ productLines: [line("ro")] }))).toBe(true)
    expect(needsAmcQuestion(cart({ productLines: [line("ac")] }))).toBe(false)
  })
  it("an added AMC plan counts as Yes — AMC not asked", () => {
    const c = cart({ productLines: [line("ro")], amc })
    expect(needsAmcQuestion(c)).toBe(false)
    expect(discussionComplete(c)).toBe(true)
  })
})

describe("sale discussion: Yes continues, No needs a reason", () => {
  const ro = { productLines: [line("ro")] }
  it("unanswered blocks (incl. old drafts with no discussion field)", () => {
    expect(discussionComplete(cart(ro))).toBe(false)
    expect(discussionGaps(cart(ro))).toEqual({ amc: true, review: true })
  })
  it("Yes continues", () => {
    expect(discussionComplete(cart({ ...ro, discussion: d({ amc: "yes" }) }))).toBe(true)
  })
  it("No without a reason blocks; blank or under 3 chars counts as none", () => {
    for (const r of ["", "   ", "ab"]) {
      expect(discussionGaps(cart({ ...ro, discussion: d({ amc: "no", amcReason: r }) })).amc).toBe(true)
    }
  })
  it("No with a reason continues", () => {
    expect(discussionComplete(cart({ ...ro, discussion: d({ amc: "no", amcReason: "Will decide later" }) }))).toBe(true)
  })
  it("only the unanswered question is flagged", () => {
    expect(discussionGaps(cart({ ...ro, discussion: d({ amc: "yes" }) }))).toEqual({ amc: false, review: true })
  })
})

describe("Google review question (Review step, every sale)", () => {
  const spares = { spareLines: [{ spareId: "s", name: "S", price: 10, qty: 1 }] }
  it("is asked even on a spares-only sale and blocks Generate until answered", () => {
    expect(reviewComplete(cart(spares))).toBe(false)
  })
  it("Yes completes it with a member + stars; it does not affect the Items-step check", () => {
    const c = cart({ ...spares, discussion: d({ review: "yes", reviewMemberId: "m1", reviewStars: 5 }) })
    expect(reviewComplete(c, ["m1"])).toBe(true)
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

describe("sale-review-member AC1: review Yes must name the family member and stars", () => {
  const spares = { spareLines: [{ spareId: "s", name: "S", price: 10, qty: 1 }] }
  const yes = (over: Partial<SaleDiscussion>) => cart({ ...spares, discussion: d({ review: "yes", ...over }) })
  it("Yes without a member blocks Generate", () => {
    expect(reviewComplete(yes({ reviewStars: 5 }), ["m1"])).toBe(false)
  })
  it("Yes without stars blocks Generate", () => {
    expect(reviewComplete(yes({ reviewMemberId: "m1" }), ["m1"])).toBe(false)
  })
  it("edge: stars outside 1-5 or fractional block", () => {
    for (const s of [0, 6, 2.5, -1]) expect(reviewComplete(yes({ reviewMemberId: "m1", reviewStars: s }), ["m1"])).toBe(false)
  })
  it("edge: a member not on this customer (switched customer / moved out) blocks", () => {
    expect(reviewComplete(yes({ reviewMemberId: "m-old", reviewStars: 4 }), ["m1"])).toBe(false)
  })
  it("edge: customer with no family members can't complete Yes", () => {
    expect(reviewComplete(yes({ reviewMemberId: "m1", reviewStars: 4 }), [])).toBe(false)
  })
  it("edge: an old draft (pre member/stars fields) answered Yes reads as incomplete", () => {
    const old = { amc: "", amcReason: "", review: "yes", reviewReason: "" } as unknown as SaleDiscussion
    expect(reviewComplete(cart({ ...spares, discussion: old }), ["m1"])).toBe(false)
  })
  it("AC2 input: reviewToLog returns member + stars only for a complete Yes", () => {
    expect(reviewToLog(yes({ reviewMemberId: "m1", reviewStars: 4 }), ["m1"])).toEqual({ memberId: "m1", stars: 4 })
    expect(reviewToLog(yes({ reviewMemberId: "m1" }), ["m1"])).toBeNull()
    expect(reviewToLog(cart({ ...spares, discussion: d({ review: "no", reviewReason: "No phone", reviewMemberId: "m1", reviewStars: 4 }) }), ["m1"])).toBeNull()
  })
  it("AC7: No + reason flow unchanged (member list irrelevant)", () => {
    expect(reviewComplete(cart({ ...spares, discussion: d({ review: "no", reviewReason: "No smartphone" }) }), [])).toBe(true)
  })
  it("en + ta strings for the picker", () => {
    for (const k of ["reviewMemberLabel", "reviewMemberRequired", "reviewStarsLabel", "reviewStarsRequired", "reviewNoMembers", "reviewSaveFailed"] as const) {
      expect(en.sales.discussion[k]).toBeTruthy()
      expect(ta.sales.discussion[k]).toBeTruthy()
    }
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
