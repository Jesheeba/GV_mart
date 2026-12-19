import { describe, expect, it } from "vitest"
import { periodToRange, type PeriodValue } from "@/services/reports"
import { countByPrimaryFilter, filterRaisedInRange, filterTickets, parsePeriodParams, withPeriodParams, PRIMARY_FILTERS, type FilterableTicket } from "./ticketFilters"

const DEC_19 = { from: "2026-12-19", to: "2026-12-19" }
const at = (created_at: string | null) => ({ id: created_at ?? "null", created_at })
const ids = (rows: { id: string }[]) => rows.map((r) => r.id)

describe("service-time-filter filterRaisedInRange", () => {
  it("AC2 day: keeps only tickets raised that IST day", () => {
    expect(ids(filterRaisedInRange([at("2026-12-19T04:30:00Z"), at("2026-12-20T04:30:00Z")], DEC_19))).toEqual(["2026-12-19T04:30:00Z"])
  })

  it("AC4 IST boundary: 23:30 IST stays on its IST date; 00:15 IST belongs to the next", () => {
    const rows = [at("2026-12-19T18:00:00Z"), at("2026-12-19T18:45:00Z"), at("2026-12-18T18:45:00Z")]
    expect(ids(filterRaisedInRange(rows, DEC_19))).toEqual(["2026-12-19T18:00:00Z", "2026-12-18T18:45:00Z"])
  })

  it("AC2 range ends are inclusive at month/year edges", () => {
    const rows = [at("2026-11-30T18:30:00Z"), at("2026-12-31T18:29:59.999Z"), at("2026-12-31T18:30:00Z"), at("2026-11-30T18:29:59Z")]
    expect(ids(filterRaisedInRange(rows, { from: "2026-12-01", to: "2026-12-31" }))).toEqual(["2026-11-30T18:30:00Z", "2026-12-31T18:29:59.999Z"])
  })

  it("AC2 week is Monday–Sunday: a Sunday picks the week before; crosses the year cleanly", () => {
    expect(periodToRange({ mode: "week", date: "2026-12-20" })).toEqual({ from: "2026-12-14", to: "2026-12-20" })
    expect(periodToRange({ mode: "week", date: "2027-01-01" })).toEqual({ from: "2026-12-28", to: "2027-01-03" })
    expect(periodToRange({ mode: "month", month: "2028-02" })).toEqual({ from: "2028-02-01", to: "2028-02-29" })
    expect(periodToRange({ mode: "year", year: 2026 })).toEqual({ from: "2026-01-01", to: "2026-12-31" })
  })

  it("edge: inverted custom range matches nothing instead of throwing", () => {
    expect(filterRaisedInRange([at("2026-12-19T04:30:00Z")], { from: "2026-12-20", to: "2026-12-01" })).toEqual([])
  })

  it("edge: missing or malformed created_at never matches", () => {
    expect(filterRaisedInRange([at(null), at("not-a-date")], { from: "1970-01-01", to: "2100-12-31" })).toEqual([])
  })

  it("AC3 chip counts on period rows equal each chip's list length (incl. All)", () => {
    const NOW = Date.parse("2026-12-19T10:00:00Z")
    const base: FilterableTicket = { status: "open", sla_due_at: "2026-12-18T00:00:00Z", product_id: "p", unlisted_product_name: null, appointments: [] }
    const rows = [
      { ...base, created_at: "2026-12-19T04:00:00Z" },
      { ...base, status: "completed" as const, created_at: "2026-12-19T05:00:00Z" },
      { ...base, created_at: "2026-11-01T05:00:00Z" },
    ]
    const inPeriod = filterRaisedInRange(rows, DEC_19)
    const counts = countByPrimaryFilter(inPeriod, NOW)
    for (const f of PRIMARY_FILTERS) expect(counts[f]).toBe(filterTickets(inPeriod, f, NOW).length)
    expect(counts.all).toBe(2)
    expect(counts.completed).toBe(1)
  })
})

describe("service-time-filter URL params (period survives Back)", () => {
  const cases: PeriodValue[] = [
    { mode: "day", date: "2026-12-19" },
    { mode: "week", date: "2026-12-16" },
    { mode: "month", month: "2026-11" },
    { mode: "year", year: 2025 },
    { mode: "range", range: { from: "2026-12-01", to: "2026-12-10" } },
  ]
  it.each(cases)("round-trips %o", (p) => expect(parsePeriodParams(withPeriodParams(new URLSearchParams(), p))).toEqual(p))

  it("AC1 no period params = All time (null); ?filter=overdue links still open on All time", () => {
    expect(parsePeriodParams(new URLSearchParams("filter=overdue"))).toBeNull()
  })

  it("keeps other params and clears the period on All time", () => {
    const withDay = withPeriodParams(new URLSearchParams("filter=overdue&rework=1"), { mode: "day", date: "2026-12-19" })
    expect(withDay.get("filter")).toBe("overdue")
    const cleared = withPeriodParams(withDay, null)
    expect(cleared.toString()).toBe("filter=overdue&rework=1")
  })

  it.each([
    "period=day&date=2026-02-30",
    "period=day",
    "period=month&month=2026-13",
    "period=month&month=",
    "period=year&year=abc",
    "period=range&from=2026-12-10&to=2026-12-01",
    "period=hour",
  ])("rejects bad params %s -> All time", (q) => expect(parsePeriodParams(new URLSearchParams(q))).toBeNull())
})
