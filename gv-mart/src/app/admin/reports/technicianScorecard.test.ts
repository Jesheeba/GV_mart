import { beforeAll, describe, expect, it } from "vitest"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { MemoryRouter } from "react-router-dom"
import i18next from "i18next"
import { initReactI18next } from "react-i18next"
import en from "@/lib/i18n/en.json"
import { GradeChip, ScoreCard } from "@/components/shared/ScoreCard"
import { fillPct, parseScorecard, shareOf, type TechnicianScore } from "@/services/technicianScorecard"
import { ScorecardDetail } from "./TechnicianScorecardTab"

// Technician scorecard feature 4 (build-docs/features/tech-scorecard-reports-tab.md). The fixture is technician A from
// supabase/tests/report_technician_scorecard.test.sql, as report_technician_scorecard returned it in the rehearsal.
// Rendered with react-dom/server (no jsdom/testing-library in this project; .test.ts files get no JSX, hence createElement).

const pillars = [
  { pillar: "attendance", earned: 3.33, max: 10, available: 10 },
  { pillar: "productivity", earned: 0, max: 20, available: 20 },
  { pillar: "profitability", earned: 0, max: 25, available: 25 },
  { pillar: "service_quality", earned: 0, max: 25, available: 25 },
  { pillar: "customer_experience", earned: 5.68, max: 10, available: 10 },
  { pillar: "sales_contribution", earned: 5.5, max: 10, available: 10 },
]
const metric = (key: string, pillar: string, value: number | null, points: number, earned: number | null) =>
  ({ key, pillar, value, points, earned, zero_at: 0, full_at: 1 })

const techA = {
  technician_id: "a", name: "Tech A",
  attendance: { working_days: 27, leave_days: 2, present_days: 3, absent_days: 23, late_days: 1, late_hours: 0.5,
    paid_hours: 21.5, overtime_hours: 0.5, productive_hours: 2.5, travel_hours: 1.5, idle_hours: 17.5 },
  calls: { assigned: 4, completed: 2, pending: 1, cancelled: 1, paid: 2, amc: 1, warranty: 1, rework: 0, other: 0,
    rework_responsible: 1, first_time_fix: 1, first_time_fix_base: 2, paid_completed: 1, paid_call_avg: 1000 },
  employee_cost: { accommodation: 0, food: 1000, other: 0, mobile: 0, travel: 0, petrol: 0, esi_pf: 0, overtime: 500,
    rewards: 0, incentive: 500, salary: 2000, total: 4000, payroll_computed: true, fixed_from: "2026-01-01" },
  profit: { revenue: 11000, spare_cost: 6500, employee_cost: 4000, overhead: 3300, total_cost: 13800, gross_profit: 500,
    net_profit: -2800, missing_cost_lines: 2, avg_cost_per_call: 6900 },
  contribution: { leads: 3, converted: 1, amc_value: 5000, service_value: 2000, product_value: 3000, referral_revenue: 10000,
    avg_rating: 4.5, rating_count: 2, google_reviews: 1, incentive: 500 },
  metrics: [
    metric("attendance_pct", "attendance", 8, 6, 0), metric("late_days", "attendance", 1, 4, 3.33),
    metric("completion_pct", "productivity", 50, 8, 0), metric("calls_per_day", "productivity", 0.67, 6, 0),
    metric("productive_hours_pct", "productivity", 11.6, 6, 0), metric("net_margin_pct", "profitability", -25.5, 15, 0),
    metric("gross_margin_pct", "profitability", 4.5, 10, 0), metric("rework_pct", "service_quality", 50, 12, 0),
    metric("first_time_fix_pct", "service_quality", 50, 8, 0), metric("pending_pct", "service_quality", 25, 5, 0),
    metric("avg_rating", "customer_experience", 4.5, 7, 5.38), metric("review_count", "customer_experience", 2, 3, 0.3),
    metric("referral_revenue", "sales_contribution", 10000, 5, 0.5), metric("lead_conversion_pct", "sales_contribution", 33.3, 5, 5),
  ],
  pillars, score: 14.5, grade: "D", points_available: 100,
}
const master = { month: "2026-01-01", as_of: "2026-01-31", technicians: [techA], unassigned_calls: 1, overhead_pool: 6300,
  company_revenue: 21000, config_missing: false, can_see_costs: true }

/** What report_technician_scorecard strips for a non-master (same key list as the SQL). */
function stripped() {
  const { employee_cost: _e, profit: _p, ...rest } = techA
  const { paid_call_avg: _pa, ...calls } = techA.calls
  const { amc_value: _a, service_value: _s, product_value: _pr, referral_revenue: _r, incentive: _i, ...contribution } = techA.contribution
  const metrics = techA.metrics.map((m) =>
    ["net_margin_pct", "gross_margin_pct", "referral_revenue"].includes(m.key) ? { key: m.key, pillar: m.pillar, points: m.points, earned: m.earned } : m)
  const { overhead_pool: _o, company_revenue: _c, ...top } = master
  return { ...top, can_see_costs: false, technicians: [{ ...rest, calls, contribution, metrics }] }
}

const render = (tech: TechnicianScore, canSeeCosts: boolean) =>
  renderToStaticMarkup(createElement(MemoryRouter, null, createElement(ScorecardDetail, { tech, totalCalls: 7, canSeeCosts })))

beforeAll(async () => {
  await i18next.use(initReactI18next).init({ lng: "en", resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
})

describe("technician scorecard tab", () => {
  it("AC1 master: the fixture's figures land in their sections", () => {
    const data = parseScorecard(master)
    const html = render(data.technicians[0], true)
    for (const s of ["Attendance &amp; work time", "Call productivity", "Technician total employee cost", "Cost &amp; profitability", "Tech contribution"])
      expect(html).toContain(s)
    for (const v of ["21.5 h", "17.5 h", "₹1,000", "₹4,000", "₹11,000", "₹6,500", "₹3,300", "₹13,800", "−₹2,800", "₹6,900", "₹10,000", "₹5,000", "₹2,000", "₹3,000"])
      expect(html).toContain(v)
    expect(html).toContain("3.33 / 4 pts") // late days feed the score
    expect(html).toContain("57.1% of all calls") // 4 of 7
    expect(html).toContain("/admin/technicians/a?tab=costs")
    // of revenue 11,000: spare 6,500 = 59.1%, employee 4,000 = 36.4%, overhead 3,300 = 30%, total 13,800 = 125.5%
    for (const v of ["59.1%", "36.4%", "30%", "125.5%"]) expect(html).toContain(`${v} of revenue`)
    expect(html).toContain("2 line(s) without cost price")
    expect(html).not.toMatch(/reports\.scorecard\.|scorecard\.card\./) // every key resolves
  })

  it("AC3 non-master: no ₹ figure and no cost sections", () => {
    const data = parseScorecard(stripped())
    expect(data.technicians[0].profit).toBeUndefined()
    const html = render(data.technicians[0], false)
    expect(html).not.toContain("₹")
    expect(html).not.toContain("Technician total employee cost")
    expect(html).not.toContain("Cost &amp; profitability")
    expect(html).toContain("0.5 / 5 pts") // referral points still shown, value hidden
    expect(html).not.toMatch(/reports\.scorecard\./)
  })

  it("AC2 a technician without a score is marked, not blank", () => {
    expect(renderToStaticMarkup(createElement(GradeChip, { grade: null }))).toContain("No score")
    const html = renderToStaticMarkup(createElement(ScoreCard, { tech: { score: null, grade: null, pillars: [], points_available: 0 } }))
    expect(html).toContain("No score")
  })

  it("AC4 grade text from the RPC, bar widths = points / max", () => {
    const html = renderToStaticMarkup(createElement(ScoreCard, { tech: parseScorecard(master).technicians[0] }))
    expect(html).toContain(">D<")
    expect(html).toContain("width:33%") // attendance 3.33 / 10
    expect(html).toContain("width:57%") // customer experience 5.68 / 10
    expect(html).toContain('aria-valuenow="3.33"')
    expect(fillPct(10.5, 12)).toBe(88)
    expect(fillPct(null, 10)).toBe(0)
    expect(fillPct(5, 0)).toBe(0)
  })

  it("rescaled score says how many points it was scored on", () => {
    const html = renderToStaticMarkup(createElement(ScoreCard, { tech: { ...parseScorecard(master).technicians[0], points_available: 84 } }))
    expect(html).toContain("Scored on 84 of 100 points")
  })

  it("shareOf: one decimal, null on zero whole", () => {
    expect(shareOf(4, 7)).toBe(57.1)
    expect(shareOf(1, 0)).toBeNull()
  })

  it("rejects a response of the wrong shape", () => {
    expect(() => parseScorecard({ technicians: "nope" })).toThrow()
    expect(() => parseScorecard({ ...master, technicians: [{ ...techA, pillars: [{ pillar: "bogus", earned: 1, max: 1, available: 1 }] }] })).toThrow()
  })
})
