import { beforeAll, describe, expect, it } from "vitest"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import i18next from "i18next"
import { initReactI18next } from "react-i18next"
import en from "@/lib/i18n/en.json"
import { ScoreCard } from "@/components/shared/ScoreCard"
import { parseMyScorecard } from "@/services/technicianScorecard"
import { formatValue, PillarDetails } from "./MyScorecardCard"

// Technician scorecard feature 5 (build-docs/features/tech-scorecard-technician-view.md). Shape = technician_my_scorecard
// as the rehearsal returned it (supabase/tests/technician_my_scorecard.test.sql). react-dom/server render, no JSX in .test.ts.

const pillar = (p: string, earned: number, max: number) => ({ pillar: p, earned, max, available: max })
const mine = {
  month: "2026-01-01", as_of: "2026-01-31", config_missing: false,
  scorecard: {
    score: 74.2, grade: "B", points_available: 84,
    pillars: [pillar("attendance", 0, 10), pillar("productivity", 8, 20), pillar("profitability", 25, 25),
      pillar("service_quality", 13, 25), pillar("customer_experience", 7.15, 10), pillar("sales_contribution", 5, 10)],
    metrics: [
      { key: "late_days", pillar: "attendance", points: 4, earned: 2.67, value: 2, zero_at: 6, full_at: 0 },
      { key: "attendance_pct", pillar: "attendance", points: 6, earned: null, value: null, zero_at: 80, full_at: 100 },
      { key: "rework_pct", pillar: "service_quality", points: 12, earned: 6, value: 6, zero_at: 10, full_at: 2 },
      { key: "net_margin_pct", pillar: "profitability", points: 15, earned: 15 },
      { key: "avg_rating", pillar: "customer_experience", points: 7, earned: 7, value: 5, zero_at: 3.5, full_at: 4.8 },
    ],
  },
}

beforeAll(async () => {
  await i18next.use(initReactI18next).init({ lng: "en", resources: { en: { translation: en } }, interpolation: { escapeValue: false } })
})

describe("technician's own scorecard", () => {
  it("parses the RPC shape, including the not-yet-joined null card", () => {
    expect(parseMyScorecard(mine).scorecard?.score).toBe(74.2)
    expect(parseMyScorecard({ ...mine, scorecard: null }).scorecard).toBeNull()
    expect(() => parseMyScorecard({ ...mine, config_missing: "no" })).toThrow()
  })

  it("AC2 money metric shows points only; no ₹ anywhere", () => {
    const html = renderToStaticMarkup(createElement(PillarDetails, { sc: parseMyScorecard(mine).scorecard! }))
    expect(html).toContain("Net profit %")
    expect(html).toContain("15 / 15 pts")
    expect(html).not.toMatch(/Net profit %<\/span><span[^>]*> · /) // no value after the label
    expect(html).not.toContain("₹")
  })

  it("how to improve: value, points and what full marks needs", () => {
    const html = renderToStaticMarkup(createElement(PillarDetails, { sc: parseMyScorecard(mine).scorecard! }))
    expect(html).toContain("Rework %")
    expect(html).toContain(" · 6%")
    expect(html).toContain("Full marks at 2%")
    expect(html).toContain("6 / 12 pts")
    expect(html).toContain("Full marks at 0 days")
    expect(html).toContain("No data") // attendance % had no data
    expect(html).not.toContain("Full marks at 4.8 ★") // already full marks: no hint
    expect(html).not.toMatch(/technician\.profile\.scorecard\.|scorecard\.metrics\./)
  })

  it("AC4 card has text equivalents for ring and bars", () => {
    const html = renderToStaticMarkup(createElement(ScoreCard, { tech: parseMyScorecard(mine).scorecard! }))
    expect(html).toContain('aria-label="Score 74.2 out of 100, grade B"')
    expect(html).toContain('role="meter"')
    expect(html).toContain("Scored on 84 of 100 points")
  })

  it("formatValue by unit", () => {
    const t = i18next.t.bind(i18next) as unknown as (k: string, o?: Record<string, unknown>) => string
    expect(formatValue("rework_pct", 6, t)).toBe("6%")
    expect(formatValue("avg_rating", 4.5, t)).toBe("4.5 ★")
    expect(formatValue("late_days", 1, t)).toBe("1 day")
    expect(formatValue("late_days", 3, t)).toBe("3 days")
    expect(formatValue("calls_per_day", 4.25, t)).toBe("4.25")
  })
})
