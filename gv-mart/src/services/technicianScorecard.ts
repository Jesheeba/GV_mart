// Technician scorecard (build-docs/features/tech-scorecard-report.md / -reports-tab.md / -technician-view.md).
// report_technician_scorecard (master/staff) and technician_my_scorecard (own card) return the same shape; money keys
// are simply absent when the caller may not see them, so every money field here is optional.
import { z } from "zod"
import { supabase } from "@/lib/supabase"
import { employeeCostSchema } from "@/lib/validation/technicianCosts"
import { PILLARS } from "@/lib/validation/scorecard"

const n = z.coerce.number()
const nn = n.nullable()

const metricSchema = z.object({
  key: z.string(),
  pillar: z.enum(PILLARS),
  value: nn.optional(),
  points: n,
  earned: nn,
  zero_at: n.optional(),
  full_at: n.optional(),
})

const technicianSchema = z.object({
  technician_id: z.string(),
  name: z.string(),
  attendance: z.object({
    working_days: n, leave_days: n, present_days: n, absent_days: n, late_days: n, late_hours: n,
    paid_hours: n, overtime_hours: n, productive_hours: n, travel_hours: n, idle_hours: n,
  }),
  calls: z.object({
    assigned: n, completed: n, pending: n, cancelled: n, paid: n, amc: n, warranty: n, rework: n, other: n,
    rework_responsible: n, first_time_fix: n, first_time_fix_base: n, paid_completed: n,
    paid_call_avg: nn.optional(),
  }),
  employee_cost: employeeCostSchema.optional(),
  profit: z.object({
    revenue: n, spare_cost: n, employee_cost: n, overhead: n, total_cost: n, gross_profit: n, net_profit: n,
    missing_cost_lines: n, avg_cost_per_call: nn,
  }).optional(),
  contribution: z.object({
    leads: n, converted: n, avg_rating: nn, rating_count: n, google_reviews: n,
    amc_value: n.optional(), service_value: n.optional(), product_value: n.optional(), referral_revenue: n.optional(),
    incentive: n.optional(),
  }),
  metrics: z.array(metricSchema),
  pillars: z.array(z.object({ pillar: z.enum(PILLARS), earned: n, max: n, available: n })),
  score: nn,
  grade: z.string().nullable(),
  points_available: n,
})

const scorecardSchema = z.object({
  month: z.string(),
  as_of: z.string(),
  technicians: z.array(technicianSchema),
  unassigned_calls: n.optional(),
  overhead_pool: n.optional(),
  company_revenue: n.optional(),
  config_missing: z.boolean(),
  can_see_costs: z.boolean(),
})

export type ScorecardMetric = z.infer<typeof metricSchema>
export type TechnicianScore = z.infer<typeof technicianSchema>
export type TechnicianScorecard = z.infer<typeof scorecardSchema>

export const parseScorecard = (data: unknown): TechnicianScorecard => scorecardSchema.parse(data)

/** `p_month` is any date in the month (YYYY-MM-01). */
export async function getTechnicianScorecard(month: string): Promise<TechnicianScorecard> {
  const { data, error } = await (supabase.rpc as unknown as (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string } | null }>)(
    "report_technician_scorecard", { p_month: month },
  )
  if (error) throw error
  return parseScorecard(data)
}

/** Share of a whole in %, one decimal; null when the whole is 0. */
export const shareOf = (part: number, whole: number): number | null => (whole ? Math.round((part * 1000) / whole) / 10 : null)

/** Bar fill for a pillar or metric: earned / max as 0..100 (0 when there is nothing to earn). */
export const fillPct = (earned: number | null, max: number): number =>
  max > 0 && earned != null ? Math.max(0, Math.min(100, Math.round((earned * 100) / max))) : 0

// ── technician's own card (feature 5) ─────────────────────────────────────

const myScorecardSchema = z.object({
  month: z.string(),
  as_of: z.string(),
  config_missing: z.boolean(),
  scorecard: technicianSchema.pick({ score: true, grade: true, points_available: true, pillars: true, metrics: true }).nullable(),
})
export type MyScorecard = z.infer<typeof myScorecardSchema>
export const parseMyScorecard = (data: unknown): MyScorecard => myScorecardSchema.parse(data)

/** The signed-in technician's own card (technician_my_scorecard: no money, own row only). */
export async function getMyScorecard(month: string): Promise<MyScorecard> {
  const { data, error } = await (supabase.rpc as unknown as (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string } | null }>)(
    "technician_my_scorecard", { p_month: month },
  )
  if (error) throw error
  return parseMyScorecard(data)
}
