import { supabase } from "@/lib/supabase"
import { fetchAllPages } from "@/lib/fetchAllPages"
import { istDayStartIso, istDayEndIso } from "@/lib/ist"
import { minutesBetween } from "@/lib/visit-duration"
import { getIstNow } from "@/lib/ist"
import {
  mapFeedback,
  mapKpiTiles,
  mapOpsResolution,
  mapPerformance,
  mergePerformanceEfficiency,
  mapPnl,
  mapSalaryByStaff,
  resolveExpenseCategoryName,
  mapSalesService,
  mapServiceOverview,
  mapTopCustomers,
  mapYearOverYear,
  type FeedbackRpc,
  type KpiTiles,
  type KpiTilesRpc,
  type OpsResolutionRpc,
  type PerformanceEfficiencyRpcRow,
  type PerformanceRpcRow,
  type PnlRpc,
  type SalaryByStaffRpcRow,
  type SalesServiceRpc,
  type ServiceOverview,
  type ServiceOverviewRpc,
  type TopCustomerRpcRow,
  type YearOverYearRpcRow,
} from "@/services/reportMappers"
import type { Enums } from "@/types/database"

export type DateRange = { from: string; to: string }

export function rangeToTimestamps(range: DateRange) {
  // `to` is a date input (yyyy-mm-dd); make it inclusive of the whole day.
  const fromIso = istDayStartIso(range.from)
  const toIso = istDayEndIso(range.to)
  return { fromIso, toIso }
}

/** Pure calendar arithmetic on "YYYY-MM-DD" strings (UTC math, so it never depends on the device timezone). */
export function addDaysIso(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}
/** Last day of the month of a "YYYY-MM-DD" / "YYYY-MM" string. */
function lastDayOfMonthIso(yyyyMm: string): string {
  const [y, m] = yyyyMm.split("-").map(Number)
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10)
}

export function defaultDateRange(days = 30): DateRange {
  const to = getIstNow().date
  return { from: addDaysIso(to, -days), to }
}

// ── F2 quick-select date presets ─────────────────────────────────────────
export const dateRangePresets = ["today", "thisMonth", "previousMonth", "thisYear", "allTime"] as const
export type DateRangePreset = (typeof dateRangePresets)[number]

/** Meeting spec F2 — "month / previous month / this year / all-time" presets
 * next to the existing manual from/to pickers. Same yyyy-mm-dd local-date
 * string shape as defaultDateRange() (what the <input type="date"> and
 * rangeToTimestamps() both expect). "All-time" has no real epoch to anchor
 * to, so it just uses a date well before this app could have any data. */
export function dateRangeForPreset(preset: DateRangePreset, today: string = getIstNow().date): DateRange {
  const [y, m] = today.split("-").map(Number)
  const pad = (n: number) => String(n).padStart(2, "0")
  if (preset === "today") return { from: today, to: today }
  if (preset === "thisMonth") return { from: `${y}-${pad(m)}-01`, to: today }
  if (preset === "previousMonth") {
    const py = m === 1 ? y - 1 : y
    const pm = m === 1 ? 12 : m - 1
    return { from: `${py}-${pad(pm)}-01`, to: lastDayOfMonthIso(`${py}-${pad(pm)}`) }
  }
  if (preset === "thisYear") return { from: `${y}-01-01`, to: today }
  return { from: "2000-01-01", to: today }
}

// ── Month/Year/Custom period filter ──────────────────────────────────────
// Owner request 2026-07-29: every dashboard/report screen was hardcoded to
// "this month"/"today"/"trailing N months" with no way to look at a past
// month or year. PeriodValue is the single value PeriodFilter.tsx produces
// and every screen consumes — mode-tagged (not just a resolved DateRange)
// because some callers (the dashboard's P&L trend chart) need to know
// *which* month/year was picked, not just its bounds, to decide how many
// bars to render. periodToRange() is the one place that collapses a
// PeriodValue down to the plain DateRange every report hook already takes —
// no query/RPC anywhere needs to change to support this.
export type PeriodMode = "day" | "week" | "month" | "year" | "range"
export type PeriodValue =
  | { mode: "day"; date: string } // sales-report-compare 2026-12-09: Sales & Service tab only
  | { mode: "week"; date: string } // any date in the week; the week is Monday–Sunday (owner 2026-12-09)
  | { mode: "month"; month: string } // "2026-07" — same shape <input type="month"> already produces (see hr/SalaryTab.tsx)
  | { mode: "year"; year: number }
  | { mode: "range"; range: DateRange }

/** Monday of the week that contains `date` ("YYYY-MM-DD"). */
export function weekStartIso(date: string): string {
  return addDaysIso(date, -((new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7))
}

export function periodToRange(value: PeriodValue): DateRange {
  if (value.mode === "range") return value.range
  if (value.mode === "day") return { from: value.date, to: value.date }
  if (value.mode === "week") {
    const from = weekStartIso(value.date)
    return { from, to: addDaysIso(from, 6) }
  }
  if (value.mode === "year") {
    return { from: `${value.year}-01-01`, to: `${value.year}-12-31` }
  }
  // "month": plain string arithmetic, so the result is the same in every device timezone.
  return { from: `${value.month}-01`, to: lastDayOfMonthIso(value.month) }
}

export function defaultPeriodValue(): PeriodValue {
  return { mode: "month", month: getIstNow().date.slice(0, 7) }
}

// ── sales-report-compare (2026-12-09): "Compare With" ────────────────────
export type CompareValue = { kind: "lastYear" } | { kind: "previous" } | { kind: "custom"; range: DateRange }

const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000)

/** Same calendar date `years` away; 29 Feb becomes 28 Feb in a non-leap year. */
function shiftYearsIso(date: string, years: number): string {
  const [y, m, d] = date.split("-").map(Number)
  const ny = y + years
  const last = Number(lastDayOfMonthIso(`${ny}-${String(m).padStart(2, "0")}`).slice(8, 10))
  return `${ny}-${String(m).padStart(2, "0")}-${String(Math.min(d, last)).padStart(2, "0")}`
}

/**
 * The period to compare against. Same period last year = every date a year back; previous period = the day / week /
 * calendar month / year before, or for Custom a range of the same length ending the day before. A period still running
 * (contains `today`) is compared to the same point, so 1–9 Dec is compared with 1–9 Dec / 1–9 Nov, never a full month.
 * Custom comparison: null until from <= to. Any comparison is cut at today.
 */
export function compareRange(period: PeriodValue, compare: CompareValue, today: string = getIstNow().date): DateRange | null {
  const cut = (r: DateRange): DateRange => (r.from <= today && r.to > today ? { from: r.from, to: today } : r)
  if (compare.kind === "custom") {
    const { from, to } = compare.range
    return from && to && from <= to ? cut(compare.range) : null
  }
  const cur = periodToRange(period)
  let base: DateRange
  if (compare.kind === "lastYear") base = { from: shiftYearsIso(cur.from, -1), to: shiftYearsIso(cur.to, -1) }
  else if (period.mode === "month") {
    const [y, m] = period.month.split("-").map(Number)
    const prev = m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`
    base = { from: `${prev}-01`, to: lastDayOfMonthIso(prev) }
  } else if (period.mode === "year") base = { from: `${period.year - 1}-01-01`, to: `${period.year - 1}-12-31` }
  else {
    const len = daysBetween(cur.from, cur.to) + 1
    base = { from: addDaysIso(cur.from, -len), to: addDaysIso(cur.from, -1) }
  }
  if (cur.from <= today && cur.to > today) {
    const toDate = addDaysIso(base.from, daysBetween(cur.from, today))
    if (toDate < base.to) base = { from: base.from, to: toDate }
  }
  return cut(base)
}

export type Change = { pct: number } | "new" | "same" | null

/** Change from `prev` to `cur`, whole %. null when either side is missing. */
export function percentChange(cur: number | null | undefined, prev: number | null | undefined): Change {
  if (cur == null || prev == null) return null
  if (cur === prev) return "same"
  if (prev === 0) return "new"
  return { pct: Math.round(((cur - prev) / Math.abs(prev)) * 100) }
}

/** "9 Dec 2025", "1–9 Dec 2025", "28 Nov – 9 Dec 2025", "28 Dec 2025 – 3 Jan 2026". */
export function rangeLabel(r: DateRange, locale = "en-IN"): string {
  const f = (d: string, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(locale, { timeZone: "UTC", ...o }).format(new Date(`${d}T00:00:00Z`))
  const full = { day: "numeric", month: "short", year: "numeric" } as const
  if (r.from === r.to) return f(r.from, full)
  const sameYear = r.from.slice(0, 4) === r.to.slice(0, 4)
  if (sameYear && r.from.slice(5, 7) === r.to.slice(5, 7)) return `${f(r.from, { day: "numeric" })}–${f(r.to, full)}`
  return `${f(r.from, sameYear ? { day: "numeric", month: "short" } : full)} – ${f(r.to, full)}`
}

// ── ADM-27 Sales & Service report ───────────────────────────────────────
// "No. of sales calls" reads the real `call_logs` table (added in
// 20260702170500_lunch_and_calls.sql, populated by every tap-to-call in the
// technician app — v2.2 §6.5 "calls are tracked and recorded").
/** Sales & Invoices tiles (batch-17 item 7): one entry per kind of invoice. Technician service invoices are `service`, never `spareCounter`. */
export type SalesKindStats = { count: number; total: number; gst: number; collected: number; avgTicket: number | null }
export type SalesByKind = Record<"product" | "spareCounter" | "service" | "amc" | "rental", SalesKindStats>

export type SalesServiceReport = {
  salesCallsCount: number
  invoiceTypeRatio: { type: Enums<"invoice_type">; count: number; total: number; percent: number }[]
  technicianServiceCounts: { technicianId: string; technicianName: string; count: number; revenue: number }[]
  avgValuePerServiceCall: number
  /** Revenue KPIs, kept separate per the 2026-09-24 Accounts change request
   * (item 3) rather than folded into one figure — Sales (product+spare
   * invoices), AMC (amc invoices), Rental (rent invoices), and Service
   * (service_visits.service_charge, which is NOT an invoice at all — there
   * is no invoice_type for it). `totalRevenue` is the honest sum of all
   * four; before this change it silently excluded serviceRevenue since it
   * only summed invoices.
   *
   * `create_service_invoice` always writes its invoice as type='spare' (the
   * schema has no separate invoice_type for a service call), and that
   * invoice's total already includes the service charge. So salesRevenue —
   * which used to sum every type='spare' invoice — double-counted every
   * service visit's charge (once here, once in serviceRevenue) until the
   * 2026-09-25 money-flow-audit item-1 fix below, which excludes
   * service-visit-originated invoices from the sales bucket via
   * service_tickets.invoice_id. */
  salesRevenue: number
  amcRevenue: number
  rentalRevenue: number
  serviceRevenue: number
  totalRevenue: number
  /** "Collected" mirrors of the five figures above — sum of invoices.amount_paid
   * (money-flow-audit item 1: invoiced totals hide how much is actually
   * collected vs. still due/partial). serviceCollected is prorated per visit
   * by its invoice's amount_paid/total ratio, since a service invoice can
   * bundle the service charge together with chargeable spares under one
   * amount_paid figure — there's no itemized "this rupee paid off the
   * service charge" breakdown to read instead. */
  salesCollected: number
  amcCollected: number
  rentalCollected: number
  serviceCollected: number
  totalCollected: number
  /** Revenue-by-type table (Phase 1 / Part G-lite). `count` = invoices (sales,
   * AMC, rental) or visits (service); `qty` = units sold from invoice_items
   * for sales, equal to `count` for the other three (no unit concept);
   * `avgValue` = revenue ÷ count; `percent` = share of totalRevenue.
   * Expense-per-type is intentionally absent — expenses carry a category, not
   * a revenue type, so that needs a mapping decision (later phase). */
  revenueByType: {
    type: "sales" | "service" | "amc" | "rental"
    revenue: number
    collected: number
    count: number
    qty: number
    avgValue: number
    percent: number
  }[]
  /** "Of which GST": the GST included in totalRevenue (the tiles are GST-inclusive). */
  totalGst: number
  /** Service visits in the period, shown next to (not instead of) the service-invoice count. */
  serviceVisitCount: number
  /** null until report_sales_service has the by_kind key (migration 20261019100000). */
  byKind: SalesByKind | null
}

/** The browser-side implementation predates totalGst / serviceVisitCount / byKind. */
export type LegacySalesServiceReport = Omit<SalesServiceReport, "totalGst" | "serviceVisitCount" | "byKind">

/** @deprecated browser-side aggregation (silently capped at 1000 rows). Kept only for the parity test; remove in a later cleanup. */
export async function getSalesServiceReportLegacy(orgId: string, range: DateRange): Promise<LegacySalesServiceReport> {
  const { fromIso, toIso } = rangeToTimestamps(range)

  const [callsRes, invoicesRes, visitsRes] = await Promise.all([
    supabase
      .from("call_logs")
      .select("id", { count: "exact", head: true })
      .eq("org_id", orgId)
      .gte("called_at", fromIso)
      .lte("called_at", toIso),
    supabase
      .from("invoices")
      .select("id, type, total, amount_paid, created_at, invoice_items(qty)")
      .eq("org_id", orgId)
      .gte("created_at", fromIso)
      .lte("created_at", toIso),
    supabase
      .from("service_visits")
      .select("id, ticket_id, technician_id, service_charge, timer_start, technicians(id, profiles(full_name))")
      .eq("org_id", orgId)
      .gte("timer_start", fromIso)
      .lte("timer_start", toIso),
  ])
  if (callsRes.error) throw callsRes.error
  if (invoicesRes.error) throw invoicesRes.error
  if (visitsRes.error) throw visitsRes.error

  const invoices = invoicesRes.data ?? []

  const ratioMap = new Map<Enums<"invoice_type">, { count: number; total: number }>()
  for (const inv of invoices) {
    const existing = ratioMap.get(inv.type) ?? { count: 0, total: 0 }
    existing.count += 1
    existing.total += inv.total ?? 0
    ratioMap.set(inv.type, existing)
  }
  // "Shown as ratios" gap fix — this used to return only raw counts/totals
  // despite the field being named *Ratio; add the actual percentage share of
  // invoice count each type represents, so the UI can show real ratios.
  const invoiceCountTotal = invoices.length
  const invoiceTypeRatio = [...ratioMap.entries()].map(([type, v]) => ({
    type,
    ...v,
    percent: invoiceCountTotal > 0 ? Math.round((v.count / invoiceCountTotal) * 100) : 0,
  }))

  type VisitRow = {
    id: string
    ticket_id: string
    technician_id: string
    service_charge: number | null
    technicians: { id: string; profiles: { full_name: string } | null } | null
  }
  const visits = (visitsRes.data ?? []) as unknown as VisitRow[]
  const techMap = new Map<string, { technicianName: string; count: number; revenue: number }>()
  for (const v of visits) {
    const name = v.technicians?.profiles?.full_name ?? "—"
    const existing = techMap.get(v.technician_id) ?? { technicianName: name, count: 0, revenue: 0 }
    existing.count += 1
    existing.revenue += v.service_charge ?? 0
    techMap.set(v.technician_id, existing)
  }
  const technicianServiceCounts = [...techMap.entries()].map(([technicianId, v]) => ({ technicianId, ...v }))

  const avgValuePerServiceCall = visits.length
    ? Math.round((visits.reduce((sum, v) => sum + (v.service_charge ?? 0), 0) / visits.length) * 100) / 100
    : 0

  // Which invoices belong to a service visit (type='spare' always, per
  // create_service_invoice) — looked up via service_tickets.invoice_id so
  // they can be excluded from the sales bucket below instead of
  // double-counted, and so their amount_paid/total can be read for
  // serviceCollected's proration.
  const visitTicketIds = [...new Set(visits.map((v) => v.ticket_id))]
  const ticketInvoiceMap = new Map<string, string>()
  if (visitTicketIds.length) {
    const { data: ticketRows, error: ticketErr } = await supabase
      .from("service_tickets")
      .select("id, invoice_id")
      .eq("org_id", orgId)
      .in("id", visitTicketIds)
    if (ticketErr) throw ticketErr
    for (const t of ticketRows ?? []) {
      if (t.invoice_id) ticketInvoiceMap.set(t.id, t.invoice_id)
    }
  }
  const serviceInvoiceIds = new Set(ticketInvoiceMap.values())
  const invoiceById = new Map(invoices.map((inv) => [inv.id, inv]))

  let salesRevenue = 0
  let salesCollected = 0
  for (const inv of invoices) {
    if (inv.type === "product" || (inv.type === "spare" && !serviceInvoiceIds.has(inv.id))) {
      salesRevenue += inv.total ?? 0
      salesCollected += inv.amount_paid ?? 0
    }
  }
  const amcRevenue = ratioMap.get("amc")?.total ?? 0
  const amcCollected = invoices.filter((i) => i.type === "amc").reduce((sum, i) => sum + (i.amount_paid ?? 0), 0)
  const rentalRevenue = ratioMap.get("rent")?.total ?? 0
  const rentalCollected = invoices.filter((i) => i.type === "rent").reduce((sum, i) => sum + (i.amount_paid ?? 0), 0)

  let serviceRevenue = 0
  let serviceCollected = 0
  for (const v of visits) {
    const charge = v.service_charge ?? 0
    serviceRevenue += charge
    const invoiceId = ticketInvoiceMap.get(v.ticket_id)
    const inv = invoiceId ? invoiceById.get(invoiceId) : undefined
    // Some service-visit invoices may fall outside this range's created_at
    // window even though the visit's timer_start is inside it (rare — same
    // transaction sets both — but not guaranteed if a shift crosses
    // midnight right at a range boundary). Treat those as fully collected
    // rather than silently dropping them, same as an invoice with total<=0.
    // KNOWN DIFFERENCE vs getPnlReport's revenueCollectedWithGst: a visit with
    // no linked invoice is counted as fully collected here, but the P&L only
    // sums real invoices.amount_paid, so such a visit contributes nothing
    // there. The two "Collected" figures diverge by exactly that amount
    // (documented 2026-10-06; not fixed — see Phase 1 review).
    serviceCollected += !inv || inv.total <= 0 ? charge : charge * ((inv.amount_paid ?? 0) / inv.total)
  }

  // Honest total — previously only summed invoices, silently excluding
  // serviceRevenue (service_visits.service_charge has no invoice_type at
  // all, see the type doc comment above).
  const totalRevenue = salesRevenue + amcRevenue + rentalRevenue + serviceRevenue
  const totalCollected = salesCollected + amcCollected + rentalCollected + serviceCollected

  let salesCount = 0
  let salesQty = 0
  for (const inv of invoices) {
    if (inv.type === "product" || (inv.type === "spare" && !serviceInvoiceIds.has(inv.id))) {
      salesCount += 1
      salesQty += ((inv as unknown as { invoice_items: { qty: number }[] | null }).invoice_items ?? []).reduce((s, i) => s + (i.qty ?? 0), 0)
    }
  }
  const amcCount = ratioMap.get("amc")?.count ?? 0
  const rentalCount = ratioMap.get("rent")?.count ?? 0
  const typeRow = (type: "sales" | "service" | "amc" | "rental", revenue: number, collected: number, count: number, qty: number) => ({
    type,
    revenue,
    collected,
    count,
    qty,
    avgValue: count > 0 ? Math.round((revenue / count) * 100) / 100 : 0,
    percent: totalRevenue > 0 ? Math.round((revenue / totalRevenue) * 1000) / 10 : 0,
  })
  const revenueByType = [
    typeRow("sales", salesRevenue, salesCollected, salesCount, salesQty),
    typeRow("service", serviceRevenue, serviceCollected, visits.length, visits.length),
    typeRow("amc", amcRevenue, amcCollected, amcCount, amcCount),
    typeRow("rental", rentalRevenue, rentalCollected, rentalCount, rentalCount),
  ]

  return {
    salesCallsCount: callsRes.count ?? 0,
    invoiceTypeRatio,
    technicianServiceCounts,
    avgValuePerServiceCall,
    salesRevenue,
    amcRevenue,
    rentalRevenue,
    serviceRevenue,
    totalRevenue,
    salesCollected,
    amcCollected,
    rentalCollected,
    serviceCollected,
    totalCollected,
    revenueByType,
  }
}

// ── ADM-28 P&L and Expenses ──────────────────────────────────────────────
export type PnlReport = {
  revenueWithGst: number
  revenueWithoutGst: number
  gstCollected: number
  expensesByCategory: { category: Enums<"expense_category">; amount: number }[]
  totalExpenses: number
  netProfitWithGst: number
  netProfitWithoutGst: number
  /** money-flow-audit item 1 — revenueWithGst/WithoutGst above are invoiced
   * totals regardless of payment_status; these are the "actually collected"
   * counterparts (sum of invoices.amount_paid, GST portion prorated by each
   * invoice's own gst/total ratio) and the cash-basis profit built from
   * them. netProfitCollected is the more accurate real cash position —
   * netProfitWithGst/WithoutGst above still count invoiced-but-unpaid
   * revenue as profit. */
  revenueCollectedWithGst: number
  revenueCollectedWithoutGst: number
  netProfitCollectedWithGst: number
  netProfitCollectedWithoutGst: number
  /** Cost/margin tracking (stage 1) — real profit matched to what was
   *  actually sold/consumed, distinct from the cash-basis costOfGoods above
   *  (which just reads the 'purchase' expense category). Sourced from
   *  invoice_items.cost (covers product/spare sales AND spares consumed on
   *  a service visit, chargeable or free — see create_service_invoice) and
   *  gift_logs.cost (gifts given away: pure cost, no revenue). Both are
   *  snapshots taken at the moment of sale/consumption/handover, so this
   *  never drifts when an item's cost_price changes later. Lines with no
   *  cost_price set yet are excluded from `profit` and counted in
   *  `missingCostCount` — never treated as zero cost. */
  itemProfit: {
    revenue: number
    cost: number
    giftsCost: number
    profit: number
    missingCostCount: number
  }
}

/** @deprecated browser-side aggregation (silently capped at 1000 rows). Kept only for the parity test; remove in a later cleanup. */
export async function getPnlReportLegacy(orgId: string, range: DateRange): Promise<PnlReport> {
  const { fromIso, toIso } = rangeToTimestamps(range)

  const [invoicesRes, expensesRes, invoiceItemsRes, giftLogsRes] = await Promise.all([
    supabase
      .from("invoices")
      .select("total, subtotal, discount, gst, amount_paid, created_at")
      .eq("org_id", orgId)
      .gte("created_at", fromIso)
      .lte("created_at", toIso),
    supabase
      .from("expenses")
      .select("category, amount, date")
      .eq("org_id", orgId)
      .gte("date", range.from)
      .lte("date", range.to)
      // Incentive audit, Finding H-03 follow-up (2026-10-29) — must match
      // report_pnl()'s own `voided_at is null` filter exactly, or this
      // deprecated-but-still-exercised-by-the-parity-test twin would diverge
      // from the RPC the moment any expense is ever voided.
      .is("voided_at", null),
    supabase
      .from("invoice_items")
      .select("qty, price, discount, cost")
      .eq("org_id", orgId)
      .gte("created_at", fromIso)
      .lte("created_at", toIso),
    supabase
      .from("gift_logs")
      .select("cost")
      .eq("org_id", orgId)
      .gte("created_at", fromIso)
      .lte("created_at", toIso),
  ])
  if (invoicesRes.error) throw invoicesRes.error
  // expenses is master-only under RLS (expenses_select_master) — a non-master
  // caller gets an empty result set here, not an error; the P&L tab handles
  // that by showing zeros rather than crashing (RLS denies rows silently).
  if (expensesRes.error) throw expensesRes.error
  if (invoiceItemsRes.error) throw invoiceItemsRes.error
  if (giftLogsRes.error) throw giftLogsRes.error

  const invoices = invoicesRes.data ?? []
  const revenueWithGst = invoices.reduce((sum, i) => sum + (i.total ?? 0), 0)
  const gstCollected = invoices.reduce((sum, i) => sum + (i.gst ?? 0), 0)
  const revenueWithoutGst = revenueWithGst - gstCollected

  // Collected (cash-basis) counterparts — amount_paid summed directly, GST
  // portion of it prorated per invoice by that invoice's own gst/total
  // ratio (an invoice with total<=0 has nothing to prorate).
  // KNOWN DIFFERENCE vs getSalesServiceReport's totalCollected: this sums only
  // real invoices.amount_paid, whereas that report treats a service visit with
  // no linked invoice as fully collected. Same period can therefore show a
  // higher "Collected" there (documented 2026-10-06; not fixed).
  const revenueCollectedWithGst = invoices.reduce((sum, i) => sum + (i.amount_paid ?? 0), 0)
  const gstCollectedOfPayments = invoices.reduce(
    (sum, i) => sum + (i.total > 0 ? (i.amount_paid ?? 0) * ((i.gst ?? 0) / i.total) : 0),
    0
  )
  const revenueCollectedWithoutGst = revenueCollectedWithGst - gstCollectedOfPayments

  const expenseMap = new Map<Enums<"expense_category">, number>()
  for (const e of expensesRes.data ?? []) {
    expenseMap.set(e.category, (expenseMap.get(e.category) ?? 0) + (e.amount ?? 0))
  }
  const expensesByCategory = [...expenseMap.entries()].map(([category, amount]) => ({ category, amount }))
  const totalExpenses = expensesByCategory.reduce((sum, e) => sum + e.amount, 0)

  const items = invoiceItemsRes.data ?? []
  const itemsWithCost = items.filter((i) => i.cost != null)
  const itemRevenue = itemsWithCost.reduce((sum, i) => sum + (i.qty * i.price - i.discount), 0)
  const itemCost = itemsWithCost.reduce((sum, i) => sum + i.qty * (i.cost ?? 0), 0)

  const gifts = giftLogsRes.data ?? []
  const giftsCost = gifts.filter((g) => g.cost != null).reduce((sum, g) => sum + (g.cost ?? 0), 0)

  const missingCostCount = items.length - itemsWithCost.length + gifts.filter((g) => g.cost == null).length

  return {
    revenueWithGst,
    revenueWithoutGst,
    gstCollected,
    expensesByCategory,
    totalExpenses,
    netProfitWithGst: revenueWithGst - totalExpenses,
    netProfitWithoutGst: revenueWithoutGst - totalExpenses,
    revenueCollectedWithGst,
    revenueCollectedWithoutGst,
    netProfitCollectedWithGst: revenueCollectedWithGst - totalExpenses,
    netProfitCollectedWithoutGst: revenueCollectedWithoutGst - totalExpenses,
    itemProfit: {
      revenue: itemRevenue,
      cost: itemCost,
      giftsCost,
      profit: itemRevenue - itemCost - giftsCost,
      missingCostCount,
    },
  }
}

// ── ADM-29 Performance scoreboard ────────────────────────────────────────
// Operation-admin KPI = % of tickets resolved within 24h of creation (the
// literal "24h-resolution KPI" named in BuildSpec Phase 10). Sales-admin KPI
// = lead conversion rate (won / total leads owned) rather than the
// lead_activities call-ratio proxy — conversion rate is the metric that
// actually exists cleanly per-person (leads.owner_id references a
// technician, but the same owner_id pattern also carries sales attribution
// in this schema's Automation module); documented as a judgment call in the
// final report since v2.2's "calls-ratio 40%/50%" figure was never anchored
// to a concrete table.
export type PerformanceRow = {
  id: string
  name: string
  role: "technician" | "sales_admin" | "operation_admin"
  jobsDone: number
  onTimePercent: number | null
  revenue: number
  avgRating: number | null
  reviewCount: number
  conversionPercent: number | null
  /** Average `timer_end - timer_start` (minutes) across this tech's visits in
   *  range that have both timestamps set. Null if none qualify. */
  avgCompletionMinutes: number | null
  /** jobsDone ÷ total on-duty hours in range (sum of each attendance day's
   *  `check_out_at - check_in_at`, days missing either timestamp skipped).
   *  Null if there's no on-duty time to divide by. */
  productivityJobsPerHour: number | null
  /** Units logged in installations_logged in range (sum of qty). */
  installations: number
  /**
   * P5 (20261108110000) — INFORMATIONAL ONLY: sum(standard minutes) ÷ sum(actual minutes) × 100, over visits
   * whose standard could be resolved (complaint_types.standard_minutes, else the ticket type's
   * settings.default_duration_* default). Null when no visit in range had a resolvable standard. Not read by
   * compute_incentives or any review/flag logic — see report_performance_efficiency's own migration comment.
   */
  efficiencyPercent: number | null
  /** How many of this technician's visits in range contributed to efficiencyPercent. */
  efficiencySampleCount: number
}

/** @deprecated browser-side aggregation (silently capped at 1000 rows). Kept only for the parity test; remove in a later cleanup. */
export async function getPerformanceReportLegacy(orgId: string, range: DateRange): Promise<PerformanceRow[]> {
  const { fromIso, toIso } = rangeToTimestamps(range)

  const [visitsRes, ratingsRes, leadsRes, attendanceRes, installsRes] = await Promise.all([
    supabase
      .from("service_visits")
      .select("id, technician_id, service_charge, timer_start, timer_end, needs_revisit, technicians(id, profiles(full_name))")
      .eq("org_id", orgId)
      .gte("timer_start", fromIso)
      .lte("timer_start", toIso),
    supabase
      .from("ratings")
      .select("stars, service_visits!inner(technician_id, org_id, timer_start)")
      .eq("service_visits.org_id", orgId)
      .gte("service_visits.timer_start", fromIso)
      .lte("service_visits.timer_start", toIso),
    supabase
      .from("leads")
      .select("id, owner_id, status, created_at")
      .eq("org_id", orgId)
      .gte("created_at", fromIso)
      .lte("created_at", toIso),
    // Productivity denominator (on-duty hours) — `check_out_at` is a new
    // column landing on `attendance` alongside the check-out flow; queried
    // directly like other recently-added columns elsewhere in this codebase.
    supabase
      .from("attendance")
      .select("technician_id, date, check_in_at, check_out_at")
      .eq("org_id", orgId)
      .gte("date", range.from)
      .lte("date", range.to),
    supabase
      .from("installations_logged")
      .select("technician_id, qty")
      .eq("org_id", orgId)
      .gte("created_at", fromIso)
      .lte("created_at", toIso),
  ])
  if (installsRes.error) throw installsRes.error
  if (visitsRes.error) throw visitsRes.error
  if (ratingsRes.error) throw ratingsRes.error
  if (leadsRes.error) throw leadsRes.error
  if (attendanceRes.error) throw attendanceRes.error

  type VisitRow = {
    id: string
    technician_id: string
    service_charge: number | null
    timer_start: string | null
    timer_end: string | null
    needs_revisit: boolean
    technicians: { id: string; profiles: { full_name: string } | null } | null
  }
  const visits = (visitsRes.data ?? []) as unknown as VisitRow[]

  const byTech = new Map<string, PerformanceRow>()
  for (const v of visits) {
    const name = v.technicians?.profiles?.full_name ?? "—"
    const row = byTech.get(v.technician_id) ?? {
      id: v.technician_id,
      name,
      role: "technician" as const,
      jobsDone: 0,
      onTimePercent: null,
      revenue: 0,
      avgRating: null,
      reviewCount: 0,
      conversionPercent: null,
      avgCompletionMinutes: null,
      productivityJobsPerHour: null,
      installations: 0,
      efficiencyPercent: null,
      efficiencySampleCount: 0,
    }
    row.jobsDone += 1
    row.revenue += v.service_charge ?? 0
    byTech.set(v.technician_id, row)
  }

  // On-time % proxy: a visit with no `needs_revisit` flag counts as on-time
  // — this schema has no per-visit SLA/appointment-time comparison stored
  // on service_visits itself (only on the ticket), so "didn't need a
  // revisit" is the closest available signal of a clean first-time fix.
  const onTimeCounts = new Map<string, { onTime: number; total: number }>()
  for (const v of visits) {
    const c = onTimeCounts.get(v.technician_id) ?? { onTime: 0, total: 0 }
    c.total += 1
    if (!v.needs_revisit) c.onTime += 1
    onTimeCounts.set(v.technician_id, c)
  }
  for (const [techId, c] of onTimeCounts) {
    const row = byTech.get(techId)
    if (row) row.onTimePercent = c.total ? Math.round((c.onTime / c.total) * 1000) / 10 : null
  }

  type RatingRow = { stars: number; service_visits: { technician_id: string } | null }
  const ratings = (ratingsRes.data ?? []) as unknown as RatingRow[]
  const ratingAgg = new Map<string, { sum: number; count: number }>()
  for (const r of ratings) {
    const techId = r.service_visits?.technician_id
    if (!techId) continue
    const a = ratingAgg.get(techId) ?? { sum: 0, count: 0 }
    a.sum += r.stars
    a.count += 1
    ratingAgg.set(techId, a)
  }
  for (const [techId, a] of ratingAgg) {
    const row = byTech.get(techId)
    if (row) {
      row.avgRating = a.count ? Math.round((a.sum / a.count) * 10) / 10 : null
      row.reviewCount = a.count
    }
  }

  // Sales/lead-owner conversion rate — owner_id on `leads` references a
  // technician per the schema, but is also how field-originated sales
  // leads are attributed; folded into the same leaderboard as a
  // "conversion %" column per owner.
  type LeadRow = { id: string; owner_id: string | null; status: Enums<"lead_status"> }
  const leads = (leadsRes.data ?? []) as unknown as LeadRow[]
  const leadAgg = new Map<string, { won: number; total: number }>()
  for (const l of leads) {
    if (!l.owner_id) continue
    const a = leadAgg.get(l.owner_id) ?? { won: 0, total: 0 }
    a.total += 1
    if (l.status === "won") a.won += 1
    leadAgg.set(l.owner_id, a)
  }
  for (const [ownerId, a] of leadAgg) {
    const existing = byTech.get(ownerId)
    if (existing) {
      existing.conversionPercent = a.total ? Math.round((a.won / a.total) * 1000) / 10 : null
    } else {
      byTech.set(ownerId, {
        id: ownerId,
        name: "—",
        role: "technician",
        jobsDone: 0,
        onTimePercent: null,
        revenue: 0,
        avgRating: null,
        reviewCount: 0,
        conversionPercent: a.total ? Math.round((a.won / a.total) * 1000) / 10 : null,
        avgCompletionMinutes: null,
        productivityJobsPerHour: null,
        installations: 0,
        efficiencyPercent: null,
        efficiencySampleCount: 0,
      })
    }
  }

  // Avg completion time — mean of per-visit `timer_end - timer_start` minutes
  // among this tech's visits in range that have both timestamps set.
  const completionAgg = new Map<string, { sum: number; count: number }>()
  for (const v of visits) {
    const minutes = minutesBetween(v.timer_start, v.timer_end)
    if (minutes == null) continue
    const a = completionAgg.get(v.technician_id) ?? { sum: 0, count: 0 }
    a.sum += minutes
    a.count += 1
    completionAgg.set(v.technician_id, a)
  }
  for (const [techId, a] of completionAgg) {
    const row = byTech.get(techId)
    if (row) row.avgCompletionMinutes = a.count ? Math.round(a.sum / a.count) : null
  }

  // Productivity — jobsDone ÷ total on-duty hours in range. On-duty hours are
  // summed per attendance day where both check_in_at and check_out_at are
  // present; a day missing either (not checked out yet, or a historical row
  // predating the check-out flow) contributes nothing rather than NaN.
  type AttendanceRow = { technician_id: string; date: string; check_in_at: string | null; check_out_at: string | null }
  const attendance = (attendanceRes.data ?? []) as unknown as AttendanceRow[]
  const dutyHours = new Map<string, number>()
  for (const a of attendance) {
    if (!a.check_in_at || !a.check_out_at) continue
    const hours = (new Date(a.check_out_at).getTime() - new Date(a.check_in_at).getTime()) / 3_600_000
    if (!Number.isFinite(hours) || hours <= 0) continue
    dutyHours.set(a.technician_id, (dutyHours.get(a.technician_id) ?? 0) + hours)
  }
  for (const [techId, hours] of dutyHours) {
    const row = byTech.get(techId)
    if (row) row.productivityJobsPerHour = hours > 0 ? Math.round((row.jobsDone / hours) * 100) / 100 : null
  }

  for (const i of installsRes.data ?? []) {
    const row = byTech.get(i.technician_id)
    if (row) row.installations += i.qty ?? 0
  }

  return [...byTech.values()].sort((a, b) => b.revenue - a.revenue)
}

/** Operation-admin KPI: % of tickets in range resolved (completed) within 24h of creation. */
/** @deprecated browser-side aggregation (silently capped at 1000 rows). Kept only for the parity test; remove in a later cleanup. */
export async function getOpsResolutionKpiLegacy(orgId: string, range: DateRange): Promise<{ resolvedWithin24h: number; totalCompleted: number; percent: number | null }> {
  const { fromIso, toIso } = rangeToTimestamps(range)
  const { data, error } = await supabase
    .from("service_tickets")
    .select("id, status, created_at, updated_at")
    .eq("org_id", orgId)
    .eq("status", "completed")
    .gte("created_at", fromIso)
    .lte("created_at", toIso)
  if (error) throw error

  const rows = data ?? []
  const within24h = rows.filter((r) => {
    const created = new Date(r.created_at).getTime()
    const updated = new Date(r.updated_at).getTime()
    return updated - created <= 24 * 3_600_000
  }).length

  return {
    resolvedWithin24h: within24h,
    totalCompleted: rows.length,
    percent: rows.length ? Math.round((within24h / rows.length) * 1000) / 10 : null,
  }
}

// ── ADM-36 NPS / Feedback report ─────────────────────────────────────────
// The low-rating "reason" is NOT a column on `ratings` — see
// supabase/migrations/20260702120000_technician_phase7_functions.sql's
// submit_rating(): below settings.review_link_min_stars it inserts a
// `notifications` row (role='operation_admin', type='low_rating') whose
// `body` is a formatted "A %s-star rating was recorded. Reason: %s" string
// and whose `ref_id` points at the rating id. This report joins ratings to
// that notification (by ref_id) to recover the reason text.
export type FeedbackReport = {
  starsDistribution: { stars: number; count: number }[]
  averageRating: number | null
  trend: { date: string; averageRating: number }[]
  lowRatingEntries: { ratingId: string; stars: number; review: string | null; reason: string | null; createdAt: string; customerName: string | null; technicianName: string | null }[]
}

/** @deprecated browser-side aggregation (silently capped at 1000 rows). Kept only for the parity test; remove in a later cleanup. */
export async function getFeedbackReportLegacy(orgId: string, range: DateRange): Promise<FeedbackReport> {
  const { fromIso, toIso } = rangeToTimestamps(range)

  const { data: ratingsData, error: ratingsError } = await supabase
    .from("ratings")
    .select(
      "id, stars, review, created_at, visit_id, service_visits!inner(org_id, timer_start, technician_id, technicians(profiles(full_name)), service_tickets(customer_id, customers(name)))"
    )
    .eq("service_visits.org_id", orgId)
    .gte("created_at", fromIso)
    .lte("created_at", toIso)
    .order("created_at", { ascending: true })
  if (ratingsError) throw ratingsError

  type RatingJoinRow = {
    id: string
    stars: number
    review: string | null
    created_at: string
    service_visits: {
      technicians: { profiles: { full_name: string } | null } | null
      service_tickets: { customers: { name: string } | null } | null
    } | null
  }
  const ratings = (ratingsData ?? []) as unknown as RatingJoinRow[]

  const distMap = new Map<number, number>()
  for (const r of ratings) {
    const bucket = Math.round(r.stars)
    distMap.set(bucket, (distMap.get(bucket) ?? 0) + 1)
  }
  const starsDistribution = [1, 2, 3, 4, 5].map((stars) => ({ stars, count: distMap.get(stars) ?? 0 }))

  const averageRating = ratings.length ? Math.round((ratings.reduce((s, r) => s + r.stars, 0) / ratings.length) * 100) / 100 : null

  // Trend: average rating per day.
  const byDay = new Map<string, { sum: number; count: number }>()
  for (const r of ratings) {
    const day = r.created_at.slice(0, 10)
    const a = byDay.get(day) ?? { sum: 0, count: 0 }
    a.sum += r.stars
    a.count += 1
    byDay.set(day, a)
  }
  const trend = [...byDay.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, a]) => ({ date, averageRating: Math.round((a.sum / a.count) * 100) / 100 }))

  const lowRatings = ratings.filter((r) => r.stars < 4.5)
  let reasonByRatingId = new Map<string, string>()
  if (lowRatings.length) {
    const ids = lowRatings.map((r) => r.id)
    const { data: notifData, error: notifError } = await supabase
      .from("notifications")
      .select("ref_id, body")
      .eq("org_id", orgId)
      .eq("type", "low_rating")
      .in("ref_id", ids)
    if (notifError) throw notifError
    reasonByRatingId = new Map((notifData ?? []).map((n) => [n.ref_id as string, n.body ?? ""]))
  }

  const lowRatingEntries = lowRatings.map((r) => {
    const rawBody = reasonByRatingId.get(r.id) ?? null
    // Extract just the "Reason: ..." tail of the formatted notification body.
    const reasonMatch = rawBody?.match(/Reason:\s*(.*)$/)
    return {
      ratingId: r.id,
      stars: r.stars,
      review: r.review,
      reason: reasonMatch ? reasonMatch[1] : rawBody,
      createdAt: r.created_at,
      customerName: r.service_visits?.service_tickets?.customers?.name ?? null,
      technicianName: r.service_visits?.technicians?.profiles?.full_name ?? null,
    }
  })

  return { starsDistribution, averageRating, trend, lowRatingEntries }
}

// ── SQL-backed report functions ──────────────────────────────────────────
// The heavy aggregations run in Postgres (migrations 20261009100000 / 110000 / 120000): the browser
// versions above were silently truncated at the PostgREST 1000-row cap. The organisation comes from the
// session of the caller inside each function, so `orgId` stays in these signatures only for the callers
// and React Query keys that already pass it. Plain dates in; the IST half-open window is built in SQL.
const rpcArgs = (range: DateRange) => ({ p_from: range.from, p_to: range.to })

async function callReport<T>(fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await (supabase.rpc as unknown as (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string } | null }>)(fn, args)
  if (error) throw error
  return data as T
}

export async function getSalesServiceReport(_orgId: string, range: DateRange): Promise<SalesServiceReport> {
  return mapSalesService(await callReport<SalesServiceRpc>("report_sales_service", rpcArgs(range)))
}

export async function getServiceOverviewReport(_orgId: string, range: DateRange): Promise<ServiceOverview> {
  return mapServiceOverview(await callReport<ServiceOverviewRpc>("report_service_overview", rpcArgs(range)))
}

/** KPI tiles (Step 2). One call, one snapshot; groups the caller's role may not see come back null. No org argument by design. */
export async function getKpiTiles(range: DateRange): Promise<KpiTiles> {
  return mapKpiTiles(await callReport<KpiTilesRpc>("report_kpi_tiles", rpcArgs(range)))
}

export async function getPnlReport(_orgId: string, range: DateRange): Promise<PnlReport> {
  return mapPnl(await callReport<PnlRpc>("report_pnl", rpcArgs(range)))
}

export async function getPerformanceReport(_orgId: string, range: DateRange): Promise<PerformanceRow[]> {
  const [perf, efficiency] = await Promise.all([
    callReport<PerformanceRpcRow[]>("report_performance", rpcArgs(range)),
    callReport<PerformanceEfficiencyRpcRow[]>("report_performance_efficiency", rpcArgs(range)),
  ])
  return mergePerformanceEfficiency(mapPerformance(perf), efficiency)
}

/** Operation-admin KPI: % of tickets in range resolved (completed) within the resolution SLA window (configurable, settings.ops_resolution_sla_hours — slaHours carries the actual figure). */
export async function getOpsResolutionKpi(_orgId: string, range: DateRange): Promise<{ resolvedWithin24h: number; totalCompleted: number; percent: number | null; slaHours: number }> {
  return mapOpsResolution(await callReport<OpsResolutionRpc>("report_ops_resolution", rpcArgs(range)))
}

// ── reports.parity.test.ts helpers ───────────────────────────────────────
// Extracted so the skip decision (does this org's SLA still match what the deprecated legacy aggregation
// hardcodes?) can be unit-tested with the settings fetch mocked, without needing a live org.

/** Mirrors report_ops_resolution's own defaulting exactly: a missing settings row (maybeSingle returns null) and a
 * null column value both collapse to 24, same as the RPC's `coalesce(s.ops_resolution_sla_hours, 24)` / second
 * `coalesce(v_sla_hours, 24)` for a missing row. */
export async function getOpsResolutionParitySlaHours(orgId: string): Promise<number> {
  const { data, error } = await supabase.from("settings").select("ops_resolution_sla_hours").eq("org_id", orgId).maybeSingle()
  if (error) throw error
  return data?.ops_resolution_sla_hours ?? 24
}

/** null when the parity comparison should run (SLA is still the legacy-assumed 24); otherwise the skip reason, with the actual value in it. */
export function opsResolutionParitySkipReason(slaHours: number): string | null {
  return slaHours === 24 ? null : `org's ops_resolution_sla_hours is ${slaHours}, not the legacy-assumed 24 — see comment above`
}

export async function getFeedbackReport(_orgId: string, range: DateRange): Promise<FeedbackReport> {
  return mapFeedback(await callReport<FeedbackRpc>("report_feedback", rpcArgs(range)))
}

export async function getSalarySpendByStaff(_orgId: string, range: DateRange): Promise<StaffSalaryTotal[]> {
  return mapSalaryByStaff(await callReport<SalaryByStaffRpcRow[]>("report_expenses_salary_by_staff", rpcArgs(range)))
}

export async function getExpensesYearOverYear(_orgId: string, yearsBack = 3): Promise<YearTotals[]> {
  return mapYearOverYear(await callReport<YearOverYearRpcRow[]>("report_expenses_year_over_year", { p_years_back: yearsBack }))
}

export async function getTopCustomersBySales(_orgId: string, range: DateRange, limit: number): Promise<TopCustomerRow[]> {
  return mapTopCustomers(await callReport<TopCustomerRpcRow[]>("report_top_customers", { ...rpcArgs(range), p_limit: limit }))
}

// ── Log Expense (ADM-28 gap fix; extended 2026-09-24 for the Accounts /
// money-out expense-tracking change request — see
// 20260924120000_expense_tracking_change_request.sql) ────────────────────
// The only pre-existing write path into `expenses` was create_bill_entry(),
// which always hardcodes category='purchase' (20260702170400_bill_entry_fix
// .sql). This is the missing UI/service entry point for the other
// categories, now including 'rent'/'electricity' and the optional
// note/recurring-task-link/logged-by columns added in the change request
// above. RLS (expenses_write_ops, 20260701091300_rls.sql) already lets ops
// staff (master/operation_admin) insert — no policy change needed. `note`
// and `recurringTaskId` are both optional: an unplanned expense (emergency
// repair, surprise purchase) is logged exactly the same way as a routine
// one, with no task link required.
export type CreateExpenseInput = {
  orgId: string
  category: Enums<"expense_category">
  amount: number
  date: string
  note?: string | null
  recurringTaskId?: string | null
  loggedBy?: string | null
  /** Item 1 of the 2026-09-24 change request — identifies the staff member
   * (any role, via `profiles.id`) a category='salary' expense belongs to.
   * Both the technician-payroll path (SalaryTab's "Log to Accounts") and
   * the manual non-technician staff-salary path write here, so salary
   * spend is one combined figure with per-person drill-down. Unset for
   * every other category. */
  staffId?: string | null
  /** "Under Category" (Accounts follow-up spec) — owner-managed, additive
   * alongside the enum above; null leaves the expense uncategorised. */
  categoryId?: string | null
  /** Accounts upgrade: null = the category's own class. */
  costCentre?: string | null
  nature?: string | null
  behaviour?: string | null
  billPath?: string | null
}

export async function createExpense(input: CreateExpenseInput) {
  const { data, error } = await supabase
    .from("expenses")
    .insert({
      org_id: input.orgId,
      category: input.category,
      amount: input.amount,
      date: input.date,
      note: input.note ?? null,
      recurring_task_id: input.recurringTaskId ?? null,
      is_recurring: !!input.recurringTaskId,
      logged_by: input.loggedBy ?? null,
      staff_id: input.staffId ?? null,
      category_id: input.categoryId ?? null,
      // sent only when set, so logging an expense still works on a database without these columns
      ...(input.costCentre ? { cost_centre: input.costCentre } : {}),
      ...(input.nature ? { nature: input.nature } : {}),
      ...(input.behaviour ? { behaviour: input.behaviour } : {}),
      ...(input.billPath ? { bill_path: input.billPath } : {}),
    })
    .select()
    .single()
  if (error) throw error
  return data
}

// ── Expenses / Accounts dashboard (2026-09-24 change request) ────────────
export type ExpenseEntry = {
  id: string
  category: Enums<"expense_category">
  amount: number
  date: string
  note: string | null
  isRecurring: boolean
  recurringTaskId: string | null
  loggedByName: string | null
  staffId: string | null
  staffName: string | null
  createdAt: string
  categoryId: string | null
  categoryName: string | null
}

export async function getExpensesList(orgId: string, range: DateRange): Promise<ExpenseEntry[]> {
  const [data, { data: systemCategories, error: systemCategoriesError }] = await Promise.all([
    fetchAllPages((from, to) =>
      supabase
        .from("expenses")
        .select(
          "id, category, amount, date, note, is_recurring, recurring_task_id, created_at, staff_id, category_id, logged_by_profile:profiles!expenses_logged_by_fkey(full_name), staff:profiles!expenses_staff_id_fkey(full_name), expense_category:expense_categories!expenses_category_id_fkey(name)"
        )
        .eq("org_id", orgId)
        .gte("date", range.from)
        .lte("date", range.to)
        // Incentive audit, Finding H-03 follow-up (2026-10-29) — a voided expense
        // (reopen_salary_posting's reversal of a "Log to Accounts" post) must drop
        // out of the Accounts list, its "Under Category" totals, and every filter
        // derived from this list client-side — same exclusion every report
        // RPC that sums expenses.amount already applies.
        .is("voided_at", null)
        .order("date", { ascending: false })
        .order("id")
        .range(from, to)
    ),
    // Read-only fallback source (owner's condition: resolve "Uncategorised" on
    // read, never write category_id for a row that doesn't already have it).
    supabase.from("expense_categories").select("enum_value, name").eq("org_id", orgId).eq("is_system", true).not("enum_value", "is", null),
  ])
  if (systemCategoriesError) throw systemCategoriesError

  const systemCategoryNameByEnum: Record<string, string> = {}
  for (const c of systemCategories ?? []) {
    if (c.enum_value) systemCategoryNameByEnum[c.enum_value] = c.name
  }

  return data.map((e) => ({
    id: e.id,
    category: e.category,
    amount: e.amount,
    date: e.date,
    note: e.note,
    isRecurring: e.is_recurring,
    recurringTaskId: e.recurring_task_id,
    loggedByName: (e.logged_by_profile as { full_name: string } | null)?.full_name ?? null,
    staffId: e.staff_id,
    staffName: (e.staff as { full_name: string } | null)?.full_name ?? null,
    createdAt: e.created_at,
    categoryId: e.category_id,
    categoryName: resolveExpenseCategoryName(e.category, (e.expense_category as { name: string } | null)?.name ?? null, systemCategoryNameByEnum),
  }))
}

/** Open (not-yet-linked) recurring tasks, for the Log Expense form's
 * "link to task" picker — deliberately optional (see createExpense above),
 * this just surfaces candidates, it never requires a link. */
export async function getOpenRecurringTasks(orgId: string) {
  const { data, error } = await supabase
    .from("tasks")
    .select("id, title, due_date")
    .eq("org_id", orgId)
    .eq("is_recurring", true)
    .eq("status", "open")
    .order("due_date", { ascending: true })
  if (error) throw error
  return data ?? []
}

/** Salary spend grouped by staff member (item 1 drill-down) — sums every
 * category='salary' expense row for the period regardless of which path
 * wrote it (technician "Log to Accounts" or manual staff entry). */
export type StaffSalaryTotal = { staffId: string; staffName: string; total: number }

/** @deprecated browser-side aggregation (silently capped at 1000 rows). Kept only for the parity test; remove in a later cleanup. */
export async function getSalarySpendByStaffLegacy(orgId: string, range: DateRange): Promise<StaffSalaryTotal[]> {
  const { data, error } = await supabase
    .from("expenses")
    .select("amount, staff_id, staff:profiles!expenses_staff_id_fkey(full_name)")
    .eq("org_id", orgId)
    .eq("category", "salary")
    .not("staff_id", "is", null)
    .gte("date", range.from)
    .lte("date", range.to)
    // Incentive audit, Finding H-03 follow-up (2026-10-29) — matches
    // report_expenses_salary_by_staff()'s own `voided_at is null` filter.
    .is("voided_at", null)
  if (error) throw error
  const byStaff = new Map<string, StaffSalaryTotal>()
  for (const row of data ?? []) {
    if (!row.staff_id) continue
    const name = (row.staff as { full_name: string } | null)?.full_name ?? "—"
    const existing = byStaff.get(row.staff_id) ?? { staffId: row.staff_id, staffName: name, total: 0 }
    existing.total += row.amount
    byStaff.set(row.staff_id, existing)
  }
  return [...byStaff.values()].sort((a, b) => b.total - a.total)
}

export type YearTotals = {
  year: number
  fullYearTotal: number
  /** Sum restricted to Jan 1 → the same calendar day-of-year as "today" in
   * the current year, so a partial current year compares fairly against
   * complete past years (see reports.pnl-adjacent Accounts dashboard spec,
   * 2026-09-24). Equal to fullYearTotal for any fully-elapsed past year. */
  ytdComparableTotal: number
  byCategory: { category: Enums<"expense_category">; amount: number }[]
}

/** @deprecated browser-side aggregation (silently capped at 1000 rows). Kept only for the parity test; remove in a later cleanup. */
export async function getExpensesYearOverYearLegacy(orgId: string, yearsBack = 3): Promise<YearTotals[]> {
  const now = new Date()
  const currentYear = now.getUTCFullYear()
  const dayOfYear = Math.ceil((now.getTime() - Date.UTC(currentYear, 0, 1)) / 86_400_000) + 1
  const earliestYear = currentYear - yearsBack

  const { data, error } = await supabase
    .from("expenses")
    .select("category, amount, date")
    .eq("org_id", orgId)
    .gte("date", `${earliestYear}-01-01`)
    // Incentive audit, Finding H-03 follow-up (2026-10-29) — matches
    // report_expenses_year_over_year()'s own `voided_at is null` filter.
    .is("voided_at", null)
  if (error) throw error

  const years = new Map<number, { full: number; ytd: number; byCategory: Map<Enums<"expense_category">, number> }>()
  for (const row of data ?? []) {
    const d = new Date(`${row.date}T00:00:00Z`)
    const year = d.getUTCFullYear()
    const rowDayOfYear = Math.ceil((d.getTime() - Date.UTC(year, 0, 1)) / 86_400_000) + 1
    const entry = years.get(year) ?? { full: 0, ytd: 0, byCategory: new Map() }
    entry.full += row.amount
    if (rowDayOfYear <= dayOfYear) entry.ytd += row.amount
    entry.byCategory.set(row.category, (entry.byCategory.get(row.category) ?? 0) + row.amount)
    years.set(year, entry)
  }

  const result: YearTotals[] = []
  for (let year = currentYear; year >= earliestYear; year--) {
    const entry = years.get(year) ?? { full: 0, ytd: 0, byCategory: new Map() }
    result.push({
      year,
      fullYearTotal: entry.full,
      ytdComparableTotal: entry.ytd,
      byCategory: [...entry.byCategory.entries()].map(([category, amount]) => ({ category, amount })),
    })
  }
  return result
}

// ── Top Customers by Sales (printable ranking sheet) ────────────────────
// Ranked by invoiced total in-range (matches the ranking every other report
// tab treats as "the" revenue figure), with the collected total alongside
// for the same invoiced-vs-collected reason as getSalesServiceReport above.
// Customer/address rows are fetched only for the already-ranked, sliced-to-
// `limit` set — never for the whole customer base — so this stays cheap
// even for orgs with a large customer list.
export type TopCustomerRow = {
  rank: number
  customerId: string
  name: string
  mobile: string
  profession: string | null
  area: string | null
  pincode: string | null
  invoicedTotal: number
  collectedTotal: number
  invoiceCount: number
  firstPurchaseAt: string
  lastPurchaseAt: string
}

/** @deprecated browser-side aggregation (silently capped at 1000 rows). Kept only for the parity test; remove in a later cleanup. */
export async function getTopCustomersBySalesLegacy(orgId: string, range: DateRange, limit: number): Promise<TopCustomerRow[]> {
  const { fromIso, toIso } = rangeToTimestamps(range)

  const { data: invoices, error: invErr } = await supabase
    .from("invoices")
    .select("customer_id, total, amount_paid, created_at")
    .eq("org_id", orgId)
    .gte("created_at", fromIso)
    .lte("created_at", toIso)
  if (invErr) throw invErr

  const byCustomer = new Map<
    string,
    { invoicedTotal: number; collectedTotal: number; invoiceCount: number; firstPurchaseAt: string; lastPurchaseAt: string }
  >()
  for (const inv of invoices ?? []) {
    const existing = byCustomer.get(inv.customer_id) ?? {
      invoicedTotal: 0,
      collectedTotal: 0,
      invoiceCount: 0,
      firstPurchaseAt: inv.created_at,
      lastPurchaseAt: inv.created_at,
    }
    existing.invoicedTotal += inv.total ?? 0
    existing.collectedTotal += inv.amount_paid ?? 0
    existing.invoiceCount += 1
    if (inv.created_at < existing.firstPurchaseAt) existing.firstPurchaseAt = inv.created_at
    if (inv.created_at > existing.lastPurchaseAt) existing.lastPurchaseAt = inv.created_at
    byCustomer.set(inv.customer_id, existing)
  }

  const ranked = [...byCustomer.entries()].sort((a, b) => b[1].invoicedTotal - a[1].invoicedTotal).slice(0, limit)
  if (ranked.length === 0) return []

  const customerIds = ranked.map(([id]) => id)
  const [{ data: customers, error: custErr }, { data: addresses, error: addrErr }] = await Promise.all([
    supabase.from("customers").select("id, name, mobile, profession").in("id", customerIds),
    supabase.from("addresses").select("customer_id, area, pincode, is_primary").in("customer_id", customerIds),
  ])
  if (custErr) throw custErr
  if (addrErr) throw addrErr

  const customerById = new Map((customers ?? []).map((c) => [c.id, c]))
  const addressByCustomer = new Map<string, { area: string | null; pincode: string | null }>()
  for (const a of addresses ?? []) {
    if (a.is_primary || !addressByCustomer.has(a.customer_id)) {
      addressByCustomer.set(a.customer_id, { area: a.area, pincode: a.pincode })
    }
  }

  return ranked.map(([customerId, v], i) => {
    const c = customerById.get(customerId)
    const addr = addressByCustomer.get(customerId)
    return {
      rank: i + 1,
      customerId,
      name: c?.name ?? "—",
      mobile: c?.mobile ?? "—",
      profession: c?.profession ?? null,
      area: addr?.area ?? null,
      pincode: addr?.pincode ?? null,
      ...v,
    }
  })
}

// ── CSV export (no xlsx/exceljs dependency exists in package.json — plain
// string-blob download instead, per the "don't add a new dependency" rule) ──
export function toCsv(headers: string[], rows: (string | number | null)[][]): string {
  const escape = (v: string | number | null) => {
    const s = v === null || v === undefined ? "" : String(v)
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
  }
  return [headers.map(escape).join(","), ...rows.map((r) => r.map(escape).join(","))].join("\n")
}

export function downloadCsv(filename: string, csv: string) {
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" })
  const url = URL.createObjectURL(blob)
  const a = document.createElement("a")
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  URL.revokeObjectURL(url)
}
