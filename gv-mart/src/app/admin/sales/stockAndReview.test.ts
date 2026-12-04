import { describe, expect, it } from "vitest"
import en from "@/lib/i18n/en.json"
import ta from "@/lib/i18n/ta.json"
import { capQty, loggedGoogleReview, stockAddError } from "./types"

describe("owner 2026-12-02: out-of-stock items can't be picked on a sale", () => {
  it("0 in stock -> refused", () => expect(stockAddError(0, 0, 1)).toEqual({ key: "sales.items.outOfStock", count: 0 }))
  it("edge: no inventory record -> treated as 0, refused", () => expect(stockAddError(undefined, 0, 1)?.key).toBe("sales.items.outOfStock"))
  it("in stock and enough -> allowed", () => expect(stockAddError(5, 0, 5)).toBeNull())
  it("asking for more than is left (counting what's already in the cart) -> refused with what's left", () => {
    expect(stockAddError(5, 3, 3)).toEqual({ key: "sales.items.notEnoughStock", count: 2 })
    expect(stockAddError(5, 3, 2)).toBeNull()
    expect(stockAddError(5, 5, 1)).toEqual({ key: "sales.items.notEnoughStock", count: 0 })
  })
})

describe("cart line quantity can't exceed stock", () => {
  it("caps at stock minus the item's other lines", () => {
    expect(capQty(10, 5, 0)).toBe(5)
    expect(capQty(10, 5, 2)).toBe(3)
    expect(capQty(3, 5, 0)).toBe(3)
  })
  it("edge: never below 1 or fractional; junk input -> 1", () => {
    expect(capQty(0, 5, 0)).toBe(1)
    expect(capQty(2.7, 5, 0)).toBe(2)
    expect(capQty(Number.NaN, 5, 0)).toBe(1)
    expect(capQty(4, 0, 0)).toBe(1)
  })
})

describe("Google review already logged for the family -> not asked again", () => {
  it("no members / none reviewed -> null (question asked)", () => {
    expect(loggedGoogleReview(undefined)).toBeNull()
    expect(loggedGoogleReview([{ name: "A", google_review_stars: null, moved_out_at: null }])).toBeNull()
  })
  it("AC5: any active member with stars -> names who gave the best stars", () => {
    expect(loggedGoogleReview([{ name: "Ravi", google_review_stars: 4, moved_out_at: null }, { name: "Priya", google_review_stars: 5, moved_out_at: null }])).toEqual({ name: "Priya", stars: 5 })
    expect(en.sales.discussion.reviewAlreadyGiven).toContain("{{name}}")
    expect(ta.sales.discussion.reviewAlreadyGiven).toContain("{{name}}")
  })
  it("edge: a moved-out member's review doesn't count", () => {
    expect(loggedGoogleReview([{ name: "A", google_review_stars: 5, moved_out_at: "2026-11-01T00:00:00Z" }])).toBeNull()
  })
  it("en + ta strings", () => {
    expect(ta.sales.items.outOfStock && ta.sales.items.notEnoughStock && ta.sales.discussion.reviewAlreadyGiven).toBeTruthy()
    expect(en.sales.items.outOfStock).toContain("{{name}}")
  })
})
