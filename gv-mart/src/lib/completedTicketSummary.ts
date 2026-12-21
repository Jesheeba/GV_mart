// Service > Completed table cells (build-docs/features/service-completed-columns.md).
import { computeAllowedDurationMinutes, sumItemStandardMinutes } from "@/lib/job-allowance"

export type CompletedVisit = {
  ticket_id: string
  timer_start: string | null
  timer_end: string | null
  actual_duration_minutes: number | null
  ratings: { stars: number; google_review_clicked: boolean; created_at: string } | null
  service_spares_used: { qty: number; spares: { standard_time_minutes: number | null } | null }[]
  leads: { id: string }[]
}

export type CompletedInvoice = { id: string; total: number; amount_paid: number; cancelled_at: string | null }

export type CompletedSummarySettings = {
  reviewLinkMinStars: number
  /** Already 0 when review incentives are off, same as the ticket page. */
  reviewAllowanceMinutes: number
  enquiryAllowanceMinutes: number
}

export type BillCell =
  | { kind: "none" }
  | { kind: "cancelled"; total: number }
  | { kind: "paid"; total: number }
  | { kind: "pending"; total: number; pending: number }

export type CompletedSummary = {
  stars: number | null
  /** Rated at or above review_link_min_stars, so the rating page sent them to Google. */
  sentToGoogle: boolean
  bill: BillCell
  productivity: { pct: number; actualMinutes: number; allowedMinutes: number } | null
}

export function billCell(invoice: CompletedInvoice | null | undefined): BillCell {
  if (!invoice) return { kind: "none" }
  const total = Number(invoice.total)
  if (invoice.cancelled_at) return { kind: "cancelled", total }
  const pending = Math.round((total - Number(invoice.amount_paid)) * 100) / 100
  return pending > 0 ? { kind: "pending", total, pending } : { kind: "paid", total }
}

function visitActualMinutes(v: CompletedVisit): number | null {
  if (v.actual_duration_minutes != null) return v.actual_duration_minutes
  if (!v.timer_start || !v.timer_end) return null
  return (Date.parse(v.timer_end) - Date.parse(v.timer_start)) / 60000
}

export function summarizeCompletedTicket(
  ticket: { estimated_duration_minutes: number | null },
  visits: CompletedVisit[],
  invoice: CompletedInvoice | null | undefined,
  settings: CompletedSummarySettings
): CompletedSummary {
  const latestRating = visits
    .map((v) => v.ratings)
    .filter((r): r is NonNullable<CompletedVisit["ratings"]> => r != null)
    .sort((a, b) => b.created_at.localeCompare(a.created_at))[0]
  const stars = latestRating?.stars ?? null

  let actual = 0
  let allowed = 0
  for (const v of visits) {
    if (!v.timer_end) continue
    const a = visitActualMinutes(v)
    const al = computeAllowedDurationMinutes({
      itemsStandardMinutesSum: sumItemStandardMinutes(
        v.service_spares_used.map((s) => ({ qty: s.qty, standardTimeMinutes: s.spares?.standard_time_minutes }))
      ),
      ticketEstimatedDurationMinutes: ticket.estimated_duration_minutes,
      reviewAllowanceMinutes: settings.reviewAllowanceMinutes,
      enquiryAllowanceMinutes: settings.enquiryAllowanceMinutes,
      reviewCollected: v.ratings?.google_review_clicked ?? false,
      enquiryLoggedThisVisit: v.leads.length > 0,
    })
    if (a == null || a <= 0 || al == null) continue
    actual += a
    allowed += al
  }

  return {
    stars,
    sentToGoogle: stars != null && stars >= settings.reviewLinkMinStars,
    bill: billCell(invoice),
    productivity:
      actual > 0 ? { pct: Math.round((allowed / actual) * 100), actualMinutes: Math.round(actual), allowedMinutes: Math.round(allowed) } : null,
  }
}
