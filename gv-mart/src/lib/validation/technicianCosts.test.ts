import { describe, expect, it } from "vitest"
import { costProfileSchema, EMPLOYEE_COST_LINES, employeeCostSchema, monthCostsSchema } from "./technicianCosts"

// build-docs/features/tech-scorecard-cost-inputs.md
describe("tech-scorecard-cost-inputs", () => {
  it("AC5: rejects a negative amount", () => {
    const r = monthCostsSchema.safeParse({ period: "2026-12-01", overtime: "-1", travel: "", rewards: "" })
    expect(r.success).toBe(false)
    if (!r.success) expect(r.error.issues[0].message).toBe("technicians.costs.errors.amount")
  })

  it("AC5: rejects non-numeric text and more than 2 decimals", () => {
    expect(monthCostsSchema.safeParse({ period: "2026-12-01", overtime: "abc", travel: "", rewards: "" }).success).toBe(false)
    expect(monthCostsSchema.safeParse({ period: "2026-12-01", overtime: "1.234", travel: "", rewards: "" }).success).toBe(false)
  })

  it("blank amounts save as 0; valid amounts become numbers", () => {
    const r = costProfileSchema.parse({ effectiveMonth: "2026-12-01", accommodation: "2000", food: " 2500.50 ", esiPf: "", other: "0" })
    expect(r).toEqual({ effectiveMonth: "2026-12-01", accommodation: 2000, food: 2500.5, esiPf: 0, other: 0 })
  })

  it("edge: month must be the 1st of a month (same rule as the DB check)", () => {
    expect(costProfileSchema.safeParse({ effectiveMonth: "2026-12-05", accommodation: "", food: "", esiPf: "", other: "" }).success).toBe(false)
    expect(costProfileSchema.safeParse({ effectiveMonth: "", accommodation: "", food: "", esiPf: "", other: "" }).success).toBe(false)
  })

  it("edge: absurd amount (over ₹1 crore) rejected", () => {
    expect(monthCostsSchema.safeParse({ period: "2026-12-01", overtime: "10000001", travel: "", rewards: "" }).success).toBe(false)
  })

  it("sheet has the client's 11 lines, each once, from payroll / fixed / month", () => {
    const keys = EMPLOYEE_COST_LINES.map(([k]) => k)
    expect(keys).toHaveLength(11)
    expect(new Set(keys).size).toBe(11)
    expect(EMPLOYEE_COST_LINES.filter(([, s]) => s === "payroll").map(([k]) => k).sort()).toEqual(["incentive", "mobile", "petrol", "salary"])
    expect(EMPLOYEE_COST_LINES.filter(([, s]) => s === "fixed").map(([k]) => k).sort()).toEqual(["accommodation", "esi_pf", "food", "other"])
    expect(EMPLOYEE_COST_LINES.filter(([, s]) => s === "month").map(([k]) => k).sort()).toEqual(["overtime", "rewards", "travel"])
  })

  it("AC6: parses the RPC's jsonb (numeric strings or numbers) and keeps the flags", () => {
    const rpc = {
      accommodation: 2000, food: "2500.00", other: 4500, mobile: 300, travel: 2000, petrol: 1000, esi_pf: 1500,
      overtime: 1000, rewards: 1500, incentive: 10000, salary: 19900, total: 46200, payroll_computed: true, fixed_from: "2026-12-01",
    }
    const r = employeeCostSchema.parse(rpc)
    expect(r.food).toBe(2500)
    expect(EMPLOYEE_COST_LINES.reduce((s, [k]) => s + r[k], 0)).toBe(r.total)
    expect(r.payroll_computed).toBe(true)
  })

  it("edge: a malformed RPC response is rejected, not shown as ₹0", () => {
    expect(employeeCostSchema.safeParse({ total: 1 }).success).toBe(false)
  })
})
