import { describe, expect, it, vi } from "vitest"

/**
 * Billing-blocker inventory cleanup (2026-11-02) — searchProducts backs the
 * InstallationSelectStep picker a technician uses to log what they just
 * installed. It must only ever offer active products: once the old demo
 * catalog is archived (is_active=false), a technician should never be able
 * to pick one of those rows for a new installation.
 */
const calls: { method: string; args: unknown[] }[] = []

function fromBuilder(): unknown {
  const handler: ProxyHandler<object> = {
    get(_t, prop: string) {
      if (prop === "then") {
        return (resolve: (v: unknown) => void) => resolve({ data: [{ id: "p1", name: "Aakash's active RO" }], error: null })
      }
      return (...args: unknown[]) => {
        calls.push({ method: prop, args })
        return proxy
      }
    },
  }
  const proxy: unknown = new Proxy({}, handler)
  return proxy
}

vi.mock("@/lib/supabase", () => ({
  supabase: { from: () => fromBuilder() },
}))

import { searchProducts } from "@/services/technician"

describe("searchProducts", () => {
  it("filters to is_active=true (never offers an archived product to a technician)", async () => {
    calls.length = 0
    await searchProducts("org-1", "")
    expect(calls).toEqual(
      expect.arrayContaining([
        { method: "eq", args: ["org_id", "org-1"] },
        { method: "eq", args: ["is_active", true] },
      ])
    )
  })

  it("still applies the search term via ilike alongside the active filter", async () => {
    calls.length = 0
    await searchProducts("org-1", "RO")
    expect(calls).toEqual(expect.arrayContaining([{ method: "ilike", args: ["name", "%RO%"] }]))
  })

  it("audit AC8: a search also looks up matching categories and their active products, without duplicates", async () => {
    calls.length = 0
    const result = await searchProducts("org-1", "Softener")
    expect(calls).toEqual(expect.arrayContaining([{ method: "ilike", args: ["name", "%Softener%"] }]))
    // the fake answers every query with p1, so the name hit and the category hit are the same row: returned once
    expect(calls.some((c) => c.method === "in" && c.args[0] === "product_category_id")).toBe(true)
    expect(result).toEqual([{ id: "p1", name: "Aakash's active RO" }])
    const activeFilters = calls.filter((c) => c.method === "eq" && c.args[0] === "is_active" && c.args[1] === true)
    expect(activeFilters.length).toBe(2) // both product queries stay active-only
  })

  it("returns the rows from the query as-is", async () => {
    const result = await searchProducts("org-1", "")
    expect(result).toEqual([{ id: "p1", name: "Aakash's active RO" }])
  })
})
