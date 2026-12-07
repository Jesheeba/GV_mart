// Pure helpers for the Service Overview tab (links + CSV rows), kept out of the component so they unit-test in plain Node.
import type { ServiceOverview } from "@/services/reportMappers"

/** Service page link for a figure (TicketsListPage reads ?filter= and ?rework=1). */
export const serviceLink = (filter: "pending" | "completed" | "cancelled" | "overdue" | null, rework = false) => {
  const q = new URLSearchParams()
  if (filter) q.set("filter", filter)
  if (rework) q.set("rework", "1")
  return `/admin/service?${q.toString()}`
}


export function statusChips(d: ServiceOverview | undefined) {
  const c = d?.calls
  return [
    { key: "open", count: c?.open, tone: "bg-info/10 text-info", to: serviceLink("pending") },
    { key: "assigned", count: c?.assigned, tone: "bg-accent/10 text-accent", to: serviceLink("pending") },
    { key: "inProgress", count: c?.inProgress, tone: "bg-warning/10 text-warning", to: serviceLink("pending") },
    { key: "pending", count: c?.pending, tone: "bg-warning/15 text-warning", to: serviceLink("pending") },
    { key: "completed", count: c?.completed, tone: "bg-success/10 text-success", to: serviceLink("completed") },
    { key: "cancelled", count: c?.cancelled, tone: "bg-danger/10 text-danger", to: serviceLink("cancelled") },
    { key: "overdue", count: c?.overdue, tone: "bg-danger/10 text-danger", to: serviceLink("overdue") },
    { key: "rework", count: c?.rework, tone: "bg-accent/10 text-accent", to: serviceLink(null, true) },
    { key: "converted", count: c?.converted, tone: "bg-surface-alt text-text-muted", to: null },
  ]
}

/** Every tile as a CSV row: metric, value, percent ("" when none). Exported for tests. */
export function exportRows(d: ServiceOverview, k: (key: string) => string): (string | number)[][] {
  const p = (v: number | null) => (v == null ? "" : v)
  const v = (n: number | null) => (n == null ? "" : n)
  return [
    [k("revenue"), d.revenue, ""],
    [k("avgCallValue"), v(d.avgCallValue), ""],
    [k("grossProfit"), d.grossProfit, p(d.grossMarginPct)],
    [k("netProfit"), v(d.netProfit), p(d.netMarginPct)],
    [k("totalCalls"), d.calls.total, ""],
    [k("completed"), d.calls.completed, p(d.callPct.completed)],
    [k("pending"), d.calls.pending, p(d.callPct.pending)],
    [k("cancelled"), d.calls.cancelled, p(d.callPct.cancelled)],
    [k("status.converted"), d.calls.converted, ""],
    [k("rework"), d.calls.rework, p(d.callPct.rework)],
    [k("ftf"), d.calls.ftf, p(d.callPct.ftf)],
    [k("avgCostPerCall"), v(d.avgCostPerCall), ""],
    [k("spareCost"), d.spareCost, p(d.spareCostPct)],
    [k("amcCalls"), d.calls.amc, p(d.callPct.amc)],
    [k("warrantyCalls"), d.calls.warranty, p(d.callPct.warranty)],
    [k("paidCalls"), d.calls.paid, p(d.callPct.paid)],
    [k("overdue"), d.calls.overdue, p(d.callPct.overdue)],
    [k("discount"), d.discount, p(d.discountPct)],
    [k("labour"), d.labour, ""],
    [k("avgResolutionTimeHours"), v(d.avgResolutionHours), ""],
    [k("resolutionRate"), "", p(d.resolvedWithinSlaPct)],
  ]
}
