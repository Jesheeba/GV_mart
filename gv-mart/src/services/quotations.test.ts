import { beforeEach, describe, expect, it, vi } from "vitest"

/** quote-line-pricing (build-docs/features/quote-line-pricing.md). The server rules are tested in
 *  supabase/tests/quote_line_pricing.test.sql; this covers what the app sends and shows. */
const calls: { name: string; args: Record<string, unknown> }[] = []
const row = {
  id: "q1",
  quotation_items: [
    { id: "l1", item_type: "product", item_id: "p1", name: "Softener as quoted", item_code: "S-1", qty: 1, price: 46000 },
    { id: "l2", item_type: "product", item_id: null, name: "Custom stand", item_code: null, qty: 1, price: 1400 },
  ],
}
const order = vi.fn()
vi.mock("@/lib/supabase", () => {
  const b: Record<string, unknown> = {}
  Object.assign(b, { select: () => b, eq: () => b, order: (...a: unknown[]) => (order(...a), b), single: () => Promise.resolve({ data: row, error: null }) })
  return {
    supabase: {
      from: () => b,
      rpc: (name: string, args: Record<string, unknown>) => {
        calls.push({ name, args: JSON.parse(JSON.stringify(args)) })
        return Promise.resolve({ data: "q1", error: null })
      },
    },
  }
})

import { createQuotation, getQuotation, updateQuotation } from "./quotations"

beforeEach(() => {
  calls.length = 0
})
const edit = { id: "q1", discountAmount: 0, discountReason: null, validUntil: null, reason: "r" }

describe("quote-line-pricing: what the app sends", () => {
  it("AC5 untouched price/details/content are left out, so the server keeps them", async () => {
    await updateQuotation({ ...edit, items: [{ itemType: "product", itemId: "p1", id: "l1", qty: 2 }] })
    expect(calls[0].args.p_items).toEqual([{ item_type: "product", item_id: "p1", id: "l1", qty: 2 }])
    expect(calls[0].args.p_content).toBeNull()
  })
  it("AC1/AC3 an edited price and a quote-only item are sent", async () => {
    await createQuotation("o", "c", null, [
      { itemType: "product", itemId: "p1", qty: 1, price: 46000 },
      { itemType: "product", itemId: null, name: "Custom stand", qty: 1, price: 1400 },
    ])
    expect(calls[0].args.p_items).toEqual([
      { item_type: "product", item_id: "p1", qty: 1, price: 46000 },
      { item_type: "product", item_id: null, name: "Custom stand", qty: 1, price: 1400 },
    ])
  })
})

describe("AC6 a quote shows its own names, in its own order", () => {
  it("reads the stored name, not the catalogue", async () => {
    const q = await getQuotation("o", "q1")
    expect(q.quotation_items.map((i) => i.itemName)).toEqual(["Softener as quoted", "Custom stand"])
    expect(order).toHaveBeenCalledWith("sort_order", { referencedTable: "quotation_items" })
  })
})
