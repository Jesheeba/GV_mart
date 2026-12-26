import { beforeEach, describe, expect, it, vi } from "vitest"
import en from "@/lib/i18n/en.json"
import ta from "@/lib/i18n/ta.json"

/**
 * Customer reports (build-docs/features/customer-reports.md, 20270325100000_customer_reports.sql).
 * Every report rule (buckets, bands, ownership, water problems, segments, completeness, ratings, AC2 count = list, AC10,
 * filters, access, audit) is tested in SQL (rehearsal). These tests pin the app side: names shared with SQL, what each
 * call sends, the small sums done here, labels, and that "Do not build" reports have no place (AC12).
 */
const calls: { method: string; args: unknown }[] = []
let rpcResult: { data: unknown; error: unknown } = { data: null, error: null }

vi.mock("@/lib/supabase", () => ({
  supabase: {
    rpc: (name: string, args: unknown) => {
      calls.push({ method: name, args })
      return Promise.resolve(rpcResult)
    },
    from: () => {
      const q = { select: () => q, is: () => q, in: () => q, then: (res: (v: unknown) => unknown) => res({ data: [], error: null }) }
      return q
    },
  },
}))

const downloads: { name: string; csv: string }[] = []
vi.mock("@/services/reports", async (orig) => ({
  ...(await orig<typeof import("@/services/reports")>()),
  downloadCsv: (name: string, csv: string) => downloads.push({ name, csv }),
}))

import {
  COMPLETENESS_GROUPS,
  FILTER_KEYS,
  INACTIVE_SORTS,
  INACTIVITY_BUCKETS,
  REASONS,
  REPORT_PAGE_SIZE,
  SEGMENT_DIMS,
  VALUE_BANDS,
  bandRanges,
  cleanFilters,
  count,
  exportReport,
  getCustomerReports,
  getNewByMonth,
  listFeedback,
  listInactive,
  listReportCustomers,
  ppChange,
  purchaseFrequency,
  segmentKeys,
  setCustomerInactivity,
  setRatingReason,
  type CustomerReports,
} from "@/services/customerReports"
import { orderKeys } from "@/hooks/useColumnPrefs"
import { settingsSchema } from "@/lib/validation/settings"

const migration = Object.values(
  import.meta.glob("../../supabase/migrations/20270325100000_customer_reports.sql", { query: "?raw", import: "default", eager: true })
)[0] as string
const RANGE = { from: "2026-12-01", to: "2026-12-31" }
const lookup = (dict: unknown, key: string) => key.split(".").reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], dict)
const quoted = (sql: string) => [...sql.matchAll(/'([a-z_]+)'/g)].map((m) => m[1])

beforeEach(() => {
  calls.length = 0
  downloads.length = 0
  rpcResult = { data: null, error: null }
})

describe("names shared with SQL (one shared place)", () => {
  it("6D reasons = the ratings check constraint, in order", () => {
    expect([...REASONS]).toEqual(quoted(migration.match(/ratings_dissatisfaction_reason_chk check \(dissatisfaction_reason in \(([^)]+)\)/)![1]))
  })
  it("filters = the keys SQL accepts (no Branch)", () => {
    expect([...FILTER_KEYS]).toEqual(quoted(migration.match(/k not in \(([^)]+)\)/)![1]))
    expect(FILTER_KEYS).not.toContain("branch")
  })
  it("inactive list sorts = the SQL whitelist", () => {
    expect([...INACTIVE_SORTS]).toEqual(quoted(migration.match(/p_sort not in \(([^)]+)\)/)![1]))
  })
  it("every bucket / band / completeness / segment key the screen asks for is produced in SQL", () => {
    for (const b of INACTIVITY_BUCKETS) expect(migration).toContain(`'inact:${b}'`)
    expect(migration).toContain("'value:none'")
    expect(migration).toContain("'value:' || (select count(*) from unnest(prm.bands)")
    for (const g of COMPLETENESS_GROUPS) expect(migration).toContain(`'missing:${g}'`)
    for (const d of SEGMENT_DIMS) expect(migration).toMatch(new RegExp(`'${d}'`))
    for (const k of ["own:", "ownAmc:", "ownDue:", "ownUp:", "prob:", "probSol:", "probOpen:"]) expect(migration).toContain(`'${k}'`)
  })
})

describe("what each call sends", () => {
  it("reports payload: period + only the filters that are set ('' = Not set is kept)", async () => {
    rpcResult = { data: { counts: {} }, error: null }
    await getCustomerReports(RANGE, { area: "", product: undefined, status: "active" })
    expect(calls[0]).toEqual({ method: "report_customer_reports", args: { p_from: "2026-12-01", p_to: "2026-12-31", p_filters: { area: "", status: "active" } } })
  })
  it("AC2: a number's list sends its keys, period, filters and page", async () => {
    rpcResult = { data: { total: 41, ids: [] }, error: null }
    const res = await listReportCustomers(["seg:area:Kattur", "active"], RANGE, { source: "walk_in" }, 3)
    expect(calls[0].args).toEqual({ p_keys: ["seg:area:Kattur", "active"], p_from: "2026-12-01", p_to: "2026-12-31", p_filters: { source: "walk_in" }, p_limit: REPORT_PAGE_SIZE, p_offset: 40 })
    expect(res.count).toBe(41)
  })
  it("chart asks for a year", async () => {
    rpcResult = { data: { this: [], last: [] }, error: null }
    await getNewByMonth(2026, {})
    expect(calls[0]).toEqual({ method: "report_customer_new_by_month", args: { p_year: 2026, p_filters: {} } })
  })
  it("inactive list: server-side sort + page", async () => {
    rpcResult = { data: { total: 15843, rows: [] }, error: null }
    const res = await listInactive(RANGE, {}, "follow_up", false, 2)
    expect(calls[0].args).toEqual({ p_from: "2026-12-01", p_to: "2026-12-31", p_filters: {}, p_sort: "follow_up", p_desc: false, p_limit: 20, p_offset: 20 })
    expect(res.count).toBe(15843)
  })
  it("feedback list by stars or by reason", async () => {
    rpcResult = { data: { total: 2, rows: [] }, error: null }
    await listFeedback(RANGE, {}, { stars: 3 }, 1)
    await listFeedback(RANGE, {}, { reason: "none" }, 1)
    expect(calls[0].args).toMatchObject({ p_stars: 3, p_reason: undefined })
    expect(calls[1].args).toMatchObject({ p_stars: undefined, p_reason: "none" })
  })
  it("edits: inactivity details and a rating reason (null clears it)", async () => {
    await setCustomerInactivity("c1", "Moved away", "2027-01-05")
    await setRatingReason("r1", null)
    expect(calls[0]).toEqual({ method: "set_customer_inactivity", args: { p_customer_id: "c1", p_reason: "Moved away", p_next_follow_up: "2027-01-05" } })
    expect(calls[1]).toEqual({ method: "set_rating_dissatisfaction_reason", args: { p_rating_id: "r1", p_reason: null } })
  })
})

describe("export: logged first, with the current filters", () => {
  const table = { headers: ["Metric", "Count"], rows: [["Total", 11], ["New, \"first\"", 1]] as (string | number | null)[][] }
  it("CSV logs report, format, period, filters and row count, then downloads", async () => {
    await exportReport("growth", "csv", RANGE, { area: "Kattur" }, table)
    expect(calls[0]).toEqual({
      method: "log_customer_report_export",
      args: { p_report: "growth", p_format: "csv", p_from: "2026-12-01", p_to: "2026-12-31", p_filters: { area: "Kattur" }, p_rows: 2 },
    })
    expect(downloads).toHaveLength(1)
    expect(downloads[0].name).toBe("growth-2026-12-01-to-2026-12-31.csv")
    expect(downloads[0].csv).toBe('Metric,Count\nTotal,11\n"New, ""first""",1')
  })
  it("if the log fails nothing is downloaded", async () => {
    rpcResult = { data: null, error: { message: "customer reports: master only" } }
    await expect(exportReport("growth", "csv", RANGE, {}, table)).rejects.toBeTruthy()
    expect(downloads).toHaveLength(0)
  })
})

describe("small sums done on screen", () => {
  it("purchase frequency / year: bills per transacting customer scaled to a year; – when nobody transacted", () => {
    expect(purchaseFrequency(12, 6, 365)).toBe(2)
    expect(purchaseFrequency(3, 3, 31)).toBe(11.8)
    expect(purchaseFrequency(5, 0, 31)).toBeNull()
  })
  it("% rows change in percentage points (pp)", () => {
    expect(ppChange(40, 35.5)).toBe(4.5)
    expect(ppChange(null, 10)).toBeNull()
  })
  it("3C: 4 falling thresholds -> 5 ranges, each lower bound = the next range's upper bound (no gap, no overlap) + no purchase yet", () => {
    const r = bandRanges([100000, 50000, 25000, 10000])
    expect(r.map((x) => x.key)).toEqual([...VALUE_BANDS])
    for (let i = 0; i < 4; i++) expect(r[i].min).toBe(r[i + 1].max)
    expect(r[0].max).toBeNull()
    expect(r[4].min).toBeNull()
  })
  it("segment cells open the segment's customers, or its active / inactive / opportunity customers", () => {
    expect(segmentKeys("area", "Kattur", "customers")).toEqual(["seg:area:Kattur"])
    expect(segmentKeys("product", "", "opportunities")).toEqual(["seg:product:", "crossSell"])
    expect(segmentKeys("source", "walk_in", "inactive")).toEqual(["seg:source:walk_in", "inactive"])
  })
  it("a key nobody holds counts 0", () => {
    const r = { counts: { total: 3 } } as unknown as CustomerReports
    expect(count(r, "total")).toBe(3)
    expect(count(r, "own:x")).toBe(0)
    expect(count(undefined, "total")).toBe(0)
  })
  it("cleanFilters drops unset values only", () => {
    expect(cleanFilters({ area: "", product: undefined })).toEqual({ area: "" })
  })
})

describe("tables: columns can be re-arranged", () => {
  it("saved order wins; unknown saved keys dropped; new catalog keys follow", () => {
    expect(orderKeys(["a", "b", "c", "d"] as const, ["c", "a", "gone"])).toEqual(["c", "a", "b", "d"])
    expect(orderKeys(["a", "b"] as const, undefined)).toEqual(["a", "b"])
  })
})

describe("settings: value ranges + upgrade age", () => {
  const bands = settingsSchema.shape.customer_value_bands
  it("4 falling positive thresholds pass; rising, equal, 3 values or 0 fail", () => {
    expect(bands.safeParse([100000, 50000, 25000, 10000]).success).toBe(true)
    expect(bands.safeParse([10000, 25000, 50000, 100000]).success).toBe(false)
    expect(bands.safeParse([100000, 50000, 50000, 10000]).success).toBe(false)
    expect(bands.safeParse([100000, 50000, 25000]).success).toBe(false)
    expect(bands.safeParse([100000, 50000, 25000, 0]).success).toBe(false)
  })
  it("SQL check matches: exactly 4, falling, above 0", () => {
    expect(migration).toMatch(/cardinality\(p\) = 4/)
    expect(migration).toMatch(/p\[1\] > p\[2\] and p\[2\] > p\[3\] and p\[3\] > p\[4\] and p\[4\] > 0/)
  })
  it("upgrade age 1..30 years (default 5)", () => {
    const y = settingsSchema.shape.upgrade_eligible_years
    expect(y.safeParse(5).success).toBe(true)
    expect(y.safeParse(0).success).toBe(false)
    expect(y.safeParse(31).success).toBe(false)
    expect(migration).toMatch(/upgrade_eligible_years smallint not null default 5/)
  })
})

describe("AC12: only approved reports exist", () => {
  it("five sections: 1 growth, 2 retention, 3C value, 4 segmentation, 6B+6D experience", () => {
    expect(Object.keys(en.reports.customerReports.sections)).toEqual(["growth", "retention", "value", "segmentation", "experience"])
  })
  it("no Revenue overview / Lifetime value matrix / Revenue opportunities / Experience overview / Review & referral report", () => {
    const all = JSON.stringify(en.reports.customerReports).toLowerCase()
    for (const banned of ["revenue overview", "lifetime value matrix", "revenue opportunit", "experience overview", "review & referral"]) expect(all).not.toContain(banned)
  })
})

describe("labels in en and ta", () => {
  const p = "reports.customerReports"
  const keys = [
    "reports.tabs.customerReports",
    "reports.columns.moveUp",
    "reports.columns.moveDown",
    ...["exportFailed", "exportCsv", "print", "noData", "footnote", "metric", "previous", "growth"].map((x) => `${p}.${x}`),
    ...[...FILTER_KEYS, "title", "all", "clear", "active", "inactive"].map((x) => `${p}.filters.${x}`),
    ...["total", "new", "active", "activePct", "inactive", "inactivePct", "transacting", "chartTitle", "month"].map((x) => `${p}.r1.${x}`),
    ...["repeat", "repeatRate", "reactivated", "retention", "churn", "frequency", "rateHint", "inactivityTitle"].map((x) => `${p}.r2.${x}`),
    ...INACTIVITY_BUCKETS.map((b) => `${p}.r2.buckets.${b}`),
    ...["title", "band", "none", "above", "below", "between", "hint"].map((x) => `${p}.r3.${x}`),
    ...COMPLETENESS_GROUPS.map((g) => `${p}.r4.groups.${g}`),
    ...SEGMENT_DIMS.map((d) => `${p}.r4.dims.${d}`),
    ...["customers", "active", "inactive", "revenue", "opportunities"].map((x) => `${p}.r4.matrix.${x}`),
    ...[...REASONS, "none"].map((r) => `${p}.r6.reasons.${r}`),
    ...INACTIVE_SORTS.map((c) => `${p}.inactive.cols.${c}`),
    ...["upgradeEligibleYears", "valueBands", "valueBandN", "valueBandsHint", "errors.bandPositive", "errors.bandsOrder", "errors.upgradeYearsRange"].map((x) => `settings.${x}`),
  ]
  it.each(keys)("%s", (key) => {
    expect(lookup(en, key), `en ${key}`).toBeTruthy()
    expect(lookup(ta, key), `ta ${key}`).toBeTruthy()
  })
})
