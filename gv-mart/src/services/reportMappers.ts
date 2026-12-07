// Pure mappers from the jsonb the report_* SQL functions return (snake_case, see migrations
// 20261009100000 / 110000 / 120000) to the camelCase types the report screens already use.
// No supabase import on purpose: these are unit-tested in plain Node.
import type { Enums } from "@/types/database"
import type {
  FeedbackReport,
  PerformanceRow,
  PnlReport,
  SalesByKind,
  SalesServiceReport,
  StaffSalaryTotal,
  TopCustomerRow,
  YearTotals,
} from "@/services/reports"
import type { CoverageReport, CustomerTotals, ProductSalesRow } from "@/services/reportsInsights"

const num = (v: unknown): number => (v == null ? 0 : Number(v))
const numOrNull = (v: unknown): number | null => (v == null ? null : Number(v))
const round2 = (n: number) => Math.round(n * 100) / 100

// ── report_sales_service ─────────────────────────────────────────────────
type ClassRpc = { count: number; qty: number; total: number; gst: number; net: number; collected: number }
type KindRpc = { count: number; total: number; gst: number; collected: number }
export type SalesServiceRpc = {
  by_class: { sales: ClassRpc; service: ClassRpc; amc: ClassRpc; rental: ClassRpc }
  totals: { count: number; total: number; gst: number; net: number; collected: number }
  by_invoice_type: { type: Enums<"invoice_type">; count: number; total: number }[]
  service_visits: number
  calls: number
  technicians: { technician_id: string; name: string; count: number; revenue: number }[]
  avg_value_per_service_call: number
  /** Added by migration 20261019100000; absent until that is applied. */
  by_kind?: Partial<Record<"product" | "spare_counter" | "service" | "amc" | "rental", KindRpc>>
}

const KIND_KEYS = [
  ["product", "product"],
  ["spareCounter", "spare_counter"],
  ["service", "service"],
  ["amc", "amc"],
  ["rental", "rental"],
] as const

/** by_kind -> tiles. null when the function has no by_kind yet (migration not applied): the page shows "-" instead of wrong numbers. */
function mapByKind(d: SalesServiceRpc): SalesByKind | null {
  if (!d.by_kind) return null
  const out = {} as SalesByKind
  for (const [key, rpcKey] of KIND_KEYS) {
    const k = d.by_kind[rpcKey]
    const count = num(k?.count)
    const total = num(k?.total)
    out[key] = { count, total, gst: num(k?.gst), collected: num(k?.collected), avgTicket: count > 0 ? round2(total / count) : null }
  }
  return out
}

export function mapSalesService(d: SalesServiceRpc): SalesServiceReport {
  const totalRevenue = num(d.totals.total)
  const invoiceCount = num(d.totals.count)
  const typeRow = (type: "sales" | "service" | "amc" | "rental") => {
    const c = d.by_class[type]
    const revenue = num(c.total)
    const count = num(c.count)
    return {
      type,
      revenue,
      collected: num(c.collected),
      count,
      qty: num(c.qty),
      avgValue: count > 0 ? round2(revenue / count) : 0,
      percent: totalRevenue > 0 ? Math.round((revenue / totalRevenue) * 1000) / 10 : 0,
    }
  }
  return {
    salesCallsCount: num(d.calls),
    invoiceTypeRatio: d.by_invoice_type.map((r) => ({
      type: r.type,
      count: num(r.count),
      total: num(r.total),
      percent: invoiceCount > 0 ? Math.round((num(r.count) / invoiceCount) * 100) : 0,
    })),
    technicianServiceCounts: d.technicians.map((t) => ({ technicianId: t.technician_id, technicianName: t.name, count: num(t.count), revenue: num(t.revenue) })),
    avgValuePerServiceCall: num(d.avg_value_per_service_call),
    salesRevenue: num(d.by_class.sales.total),
    amcRevenue: num(d.by_class.amc.total),
    rentalRevenue: num(d.by_class.rental.total),
    serviceRevenue: num(d.by_class.service.total),
    totalRevenue,
    salesCollected: num(d.by_class.sales.collected),
    amcCollected: num(d.by_class.amc.collected),
    rentalCollected: num(d.by_class.rental.collected),
    serviceCollected: num(d.by_class.service.collected),
    totalCollected: num(d.totals.collected),
    revenueByType: [typeRow("sales"), typeRow("service"), typeRow("amc"), typeRow("rental")],
    totalGst: num(d.totals.gst),
    serviceVisitCount: num(d.service_visits),
    byKind: mapByKind(d),
  }
}

// ── report_pnl ───────────────────────────────────────────────────────────
export type PnlRpc = {
  invoiced: { total: number; gst: number; net: number }
  collected: { total: number; gst: number; net: number }
  expenses_by_category: { category: Enums<"expense_category">; amount: number }[]
  item_profit: { revenue: number; cost: number; gifts_cost: number; missing_cost_count: number }
}

export function mapPnl(d: PnlRpc): PnlReport {
  const expensesByCategory = (d.expenses_by_category ?? []).map((e) => ({ category: e.category, amount: num(e.amount) }))
  const totalExpenses = expensesByCategory.reduce((s, e) => s + e.amount, 0)
  const revenueWithGst = num(d.invoiced.total)
  const revenueWithoutGst = num(d.invoiced.net)
  const collectedWithGst = num(d.collected.total)
  const collectedWithoutGst = num(d.collected.net)
  const ip = d.item_profit
  return {
    revenueWithGst,
    revenueWithoutGst,
    gstCollected: num(d.invoiced.gst),
    expensesByCategory,
    totalExpenses,
    netProfitWithGst: revenueWithGst - totalExpenses,
    netProfitWithoutGst: revenueWithoutGst - totalExpenses,
    revenueCollectedWithGst: collectedWithGst,
    revenueCollectedWithoutGst: collectedWithoutGst,
    netProfitCollectedWithGst: collectedWithGst - totalExpenses,
    netProfitCollectedWithoutGst: collectedWithoutGst - totalExpenses,
    itemProfit: {
      revenue: num(ip.revenue),
      cost: num(ip.cost),
      giftsCost: num(ip.gifts_cost),
      profit: num(ip.revenue) - num(ip.cost) - num(ip.gifts_cost),
      missingCostCount: num(ip.missing_cost_count),
    },
  }
}

// ── report_performance / report_ops_resolution ───────────────────────────
export type PerformanceRpcRow = {
  id: string
  name: string
  role: "technician"
  jobs_done: number
  on_time_percent: number | null
  revenue: number
  avg_rating: number | null
  review_count: number
  conversion_percent: number | null
  avg_completion_minutes: number | null
  productivity_jobs_per_hour: number | null
  installations: number
}

/**
 * P5 (20261108110000) — a SEPARATE RPC (report_performance_efficiency), merged client-side into PerformanceRow
 * rather than added to report_performance's own body. Informational only: see getPerformanceReport.
 */
export type PerformanceEfficiencyRpcRow = {
  id: string
  efficiency_percent: number | null
  efficiency_sample_count: number
}

/** Merges report_performance_efficiency's rows into an already-mapped PerformanceRow[] by technician id. A
 * technician with no row (no resolvable standard for any of their visits) keeps the null/0 default. */
export function mergePerformanceEfficiency(rows: PerformanceRow[], efficiencyRows: PerformanceEfficiencyRpcRow[]): PerformanceRow[] {
  const byId = new Map(efficiencyRows.map((r) => [r.id, r]))
  return rows.map((row) => {
    const e = byId.get(row.id)
    if (!e) return row
    return { ...row, efficiencyPercent: numOrNull(e.efficiency_percent), efficiencySampleCount: num(e.efficiency_sample_count) }
  })
}

export function mapPerformance(rows: PerformanceRpcRow[]): PerformanceRow[] {
  return (rows ?? []).map((r) => ({
    id: r.id,
    name: r.name,
    role: r.role,
    jobsDone: num(r.jobs_done),
    onTimePercent: numOrNull(r.on_time_percent),
    revenue: num(r.revenue),
    avgRating: numOrNull(r.avg_rating),
    reviewCount: num(r.review_count),
    conversionPercent: numOrNull(r.conversion_percent),
    avgCompletionMinutes: numOrNull(r.avg_completion_minutes),
    productivityJobsPerHour: numOrNull(r.productivity_jobs_per_hour),
    installations: num(r.installations),
    efficiencyPercent: null,
    efficiencySampleCount: 0,
  }))
}

// resolved_within_24h keeps its name for compatibility with every existing reader, but the window behind it is now
// configurable (settings.ops_resolution_sla_hours) — sla_hours is the real figure a label should be built from,
// not an assumed 24.
export type OpsResolutionRpc = { resolved_within_24h: number; total_completed: number; percent: number | null; sla_hours: number }
export function mapOpsResolution(d: OpsResolutionRpc) {
  return { resolvedWithin24h: num(d.resolved_within_24h), totalCompleted: num(d.total_completed), percent: numOrNull(d.percent), slaHours: num(d.sla_hours) }
}

// ── report_feedback ──────────────────────────────────────────────────────
export type FeedbackRpc = {
  stars_distribution: { stars: number; count: number }[]
  average_rating: number | null
  trend: { date: string; average_rating: number }[]
  low_rating_entries: {
    rating_id: string
    stars: number
    review: string | null
    reason: string | null
    created_at: string
    customer_name: string | null
    technician_name: string | null
  }[]
}

export function mapFeedback(d: FeedbackRpc): FeedbackReport {
  return {
    starsDistribution: d.stars_distribution.map((s) => ({ stars: num(s.stars), count: num(s.count) })),
    averageRating: numOrNull(d.average_rating),
    trend: d.trend.map((t) => ({ date: t.date, averageRating: num(t.average_rating) })),
    lowRatingEntries: d.low_rating_entries.map((e) => ({
      ratingId: e.rating_id,
      stars: num(e.stars),
      review: e.review,
      reason: e.reason,
      createdAt: e.created_at,
      customerName: e.customer_name,
      technicianName: e.technician_name,
    })),
  }
}

// ── Accounts aggregates ──────────────────────────────────────────────────
export type SalaryByStaffRpcRow = { staff_id: string; staff_name: string; total: number }
export function mapSalaryByStaff(rows: SalaryByStaffRpcRow[]): StaffSalaryTotal[] {
  return (rows ?? []).map((r) => ({ staffId: r.staff_id, staffName: r.staff_name, total: num(r.total) }))
}

export type YearOverYearRpcRow = {
  year: number
  full_year_total: number
  ytd_comparable_total: number
  by_category: { category: Enums<"expense_category">; amount: number }[]
}
export function mapYearOverYear(rows: YearOverYearRpcRow[]): YearTotals[] {
  return (rows ?? []).map((r) => ({
    year: num(r.year),
    fullYearTotal: num(r.full_year_total),
    ytdComparableTotal: num(r.ytd_comparable_total),
    byCategory: (r.by_category ?? []).map((c) => ({ category: c.category, amount: num(c.amount) })),
  }))
}

// ── top customers / customer totals / product sales ─────────────────────
export type TopCustomerRpcRow = {
  rank: number
  customer_id: string
  name: string
  mobile: string
  profession: string | null
  area: string | null
  pincode: string | null
  invoiced_total: number
  collected_total: number
  invoice_count: number
  first_purchase_at: string
  last_purchase_at: string
}
export function mapTopCustomers(rows: TopCustomerRpcRow[]): TopCustomerRow[] {
  return (rows ?? []).map((r) => ({
    rank: num(r.rank),
    customerId: r.customer_id,
    name: r.name,
    mobile: r.mobile,
    profession: r.profession,
    area: r.area,
    pincode: r.pincode,
    invoicedTotal: num(r.invoiced_total),
    collectedTotal: num(r.collected_total),
    invoiceCount: num(r.invoice_count),
    firstPurchaseAt: r.first_purchase_at,
    lastPurchaseAt: r.last_purchase_at,
  }))
}

export type CustomerTotalsRpc = {
  total_customers: number
  new_customers: number
  buying_customers: number
  new_buyers: number
  repeat_buyers: number
  repeat_rate_percent: number | null
  avg_revenue_per_buyer: number
}
export function mapCustomerTotals(d: CustomerTotalsRpc): CustomerTotals {
  return {
    totalCustomers: num(d.total_customers),
    newCustomers: num(d.new_customers),
    buyingCustomers: num(d.buying_customers),
    newBuyers: num(d.new_buyers),
    repeatBuyers: num(d.repeat_buyers),
    repeatRatePercent: numOrNull(d.repeat_rate_percent),
    avgRevenuePerBuyer: num(d.avg_revenue_per_buyer),
  }
}

export type ProductSalesRpcRow = {
  item_type: "product" | "spare"
  item_id: string
  name: string
  category: string | null
  /** Added by 20270115100100; optional so the screen also works against the pre-migration function. */
  product_category?: string | null
  qty: number
  invoice_count: number
  revenue: number
  cost: number | null
  profit: number | null
  margin_percent: number | null
  share_percent: number
  avg_price: number
}
export function mapProductSales(rows: ProductSalesRpcRow[]): ProductSalesRow[] {
  return (rows ?? []).map((r) => ({
    itemType: r.item_type,
    itemId: r.item_id,
    name: r.name,
    category: r.category,
    productCategory: r.product_category ?? null,
    qty: num(r.qty),
    invoiceCount: num(r.invoice_count),
    revenue: num(r.revenue),
    cost: numOrNull(r.cost),
    profit: numOrNull(r.profit),
    marginPercent: numOrNull(r.margin_percent),
    sharePercent: num(r.share_percent),
    avgPrice: num(r.avg_price),
  }))
}

// ── report_coverage ──────────────────────────────────────────────────────
export type CoverageRpc = {
  months: {
    month: string
    warranty: { visits: number; active: number }
    amc: { visits: number; active: number; plan_value: number }
    rental: { visits: number; active: number; plan_value: number }
  }[]
  truncated: boolean
  installation: {
    installs: number
    months_count: number
    technician_count: number
    per_technician_per_month: number | null
    units_sold: number
    per_product_sold: number | null
    visits: number
    per_visit: number | null
    by_technician: { technician_id: string; name: string; installs: number; per_month: number }[]
  }
}
export function mapCoverage(d: CoverageRpc): CoverageReport {
  const i = d.installation
  return {
    months: d.months.map((m) => ({
      month: m.month,
      warranty: { visits: num(m.warranty.visits), active: num(m.warranty.active) },
      amc: { visits: num(m.amc.visits), active: num(m.amc.active), planValue: num(m.amc.plan_value) },
      rental: { visits: num(m.rental.visits), active: num(m.rental.active), planValue: num(m.rental.plan_value) },
    })),
    truncated: !!d.truncated,
    installation: {
      installs: num(i.installs),
      monthsCount: num(i.months_count),
      technicianCount: num(i.technician_count),
      perTechnicianPerMonth: numOrNull(i.per_technician_per_month),
      unitsSold: num(i.units_sold),
      perProductSold: numOrNull(i.per_product_sold),
      visits: num(i.visits),
      perVisit: numOrNull(i.per_visit),
      byTechnician: i.by_technician.map((t) => ({ technicianId: t.technician_id, name: t.name, installs: num(t.installs), perMonth: num(t.per_month) })),
    },
  }
}

// ── report_kpi_tiles (KPI tiles, Step 2) ─────────────────────────────────
// A group that the caller's role may not see arrives as JSON null and stays null here (never zeros).
export type KpiTilesRpc = {
  window: { from: string; to: string; today_ist: string }
  role: "master" | "operation_admin" | "sales_admin"
  sales: {
    invoiced: { count: number; total: number; gst: number; net: number }
    collected: { total: number; net: number }
    /** sale-cancellation C3 (20270128100100): absent on servers without that migration */
    sales_returns?: { count: number; credit_total: number; refunded: number; deductions_kept: number; written_off: number } | null
    outstanding: { amount: number; invoice_count: number; oldest_invoice_date: string | null }
    streams: { product: number; spare_counter: number; gst_and_adjustments: number; service: number; amc: number; rental: number; note: string }
    units_sold: number
    avg_sale_value: number
    leads: { new: number; won: number; lost: number; won_percent: number | null }
    repeat_buyers: { buying_customers: number; repeat_buyers: number; new_buyers: number; repeat_rate_percent: number | null }
  } | null
  service: {
    open_tickets: { count: number; urgent: number; past_sla: number }
    resolved_within_24h: { resolved: number; completed: number; percent: number | null; sla_hours: number }
    rating: { average: number | null; count: number; below_4_5: number }
    amc: { active: number; renewal_window: number; revenue: number }
    // Product Lifecycle widget (W4 drop). Optional: older servers that haven't deployed this
    // RPC extension yet simply omit the key, and mapKpiTiles below treats that as null.
    lifecycle?: { upcoming: number; due: number; overdue: number; lifetime_expiring_90d: number } | null
  } | null
  money_out: {
    spend: { total: number; by_category: { category: Enums<"expense_category">; amount: number }[]; operating_excl_purchase: number }
    cash_profit: { collected_net: number; spend: number; profit: number }
    item_margin: { revenue: number; cost: number; gifts_cost: number; profit: number; margin_percent: number | null; missing_cost_count: number; cost_missing: boolean }
  } | null
}

export type KpiTiles = {
  window: { from: string; to: string; todayIst: string }
  role: KpiTilesRpc["role"]
  sales: {
    invoicedTotal: number
    invoicedGst: number
    invoicedNet: number
    invoiceCount: number
    collectedTotal: number
    collectedNet: number
    /** sale-cancellation: credit notes approved in the period (null when the server doesn't send it) */
    salesReturns: { count: number; creditTotal: number; refunded: number; kept: number; writtenOff: number } | null
    outstandingAmount: number
    outstandingInvoiceCount: number
    oldestOutstandingDate: string | null
    streams: { product: number; spareCounter: number; gstAndAdjustments: number; service: number; amc: number; rental: number; note: string }
    unitsSold: number
    avgSaleValue: number
    leads: { new: number; won: number; lost: number; wonPercent: number | null }
    repeatBuyers: { buying: number; repeat: number; new: number; ratePercent: number | null }
  } | null
  service: {
    openTickets: { count: number; urgent: number; pastSla: number }
    resolvedWithin24h: { resolved: number; completed: number; percent: number | null; slaHours: number }
    rating: { average: number | null; count: number; below45: number }
    amc: { active: number; renewalWindow: number; revenue: number }
    /** Product Lifecycle widget (W4 drop): null until the server's report_kpi_tiles RPC returns this key. */
    lifecycle: { upcoming: number; due: number; overdue: number; lifetimeExpiring90d: number } | null
  } | null
  moneyOut: {
    spendTotal: number
    spendByCategory: { category: Enums<"expense_category">; amount: number }[]
    operatingSpendExclPurchase: number
    cashProfit: number
    itemMargin: { revenue: number; cost: number; giftsCost: number; profit: number; marginPercent: number | null; missingCostCount: number; costMissing: boolean }
  } | null
}

export function mapKpiTiles(d: KpiTilesRpc): KpiTiles {
  const s = d.sales
  const v = d.service
  const m = d.money_out
  return {
    window: { from: d.window.from, to: d.window.to, todayIst: d.window.today_ist },
    role: d.role,
    sales: s
      ? {
          invoicedTotal: num(s.invoiced.total),
          invoicedGst: num(s.invoiced.gst),
          invoicedNet: num(s.invoiced.net),
          invoiceCount: num(s.invoiced.count),
          collectedTotal: num(s.collected.total),
          collectedNet: num(s.collected.net),
          salesReturns: s.sales_returns
            ? {
                count: num(s.sales_returns.count),
                creditTotal: num(s.sales_returns.credit_total),
                refunded: num(s.sales_returns.refunded),
                kept: num(s.sales_returns.deductions_kept),
                writtenOff: num(s.sales_returns.written_off),
              }
            : null,
          outstandingAmount: num(s.outstanding.amount),
          outstandingInvoiceCount: num(s.outstanding.invoice_count),
          oldestOutstandingDate: s.outstanding.oldest_invoice_date ?? null,
          streams: {
            product: num(s.streams.product),
            spareCounter: num(s.streams.spare_counter),
            gstAndAdjustments: num(s.streams.gst_and_adjustments),
            service: num(s.streams.service),
            amc: num(s.streams.amc),
            rental: num(s.streams.rental),
            note: s.streams.note,
          },
          unitsSold: num(s.units_sold),
          avgSaleValue: num(s.avg_sale_value),
          leads: { new: num(s.leads.new), won: num(s.leads.won), lost: num(s.leads.lost), wonPercent: numOrNull(s.leads.won_percent) },
          repeatBuyers: {
            buying: num(s.repeat_buyers.buying_customers),
            repeat: num(s.repeat_buyers.repeat_buyers),
            new: num(s.repeat_buyers.new_buyers),
            ratePercent: numOrNull(s.repeat_buyers.repeat_rate_percent),
          },
        }
      : null,
    service: v
      ? {
          openTickets: { count: num(v.open_tickets.count), urgent: num(v.open_tickets.urgent), pastSla: num(v.open_tickets.past_sla) },
          resolvedWithin24h: {
            resolved: num(v.resolved_within_24h.resolved),
            completed: num(v.resolved_within_24h.completed),
            percent: numOrNull(v.resolved_within_24h.percent),
            slaHours: num(v.resolved_within_24h.sla_hours),
          },
          rating: { average: numOrNull(v.rating.average), count: num(v.rating.count), below45: num(v.rating.below_4_5) },
          amc: { active: num(v.amc.active), renewalWindow: num(v.amc.renewal_window), revenue: num(v.amc.revenue) },
          lifecycle: v.lifecycle
            ? {
                upcoming: num(v.lifecycle.upcoming),
                due: num(v.lifecycle.due),
                overdue: num(v.lifecycle.overdue),
                lifetimeExpiring90d: num(v.lifecycle.lifetime_expiring_90d),
              }
            : null,
        }
      : null,
    moneyOut: m
      ? {
          spendTotal: num(m.spend.total),
          spendByCategory: (m.spend.by_category ?? []).map((c) => ({ category: c.category, amount: num(c.amount) })),
          operatingSpendExclPurchase: num(m.spend.operating_excl_purchase),
          cashProfit: num(m.cash_profit.profit),
          itemMargin: {
            revenue: num(m.item_margin.revenue),
            cost: num(m.item_margin.cost),
            giftsCost: num(m.item_margin.gifts_cost),
            profit: num(m.item_margin.profit),
            marginPercent: numOrNull(m.item_margin.margin_percent),
            missingCostCount: num(m.item_margin.missing_cost_count),
            costMissing: m.item_margin.cost_missing === true,
          },
        }
      : null,
  }
}

/** Accounts follow-up, Feature A -- read-only display fallback for an expense
 * whose legacy `category` enum was written without ever setting the new
 * `category_id` (every HR Salary/Staff Salary "Log to Accounts" row, and any
 * other write path nobody has updated to pick a category yet). The one-time
 * migration backfill only covers rows that existed at apply time; nothing
 * keeps category_id in sync with `category` going forward (no trigger, by
 * owner's condition 2 -- no triggers on money tables), so this resolves the
 * display name on every read instead: the owner-managed category's name when
 * `category_id` is set, otherwise the system category seeded for that same
 * legacy enum value, otherwise genuinely uncategorised (null). */
export function resolveExpenseCategoryName(
  category: Enums<"expense_category">,
  categoryIdName: string | null,
  systemCategoryNameByEnum: Record<string, string>
): string | null {
  return categoryIdName ?? systemCategoryNameByEnum[category] ?? null
}

/** Reminder-management batch, item 3 -- "Under Category" is now the ONE
 * category field the user sees on Log Expense; the legacy `category` enum
 * column is still written on every insert (never removed, never left null),
 * derived here instead of picked directly. A system category always carries
 * its own enum_value (one per legacy value, seeded by
 * seed_system_expense_categories); any category the user created themselves
 * has no enum_value, so it maps to 'other' -- the same catch-all the enum
 * already had before this feature existed. */
export function resolveLegacyExpenseCategoryEnum(category: { is_system: boolean; enum_value: string | null }): Enums<"expense_category"> {
  if (category.is_system && category.enum_value) return category.enum_value as Enums<"expense_category">
  return "other"
}

/** Reminder-management batch, item 1 -- the Reminders view's filters (Due
 * today, Overdue, Upcoming, Done/Cancelled) and the sidebar badge count both
 * need the same bucket for a reminder; this is that one rule, kept pure and
 * testable. Callers pass already-formatted local-calendar-date strings
 * (toLocalDateString) rather than Date objects, so a test can assert on
 * plain strings instead of fighting the test runner's timezone. */
export type ReminderBucket = "overdue" | "dueToday" | "upcoming" | "doneOrCancelled"
export function classifyReminderBucket(
  status: "open" | "done" | "cancelled",
  dueAtLocalDateStr: string,
  todayLocalDateStr: string
): ReminderBucket {
  if (status !== "open") return "doneOrCancelled"
  if (dueAtLocalDateStr < todayLocalDateStr) return "overdue"
  if (dueAtLocalDateStr === todayLocalDateStr) return "dueToday"
  return "upcoming"
}

/** How many rows of the Customer Outstanding list currently have an open
 * follow-up task — the number the "Refresh" button's summary line reports
 * ("N customers need follow-up"). Counts rows, not tasks: sync_outstanding_
 * tasks enforces at most one open task per customer, but this stays a
 * defensive >0 check rather than assuming ===1 in case that invariant is
 * ever relaxed. */
export function countNeedingFollowUp(rows: { open_task_count: number }[]): number {
  return rows.filter((r) => r.open_task_count > 0).length
}

// ── report_service_overview (migration 20270207100000) ───────────────────
export type ServiceOverviewRpc = {
  calls: {
    total: number; completed: number; cancelled: number; converted: number; pending: number; not_yet_due: number
    open: number; assigned: number; in_progress: number; overdue: number; rework: number
    amc: number; warranty: number; paid: number; other_types: number
    ftf_count: number; ftf_base: number
    avg_resolution_hours: number | null; resolved_within_sla: number; sla_hours: number
  }
  money: {
    revenue: number; gst: number; net_revenue: number; bills: number
    subtotal: number; discount: number; labour: number; spare_cost: number; missing_cost_count: number
  }
  /** null for a non-master caller */
  operating_costs: number | null
  can_see_costs: boolean
}

export type ServiceOverview = {
  revenue: number
  netRevenue: number
  bills: number
  avgCallValue: number | null
  grossProfit: number
  grossMarginPct: number | null
  /** false: expense-based figures (operating costs, net profit, cost per call) are master only and come back null */
  canSeeCosts: boolean
  operatingCosts: number | null
  netProfit: number | null
  netMarginPct: number | null
  avgCostPerCall: number | null
  spareCost: number
  spareCostPct: number | null
  missingCostCount: number
  discount: number
  discountPct: number | null
  labour: number
  avgResolutionHours: number | null
  resolvedWithinSlaPct: number | null
  slaHours: number
  calls: {
    total: number; completed: number; pending: number; cancelled: number; converted: number; notYetDue: number
    open: number; assigned: number; inProgress: number; overdue: number; rework: number
    amc: number; warranty: number; paid: number; otherTypes: number; ftf: number
  }
  /** % of total calls, except ftf (% of completed non-rework calls) */
  callPct: { completed: number | null; pending: number | null; cancelled: number | null; rework: number | null; overdue: number | null; amc: number | null; warranty: number | null; paid: number | null; ftf: number | null }
}

/** n as a % of base, 1 decimal; null when there is no base (never NaN / Infinity). */
export function pctOf(n: number, base: number): number | null {
  return base > 0 ? Math.round((n * 1000) / base) / 10 : null
}

export function mapServiceOverview(d: ServiceOverviewRpc): ServiceOverview {
  const c = d.calls
  const m = d.money
  const total = num(c.total)
  const completed = num(c.completed)
  const revenue = num(m.revenue)
  const netRevenue = num(m.net_revenue)
  const bills = num(m.bills)
  const spareCost = num(m.spare_cost)
  const subtotal = num(m.subtotal)
  const discount = num(m.discount)
  const grossProfit = round2(netRevenue - spareCost)
  const canSeeCosts = d.can_see_costs === true && d.operating_costs != null
  const operatingCosts = canSeeCosts ? num(d.operating_costs) : null
  const netProfit = operatingCosts == null ? null : round2(grossProfit - operatingCosts)
  const ftf = num(c.ftf_count)
  const calls = {
    total, completed, pending: num(c.pending), cancelled: num(c.cancelled), converted: num(c.converted), notYetDue: num(c.not_yet_due),
    open: num(c.open), assigned: num(c.assigned), inProgress: num(c.in_progress), overdue: num(c.overdue), rework: num(c.rework),
    amc: num(c.amc), warranty: num(c.warranty), paid: num(c.paid), otherTypes: num(c.other_types), ftf,
  }
  return {
    revenue,
    netRevenue,
    bills,
    avgCallValue: bills > 0 ? round2(revenue / bills) : null,
    grossProfit,
    grossMarginPct: pctOf(grossProfit, netRevenue),
    canSeeCosts,
    operatingCosts,
    netProfit,
    netMarginPct: netProfit == null ? null : pctOf(netProfit, netRevenue),
    avgCostPerCall: operatingCosts == null || completed === 0 ? null : round2((spareCost + operatingCosts) / completed),
    spareCost,
    spareCostPct: pctOf(spareCost, netRevenue),
    missingCostCount: num(m.missing_cost_count),
    discount,
    discountPct: pctOf(discount, subtotal),
    labour: num(m.labour),
    avgResolutionHours: numOrNull(c.avg_resolution_hours),
    resolvedWithinSlaPct: pctOf(num(c.resolved_within_sla), completed),
    slaHours: num(c.sla_hours) || 24,
    calls,
    callPct: {
      completed: pctOf(completed, total),
      pending: pctOf(calls.pending, total),
      cancelled: pctOf(calls.cancelled, total),
      rework: pctOf(calls.rework, total),
      overdue: pctOf(calls.overdue, total),
      amc: pctOf(calls.amc, total),
      warranty: pctOf(calls.warranty, total),
      paid: pctOf(calls.paid, total),
      ftf: pctOf(ftf, num(c.ftf_base)),
    },
  }
}
