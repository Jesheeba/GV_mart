import type { ReactNode } from "react"
import { DataTable, type DataTableColumn } from "@/components/shared/DataTable"
import { formatRupees, pctOf } from "@/services/salesManagement"
import { AGE_KEYS, type AgeBucket, type TypeMetrics } from "@/services/serviceManagement"

/**
 * Paid / Warranty / AMC / Rework / Other tables of the Service tab (owner sheets 2026-12-14: Service 1B, Service 1C,
 * Service Ageing; ChatGPT §04A coverage). One row per call type plus a bold total.
 */
export type TypeTableKind = "costs" | "quality" | "ageing" | "coverage"
type K = (key: string, o?: Record<string, unknown>) => string
type Cell = { key: string; header: string; render: (m: TypeMetrics) => ReactNode }

const pct = (v: number | null) => (v == null ? "—" : `${v}%`)
const money = (v: number | null) => (v == null ? "—" : formatRupees(v))
const R = "text-right tabular-nums"

/** "12%" with the call count under it; share of the row's completed calls. */
const share = (calls: number, of: number) => (
  <span className="block leading-tight">
    {pct(pctOf(calls, of))}
    <span className="block text-[11px] font-normal text-text-muted">{calls}</span>
  </span>
)

function cellsFor(kind: TypeTableKind, k: K, resolution: (h: number | null) => string, hiddenCost: string | undefined): Cell[] {
  const cost = (v: number | null) => (v == null && hiddenCost ? <span title={hiddenCost}>—</span> : money(v))
  const hrs = (h: number | null) => (h == null ? "—" : k("hours", { n: h }))
  if (kind === "costs") {
    return [
      { key: "calls", header: k("types.cols.calls"), render: (m) => m.calls },
      { key: "spareCost", header: k("types.cols.spareCost"), render: (m) => money(m.spareCost) },
      { key: "avgSpareCost", header: k("types.cols.avgSpareCost"), render: (m) => money(m.avgSpareCost) },
      { key: "serviceCost", header: k("types.cols.serviceCost"), render: (m) => cost(m.serviceCost) },
      { key: "avgServiceCost", header: k("types.cols.avgServiceCost"), render: (m) => cost(m.avgServiceCost) },
      { key: "technicianCost", header: k("types.cols.technicianCost"), render: (m) => cost(m.technicianCost) },
    ]
  }
  if (kind === "quality") {
    return [
      { key: "response", header: k("types.cols.avgResponse"), render: (m) => resolution(m.avgResponseHours) },
      {
        key: "work", header: k("types.cols.workTime"),
        render: (m) => (
          <span className="block leading-tight">
            {hrs(m.workHours)}
            <span className="block text-[11px] font-normal text-text-muted">{pct(m.workShare)}</span>
          </span>
        ),
      },
      { key: "avgWork", header: k("types.cols.avgWorkTime"), render: (m) => hrs(m.avgWorkHours) },
      { key: "feedback", header: k("types.cols.feedbackRate"), render: (m) => pct(m.feedbackRate) },
      { key: "rating", header: k("types.cols.rating"), render: (m) => (m.rating == null ? "—" : `${m.rating}★`) },
      { key: "resolution", header: k("types.cols.avgResolution"), render: (m) => resolution(m.avgResolutionHours) },
      { key: "ftf", header: k("types.cols.ftf"), render: (m) => pct(m.ftfPct) },
      { key: "onTime", header: k("types.cols.onTime"), render: (m) => pct(m.onTimePct) },
      { key: "sameDay", header: k("types.cols.sameDay"), render: (m) => pct(m.sameDayPct) },
    ]
  }
  if (kind === "ageing") {
    return [
      { key: "completed", header: k("types.cols.completed"), render: (m) => m.resolved },
      ...AGE_KEYS.map((a): Cell => ({ key: a, header: k(`ageing.${a}`), render: (m) => share(m[a], m.resolved) })),
    ]
  }
  return [
    { key: "calls", header: k("types.cols.calls"), render: (m) => m.calls },
    { key: "callShare", header: k("types.cols.callShare"), render: (m) => pct(m.callShare) },
    { key: "completed", header: k("types.cols.completed"), render: (m) => m.completed },
    { key: "pending", header: k("types.cols.pending"), render: (m) => m.pending },
    { key: "completionPct", header: k("types.cols.completionPct"), render: (m) => pct(m.completionPct) },
    { key: "revenue", header: k("types.cols.revenue"), render: (m) => money(m.revenue) },
    { key: "avgCallValue", header: k("types.cols.avgCallValue"), render: (m) => money(m.avgCallValue) },
    { key: "serviceCost", header: k("types.cols.totalCost"), render: (m) => cost(m.serviceCost) },
    { key: "avgServiceCost", header: k("types.cols.avgCostPerCall"), render: (m) => cost(m.avgServiceCost) },
    { key: "grossProfit", header: k("types.cols.grossProfit"), render: (m) => money(m.grossProfit) },
  ]
}

export function TypeTable({ kind, rows, total, loading, k, resolution, hiddenCost }: {
  kind: TypeTableKind
  rows: TypeMetrics[]
  total: TypeMetrics | null
  loading: boolean
  k: K
  resolution: (h: number | null) => string
  /** set when expense-based costs are hidden from this user: the reason shown on the "—" */
  hiddenCost?: string
}) {
  // "Other" (installation, rental, untyped) only when it has something to show
  const shown = rows.filter((r) => r.key !== "other" || r.calls > 0 || r.bills > 0)
  const all = total ? [...shown, total] : shown
  const bold = (m: TypeMetrics, node: ReactNode) => (m.key === "total" ? <span className="font-bold">{node}</span> : node)
  const columns: DataTableColumn<TypeMetrics>[] = [
    { key: "type", header: k("types.cols.type"), render: (m) => bold(m, k(`types.${m.key}`)) },
    ...cellsFor(kind, k, resolution, hiddenCost).map((c): DataTableColumn<TypeMetrics> => ({ key: c.key, header: c.header, className: R, render: (m) => bold(m, c.render(m)) })),
  ]
  return <DataTable columns={columns} rows={all} rowKey={(m) => m.key} loading={loading} emptyMessage={k("noDataYet")} />
}

/** Section 03B: pending calls of the period by age, as of today. */
export function PendingAgeingTable({ buckets, loading, k }: { buckets: AgeBucket[]; loading: boolean; k: K }) {
  const total = buckets.reduce((a, b) => a + b.calls, 0)
  const rows = [...buckets, { key: "total", calls: total, pct: total > 0 ? 100 : null }]
  const bold = (b: AgeBucket, node: ReactNode) => (b.key === "total" ? <span className="font-bold">{node}</span> : node)
  return (
    <DataTable
      columns={[
        { key: "age", header: k("pendingAgeing.cols.age"), render: (b) => bold(b, b.key === "total" ? k("pendingAgeing.total") : k(`pendingAgeing.${b.key}`)) },
        { key: "calls", header: k("types.cols.calls"), className: R, render: (b) => bold(b, b.calls) },
        { key: "pct", header: k("pendingAgeing.cols.pct"), className: R, render: (b) => bold(b, pct(b.pct)) },
      ]}
      rows={rows}
      rowKey={(b) => b.key}
      loading={loading}
      emptyMessage={k("noDataYet")}
    />
  )
}
