import { supabase } from "@/lib/supabase"
import { customersByIds, type CustomerListItem } from "@/services/customers"
import { downloadCsv, toCsv, type DateRange } from "@/services/reports"

// Customer reports (build-docs/features/customer-reports.md, Phase 6). Every rule lives in SQL (_customer_report_keys,
// 20270325100000): a report number is the count of one key, its list pages the customers holding that key.

/** Rows per list page (same as the Customer Dashboard lists). */
export const REPORT_PAGE_SIZE = 20

/** Common filters (spec "Common to the dashboard and all reports"; no Branch: Section 0 decision 13). '' = not set. */
export type CustomerFilters = {
  area?: string
  product?: string
  customer_type?: string
  source?: string
  status?: "active" | "inactive"
}
export const FILTER_KEYS = ["area", "product", "customer_type", "source", "status"] as const

/** Drop unset filters so the RPC gets only real choices (an empty string means "Not set" and is kept). */
export function cleanFilters(f: CustomerFilters): CustomerFilters {
  return Object.fromEntries(Object.entries(f).filter(([, v]) => v !== undefined && v !== null)) as CustomerFilters
}

export const INACTIVITY_BUCKETS = ["0_6", "6_12", "12_18", "18_24", "over24", "none"] as const
export const VALUE_BANDS = ["0", "1", "2", "3", "4", "none"] as const
export const COMPLETENESS_GROUPS = ["basic", "product", "source", "test", "household"] as const
export const REASONS = ["delayed_service", "repeat_issue", "pricing", "staff_behaviour", "communication"] as const
export type Reason = (typeof REASONS)[number]
export const SEGMENT_DIMS = ["customer_type", "area", "product", "problem", "source"] as const
export type SegmentDim = (typeof SEGMENT_DIMS)[number]

export type Segment = { dim: SegmentDim; value: string; customers: number; active: number; inactive: number; revenue: number; opportunities: number }
export type Named = { id: string; name: string }

export type CustomerReports = {
  as_of: string
  days: number
  counts: Record<string, number>
  purchases: number
  segments: Segment[]
  units: Record<string, number>
  feedback: { total: number; stars: Record<"1" | "2" | "3" | "4" | "5", number>; low: number; reasons: Record<Reason | "none", number> }
  problems: Named[]
  settings: { bands: number[]; upgrade_years: number; tds_limit: number; inactive_months: number; window_days: number }
  filter_options: FilterOptions
}

/** Filter choices from all customers (both tabs get them with their payload). */
export type FilterOptions = { categories: Named[]; areas: string[]; sources: string[]; types: string[] }

/** A count by key; a key nobody holds is 0 (SQL leaves it out). */
export const count = (r: CustomerReports | undefined, key: string): number => r?.counts[key] ?? 0

/** Segment-cell list keys: the customers of the segment, optionally only active / inactive / with an opportunity. */
export function segmentKeys(dim: SegmentDim, value: string, cell: "customers" | "active" | "inactive" | "opportunities"): string[] {
  const seg = `seg:${dim}:${value}`
  return cell === "customers" ? [seg] : [seg, cell === "opportunities" ? "crossSell" : cell]
}

/** Spec: Average Purchase Frequency / Year = purchases per transacting customer, scaled to a year [ASSUMED]; "–" (null) on 0. */
export function purchaseFrequency(purchases: number, transacting: number, days: number): number | null {
  if (transacting <= 0 || days <= 0) return null
  return Math.round(((purchases / transacting) * 365) / days * 10) / 10
}

/** Change in percentage points for % rows (spec Report 1), null when either side is missing. */
export function ppChange(cur: number | null, prev: number | null): number | null {
  return cur == null || prev == null ? null : Math.round((cur - prev) * 10) / 10
}

/** Range labels for the 5 value bands + "no purchase yet", from the 4 configured thresholds (falling). */
export function bandRanges(bands: number[]): { key: (typeof VALUE_BANDS)[number]; min: number | null; max: number | null }[] {
  const [b1, b2, b3, b4] = bands
  return [
    { key: "0", min: b1, max: null },
    { key: "1", min: b2, max: b1 },
    { key: "2", min: b3, max: b2 },
    { key: "3", min: b4, max: b3 },
    { key: "4", min: null, max: b4 },
    { key: "none", min: null, max: null },
  ]
}

export async function getCustomerReports(range: DateRange, filters: CustomerFilters): Promise<CustomerReports> {
  const { data, error } = await supabase.rpc("report_customer_reports", { p_from: range.from, p_to: range.to, p_filters: cleanFilters(filters) })
  if (error) throw error
  return data as unknown as CustomerReports
}

export async function getNewByMonth(year: number, filters: CustomerFilters): Promise<{ this: (number | null)[]; last: number[] }> {
  const { data, error } = await supabase.rpc("report_customer_new_by_month", { p_year: year, p_filters: cleanFilters(filters) })
  if (error) throw error
  return data as unknown as { this: (number | null)[]; last: number[] }
}

export async function listReportCustomers(
  keys: string[],
  range: DateRange,
  filters: CustomerFilters,
  page: number
): Promise<{ rows: CustomerListItem[]; count: number; pageSize: number }> {
  const { data, error } = await supabase.rpc("report_customer_reports_list", {
    p_keys: keys,
    p_from: range.from,
    p_to: range.to,
    p_filters: cleanFilters(filters),
    p_limit: REPORT_PAGE_SIZE,
    p_offset: (page - 1) * REPORT_PAGE_SIZE,
  })
  if (error) throw error
  const { total, ids } = data as unknown as { total: number; ids: string[] }
  return { rows: ids.length ? await customersByIds(ids) : [], count: total, pageSize: REPORT_PAGE_SIZE }
}

export const INACTIVE_SORTS = ["name", "mobile", "area", "products", "last_service", "last_txn", "reason", "follow_up"] as const
export type InactiveSort = (typeof INACTIVE_SORTS)[number]
export type InactiveRow = {
  customer_id: string
  name: string
  mobile: string | null
  area: string
  products: string | null
  last_service: string | null
  last_txn: string | null
  reason: string | null
  follow_up: string | null
}

export async function listInactive(
  range: DateRange,
  filters: CustomerFilters,
  sort: InactiveSort,
  desc: boolean,
  page: number,
  pageSize = REPORT_PAGE_SIZE
): Promise<{ rows: InactiveRow[]; count: number; pageSize: number }> {
  const { data, error } = await supabase.rpc("report_customer_inactive_list", {
    p_from: range.from,
    p_to: range.to,
    p_filters: cleanFilters(filters),
    p_sort: sort,
    p_desc: desc,
    p_limit: pageSize,
    p_offset: (page - 1) * pageSize,
  })
  if (error) throw error
  const { total, rows } = data as unknown as { total: number; rows: InactiveRow[] }
  return { rows, count: total, pageSize }
}

export async function setCustomerInactivity(customerId: string, reason: string, followUp: string | null) {
  const { error } = await supabase.rpc("set_customer_inactivity", { p_customer_id: customerId, p_reason: reason, p_next_follow_up: followUp })
  if (error) throw error
}

export type FeedbackRow = {
  rating_id: string
  customer_id: string
  customer_name: string
  stars: number
  reason: Reason | null
  review: string | null
  created_at: string
  ticket_id: string
}

/** Feedback rows: by stars, by reason ('none' = low rating with no reason yet), or all. */
export async function listFeedback(
  range: DateRange,
  filters: CustomerFilters,
  by: { stars?: number; reason?: Reason | "none" },
  page: number
): Promise<{ rows: FeedbackRow[]; count: number; pageSize: number }> {
  const { data, error } = await supabase.rpc("report_customer_feedback_list", {
    p_from: range.from,
    p_to: range.to,
    p_filters: cleanFilters(filters),
    p_stars: by.stars ?? undefined,
    p_reason: by.reason ?? undefined,
    p_limit: REPORT_PAGE_SIZE,
    p_offset: (page - 1) * REPORT_PAGE_SIZE,
  })
  if (error) throw error
  const { total, rows } = data as unknown as { total: number; rows: FeedbackRow[] }
  return { rows, count: total, pageSize: REPORT_PAGE_SIZE }
}

export async function setRatingReason(ratingId: string, reason: Reason | null) {
  const { error } = await supabase.rpc("set_rating_dissatisfaction_reason", { p_rating_id: ratingId, p_reason: reason })
  if (error) throw error
}

/**
 * Export = CSV (opens in Excel) or the browser's print-to-PDF (Section 0 decision 14), always with the current filters.
 * The export is logged first (spec: log exports); if logging fails the export does not happen.
 */
export async function exportReport(
  report: string,
  format: "csv" | "print",
  range: DateRange,
  filters: CustomerFilters,
  table: { headers: string[]; rows: (string | number | null)[][] } | null
) {
  const { error } = await supabase.rpc("log_customer_report_export", {
    p_report: report,
    p_format: format,
    p_from: range.from,
    p_to: range.to,
    p_filters: cleanFilters(filters),
    p_rows: table?.rows.length ?? 0,
  })
  if (error) throw error
  if (format === "print") window.print()
  else if (table) downloadCsv(`${report}-${range.from}-to-${range.to}.csv`, toCsv(table.headers, table.rows))
}
