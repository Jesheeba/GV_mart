import { beforeEach, describe, expect, it, vi } from "vitest"
import en from "@/lib/i18n/en.json"

/**
 * Customer working cards (build-docs/features/customer-cards.md, 20270223100000_customer_cards.sql).
 * The card rules themselves are tested in SQL (rehearsal); these tests pin the app side: the card list matches the
 * SQL allow-list, the list is paged server-side (no id list in a URL), and its rows come back in the RPC's order.
 */
const calls: { kind: string; method: string; args: unknown[] }[] = []
let rpcResult: { data: unknown; error: unknown } = { data: null, error: null }
let rowsResult: unknown[] = []

function builder(kind: string): unknown {
  const proxy: unknown = new Proxy(
    {},
    {
      get(_t, prop: string) {
        if (prop === "then") return (resolve: (v: unknown) => void) => resolve({ data: rowsResult, error: null })
        return (...args: unknown[]) => {
          calls.push({ kind, method: prop, args })
          return proxy
        }
      },
    }
  )
  return proxy
}

vi.mock("@/lib/supabase", () => ({
  supabase: {
    from: (table: string) => builder(`from:${table}`),
    rpc: (name: string, args: unknown) => {
      calls.push({ kind: "rpc", method: name, args: [args] })
      return Promise.resolve(rpcResult)
    },
  },
}))

import { CUSTOMER_CARDS, getCustomerCardCounts, listCustomers } from "@/services/customers"

// The allow-list is re-issued as cards are added (Paid Service Due: 20270317100000), so read its latest definition.
const migration = Object.entries(
  import.meta.glob("../../supabase/migrations/2027*.sql", { query: "?raw", import: "default", eager: true }) as Record<string, string>
)
  .filter(([, sql]) => /function public\._customer_card_keys\(\)/.test(sql))
  .sort(([a], [b]) => a.localeCompare(b))
  .at(-1)![1]

beforeEach(() => {
  calls.length = 0
  rpcResult = { data: null, error: null }
  rowsResult = []
})

describe("AC1: the card set", () => {
  it("CUSTOMER_CARDS is exactly the SQL allow-list (_customer_card_keys), in the same order", () => {
    const sql = migration.match(/select array\[([^\]]+)\]/)![1]
    const sqlKeys = [...sql.matchAll(/'([a-zA-Z]+)'/g)].map((m) => m[1])
    expect([...CUSTOMER_CARDS]).toEqual(sqlKeys)
  })

  it("every card has an English label, and the six old labels are gone", () => {
    const filters = en.customers.filters as Record<string, string>
    for (const key of CUSTOMER_CARDS) expect(filters[key], key).toBeTruthy()
    for (const old of ["quickAll", "hasAmc", "amcDueSoon", "dormant", "app", "needsReview"]) expect(filters).not.toHaveProperty(old)
    expect(filters.total).toBe("Total Customers")
    expect(filters.inactive).toBe("Inactive Customers")
    expect(en.customers.statsLine).not.toMatch(/dormant|hasAmc/)
  })

  it("AC1 by the end of Phase 4: 11 cards (Location covers pinned + notPinned), incl. Paid Service Due", () => {
    expect(CUSTOMER_CARDS.filter((k) => k !== "notPinned")).toHaveLength(11)
    expect(CUSTOMER_CARDS).toContain("paidServiceDue")
  })
})

describe("AC2/AC5: listCustomers pages through customer_card_list", () => {
  it("defaults to the total card, sends only set filters, and computes limit/offset from the page", async () => {
    rpcResult = { data: { total: 0, ids: [] }, error: null }
    await listCustomers("org", { search: "ravi", area: "", hasWarranty: false, pincode: undefined }, 3)
    const rpc = calls.find((c) => c.kind === "rpc")!
    expect(rpc.method).toBe("customer_card_list")
    expect(rpc.args[0]).toEqual({ p_card: "total", p_filters: { search: "ravi" }, p_limit: 20, p_offset: 40 })
  })

  it("passes the chosen card and a custom page size (export)", async () => {
    rpcResult = { data: { total: 0, ids: [] }, error: null }
    await listCustomers("org", { card: "inactive", hasWarranty: true }, 1, 200)
    expect(calls.find((c) => c.kind === "rpc")!.args[0]).toEqual({
      p_card: "inactive",
      p_filters: { hasWarranty: true },
      p_limit: 200,
      p_offset: 0,
    })
  })

  it("count is the RPC's exact total; rows are read only for the page's ids and keep the RPC order", async () => {
    rpcResult = { data: { total: 15843, ids: ["c3", "c1", "c2"] }, error: null }
    rowsResult = [{ id: "c1" }, { id: "c2" }, { id: "c3" }]
    const res = await listCustomers("org", { card: "inactive" }, 1)
    expect(res.count).toBe(15843)
    expect(res.rows.map((r) => r.id)).toEqual(["c3", "c1", "c2"])
    const inCall = calls.find((c) => c.kind === "from:customers" && c.method === "in")!
    expect(inCall.args).toEqual(["id", ["c3", "c1", "c2"]])
  })

  it("an empty page makes no row read", async () => {
    rpcResult = { data: { total: 0, ids: [] }, error: null }
    const res = await listCustomers("org", { card: "amcExpired" }, 1)
    expect(res).toEqual({ rows: [], count: 0, pageSize: 20 })
    expect(calls.some((c) => c.kind === "from:customers")).toBe(false)
  })

  it("a row hidden by RLS is skipped, not returned as undefined", async () => {
    rpcResult = { data: { total: 2, ids: ["c1", "c2"] }, error: null }
    rowsResult = [{ id: "c2" }]
    const res = await listCustomers("org", {}, 1)
    expect(res.rows).toEqual([{ id: "c2" }])
  })

  it("an RPC error is thrown (the page shows its error/Retry state)", async () => {
    rpcResult = { data: null, error: new Error("customer_card_list: unknown card x") }
    await expect(listCustomers("org", {}, 1)).rejects.toThrow("unknown card")
  })
})

describe("AC2: getCustomerCardCounts", () => {
  it("returns the RPC's counts object", async () => {
    rpcResult = { data: { total: 5, inactive: 3 }, error: null }
    await expect(getCustomerCardCounts()).resolves.toEqual({ total: 5, inactive: 3 })
    expect(calls[0]).toMatchObject({ kind: "rpc", method: "customer_card_counts" })
  })

  it("throws on error instead of showing invented numbers", async () => {
    rpcResult = { data: null, error: new Error("not permitted") }
    await expect(getCustomerCardCounts()).rejects.toThrow("not permitted")
  })
})
