// Pure rules for the visit / service-due WhatsApps (build-docs/features/wa-wire-remaining-stages.md). No Deno or
// Supabase imports so vitest can use them; wa-scheduled-tasks does the queries and calls these.

const IST_OFFSET_MS = 5.5 * 3_600_000
const DAY_MS = 86_400_000

/** Titles our own scheduling functions give visits booked ahead (create_sale, _schedule_amc_visits, renew_amc_plan,
 * register_product_via_qr, create_rental). Same test as _milestone_ticket_notify (20270303100000). */
const SCHEDULED_TITLE = /^(AMC|Warranty|Rental) scheduled service( ([0-9]+) of ([0-9]+))?$/

export function isScheduledVisitTitle(title: string | null | undefined): boolean {
  return SCHEDULED_TITLE.test(title ?? "")
}

/** "1 of 6" from "AMC scheduled service 1 of 6"; null when the title carries no count (the send then fails with
 * missing_param instead of sending a blank). */
export function visitNumberFromTitle(title: string | null | undefined): string | null {
  const m = SCHEDULED_TITLE.exec(title ?? "")
  return m?.[3] && m[4] ? `${m[3]} of ${m[4]}` : null
}

/** IST calendar date (YYYY-MM-DD) `days` after the IST day of `nowMs`. */
export function istDate(nowMs: number, days = 0): string {
  return new Date(nowMs + IST_OFFSET_MS + days * DAY_MS).toISOString().slice(0, 10)
}

/** IST calendar date of a timestamp. */
export function istDateOf(iso: string): string {
  return istDate(Date.parse(iso))
}

/** YYYY-MM-DD plus n calendar days. */
export function addDays(date: string, n: number): string {
  return new Date(Date.parse(date) + n * DAY_MS).toISOString().slice(0, 10)
}

/** Calendar months added the way Postgres does it: the day is clamped to the month's end (31 Jan + 1 = 28/29 Feb). */
export function addMonths(date: string, months: number): string {
  const [y, m, d] = date.split("-").map(Number)
  const target = new Date(Date.UTC(y, m - 1 + months, 1))
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate()
  target.setUTCDate(Math.min(d, lastDay))
  return target.toISOString().slice(0, 10)
}

/** gvm_paid_service_due_reminder says "RO water purifier": only categories whose name has the word RO, and not "Non-RO". */
export function isRoCategory(name: string | null | undefined): boolean {
  return /\bRO\b/i.test(name ?? "") && !/\bnon[\s-]*RO\b/i.test(name ?? "")
}

export const PAID_SERVICE_INTERVAL_MONTHS = 3
export const PAID_SERVICE_NOTICE_DAYS = 3

/** D3: the due date (YYYY-MM-DD) when the paid-service reminder should go today, else null. Sent 3 days before the
 * due date; a run missed yesterday still sends today (due date 2 days out). */
export function paidServiceDueToday(input: {
  completedAt: string | null
  today: string
  categoryName: string | null
  hasActiveCover: boolean
  hasNewerService: boolean
}): string | null {
  if (!input.completedAt || !isRoCategory(input.categoryName) || input.hasActiveCover || input.hasNewerService) return null
  const due = addMonths(istDateOf(input.completedAt), PAID_SERVICE_INTERVAL_MONTHS)
  const daysOut = Math.round((Date.parse(due) - Date.parse(input.today)) / DAY_MS)
  return daysOut === PAID_SERVICE_NOTICE_DAYS || daysOut === PAID_SERVICE_NOTICE_DAYS - 1 ? due : null
}

type AmcCover = { id: string; customer_id: string; product_id: string; expiry_date: string }

/** A contract needs no renewal reminder once the customer has a later one (not cancelled) for the same product. */
export function isAmcRenewed(contract: AmcCover, liveContracts: AmcCover[]): boolean {
  return liveContracts.some((c) => c.id !== contract.id && c.customer_id === contract.customer_id
    && c.product_id === contract.product_id && c.expiry_date > contract.expiry_date)
}

export const MISSED_VISIT_GRACE_DAYS = 3
/** Only look this far back, so switching the job on never sends for old history. */
export const MISSED_VISIT_LOOKBACK_DAYS = 10

/** D4: is this warranty visit "missed" today? Cancelled recently, or still not done 3+ days after its date (inside the
 * lookback), while the warranty is still valid and no later visit on it was completed. */
export function isMissedWarrantyVisit(input: {
  status: string
  visitDate: string | null
  cancelledAt: string | null
  today: string
  warrantyValid: boolean
  laterVisitCompleted: boolean
}): boolean {
  if (!input.warrantyValid || input.laterVisitCompleted) return false
  const oldest = addDays(input.today, -MISSED_VISIT_LOOKBACK_DAYS)
  if (input.status === "cancelled") return !!input.cancelledAt && istDateOf(input.cancelledAt) >= oldest
  if (input.status === "completed" || input.status === "converted" || !input.visitDate) return false
  return input.visitDate <= addDays(input.today, -MISSED_VISIT_GRACE_DAYS) && input.visitDate >= oldest
}
