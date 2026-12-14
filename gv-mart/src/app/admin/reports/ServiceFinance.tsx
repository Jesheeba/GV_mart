import type { ReactNode } from "react"
import { cn } from "@/lib/utils"
import { formatRupees, pctOf } from "@/services/salesManagement"
import type { HeadlineExtras, TypeMetrics } from "@/services/serviceManagement"

type K = (key: string, o?: Record<string, unknown>) => string
const R = "text-right tabular-nums"
const pct = (v: number | null) => (v == null ? "—" : `${v}%`)

type Line = { key: string; value: number | null; pct: number | null; strong?: boolean; minus?: boolean }

function LineTable({ caption, pctHeader, lines, k, hidden }: { caption: string; pctHeader: string; lines: Line[]; k: K; hidden?: string }) {
  const show = (v: number | null, minus?: boolean): ReactNode =>
    v == null ? <span title={hidden}>—</span> : minus && v !== 0 ? `−${formatRupees(v)}` : formatRupees(v)
  return (
    <div className="overflow-x-auto rounded-xl border border-border">
      <table className="w-full min-w-[320px] text-sm">
        <caption className="sr-only">{caption}</caption>
        <thead className="bg-surface-alt text-xs text-text-muted">
          <tr>
            <th className="px-3 py-2.5 text-left font-medium">{k("cols.parameter")}</th>
            <th className="px-3 py-2.5 text-right font-medium">{k("finance.value")}</th>
            <th className="px-3 py-2.5 text-right font-medium">{pctHeader}</th>
          </tr>
        </thead>
        <tbody>
          {lines.map((l) => (
            <tr key={l.key} className={cn("border-t border-border", l.strong && "bg-surface-alt/40 font-semibold")}>
              <td className="px-3 py-2">{k(`finance.${l.key}`)}</td>
              <td className={cn("px-3 py-2", R)}>{show(l.value, l.minus)}</td>
              <td className={cn("px-3 py-2 text-text-muted", R)}>{l.value == null ? "—" : pct(l.pct)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

/**
 * Section 07A + 07B (ChatGPT "Financial Performance"): the service P&L (percentages of revenue ex GST, as the Gross /
 * Net Profit cards) and the leakage table (percentages of service revenue, as the gift / discount / outstanding cards).
 */
export function ServiceFinance({ total, rows, extras, labour, k, hidden }: {
  total: TypeMetrics
  rows: TypeMetrics[]
  extras: HeadlineExtras
  labour: number | null
  k: K
  /** set when expense-based costs are hidden from this user */
  hidden?: string
}) {
  const net = total.netRevenue
  const of = (v: number | null) => (v == null ? null : pctOf(v, net))
  const byKey = (key: TypeMetrics["key"]) => rows.find((r) => r.key === key)?.serviceCost ?? null
  const pnl: Line[] = [
    { key: "revenue", value: total.revenue, pct: of(total.revenue) },
    { key: "gst", value: round2(total.revenue - net), pct: of(total.revenue - net), minus: true },
    { key: "netRevenue", value: net, pct: of(net), strong: true },
    { key: "spareCost", value: total.spareCost, pct: of(total.spareCost), minus: true },
    { key: "grossProfit", value: total.grossProfit, pct: total.grossMargin, strong: true },
    { key: "technicianSalary", value: total.technicianCost, pct: of(total.technicianCost), minus: true },
    { key: "travel", value: total.travelShare, pct: of(total.travelShare), minus: true },
    { key: "netProfit", value: total.netProfit, pct: total.netMargin, strong: true },
  ]
  const rev = (v: number | null) => (v == null ? null : pctOf(v, total.revenue))
  const leakage: Line[] = [
    { key: "discount", value: extras.discount, pct: extras.discountPct },
    { key: "gifts", value: extras.giftCost, pct: extras.giftPct },
    { key: "warrantyCost", value: byKey("warranty"), pct: rev(byKey("warranty")) },
    { key: "amcCost", value: byKey("amc"), pct: rev(byKey("amc")) },
    { key: "reworkCost", value: byKey("rework"), pct: rev(byKey("rework")) },
    { key: "outstanding", value: extras.outstanding, pct: extras.outstandingPct },
  ]
  return (
    <div className="grid grid-cols-1 gap-6 @4xl:grid-cols-2">
      <div className="min-w-0 space-y-2">
        <h3 className="text-sm font-semibold text-text">{k("finance.pnlTitle")}</h3>
        <LineTable caption={k("finance.pnlTitle")} pctHeader={k("finance.pctOfNet")} lines={pnl} k={k} hidden={hidden} />
        {labour != null ? <p className="text-xs text-text-muted">{k("finance.labourNote", { amount: formatRupees(labour) })}</p> : null}
      </div>
      <div className="min-w-0 space-y-2">
        <h3 className="text-sm font-semibold text-text">{k("finance.leakageTitle")}</h3>
        <LineTable caption={k("finance.leakageTitle")} pctHeader={k("finance.pctOfRevenue")} lines={leakage} k={k} hidden={hidden} />
        <p className="text-xs text-text-muted">{k("finance.leakageNote")}</p>
      </div>
    </div>
  )
}

const round2 = (n: number) => Math.round(n * 100) / 100
