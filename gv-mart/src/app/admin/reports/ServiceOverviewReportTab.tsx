import { useState, type ReactNode } from "react"
import { useTranslation } from "react-i18next"
import { Link } from "react-router-dom"
import {
  Ban, BadgePercent, CheckCircle2, Clock, Coins, FileText, Gauge, Hourglass, IndianRupee, PiggyBank, Receipt, RotateCcw,
  ShieldCheck, Target, TrendingUp, TriangleAlert, Wallet, Wrench,
} from "lucide-react"
import { KpiCard } from "@/components/shared/KpiCard"
import { useProfile } from "@/hooks/useProfile"
import { useServiceOverviewReport } from "@/hooks/useReports"
import { defaultPeriodValue, downloadCsv, periodToRange, toCsv, type PeriodValue } from "@/services/reports"
import { formatCurrency } from "@/lib/sale-calc"
import { cn } from "@/lib/utils"
import { PeriodFilter } from "./PeriodFilter"
import { exportRows, serviceLink, statusChips } from "./serviceOverview"

const pct = (v: number | null | undefined) => (v == null ? "—" : `${v}%`)
const money = (v: number | null | undefined) => (v == null ? "—" : formatCurrency(v))

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="space-y-3" aria-label={title}>
      <div className="flex items-center gap-3">
        <h2 className="text-sm font-semibold text-text">{title}</h2>
        <span className="h-px flex-1 bg-border" aria-hidden />
      </div>
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">{children}</div>
    </section>
  )
}

/** A KPI tile that opens the filtered Service page. */
function LinkedTile({ to, label, children }: { to: string; label: string; children: ReactNode }) {
  return (
    <Link
      to={to}
      aria-label={label}
      className="block rounded-xl transition-shadow hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
    >
      {children}
    </Link>
  )
}

const corner = (text: string) => <span className="rounded-full bg-accent/10 px-2 py-0.5 text-xs font-semibold text-accent">{text}</span>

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

  const tile = (props: { label: string; value: ReactNode; pctText?: string; sub?: ReactNode; icon: ReactNode }) => (
    <KpiCard
      label={props.label}
      value={data ? props.value : "—"}
      corner={data && props.pctText ? corner(props.pctText) : undefined}
      icon={props.pctText ? undefined : props.icon}
      subValue={data ? props.sub : undefined}
      loading={isLoading}
    />
  )

  return (
    <div className="space-y-6">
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
            {tile({ label: k("revenue"), value: money(data?.revenue), icon: <IndianRupee className="size-4" />, sub: data ? k("billsCount", { count: data.bills }) : undefined })}
            {tile({ label: k("avgCallValue"), value: money(data?.avgCallValue), icon: <Receipt className="size-4" />, sub: k("avgCallValueNote") })}
            {tile({ label: k("grossProfit"), value: money(data?.grossProfit), pctText: pct(data?.grossMarginPct), icon: <TrendingUp className="size-4" />, sub: k("grossProfitNote") })}
            {tile({
              label: k("netProfit"),
              value: data?.canSeeCosts ? money(data.netProfit) : "—",
              pctText: data?.canSeeCosts ? pct(data.netMarginPct) : undefined,
              icon: <PiggyBank className="size-4" />,
              sub: masterOnly ?? (data ? k("netProfitNote", { costs: formatCurrency(data.operatingCosts ?? 0) }) : undefined),
            })}
          </Section>

          <Section title={k("sections.calls")}>
            {tile({ label: k("totalCalls"), value: data?.calls.total ?? "—", icon: <FileText className="size-4" />,
              sub: data && (data.calls.converted > 0 || data.calls.notYetDue > 0) ? k("totalCallsNote", { converted: data.calls.converted, notYetDue: data.calls.notYetDue }) : undefined })}
            <LinkedTile to={serviceLink("completed")} label={k("completed")}>
              {tile({ label: k("completed"), value: data?.calls.completed ?? "—", pctText: pct(data?.callPct.completed), icon: <CheckCircle2 className="size-4" /> })}
            </LinkedTile>
            <LinkedTile to={serviceLink("pending")} label={k("pending")}>
              {tile({ label: k("pending"), value: data?.calls.pending ?? "—", pctText: pct(data?.callPct.pending), icon: <Hourglass className="size-4" /> })}
            </LinkedTile>
            <LinkedTile to={serviceLink("cancelled")} label={k("cancelled")}>
              {tile({ label: k("cancelled"), value: data?.calls.cancelled ?? "—", pctText: pct(data?.callPct.cancelled), icon: <Ban className="size-4" /> })}
            </LinkedTile>
            <LinkedTile to={serviceLink(null, true)} label={k("rework")}>
              {tile({ label: k("rework"), value: data?.calls.rework ?? "—", pctText: pct(data?.callPct.rework), icon: <RotateCcw className="size-4" /> })}
            </LinkedTile>
            {tile({ label: k("ftf"), value: data?.calls.ftf ?? "—", pctText: pct(data?.callPct.ftf), icon: <Target className="size-4" />, sub: k("ftfNote") })}
            {tile({ label: k("avgCostPerCall"), value: data?.canSeeCosts ? money(data.avgCostPerCall) : "—", icon: <Wallet className="size-4" />, sub: masterOnly ?? k("avgCostPerCallNote") })}
            {tile({
              label: k("spareCost"),
              value: money(data?.spareCost),
              pctText: pct(data?.spareCostPct),
              icon: <Wrench className="size-4" />,
              sub: data && data.missingCostCount > 0
                ? <span className="text-warning">{k("missingCost", { count: data.missingCostCount })}</span>
                : k("spareCostNote"),
            })}
          </Section>

          <Section title={k("sections.contracts")}>
            {tile({ label: k("amcCalls"), value: data?.calls.amc ?? "—", pctText: pct(data?.callPct.amc), icon: <ShieldCheck className="size-4" /> })}
            {tile({ label: k("warrantyCalls"), value: data?.calls.warranty ?? "—", pctText: pct(data?.callPct.warranty), icon: <ShieldCheck className="size-4" /> })}
            {tile({ label: k("paidCalls"), value: data?.calls.paid ?? "—", pctText: pct(data?.callPct.paid), icon: <Coins className="size-4" />,
              sub: data && data.calls.otherTypes > 0 ? k("otherTypesNote", { count: data.calls.otherTypes }) : undefined })}
            <LinkedTile to={serviceLink("overdue")} label={k("overdue")}>
              {tile({ label: k("overdue"), value: data?.calls.overdue ?? "—", pctText: pct(data?.callPct.overdue), icon: <TriangleAlert className="size-4" /> })}
            </LinkedTile>
          </Section>

          <Section title={k("sections.charges")}>
            {tile({ label: k("discount"), value: money(data?.discount), pctText: pct(data?.discountPct), icon: <BadgePercent className="size-4" />, sub: k("discountNote") })}
            {tile({ label: k("labour"), value: money(data?.labour), icon: <Wrench className="size-4" />, sub: k("labourNote") })}
            {tile({ label: k("avgResolutionTime"), value: resolution(data?.avgResolutionHours), icon: <Clock className="size-4" />, sub: k("avgResolutionTimeNote") })}
            {tile({ label: k("resolutionRate"), value: pct(data?.resolvedWithinSlaPct), icon: <Gauge className="size-4" />, sub: data ? k("resolutionRateNote", { hours: data.slaHours }) : undefined })}
          </Section>

          <section className="space-y-3" aria-label={k("sections.status")}>
            <div className="flex items-center gap-3">
              <h2 className="text-sm font-semibold text-text">{k("sections.status")}</h2>
              <span className="h-px flex-1 bg-border" aria-hidden />
            </div>
            <div className="flex flex-wrap gap-2 rounded-xl border border-border bg-surface p-4">
              {statusChips(data).map((s) => {
                const body = (
                  <>
                    <span className="size-2 rounded-full bg-current" aria-hidden />
                    {k(`status.${s.key}`)}
                    <span className="tabular-nums">{data ? s.count : "—"}</span>
                  </>
                )
                const cls = cn("inline-flex items-center gap-2 rounded-lg px-3 py-2 text-xs font-semibold", s.tone)
                return s.to ? (
                  <Link key={s.key} to={s.to} className={cn(cls, "hover:opacity-80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent")}>
                    {body}
                  </Link>
                ) : (
                  <span key={s.key} className={cls}>{body}</span>
                )
              })}
            </div>
          </section>

          <p className="px-1 text-[11px] text-text-muted">{k("footnote")}</p>
        </>
      )}
    </div>
  )
}
