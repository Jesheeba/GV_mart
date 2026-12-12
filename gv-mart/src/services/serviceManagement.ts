// Reports → Service tab, product-wise (owner 2026-12-11, build-docs/features/service-management-dashboard.md).
// report_service_by_product (migration 20270215100000) returns additive rows at category × brand × model grain; this
// file maps them and sums them up to category, brand, model and total rows, so one call serves the table, the drill
// and the compared period. Derived figures follow report_service_overview's rules (see reportMappers.mapServiceOverview).
import { supabase } from "@/lib/supabase"
import type { DateRange } from "@/services/reports"
import type { ServiceOverview } from "@/services/reportMappers"
import { DEFAULT_CATEGORY_ORDER, growth, pctOf, type Growth } from "@/services/salesManagement"

type Json = Record<string, unknown>
export type ServiceKind = "category" | "uncategorised" | "unlisted" | "none"

/** Additive figures: these, and only these, may be summed across rows. */
export type ServiceSums = {
  calls: number; completed: number; pending: number; cancelled: number; rework: number
  amc: number; warranty: number; paid: number
  ftfCount: number; ftfBase: number; resolved: number; resolutionHoursSum: number; withinSla: number
  bills: number; revenue: number; netRevenue: number; spareCost: number; missingCostLines: number
}

export type ServiceProductRow = ServiceSums & {
  kind: ServiceKind
  categoryId: string | null
  brandId: string | null
  brand: string | null
  modelId: string | null
  model: string | null
}

export type ServiceByProduct = {
  slaHours: number
  categories: { id: string; name: string; active: boolean }[]
  rows: ServiceProductRow[]
}

const SUM_KEYS: (keyof ServiceSums)[] = [
  "calls", "completed", "pending", "cancelled", "rework", "amc", "warranty", "paid",
  "ftfCount", "ftfBase", "resolved", "resolutionHoursSum", "withinSla",
  "bills", "revenue", "netRevenue", "spareCost", "missingCostLines",
]
const num = (v: unknown) => (typeof v === "number" ? v : Number(v ?? 0) || 0)
const str = (v: unknown) => (v == null ? null : String(v))

export function mapServiceByProduct(r: Json | null): ServiceByProduct {
  const rows = ((r?.rows as Json[]) ?? []).map((x) => ({
    kind: (["category", "uncategorised", "unlisted", "none"].includes(x.kind as string) ? x.kind : "none") as ServiceKind,
    categoryId: str(x.category_id), brandId: str(x.brand_id), brand: str(x.brand), modelId: str(x.model_id), model: str(x.model),
    calls: num(x.calls), completed: num(x.completed), pending: num(x.pending), cancelled: num(x.cancelled), rework: num(x.rework),
    amc: num(x.amc), warranty: num(x.warranty), paid: num(x.paid),
    ftfCount: num(x.ftf_count), ftfBase: num(x.ftf_base), resolved: num(x.resolved), resolutionHoursSum: num(x.resolution_hours_sum), withinSla: num(x.within_sla),
    bills: num(x.bills), revenue: num(x.revenue), netRevenue: num(x.net_revenue), spareCost: num(x.spare_cost), missingCostLines: num(x.missing_cost_lines),
  }))
  const categories = ((r?.categories as Json[]) ?? []).map((c) => ({ id: String(c.id), name: String(c.name ?? ""), active: c.active !== false }))
  return { slaHours: num(r?.sla_hours) || 24, categories, rows }
}

export async function getServiceByProduct(range: DateRange): Promise<ServiceByProduct> {
  const { data, error } = await (supabase.rpc as unknown as (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string } | null }>)(
    "report_service_by_product", { p_from: range.from, p_to: range.to },
  )
  if (error) throw error
  return mapServiceByProduct(data as Json)
}

// ── pure rules ───────────────────────────────────────────────────────────

const zero = (): ServiceSums => Object.fromEntries(SUM_KEYS.map((k) => [k, 0])) as ServiceSums
const round2 = (n: number) => Math.round(n * 100) / 100

export function sumRows(rows: ServiceSums[]): ServiceSums {
  const s = zero()
  for (const r of rows) for (const k of SUM_KEYS) s[k] += r[k]
  for (const k of ["revenue", "netRevenue", "spareCost", "resolutionHoursSum"] as const) s[k] = round2(s[k])
  return s
}

/** Figures shown for a row, derived the same way as the headline (report_service_overview mapper). */
export type ServiceMetrics = ServiceSums & {
  ftfPct: number | null
  callShare: number | null
  revenueShare: number | null
  avgBill: number | null
  /** (net revenue − spare cost) ÷ net revenue, same as the headline Gross Profit card */
  grossMargin: number | null
  avgResolutionHours: number | null
  /** resolved within SLA ÷ completed, same base as the headline Resolution rate */
  withinSlaPct: number | null
}

export function metrics(s: ServiceSums, total: ServiceSums): ServiceMetrics {
  return {
    ...s,
    ftfPct: pctOf(s.ftfCount, s.ftfBase),
    callShare: pctOf(s.calls, total.calls),
    revenueShare: pctOf(s.revenue, total.revenue),
    avgBill: s.bills > 0 ? round2(s.revenue / s.bills) : null,
    grossMargin: pctOf(s.netRevenue - s.spareCost, s.netRevenue),
    avgResolutionHours: s.resolved > 0 ? Math.round((s.resolutionHoursSum / s.resolved) * 10) / 10 : null,
    withinSlaPct: pctOf(s.withinSla, s.completed),
  }
}

const hasActivity = (s: ServiceSums) => s.calls !== 0 || s.bills !== 0 || s.revenue !== 0

export type CategoryKey = string // category id, or "uncategorised" | "unlisted" | "none"
export type ServiceCategoryRow = ServiceMetrics & { key: CategoryKey; kind: ServiceKind; id: string | null; name: string | null }

const keyOf = (r: ServiceProductRow): CategoryKey => (r.kind === "category" && r.categoryId ? r.categoryId : r.kind === "category" ? "uncategorised" : r.kind)

/**
 * One row per product category: every active category (zero rows included) and switched-off ones that had activity,
 * in the owner's category order (same list as Sales); then Uncategorised / Unlisted / Not recorded when non-zero.
 */
export function categoryRows(d: ServiceByProduct): ServiceCategoryRow[] {
  const total = sumRows(d.rows)
  const by = new Map<CategoryKey, ServiceProductRow[]>()
  for (const r of d.rows) by.set(keyOf(r), [...(by.get(keyOf(r)) ?? []), r])
  const rank = (name: string) => {
    const i = DEFAULT_CATEGORY_ORDER.findIndex((n) => n.toLowerCase() === name.toLowerCase())
    return i === -1 ? DEFAULT_CATEGORY_ORDER.length : i
  }
  const cats = d.categories
    .map((c) => ({ c, s: sumRows(by.get(c.id) ?? []) }))
    .filter(({ c, s }) => c.active || hasActivity(s))
    .sort((a, b) => rank(a.c.name) - rank(b.c.name) || a.c.name.localeCompare(b.c.name))
    .map(({ c, s }): ServiceCategoryRow => ({ ...metrics(s, total), key: c.id, kind: "category", id: c.id, name: c.name }))
  // a category id the list doesn't know (should not happen) still counts, so the table always reconciles
  const known = new Set(d.categories.map((c) => c.id))
  const strays = d.rows.filter((r) => r.kind === "category" && r.categoryId && !known.has(r.categoryId))
  const extra = (["uncategorised", "unlisted", "none"] as const)
    .map((kind) => ({ kind, s: sumRows([...(by.get(kind) ?? []), ...(kind === "uncategorised" ? strays : [])]) }))
    .filter(({ s }) => hasActivity(s))
    .map(({ kind, s }): ServiceCategoryRow => ({ ...metrics(s, total), key: kind, kind, id: null, name: null }))
  return [...cats, ...extra]
}

export function totalRow(d: ServiceByProduct): ServiceMetrics {
  const t = sumRows(d.rows)
  return metrics(t, t)
}

export type ServiceDrillRow = ServiceMetrics & { id: string | null; name: string | null }
export type ServiceDrillBrand = ServiceDrillRow & { models: ServiceDrillRow[] }

/** Brand rows (each with its model rows) for one category key; busiest first. Shares are of the whole period. */
export function drillRows(d: ServiceByProduct, key: CategoryKey): ServiceDrillBrand[] {
  const total = sumRows(d.rows)
  const known = new Set(d.categories.map((c) => c.id))
  const mine = d.rows.filter((r) => keyOf(r) === key || (key === "uncategorised" && r.kind === "category" && r.categoryId && !known.has(r.categoryId)))
  const group = <T,>(rows: ServiceProductRow[], idOf: (r: ServiceProductRow) => string | null, build: (id: string | null, rows: ServiceProductRow[]) => T) => {
    const m = new Map<string, ServiceProductRow[]>()
    for (const r of rows) m.set(idOf(r) ?? "", [...(m.get(idOf(r) ?? "") ?? []), r])
    return [...m.entries()].map(([id, rs]) => build(id || null, rs))
  }
  const busiest = (a: ServiceDrillRow, b: ServiceDrillRow) =>
    b.calls - a.calls || b.revenue - a.revenue || (a.name === null ? 1 : 0) - (b.name === null ? 1 : 0) || (a.name ?? "").localeCompare(b.name ?? "")
  return group(mine, (r) => r.brandId, (id, rs) => ({
    ...metrics(sumRows(rs), total), id, name: rs[0].brand,
    models: group(rs, (r) => r.modelId, (mid, ms) => ({ ...metrics(sumRows(ms), total), id: mid, name: ms[0].model })).sort(busiest),
  })).sort(busiest)
}

export type CompareKey = "calls" | "completed" | "revenue" | "grossProfit" | "netProfit" | "ftfPct" | "reworkPct" | "withinSlaPct" | "avgResolution"
export type CompareRow = { key: CompareKey; cur: number | null; prev: number | null; kind: "money" | "count" | "pct" | "hours"; lowerIsBetter: boolean; growth: Growth }

/** The comparison table: amounts compare in %, percentages in points; built from the two headline queries. */
export function comparisonRows(cur: ServiceOverview, prev: ServiceOverview | undefined): CompareRow[] {
  const has = !!prev && (prev.calls.total > 0 || prev.bills > 0)
  const rows: [CompareKey, number | null, number | null, CompareRow["kind"], boolean][] = [
    ["calls", cur.calls.total, prev?.calls.total ?? null, "count", false],
    ["completed", cur.calls.completed, prev?.calls.completed ?? null, "count", false],
    ["revenue", cur.revenue, prev?.revenue ?? null, "money", false],
    ["grossProfit", cur.grossProfit, prev?.grossProfit ?? null, "money", false],
    ["netProfit", cur.netProfit, prev?.netProfit ?? null, "money", false],
    ["ftfPct", cur.callPct.ftf, prev?.callPct.ftf ?? null, "pct", false],
    ["reworkPct", cur.callPct.rework, prev?.callPct.rework ?? null, "pct", true],
    ["withinSlaPct", cur.resolvedWithinSlaPct, prev?.resolvedWithinSlaPct ?? null, "pct", false],
    ["avgResolution", cur.avgResolutionHours, prev?.avgResolutionHours ?? null, "hours", true],
  ]
  return rows.map(([key, c, p, kind, lowerIsBetter]) => ({ key, cur: c, prev: has ? p : null, kind, lowerIsBetter, growth: growth(c, p, has, kind === "pct") }))
}
