import { beforeEach, describe, expect, it, vi } from "vitest"
import en from "@/lib/i18n/en.json"
import ta from "@/lib/i18n/ta.json"

/**
 * Customer Dashboard (build-docs/features/customer-dashboard.md, 20270322100000_customer_dashboard.sql; filters + 'churned'
 * key since 20270325100000_customer_reports.sql).
 * Every metric rule (New, Active, Repeat, Reactivated, Retention, revenue, rating, service due, cross-sell, escalations,
 * referrals, rewards, AC2 count = list, AC10, AC11, Working Dashboard match, master only) is tested in SQL (rehearsal).
 * These tests pin the app side: the key list matches SQL, what each call sends, paging, "–" on zero, and labels.
 */
const calls: { kind: string; method: string; args: unknown }[] = []
let rpcResult: { data: unknown; error: unknown } = { data: null, error: null }
let rowsResult: unknown[] = []

vi.mock("@/lib/supabase", () => ({
  supabase: {
    rpc: (name: string, args: unknown) => {
      calls.push({ kind: "rpc", method: name, args })
      return Promise.resolve(rpcResult)
    },
    from: (table: string) => {
      const q = {
        select: () => q,
        is: () => q,
        in: (col: string, ids: unknown) => {
          calls.push({ kind: "from", method: `${table}.in`, args: [col, ids] })
          return q
        },
        then: (res: (v: unknown) => unknown) => res({ data: rowsResult, error: null }),
      }
      return q
    },
  },
}))

import { DASHBOARD_PAGE_SIZE, METRIC_KEYS, getCustomerDashboard, listDashboardCustomers, listReferrals, ratio } from "@/services/customerDashboard"

// the latest definition of _customer_metric_keys across the migrations (it is re-issued as phases add keys)
const migration = Object.entries(import.meta.glob("../../supabase/migrations/2027*.sql", { query: "?raw", import: "default", eager: true }) as Record<string, string>)
  .sort(([a], [b]) => a.localeCompare(b))
  .map(([, sql]) => sql)
  .filter((sql) => /function public\._customer_metric_keys\(\)/.test(sql))
  .at(-1)!
const RANGE = { from: "2026-12-01", to: "2026-12-31" }
const lookup = (dict: unknown, key: string) => key.split(".").reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], dict)

beforeEach(() => {
  calls.length = 0
  rpcResult = { data: null, error: null }
  rowsResult = []
})

describe("one shared place: the key list", () => {
  it("METRIC_KEYS is exactly SQL _customer_metric_keys, in order", () => {
    const body = migration.match(/_customer_metric_keys\(\)[\s\S]*?select array\[([^\]]+)\]/)![1]
    expect([...METRIC_KEYS]).toEqual([...body.matchAll(/'([a-zA-Z]+)'/g)].map((m) => m[1]))
  })
})

describe("what each call sends", () => {
  it("dashboard sends the period and the filters (none by default)", async () => {
    rpcResult = { data: { counts: {} }, error: null }
    await getCustomerDashboard(RANGE)
    expect(calls[0]).toEqual({ kind: "rpc", method: "report_customer_dashboard", args: { p_from: "2026-12-01", p_to: "2026-12-31", p_filters: {} } })
    await getCustomerDashboard(RANGE, { area: "Kattur", status: "inactive" })
    expect(calls[1].args).toEqual({ p_from: "2026-12-01", p_to: "2026-12-31", p_filters: { area: "Kattur", status: "inactive" } })
  })

  it("AC2: a box list pages the same SQL rows and keeps their order", async () => {
    rpcResult = { data: { total: 45, ids: ["c3", "c1"] }, error: null }
    rowsResult = [{ id: "c1" }, { id: "c3" }]
    const res = await listDashboardCustomers("reactivated", RANGE, 3)
    expect(calls[0].args).toEqual({ p_metric: "reactivated", p_from: "2026-12-01", p_to: "2026-12-31", p_limit: DASHBOARD_PAGE_SIZE, p_offset: 40, p_filters: {} })
    expect(res.count).toBe(45)
    expect(res.rows.map((r) => r.id)).toEqual(["c3", "c1"])
  })

  it("an empty list makes no row query", async () => {
    rpcResult = { data: { total: 0, ids: [] }, error: null }
    expect(await listDashboardCustomers("new", RANGE, 1)).toEqual({ rows: [], count: 0, pageSize: DASHBOARD_PAGE_SIZE })
    expect(calls.filter((c) => c.kind === "from")).toHaveLength(0)
  })

  it("referrals page", async () => {
    rpcResult = { data: { total: 1, rows: [{ customer_id: "c1" }] }, error: null }
    const res = await listReferrals(RANGE, 1)
    expect(calls[0]).toEqual({ kind: "rpc", method: "report_customer_referrals", args: { p_from: "2026-12-01", p_to: "2026-12-31", p_limit: 20, p_offset: 0, p_filters: {} } })
    expect(res.count).toBe(1)
  })

  it("RPC errors are thrown (e.g. non-master refused)", async () => {
    rpcResult = { data: null, error: { message: "customer dashboard: master only" } }
    await expect(getCustomerDashboard(RANGE)).rejects.toEqual({ message: "customer dashboard: master only" })
  })
})

describe("division by zero shows –", () => {
  it("ratio is null on a zero denominator, else one decimal %", () => {
    expect(ratio(3, 0)).toBeNull()
    expect(ratio(0, 0)).toBeNull()
    expect(ratio(1, 3)).toBe(33.3)
    expect(ratio(15843, 15850)).toBe(100)
    expect(ratio(2, 4)).toBe(50)
  })
})

describe("labels in en and ta", () => {
  const keys = [
    "reports.tabs.customerDashboard",
    ...["total", "new", "active", "inactive", "repeat", "reactivated", "retention", "existingRevenue", "newRevenue", "rating", "serviceDue", "amcRenewalDue", "crossSell", "escalation", "referrals", "rewards"].map((b) => `reports.customerDashboard.boxes.${b}`),
    ...["repeatRate", "retentionSub", "customersN", "ratingsN", "serviceDueSub", "referralsSub", "pointsValue", "rewardsSub", "asOf", "openList", "footnote", "emptyList", "pageOf", "prevPage", "nextPage"].map((x) => `reports.customerDashboard.${x}`),
    ...["referrer", "customer", "date", "status", "kind.customer", "kind.staff", "statuses.converted", "statuses.pending"].map((x) => `reports.customerDashboard.referrals.${x}`),
  ]
  it.each(keys)("%s", (key) => {
    expect(lookup(en, key), `en ${key}`).toBeTruthy()
    expect(lookup(ta, key), `ta ${key}`).toBeTruthy()
  })

  it("14 KPI boxes + 2 extra boxes (spec Part E)", () => {
    expect(Object.keys(en.reports.customerDashboard.boxes)).toHaveLength(16)
  })
})
