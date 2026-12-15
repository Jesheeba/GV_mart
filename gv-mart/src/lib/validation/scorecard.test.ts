import { describe, expect, it } from "vitest"
import { METRICS, PILLARS, scorecardMetricEditSchema, scorecardSaveProblem, type MetricKey, type ScorecardMetricEdit } from "./scorecard"

// build-docs/features/tech-scorecard-scoring.md — defaults as seeded by 20270217100100_scorecard_metrics.sql
const DEFAULTS: Record<MetricKey, [number, number, number]> = {
  attendance_pct: [6, 80, 100], late_days: [4, 6, 0], completion_pct: [8, 70, 95], calls_per_day: [6, 2, 5], productive_hours_pct: [6, 40, 70],
  net_margin_pct: [15, 0, 20], gross_margin_pct: [10, 10, 40], rework_pct: [12, 10, 2], first_time_fix_pct: [8, 70, 95], pending_pct: [5, 25, 5],
  avg_rating: [7, 3.5, 4.8], review_count: [3, 0, 20], referral_revenue: [5, 0, 100000], lead_conversion_pct: [5, 0, 25],
}
const rows = (): ScorecardMetricEdit[] =>
  (Object.keys(DEFAULTS) as MetricKey[]).map((key) => ({ key, points: DEFAULTS[key][0], zero_at: DEFAULTS[key][1], full_at: DEFAULTS[key][2], is_active: true }))

describe("tech-scorecard-scoring", () => {
  it("defaults: 14 metrics, 100 points, pillar maxima of photo 4", () => {
    expect(Object.keys(METRICS)).toHaveLength(14)
    expect(scorecardSaveProblem(rows())).toBeNull()
    const byPillar = Object.fromEntries(PILLARS.map((p) => [p, rows().filter((r) => METRICS[r.key].pillar === p).reduce((s, r) => s + r.points, 0)]))
    expect(byPillar).toEqual({ attendance: 10, productivity: 20, profitability: 25, service_quality: 25, customer_experience: 10, sales_contribution: 10 })
  })

  it("AC2: total of 99 is refused with the total in the message", () => {
    const r = rows()
    r[0].points = 5
    expect(scorecardSaveProblem(r)).toEqual({ key: "masters.scorecard.errors.total", total: "99" })
  })

  it("inactive metrics don't count toward 100", () => {
    const r = rows()
    r.find((x) => x.key === "review_count")!.is_active = false
    r.find((x) => x.key === "avg_rating")!.points = 10
    expect(scorecardSaveProblem(r)).toBeNull()
  })

  it("whole pillar inactive is refused", () => {
    const r = rows()
    for (const x of r) if (METRICS[x.key].pillar === "customer_experience") x.is_active = false
    r.find((x) => x.key === "rework_pct")!.points = 22
    expect(scorecardSaveProblem(r)).toEqual({ key: "masters.scorecard.errors.pillarEmpty" })
  })

  it("decimal points that add to 100 are accepted (no float drift)", () => {
    const r = rows()
    r[0].points = 5.7
    r[1].points = 4.3
    expect(scorecardSaveProblem(r)).toBeNull()
  })

  it("row validation: 0 points, text, same targets refused; negative targets allowed", () => {
    const base = { key: "late_days", points: "4", zero_at: "6", full_at: "0", is_active: true }
    expect(scorecardMetricEditSchema.safeParse(base).success).toBe(true)
    expect(scorecardMetricEditSchema.safeParse({ ...base, points: "0" }).success).toBe(false)
    expect(scorecardMetricEditSchema.safeParse({ ...base, points: "101" }).success).toBe(false)
    expect(scorecardMetricEditSchema.safeParse({ ...base, zero_at: "abc" }).success).toBe(false)
    const same = scorecardMetricEditSchema.safeParse({ ...base, zero_at: "3", full_at: "3" })
    expect(same.success).toBe(false)
    if (!same.success) expect(same.error.issues[0].message).toBe("masters.scorecard.errors.sameTargets")
    expect(scorecardMetricEditSchema.safeParse({ key: "net_margin_pct", points: "15", zero_at: "-10", full_at: "20", is_active: true }).success).toBe(true)
  })

  it("unknown metric key refused", () => {
    expect(scorecardMetricEditSchema.safeParse({ key: "bogus", points: "4", zero_at: "6", full_at: "0", is_active: true }).success).toBe(false)
  })
})
