import { z } from "zod"

/** Messages are i18n keys, resolved via t() at the call site. DB checks (>= 0, 1st of month) are the backstop. */
const amount = z
  .string()
  .trim()
  .transform((v) => (v === "" ? "0" : v))
  .refine((v) => /^\d+(\.\d{1,2})?$/.test(v), "technicians.costs.errors.amount")
  .transform(Number)
  .refine((n) => n <= 10_000_000, "technicians.costs.errors.amount")

const monthStart = z.string().regex(/^\d{4}-\d{2}-01$/, "technicians.costs.errors.month")

export const costProfileSchema = z.object({
  effectiveMonth: monthStart,
  accommodation: amount,
  food: amount,
  esiPf: amount,
  other: amount,
})
export type CostProfileInput = z.infer<typeof costProfileSchema>

export const monthCostsSchema = z.object({
  period: monthStart,
  overtime: amount,
  travel: amount,
  rewards: amount,
})
export type MonthCostsInput = z.infer<typeof monthCostsSchema>

/** The 11 lines of the client's "Technician Total Employee Cost" sheet, in the sheet's order, with where each comes from. */
export const EMPLOYEE_COST_LINES = [
  ["accommodation", "fixed"],
  ["food", "fixed"],
  ["other", "fixed"],
  ["mobile", "payroll"],
  ["travel", "month"],
  ["petrol", "payroll"],
  ["esi_pf", "fixed"],
  ["overtime", "month"],
  ["rewards", "month"],
  ["incentive", "payroll"],
  ["salary", "payroll"],
] as const
export type EmployeeCostLine = (typeof EMPLOYEE_COST_LINES)[number][0]

const money = z.coerce.number()
export const employeeCostSchema = z.object({
  ...(Object.fromEntries(EMPLOYEE_COST_LINES.map(([k]) => [k, money])) as Record<EmployeeCostLine, typeof money>),
  total: money,
  payroll_computed: z.boolean(),
  fixed_from: z.string().nullable(),
})
export type EmployeeCost = z.infer<typeof employeeCostSchema>
