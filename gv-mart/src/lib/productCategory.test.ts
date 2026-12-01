import { describe, expect, it } from "vitest"
import { checkProductCategoryName, matchesCategoryFilter } from "./productCategory"

// product-categories (build-docs/features/product-categories.md)
const existing = [
  { id: "c1", name: "Domestic RO" },
  { id: "c2", name: "Softener" },
]

describe("checkProductCategoryName", () => {
  it("AC2 accepts a new name and trims it", () => {
    expect(checkProductCategoryName("  Iron Remover ", existing)).toEqual({ ok: true, name: "Iron Remover" })
  })
  it("AC4 rejects blank and whitespace-only names", () => {
    expect(checkProductCategoryName("", existing)).toEqual({ ok: false, error: "blank" })
    expect(checkProductCategoryName("   ", existing)).toEqual({ ok: false, error: "blank" })
  })
  it("AC4 rejects names over 60 characters, accepts exactly 60", () => {
    expect(checkProductCategoryName("x".repeat(61), existing)).toEqual({ ok: false, error: "tooLong" })
    expect(checkProductCategoryName("x".repeat(60), existing).ok).toBe(true)
  })
  it("AC4 rejects a duplicate in any letter case and points at the existing one", () => {
    expect(checkProductCategoryName("softener", existing)).toEqual({ ok: false, error: "duplicate", existingId: "c2" })
    expect(checkProductCategoryName(" DOMESTIC ro ", existing)).toEqual({ ok: false, error: "duplicate", existingId: "c1" })
  })
  it("AC4 renaming a category to its own name (case change) is not a duplicate", () => {
    expect(checkProductCategoryName("SOFTENER", existing, "c2")).toEqual({ ok: true, name: "SOFTENER" })
  })
})

// Phase 1 (AC3, Masters list) + Phase 3 (AC9, Inventory) share this filter.
describe("matchesCategoryFilter", () => {
  it("AC3/AC9 empty filter shows everything", () => {
    expect(matchesCategoryFilter("c1", "")).toBe(true)
    expect(matchesCategoryFilter(null, "")).toBe(true)
  })
  it("AC3/AC9 'none' shows only products with no category", () => {
    expect(matchesCategoryFilter(null, "none")).toBe(true)
    expect(matchesCategoryFilter(undefined, "none")).toBe(true)
    expect(matchesCategoryFilter("c1", "none")).toBe(false)
  })
  it("AC3/AC9 a category id shows only that category", () => {
    expect(matchesCategoryFilter("c1", "c1")).toBe(true)
    expect(matchesCategoryFilter("c2", "c1")).toBe(false)
    expect(matchesCategoryFilter(null, "c1")).toBe(false)
  })
})
