import { useState, type ReactNode } from "react"
import { useTranslation } from "react-i18next"
import { Link } from "react-router-dom"
import { ChevronRight } from "lucide-react"
import { DataTable, type DataTableColumn } from "@/components/shared/DataTable"
import { Skeleton } from "@/components/ui/skeleton"
import { useProfile } from "@/hooks/useProfile"
import { useSalesManagementReport, useSalesMonthlyRevenue } from "@/hooks/useReports"
import { getIstNow } from "@/lib/ist"
import { cn } from "@/lib/utils"
import { compareRange, defaultPeriodValue, downloadCsv, periodToRange, rangeLabel, toCsv, type CompareValue, type PeriodMode, type PeriodValue } from "@/services/reports"
import {
  avg, categoryRows, discountPct, formatRupees, marginRanking, pctOf, pillarRows, yoyRows,
  type CategoryRow, type Growth, type PillarRow, type SalesManagement,
} from "@/services/salesManagement"
import { PeriodFilter } from "./PeriodFilter"
import { CompareWithFilter } from "./CompareWithFilter"
import { ChangeLine } from "./ChangeLine"
import { SalesYoyChart } from "./SalesYoyChart"
import { SalesCategoryDrillDialog } from "./SalesCategoryDrillDialog"

const PERIOD_MODES: PeriodMode[] = ["day", "week", "month", "year", "range"]
const money = (v: number | null | undefined) => (v == null ? "—" : formatRupees(v))
const pct = (v: number | null | undefined) => (v == null ? "—" : `${v}%`)
const R = "text-right tabular-nums"
/** Units only mean something for Product and Spare; Service/AMC/Rent would just repeat the bills column. */
const HAS_UNITS = new Set(["product", "spare"])

/** "+25%" / "−5 pp" / "No data" / "—", green up, red down. */
function GrowthText({ g, noData }: { g: Growth; noData: string }) {
  if (g.kind === "noData") return <span className="text-text-muted">{noData}</span>
  if (g.kind === "none") return <span className="text-text-muted">—</span>
  const text = `${g.value > 0 ? "+" : ""}${g.value}${g.kind === "pp" ? " pp" : "%"}`
  return <span className={cn("font-semibold", g.value > 0 ? "text-success" : g.value < 0 ? "text-danger" : "text-text-muted")}>{text}</span>
}

function Block({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <section className="space-y-4" aria-label={title}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
        <h2 className="text-base font-semibold text-text">{title}</h2>
        {hint ? <p className="text-xs text-text-muted">{hint}</p> : null}
      </div>
      {children}
    </section>
  )
}

/** Summary card: label, big value with its % beside it, then one change line and at most one warning. */
function StatCard({ label, value, pctText, change, note, warning, loading, className }: {
  label: string; value: ReactNode; pctText?: string; change?: ReactNode; note?: ReactNode; warning?: ReactNode; loading: boolean; className?: string
}) {
  return (
    <div className={cn("flex h-full min-w-0 flex-col gap-1.5 rounded-xl border border-border bg-card p-5", className)}>
      <p className="truncate text-xs font-medium text-text-muted" title={label}>{label}</p>
      {loading ? (
        <Skeleton className="h-7 w-28" />
      ) : (
        <p className="flex flex-wrap items-baseline gap-x-2 tabular-nums">
          <span className="text-2xl font-bold text-text">{value}</span>
          {pctText ? <span className="rounded-full bg-surface-alt px-2 py-0.5 text-xs font-semibold text-text-muted">{pctText}</span> : null}
        </p>
      )}
      {!loading ? (
        <div className="space-y-1 text-xs leading-snug">
          {change}
          {note ? <p className="text-text-muted">{note}</p> : null}
          {warning ? <p className="text-warning">{warning}</p> : null}
        </div>
      ) : null}
    </div>
  )
}

/** Reports → Sales Management (owner 2026-12-09): revenue, profit, product performance, leakage and growth in one place. */
export function SalesManagementReportTab() {
  const { t, i18n } = useTranslation()
  const k = (key: string, opts?: Record<string, unknown>) => t(`reports.salesMgmt.${key}`, opts)
  const { data: profile } = useProfile()
  const orgId = profile?.org_id
  const [period, setPeriod] = useState<PeriodValue>(defaultPeriodValue())
  const range = periodToRange(period)
  const [compare, setCompare] = useState<CompareValue>({ kind: "lastYear" })
  const compared = compareRange(period, compare)
  const locale = i18n.language === "ta" ? "ta-IN" : "en-IN"

  const q = useSalesManagementReport(orgId, range)
  const pq = useSalesManagementReport(compared ? orgId : undefined, compared ?? range)
  const data = q.data
  const prev = compared ? pq.data : undefined
  const prevHasData = !!prev && prev.totals.invoices > 0
  /** Compared period loaded but empty (e.g. last year, before the shop's data starts): say so once, hide per-row growth. */
  const prevEmpty = !!compared && !!pq.data && !prevHasData
  const showGrowth = !!compared && !prevEmpty
  const today = getIstNow().date
  const asOf = range.to < today ? range.to : today
  const shownRange = { from: range.from, to: asOf }
  const monthly = useSalesMonthlyRevenue(orgId, asOf, 6)
  const [drill, setDrill] = useState<CategoryRow | null>(null)
  const costs = !!data?.canSeeCosts
  const masterOnly = data && !costs ? k("masterOnly") : undefined

  /** Short change line under a card: "▲ 25% (₹27,84,000)"; the compared range is stated once under the filter. */
  const change = (pick: (r: SalesManagement) => number | null, isMoney = true) => {
    if (!data || !compared) return null
    if (prevEmpty) return null
    return (
      <ChangeLine
        cur={pick(data)}
        prev={prev ? pick(prev) : undefined}
        compared={compared}
        format={isMoney ? formatRupees : String}
        loading={pq.isLoading}
        failed={pq.isError}
        onRetry={() => pq.refetch()}
        short
      />
    )
  }
  const growthOf = (cur: number, p: number | null): Growth =>
    !prevHasData ? { kind: "noData" } : p == null || p === 0 ? { kind: "none" } : { kind: "pct", value: Math.round(((cur - p) / Math.abs(p)) * 1000) / 10 }
  const bold = (isTotal: boolean | undefined, node: ReactNode) => (isTotal ? <span className="font-bold">{node}</span> : node)
  const missingMark = (count: number, key: string) =>
    costs && count > 0 ? <span className="ml-1 text-warning" title={k(key, { count })} aria-label={k(key, { count })}>*</span> : null

  // ── pillar table ────────────────────────────────────────────────────────
  type PRow = PillarRow & { isTotal?: boolean }
  const pillars: PRow[] = data
    ? [
        ...pillarRows(data),
        {
          pillar: "product", isTotal: true, revenue: data.totals.revenue, bills: data.totals.invoices, qty: 0, uncoveredBills: 0,
          grossMargin: data.totals.grossMargin, avgBill: avg(data.totals.revenue, data.totals.invoices), qtyAvg: null,
          contribution: data.totals.revenue > 0 ? 100 : null,
        },
      ]
    : []
  const prevPillar = (r: PRow) => (prev ? (r.isTotal ? prev.totals.revenue : prev.pillars.find((p) => p.pillar === r.pillar)?.revenue ?? null) : null)
  const growthCol = <T,>(prevOf: (r: T) => number | null, curOf: (r: T) => number, isTotal: (r: T) => boolean): DataTableColumn<T>[] =>
    showGrowth && compared
      ? [{
          key: "growth", header: k("cols.growth"), className: R,
          render: (r) => {
            const p = prevOf(r)
            return bold(isTotal(r), (
              <span className="block leading-tight" title={prevHasData && p != null ? `${rangeLabel(compared, locale)}: ${formatRupees(p)}` : undefined}>
                <GrowthText g={growthOf(curOf(r), p)} noData={k("noData")} />
                {prevHasData && p != null ? <span className="block text-[11px] font-normal text-text-muted">{formatRupees(p)}</span> : null}
              </span>
            ))
          },
        }]
      : []
  const pillarCols: DataTableColumn<PRow>[] = [
    { key: "pillar", header: k("cols.pillar"), render: (r) => bold(r.isTotal, r.isTotal ? k("total") : k(`pillar.${r.pillar}`)) },
    { key: "revenue", header: k("cols.revenue"), className: R, render: (r) => bold(r.isTotal, money(r.revenue)) },
    { key: "contribution", header: k("cols.share"), className: R, render: (r) => bold(r.isTotal, pct(r.contribution)) },
    { key: "bills", header: k("cols.bills"), className: R, render: (r) => bold(r.isTotal, r.bills) },
    { key: "avgBill", header: k("cols.avgBill"), className: R, render: (r) => bold(r.isTotal, money(r.avgBill)) },
    { key: "qty", header: k("cols.qtySold"), className: R, render: (r) => (HAS_UNITS.has(r.pillar) && !r.isTotal ? r.qty : <span className="text-text-muted">—</span>) },
    { key: "qtyAvg", header: k("cols.perUnit"), className: R, render: (r) => (HAS_UNITS.has(r.pillar) && !r.isTotal ? money(r.qtyAvg) : <span className="text-text-muted">—</span>) },
    { key: "gm", header: k("cols.gm"), className: R, render: (r) => bold(r.isTotal, <>{pct(r.grossMargin)}{r.isTotal ? null : missingMark(r.uncoveredBills, "billsMissingCost")}</>) },
    ...growthCol<PRow>(prevPillar, (r) => r.revenue, (r) => !!r.isTotal),
  ]

  // ── category table ──────────────────────────────────────────────────────
  type CRow = CategoryRow & { isTotal?: boolean }
  const productPillar = data?.pillars.find((p) => p.pillar === "product")
  const catRows = data ? categoryRows(data) : []
  const cats: CRow[] = data
    ? [
        ...catRows,
        {
          key: "total", id: null, name: null, kind: "category", isTotal: true,
          qty: catRows.reduce((s, c) => s + c.qty, 0), revenue: productPillar?.revenue ?? 0,
          avgValue: null, share: pctOf(productPillar?.revenue ?? 0, data.totals.revenue), grossMargin: productPillar?.grossMargin ?? null, missingCostLines: 0,
        },
      ]
    : []
  const prevCats = prev ? categoryRows(prev) : []
  const prevCat = (r: CRow) => (!prev ? null : r.isTotal ? prev.pillars.find((p) => p.pillar === "product")?.revenue ?? null : prevCats.find((c) => c.key === r.key)?.revenue ?? 0)
  const catName = (r: CRow) => (r.isTotal ? k("total") : r.kind === "other" ? k("otherItems") : r.kind === "uncategorised" ? k("uncategorised") : r.name)
  const clickable = (r: CRow) => !r.isTotal && r.kind !== "other"
  const catCols: DataTableColumn<CRow>[] = [
    {
      key: "name", header: k("cols.category"),
      render: (r) => bold(r.isTotal, clickable(r)
        ? <span className="inline-flex items-center gap-1 font-medium text-accent">{catName(r)}<ChevronRight className="size-3.5 opacity-60" aria-hidden /></span>
        : <span className={cn(r.kind === "other" && "text-text-muted")}>{catName(r)}</span>),
    },
    { key: "qty", header: k("cols.qty"), className: R, render: (r) => bold(r.isTotal, r.kind === "other" ? "—" : r.qty) },
    { key: "revenue", header: k("cols.revenue"), className: R, render: (r) => bold(r.isTotal, money(r.revenue)) },
    { key: "avgValue", header: k("cols.avgValue"), className: R, render: (r) => bold(r.isTotal, money(r.isTotal ? avg(r.revenue, r.qty) : r.avgValue)) },
    { key: "share", header: k("cols.share"), className: R, render: (r) => bold(r.isTotal, pct(r.share)) },
    { key: "gm", header: k("cols.gm"), className: R, render: (r) => bold(r.isTotal, <>{pct(r.grossMargin)}{missingMark(r.missingCostLines, "linesMissingCost")}</>) },
    ...growthCol<CRow>(prevCat, (r) => r.revenue, (r) => !!r.isTotal),
  ]

  const ranking = data ? marginRanking(data.products) : { high: [], low: [] }
  const yoy = data ? yoyRows(data, prev) : []
  const L = data?.leakage

  function handleExport() {
    if (!data) return
    const rows: (string | number | null)[][] = [
      ...pillarRows(data).map((p) => [k("csv.pillar"), k(`pillar.${p.pillar}`), p.revenue, p.bills, p.qty, p.contribution, p.grossMargin]),
      [k("csv.pillar"), k("total"), data.totals.revenue, data.totals.invoices, null, data.totals.revenue > 0 ? 100 : null, data.totals.grossMargin],
      ...catRows.map((c) => [k("csv.category"), catName(c), c.revenue, null, c.qty, c.share, c.grossMargin]),
    ]
    const csv = toCsv([k("csv.section"), k("csv.name"), k("cols.revenue"), k("cols.bills"), k("cols.qty"), k("cols.share"), k("cols.gm")], rows)
    downloadCsv(`sales-management_${range.from}_${range.to}.csv`, csv)
  }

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
          <Block title={k("sections.headline")} hint={k("exGst")}>
            {/* 1 column on a phone; 2 (revenue across both) in a narrow panel; 3 sales cards over 2 wider profit cards when there is room */}
            <div className="grid grid-cols-1 gap-4 @md:grid-cols-2 @4xl:grid-cols-6">
              <StatCard className="@md:col-span-2" label={k("revenue")} value={money(data?.totals.revenue)} change={change((r) => r.totals.revenue)} loading={q.isLoading} />
              <StatCard className="@4xl:col-span-2" label={k("invoices")} value={data?.totals.invoices ?? "—"} change={change((r) => r.totals.invoices, false)} loading={q.isLoading} />
              <StatCard className="@4xl:col-span-2" label={k("avgInvoice")} value={money(data?.totals.avgInvoice)} change={change((r) => r.totals.avgInvoice)} loading={q.isLoading} />
              <StatCard
                className="@4xl:col-span-3"
                label={k("grossProfit")} loading={q.isLoading}
                value={costs ? money(data?.totals.grossProfit) : "—"} pctText={costs ? pct(data?.totals.grossMargin) : undefined}
                change={costs ? change((r) => r.totals.grossProfit) : undefined} note={masterOnly}
                warning={costs && data && data.totals.uncoveredBills > 0
                  ? k("costCoverage", { covered: formatRupees(data.totals.coveredRevenue ?? 0), total: formatRupees(data.totals.revenue), count: data.totals.uncoveredBills })
                  : undefined}
              />
              <StatCard
                className="@4xl:col-span-3"
                label={k("netProfit")} loading={q.isLoading}
                value={costs ? money(data?.totals.netProfit) : "—"} pctText={costs ? pct(data?.totals.netMargin) : undefined}
                change={costs ? change((r) => r.totals.netProfit) : undefined}
                note={masterOnly ?? (data ? k("netNote", { expenses: formatRupees(data.totals.expenses ?? 0) }) : undefined)}
              />
            </div>
          </Block>

          <Block title={k("sections.pillars")}>
            <DataTable columns={pillarCols} rows={pillars} rowKey={(r) => (r.isTotal ? "total" : r.pillar)} loading={q.isLoading} emptyMessage={t("reports.empty")} skeletonRowCount={6} />
          </Block>

          <Block title={k("sections.categories")} hint={k("categoryHint")}>
            <DataTable
              columns={catCols}
              rows={cats}
              rowKey={(r) => r.key}
              loading={q.isLoading}
              emptyMessage={t("reports.empty")}
              onRowClick={(r) => { if (clickable(r)) setDrill(r) }}
            />
          </Block>

          {costs ? (
            <Block title={k("sections.ranking")}>
              {ranking.high.length === 0 ? (
                <p className="rounded-xl border border-dashed border-border p-4 text-sm text-text-muted">{k("rankingEmpty")}</p>
              ) : (
                <div className="grid gap-4 @3xl:grid-cols-2">
                  {(["high", "low"] as const).map((side) => (
                    <div key={side} className="rounded-xl border border-border bg-card p-5">
                      <p className="mb-3 text-xs font-semibold text-text-muted">{k(`ranking.${side}`)}</p>
                      {ranking[side].length === 0 ? (
                        <p className="text-xs text-text-muted">{k("ranking.notEnough")}</p>
                      ) : (
                        <ol className="space-y-2 text-sm">
                          {ranking[side].map((p, i) => (
                            <li key={p.productId} className="flex items-baseline justify-between gap-3">
                              <span className="min-w-0 truncate">
                                <span className="text-text-muted">{i + 1}. </span>{p.name}
                                {p.brand || p.model ? <span className="text-xs text-text-muted"> · {[p.brand, p.model].filter(Boolean).join(" ")}</span> : null}
                              </span>
                              <span className="flex shrink-0 items-baseline gap-2 tabular-nums">
                                <span className="text-xs text-text-muted">{formatRupees(p.revenue)}</span>
                                <span className={cn("w-12 text-right font-semibold", side === "high" ? "text-success" : "text-danger")}>{p.grossMargin}%</span>
                              </span>
                            </li>
                          ))}
                        </ol>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </Block>
          ) : null}

          <Block title={k("sections.leakage")}>
            <div className="grid grid-cols-1 gap-4 @md:grid-cols-2 @6xl:grid-cols-4">
              <StatCard
                label={k("discount")} loading={q.isLoading} value={money(L?.discount)}
                pctText={L && data ? pct(discountPct(L.discount, data.totals.revenue)) : undefined}
                note={L ? k("discountSub", { count: L.discountedBills }) : undefined} change={change((r) => r.leakage.discount)}
              />
              <StatCard
                label={k("giftCost")} loading={q.isLoading} value={costs ? money(L?.giftCost) : "—"}
                pctText={costs && L && data ? pct(pctOf(L.giftCost, data.totals.revenue)) : undefined}
                note={masterOnly ?? (L ? k("giftSub", { count: L.gifts }) : undefined)}
                warning={costs && L && L.giftsMissingCost > 0 ? k("giftsMissingCost", { count: L.giftsMissingCost }) : undefined}
              />
              <StatCard
                label={k("returns")} loading={q.isLoading} value={money(L?.returnValue)}
                pctText={L && data ? pct(pctOf(L.returnValue, data.totals.revenue)) : undefined}
                note={L ? k("returnSub", { count: L.returns }) : undefined} change={change((r) => r.leakage.returnValue)}
              />
              <StatCard
                label={k("outstanding")} loading={q.isLoading} value={costs ? money(L?.outstanding) : "—"}
                note={masterOnly ?? (L ? k("outstandingSub", { bills: L.outstandingBills ?? 0, customers: L.outstandingCustomers ?? 0 }) : undefined)}
                warning={costs && L && (L.overdue ?? 0) > 0 ? k("overdueShort", { value: formatRupees(L.overdue ?? 0) }) : undefined}
                change={costs ? <Link to="/admin/accounts/outstanding" className="font-medium text-accent underline-offset-2 hover:underline">{k("openOutstanding")}</Link> : undefined}
              />
            </div>
          </Block>

          <Block title={compare.kind === "lastYear" ? k("sections.yoy") : k("sections.comparison")}>
            <div className="grid gap-6 @7xl:grid-cols-2">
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
                      {yoy.map((r) => (
                        <tr key={r.key} className={cn("border-t border-border", r.key === "revenue" && "font-semibold")}>
                          <td className="px-3 py-2">{k(`yoy.${r.key}`)}</td>
                          <td className={cn("px-3 py-2 text-text-muted", R)}>{pq.isLoading ? "…" : r.percent ? pct(r.prev) : money(r.prev)}</td>
                          <td className={cn("px-3 py-2", R)}>{r.percent ? pct(r.cur) : money(r.cur)}</td>
                          <td className={cn("px-3 py-2", R)}>{pq.isLoading ? "…" : <GrowthText g={r.growth} noData="—" />}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {prevEmpty ? <p className="border-t border-border px-3 py-2 text-xs text-text-muted">{k("noDataIn", { range: rangeLabel(compared, locale) })}</p> : null}
                </div>
              )}
              <div className="min-w-0 rounded-xl border border-border bg-card p-5">
                <p className="mb-3 text-sm font-semibold text-text">{k("chart.title")}</p>
                <SalesYoyChart months={monthly.data} loading={monthly.isLoading} failed={monthly.isError} onRetry={() => monthly.refetch()} />
              </div>
            </div>
          </Block>

          <details className="rounded-xl border border-border bg-surface-alt/50 px-5 py-3 text-xs text-text-muted">
            <summary className="cursor-pointer select-none font-medium text-text">{k("howCalculated")}</summary>
            <ul className="mt-2 list-disc space-y-1.5 pl-4 leading-relaxed">
              <li>{k("footnote")}</li>
              <li>{k("pillarNote")}</li>
              <li>{k("categoryNote")}</li>
              {costs && data && data.totals.uncoveredBills > 0 ? <li className="text-warning">{k("costMissing", { count: data.totals.uncoveredBills, value: formatRupees(data.totals.uncoveredRevenue) })}</li> : null}
            </ul>
          </details>
        </>
      )}

      <SalesCategoryDrillDialog
        orgId={orgId}
        range={range}
        categoryId={drill ? drill.id : undefined}
        title={drill ? `${catName(drill)} — ${rangeLabel(shownRange, locale)}` : ""}
        totalRevenue={data?.totals.revenue ?? 0}
        onClose={() => setDrill(null)}
      />
    </div>
  )
}
