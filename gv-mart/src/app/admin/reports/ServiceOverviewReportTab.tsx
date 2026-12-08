import { useState, type ReactNode } from "react"
import { useTranslation } from "react-i18next"
import { Link } from "react-router-dom"
import { Skeleton } from "@/components/ui/skeleton"
import { useProfile } from "@/hooks/useProfile"
import { useServiceOverviewReport } from "@/hooks/useReports"
import { defaultPeriodValue, downloadCsv, periodToRange, toCsv, type PeriodValue } from "@/services/reports"
import { formatCurrency } from "@/lib/sale-calc"
import { PeriodFilter } from "./PeriodFilter"
import { exportRows, serviceLink } from "./serviceOverview"

const pct = (v: number | null | undefined) => (v == null ? "—" : `${v}%`)
const money = (v: number | null | undefined) => (v == null ? "—" : formatCurrency(v))

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-2" aria-label={title}>
      <div className="flex items-center gap-3">
        <h2 className="text-sm font-semibold text-text">{title}</h2>
        <span className="h-px flex-1 bg-border" aria-hidden />
      </div>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">{children}</div>
    </section>
  )
}

/** A KPI tile that opens the filtered Service page. */
function LinkedTile({ to, label, children }: { to: string; label: string; children: ReactNode }) {
  return (
    <Link
      to={to}
      aria-label={label}
      className="block h-full rounded-lg transition-shadow hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
    >
      {children}
    </Link>
  )
}

/** Small figure tile (owner 2026-12-08: cards much smaller): label, value with its % beside it, one short note. */
function MiniTile({ label, value, pct, sub, loading }: { label: string; value: ReactNode; pct?: string; sub?: ReactNode; loading: boolean }) {
  return (
    <div className="h-full rounded-lg border border-border bg-card px-3 py-2">
      <p className="truncate text-[11px] font-medium text-text-muted" title={label}>{label}</p>
      {loading ? (
        <Skeleton className="mt-1 h-5 w-16" />
      ) : (
        <p className="flex items-baseline gap-1.5 tabular-nums">
          <span className="text-base font-bold text-text">{value}</span>
          {pct ? <span className="text-[11px] font-semibold text-text-muted">{pct}</span> : null}
        </p>
      )}
      {sub && !loading ? <p className="line-clamp-2 text-[10px] leading-tight text-text-muted">{sub}</p> : null}
    </div>
  )
}

export function ServiceOverviewReportTab() {
  const { t } = useTranslation()
  const { data: profile } = useProfile()
  const [period, setPeriod] = useState<PeriodValue>(defaultPeriodValue())
  const range = periodToRange(period)
  const { data, isLoading, isError, refetch } = useServiceOverviewReport(profile?.org_id, range)
  const k = (key: string, opts?: Record<string, unknown>) => t(`reports.serviceOverview.${key}`, opts)

  const masterOnly = data && !data.canSeeCosts ? k("masterOnly") : undefined
  const resolution = (h: number | null | undefined) =>
    h == null ? "—" : h < 48 ? k("hours", { n: h }) : k("days", { n: Math.round((h / 24) * 10) / 10 })

  function handleExport() {
    if (!data) return
    const rows = exportRows(data, k)
    downloadCsv(`service-overview_${range.from}_${range.to}.csv`, toCsv([k("csv.metric"), k("csv.value"), k("csv.percent")], rows))
  }

  const tile = (props: { label: string; value: ReactNode; pctText?: string; sub?: ReactNode }) => (
    <MiniTile label={props.label} value={data ? props.value : "—"} pct={data ? props.pctText : undefined} sub={data ? props.sub : undefined} loading={isLoading} />
  )

  return (
    <div className="space-y-4">
      <PeriodFilter value={period} onChange={setPeriod} onExport={handleExport} />

      {isError ? (
        <p className="text-sm text-danger">
          {t("reports.loadFailed")}{" "}
          <button type="button" className="underline" onClick={() => refetch()}>
            {t("common.retry")}
          </button>
        </p>
      ) : (
        <>
          <Section title={k("sections.revenue")}>
            {tile({ label: k("revenue"), value: money(data?.revenue), sub: data ? k("billsCount", { count: data.bills }) : undefined })}
            {tile({ label: k("avgCallValue"), value: money(data?.avgCallValue), sub: data && data.bills === 0 ? k("noBillsYet") : k("avgCallValueNote") })}
            {tile({ label: k("grossProfit"), value: money(data?.grossProfit), pctText: pct(data?.grossMarginPct), sub: k("grossProfitNote") })}
            {tile({
              label: k("netProfit"),
              value: data?.canSeeCosts ? money(data.netProfit) : "—",
              pctText: data?.canSeeCosts ? pct(data.netMarginPct) : undefined,
              sub: masterOnly ?? (data ? k("netProfitNote", { costs: formatCurrency(data.operatingCosts ?? 0) }) : undefined),
            })}
          </Section>

          <Section title={k("sections.calls")}>
            {tile({ label: k("totalCalls"), value: data?.calls.total ?? "—",
              sub: data && (data.calls.converted > 0 || data.calls.notYetDue > 0) ? k("totalCallsNote", { converted: data.calls.converted, notYetDue: data.calls.notYetDue }) : undefined })}
            <LinkedTile to={serviceLink("completed")} label={k("completed")}>
              {tile({ label: k("completed"), value: data?.calls.completed ?? "—", pctText: pct(data?.callPct.completed) })}
            </LinkedTile>
            <LinkedTile to={serviceLink("pending")} label={k("pending")}>
              {tile({ label: k("pending"), value: data?.calls.pending ?? "—", pctText: pct(data?.callPct.pending) })}
            </LinkedTile>
            <LinkedTile to={serviceLink("cancelled")} label={k("cancelled")}>
              {tile({ label: k("cancelled"), value: data?.calls.cancelled ?? "—", pctText: pct(data?.callPct.cancelled) })}
            </LinkedTile>
            <LinkedTile to={serviceLink(null, true)} label={k("rework")}>
              {tile({ label: k("rework"), value: data?.calls.rework ?? "—", pctText: pct(data?.callPct.rework) })}
            </LinkedTile>
            {tile({ label: k("ftf"), value: data?.calls.ftf ?? "—", pctText: pct(data?.callPct.ftf), sub: data && data.calls.completed === 0 ? k("noCompletedYet") : k("ftfNote") })}
            {tile({ label: k("avgCostPerCall"), value: data?.canSeeCosts ? money(data.avgCostPerCall) : "—", sub: masterOnly ?? (data && data.calls.completed === 0 ? k("noCompletedYet") : k("avgCostPerCallNote")) })}
            {tile({
              label: k("spareCost"),
              value: money(data?.spareCost),
              pctText: pct(data?.spareCostPct),
              sub: data && data.missingCostCount > 0
                ? <span className="text-warning">{k("missingCost", { count: data.missingCostCount })}</span>
                : k("spareCostNote"),
            })}
          </Section>

          <Section title={k("sections.contracts")}>
            {tile({ label: k("amcCalls"), value: data?.calls.amc ?? "—", pctText: pct(data?.callPct.amc) })}
            {tile({ label: k("warrantyCalls"), value: data?.calls.warranty ?? "—", pctText: pct(data?.callPct.warranty) })}
            {tile({ label: k("paidCalls"), value: data?.calls.paid ?? "—", pctText: pct(data?.callPct.paid),
              sub: data && data.calls.otherTypes > 0 ? k("otherTypesNote", { count: data.calls.otherTypes }) : undefined })}
            <LinkedTile to={serviceLink("overdue")} label={k("overdue")}>
              {tile({ label: k("overdue"), value: data?.calls.overdue ?? "—", pctText: pct(data?.callPct.overdue) })}
            </LinkedTile>
          </Section>

          <Section title={k("sections.charges")}>
            {tile({ label: k("discount"), value: money(data?.discount), pctText: pct(data?.discountPct), sub: k("discountNote") })}
            {tile({ label: k("labour"), value: money(data?.labour), sub: k("labourNote") })}
            {tile({ label: k("avgResolutionTime"), value: resolution(data?.avgResolutionHours), sub: k("avgResolutionTimeNote") })}
            {tile({ label: k("resolutionRate"), value: pct(data?.resolvedWithinSlaPct), sub: data ? k("resolutionRateNote", { hours: data.slaHours }) : undefined })}
          </Section>

          <p className="px-1 text-[11px] text-text-muted">{k("footnote")}</p>
        </>
      )}
    </div>
  )
}
