import { describe, expect, it } from "vitest"
import { amcSubtotal, cartAmcFromPlan, type SaleCartState } from "./types"

// Bug 2026-12-04: New Sale AMC add-on showed plan.price (₹999) for "Silver 4y @ ₹999/yr",
// while create_sale bills price_per_year × years (₹3,996). Plans below mirror the live master rows.
const ro = { productId: "p-ro", name: "ROP DOLPHIN" }
const plan = (name: string, years: number, perYear: number | string | null, price: number | string = perYear ?? 0) => ({
  id: `${name}-${years}`,
  name,
  years,
  price,
  price_per_year: perYear,
})
const cartWith = (amc: SaleCartState["amc"]): SaleCartState => ({ productLines: [], spareLines: [], amc })

describe("AMC add-on price on New Sale = per-year × years (matches create_sale)", () => {
  it("multi-year scheme charges every year, not one year's rate", () => {
    expect(cartAmcFromPlan(ro, plan("Silver", 4, 999)).price).toBe(3996)
    expect(cartAmcFromPlan(ro, plan("Gold", 3, 1999)).price).toBe(5997)
    expect(cartAmcFromPlan(ro, plan("Platinum Plus", 2, 4499)).price).toBe(8998)
  })

  it("different schemes give different totals", () => {
    const totals = [plan("Silver", 1, 1299), plan("Silver", 4, 999), plan("Gold", 1, 2499), plan("Platinum", 1, 4499)].map(
      (p) => cartAmcFromPlan(ro, p).price,
    )
    expect(totals).toEqual([1299, 3996, 2499, 4499])
  })

  it("feeds the bill subtotal", () => {
    expect(amcSubtotal(cartWith(cartAmcFromPlan(ro, plan("Silver", 4, 999))))).toBe(3996)
  })

  it("numeric columns returned as strings still compute", () => {
    expect(cartAmcFromPlan(ro, plan("Silver", 4, "999.00", "999.00")).price).toBe(3996)
  })

  it("old plan with no per-year rate falls back to flat price", () => {
    expect(cartAmcFromPlan(ro, plan("Legacy", 2, null, 2500)).price).toBe(2500)
  })

  it("cart line names the duration so the scheme is identifiable", () => {
    const line = cartAmcFromPlan(ro, plan("Silver", 4, 999))
    expect(line).toMatchObject({ productId: "p-ro", productName: "ROP DOLPHIN", planId: "Silver-4", planName: "Silver (4y)" })
  })
})
