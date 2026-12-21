import { describe, expect, it } from "vitest"
import { canOfferCreate, findProductClash, quickCreateLineQty, quickProductInsert } from "./quickCreateProduct"

const p = (id: string, name: string, is_active = true, brand_id = "b1", model_id = "m1") => ({ id, name, brand_id, model_id, is_active })

describe("quick-create product: when the picker offers '+ Create product'", () => {
  it("AC1 offers create for a typed name that matches no active product", () => {
    expect(canOfferCreate([p("1", "Aqua 12L")], "Aqua 15L")).toBe(true)
  })
  it("AC1 hides create when the typed text is an active product's exact name (case/space-insensitive)", () => {
    expect(canOfferCreate([p("1", "Aqua 12L")], "  aqua   12l ")).toBe(false)
  })
  it("edge: hides create for empty / whitespace-only text", () => {
    expect(canOfferCreate([], "   ")).toBe(false)
  })
  it("edge: a switched-off product with that name doesn't hide create (the dialog blocks it instead)", () => {
    expect(canOfferCreate([p("1", "Aqua 12L", false)], "Aqua 12L")).toBe(true)
  })
})

describe("quick-create product: duplicate guard", () => {
  const list = [p("1", "Aqua 12L"), p("2", "Old RO", false)]
  it("AC4 finds an active product with the same name + brand + model", () => {
    expect(findProductClash(list, "aqua  12l", "b1", "m1")?.id).toBe("1")
  })
  it("AC4 finds a switched-off duplicate too", () => {
    expect(findProductClash(list, "Old RO", "b1", "m1")?.is_active).toBe(false)
  })
  it("edge: same name under another brand or model is not a clash", () => {
    expect(findProductClash(list, "Aqua 12L", "b2", "m1")).toBeUndefined()
    expect(findProductClash(list, "Aqua 12L", "b1", "m2")).toBeUndefined()
  })
})

describe("quick-create product: insert payload", () => {
  const base = { name: "  Aqua   15L ", brand_id: "b1", model_id: "m1", category: "ro", product_category_id: "", price: "8999.50", hsn_code: " ", warranty_months: "" }
  it("AC2 maps the form like Masters → Products: trimmed name, numbers, blanks to null, warranty default 12", () => {
    expect(quickProductInsert("org", base)).toEqual({
      org_id: "org",
      name: "Aqua 15L",
      brand_id: "b1",
      model_id: "m1",
      category: "ro",
      product_category_id: null,
      price: 8999.5,
      hsn_code: null,
      warranty_months: 12,
    })
  })
  it("edge: warranty 0 stays 0 (not replaced by the default)", () => {
    expect(quickProductInsert("org", { ...base, warranty_months: "0" }).warranty_months).toBe(0)
  })
  it("edge: optional fields never touched in the form (undefined) map to null / default", () => {
    const row = quickProductInsert("org", { name: "X", brand_id: "b1", model_id: "m1", category: "ro", price: "10" })
    expect(row.hsn_code).toBeNull()
    expect(row.product_category_id).toBeNull()
    expect(row.warranty_months).toBe(12)
  })
  it("keeps a chosen category and HSN", () => {
    const row = quickProductInsert("org", { ...base, product_category_id: "c1", hsn_code: "8421" })
    expect(row.product_category_id).toBe("c1")
    expect(row.hsn_code).toBe("8421")
  })
})

describe("quick-create product: cart qty", () => {
  it("AC3 uses the qty box when opening stock covers it", () => {
    expect(quickCreateLineQty("2", 5)).toBe(2)
  })
  it("AC3 never exceeds the opening stock", () => {
    expect(quickCreateLineQty("9", 3)).toBe(3)
  })
  it("edge: blank / 0 / junk qty becomes 1", () => {
    expect(quickCreateLineQty("", 3)).toBe(1)
    expect(quickCreateLineQty("0", 3)).toBe(1)
    expect(quickCreateLineQty("abc", 3)).toBe(1)
  })
})
