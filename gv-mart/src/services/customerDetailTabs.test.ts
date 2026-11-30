import { beforeEach, describe, expect, it, vi } from "vitest"

/**
 * build-docs/features/customer-detail-tabs.md — data behind the History / Spare / Service / AMC tabs and the
 * family-total write. Supabase is a recording proxy; each table resolves to the rows set in `state.rows`.
 */
const state: {
  calls: { table: string; method: string; args: unknown[] }[]
  rows: Record<string, unknown[]>
  error: Record<string, unknown>
} = { calls: [], rows: {}, error: {} }

function builder(table: string): unknown {
  const handler: ProxyHandler<object> = {
    get(_t, prop: string) {
      if (prop === "then") return (resolve: (v: unknown) => void) => resolve({ data: state.rows[table] ?? [], error: state.error[table] ?? null })
      return (...args: unknown[]) => {
        state.calls.push({ table, method: prop, args })
        return proxy
      }
    },
  }
  const proxy: unknown = new Proxy({}, handler)
  return proxy
}

vi.mock("@/lib/supabase", () => ({ supabase: { from: (table: string) => builder(table) } }))

import { getCustomerSpares, getCustomerTimeline, updateCustomerFamilySize } from "@/services/customers"

const callsOn = (table: string) => state.calls.filter((c) => c.table === table)

beforeEach(() => {
  state.calls = []
  state.rows = {}
  state.error = {}
})

describe("AC2 timeline feeds History, Service and AMC tabs", () => {
  const ticket = (i: number) => ({
    id: `t${i}`,
    name_of_complaint: "Leak",
    type: null,
    status: "completed",
    created_at: `2026-11-${String(10 + (i % 15)).padStart(2, "0")}T00:00:00Z`,
    updated_at: `2026-11-${String(10 + (i % 15)).padStart(2, "0")}T00:00:00Z`,
    invoice_id: null,
    appointments: [],
    invoices: null,
    service_visits: [],
  })
  const amc = (i: number) => ({
    id: `a${i}`,
    product_id: "p1",
    start_date: `2025-01-0${i + 1}`,
    status: "active",
    invoice_id: null,
    products: { name: "RO" },
    amc_plans: { name: "Gold" },
    invoices: null,
  })

  it("keeps older AMC entries when there are 20 newer tickets (no merged cap starving a kind)", async () => {
    state.rows.service_tickets = Array.from({ length: 20 }, (_, i) => ticket(i))
    state.rows.amc_contracts = [amc(0), amc(1)]
    const entries = await getCustomerTimeline("org", "cust")
    expect(entries.filter((e) => e.kind === "ticket")).toHaveLength(20)
    expect(entries.filter((e) => e.kind === "amc")).toHaveLength(2)
    // History order: newest first
    const dates = entries.map((e) => e.date)
    expect([...dates].sort().reverse()).toEqual(dates)
  })

  it("flags a second contract on the same product as a renewal", async () => {
    state.rows.amc_contracts = [amc(1), amc(0)]
    const entries = await getCustomerTimeline("org", "cust")
    const byId = Object.fromEntries(entries.filter((e) => e.kind === "amc").map((e) => [e.id, e]))
    expect(byId.a0).toMatchObject({ isRenewal: false })
    expect(byId.a1).toMatchObject({ isRenewal: true })
  })
})

describe("AC2 Spare tab: getCustomerSpares", () => {
  it("queries only spare lines on this customer's invoices in this org", async () => {
    await getCustomerSpares("org", "cust")
    const eqs = callsOn("invoice_items").filter((c) => c.method === "eq").map((c) => c.args)
    expect(eqs).toContainEqual(["invoices.customer_id", "cust"])
    expect(eqs).toContainEqual(["invoices.org_id", "org"])
    expect(eqs).toContainEqual(["item_type", "spare"])
    expect(callsOn("products")).toHaveLength(0)
  })

  it("maps name, qty, line amount (qty x price - discount) and invoice date", async () => {
    state.rows.invoice_items = [
      { id: "l1", item_type: "spare", item_id: "s1", qty: 2, price: 150, discount: 20, invoices: { created_at: "2026-11-01T00:00:00Z" } },
      { id: "l2", item_type: "spare", item_id: "gone", qty: 1, price: 80, discount: 0, invoices: { created_at: "2026-10-01T00:00:00Z" } },
    ]
    state.rows.spares = [{ id: "s1", name: "Sediment filter" }]
    const rows = await getCustomerSpares("org", "cust")
    expect(rows).toEqual([
      { id: "l1", name: "Sediment filter", qty: 2, amount: 280, date: "2026-11-01T00:00:00Z" },
      // edge: spare master row deleted -> "—", line still listed
      { id: "l2", name: "—", qty: 1, amount: 80, date: "2026-10-01T00:00:00Z" },
    ])
  })

  it("empty state: no spare lines -> []", async () => {
    expect(await getCustomerSpares("org", "cust")).toEqual([])
  })

  it("surfaces a query error instead of showing an empty list", async () => {
    state.error.invoice_items = { message: "boom" }
    await expect(getCustomerSpares("org", "cust")).rejects.toEqual({ message: "boom" })
  })
})

describe("AC3/AC6 updateCustomerFamilySize", () => {
  it("writes only family_size on this customer and forces a single-row result", async () => {
    await updateCustomerFamilySize("cust", 5)
    const c = callsOn("customers")
    expect(c.find((x) => x.method === "update")?.args[0]).toEqual({ family_size: 5 })
    expect(c.find((x) => x.method === "eq")?.args).toEqual(["id", "cust"])
    expect(c.some((x) => x.method === "single")).toBe(true)
  })

  it("clearing the total writes null (Not set)", async () => {
    await updateCustomerFamilySize("cust", null)
    expect(callsOn("customers").find((x) => x.method === "update")?.args[0]).toEqual({ family_size: null })
  })

  it("an RLS-blocked / failed write throws (caller shows an error)", async () => {
    state.error.customers = { message: "JSON object requested, multiple (or no) rows returned" }
    await expect(updateCustomerFamilySize("cust", 4)).rejects.toBeTruthy()
  })
})
