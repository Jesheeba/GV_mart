import { describe, expect, it } from "vitest"
import { SERVICE_OUTCOMES, approvalProblem, serviceCallProblem, serviceChoicesFor, type ServiceOutcome } from "./serviceVisitCall"
import en from "./i18n/en.json"
import ta from "./i18n/ta.json"

const TODAY = "2026-12-28"
const DUE = "2026-12-29"
const all = Object.keys(SERVICE_OUTCOMES) as ServiceOutcome[]
const full = { date: "2026-12-30", time: "11:00", note: "note", assigneeId: "u1" }
const empty = { date: "", time: "", note: "", assigneeId: "" }
const visit = { status: "pending", booking_status: "waiting" as const, job_started: false, technician_name: null, proposed_outcome: null }

describe("service call results (amc-call-outcomes C1)", () => {
  it.each(all)("%s saves when its fields are filled, and only then", (outcome) => {
    const date = outcome === "already_serviced" ? "2026-12-27" : full.date
    expect(serviceCallProblem({ outcome, ...full, date }, DUE, TODAY)).toBeNull()
    expect(serviceCallProblem({ outcome, ...empty }, DUE, TODAY) === null).toBe(SERVICE_OUTCOMES[outcome].length === 0)
  })
  it("already serviced takes today or earlier; another day takes a different day", () => {
    expect(serviceCallProblem({ outcome: "already_serviced", ...full }, DUE, TODAY)).toBe("serviceCall.errors.doneDate")
    expect(serviceCallProblem({ outcome: "another_day", ...full, date: DUE }, DUE, TODAY)).toBe("serviceCall.errors.sameDate")
    expect(serviceCallProblem({ outcome: "call_back", ...full, date: DUE }, DUE, TODAY)).toBeNull()
  })
  it("every result has its words in English and Tamil", () => {
    for (const dict of [en, ta]) for (const o of [...all, "confirm", "confirmed"]) expect((dict.serviceCall.outcome as Record<string, string>)[o], o).toBeTruthy()
    for (const dict of [en, ta]) for (const o of all) expect((dict.serviceCall.hint as Record<string, string>)[o], o).toBeTruthy()
  })
})

describe("booking approval (amc-booking-gate AC3)", () => {
  const ok = { date: DUE, from: "10:00", to: "12:00", technicianId: "", reason: "" }
  it("needs a day from today, a start before the end, and a reason only for another day", () => {
    expect(approvalProblem(ok, DUE, TODAY)).toBeNull()
    expect(approvalProblem({ ...ok, date: "2026-12-27" }, DUE, TODAY)).toBe("amcRenewal.errors.date")
    expect(approvalProblem({ ...ok, to: "10:00" }, DUE, TODAY)).toBe("serviceCall.errors.window")
    expect(approvalProblem({ ...ok, from: "" }, DUE, TODAY)).toBe("serviceCall.errors.window")
    expect(approvalProblem({ ...ok, date: "2026-12-30" }, DUE, TODAY)).toBe("serviceCall.errors.reason")
    expect(approvalProblem({ ...ok, date: "2026-12-30", reason: "asked" }, DUE, TODAY)).toBeNull()
  })
})

describe("what can be saved now", () => {
  it("only operations see Accept / Refuse, and only for a report", () => {
    expect(serviceChoicesFor(visit, true)).not.toContain("accept")
    expect(serviceChoicesFor({ ...visit, proposed_outcome: "not_wanted" }, true).slice(0, 2)).toEqual(["accept", "refuse"])
    expect(serviceChoicesFor({ ...visit, proposed_outcome: "not_wanted" }, false)).not.toContain("accept")
  })
  it("Tapped by mistake only after a tap", () => {
    expect(serviceChoicesFor(visit, false)).not.toContain("tap_mistake")
    expect(serviceChoicesFor({ ...visit, booking_status: "call_ready" }, false)).toContain("tap_mistake")
  })
  it("a booked visit: operations can still move or close it, others nothing; a started or closed one nothing", () => {
    const booked = { ...visit, booking_status: "confirmed" as const, technician_name: "T" }
    expect(serviceChoicesFor(booked, true)).toEqual(["another_day", "not_in_town", "already_serviced", "not_wanted"])
    expect(serviceChoicesFor({ ...booked, technician_name: null }, true)[0]).toBe("confirm")
    expect(serviceChoicesFor(booked, false)).toEqual([])
    expect(serviceChoicesFor({ ...booked, job_started: true }, true)).toEqual([])
    expect(serviceChoicesFor({ ...visit, status: "completed" }, true)).toEqual([])
  })
})
