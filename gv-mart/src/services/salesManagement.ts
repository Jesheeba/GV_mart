// Reports → Sales Management (owner 2026-12-09, build-docs/features/sales-management-dashboard.md).
// The SQL (migration 20270213100000) does the aggregation; this file maps it and holds the small pure rules the
// screen needs (contribution %, category order, margin ranking, growth). Cost-derived fields are null for non-masters.
import { supabase } from "@/lib/supabase"
import type { DateRange } from "@/services/reports"

export const PILLARS = ["product", "spare", "service", "amc", "rent"] as const
export type PillarKey = (typeof PILLARS)[number]

export type SalesManagement = {
  canSeeCosts: boolean
  totals: {
    revenue: number
    invoices: number
    avgInvoice: number
    coveredRevenue: number | null
    uncoveredBills: number
    uncoveredRevenue: number
    grossProfit: number | null
    grossMargin: number | null
    expenses: number | null
    netProfit: number | null
    netMargin: number | null
  }
  pillars: { pillar: PillarKey; revenue: number; bills: number; qty: number; uncoveredBills: number; grossMargin: number | null }[]
  categories: { id: string | null; name: string | null; qty: number; revenue: number; missingCostLines: number; grossMargin: number | null }[]
  products: { productId: string; name: string; brand: string | null; model: string | null; category: string | null; qty: number; revenue: number; grossMargin: number | null }[] | null
  leakage: {
    discount: number
    discountedBills: number
    gifts: number
    giftCost: number | null
    giftsMissingCost: number
    returns: number
    returnValue: number
    outstanding: number | null
    outstandingBills: number | null
    outstandingCustomers: number | null
    overdue: number | null
    overdueCustomers: number | null
  }
}

export type DrillRow = { id: string | null; name: string | null; qty: number; revenue: number; missingCostLines: number; grossMargin: number | null }
export type DrillBrand = DrillRow & { models: DrillRow[] }
export type MonthRevenue = { month: string; through: string; toDate: boolean; thisYear: number; thisYearBills: number; lastYear: number; lastYearBills: number }

type Json = Record<string, unknown>
const num = (v: unknown) => (v == null ? 0 : Number(v))
const numOrNull = (v: unknown) => (v == null ? null : Number(v))

async function call<T>(fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await (supabase.rpc as unknown as (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string } | null }>)(fn, args)
  if (error) throw error
  return data as T
}

export function mapSalesManagement(r: Json): SalesManagement {
  const t = r.totals as Json
  const l = r.leakage as Json
  return {
    canSeeCosts: Boolean(r.can_see_costs),
    totals: {
      revenue: num(t.revenue), invoices: num(t.invoices), avgInvoice: num(t.avg_invoice),
      coveredRevenue: numOrNull(t.covered_revenue), uncoveredBills: num(t.uncovered_bills), uncoveredRevenue: num(t.uncovered_revenue),
      grossProfit: numOrNull(t.gross_profit), grossMargin: numOrNull(t.gross_margin),
      expenses: numOrNull(t.expenses), netProfit: numOrNull(t.net_profit), netMargin: numOrNull(t.net_margin),
    },
    pillars: ((r.pillars as Json[]) ?? []).map((p) => ({
      pillar: p.pillar as PillarKey, revenue: num(p.revenue), bills: num(p.bills), qty: num(p.qty),
      uncoveredBills: num(p.uncovered_bills), grossMargin: numOrNull(p.gross_margin),
    })),
    categories: ((r.categories as Json[]) ?? []).map((c) => ({
      id: (c.id as string | null) ?? null, name: (c.name as string | null) ?? null, qty: num(c.qty), revenue: num(c.revenue),
      missingCostLines: num(c.missing_cost_lines), grossMargin: numOrNull(c.gross_margin),
    })),
    products: r.products == null ? null : (r.products as Json[]).map((p) => ({
      productId: p.product_id as string, name: (p.name as string) ?? "—", brand: (p.brand as string | null) ?? null,
      model: (p.model as string | null) ?? null, category: (p.category as string | null) ?? null,
      qty: num(p.qty), revenue: num(p.revenue), grossMargin: numOrNull(p.gross_margin),
    })),
    leakage: {
      discount: num(l.discount), discountedBills: num(l.discounted_bills),
      gifts: num(l.gifts), giftCost: numOrNull(l.gift_cost), giftsMissingCost: num(l.gifts_missing_cost),
      returns: num(l.returns), returnValue: num(l.return_value),
      outstanding: numOrNull(l.outstanding), outstandingBills: numOrNull(l.outstanding_bills), outstandingCustomers: numOrNull(l.outstanding_customers),
      overdue: numOrNull(l.overdue), overdueCustomers: numOrNull(l.overdue_customers),
    },
  }
}

const mapDrillRow = (r: Json, idKey: string): DrillRow => ({
  id: (r[idKey] as string | null) ?? null, name: (r.name as string | null) ?? null, qty: num(r.qty), revenue: num(r.revenue),
  missingCostLines: num(r.missing_cost_lines), grossMargin: numOrNull(r.gross_margin),
})

export function mapDrill(rows: Json[] | null): DrillBrand[] {
  return (rows ?? []).map((b) => ({ ...mapDrillRow(b, "brand_id"), models: ((b.models as Json[]) ?? []).map((m) => mapDrillRow(m, "model_id")) }))
}

export function mapMonthly(rows: Json[] | null): MonthRevenue[] {
  return (rows ?? []).map((m) => ({
    month: m.month as string, through: m.through as string, toDate: Boolean(m.to_date),
    thisYear: num(m.this_year), thisYearBills: num(m.this_year_bills), lastYear: num(m.last_year), lastYearBills: num(m.last_year_bills),
  }))
}

export async function getSalesManagement(range: DateRange): Promise<SalesManagement> {
  return mapSalesManagement(await call<Json>("report_sales_management", { p_from: range.from, p_to: range.to }))
}

export async function getSalesCategoryDrill(range: DateRange, categoryId: string | null): Promise<DrillBrand[]> {
  return mapDrill(await call<Json[]>("report_sales_category_drill", { p_from: range.from, p_to: range.to, p_category: categoryId }))
}

export async function getSalesMonthlyRevenue(asOf: string, months: number): Promise<MonthRevenue[]> {
  return mapMonthly(await call<Json[]>("report_sales_monthly_revenue", { p_as_of: asOf, p_months: months }))
}

// ── pure rules ───────────────────────────────────────────────────────────

/** Whole rupees, Indian grouping: "₹34,80,000", "−₹9,000". The dashboard drops paise to keep the tables readable. */
export function formatRupees(n: number): string {
  const r = Math.round(n)
  return `${r < 0 ? "−" : ""}₹${Math.abs(r).toLocaleString("en-IN", { maximumFractionDigits: 0 })}`
}

/** Chart axis label: ₹53,498 below a lakh, then ₹1.2L / ₹3.4Cr (trailing .0 dropped). */
export function formatRupeesShort(n: number): string {
  const a = Math.abs(n)
  const sign = n < 0 ? "−" : ""
  const one = (v: number) => String(Math.round(v * 10) / 10)
  if (a >= 1e7) return `${sign}₹${one(a / 1e7)}Cr`
  if (a >= 1e5) return `${sign}₹${one(a / 1e5)}L`
  return `${sign}${formatRupees(a)}`
}

/** Round axis ticks (steps of 1/2/2.5/5 × 10ⁿ) from min (≤ 0) up to at least max; about `count` steps. */
export function niceTicks(min: number, max: number, count = 4): number[] {
  const lo = Math.min(0, min)
  const hi = Math.max(0, max)
  const raw = (hi - lo) / count
  if (!(raw > 0)) return [0]
  const p = 10 ** Math.floor(Math.log10(raw))
  const step = [1, 2, 2.5, 5, 10].map((m) => m * p).find((s) => s >= raw)!
  const out: number[] = []
  for (let v = Math.floor(lo / step) * step; v < hi + step - 1e-9; v += step) out.push(Math.round(v * 100) / 100)
  return out
}

/** part ÷ whole × 100, one decimal; null when the whole is not positive (no %, never NaN/∞). */
export function pctOf(part: number | null | undefined, whole: number | null | undefined): number | null {
  if (part == null || whole == null || !(whole > 0)) return null
  return Math.round((part / whole) * 1000) / 10
}

/** a ÷ b, or null when b is 0 (an average of nothing). */
export const avg = (a: number, b: number): number | null => (b ? Math.round((a / b) * 100) / 100 : null)

/** Discount % = discount ÷ pre-discount sales (docx §10). */
export const discountPct = (discount: number, revenue: number) => pctOf(discount, revenue + discount)

export type PillarRow = SalesManagement["pillars"][number] & { avgBill: number | null; qtyAvg: number | null; contribution: number | null }

export function pillarRows(r: SalesManagement): PillarRow[] {
  return r.pillars.map((p) => ({ ...p, avgBill: avg(p.revenue, p.bills), qtyAvg: avg(p.revenue, p.qty), contribution: pctOf(p.revenue, r.totals.revenue) }))
}

/** Owner's default order (docx §05). Matched case-insensitively; categories not listed follow A–Z; uncategorised last. */
export const DEFAULT_CATEGORY_ORDER = [
  "Domestic RO", "Under Sink RO", "Alkaline RO", "Commercial RO", "20-inch Jumbo Filter", "Multi Grade Filter",
  "Water Softener", "Softener", "Scale Remover", "Water Ionizer", "Water Conditioner",
]

export type CategoryRow = { key: string; id: string | null; name: string | null; kind: "category" | "uncategorised" | "other"; qty: number; revenue: number; avgValue: number | null; share: number | null; grossMargin: number | null; missingCostLines: number }

/**
 * Category rows in the owner's order, plus an "other items on product bills" row (spares sold on a product bill) when
 * the categories don't add up to the Product pillar, so the table always reconciles with the pillar table.
 */
export function categoryRows(r: SalesManagement): CategoryRow[] {
  const rank = (name: string | null) => {
    const i = DEFAULT_CATEGORY_ORDER.findIndex((n) => n.toLowerCase() === (name ?? "").toLowerCase())
    return i === -1 ? DEFAULT_CATEGORY_ORDER.length : i
  }
  const rows: CategoryRow[] = [...r.categories]
    .sort((a, b) => (a.id === null ? 1 : 0) - (b.id === null ? 1 : 0) || rank(a.name) - rank(b.name) || (a.name ?? "").localeCompare(b.name ?? ""))
    .map((c) => ({
      key: c.id ?? "uncategorised", id: c.id, name: c.name, kind: c.id === null ? "uncategorised" : "category",
      qty: c.qty, revenue: c.revenue, avgValue: avg(c.revenue, c.qty), share: pctOf(c.revenue, r.totals.revenue),
      grossMargin: c.grossMargin, missingCostLines: c.missingCostLines,
    }))
  const product = r.pillars.find((p) => p.pillar === "product")?.revenue ?? 0
  const other = Math.round((product - rows.reduce((s, c) => s + c.revenue, 0)) * 100) / 100
  if (Math.abs(other) >= 0.01) {
    rows.push({ key: "other", id: null, name: null, kind: "other", qty: 0, revenue: other, avgValue: null, share: pctOf(other, r.totals.revenue), grossMargin: null, missingCostLines: 0 })
  }
  return rows
}

type Product = NonNullable<SalesManagement["products"]>[number]

/** Top `n` and bottom `n` products by gross margin among those whose cost is known; a product appears in one list only. */
export function marginRanking(products: Product[] | null, n = 5): { high: Product[]; low: Product[] } {
  const ranked = (products ?? []).filter((p) => p.grossMargin != null && p.revenue > 0)
    .sort((a, b) => b.grossMargin! - a.grossMargin! || b.revenue - a.revenue)
  const high = ranked.slice(0, n)
  const low = ranked.slice(n).reverse().slice(0, n)
  return { high, low }
}

/** Growth % (docx §10): (cur − prev) ÷ prev × 100, one decimal. "noData" when the compared period had no bills. */
export type Growth = { kind: "pct"; value: number } | { kind: "pp"; value: number } | { kind: "noData" } | { kind: "none" }

export function growth(cur: number | null, prev: number | null, prevHasData: boolean, points = false): Growth {
  if (!prevHasData) return { kind: "noData" }
  if (cur == null || prev == null) return { kind: "none" }
  if (points) return { kind: "pp", value: Math.round((cur - prev) * 10) / 10 }
  if (prev === 0) return { kind: "none" }
  return { kind: "pct", value: Math.round(((cur - prev) / Math.abs(prev)) * 1000) / 10 }
}

export type YoyKey = "revenue" | PillarKey | "grossProfit" | "netProfit" | "grossMargin" | "netMargin"
export type YoyRow = { key: YoyKey; cur: number | null; prev: number | null; percent: boolean; growth: Growth }

/** The year-on-year table (docx §08): money rows, then margins compared in percentage points. */
export function yoyRows(cur: SalesManagement, prev: SalesManagement | undefined): YoyRow[] {
  const has = !!prev && prev.totals.invoices > 0
  const pil = (r: SalesManagement | undefined, k: PillarKey) => r?.pillars.find((p) => p.pillar === k)?.revenue ?? null
  const rows: [YoyKey, number | null, number | null, boolean][] = [
    ["revenue", cur.totals.revenue, prev?.totals.revenue ?? null, false],
    ...PILLARS.map((k) => [k, pil(cur, k), pil(prev, k), false] as [YoyKey, number | null, number | null, boolean]),
    ["grossProfit", cur.totals.grossProfit, prev?.totals.grossProfit ?? null, false],
    ["netProfit", cur.totals.netProfit, prev?.totals.netProfit ?? null, false],
    ["grossMargin", cur.totals.grossMargin, prev?.totals.grossMargin ?? null, true],
    ["netMargin", cur.totals.netMargin, prev?.totals.netMargin ?? null, true],
  ]
  return rows.map(([key, c, p, percent]) => ({ key, cur: c, prev: has ? p : null, percent, growth: growth(c, p, has, percent) }))
}
