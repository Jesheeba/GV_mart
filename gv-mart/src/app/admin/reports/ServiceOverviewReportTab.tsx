import { useState, type ReactNode } from "react"
import { useTranslation } from "react-i18next"
import { Link } from "react-router-dom"
import { ChevronRight } from "lucide-react"
import { DataTable, type DataTableColumn } from "@/components/shared/DataTable"
import { useProfile } from "@/hooks/useProfile"
import { useServiceByProduct, useServiceOverviewReport } from "@/hooks/useReports"
import { getIstNow } from "@/lib/ist"
import { cn } from "@/lib/utils"
import { compareRange, defaultPeriodValue, downloadCsv, periodToRange, rangeLabel, toCsv, type CompareValue, type PeriodMode, type PeriodValue } from "@/services/reports"
import type { ServiceOverview } from "@/services/reportMappers"
import { formatRupees, growth, type Growth } from "@/services/salesManagement"
import { categoryRows, comparisonRows, drillRows, totalRow, type ServiceCategoryRow, type ServiceMetrics } from "@/services/serviceManagement"
import { PeriodFilter } from "./PeriodFilter"
import { CompareWithFilter } from "./CompareWithFilter"
import { ChangeLine } from "./ChangeLine"
import { Block, GrowthText, StatCard } from "./ReportTiles"
import { ServiceCategoryDrillDialog } from "./ServiceCategoryDrillDialog"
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

type TRow = ServiceMetrics & { key: string; kind: ServiceCategoryRow["kind"] | "total"; id: string | null; name: string | null }

/**
 * Reports → Service (owner 2026-12-11): the Service Overview figures in the Sales Management layout — period +
 * Compare With, cards with change lines, a product-category table (calls / money / types & speed) with brand → model
 * drill, and a comparison table. Every figure keeps its 2026-12-07 definition (report_service_overview).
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
  const shownRange = { from: range.from, to: range.to < today ? range.to : today }

  const q = useServiceOverviewReport(orgId, range)
  const pq = useServiceOverviewReport(compared ? orgId : undefined, compared ?? range)
  const bp = useServiceByProduct(orgId, range)
  const pbp = useServiceByProduct(compared ? orgId : undefined, compared ?? range)
  const data = q.data
  const prev = compared ? pq.data : undefined
  const prevHasData = !!prev && (prev.calls.total > 0 || prev.bills > 0)
  const prevEmpty = !!compared && !!pq.data && !prevHasData
  const showGrowth = !!compared && !prevEmpty
  const [view, setView] = useState<ServiceView>("calls")
  const [drill, setDrill] = useState<TRow | null>(null)

  const masterOnly = data && !data.canSeeCosts ? k("masterOnly") : undefined
  const resolution = (h: number | null | undefined) =>
    h == null ? "—" : h < 48 ? k("hours", { n: h }) : k("days", { n: Math.round((h / 24) * 10) / 10 })

  /** Short change line under a card; Pending/Overdue get none (they are "as of now" states). */
  const change = (pick: (r: ServiceOverview) => number | null, opts: { money?: boolean; hours?: boolean; lowerIsBetter?: boolean } = {}) => {
    if (!data || !compared || prevEmpty) return null
    return (
      <ChangeLine
        cur={pick(data)}
        prev={prev ? pick(prev) : undefined}
        compared={compared}
        format={opts.money ? formatRupees : opts.hours ? (n) => resolution(n) : String}
        loading={pq.isLoading}
        failed={pq.isError}
        onRetry={() => pq.refetch()}
        lowerIsBetter={opts.lowerIsBetter}
        short
      />
    )
  }
  const card = (p: { label: string; value: ReactNode; pctText?: string; change?: ReactNode; note?: ReactNode; warning?: ReactNode; className?: string }) => (
    <StatCard {...p} value={data ? p.value : "—"} pctText={data && p.pctText !== "—" ? p.pctText : undefined} loading={q.isLoading} />
  )

  // ── product-category table ──────────────────────────────────────────────
  const cells = viewCells(view, k, resolution)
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

  const cmp = data ? comparisonRows(data, prev) : []
  const fmtCmp = (v: number | null, kind: string) => (v == null ? "—" : kind === "money" ? formatRupees(v) : kind === "pct" ? `${v}%` : kind === "hours" ? resolution(v) : String(v))

  function handleExport() {
    if (!data) return
    const out: (string | number | null)[][] = [...exportRows(data, k)]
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
        <p className="text-sm text-danger">
          {t("reports.loadFailed")}{" "}
          <button type="button" className="underline" onClick={() => q.refetch()}>{t("common.retry")}</button>
        </p>
      ) : (
        <>
          <Block title={k("sections.revenue")}>
            <div className="grid grid-cols-1 gap-4 @md:grid-cols-2 @4xl:grid-cols-3">
              {card({ label: k("revenue"), value: money(data?.revenue), note: data ? k("billsCount", { count: data.bills }) : undefined, change: change((r) => r.revenue, { money: true }) })}
              {card({ label: k("avgCallValue"), value: money(data?.avgCallValue), note: data && data.bills === 0 ? k("noBillsYet") : k("avgCallValueNote"), change: change((r) => r.avgCallValue, { money: true }) })}
              {card({ label: k("grossProfit"), value: money(data?.grossProfit), pctText: pct(data?.grossMarginPct), note: k("grossProfitNote"), change: change((r) => r.grossProfit, { money: true }) })}
              {card({
                label: k("netProfit"), value: data?.canSeeCosts ? money(data.netProfit) : "—", pctText: data?.canSeeCosts ? pct(data.netMarginPct) : undefined,
                note: masterOnly ?? (data ? k("netProfitNote", { costs: formatRupees(data.operatingCosts ?? 0) }) : undefined),
                change: data?.canSeeCosts ? change((r) => r.netProfit, { money: true }) : undefined,
              })}
              {card({
                label: k("spareCost"), value: money(data?.spareCost), pctText: pct(data?.spareCostPct), note: k("spareCostNote"),
                warning: data && data.missingCostCount > 0 ? k("missingCost", { count: data.missingCostCount }) : undefined,
                change: change((r) => r.spareCost, { money: true }),
              })}
              {card({
                label: k("avgCostPerCall"), value: data?.canSeeCosts ? money(data.avgCostPerCall) : "—",
                note: masterOnly ?? (data && data.calls.completed === 0 ? k("noCompletedYet") : k("avgCostPerCallNote")),
                change: data?.canSeeCosts ? change((r) => r.avgCostPerCall, { money: true, lowerIsBetter: true }) : undefined,
              })}
            </div>
          </Block>

          <Block title={k("sections.calls")}>
            <div className="grid grid-cols-1 gap-4 @md:grid-cols-2 @4xl:grid-cols-4">
              {card({ label: k("totalCalls"), value: data?.calls.total ?? "—", change: change((r) => r.calls.total),
                note: data && (data.calls.converted > 0 || data.calls.notYetDue > 0) ? k("totalCallsNote", { converted: data.calls.converted, notYetDue: data.calls.notYetDue }) : undefined })}
              {linked(serviceLink("completed"), k("completed"), card({ label: k("completed"), value: data?.calls.completed ?? "—", pctText: pct(data?.callPct.completed), change: change((r) => r.calls.completed) }))}
              {linked(serviceLink("pending"), k("pending"), card({ label: k("pending"), value: data?.calls.pending ?? "—", pctText: pct(data?.callPct.pending), note: compared ? k("asOfNow") : undefined }))}
              {linked(serviceLink("overdue"), k("overdue"), card({ label: k("overdue"), value: data?.calls.overdue ?? "—", pctText: pct(data?.callPct.overdue), note: compared ? k("asOfNow") : undefined }))}
              {linked(serviceLink("cancelled"), k("cancelled"), card({ label: k("cancelled"), value: data?.calls.cancelled ?? "—", pctText: pct(data?.callPct.cancelled), change: change((r) => r.calls.cancelled, { lowerIsBetter: true }) }))}
              {linked(serviceLink(null, true), k("rework"), card({ label: k("rework"), value: data?.calls.rework ?? "—", pctText: pct(data?.callPct.rework), change: change((r) => r.calls.rework, { lowerIsBetter: true }) }))}
              {card({ label: k("ftf"), value: data?.calls.ftf ?? "—", pctText: pct(data?.callPct.ftf), note: data && data.calls.completed === 0 ? k("noCompletedYet") : k("ftfNote"), change: change((r) => r.calls.ftf) })}
              {card({ label: k("resolutionRate"), value: pct(data?.resolvedWithinSlaPct), note: data ? k("resolutionRateNote", { hours: data.slaHours }) : undefined })}
            </div>
          </Block>

          <Block title={k("sections.contracts")}>
            <div className="grid grid-cols-1 gap-4 @md:grid-cols-3">
              {card({ label: k("amcCalls"), value: data?.calls.amc ?? "—", pctText: pct(data?.callPct.amc), change: change((r) => r.calls.amc) })}
              {card({ label: k("warrantyCalls"), value: data?.calls.warranty ?? "—", pctText: pct(data?.callPct.warranty), change: change((r) => r.calls.warranty) })}
              {card({ label: k("paidCalls"), value: data?.calls.paid ?? "—", pctText: pct(data?.callPct.paid), change: change((r) => r.calls.paid),
                note: data && data.calls.otherTypes > 0 ? k("otherTypesNote", { count: data.calls.otherTypes }) : undefined })}
            </div>
          </Block>

          <Block title={k("sections.charges")}>
            <div className="grid grid-cols-1 gap-4 @md:grid-cols-3">
              {card({ label: k("discount"), value: money(data?.discount), pctText: pct(data?.discountPct), note: k("discountNote"), change: change((r) => r.discount, { money: true, lowerIsBetter: true }) })}
              {card({ label: k("labour"), value: money(data?.labour), note: k("labourNote"), change: change((r) => r.labour, { money: true }) })}
              {card({ label: k("avgResolutionTime"), value: resolution(data?.avgResolutionHours), note: k("avgResolutionTimeNote"), change: change((r) => r.avgResolutionHours, { hours: true, lowerIsBetter: true }) })}
            </div>
          </Block>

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
                <p className="text-sm text-danger">
                  {t("reports.loadFailed")}{" "}
                  <button type="button" className="underline" onClick={() => bp.refetch()}>{t("common.retry")}</button>
                </p>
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

          <Block title={compare.kind === "lastYear" ? k("sections.yoy") : k("sections.comparison")}>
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
                        <td className={cn("px-3 py-2 text-text-muted", R)}>{pq.isLoading ? "…" : fmtCmp(r.prev, r.kind)}</td>
                        <td className={cn("px-3 py-2", R)}>{r.key === "netProfit" && !data?.canSeeCosts ? "—" : fmtCmp(r.cur, r.kind)}</td>
                        <td className={cn("px-3 py-2", R)}>{pq.isLoading ? "…" : <GrowthText g={r.growth} noData="—" lowerIsBetter={r.lowerIsBetter} />}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {prevEmpty ? <p className="border-t border-border px-3 py-2 text-xs text-text-muted">{k("noDataIn", { range: rangeLabel(compared, locale) })}</p> : null}
              </div>
            )}
          </Block>

          <details className="rounded-xl border border-border bg-surface-alt/50 px-5 py-3 text-xs text-text-muted">
            <summary className="cursor-pointer select-none font-medium text-text">{k("howCalculated")}</summary>
            <ul className="mt-2 list-disc space-y-1.5 pl-4 leading-relaxed">
              <li>{k("footnote")}</li>
              <li>{k("productNote")}</li>
              <li>{k("asOfNowNote")}</li>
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
