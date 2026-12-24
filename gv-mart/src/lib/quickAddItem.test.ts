import { describe, expect, it } from "vitest"
import { canQuickAddItem, findItemClash, quickAddItemArgs, quickCreateLineQty } from "./quickAddItem"

describe("product-one-name AC5: who sees + Add", () => {
  it("office roles can add where no stock is created", () => {
    expect(["master", "sales_admin", "operation_admin"].map((r) => canQuickAddItem(r, false))).toEqual([true, true, true])
  })
  it("only the owner can add where opening stock is asked (New Sale, Rent out)", () => {
    expect(["master", "sales_admin", "operation_admin"].map((r) => canQuickAddItem(r, true))).toEqual([true, false, false])
  })
  it("technicians, customers and unknown roles never can", () => {
    expect(["technician", "customer", undefined, null].some((r) => canQuickAddItem(r, false))).toBe(false)
  })
})

describe("product-one-name AC6: duplicates", () => {
  const items = [{ name: "Grand RO Kent", is_active: true }, { name: "Old RO", is_active: false }]
  it("same name in any case or spacing is a clash, active or switched off", () => {
    expect(findItemClash(items, "  grand  ro KENT ")?.is_active).toBe(true)
    expect(findItemClash(items, "old ro")?.is_active).toBe(false)
  })
  it("a different name is not", () => {
    expect(findItemClash(items, "Grand RO")).toBeUndefined()
  })
})

describe("product-one-name AC1/AC4: RPC arguments", () => {
  it("product: tidy name, numbers, no brand or model, blanks left out", () => {
    expect(quickAddItemArgs("product", { name: " Aqua   15L ", category: "ro", product_category_id: "", price: "8999.50", hsn_code: " ", warranty_months: "" })).toEqual({
      p_item_type: "product",
      p_name: "Aqua 15L",
      p_price: 8999.5,
      p_category: "ro",
    })
  })
  it("product: optional fields and opening stock are sent when filled", () => {
    expect(quickAddItemArgs("product", { name: "X", category: "ac", product_category_id: "c1", price: "10", hsn_code: "8421", warranty_months: "24", opening_stock: "3" })).toEqual({
      p_item_type: "product",
      p_name: "X",
      p_price: 10,
      p_category: "ac",
      p_product_category_id: "c1",
      p_hsn_code: "8421",
      p_warranty_months: 24,
      p_opening_stock: 3,
    })
  })
  it("spare: never sends product fields", () => {
    expect(quickAddItemArgs("spare", { name: "Filter", price: "250.5", category: "ro", warranty_months: "12" })).toEqual({ p_item_type: "spare", p_name: "Filter", p_price: 250.5 })
  })
})

describe("New Sale: cart qty of a just-added item", () => {
  it("uses the qty box, never above the opening stock; blank or junk is 1", () => {
    expect([quickCreateLineQty("2", 5), quickCreateLineQty("9", 3), quickCreateLineQty("", 3), quickCreateLineQty("abc", 3)]).toEqual([2, 3, 1, 1])
  })
})
