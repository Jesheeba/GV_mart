import type { Enums } from "@/types/database"
import { isClosedTicketStatus } from "@/lib/ticketStatus"
import { isTicketOverdue } from "@/lib/ticketOverdue"
import { istDayEndIso, istDayStartIso } from "@/lib/ist"
import type { DateRange, PeriodValue } from "@/services/reports"

/**
 * Service page status filters, in display order. "unassigned" is shown to staff as "Open" (owner 2026-12-26);
 * the key stays so old ?filter= links work. The chips OVERLAP on purpose: Pending = Open + Assigned, and
 * Overdue is a subset of Pending; All is every ticket
 * (added 2026-12-19 so a time period can show everything raised in it). One predicate per
 * filter feeds both the chip count and the list, so they cannot disagree.
 */
export const PRIMARY_FILTERS = ["all", "unassigned", "assigned", "pending", "completed", "cancelled", "overdue"] as const
export type PrimaryFilter = (typeof PRIMARY_FILTERS)[number]

/** `?filter=` from a link (e.g. the Service Overview report) -> a known primary filter, or null for anything else. */
export function parsePrimaryFilter(raw: string | null | undefined): PrimaryFilter | null {
  return (PRIMARY_FILTERS as readonly string[]).includes(raw ?? "") ? (raw as PrimaryFilter) : null
}

/** Service page type filters, in display order. Installation and delivery have no chip (they show under every status chip). */
export const TYPE_FILTERS = ["paid", "warranty", "amc", "rental", "rework"] as const
export type TypeFilter = (typeof TYPE_FILTERS)[number]

/** `?type=` (or the older `?rework=1` report link) -> a known type filter, or null for all types. */
export function parseTypeFilter(params: URLSearchParams): TypeFilter | null {
  const raw = params.get("type")
  if ((TYPE_FILTERS as readonly string[]).includes(raw ?? "")) return raw as TypeFilter
  return params.get("rework") === "1" ? "rework" : null
}

export type FilterableTicket = {
  status: Enums<"ticket_status">
  sla_due_at: string | null
  /** AMC visits (migration 20261022100000): only needed to tell "not yet due" visits apart; optional so other callers are unaffected. */
  contract_id?: string | null
  type?: Enums<"ticket_type"> | string | null
  appointments: { technician_id: string | null; scheduled_at?: string | null; status?: string }[]
}

/** settings.amc_assign_window_days default: an AMC visit is assigned a technician this many days before its date. */
export const DEFAULT_AMC_ASSIGN_WINDOW_DAYS = 7

const IST_OFFSET_MS = 5.5 * 3_600_000
function istDate(ms: number): string {
  return new Date(ms + IST_OFFSET_MS).toISOString().slice(0, 10)
}

/**
 * An AMC contract visit that is still months away: open, nobody assigned, scheduled after today + window (IST dates). It is
 * NOT waiting for a technician yet, so it is left out of the Pending and Unassigned counts and lists. Mirrors the SQL
 * public._ticket_is_future_amc_visit (which the KPI open-tickets tile uses); it appears again once it is inside the window.
 */
export function isFutureAmcVisit(r: FilterableTicket, now: number, windowDays: number = DEFAULT_AMC_ASSIGN_WINDOW_DAYS): boolean {
  if (!r.contract_id || r.type !== "amc" || r.status !== "open") return false
  if (r.appointments.some((a) => a.technician_id)) return false
  const dated = r.appointments.filter((a) => a.scheduled_at && (a.status === undefined || a.status === "scheduled"))
  if (dated.length === 0) return false
  const earliest = dated.map((a) => Date.parse(a.scheduled_at as string)).filter((t) => Number.isFinite(t)).sort((x, y) => x - y)[0]
  if (earliest === undefined) return false
  return istDate(earliest) > istDate(now + windowDays * 86_400_000)
}

// Pending = anything not finished: open + assigned + in_progress. A visit that is not yet due is not "pending work".
export function isPending(r: Pick<FilterableTicket, "status"> & Partial<FilterableTicket>, now?: number, windowDays?: number) {
  if (isClosedTicketStatus(r.status)) return false
  if (now !== undefined && r.appointments && isFutureAmcVisit(r as FilterableTicket, now, windowDays)) return false
  return true
}

// Unassigned only means something for live tickets: a cancelled ticket with
// no technician is not work that is waiting for someone.
export function isUnassignedPending(r: FilterableTicket, now?: number, windowDays?: number) {
  return isPending(r, now, windowDays) && (r.appointments.length === 0 || r.appointments.every((a) => !a.technician_id))
}

export function matchesPrimaryFilter(r: FilterableTicket, filter: PrimaryFilter, now: number, windowDays: number = DEFAULT_AMC_ASSIGN_WINDOW_DAYS): boolean {
  switch (filter) {
    case "all":
      return true
    case "overdue":
      return isTicketOverdue(r, now)
    case "unassigned":
      return isUnassignedPending(r, now, windowDays)
    case "assigned":
      return isPending(r, now, windowDays) && !isUnassignedPending(r, now, windowDays)
    case "pending":
      return isPending(r, now, windowDays)
    case "cancelled":
      return r.status === "cancelled"
    case "completed":
      return r.status === "completed"
  }
}

export function countByPrimaryFilter(rows: FilterableTicket[], now: number, windowDays: number = DEFAULT_AMC_ASSIGN_WINDOW_DAYS): Record<PrimaryFilter, number> {
  const counts = { all: 0, unassigned: 0, assigned: 0, pending: 0, completed: 0, cancelled: 0, overdue: 0 }
  for (const f of PRIMARY_FILTERS) counts[f] = rows.filter((r) => matchesPrimaryFilter(r, f, now, windowDays)).length
  return counts
}

export function filterTickets<T extends FilterableTicket>(
  rows: T[],
  filter: PrimaryFilter,
  now: number,
  opts: { type?: TypeFilter | null; windowDays?: number } = {}
): T[] {
  let out = rows.filter((r) => matchesPrimaryFilter(r, filter, now, opts.windowDays ?? DEFAULT_AMC_ASSIGN_WINDOW_DAYS))
  if (opts.type) out = out.filter((r) => r.type === opts.type)
  return out
}

/**
 * Service page time filter (2026-12-19): tickets raised (created_at) on an
 * IST calendar day inside `range`, both ends inclusive. The range is turned
 * into two instants once, so a few thousand rows cost one Date.parse each.
 * A missing/unparseable created_at never matches; from > to matches nothing.
 */
export function filterRaisedInRange<T extends { created_at: string | null }>(rows: T[], range: DateRange): T[] {
  const start = Date.parse(istDayStartIso(range.from))
  const end = Date.parse(istDayEndIso(range.to))
  if (!(start <= end)) return []
  return rows.filter((r) => {
    const at = r.created_at ? Date.parse(r.created_at) : NaN
    return Number.isFinite(at) && at >= start && at <= end
  })
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/
const isIsoDate = (s: string | null): s is string =>
  !!s && ISO_DATE.test(s) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s

/** `?period=` (+ date/month/year/from/to) -> a period, or null (= All time) for anything missing or invalid. */
export function parsePeriodParams(params: URLSearchParams): PeriodValue | null {
  const mode = params.get("period")
  if (mode === "day" || mode === "week") {
    const date = params.get("date")
    return isIsoDate(date) ? { mode, date } : null
  }
  if (mode === "month") {
    const month = params.get("month")
    return month && /^\d{4}-(0[1-9]|1[0-2])$/.test(month) ? { mode, month } : null
  }
  if (mode === "year") {
    const year = Number(params.get("year"))
    return Number.isInteger(year) && year >= 2000 && year <= 2100 ? { mode, year } : null
  }
  if (mode === "range") {
    const from = params.get("from")
    const to = params.get("to")
    return isIsoDate(from) && isIsoDate(to) && from <= to ? { mode, range: { from, to } } : null
  }
  return null
}

const PERIOD_KEYS = ["period", "date", "month", "year", "from", "to"]

/** Copy of `params` with the period keys replaced; other keys (filter, type) are kept. */
export function withPeriodParams(params: URLSearchParams, period: PeriodValue | null): URLSearchParams {
  const next = new URLSearchParams(params)
  for (const k of PERIOD_KEYS) next.delete(k)
  if (!period) return next
  next.set("period", period.mode)
  if (period.mode === "day" || period.mode === "week") next.set("date", period.date)
  else if (period.mode === "month") next.set("month", period.month)
  else if (period.mode === "year") next.set("year", String(period.year))
  else {
    next.set("from", period.range.from)
    next.set("to", period.range.to)
  }
  return next
}
