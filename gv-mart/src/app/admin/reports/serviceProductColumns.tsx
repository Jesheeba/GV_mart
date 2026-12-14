import type { ReactNode } from "react"
import { formatRupees } from "@/services/salesManagement"
import { productMoney, type ServiceMetrics } from "@/services/serviceManagement"

/** The product-wise table has ~17 figures; a switch shows one group at a time (owner 2026-12-11 picked all four groups). */
export type ServiceView = "calls" | "money" | "speed"
export const SERVICE_VIEWS: ServiceView[] = ["calls", "money", "speed"]

export type ServiceCell = { key: string; header: string; render: (m: ServiceMetrics) => ReactNode }

const pct = (v: number | null) => (v == null ? "—" : `${v}%`)
const money = (v: number | null) => (v == null ? "—" : formatRupees(v))

/**
 * Column set for a view; used by the category table and the brand → model dialog so both always match (ChatGPT §02
 * columns). `rate` = salaries + petrol/parking per completed call (costPerCompleted); null hides service cost / net margin.
 */
export function viewCells(
  view: ServiceView, k: (key: string, o?: Record<string, unknown>) => string, resolution: (h: number | null) => string, rate: number | null,
): ServiceCell[] {
  if (view === "calls") {
    return [
      { key: "calls", header: k("cols.calls"), render: (m) => m.calls },
      { key: "callShare", header: k("cols.callShare"), render: (m) => pct(m.callShare) },
      { key: "completed", header: k("cols.completed"), render: (m) => m.completed },
      { key: "completedPct", header: k("cols.completedPct"), render: (m) => pct(m.completedPct) },
      { key: "pending", header: k("cols.pending"), render: (m) => m.pending },
      { key: "pendingPct", header: k("cols.pendingPct"), render: (m) => pct(m.pendingPct) },
      { key: "cancelled", header: k("cols.cancelled"), render: (m) => m.cancelled },
      { key: "reworkPct", header: k("cols.reworkPct"), render: (m) => pct(m.reworkPct) },
      { key: "ftf", header: k("cols.ftf"), render: (m) => pct(m.ftfPct) },
    ]
  }
  if (view === "money") {
    return [
      { key: "revenue", header: k("cols.revenue"), render: (m) => money(m.revenue) },
      { key: "revenueShare", header: k("cols.revenueShare"), render: (m) => pct(m.revenueShare) },
      { key: "avgBill", header: k("cols.avgBill"), render: (m) => money(m.avgBill) },
      { key: "spareCost", header: k("cols.spareCost"), render: (m) => money(m.spareCost) },
      { key: "serviceCost", header: k("cols.serviceCost"), render: (m) => money(productMoney(m, rate).serviceCost) },
      { key: "grossProfit", header: k("cols.grossProfit"), render: (m) => money(productMoney(m, rate).grossProfit) },
      {
        key: "gm", header: k("cols.gm"),
        render: (m) => (
          <>
            {pct(m.grossMargin)}
            {m.missingCostLines > 0 ? (
              <span className="ml-1 text-warning" title={k("linesMissingCost", { count: m.missingCostLines })} aria-label={k("linesMissingCost", { count: m.missingCostLines })}>*</span>
            ) : null}
          </>
        ),
      },
      { key: "nm", header: k("cols.nm"), render: (m) => pct(productMoney(m, rate).netMargin) },
    ]
  }
  return [
    { key: "amc", header: k("cols.amc"), render: (m) => m.amc },
    { key: "warranty", header: k("cols.warranty"), render: (m) => m.warranty },
    { key: "paid", header: k("cols.paid"), render: (m) => m.paid },
    { key: "avgResolution", header: k("cols.avgResolution"), render: (m) => resolution(m.avgResolutionHours) },
    { key: "withinSla", header: k("cols.withinSla"), render: (m) => pct(m.withinSlaPct) },
  ]
}
