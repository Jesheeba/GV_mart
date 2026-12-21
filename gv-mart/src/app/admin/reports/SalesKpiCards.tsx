import { useState, type ReactNode } from "react"
import { useTranslation } from "react-i18next"
import { Button } from "@/components/ui/button"
import { useSalesKpi } from "@/hooks/useReports"
import { getIstNow } from "@/lib/ist"
import { cn } from "@/lib/utils"
import type { DateRange, PeriodValue } from "@/services/reports"
import { formatRupees } from "@/services/salesManagement"
import { sharePct, targetSummary, type GstBasis, type KpiMoney, type SalesKpi } from "@/services/salesKpi"
import { ChangeLine } from "./ChangeLine"
import { Block, StatCard } from "./ReportTiles"
import { SalesTargetDialog } from "./SalesTargetDialog"

const GST_KEY = "gvm.salesKpi.gst"
const BASES: GstBasis[] = ["incl", "excl"]
const readBasis = (): GstBasis => {
  try { return sessionStorage.getItem(GST_KEY) === "excl" ? "excl" : "incl" } catch { return "incl" }
}

/**
 * The 6 sales KPI cards (owner 2026-12-21, build-docs/features/sales-kpi-cards.md); shown on Sales & Invoices
 * (build-docs/features/sales-kpi-on-sales-page.md). `today` adds a "Today: ₹x" line to each card; `toolbar` sits
 * beside the GST switch (the page's month picker, Quotation → Sale).
 */
export function SalesKpiCards({ orgId, period, range, compared, isMaster, today, toolbar }: {
  orgId: string | undefined
  period: PeriodValue
  range: DateRange
  compared: DateRange | null
  isMaster: boolean
  today?: DateRange | null
  toolbar?: ReactNode
}) {
  const { t } = useTranslation()
  const k = (key: string, opts?: Record<string, unknown>) => t(`reports.salesMgmt.kpi.${key}`, opts)
  const [basis, setBasisState] = useState<GstBasis>(readBasis)
  const setBasis = (b: GstBasis) => {
    setBasisState(b)
    try { sessionStorage.setItem(GST_KEY, b) } catch { /* private mode: just not remembered */ }
  }
  const [targetOpen, setTargetOpen] = useState(false)

  const q = useSalesKpi(orgId, range)
  const pq = useSalesKpi(compared ? orgId : undefined, compared ?? range)
  const tq = useSalesKpi(today ? orgId : undefined, today ?? range)
  const data = q.data
  const prev = compared && pq.data && pq.data.bills > 0 ? pq.data : undefined
  const prevEmpty = !!compared && !!pq.data && pq.data.bills === 0
  const m: KpiMoney | undefined = data?.[basis]
  const money = (v: number | null | undefined) => (v == null ? "—" : formatRupees(v))

  const change = (pick: (r: SalesKpi) => number | null, lowerIsBetter = false) => {
    if (!data || !compared || prevEmpty) return null
    return (
      <ChangeLine
        cur={pick(data)} prev={prev ? pick(prev) : undefined} compared={compared} format={formatRupees}
        loading={pq.isLoading} failed={pq.isError} onRetry={() => pq.refetch()} short lowerIsBetter={lowerIsBetter}
      />
    )
  }
  const pickM = (f: (x: KpiMoney) => number | null) => (r: SalesKpi) => f(r[basis])

  // target line under Total Sales
  const summary = data ? targetSummary(data.targets, period.mode) : null
  const showsTarget = period.mode === "month" || period.mode === "year"
  const dialogMonth = period.mode === "month" ? period.month : getIstNow().date.slice(0, 7)
  const basisWord = (b: GstBasis) => k(`basis.${b}`)
  let targetFooter = null
  if (data && showsTarget) {
    if (summary) {
      const done = summary.pct >= 100
      targetFooter = (
        <div className="space-y-1.5 pb-0.5">
          <p className="text-text-muted">
            {k("target", { amount: formatRupees(summary.amount) })}
            {summary.basis !== basis ? <span> · {summary.basis === "mixed" ? k("targetMixed") : k(`targetBasis.${summary.basis}`)}</span> : null}
          </p>
          <div
            role="progressbar" aria-label={k("achievedLabel")} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(summary.pct, 100)}
            aria-valuetext={k("achieved", { pct: summary.pct })}
            className="h-2 w-full overflow-hidden rounded-full bg-surface-alt"
          >
            <div className={cn("h-full rounded-full", done ? "bg-success" : "bg-warning")} style={{ width: `${Math.min(summary.pct, 100)}%` }} />
          </div>
          <p className={cn("font-semibold", done ? "text-success" : "text-text")}>{k("achieved", { pct: summary.pct })}</p>
          {summary.monthsSet < summary.monthsTotal ? <p className="text-text-muted">{k("monthsSet", { n: summary.monthsSet, total: summary.monthsTotal })}</p> : null}
        </div>
      )
    } else {
      targetFooter = <p className="text-text-muted">{k("noTarget")}</p>
    }
  }
  const sub = (text: string | false | undefined) => (text ? <p className="text-text-muted">{text}</p> : null)
  /** "Today: ₹x" under a card when `today` is given; hidden while loading/failed and for hidden (null) figures. */
  const tm: KpiMoney | undefined = today ? tq.data?.[basis] : undefined
  const todayLine = (v: number | null | undefined) => (tm && v != null ? <p className="font-semibold text-text">{k("today", { amount: formatRupees(v) })}</p> : null)
  const withToday = (main: ReactNode, v: number | null | undefined) => (main || todayLine(v) ? <>{main}{todayLine(v)}</> : null)
  const masterOnly = data && !data.canSeeMoney ? t("reports.salesMgmt.masterOnly") : undefined
  const loading = q.isLoading

  return (
    <div className="@container">
    <Block title={k("title")}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div role="group" aria-label={k("gstLabel")} className="inline-flex rounded-lg border border-border bg-surface-alt p-0.5">
          {BASES.map((b) => (
            <button
              key={b} type="button" aria-pressed={basis === b} onClick={() => setBasis(b)}
              className={cn("rounded-md px-3 py-1.5 text-xs font-medium transition-colors", basis === b ? "bg-card text-text shadow-sm" : "text-text-muted hover:text-text")}
            >
              {basisWord(b)}
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {toolbar}
          {isMaster ? <Button type="button" variant="outline" size="sm" onClick={() => setTargetOpen(true)}>{k("setTarget")}</Button> : null}
        </div>
      </div>

      {q.isError ? (
        <p className="text-sm text-danger">
          {t("reports.loadFailed")}{" "}
          <button type="button" className="underline" onClick={() => q.refetch()}>{t("common.retry")}</button>
        </p>
      ) : (
        <div className="grid grid-cols-1 gap-4 @md:grid-cols-2 @4xl:grid-cols-3">
          <StatCard label={k("total")} value={money(m?.total)} footer={withToday(targetFooter, tm?.total)} change={change(pickM((x) => x.total))} loading={loading} />
          <StatCard label={k("product")} value={money(m?.product)} footer={withToday(sub(data && k("units", { n: data.units })), tm?.product)} change={change(pickM((x) => x.product))} loading={loading} />
          <StatCard label={k("spare")} value={money(m?.spare)} footer={withToday(sub(data && k("invoices", { n: data.spareBills })), tm?.spare)} change={change(pickM((x) => x.spare))} loading={loading} />
          <StatCard label={k("amc")} value={money(m?.amc)} footer={withToday(sub(data && k("amcSold", { n: data.amcBills })), tm?.amc)} change={change(pickM((x) => x.amc))} loading={loading} />
          <StatCard
            label={k("collected")} value={money(m?.collected)} tone={m?.collected != null ? "success" : undefined} loading={loading}
            footer={withToday(sub(masterOnly ?? (m && k("ofSales", { pct: sharePct(m.collected, m.total) ?? "—" }))), tm?.collected)}
            change={data?.canSeeMoney ? change(pickM((x) => x.collected)) : undefined}
          />
          <StatCard
            label={k("outstanding")} value={money(m?.outstanding)} tone={m?.outstanding ? "danger" : undefined} loading={loading}
            footer={withToday(sub(masterOnly ?? (data && k("bills", { n: data.outstandingBills ?? 0 }))), tm?.outstanding)}
            change={data?.canSeeMoney ? change(pickM((x) => x.outstanding), true) : undefined}
          />
        </div>
      )}

      {isMaster ? <SalesTargetDialog open={targetOpen} onClose={() => setTargetOpen(false)} orgId={orgId} initialMonth={dialogMonth} /> : null}
    </Block>
    </div>
  )
}
