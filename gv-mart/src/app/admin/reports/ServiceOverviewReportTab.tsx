import { useState, type ReactNode } from "react"
import { useTranslation } from "react-i18next"
import { Link } from "react-router-dom"
import { ChevronRight } from "lucide-react"
import { DataTable, type DataTableColumn } from "@/components/shared/DataTable"
import { useProfile } from "@/hooks/useProfile"
import { useServiceByProduct, useServiceDashboard, useServiceMonthlyRevenue, useServiceOverviewReport } from "@/hooks/useReports"
import { getIstNow } from "@/lib/ist"
import { cn } from "@/lib/utils"
import { compareRange, defaultPeriodValue, downloadCsv, periodToRange, rangeLabel, toCsv, type CompareValue, type PeriodMode, type PeriodValue } from "@/services/reports"
import type { ServiceOverview } from "@/services/reportMappers"
import { formatRupees, growth, type Growth } from "@/services/salesManagement"
import {
  categoryRows, comparisonRows, costPerCompleted, drillRows, headlineExtras, pendingAgeing, totalRow, typeRows,
  type ServiceCategoryRow, type ServiceDashboard, type ServiceMetrics,
} from "@/services/serviceManagement"
import { PeriodFilter } from "./PeriodFilter"
import { CompareWithFilter } from "./CompareWithFilter"
import { ChangeLine } from "./ChangeLine"
import { Block, GrowthText, StatCard } from "./ReportTiles"
import { SalesYoyChart } from "./SalesYoyChart"
import { ServiceCategoryDrillDialog } from "./ServiceCategoryDrillDialog"
import { ServiceFinance } from "./ServiceFinance"
import { PendingAgeingTable, TypeTable } from "./ServiceTypeTables"
import { SERVICE_VIEWS, viewCells, type ServiceView } from "./serviceProductColumns"
import { exportRows, serviceLink } from "./serviceOverview"

const PERIOD_MODES: PeriodMode[] = ["day", "week", "month", "year", "range"]
const pct = (v: number | null | undefined) => (v == null ? "—" : `${v}%`)
const money = (v: number | null | undefined) => (v == null ? "—" : formatRupees(v))
const R = "text-right tabular-nums"

/** A card that opens the filtered Service page. */
function LinkedCard({ to, label, children }: { to: string; label: string; children: ReactNode }) {
  return (
    <Link to={to} aria-label={label} className="block h-full rounded-xl transition-shadow hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent">
      {children}
    </Link>
  )
}

function Sub({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <div className="min-w-0 space-y-2">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <h3 className="text-sm font-semibold text-text">{title}</h3>
        {hint ? <p className="text-xs text-text-muted">{hint}</p> : null}
      </div>
      {children}
    </div>
  )
}

type TRow = ServiceMetrics & { key: string; kind: ServiceCategoryRow["kind"] | "total"; id: string | null; name: string | null }

/**
 * Reports → Service: the Service Management dashboard (owner sheets 2026-12-14 over ChatGPT's 7-section report, phase 1):
 * overview cards + Service 1B / 1C type tables, product-wise table with brand → model drill, ageing, service type &
 * contract, and the financial section (P&L, leakage, comparison, monthly trend). Headline figures keep their
 * report_service_overview definitions; the type split comes from report_service_dashboard and adds back to them.
 */
export function ServiceOverviewReportTab() {
  const { t, i18n } = useTranslation()
  const k = (key: string, opts?: Record<string, unknown>) => t(`reports.serviceOverview.${key}`, opts)
  const { data: profile } = useProfile()
  const orgId = profile?.org_id
  const [period, setPeriod] = useState<PeriodValue>(defaultPeriodValue())
  const range = periodToRange(period)
  const [compare, setCompare] = useState<CompareValue>({ kind: "lastYear" })
  const compared = compareRange(period, compare)
  const locale = i18n.language === "ta" ? "ta-IN" : "en-IN"
  const today = getIstNow().date
  const asOf = range.to < today ? range.to : today
  const shownRange = { from: range.from, to: asOf }

  const q = useServiceOverviewReport(orgId, range)
  const pq = useServiceOverviewReport(compared ? orgId : undefined, compared ?? range)
  const dq = useServiceDashboard(orgId, range)
  const pdq = useServiceDashboard(compared ? orgId : undefined, compared ?? range)
  const bp = useServiceByProduct(orgId, range)
  const pbp = useServiceByProduct(compared ? orgId : undefined, compared ?? range)
  const monthly = useServiceMonthlyRevenue(orgId, asOf, 12)
  const data = q.data
  const prev = compared ? pq.data : undefined
  const dash = dq.data
  const prevDash = compared ? pdq.data : undefined
  const prevHasData = !!prev && (prev.calls.total > 0 || prev.bills > 0)
  const prevEmpty = !!compared && !!pq.data && !prevHasData
  const showGrowth = !!compared && !prevEmpty
  const [view, setView] = useState<ServiceView>("calls")
  const [drill, setDrill] = useState<TRow | null>(null)

  const masterOnly = data && !data.canSeeCosts ? k("masterOnly") : undefined
  const resolution = (h: number | null | undefined) =>
    h == null ? "—" : h < 48 ? k("hours", { n: h }) : k("days", { n: Math.round((h / 24) * 10) / 10 })

  const changeLine = (cur: number | null, prevV: number | null | undefined, loading: boolean, failed: boolean, retry: () => void,
    opts: { money?: boolean; hours?: boolean; lowerIsBetter?: boolean }) => {
    if (!compared || prevEmpty) return null
    return (
      <ChangeLine
        cur={cur}
        prev={prevV}
        compared={compared}
        format={opts.money ? formatRupees : opts.hours ? (n) => resolution(n) : String}
        loading={loading}
        failed={failed}
        onRetry={retry}
        lowerIsBetter={opts.lowerIsBetter}
        short
      />
    )
  }
  /** Change line from the headline query; Pending/Overdue/Outstanding get none (they are "as of now" states). */
  const change = (pick: (r: ServiceOverview) => number | null, opts: { money?: boolean; hours?: boolean; lowerIsBetter?: boolean } = {}) =>
    data ? changeLine(pick(data), prev ? pick(prev) : undefined, pq.isLoading, pq.isError, () => pq.refetch(), opts) : null
  /** Amounts only: a change in a percentage would need points (the comparison table shows those). */
  const dChange = (pick: (d: ServiceDashboard) => number | null, opts: { money?: boolean; lowerIsBetter?: boolean } = {}) =>
    dash ? changeLine(pick(dash), prevDash ? pick(prevDash) : undefined, pdq.isLoading, pdq.isError, () => pdq.refetch(), opts) : null
  const card = (p: { label: string; value: ReactNode; pctText?: string; change?: ReactNode; note?: ReactNode; warning?: ReactNode; loading?: boolean }) => (
    <StatCard {...p} value={p.value} pctText={p.pctText && p.pctText !== "—" ? p.pctText : undefined} loading={p.loading ?? q.isLoading} />
  )

  // ── type split (Service 1B / 1C / ageing / coverage) ─────────────────────
  const types = dash ? typeRows(dash) : null
  const extras = dash ? headlineExtras(dash) : null
  const hiddenCost = dash && !dash.canSeeCosts ? k("masterOnly") : undefined
  const typeTable = (kind: Parameters<typeof TypeTable>[0]["kind"]) =>
    dq.isError ? <LoadFailed onRetry={() => dq.refetch()} /> : (
      <TypeTable kind={kind} rows={types?.rows ?? []} total={types?.total ?? null} loading={dq.isLoading} k={k} resolution={resolution} hiddenCost={hiddenCost} />
    )

  // ── product-category table ──────────────────────────────────────────────
  const cells = viewCells(view, k, resolution, costPerCompleted(dash))
  const byProduct = bp.data
  const catRows = byProduct ? categoryRows(byProduct) : []
  const rows: TRow[] = byProduct ? [...catRows, { ...totalRow(byProduct), key: "total", kind: "total", id: null, name: null }] : []
  const prevCats = pbp.data ? categoryRows(pbp.data) : []
  const prevTotal = pbp.data ? totalRow(pbp.data) : null
  const prevOf = (r: TRow): ServiceMetrics | null => (!pbp.data ? null : r.kind === "total" ? prevTotal : prevCats.find((c) => c.key === r.key) ?? null)
  const growthField: Record<ServiceView, keyof ServiceMetrics | null> = { calls: "calls", money: "revenue", speed: null }
  const gField = growthField[view]
  const nameOf = (r: TRow) => (r.kind === "total" ? k("total") : r.kind === "category" ? r.name : k(`kind.${r.kind}`))
  const clickable = (r: TRow) => r.kind === "category" || r.kind === "uncategorised"
  const bold = (r: TRow, node: ReactNode) => (r.kind === "total" ? <span className="font-bold">{node}</span> : node)
  const columns: DataTableColumn<TRow>[] = [
    {
      key: "name", header: k("cols.category"),
      render: (r) => bold(r, clickable(r)
        ? <span className="inline-flex items-center gap-1 font-medium text-accent">{nameOf(r)}<ChevronRight className="size-3.5 opacity-60" aria-hidden /></span>
        : <span className={cn(r.kind !== "total" && "text-text-muted")}>{nameOf(r)}</span>),
    },
    ...cells.map((c): DataTableColumn<TRow> => ({ key: c.key, header: c.header, className: R, render: (r) => bold(r, c.render(r)) })),
    ...(showGrowth && compared && gField
      ? [{
          key: "growth", header: k("cols.growth"), className: R,
          render: (r: TRow) => {
            const p = prevOf(r)
            const pv = p ? (p[gField] as number) : 0
            const g: Growth = pbp.isLoading ? { kind: "none" } : growth(r[gField] as number, pv, prevHasData)
            return bold(r, (
              <span className="block leading-tight">
                <GrowthText g={g} noData="—" />
                {prevHasData && !pbp.isLoading ? <span className="block text-[11px] font-normal text-text-muted">{gField === "revenue" ? formatRupees(pv) : pv}</span> : null}
              </span>
            ))
          },
        } satisfies DataTableColumn<TRow>]
      : []),
  ]

  const cmp = data ? comparisonRows(data, prev, dash, prevDash) : []
  const fmtCmp = (v: number | null, kind: string) => (v == null ? "—" : kind === "money" ? formatRupees(v) : kind === "pct" ? `${v}%` : kind === "hours" ? resolution(v) : String(v))
  const hideCmp = (key: string) => (key === "netProfit" || key === "netMargin") && !data?.canSeeCosts

  function handleExport() {
    if (!data) return
    const out: (string | number | null)[][] = [...exportRows(data, k)]
    if (extras) {
      out.push([k("revenueShareCsv"), "", extras.revenueShareOfCompany ?? ""], [k("gifts"), extras.giftCost, extras.giftPct ?? ""],
        [k("outstanding"), extras.outstanding, extras.outstandingPct ?? ""])
    }
    if (types) {
      out.push([], [k("csv.byType"), k("types.cols.calls"), k("types.cols.completed"), k("types.cols.pending"), k("types.cols.revenue"),
        k("types.cols.spareCost"), k("types.cols.technicianCost"), k("types.cols.serviceCost"), k("types.cols.grossProfit"),
        k("csv.avgResponseHours"), k("types.cols.feedbackRate"), k("types.cols.rating"), k("types.cols.ftf"), k("types.cols.onTime"), k("types.cols.sameDay")])
      for (const r of [...types.rows, types.total]) {
        out.push([k(`types.${r.key}`), r.calls, r.completed, r.pending, r.revenue, r.spareCost, r.technicianCost, r.serviceCost, r.grossProfit,
          r.avgResponseHours, r.feedbackRate, r.rating, r.ftfPct, r.onTimePct, r.sameDayPct])
      }
    }
    if (byProduct) {
      out.push([], [k("csv.byProduct"), k("cols.calls"), k("cols.completed"), k("cols.pending"), k("cols.cancelled"), k("cols.rework"), k("cols.ftf"),
        k("cols.revenue"), k("cols.bills"), k("cols.spareCost"), k("cols.gm"), k("cols.amc"), k("cols.warranty"), k("cols.paid"), k("csv.avgResolutionHours"), k("cols.withinSla")])
      for (const r of rows) {
        out.push([nameOf(r), r.calls, r.completed, r.pending, r.cancelled, r.rework, r.ftfPct, r.revenue, r.bills, r.spareCost, r.grossMargin,
          r.amc, r.warranty, r.paid, r.avgResolutionHours, r.withinSlaPct])
      }
    }
    downloadCsv(`service_${range.from}_${range.to}.csv`, toCsv([k("csv.metric"), k("csv.value"), k("csv.percent")], out))
  }

  const linked = (to: string, label: string, node: ReactNode) => <LinkedCard to={to} label={label}>{node}</LinkedCard>
  const dl = dq.isLoading

  return (
    <div className="@container space-y-10">
      <div className="space-y-3">
        <PeriodFilter value={period} onChange={setPeriod} onExport={handleExport} modes={PERIOD_MODES} />
        <CompareWithFilter value={compare} onChange={setCompare} compared={compared} />
        {prevEmpty && compared ? (
          <p className="rounded-lg bg-surface-alt px-3 py-2 text-xs text-text-muted">{k("noCompareData", { range: rangeLabel(compared, locale) })}</p>
        ) : null}
      </div>

      {q.isError ? (
        <LoadFailed onRetry={() => q.refetch()} />
      ) : (
        <>
          {/* ── 01 Service performance overview ─────────────────────────────── */}
          <Block title={k("sections.overview")}>
            <div className="space-y-6">
              <div className="grid grid-cols-1 gap-4 @md:grid-cols-2 @4xl:grid-cols-4">
                {card({
                  label: k("revenue"), value: data ? money(data.revenue) : "—", pctText: pct(extras?.revenueShareOfCompany),
                  note: data && dash ? k("revenueShareNote", { company: formatRupees(dash.companyRevenue), count: data.bills }) : undefined,
                  change: change((r) => r.revenue, { money: true }),
                })}
                {card({
                  label: k("totalCalls"), value: data?.calls.total ?? "—", pctText: data && data.calls.total > 0 ? "100%" : undefined,
                  change: change((r) => r.calls.total),
                  note: data && (data.calls.converted > 0 || data.calls.notYetDue > 0) ? k("totalCallsNote", { converted: data.calls.converted, notYetDue: data.calls.notYetDue }) : undefined,
                })}
                {card({ label: k("grossProfit"), value: data ? money(data.grossProfit) : "—", pctText: pct(data?.grossMarginPct), note: k("grossProfitNote"), change: change((r) => r.grossProfit, { money: true }) })}
                {card({
                  label: k("netProfit"), value: data?.canSeeCosts ? money(data.netProfit) : "—", pctText: data?.canSeeCosts ? pct(data.netMarginPct) : undefined,
                  note: masterOnly ?? (data ? k("netProfitNote", { costs: formatRupees(data.operatingCosts ?? 0) }) : undefined),
                  change: data?.canSeeCosts ? change((r) => r.netProfit, { money: true }) : undefined,
                })}
              </div>
              <div className="grid grid-cols-1 gap-4 @md:grid-cols-3">
                {card({ label: k("gifts"), value: extras ? money(extras.giftCost) : "—", pctText: pct(extras?.giftPct), note: k("ofServiceRevenue"), loading: dl,
                  change: dChange((d) => headlineExtras(d).giftCost, { money: true, lowerIsBetter: true }) })}
                {card({ label: k("discount"), value: extras ? money(extras.discount) : "—", pctText: pct(extras?.discountPct), note: k("ofServiceRevenue"), loading: dl,
                  change: dChange((d) => headlineExtras(d).discount, { money: true, lowerIsBetter: true }) })}
                {card({ label: k("outstanding"), value: extras ? money(extras.outstanding) : "—", pctText: pct(extras?.outstandingPct), note: k("outstandingNote"), loading: dl })}
              </div>

              <Sub title={k("sections.calls")}>
                <div className="grid grid-cols-1 gap-4 @md:grid-cols-2 @4xl:grid-cols-4">
                  {linked(serviceLink("completed"), k("completed"), card({ label: k("completed"), value: data?.calls.completed ?? "—", pctText: pct(data?.callPct.completed), change: change((r) => r.calls.completed) }))}
                  {linked(serviceLink("pending"), k("pending"), card({ label: k("pending"), value: data?.calls.pending ?? "—", pctText: pct(data?.callPct.pending), note: compared ? k("asOfNow") : undefined }))}
                  {linked(serviceLink("overdue"), k("overdue"), card({ label: k("overdue"), value: data?.calls.overdue ?? "—", pctText: pct(data?.callPct.overdue), note: compared ? k("asOfNow") : undefined }))}
                  {linked(serviceLink("cancelled"), k("cancelled"), card({ label: k("cancelled"), value: data?.calls.cancelled ?? "—", pctText: pct(data?.callPct.cancelled), change: change((r) => r.calls.cancelled, { lowerIsBetter: true }) }))}
                  {linked(serviceLink(null, true), k("rework"), card({ label: k("rework"), value: data?.calls.rework ?? "—", pctText: pct(data?.callPct.rework), change: change((r) => r.calls.rework, { lowerIsBetter: true }) }))}
                  {card({ label: k("ftf"), value: data?.calls.ftf ?? "—", pctText: pct(data?.callPct.ftf), note: data && data.calls.completed === 0 ? k("noCompletedYet") : k("ftfNote"), change: change((r) => r.calls.ftf) })}
                  {card({ label: k("resolutionRate"), value: pct(data?.resolvedWithinSlaPct), note: data ? k("resolutionRateNote", { hours: data.slaHours }) : undefined })}
                  {card({
                    label: k("spareCost"), value: data ? money(data.spareCost) : "—", pctText: pct(data?.spareCostPct), note: k("spareCostNote"),
                    warning: data && data.missingCostCount > 0 ? k("missingCost", { count: data.missingCostCount }) : undefined,
                    change: change((r) => r.spareCost, { money: true }),
                  })}
                </div>
              </Sub>

              <Sub title={k("sections.costByType")} hint={types?.unallocated ? k("unallocatedNote") : k("costByTypeHint")}>{typeTable("costs")}</Sub>
              <Sub title={k("sections.qualityByType")} hint={k("qualityByTypeHint")}>{typeTable("quality")}</Sub>
            </div>
          </Block>

          {/* ── 02 Product-wise ──────────────────────────────────────────────── */}
          <Block title={k("sections.byProduct")} hint={k("byProductHint")}>
            <div className="space-y-3">
              <div role="group" aria-label={k("view.label")} className="inline-flex rounded-lg border border-border bg-surface-alt p-0.5">
                {SERVICE_VIEWS.map((v) => (
                  <button
                    key={v}
                    type="button"
                    aria-pressed={view === v}
                    onClick={() => setView(v)}
                    className={cn("rounded-md px-3 py-1.5 text-xs font-medium transition-colors", view === v ? "bg-card text-text shadow-sm" : "text-text-muted hover:text-text")}
                  >
                    {k(`view.${v}`)}
                  </button>
                ))}
              </div>
              {bp.isError ? (
                <LoadFailed onRetry={() => bp.refetch()} />
              ) : (
                <DataTable
                  columns={columns}
                  rows={rows}
                  rowKey={(r) => r.key}
                  loading={bp.isLoading}
                  emptyMessage={t("reports.empty")}
                  onRowClick={(r) => { if (clickable(r)) setDrill(r) }}
                />
              )}
            </div>
          </Block>

          {/* ── 03 Resolution time & pending ageing ─────────────────────────── */}
          <Block title={k("sections.ageing")}>
            <div className="space-y-6">
              <Sub title={k("sections.completionAgeing")} hint={k("completionAgeingHint")}>{typeTable("ageing")}</Sub>
              <div className="grid grid-cols-1 gap-6 @4xl:grid-cols-[1fr_1.4fr]">
                <div className="grid grid-cols-1 content-start gap-4 @md:grid-cols-2 @4xl:grid-cols-1">
                  {card({ label: k("within2"), value: pct(types?.total.within2Pct), note: k("withinNote"), loading: dl })}
                  {card({ label: k("within3"), value: pct(types?.total.within3Pct), note: k("withinNote"), loading: dl })}
                </div>
                <Sub title={k("sections.pendingAgeing")} hint={k("asOfNow")}>
                  {dq.isError ? <LoadFailed onRetry={() => dq.refetch()} /> : <PendingAgeingTable buckets={dash ? pendingAgeing(dash) : []} loading={dl} k={k} />}
                </Sub>
              </div>
            </div>
          </Block>

          {/* ── 04 Service type & contract ───────────────────────────────────── */}
          <Block title={k("sections.coverage")} hint={k("coverageHint")}>{typeTable("coverage")}</Block>

          {/* ── 07 Financial performance & growth ────────────────────────────── */}
          <Block title={k("sections.finance")}>
            <div className="space-y-8">
              {dq.isError ? <LoadFailed onRetry={() => dq.refetch()} /> : types && extras ? (
                <ServiceFinance total={types.total} rows={types.rows} extras={extras} labour={data?.labour ?? null} k={k} hidden={hiddenCost} />
              ) : null}

              <Sub title={compare.kind === "lastYear" ? k("sections.yoy") : k("sections.comparison")}>
                {!compared ? (
                  <p className="text-sm text-text-muted">{k("pickCompare")}</p>
                ) : (
                  <div className="overflow-x-auto rounded-xl border border-border">
                    <table className="w-full min-w-[420px] text-sm">
                      <thead className="bg-surface-alt text-xs text-text-muted">
                        <tr>
                          <th className="px-3 py-2.5 text-left font-medium">{k("cols.parameter")}</th>
                          <th className="px-3 py-2.5 text-right font-medium">{rangeLabel(compared, locale)}</th>
                          <th className="px-3 py-2.5 text-right font-medium">{rangeLabel(shownRange, locale)}</th>
                          <th className="px-3 py-2.5 text-right font-medium">{k("cols.growth")}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {cmp.map((r) => (
                          <tr key={r.key} className="border-t border-border">
                            <td className="px-3 py-2">{k(`compareRows.${r.key}`)}</td>
                            <td className={cn("px-3 py-2 text-text-muted", R)}>{pq.isLoading ? "…" : hideCmp(r.key) ? "—" : fmtCmp(r.prev, r.kind)}</td>
                            <td className={cn("px-3 py-2", R)}>{hideCmp(r.key) ? "—" : fmtCmp(r.cur, r.kind)}</td>
                            <td className={cn("px-3 py-2", R)}>{pq.isLoading ? "…" : hideCmp(r.key) ? "—" : <GrowthText g={r.growth} noData="—" lowerIsBetter={r.lowerIsBetter} />}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    {prevEmpty ? <p className="border-t border-border px-3 py-2 text-xs text-text-muted">{k("noDataIn", { range: rangeLabel(compared, locale) })}</p> : null}
                  </div>
                )}
              </Sub>

              <div className="min-w-0 rounded-xl border border-border bg-card p-5">
                <p className="mb-3 text-sm font-semibold text-text">{k("chartTitle")}</p>
                <SalesYoyChart months={monthly.data} loading={monthly.isLoading} failed={monthly.isError} onRetry={() => monthly.refetch()} textKey="reports.serviceOverview.chart" />
              </div>
            </div>
          </Block>

          <details className="rounded-xl border border-border bg-surface-alt/50 px-5 py-3 text-xs text-text-muted">
            <summary className="cursor-pointer select-none font-medium text-text">{k("howCalculated")}</summary>
            <ul className="mt-2 list-disc space-y-1.5 pl-4 leading-relaxed">
              <li>{k("footnote")}</li>
              <li>{k("typeNote")}</li>
              <li>{k("costSplitNote")}</li>
              <li>{k("speedNote")}</li>
              <li>{k("productNote")}</li>
              <li>{k("asOfNowNote")}</li>
              <li>{k("notYetNote")}</li>
            </ul>
          </details>
        </>
      )}

      <ServiceCategoryDrillDialog
        open={drill !== null}
        title={drill ? `${nameOf(drill)} — ${rangeLabel(shownRange, locale)}` : ""}
        brands={drill && byProduct ? drillRows(byProduct, drill.key) : []}
        cells={cells}
        onClose={() => setDrill(null)}
      />
    </div>
  )
}

function LoadFailed({ onRetry }: { onRetry: () => void }) {
  const { t } = useTranslation()
  return (
    <p className="text-sm text-danger">
      {t("reports.loadFailed")}{" "}
      <button type="button" className="underline" onClick={onRetry}>{t("common.retry")}</button>
    </p>
  )
}
