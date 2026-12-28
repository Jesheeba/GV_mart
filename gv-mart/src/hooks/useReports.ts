import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import * as reports from "@/services/reports"
import * as insights from "@/services/reportsInsights"
import * as salesMgmt from "@/services/salesManagement"
import * as salesKpi from "@/services/salesKpi"
import * as serviceMgmt from "@/services/serviceManagement"
import * as customerDash from "@/services/customerDashboard"
import * as customerRep from "@/services/customerReports"
import type { CustomerFilters } from "@/services/customerReports"
import type { CreateExpenseInput, DateRange } from "@/services/reports"

export function useExpensesList(orgId: string | undefined, range: DateRange) {
  return useQuery({
    queryKey: ["reports", "expensesList", orgId, range],
    queryFn: () => reports.getExpensesList(orgId!, range),
    enabled: !!orgId,
  })
}

export function useOpenRecurringTasks(orgId: string | undefined) {
  return useQuery({
    queryKey: ["reports", "openRecurringTasks", orgId],
    queryFn: () => reports.getOpenRecurringTasks(orgId!),
    enabled: !!orgId,
  })
}

export function useSalarySpendByStaff(orgId: string | undefined, range: DateRange) {
  return useQuery({
    queryKey: ["reports", "salaryByStaff", orgId, range],
    queryFn: () => reports.getSalarySpendByStaff(orgId!, range),
    enabled: !!orgId,
  })
}

export function useExpensesYearOverYear(orgId: string | undefined, yearsBack = 3) {
  return useQuery({
    queryKey: ["reports", "expensesYoY", orgId, yearsBack],
    queryFn: () => reports.getExpensesYearOverYear(orgId!, yearsBack),
    enabled: !!orgId,
  })
}

export function useSalesServiceReport(orgId: string | undefined, range: DateRange) {
  return useQuery({
    queryKey: ["reports", "salesService", orgId, range],
    queryFn: () => reports.getSalesServiceReport(orgId!, range),
    enabled: !!orgId,
  })
}

/** Reports → Sales Management (owner 2026-12-09). `orgId` only gates and keys the query; the org comes from the session in SQL. */
export function useSalesManagementReport(orgId: string | undefined, range: DateRange) {
  return useQuery({
    queryKey: ["reports", "salesManagement", orgId, range],
    queryFn: () => salesMgmt.getSalesManagement(range),
    enabled: !!orgId,
  })
}

/** Brand → model rows for one category; `categoryId` null = uncategorised; `undefined` = dialog closed (no query). */
export function useSalesCategoryDrill(orgId: string | undefined, range: DateRange, categoryId: string | null | undefined) {
  return useQuery({
    queryKey: ["reports", "salesCategoryDrill", orgId, range, categoryId],
    queryFn: () => salesMgmt.getSalesCategoryDrill(range, categoryId ?? null),
    enabled: !!orgId && categoryId !== undefined,
  })
}

export function useSalesKpi(orgId: string | undefined, range: DateRange) {
  return useQuery({
    queryKey: ["reports", "salesKpi", orgId, range],
    queryFn: () => salesKpi.getSalesKpi(range),
    enabled: !!orgId,
  })
}

export function useSetSalesTarget() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (v: { month: string; amount: number | null; basis: salesKpi.GstBasis | null }) => salesKpi.setSalesTarget(v.month, v.amount, v.basis),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["reports", "salesKpi"] }),
  })
}

export function useSalesMonthlyRevenue(orgId: string | undefined, asOf: string, months: number) {
  return useQuery({
    queryKey: ["reports", "salesMonthlyRevenue", orgId, asOf, months],
    queryFn: () => salesMgmt.getSalesMonthlyRevenue(asOf, months),
    enabled: !!orgId,
  })
}

export function useServiceOverviewReport(orgId: string | undefined, range: DateRange) {
  return useQuery({
    queryKey: ["reports", "serviceOverview", orgId, range],
    queryFn: () => reports.getServiceOverviewReport(orgId!, range),
    enabled: !!orgId,
  })
}

/** Service tab product-wise rows (report_service_by_product); also used for the compared period. */
export function useServiceByProduct(orgId: string | undefined, range: DateRange) {
  return useQuery({
    queryKey: ["reports", "serviceByProduct", orgId, range],
    queryFn: () => serviceMgmt.getServiceByProduct(range),
    enabled: !!orgId,
  })
}

export function useServiceDashboard(orgId: string | undefined, range: DateRange) {
  return useQuery({
    queryKey: ["reports", "serviceDashboard", orgId, range],
    queryFn: () => serviceMgmt.getServiceDashboard(range),
    enabled: !!orgId,
  })
}

export function useServiceMonthlyRevenue(orgId: string | undefined, asOf: string, months: number) {
  return useQuery({
    queryKey: ["reports", "serviceMonthlyRevenue", orgId, asOf, months],
    queryFn: () => serviceMgmt.getServiceMonthlyRevenue(asOf, months),
    enabled: !!orgId,
  })
}

export function useTopCustomersReport(orgId: string | undefined, range: DateRange, limit: number) {
  return useQuery({
    queryKey: ["reports", "topCustomers", orgId, range, limit],
    queryFn: () => reports.getTopCustomersBySales(orgId!, range, limit),
    enabled: !!orgId && limit > 0,
  })
}

export function usePnlReport(orgId: string | undefined, range: DateRange) {
  return useQuery({
    queryKey: ["reports", "pnl", orgId, range],
    queryFn: () => reports.getPnlReport(orgId!, range),
    enabled: !!orgId,
  })
}

export function usePerformanceReport(orgId: string | undefined, range: DateRange) {
  return useQuery({
    queryKey: ["reports", "performance", orgId, range],
    queryFn: () => reports.getPerformanceReport(orgId!, range),
    enabled: !!orgId,
    // "Live KRA/KPI scoreboard" gap fix — this was fetch-on-load only, with no
    // auto-refresh, so numbers went stale until someone changed the date range
    // or reloaded the page. 60s matches this app's other "live" dashboard polls.
    refetchInterval: 60_000,
  })
}

export function useOpsResolutionKpi(orgId: string | undefined, range: DateRange) {
  return useQuery({
    queryKey: ["reports", "opsResolutionKpi", orgId, range],
    queryFn: () => reports.getOpsResolutionKpi(orgId!, range),
    enabled: !!orgId,
    refetchInterval: 60_000,
  })
}

export function useFeedbackReport(orgId: string | undefined, range: DateRange) {
  return useQuery({
    queryKey: ["reports", "feedback", orgId, range],
    queryFn: () => reports.getFeedbackReport(orgId!, range),
    enabled: !!orgId,
  })
}

/** ADM-28 gap fix — logs an expense in any expense_category; invalidates the
 * (prefix-matched) P&L query key so the new expense shows up immediately
 * regardless of which org/range the report is currently viewing. */
export function useCreateExpense() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (input: CreateExpenseInput) => reports.createExpense(input),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["accounts"] })
      qc.invalidateQueries({ queryKey: ["reports", "pnl"] })
      qc.invalidateQueries({ queryKey: ["reports", "expensesList"] })
      qc.invalidateQueries({ queryKey: ["reports", "expensesYoY"] })
      qc.invalidateQueries({ queryKey: ["reports", "openRecurringTasks"] })
      qc.invalidateQueries({ queryKey: ["reports", "salaryByStaff"] })
    },
  })
}

// ── Phase 2 (coverage, installation rates, product sales, funnel, customers) ──

export function useCoverageReport(orgId: string | undefined, range: DateRange) {
  return useQuery({
    queryKey: ["reports", "coverage", orgId, range],
    queryFn: () => insights.getCoverageReport(orgId!, range),
    enabled: !!orgId,
  })
}

export function useProductSalesReport(orgId: string | undefined, range: DateRange) {
  return useQuery({
    queryKey: ["reports", "productSales", orgId, range],
    queryFn: () => insights.getProductSalesReport(orgId!, range),
    enabled: !!orgId,
  })
}

export function useLeadFunnel(orgId: string | undefined, range: DateRange) {
  return useQuery({
    queryKey: ["reports", "leadFunnel", orgId, range],
    queryFn: () => insights.getLeadFunnel(orgId!, range),
    enabled: !!orgId,
  })
}

export function useCustomerTotals(orgId: string | undefined, range: DateRange) {
  return useQuery({
    queryKey: ["reports", "customerTotals", orgId, range],
    queryFn: () => insights.getCustomerTotals(orgId!, range),
    enabled: !!orgId,
  })
}

// ── Customer Dashboard (build-docs/features/customer-dashboard.md; master only) ──
export function useCustomerDashboard(enabled: boolean, range: DateRange, filters: CustomerFilters = {}) {
  return useQuery({
    queryKey: ["reports", "customerDashboard", range, filters],
    queryFn: () => customerDash.getCustomerDashboard(range, filters),
    enabled,
  })
}

/** One page of a box's customers; `metric` null = dialog closed (no query). */
export function useDashboardCustomers(metric: customerDash.MetricKey | null, range: DateRange, page: number, filters: CustomerFilters = {}) {
  return useQuery({
    queryKey: ["reports", "customerDashboard", "list", metric, range, page, filters],
    queryFn: () => customerDash.listDashboardCustomers(metric!, range, page, filters),
    enabled: !!metric,
  })
}

export function useDashboardReferrals(open: boolean, range: DateRange, page: number, filters: CustomerFilters = {}) {
  return useQuery({
    queryKey: ["reports", "customerDashboard", "referrals", range, page, filters],
    queryFn: () => customerDash.listReferrals(range, page, filters),
    enabled: open,
  })
}

// Customer reports (Phase 6) ------------------------------------------------------------------------------------------
export function useCustomerReports(enabled: boolean, range: DateRange, filters: CustomerFilters) {
  return useQuery({
    queryKey: ["reports", "customerReports", range, filters],
    queryFn: () => customerRep.getCustomerReports(range, filters),
    enabled,
  })
}

export function useNewByMonth(year: number, filters: CustomerFilters) {
  return useQuery({ queryKey: ["reports", "customerReports", "newByMonth", year, filters], queryFn: () => customerRep.getNewByMonth(year, filters) })
}

/** One page of the customers holding all `keys`; null = dialog closed. */
export function useReportCustomers(keys: string[] | null, range: DateRange, filters: CustomerFilters, page: number) {
  return useQuery({
    queryKey: ["reports", "customerReports", "list", keys, range, filters, page],
    queryFn: () => customerRep.listReportCustomers(keys!, range, filters, page),
    enabled: !!keys,
  })
}

export function useInactiveCustomers(range: DateRange, filters: CustomerFilters, sort: customerRep.InactiveSort, desc: boolean, page: number) {
  return useQuery({
    queryKey: ["reports", "customerReports", "inactive", range, filters, sort, desc, page],
    queryFn: () => customerRep.listInactive(range, filters, sort, desc, page),
  })
}

export function useFeedbackList(by: { stars?: number; reason?: customerRep.Reason | "none" } | null, range: DateRange, filters: CustomerFilters, page: number) {
  return useQuery({
    queryKey: ["reports", "customerReports", "feedback", by, range, filters, page],
    queryFn: () => customerRep.listFeedback(range, filters, by!, page),
    enabled: !!by,
  })
}

