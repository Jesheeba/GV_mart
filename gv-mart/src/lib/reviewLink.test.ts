import { describe, expect, it } from "vitest"
import { qualifiesForGoogleReview, safeGoogleUrl } from "./reviewLink"

// build-docs/features/customer-whatsapp-rating.md AC3/AC4/AC8
describe("qualifiesForGoogleReview", () => {
  it("AC3/AC8 at threshold 5 only a 5 qualifies", () => {
    expect(qualifiesForGoogleReview(5, 5)).toBe(true)
    expect(qualifiesForGoogleReview(4, 5)).toBe(false)
    expect(qualifiesForGoogleReview(1, 5)).toBe(false)
  })
  it("AC8 follows a lower admin threshold", () => {
    expect(qualifiesForGoogleReview(4, 4)).toBe(true)
    expect(qualifiesForGoogleReview(3.5, 4)).toBe(false)
  })
  it("edge no rating yet, or no setting loaded -> default 5", () => {
    expect(qualifiesForGoogleReview(null, 5)).toBe(false)
    expect(qualifiesForGoogleReview(undefined, 5)).toBe(false)
    expect(qualifiesForGoogleReview(4, undefined)).toBe(false)
    expect(qualifiesForGoogleReview(5, null)).toBe(true)
  })
})

describe("safeGoogleUrl", () => {
  it("keeps https links", () => {
    expect(safeGoogleUrl("https://g.page/r/abc/review")).toBe("https://g.page/r/abc/review")
  })
  it("security drops javascript:, http:, garbage and empty", () => {
    expect(safeGoogleUrl("javascript:alert(1)")).toBeNull()
    expect(safeGoogleUrl("http://g.page/r/abc")).toBeNull()
    expect(safeGoogleUrl("not a url")).toBeNull()
    expect(safeGoogleUrl("")).toBeNull()
    expect(safeGoogleUrl(null)).toBeNull()
  })
})
