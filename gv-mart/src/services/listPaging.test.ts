import { beforeEach, describe, expect, it, vi } from "vitest"

/**
 * PostgREST max_rows = 1000 silently truncates an un-ranged list. These pin that the converted list services keep
 * asking for the next page while a page comes back full, and order deterministically (id tiebreaker) while doing so.
 */
type Call = { method: string; args: unknown[] }
const state: { total: number; queries: { table: string; calls: Call[] }[] } = { total: 0, queries: [] }

function builder(table: string): unknown {
  const q = { table, calls: [] as Call[] }
  state.queries.push(q)
  const handler: ProxyHandler<object> = {
    get(_t, prop: string) {
      if (prop === "then") {
        const range = q.calls.find((c) => c.method === "range")?.args as [number, number] | undefined
        const [from, to] = range ?? [0, 999]
        const n = Math.max(0, Math.min(to, state.total - 1) - from + 1)
        const data = Array.from({ length: n }, (_, i) => ({ id: `row-${from + i}`, invoice_items: [], customers: null }))
        return (resolve: (v: unknown) => void) => resolve({ data, error: null })
      }
      return (...args: unknown[]) => {
        q.calls.push({ method: prop, args })
        return proxy
      }
    },
  }
  const proxy: unknown = new Proxy({}, handler)
  return proxy
}

vi.mock("@/lib/supabase", () => ({ supabase: { from: (table: string) => builder(table) } }))

import { listInvoices } from "@/services/sales"
import { listLeads } from "@/services/automation"
import { listTickets } from "@/services/service"

const rangesFor = (table: string) =>
  state.queries.filter((q) => q.table === table).map((q) => q.calls.find((c) => c.method === "range")?.args)
const ordersOf = (table: string) =>
  state.queries.find((q) => q.table === table)!.calls.filter((c) => c.method === "order").map((c) => c.args[0])

beforeEach(() => {
  state.queries = []
  state.total = 0
})

describe("listInvoices pages past PostgREST max_rows", () => {
  it("a full first page triggers a second request; all 1500 rows come back", async () => {
    state.total = 1500
    const rows = await listInvoices("org-1")
    expect(rows).toHaveLength(1500)
    expect(rangesFor("invoices")).toEqual([[0, 999], [1000, 1999]])
    expect(ordersOf("invoices")).toEqual(["created_at", "id"])
  })
  it("a short first page is the only request", async () => {
    state.total = 3
    expect(await listInvoices("org-1")).toHaveLength(3)
    expect(rangesFor("invoices")).toEqual([[0, 999]])
  })
})

describe("listLeads pages past PostgREST max_rows", () => {
  it("rebuilds the filtered query for every page", async () => {
    state.total = 2001
    const rows = await listLeads("org-1", { source: "walk_in", excludeTest: true })
    expect(rows).toHaveLength(2001)
    expect(rangesFor("leads")).toEqual([[0, 999], [1000, 1999], [2000, 2999]])
    for (const q of state.queries.filter((x) => x.table === "leads")) {
      expect(q.calls.filter((c) => c.method === "eq").map((c) => c.args)).toEqual([["org_id", "org-1"], ["source", "walk_in"], ["is_test", false]])
    }
  })
})

describe("listTickets", () => {
  it("no status filter: pages past 1000", async () => {
    state.total = 1200
    expect(await listTickets("org-1", {})).toHaveLength(1200)
    expect(rangesFor("service_tickets")).toEqual([[0, 999], [1000, 1999]])
  })
  it("status filter: keeps the single 200-row capped request", async () => {
    state.total = 50
    await listTickets("org-1", { status: "open" })
    const qs = state.queries.filter((q) => q.table === "service_tickets")
    expect(qs).toHaveLength(1)
    expect(qs[0].calls.find((c) => c.method === "limit")?.args).toEqual([200])
    expect(qs[0].calls.some((c) => c.method === "range")).toBe(false)
  })
})
