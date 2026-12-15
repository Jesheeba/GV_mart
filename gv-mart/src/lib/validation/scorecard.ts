import { z } from "zod"

/** Technician scorecard (build-docs/features/tech-scorecard-scoring.md). Pillars and metrics in display order — the
 *  pillar/metric pairs are also enforced by the DB check on scorecard_metrics. Messages are i18n keys. */
export const PILLARS = ["attendance", "productivity", "profitability", "service_quality", "customer_experience", "sales_contribution"] as const
export type Pillar = (typeof PILLARS)[number]

export type MetricUnit = "pct" | "days" | "perDay" | "stars" | "count" | "rupees"
export const METRICS = {
  attendance_pct: { pillar: "attendance", unit: "pct" },
  late_days: { pillar: "attendance", unit: "days" },
  completion_pct: { pillar: "productivity", unit: "pct" },
  calls_per_day: { pillar: "productivity", unit: "perDay" },
  productive_hours_pct: { pillar: "productivity", unit: "pct" },
  net_margin_pct: { pillar: "profitability", unit: "pct" },
  gross_margin_pct: { pillar: "profitability", unit: "pct" },
  rework_pct: { pillar: "service_quality", unit: "pct" },
  first_time_fix_pct: { pillar: "service_quality", unit: "pct" },
  pending_pct: { pillar: "service_quality", unit: "pct" },
  avg_rating: { pillar: "customer_experience", unit: "stars" },
  review_count: { pillar: "customer_experience", unit: "count" },
  referral_revenue: { pillar: "sales_contribution", unit: "rupees" },
  lead_conversion_pct: { pillar: "sales_contribution", unit: "pct" },
} as const satisfies Record<string, { pillar: Pillar; unit: MetricUnit }>
export type MetricKey = keyof typeof METRICS

const num = (msg: string) =>
  z
    .string()
    .trim()
    .refine((v) => /^-?\d+(\.\d{1,2})?$/.test(v), msg)
    .transform(Number)

/** One edited row of the Masters → Scorecard targets table (inputs are strings). */
export const scorecardMetricEditSchema = z
  .object({
    key: z.enum(Object.keys(METRICS) as [MetricKey, ...MetricKey[]]),
    points: num("masters.scorecard.errors.points").refine((n) => n > 0 && n <= 100, "masters.scorecard.errors.points"),
    zero_at: num("masters.scorecard.errors.target"),
    full_at: num("masters.scorecard.errors.target"),
    is_active: z.boolean(),
  })
  .refine((r) => r.zero_at !== r.full_at, { message: "masters.scorecard.errors.sameTargets", path: ["full_at"] })
export type ScorecardMetricEdit = z.infer<typeof scorecardMetricEditSchema>

/** The save rules the DB also enforces: active points total exactly 100, every pillar keeps an active metric. */
export function scorecardSaveProblem(rows: ScorecardMetricEdit[]): { key: string; total?: string } | null {
  const total = Math.round(rows.filter((r) => r.is_active).reduce((s, r) => s + r.points, 0) * 100) / 100
  if (total !== 100) return { key: "masters.scorecard.errors.total", total: String(total) }
  const activePillars = new Set(rows.filter((r) => r.is_active).map((r) => METRICS[r.key].pillar))
  if (PILLARS.some((p) => !activePillars.has(p))) return { key: "masters.scorecard.errors.pillarEmpty" }
  return null
}
