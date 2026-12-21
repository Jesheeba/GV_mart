// Sales KPI cards + monthly target (owner 2026-12-21, build-docs/features/sales-kpi-cards.md).
// SQL (migration 20270224100000) does the sums; this maps them and holds the small rules the cards need.
import { supabase } from "@/lib/supabase"
import type { DateRange, PeriodMode } from "@/services/reports"

export type GstBasis = "incl" | "excl"
export type KpiMoney = { total: number; product: number; spare: number; amc: number; collected: number | null; outstanding: number | null }
export type SalesTarget = { month: string; amount: number; basis: GstBasis; achieved: number; setByName: string | null; updatedAt: string }
export type SalesKpi = {
  canSeeMoney: boolean
  incl: KpiMoney
  excl: KpiMoney
  bills: number
  units: number
  spareBills: number
  amcBills: number
  outstandingBills: number | null
  targets: SalesTarget[]
}

type Json = Record<string, unknown>
const num = (v: unknown) => (v == null ? 0 : Number(v))
const numOrNull = (v: unknown) => (v == null ? null : Number(v))

async function call<T>(fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await (supabase.rpc as unknown as (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string } | null }>)(fn, args)
  if (error) throw error
  return data as T
}

const mapMoney = (m: Json | undefined): KpiMoney => ({
  total: num(m?.total), product: num(m?.product), spare: num(m?.spare), amc: num(m?.amc),
  collected: numOrNull(m?.collected), outstanding: numOrNull(m?.outstanding),
})

export function mapSalesKpi(r: Json): SalesKpi {
  return {
    canSeeMoney: Boolean(r.can_see_money),
    incl: mapMoney(r.incl as Json),
    excl: mapMoney(r.excl as Json),
    bills: num(r.bills),
    units: num(r.units),
    spareBills: num(r.spare_bills),
    amcBills: num(r.amc_bills),
    outstandingBills: numOrNull(r.outstanding_bills),
    targets: ((r.targets as Json[]) ?? []).map((t) => ({
      month: t.month as string, amount: num(t.amount), basis: t.basis === "excl" ? "excl" : "incl", achieved: num(t.achieved),
      setByName: (t.set_by_name as string | null) ?? null, updatedAt: t.updated_at as string,
    })),
  }
}

export async function getSalesKpi(range: DateRange): Promise<SalesKpi> {
  return mapSalesKpi(await call<Json>("report_sales_kpi", { p_from: range.from, p_to: range.to }))
}

/** amount null removes the month's target. Master only (the RPC refuses anyone else). */
export async function setSalesTarget(month: string, amount: number | null, basis: GstBasis | null): Promise<void> {
  await call<null>("set_sales_target", { p_month: month, p_amount: amount, p_basis: basis })
}

export const MAX_TARGET = 1_000_000_000 // ₹100 crore, same cap as the DB

// ── pure rules ───────────────────────────────────────────────────────────

export type TargetSummary = { amount: number; achieved: number; pct: number; basis: GstBasis | "mixed"; monthsSet: number; monthsTotal: number }

/**
 * Target line for the Total Sales card. Month → that month's target; Year → sum of the year's set months.
 * Day / Week / Custom → null (a monthly target doesn't split cleanly). Null too when no month has a target.
 * Achieved is already on each target's own GST basis, so % never mixes bases even when the year mixes them.
 */
export function targetSummary(targets: SalesTarget[], mode: PeriodMode): TargetSummary | null {
  if ((mode !== "month" && mode !== "year") || targets.length === 0) return null
  const amount = targets.reduce((s, t) => s + t.amount, 0)
  const achieved = targets.reduce((s, t) => s + t.achieved, 0)
  const bases = new Set(targets.map((t) => t.basis))
  return {
    amount,
    achieved,
    pct: Math.round((achieved / amount) * 100),
    basis: bases.size === 1 ? targets[0].basis : "mixed",
    monthsSet: targets.length,
    monthsTotal: mode === "month" ? 1 : 12,
  }
}

/** Whole % of part in total; null when total is 0 or less (nothing to be a share of). */
export function sharePct(part: number | null, total: number): number | null {
  return part == null || !(total > 0) ? null : Math.round((part / total) * 100)
}

/** Today as a one-day range when it falls in the picked month ("2026-12"), else null (a past month has no "today"). */
export function todayRangeIn(month: string, todayIso: string): DateRange | null {
  return todayIso.slice(0, 7) === month ? { from: todayIso, to: todayIso } : null
}

/** "2026-12" (month picker) ↔ "2026-12-01" (DB month). */
export const monthStart = (ym: string) => `${ym.slice(0, 7)}-01`

/** Parse a typed target: digits with optional commas/decimals, > 0 and ≤ ₹100 crore; anything else → null. */
export function parseTarget(raw: string): number | null {
  const s = raw.replace(/[,\s₹]/g, "")
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null
  const n = Number(s)
  return n > 0 && n <= MAX_TARGET ? n : null
}
