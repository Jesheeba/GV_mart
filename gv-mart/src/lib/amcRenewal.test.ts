import { describe, expect, it } from "vitest"
import { RENEWAL_OUTCOMES, outcomesFor, renewAmcSchema, renewalCallProblem, type RenewalCallInput, type RenewalOutcome } from "./amcRenewal"

const TODAY = "2026-12-28"
const full: Omit<RenewalCallInput, "outcome"> = { date: TODAY, time: "11:00", note: "note", amount: "1099", assigneeId: "u1", reason: "price_high" }
const empty: Omit<RenewalCallInput, "outcome"> = { date: "", time: "", note: "", amount: "", assigneeId: "", reason: "" }

describe("renewal call results (amc-call-outcomes C1)", () => {
  it.each(Object.keys(RENEWAL_OUTCOMES) as RenewalOutcome[])("%s saves when its fields are filled, and only then", (outcome) => {
    expect(renewalCallProblem({ outcome, ...full }, TODAY)).toBeNull()
    const needsNothing = RENEWAL_OUTCOMES[outcome].length === 0
    expect(renewalCallProblem({ outcome, ...empty }, TODAY) === null).toBe(needsNothing)
  })
  it("refuses a date before today", () => {
    expect(renewalCallProblem({ outcome: "move_day", ...full, date: "2026-12-27" }, TODAY)).toBe("amcRenewal.errors.date")
  })
  it("needs a note when the reason is Other", () => {
    expect(renewalCallProblem({ outcome: "declined", ...full, reason: "other", note: " " }, TODAY)).toBe("amcRenewal.errors.note")
    expect(renewalCallProblem({ outcome: "declined", ...full, note: "" }, TODAY)).toBeNull()
  })
  it("refuses a zero or wrong amount", () => {
    expect(renewalCallProblem({ outcome: "promised_payment", ...full, amount: "0" }, TODAY)).toBe("amcRenewal.errors.amount")
    expect(renewalCallProblem({ outcome: "promised_payment", ...full, amount: "abc" }, TODAY)).toBe("amcRenewal.errors.amount")
  })
  it("offers only Reopen on a closed renewal, and never on an open one (C4)", () => {
    expect(outcomesFor("declined")).toEqual(["reopen"])
    expect(outcomesFor("follow_up")).not.toContain("reopen")
    expect(outcomesFor("pending")).toHaveLength(9)
  })
})

describe("renewAmcSchema", () => {
  const ok = { planId: "0b6a7c1e-3f1d-4c57-9a55-0d5a2f0c9b11", paymentMethod: "cash", txnId: "", paymentDescription: "" }
  it("needs a plan and a payment method", () => {
    expect(renewAmcSchema.safeParse(ok).success).toBe(true)
    expect(renewAmcSchema.safeParse({ ...ok, planId: "" }).success).toBe(false)
    expect(renewAmcSchema.safeParse({ ...ok, paymentMethod: "" }).success).toBe(false)
  })
  it("needs the transfer details", () => {
    expect(renewAmcSchema.safeParse({ ...ok, paymentMethod: "transfer" }).success).toBe(false)
  })
})
