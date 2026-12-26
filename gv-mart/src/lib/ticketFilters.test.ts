import { describe, expect, it } from "vitest"
import {
  PRIMARY_FILTERS,
  TYPE_FILTERS,
  countByPrimaryFilter,
  filterTickets,
  isFutureAmcVisit,
  isPending,
  matchesPrimaryFilter,
  parsePrimaryFilter,
  parseTypeFilter,
  type FilterableTicket,
} from "./ticketFilters"

const NOW = Date.parse("2026-10-10T10:00:00Z")
const PAST = "2026-10-10T08:00:00Z"
const FUTURE = "2026-10-10T14:00:00Z"
const TECH = [{ technician_id: "t1" }]

function t(over: Partial<FilterableTicket> & { id?: string }): FilterableTicket & { id: string } {
  return {
    id: "x",
    status: "open",
    sla_due_at: FUTURE,
    appointments: TECH,
    ...over,
  }
}

// One ticket per interesting status/assignment/SLA combination.
const rows = [
  t({ id: "open-assigned-ok", status: "open" }),
  t({ id: "open-unassigned", status: "open", appointments: [] }),
  t({ id: "open-overdue", status: "open", sla_due_at: PAST }),
  t({ id: "assigned", status: "assigned" }),
  t({ id: "assigned-overdue-null-tech", status: "assigned", sla_due_at: PAST, appointments: [{ technician_id: null }] }),
  t({ id: "in-progress", status: "in_progress" }),
  t({ id: "in-progress-overdue", status: "in_progress", sla_due_at: PAST }),
  t({ id: "completed", status: "completed", sla_due_at: PAST }),
  t({ id: "completed-unassigned", status: "completed", appointments: [] }),
  t({ id: "cancelled", status: "cancelled" }),
  t({ id: "cancelled-unassigned", status: "cancelled", appointments: [], sla_due_at: PAST }),
  t({ id: "open-no-sla", status: "open", sla_due_at: null }),
]

const ids = (xs: { id: string }[]) => xs.map((x) => x.id).sort()

describe("service page primary filters", () => {
  it("is ordered All, Open, Assigned, Pending, Completed, Cancelled, Overdue", () => {
    expect([...PRIMARY_FILTERS]).toEqual(["all", "unassigned", "assigned", "pending", "completed", "cancelled", "overdue"])
  })

  it("pending = open + assigned + in_progress", () => {
    expect(ids(filterTickets(rows, "pending", NOW))).toEqual(
      ["assigned", "assigned-overdue-null-tech", "in-progress", "in-progress-overdue", "open-assigned-ok", "open-no-sla", "open-overdue", "open-unassigned"].sort()
    )
  })

  it("overdue = past SLA and still pending (completed/cancelled never overdue, no-SLA never overdue)", () => {
    expect(ids(filterTickets(rows, "overdue", NOW))).toEqual(["assigned-overdue-null-tech", "in-progress-overdue", "open-overdue"])
  })

  it("unassigned = pending with no technician on any appointment (cancelled/completed excluded)", () => {
    expect(ids(filterTickets(rows, "unassigned", NOW))).toEqual(["assigned-overdue-null-tech", "open-unassigned"])
  })

  it("cancelled and completed are exact status matches", () => {
    expect(ids(filterTickets(rows, "cancelled", NOW))).toEqual(["cancelled", "cancelled-unassigned"])
    expect(ids(filterTickets(rows, "completed", NOW))).toEqual(["completed", "completed-unassigned"])
  })

  it("overdue and unassigned are subsets of pending", () => {
    const pending = new Set(ids(filterTickets(rows, "pending", NOW)))
    for (const f of ["overdue", "unassigned"] as const) {
      for (const id of ids(filterTickets(rows, f, NOW))) expect(pending.has(id)).toBe(true)
    }
  })

  it("every chip count equals its list length", () => {
    const counts = countByPrimaryFilter(rows, NOW)
    for (const f of PRIMARY_FILTERS) expect(counts[f]).toBe(filterTickets(rows, f, NOW).length)
  })

  it("service-filter-chips AC1: Open + Assigned = Pending, with no ticket in both", () => {
    const open = ids(filterTickets(rows, "unassigned", NOW))
    const assigned = ids(filterTickets(rows, "assigned", NOW))
    expect(assigned).toEqual(["assigned", "in-progress", "in-progress-overdue", "open-assigned-ok", "open-no-sla", "open-overdue"])
    expect([...open, ...assigned].sort()).toEqual(ids(filterTickets(rows, "pending", NOW)))
  })

  it("service-filter-chips AC2: type narrows inside the chosen status; no type = every type", () => {
    const typed = [
      t({ id: "amc-open", type: "amc", appointments: [] }),
      t({ id: "amc-assigned", type: "amc" }),
      t({ id: "paid-open", type: "paid", appointments: [] }),
      t({ id: "delivery-open", type: "delivery", appointments: [] }),
    ]
    expect(ids(filterTickets(typed, "unassigned", NOW, { type: "amc" }))).toEqual(["amc-open"])
    expect(ids(filterTickets(typed, "unassigned", NOW, { type: "rental" }))).toEqual([])
    expect(ids(filterTickets(typed, "unassigned", NOW, { type: null }))).toEqual(["amc-open", "delivery-open", "paid-open"])
  })

  it("service-filter-chips AC3: type comes from ?type=, old ?rework=1 links still work, unknown values are ignored", () => {
    const parse = (q: string) => parseTypeFilter(new URLSearchParams(q))
    for (const type of TYPE_FILTERS) expect(parse(`type=${type}`)).toBe(type)
    expect(parse("rework=1")).toBe("rework")
    expect(parse("type=amc&rework=1")).toBe("amc")
    expect(parse("type=nonsense")).toBeNull()
    expect(parse("")).toBeNull()
  })
})

describe("AMC visits that are not yet due (migration 20261022100000)", () => {
  // 13 Oct 2026, 10:00 IST
  const NOW = Date.parse("2026-10-13T04:30:00Z")
  const base = {
    status: "open" as const,
    sla_due_at: null,
    contract_id: "c1",
    type: "amc",
  }
  const far = { ...base, appointments: [{ technician_id: null, scheduled_at: "2027-04-13T03:45:00Z", status: "scheduled" }] }
  const near = { ...base, appointments: [{ technician_id: null, scheduled_at: "2026-10-18T03:45:00Z", status: "scheduled" }] }
  const edge = { ...base, appointments: [{ technician_id: null, scheduled_at: "2026-10-20T03:45:00Z", status: "scheduled" }] } // today + 7
  const justPast = { ...base, appointments: [{ technician_id: null, scheduled_at: "2026-10-21T03:45:00Z", status: "scheduled" }] } // today + 8

  it("a visit months away is not pending and not unassigned", () => {
    expect(isFutureAmcVisit(far, NOW)).toBe(true)
    expect(matchesPrimaryFilter(far, "unassigned", NOW)).toBe(false)
    expect(matchesPrimaryFilter(far, "pending", NOW)).toBe(false)
  })

  it("inside the window (today + 7 included) it counts again", () => {
    expect(isFutureAmcVisit(near, NOW)).toBe(false)
    expect(matchesPrimaryFilter(near, "unassigned", NOW)).toBe(true)
    expect(isFutureAmcVisit(edge, NOW)).toBe(false)
    expect(isFutureAmcVisit(justPast, NOW)).toBe(true)
  })

  it("the window is a parameter", () => {
    expect(isFutureAmcVisit(justPast, NOW, 30)).toBe(false)
    expect(matchesPrimaryFilter(justPast, "unassigned", NOW, 30)).toBe(true)
  })

  it("assigned, non-AMC, non-open and contract-less tickets are never 'not yet due'", () => {
    expect(isFutureAmcVisit({ ...far, appointments: [{ technician_id: "t1", scheduled_at: "2027-04-13T03:45:00Z", status: "scheduled" }] }, NOW)).toBe(false)
    expect(isFutureAmcVisit({ ...far, type: "paid" }, NOW)).toBe(false)
    expect(isFutureAmcVisit({ ...far, contract_id: null }, NOW)).toBe(false)
    expect(isFutureAmcVisit({ ...far, status: "assigned" as const }, NOW)).toBe(false)
    expect(isFutureAmcVisit({ ...far, appointments: [] }, NOW)).toBe(false)
  })

  it("chip counts and lists agree and the far visit disappears from both", () => {
    const rows = [far, near]
    const counts = countByPrimaryFilter(rows, NOW)
    expect(counts.unassigned).toBe(1)
    expect(counts.pending).toBe(1)
    expect(filterTickets(rows, "unassigned", NOW)).toEqual([near])
  })

  it("old callers (no 'now') behave exactly as before", () => {
    expect(isPending({ status: "open" })).toBe(true)
    expect(isPending({ status: "completed" })).toBe(false)
  })
})

// Service Overview report links open this page pre-filtered (?filter=...).
describe("parsePrimaryFilter (service-overview acceptance criterion 7)", () => {
  it.each(PRIMARY_FILTERS)("accepts %s", (f) => expect(parsePrimaryFilter(f)).toBe(f))
  it("ignores missing or unknown values, so the page keeps its Pending default", () => {
    expect(parsePrimaryFilter(null)).toBeNull()
    expect(parsePrimaryFilter(undefined)).toBeNull()
    expect(parsePrimaryFilter("")).toBeNull()
    expect(parsePrimaryFilter("PENDING")).toBeNull()
    expect(parsePrimaryFilter("constructor")).toBeNull()
  })
})
