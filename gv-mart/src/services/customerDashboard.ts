import { supabase } from "@/lib/supabase"
import { customersByIds, type CustomerListItem } from "@/services/customers"
import type { DateRange } from "@/services/reports"
import { cleanFilters, type CustomerFilters, type FilterOptions } from "@/services/customerReports"

// Customer Dashboard (build-docs/features/customer-dashboard.md). Every rule lives in SQL (_customer_metrics,
// 20270322100000, re-issued with filters in 20270325100000); this file only fetches and divides. A box's count and its list come from the same SQL rows.

/** Keys a list can be opened for; must equal SQL _customer_metric_keys (customerDashboard.test.ts checks). */
export const METRIC_KEYS = [
  "total",
  "new",
  "active",
  "inactive",
  "transacting",
  "repeat",
  "reactivated",
  "activeAtStart",
  "retained",
  "churned",
  "newRevenue",
  "existingRevenue",
  "rated",
  "serviceDue",
  "amcRenewalDue",
  "crossSell",
  "escalation",
  "referred",
  "rewards",
] as const
export type MetricKey = (typeof METRIC_KEYS)[number]

export type CustomerDashboard = {
  as_of: string
  counts: Record<MetricKey, number>
  revenue: { total: number; new: number; existing: number }
  rating: { count: number; average: number | null }
  points: { earned: number; redeemed: number }
  window_days: number
  filter_options?: FilterOptions
}

export type ReferralRow = {
  customer_id: string
  customer_name: string
  referred_on: string
  referrer_kind: "customer" | "staff"
  referrer_name: string | null
  referrer_customer_id: string | null
  status: "converted" | "pending"
}

export const DASHBOARD_PAGE_SIZE = 20

/** Share as a whole-number %, or null for a zero denominator (spec: division by zero shows "–"). */
export function ratio(part: number, whole: number): number | null {
  return whole > 0 ? Math.round((part / whole) * 1000) / 10 : null
}

export async function getCustomerDashboard(range: DateRange, filters: CustomerFilters = {}): Promise<CustomerDashboard> {
  const { data, error } = await supabase.rpc("report_customer_dashboard", { p_from: range.from, p_to: range.to, p_filters: cleanFilters(filters) })
  if (error) throw error
  return data as unknown as CustomerDashboard
}

export async function listDashboardCustomers(
  metric: MetricKey,
  range: DateRange,
  page: number,
  filters: CustomerFilters = {}
): Promise<{ rows: CustomerListItem[]; count: number; pageSize: number }> {
  const { data, error } = await supabase.rpc("report_customer_dashboard_list", {
    p_metric: metric,
    p_from: range.from,
    p_to: range.to,
    p_limit: DASHBOARD_PAGE_SIZE,
    p_offset: (page - 1) * DASHBOARD_PAGE_SIZE,
    p_filters: cleanFilters(filters),
  })
  if (error) throw error
  const { total, ids } = data as unknown as { total: number; ids: string[] }
  return { rows: ids.length ? await customersByIds(ids) : [], count: total, pageSize: DASHBOARD_PAGE_SIZE }
}

export async function listReferrals(
  range: DateRange,
  page: number,
  filters: CustomerFilters = {}
): Promise<{ rows: ReferralRow[]; count: number; pageSize: number }> {
  const { data, error } = await supabase.rpc("report_customer_referrals", {
    p_from: range.from,
    p_to: range.to,
    p_limit: DASHBOARD_PAGE_SIZE,
    p_offset: (page - 1) * DASHBOARD_PAGE_SIZE,
    p_filters: cleanFilters(filters),
  })
  if (error) throw error
  const { total, rows } = data as unknown as { total: number; rows: ReferralRow[] }
  return { rows, count: total, pageSize: DASHBOARD_PAGE_SIZE }
}
