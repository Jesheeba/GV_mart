import { useState, type ReactNode } from "react"
import { useTranslation } from "react-i18next"
import { Link } from "react-router-dom"
import { DataTable, type DataTableColumn } from "@/components/shared/DataTable"
import { useProfile } from "@/hooks/useProfile"
import { useSalesManagementReport, useSalesMonthlyRevenue } from "@/hooks/useReports"
import { getIstNow } from "@/lib/ist"
import { formatCurrency } from "@/lib/sale-calc"
import { cn } from "@/lib/utils"
import { compareRange, defaultPeriodValue, downloadCsv, periodToRange, rangeLabel, toCsv, type CompareValue, type PeriodMode, type PeriodValue } from "@/services/reports"
import {
  avg, categoryRows, discountPct, marginRanking, pctOf, pillarRows, yoyRows,
  type CategoryRow, type Growth, type PillarRow, type SalesManagement,
} from "@/services/salesManagement"
import { PeriodFilter } from "./PeriodFilter"
import { CompareWithFilter } from "./CompareWithFilter"
import { ChangeLine } from "./ChangeLine"
import { MiniTile, Section } from "./ReportTiles"
import { SalesYoyChart } from "./SalesYoyChart"
import { SalesCategoryDrillDialog } from "./SalesCategoryDrillDialog"

const PERIOD_MODES: PeriodMode[] = ["day", "week", "month", "year", "range"]
const money = (v: number | null | undefined) => (v == null ? "—" : formatCurrency(v))
const pct = (v: number | null | undefined) => (v == null ? "—" : `${v}%`)
const R = "text-right tabular-nums"

/** "+25%" / "−5 pp" / "No data" / "—", green up, red down. */
function GrowthText({ g, noData }: { g: Growth; noData: string }) {
  if (g.kind === "noData") return <span className="text-text-muted">{noData}</span>
  if (g.kind === "none") return <span className="text-text-muted">—</span>
  const text = `${g.value > 0 ? "+" : ""}${g.value}${g.kind === "pp" ? " pp" : "%"}`
  return <span className={cn("font-semibold", g.value > 0 ? "text-success" : g.value < 0 ? "text-danger" : "text-text-muted")}>{text}</span>
}

function SubSection({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="space-y-2" aria-label={title}>
      <div className="flex items-center gap-3">
        <h2 className="text-sm font-semibold text-text">{title}</h2>
        <span className="h-px flex-1 bg-border" aria-hidden />
        {action}
      </div>
      {children}
    </section>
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
  const today = getIstNow().date
  const asOf = range.to < today ? range.to : today
  const monthly = useSalesMonthlyRevenue(orgId, asOf, 6)
  const [drill, setDrill] = useState<CategoryRow | null>(null)

  const masterOnly = data && !data.canSeeCosts ? k("masterOnly") : undefined
  /** Change line under a tile; when the compared period had no bills: "No sales recorded in …". */
  const change = (pick: (r: SalesManagement) => number | null, isMoney = true) => {
    if (!data || !compared) return null
    if (pq.data && !prevHasData) return <span className="mt-0.5 block text-text-muted">{k("noDataIn", { range: rangeLabel(compared, locale) })}</span>
    return (
      <ChangeLine
        cur={pick(data)}
        prev={prev ? pick(prev) : undefined}
        compared={compared}
        format={isMoney ? formatCurrency : String}
        loading={pq.isLoading}
        failed={pq.isError}
        onRetry={() => pq.refetch()}
      />
    )
  }
  const tile = (props: { label: string; value: ReactNode; pctText?: string; sub?: ReactNode }) => (
    <MiniTile label={props.label} value={data ? props.value : "—"} pct={data ? props.pctText : undefined} sub={data ? props.sub : undefined} loading={q.isLoading} wrap />
  )
  const warn = (text: string) => <span className="block text-warning">{text}</span>

  // ── pillar table ────────────────────────────────────────────────────────
  type PRow = PillarRow & { isTotal?: boolean; netMargin?: number | null }
  const pillars: PRow[] = data
    ? [
        ...pillarRows(data),
        {
          pillar: "product", isTotal: true, revenue: data.totals.revenue, bills: data.totals.invoices, qty: 0, uncoveredBills: data.totals.uncoveredBills,
          grossMargin: data.totals.grossMargin, netMargin: data.totals.netMargin, avgBill: avg(data.totals.revenue, data.totals.invoices), qtyAvg: null,
          contribution: data.totals.revenue > 0 ? 100 : null,
        },
      ]
    : []
  const prevPillar = (r: PRow) => (prev ? (r.isTotal ? prev.totals.revenue : prev.pillars.find((p) => p.pillar === r.pillar)?.revenue ?? null) : null)
  const bold = (r: { isTotal?: boolean }, node: ReactNode) => (r.isTotal ? <span className="font-bold">{node}</span> : node)
  /** One "vs compared" column (docx: previous value + growth): growth on top, the compared value under it. */
  const compareCols = <T,>(prevOf: (r: T) => number | null, curOf: (r: T) => number, isTotal: (r: T) => boolean): DataTableColumn<T>[] =>
    compared
      ? [
          {
            key: "vs", header: k("cols.growth"), className: R,
            render: (r) => {
              const p = prevOf(r)
              const g: Growth = !prevHasData ? { kind: "noData" } : p == null || p === 0 ? { kind: "none" } : { kind: "pct", value: Math.round(((curOf(r) - p) / Math.abs(p)) * 1000) / 10 }
              return bold({ isTotal: isTotal(r) }, (
                <span className="block leading-tight">
                  <GrowthText g={g} noData={k("noData")} />
                  {prevHasData && p != null ? <span className="block text-[11px] font-normal text-text-muted">{formatCurrency(p)}</span> : null}
                </span>
              ))
            },
          },
        ]
      : []
  const pillarCols: DataTableColumn<PRow>[] = [
    { key: "pillar", header: k("cols.pillar"), render: (r) => bold(r, r.isTotal ? k("total") : k(`pillar.${r.pillar}`)) },
    { key: "revenue", header: k("cols.revenue"), className: R, render: (r) => bold(r, money(r.revenue)) },
    { key: "bills", header: k("cols.bills"), className: R, render: (r) => bold(r, r.bills) },
    { key: "avgBill", header: k("cols.avgBill"), className: R, render: (r) => bold(r, money(r.avgBill)) },
    { key: "qty", header: k("cols.qtySold"), className: R, render: (r) => bold(r, r.isTotal ? "—" : r.qty) },
    { key: "qtyAvg", header: k("cols.qtyAvg"), className: R, render: (r) => bold(r, money(r.qtyAvg)) },
    { key: "contribution", header: k("cols.contribution"), className: R, render: (r) => bold(r, pct(r.contribution)) },
    {
      key: "gm", header: k("cols.gm"), className: R,
      render: (r) => bold(r, <>{pct(r.grossMargin)}{data?.canSeeCosts && r.uncoveredBills > 0 && !r.isTotal ? <span className="ml-1 text-warning" title={k("billsMissingCost", { count: r.uncoveredBills })}>*</span> : null}</>),
    },
    { key: "nm", header: k("cols.nm"), className: R, render: (r) => bold(r, r.isTotal ? pct(r.netMargin) : "—") },
    ...compareCols<PRow>(prevPillar, (r) => r.revenue, (r) => !!r.isTotal),
  ]

  // ── category table ──────────────────────────────────────────────────────
  type CRow = CategoryRow & { isTotal?: boolean }
  const productPillar = data?.pillars.find((p) => p.pillar === "product")
  const cats: CRow[] = data
    ? [
        ...categoryRows(data),
        {
          key: "total", id: null, name: null, kind: "category", isTotal: true,
          qty: categoryRows(data).reduce((s, c) => s + c.qty, 0), revenue: productPillar?.revenue ?? 0,
          avgValue: null, share: pctOf(productPillar?.revenue ?? 0, data.totals.revenue), grossMargin: productPillar?.grossMargin ?? null, missingCostLines: 0,
        },
      ]
    : []
  const prevCats = prev ? categoryRows(prev) : []
  const prevCat = (r: CRow) => (!prev ? null : r.isTotal ? prev.pillars.find((p) => p.pillar === "product")?.revenue ?? null : prevCats.find((c) => c.key === r.key)?.revenue ?? 0)
  const catName = (r: CRow) => (r.isTotal ? k("total") : r.kind === "other" ? k("otherItems") : r.kind === "uncategorised" ? k("uncategorised") : r.name)
  const catCols: DataTableColumn<CRow>[] = [
    { key: "name", header: k("cols.category"), render: (r) => bold(r, <span className={cn(!r.isTotal && r.kind !== "other" && "text-accent underline-offset-2 hover:underline")}>{catName(r)}</span>) },
    { key: "qty", header: k("cols.qty"), className: R, render: (r) => bold(r, r.kind === "other" ? "—" : r.qty) },
    { key: "revenue", header: k("cols.revenue"), className: R, render: (r) => bold(r, money(r.revenue)) },
    { key: "avgValue", header: k("cols.avgValue"), className: R, render: (r) => bold(r, money(r.isTotal ? avg(r.revenue, r.qty) : r.avgValue)) },
    { key: "share", header: k("cols.share"), className: R, render: (r) => bold(r, pct(r.share)) },
    {
      key: "gm", header: k("cols.gm"), className: R,
      render: (r) => bold(r, <>{pct(r.grossMargin)}{data?.canSeeCosts && r.missingCostLines > 0 ? <span className="ml-1 text-warning" title={k("linesMissingCost", { count: r.missingCostLines })}>*</span> : null}</>),
    },
    { key: "nm", header: k("cols.nm"), className: R, render: (r) => bold(r, "—") },
    ...compareCols<CRow>(prevCat, (r) => r.revenue, (r) => !!r.isTotal),
  ]

  const ranking = data ? marginRanking(data.products) : { high: [], low: [] }
  const yoy = data ? yoyRows(data, prev) : []
  const L = data?.leakage

  function handleExport() {
    if (!data) return
    const rows: (string | number | null)[][] = [
      ...pillarRows(data).map((p) => [k("csv.pillar"), k(`pillar.${p.pillar}`), p.revenue, p.bills, p.qty, p.contribution, p.grossMargin]),
      [k("csv.pillar"), k("total"), data.totals.revenue, data.totals.invoices, null, data.totals.revenue > 0 ? 100 : null, data.totals.grossMargin],
      ...categoryRows(data).map((c) => [k("csv.category"), catName(c), c.revenue, null, c.qty, c.share, c.grossMargin]),
    ]
    const csv = toCsv([k("csv.section"), k("csv.name"), k("cols.revenue"), k("cols.bills"), k("cols.qty"), k("cols.contribution"), k("cols.gm")], rows)
    downloadCsv(`sales-management_${range.from}_${range.to}.csv`, csv)
  }

  return (
    <div className="space-y-5">
      <div className="space-y-3">
        <PeriodFilter value={period} onChange={setPeriod} onExport={handleExport} modes={PERIOD_MODES} />
        <CompareWithFilter value={compare} onChange={setCompare} compared={compared} />
      </div>

      {q.isError ? (
        <p className="text-sm text-danger">
          {t("reports.loadFailed")}{" "}
          <button type="button" className="underline" onClick={() => q.refetch()}>{t("common.retry")}</button>
        </p>
      ) : (
        <>
          <Section title={k("sections.headline")}>
            {tile({ label: k("revenue"), value: money(data?.totals.revenue), sub: <>{k("exGst")}{change((r) => r.totals.revenue)}</> })}
            {tile({ label: k("invoices"), value: data?.totals.invoices ?? "—", sub: change((r) => r.totals.invoices, false) })}
            {tile({ label: k("avgInvoice"), value: money(data?.totals.avgInvoice), sub: change((r) => r.totals.avgInvoice) })}
            {tile({
              label: k("grossProfit"),
              value: data?.canSeeCosts ? money(data.totals.grossProfit) : "—",
              pctText: data?.canSeeCosts ? pct(data.totals.grossMargin) : undefined,
              sub: masterOnly ?? (data ? <>{data.totals.uncoveredBills > 0 ? warn(k("costMissing", { count: data.totals.uncoveredBills, value: formatCurrency(data.totals.uncoveredRevenue) })) : null}{change((r) => r.totals.grossProfit)}</> : undefined),
            })}
            {tile({
              label: k("netProfit"),
              value: data?.canSeeCosts ? money(data.totals.netProfit) : "—",
              pctText: data?.canSeeCosts ? pct(data.totals.netMargin) : undefined,
              sub: masterOnly ?? (data ? <>{k("netNote", { expenses: formatCurrency(data.totals.expenses ?? 0) })}{change((r) => r.totals.netProfit)}</> : undefined),
            })}
          </Section>

          <SubSection title={k("sections.pillars")}>
            <DataTable columns={pillarCols} rows={pillars} rowKey={(r) => (r.isTotal ? "total" : r.pillar)} loading={q.isLoading} emptyMessage={t("reports.empty")} skeletonRowCount={6} />
            <p className="px-1 text-[11px] text-text-muted">{k("pillarNote")}</p>
          </SubSection>

          <SubSection title={k("sections.categories")}>
            <DataTable
              columns={catCols}
              rows={cats}
              rowKey={(r) => r.key}
              loading={q.isLoading}
              emptyMessage={t("reports.empty")}
              onRowClick={(r) => { if (!r.isTotal && r.kind !== "other") setDrill(r) }}
            />
            <p className="px-1 text-[11px] text-text-muted">{k("categoryNote")}</p>
          </SubSection>

          <SubSection title={k("sections.ranking")}>
            {!data?.canSeeCosts ? (
              <p className="text-sm text-text-muted">{q.isLoading ? "" : k("masterOnly")}</p>
            ) : ranking.high.length === 0 ? (
              <p className="text-sm text-text-muted">{k("rankingEmpty")}</p>
            ) : (
              <div className="grid gap-3 sm:grid-cols-2">
                {(["high", "low"] as const).map((side) => (
                  <div key={side} className="rounded-lg border border-border bg-card p-3">
                    <p className="mb-2 text-xs font-semibold text-text-muted">{k(`ranking.${side}`)}</p>
                    {ranking[side].length === 0 ? (
                      <p className="text-xs text-text-muted">{k("ranking.notEnough")}</p>
                    ) : (
                      <ol className="space-y-1.5 text-sm">
                        {ranking[side].map((p, i) => (
                          <li key={p.productId} className="flex items-baseline justify-between gap-2">
                            <span className="min-w-0 truncate">
                              <span className="text-text-muted">{i + 1}. </span>{p.name}
                              {p.brand || p.model ? <span className="text-xs text-text-muted"> · {[p.brand, p.model].filter(Boolean).join(" ")}</span> : null}
                            </span>
                            <span className="shrink-0 tabular-nums">
                              <span className={cn("font-semibold", side === "high" ? "text-success" : "text-danger")}>{p.grossMargin}%</span>
                              <span className="ml-2 text-xs text-text-muted">{formatCurrency(p.revenue)}</span>
                            </span>
                          </li>
                        ))}
                      </ol>
                    )}
                  </div>
                ))}
              </div>
            )}
          </SubSection>

          <Section title={k("sections.leakage")}>
            {tile({
              label: k("discount"), value: money(L?.discount), pctText: L && data ? pct(discountPct(L.discount, data.totals.revenue)) : undefined,
              sub: L ? <>{k("discountSub", { count: L.discountedBills })}{change((r) => r.leakage.discount)}</> : undefined,
            })}
            {tile({
              label: k("giftCost"), value: data?.canSeeCosts ? money(L?.giftCost) : "—",
              pctText: data?.canSeeCosts && L ? pct(pctOf(L.giftCost, data.totals.revenue)) : undefined,
              sub: masterOnly ?? (L ? <>{k("giftSub", { count: L.gifts })}{L.giftsMissingCost > 0 ? warn(k("giftsMissingCost", { count: L.giftsMissingCost })) : null}</> : undefined),
            })}
            {tile({
              label: k("returns"), value: money(L?.returnValue), pctText: L && data ? pct(pctOf(L.returnValue, data.totals.revenue)) : undefined,
              sub: L ? <>{k("returnSub", { count: L.returns })}{change((r) => r.leakage.returnValue)}</> : undefined,
            })}
            {tile({
              label: k("outstanding"), value: data?.canSeeCosts ? money(L?.outstanding) : "—",
              sub: masterOnly ?? (L ? (
                <>
                  {k("outstandingSub", { bills: L.outstandingBills ?? 0, customers: L.outstandingCustomers ?? 0 })}
                  {(L.overdue ?? 0) > 0 ? warn(k("overdueSub", { value: formatCurrency(L.overdue ?? 0), count: L.overdueCustomers ?? 0 })) : null}
                  <Link to="/admin/accounts/outstanding" className="block text-accent underline">{k("openOutstanding")}</Link>
                </>
              ) : undefined),
            })}
          </Section>

          <SubSection title={compare.kind === "lastYear" ? k("sections.yoy") : k("sections.comparison")}>
            {!compared ? (
              <p className="text-sm text-text-muted">{k("pickCompare")}</p>
            ) : (
              <div className="overflow-x-auto rounded-subcard border border-border">
                <table className="w-full min-w-[480px] text-sm">
                  <thead className="bg-surface-alt text-xs text-text-muted">
                    <tr>
                      <th className="px-3 py-2 text-left font-medium">{k("cols.parameter")}</th>
                      <th className="px-3 py-2 text-right font-medium">{rangeLabel(compared, locale)}</th>
                      <th className="px-3 py-2 text-right font-medium">{rangeLabel({ from: range.from, to: asOf }, locale)}</th>
                      <th className="px-3 py-2 text-right font-medium">{k("cols.growth")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {yoy.map((r) => (
                      <tr key={r.key} className="border-t border-border">
                        <td className="px-3 py-2">{k(`yoy.${r.key}`)}</td>
                        <td className={cn("px-3 py-2", R)}>{pq.isLoading ? "…" : r.percent ? pct(r.prev) : money(r.prev)}</td>
                        <td className={cn("px-3 py-2", R)}>{r.percent ? pct(r.cur) : money(r.cur)}</td>
                        <td className={cn("px-3 py-2", R)}>{pq.isLoading ? "…" : <GrowthText g={r.growth} noData={k("noData")} />}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {pq.data && !prevHasData ? <p className="border-t border-border px-3 py-2 text-xs text-text-muted">{k("noDataIn", { range: rangeLabel(compared, locale) })}</p> : null}
              </div>
            )}
            <div className="rounded-lg border border-border bg-card p-3">
              <p className="mb-2 text-xs font-semibold text-text-muted">{k("chart.title")}</p>
              <SalesYoyChart months={monthly.data} loading={monthly.isLoading} failed={monthly.isError} onRetry={() => monthly.refetch()} />
            </div>
          </SubSection>

          <p className="px-1 text-[11px] text-text-muted">{k("footnote")}</p>
        </>
      )}

      <SalesCategoryDrillDialog
        orgId={orgId}
        range={range}
        categoryId={drill ? drill.id : undefined}
        title={drill ? `${catName(drill)} — ${rangeLabel({ from: range.from, to: asOf }, locale)}` : ""}
        totalRevenue={data?.totals.revenue ?? 0}
        onClose={() => setDrill(null)}
      />
    </div>
  )
}
