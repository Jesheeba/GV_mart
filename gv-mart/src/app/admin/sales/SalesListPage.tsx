import { useMemo, useState, type ReactNode } from "react"
import { useTranslation } from "react-i18next"
import { invoiceMatchesSearch, invoiceRef } from "@/lib/docRefs"
import { useNavigate } from "react-router-dom"
import { Inbox, Plus, Search, TriangleAlert } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { useProfile } from "@/hooks/useProfile"
import { useInvoicesList } from "@/hooks/useSales"
import { useQuotationsList } from "@/hooks/useQuotations"
import { useSalesServiceReport } from "@/hooks/useReports"
import { SalesKpiCards } from "@/app/admin/reports/SalesKpiCards"
import { todayRangeIn } from "@/services/salesKpi"
import { getIstNow } from "@/lib/ist"
import { currentIstMonth, monthRange } from "@/lib/salesKpi"
import { formatCurrency } from "@/lib/sale-calc"
import { mobileSearchDigits } from "@/lib/mobile"
import { cn } from "@/lib/utils"
import type { Enums } from "@/types/database"
import { InvoiceTypeBadge, PaymentStatusBadge } from "./SalesBadges"

// Matches the design's 7-column table grid (design-template-decoded.html line 1044):
// Invoice / Customer / Items / Type / Amount / Method / Status.
const TABLE_GRID_COLS =
  "grid-cols-[minmax(90px,1fr)_minmax(130px,1.4fr)_minmax(140px,1.6fr)_minmax(70px,0.8fr)_minmax(90px,1fr)_minmax(90px,0.9fr)_minmax(100px,1fr)]"

const PAYMENT_METHOD_KEY: Record<Enums<"payment_method">, string> = {
  cash: "sales.payment.cash",
  transfer: "sales.payment.transfer",
  upi: "sales.payment.upi",
  card: "sales.payment.card",
  cheque: "sales.payment.cheque",
}

type TypeFilter = "all" | Enums<"invoice_type">

export function SalesListPage() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const { data: profile } = useProfile()
  const orgId = profile?.org_id

  const { data, isLoading, isError, refetch } = useInvoicesList(orgId)
  const { data: quotationsData } = useQuotationsList(orgId)
  const rows = useMemo(() => data ?? [], [data])
  const quotations = useMemo(() => quotationsData ?? [], [quotationsData])

  const [typeFilter, setTypeFilter] = useState<TypeFilter>("all")
  const [search, setSearch] = useState("")

  // Page subtitle + table count stay on report_sales_service for the current month (same invoice set as Reports).
  // The KPI cards (owner 2026-12-21, build-docs/features/sales-kpi-on-sales-page.md) follow the month picker.
  const todayIst = getIstNow().date
  const thisMonth = currentIstMonth()
  const [month, setMonth] = useState(thisMonth)
  const monthRng = useMemo(() => monthRange(month), [month])
  const thisMonthRng = useMemo(() => monthRange(thisMonth), [thisMonth])
  const todayRng = useMemo(() => todayRangeIn(month, todayIst), [month, todayIst])
  const thisMonthQ = useSalesServiceReport(orgId, thisMonthRng)

  const stats = useMemo(() => {
    const monthCount = (thisMonthQ.data?.revenueByType ?? []).reduce((n, r) => n + r.count, 0)
    const monthTotal = thisMonthQ.data?.totalRevenue ?? 0

    const openQuotations = quotations.filter((q) => q.status === "open").length
    const convertedQuotations = quotations.filter((q) => q.status === "converted").length
    const lostQuotations = quotations.filter((q) => q.status === "lost").length
    const decidedQuotations = convertedQuotations + lostQuotations
    const conversionRate = decidedQuotations > 0 ? Math.round((convertedQuotations / decidedQuotations) * 100) : 0

    return { monthTotal, monthCount, openQuotations, convertedQuotations, decidedQuotations, conversionRate }
  }, [thisMonthQ.data, quotations])

  const searchTerm = search.trim().toLowerCase()
  // "+91 98765 43210", "98765 43" etc. match the stored 10-digit mobile.
  const mobileTerm = mobileSearchDigits(search)
  const visibleRows = useMemo(
    () =>
      rows
        .filter((inv) => typeFilter === "all" || inv.type === typeFilter)
        .filter(
          (inv) =>
            !searchTerm ||
            (inv.customers?.name ?? "").toLowerCase().includes(searchTerm) ||
            (inv.customers?.mobile ?? "").includes(searchTerm) ||
            (!!mobileTerm && (inv.customers?.mobile ?? "").replace(/\D/g, "").includes(mobileTerm)) ||
            inv.itemsSummary.toLowerCase().includes(searchTerm) ||
            invoiceMatchesSearch(inv, searchTerm)
        ),
    [rows, typeFilter, searchTerm, mobileTerm]
  )

  return (
    <div className="space-y-4 pt-2">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-text">{t("sales.list.title")}</h1>
          <p className="text-sm font-medium text-text-muted">
            {isLoading || isError
              ? t("sales.list.subtitle")
              : t("sales.list.stats", { amount: formatCurrency(stats.monthTotal), count: stats.monthCount, quotationsOpen: stats.openQuotations })}
          </p>
        </div>
        <div className="flex items-center gap-2.5">
          <Button variant="outline" onClick={() => navigate("/admin/quotations/new")}>
            {t("sales.list.newQuotationButton")}
          </Button>
          <Button variant="default" onClick={() => navigate("/admin/sales/new")}>
            <Plus className="size-4" />
            {t("sales.list.newSaleButton")}
          </Button>
        </div>
      </div>

      <SalesKpiCards
        orgId={orgId}
        period={{ mode: "month", month }}
        range={monthRng}
        compared={null}
        isMaster={profile?.role === "master"}
        today={todayRng}
        toolbar={
          <>
            <span className="text-xs font-semibold text-text-muted" title={t("sales.list.kpi.convertedOf", { converted: stats.convertedQuotations, decided: stats.decidedQuotations })}>
              {t("sales.list.kpi.quotationToSale")}: <span className="text-text">{stats.conversionRate}%</span>{" "}
              ({t("sales.list.kpi.convertedOf", { converted: stats.convertedQuotations, decided: stats.decidedQuotations })})
            </span>
            <span className="inline-flex items-center gap-2">
              <label htmlFor="sales-kpi-month" className="text-xs font-semibold text-text-muted">
                {t("sales.list.kpi.monthPicker")}
              </label>
              <input
                id="sales-kpi-month"
                type="month"
                value={month}
                max={thisMonth}
                onChange={(e) => e.target.value && setMonth(e.target.value)}
                className="h-9 rounded-lg border border-border bg-surface px-2.5 text-sm font-medium text-text outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50"
              />
            </span>
          </>
        }
      />

      <div className="overflow-hidden rounded-card border border-border bg-surface shadow-[0_1px_2px_rgba(26,26,26,.04),0_14px_30px_-22px_rgba(26,26,26,.16)]">
        <div className="flex items-center justify-between px-5.5 pb-3.5 pt-5">
          <h3 className="text-[17px] font-bold tracking-tight text-text">{t("sales.list.table.heading")}</h3>
          <span className="text-xs font-semibold text-text-muted">{t("sales.list.table.countThisMonth", { count: stats.monthCount })}</span>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 px-5.5 pb-3.5">
          <div className="flex flex-wrap gap-2">
            <FilterChip active={typeFilter === "all"} onClick={() => setTypeFilter("all")}>
              {t("sales.list.filters.all")}
            </FilterChip>
            <FilterChip active={typeFilter === "product"} onClick={() => setTypeFilter(typeFilter === "product" ? "all" : "product")}>
              {t("sales.list.filters.product")}
            </FilterChip>
            <FilterChip active={typeFilter === "spare"} onClick={() => setTypeFilter(typeFilter === "spare" ? "all" : "spare")}>
              {t("sales.list.filters.spare")}
            </FilterChip>
            <FilterChip active={typeFilter === "amc"} onClick={() => setTypeFilter(typeFilter === "amc" ? "all" : "amc")}>
              {t("sales.list.filters.amc")}
            </FilterChip>
          </div>
          <div className="flex w-64 items-center gap-2.25 rounded-full border border-border bg-surface-alt px-3.5 py-2">
            <Search className="size-3.75 shrink-0 text-text-muted" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t("sales.list.search")}
              className="w-full bg-transparent text-xs font-medium text-text outline-none placeholder:text-text-muted"
            />
          </div>
        </div>

        <div className="overflow-x-auto">
        <div className={cn("grid items-center border-y border-border bg-surface-alt px-5.5 py-2.5", TABLE_GRID_COLS)}>
          {[
            t("sales.list.table.invoice"),
            t("sales.list.table.customer"),
            t("sales.list.table.items"),
            t("sales.list.table.type"),
            t("sales.list.table.amount"),
            t("sales.list.table.method"),
            t("sales.list.table.status"),
          ].map((h) => (
            <span key={h} className="text-[11px] font-semibold uppercase tracking-wide text-text-muted">
              {h}
            </span>
          ))}
        </div>

        {isError ? (
          <div className="flex flex-col items-center gap-3 py-12 text-center">
            <TriangleAlert className="size-6 text-danger" />
            <p className="text-sm text-text-muted">{t("sales.list.error.loadFailed")}</p>
            <Button variant="outline" size="sm" onClick={() => refetch()}>
              {t("common.retry")}
            </Button>
          </div>
        ) : isLoading ? (
          Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className={cn("grid items-center border-b border-border px-5.5 py-3.5", TABLE_GRID_COLS)}>
              {Array.from({ length: 7 }).map((_, j) => (
                <Skeleton key={j} className="h-4 w-3/4 max-w-32" />
              ))}
            </div>
          ))
        ) : visibleRows.length === 0 ? (
          <div className="flex flex-col items-center gap-3 py-12 text-center">
            <span className="flex size-12 items-center justify-center rounded-full bg-surface-alt text-text-muted">
              <Inbox className="size-6" />
            </span>
            <h2 className="text-lg font-semibold text-text">{t("sales.list.empty.title")}</h2>
            <p className="max-w-xs text-sm text-text-muted">{t("sales.list.empty.subtitle")}</p>
            <Button variant="accent" onClick={() => navigate("/admin/sales/new")}>
              {t("sales.list.newSaleButton")}
            </Button>
          </div>
        ) : (
          visibleRows.map((inv) => (
            <div
              key={inv.id}
              onClick={() => navigate(`/admin/sales/invoices/${inv.id}`)}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault()
                  navigate(`/admin/sales/invoices/${inv.id}`)
                }
              }}
              className={cn(
                "grid cursor-pointer items-center border-b border-border px-5.5 py-3.5 outline-none last:border-b-0 hover:bg-surface-alt focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset",
                TABLE_GRID_COLS
              )}
            >
              <span className="text-xs font-bold tabular-nums text-text">{invoiceRef(inv)}</span>
              <span className="text-[13px] font-semibold text-text">{inv.customers?.name ?? "—"}</span>
              <span className="truncate pr-2 text-[13px] font-medium text-text-muted">{inv.itemsSummary}</span>
              <span>
                <InvoiceTypeBadge type={inv.type} />
              </span>
              <span className="text-[13px] font-bold tabular-nums text-text">{formatCurrency(inv.total)}</span>
              <span className="text-[13px] font-medium text-text-muted">{inv.payment_method ? t(PAYMENT_METHOD_KEY[inv.payment_method]) : "—"}</span>
              <span className="flex flex-col items-start gap-0.5">
                <PaymentStatusBadge status={inv.payment_status} cancelled={!!inv.cancelled_at} />
                {inv.payment_status !== "paid" && !inv.cancelled_at ? (
                  <span className="text-[11px] font-medium text-warning">
                    {t("sales.list.balanceDue", { amount: formatCurrency(Math.max(0, inv.total - inv.amount_paid)) })}
                  </span>
                ) : null}
              </span>
            </div>
          ))
        )}
        </div>
      </div>
    </div>
  )
}

function FilterChip({ active, onClick, children }: { active: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        "rounded-full border border-border px-[15px] py-2 text-xs font-bold outline-none transition-colors focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50",
        active ? "bg-ink text-white" : "bg-surface text-text"
      )}
    >
      {children}
    </button>
  )
}
