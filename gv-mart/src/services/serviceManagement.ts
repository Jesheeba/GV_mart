// Reports → Service tab, product-wise (owner 2026-12-11, build-docs/features/service-management-dashboard.md).
// report_service_by_product (migration 20270215100000) returns additive rows at category × brand × model grain; this
// file maps them and sums them up to category, brand, model and total rows, so one call serves the table, the drill
// and the compared period. Derived figures follow report_service_overview's rules (see reportMappers.mapServiceOverview).
import { supabase } from "@/lib/supabase"
import type { DateRange } from "@/services/reports"
import type { ServiceOverview } from "@/services/reportMappers"
import { DEFAULT_CATEGORY_ORDER, growth, mapMonthly, pctOf, type Growth, type MonthRevenue } from "@/services/salesManagement"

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
  completedPct: number | null
  pendingPct: number | null
  reworkPct: number | null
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
    completedPct: pctOf(s.completed, s.calls),
    pendingPct: pctOf(s.pending, s.calls),
    reworkPct: pctOf(s.rework, s.calls),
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

export type CompareKey =
  | "calls" | "completed" | "revenue" | "avgCallValue" | "grossProfit" | "grossMargin" | "netProfit" | "netMargin"
  | "sameDayPct" | "ftfPct" | "reworkPct" | "withinSlaPct" | "avgResolution"
export type CompareRow = { key: CompareKey; cur: number | null; prev: number | null; kind: "money" | "count" | "pct" | "hours"; lowerIsBetter: boolean; growth: Growth }

const sameDay = (d: ServiceDashboard | undefined) => (d ? pctOf(sumTypes(d.groups).ageD0, sumTypes(d.groups).resolved) : null)

/**
 * The comparison table (ChatGPT §07C rows): amounts compare in %, percentages in points; built from the two headline
 * queries, plus same-day completion from the two dashboard queries.
 */
export function comparisonRows(cur: ServiceOverview, prev: ServiceOverview | undefined, curD?: ServiceDashboard, prevD?: ServiceDashboard): CompareRow[] {
  const has = !!prev && (prev.calls.total > 0 || prev.bills > 0)
  const rows: [CompareKey, number | null, number | null, CompareRow["kind"], boolean][] = [
    ["revenue", cur.revenue, prev?.revenue ?? null, "money", false],
    ["calls", cur.calls.total, prev?.calls.total ?? null, "count", false],
    ["completed", cur.calls.completed, prev?.calls.completed ?? null, "count", false],
    ["avgCallValue", cur.avgCallValue, prev?.avgCallValue ?? null, "money", false],
    ["grossProfit", cur.grossProfit, prev?.grossProfit ?? null, "money", false],
    ["grossMargin", cur.grossMarginPct, prev?.grossMarginPct ?? null, "pct", false],
    ["netProfit", cur.netProfit, prev?.netProfit ?? null, "money", false],
    ["netMargin", cur.netMarginPct, prev?.netMarginPct ?? null, "pct", false],
    ["sameDayPct", sameDay(curD), sameDay(prevD), "pct", false],
    ["ftfPct", cur.callPct.ftf, prev?.callPct.ftf ?? null, "pct", false],
    ["reworkPct", cur.callPct.rework, prev?.callPct.rework ?? null, "pct", true],
    ["withinSlaPct", cur.resolvedWithinSlaPct, prev?.resolvedWithinSlaPct ?? null, "pct", false],
    ["avgResolution", cur.avgResolutionHours, prev?.avgResolutionHours ?? null, "hours", true],
  ]
  return rows.map(([key, c, p, kind, lowerIsBetter]) => ({ key, cur: c, prev: has ? p : null, kind, lowerIsBetter, growth: growth(c, p, has, kind === "pct") }))
}

// ── Service Management dashboard, phase 1 (owner sheets 2026-12-14) ─────────────────────────────────────────
// report_service_dashboard (migration 20270216100000): additive figures per call type. Costs that are not per call
// (technician salaries, petrol + parking; master only) are split over the groups by completed calls.

export type TypeGroup = "paid" | "warranty" | "amc" | "rework" | "other"
export const TYPE_GROUPS: TypeGroup[] = ["paid", "warranty", "amc", "rework", "other"]

const TYPE_KEYS = {
  calls: "calls", completed: "completed", pending: "pending", cancelled: "cancelled", rework: "rework",
  ftfCount: "ftf_count", ftfBase: "ftf_base", resolved: "resolved", resolutionHoursSum: "resolution_hours_sum",
  ageD0: "age_d0", ageD1: "age_d1", ageD2: "age_d2", ageD3_4: "age_d3_4", ageD5_6: "age_d5_6", ageD7p: "age_d7p",
  pendD0: "pend_d0", pendD1_2: "pend_d1_2", pendD3_5: "pend_d3_5", pendD6_7: "pend_d6_7", pendD7p: "pend_d7p",
  responded: "responded", responseHoursSum: "response_hours_sum", workMinutes: "work_minutes", workCalls: "work_calls",
  onTime: "on_time", onTimeBase: "on_time_base", ratedCalls: "rated_calls", ratingN: "rating_n", ratingStars: "rating_stars",
  bills: "bills", revenue: "revenue", netRevenue: "net_revenue", spareCost: "spare_cost", missingCostLines: "missing_cost_lines",
  discount: "discount", giftCost: "gift_cost", outstanding: "outstanding",
} as const
export type TypeSums = { -readonly [K in keyof typeof TYPE_KEYS]: number }
const TYPE_SUM_KEYS = Object.keys(TYPE_KEYS) as (keyof TypeSums)[]

export type ServiceDashboard = {
  groups: (TypeSums & { grp: TypeGroup })[]
  companyRevenue: number
  /** null when the caller may not see expense-based costs (non-master) */
  technicianSalary: number | null
  travelCost: number | null
  canSeeCosts: boolean
}

export function mapServiceDashboard(r: Json | null): ServiceDashboard {
  const raw = new Map(((r?.groups as Json[]) ?? []).map((g) => [String(g.grp), g]))
  const groups = TYPE_GROUPS.map((grp) => {
    const g = raw.get(grp) ?? {}
    return { grp, ...(Object.fromEntries(TYPE_SUM_KEYS.map((k) => [k, num(g[TYPE_KEYS[k]])])) as TypeSums) }
  })
  const canSeeCosts = r?.can_see_costs === true && r?.technician_salary != null
  return {
    groups,
    companyRevenue: num(r?.company_revenue),
    technicianSalary: canSeeCosts ? num(r?.technician_salary) : null,
    travelCost: canSeeCosts ? num(r?.travel_cost) : null,
    canSeeCosts,
  }
}

async function rpc(fn: string, args: Record<string, unknown>): Promise<unknown> {
  const { data, error } = await (supabase.rpc as unknown as (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string } | null }>)(fn, args)
  if (error) throw error
  return data
}

export async function getServiceDashboard(range: DateRange): Promise<ServiceDashboard> {
  return mapServiceDashboard((await rpc("report_service_dashboard", { p_from: range.from, p_to: range.to })) as Json)
}

export async function getServiceMonthlyRevenue(asOf: string, months: number): Promise<MonthRevenue[]> {
  return mapMonthly((await rpc("report_service_monthly_revenue", { p_as_of: asOf, p_months: months })) as Json[])
}

/**
 * Split an amount over weights to the paisa: each share rounded, the rounding left-over on the heaviest weight, so the
 * shares always add back to the amount. All-zero weights: nothing is allocated (every share 0).
 */
export function allocate(amount: number, weights: number[]): number[] {
  const total = weights.reduce((a, b) => a + b, 0)
  if (total <= 0 || amount === 0) return weights.map(() => 0)
  const shares = weights.map((w) => round2((amount * w) / total))
  const heaviest = weights.indexOf(Math.max(...weights))
  shares[heaviest] = round2(shares[heaviest] + amount - shares.reduce((a, b) => a + b, 0))
  return shares
}

const avgOf = (sum: number, n: number, dp = 1) => (n > 0 ? Math.round((sum / n) * 10 ** dp) / 10 ** dp : null)

/** Figures for one Paid / Warranty / AMC / Rework / Other row (or the total), from additive sums. */
export type TypeMetrics = TypeSums & {
  key: TypeGroup | "total"
  callShare: number | null
  completionPct: number | null
  pendingPct: number | null
  avgCallValue: number | null
  avgSpareCost: number | null
  /** salary share; null when costs are hidden */
  technicianCost: number | null
  travelShare: number | null
  /** spare cost + technician cost + petrol/parking share; null when costs are hidden */
  serviceCost: number | null
  avgServiceCost: number | null
  /** net revenue − spare cost (the headline Gross Profit rule) */
  grossProfit: number
  grossMargin: number | null
  /** net revenue − service cost */
  netProfit: number | null
  netMargin: number | null
  avgResponseHours: number | null
  workHours: number
  avgWorkHours: number | null
  workShare: number | null
  feedbackRate: number | null
  rating: number | null
  avgResolutionHours: number | null
  ftfPct: number | null
  onTimePct: number | null
  sameDayPct: number | null
  within2Pct: number | null
  within3Pct: number | null
}

function typeMetrics(key: TypeMetrics["key"], s: TypeSums, total: TypeSums, techCost: number | null, travel: number | null): TypeMetrics {
  const serviceCost = techCost == null || travel == null ? null : round2(s.spareCost + techCost + travel)
  const grossProfit = round2(s.netRevenue - s.spareCost)
  const netProfit = serviceCost == null ? null : round2(s.netRevenue - serviceCost)
  return {
    ...s,
    key,
    callShare: pctOf(s.calls, total.calls),
    completionPct: pctOf(s.completed, s.calls),
    pendingPct: pctOf(s.pending, s.calls),
    avgCallValue: s.bills > 0 ? round2(s.revenue / s.bills) : null,
    avgSpareCost: s.completed > 0 ? round2(s.spareCost / s.completed) : null,
    technicianCost: techCost,
    travelShare: travel,
    serviceCost,
    avgServiceCost: serviceCost == null || s.completed === 0 ? null : round2(serviceCost / s.completed),
    grossProfit,
    grossMargin: pctOf(grossProfit, s.netRevenue),
    netProfit,
    netMargin: netProfit == null ? null : pctOf(netProfit, s.netRevenue),
    avgResponseHours: avgOf(s.responseHoursSum, s.responded),
    workHours: Math.round((s.workMinutes / 60) * 10) / 10,
    avgWorkHours: avgOf(s.workMinutes / 60, s.workCalls),
    workShare: pctOf(s.workMinutes, total.workMinutes),
    feedbackRate: pctOf(s.ratedCalls, s.completed),
    rating: avgOf(s.ratingStars, s.ratingN),
    avgResolutionHours: avgOf(s.resolutionHoursSum, s.resolved),
    ftfPct: pctOf(s.ftfCount, s.ftfBase),
    onTimePct: pctOf(s.onTime, s.onTimeBase),
    sameDayPct: pctOf(s.ageD0, s.resolved),
    within2Pct: pctOf(s.ageD0 + s.ageD1, s.resolved),
    within3Pct: pctOf(s.ageD0 + s.ageD1 + s.ageD2, s.resolved),
  }
}

export function sumTypes(rows: TypeSums[]): TypeSums {
  const s = Object.fromEntries(TYPE_SUM_KEYS.map((k) => [k, 0])) as TypeSums
  for (const r of rows) for (const k of TYPE_SUM_KEYS) s[k] += r[k]
  for (const k of ["revenue", "netRevenue", "spareCost", "discount", "giftCost", "outstanding", "resolutionHoursSum", "responseHoursSum", "workMinutes"] as const) s[k] = round2(s[k])
  return s
}

/**
 * Paid / Warranty / AMC / Rework / Other rows and the total. Salaries and petrol + parking are split by completed calls;
 * the total row carries the full amounts, so with no completed call the costs stay in the total only (`unallocated`).
 */
export function typeRows(d: ServiceDashboard): { rows: TypeMetrics[]; total: TypeMetrics; unallocated: boolean } {
  const total = sumTypes(d.groups)
  const weights = d.groups.map((g) => g.completed)
  const tech = d.technicianSalary == null ? null : allocate(d.technicianSalary, weights)
  const trav = d.travelCost == null ? null : allocate(d.travelCost, weights)
  const rows = d.groups.map((g, i) => typeMetrics(g.grp, g, total, tech?.[i] ?? null, trav?.[i] ?? null))
  return {
    rows,
    total: typeMetrics("total", total, total, d.technicianSalary, d.travelCost),
    unallocated: total.completed === 0 && ((d.technicianSalary ?? 0) !== 0 || (d.travelCost ?? 0) !== 0),
  }
}

export type HeadlineExtras = {
  /** service revenue ÷ every bill in the period */
  revenueShareOfCompany: number | null
  giftCost: number; giftPct: number | null
  discount: number; discountPct: number | null
  outstanding: number; outstandingPct: number | null
}

/** Owner sheet 2: gifts, discounts and outstanding as a share of service revenue (one denominator for all three). */
export function headlineExtras(d: ServiceDashboard): HeadlineExtras {
  const t = sumTypes(d.groups)
  return {
    revenueShareOfCompany: pctOf(t.revenue, d.companyRevenue),
    giftCost: t.giftCost, giftPct: pctOf(t.giftCost, t.revenue),
    discount: t.discount, discountPct: pctOf(t.discount, t.revenue),
    outstanding: t.outstanding, outstandingPct: pctOf(t.outstanding, t.revenue),
  }
}

export type AgeBucket = { key: string; calls: number; pct: number | null }

/** Pending ageing (section 03B): pending calls of the period by days since the call, as of today. */
export function pendingAgeing(d: ServiceDashboard): AgeBucket[] {
  const t = sumTypes(d.groups)
  const b: [string, number][] = [["d0", t.pendD0], ["d1_2", t.pendD1_2], ["d3_5", t.pendD3_5], ["d6_7", t.pendD6_7], ["d7p", t.pendD7p]]
  return b.map(([key, calls]) => ({ key, calls, pct: pctOf(calls, t.pending) }))
}

/** Completion ageing buckets of one row (section 03, owner's "Service Ageing"), each as a share of its completed calls. */
export const AGE_KEYS = ["ageD0", "ageD1", "ageD2", "ageD3_4", "ageD5_6", "ageD7p"] as const
export function completionAgeing(r: TypeSums): AgeBucket[] {
  return AGE_KEYS.map((key) => ({ key, calls: r[key], pct: pctOf(r[key], r.resolved) }))
}

/**
 * Product rows (and their brand → model drill) carry salaries + petrol/parking at one rate per completed call, the
 * same split as the type rows. null when costs are hidden; 0 when nothing was completed.
 */
export function costPerCompleted(d: ServiceDashboard | undefined): number | null {
  if (!d || d.technicianSalary == null || d.travelCost == null) return null
  const done = sumTypes(d.groups).completed
  return done > 0 ? (d.technicianSalary + d.travelCost) / done : 0
}

export type ProductMoney = { serviceCost: number | null; grossProfit: number; netMargin: number | null }
export function productMoney(r: ServiceSums, rate: number | null): ProductMoney {
  const serviceCost = rate == null ? null : round2(r.spareCost + r.completed * rate)
  return {
    serviceCost,
    grossProfit: round2(r.netRevenue - r.spareCost),
    netMargin: serviceCost == null ? null : pctOf(r.netRevenue - serviceCost, r.netRevenue),
  }
}
