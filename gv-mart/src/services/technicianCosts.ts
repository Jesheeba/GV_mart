import { supabase } from "@/lib/supabase"
import type { Tables } from "@/types/database"
import { employeeCostSchema, type CostProfileInput, type EmployeeCost, type MonthCostsInput } from "@/lib/validation/technicianCosts"

// Technician scorecard feature 1 (20270217100000). Master only — enforced by RLS and the RPC, not here.
export type CostProfileRow = Tables<"technician_cost_profile">
export type MonthCostsRow = Tables<"technician_month_costs">

export async function listCostProfiles(technicianId: string): Promise<CostProfileRow[]> {
  const { data, error } = await supabase
    .from("technician_cost_profile")
    .select("*")
    .eq("technician_id", technicianId)
    .order("effective_month", { ascending: false })
  if (error) throw error
  return data ?? []
}

/** Upsert: saving again for the same effective month corrects that row instead of failing on the unique key. */
export async function saveCostProfile(orgId: string, technicianId: string, input: CostProfileInput): Promise<void> {
  const { error } = await supabase.from("technician_cost_profile").upsert(
    {
      org_id: orgId,
      technician_id: technicianId,
      effective_month: input.effectiveMonth,
      accommodation: input.accommodation,
      food: input.food,
      esi_pf: input.esiPf,
      other: input.other,
    },
    { onConflict: "technician_id,effective_month" },
  )
  if (error) throw error
}

export async function deleteCostProfile(id: string): Promise<void> {
  const { error } = await supabase.from("technician_cost_profile").delete().eq("id", id)
  if (error) throw error
}

export async function getMonthCosts(technicianId: string, period: string): Promise<MonthCostsRow | null> {
  const { data, error } = await supabase
    .from("technician_month_costs")
    .select("*")
    .eq("technician_id", technicianId)
    .eq("period", period)
    .maybeSingle()
  if (error) throw error
  return data
}

export async function saveMonthCosts(orgId: string, technicianId: string, input: MonthCostsInput): Promise<void> {
  const { error } = await supabase.from("technician_month_costs").upsert(
    { org_id: orgId, technician_id: technicianId, period: input.period, overtime: input.overtime, travel: input.travel, rewards: input.rewards },
    { onConflict: "technician_id,period" },
  )
  if (error) throw error
}

export async function getEmployeeCost(technicianId: string, period: string): Promise<EmployeeCost> {
  const { data, error } = await supabase.rpc("technician_employee_cost", { p_technician_id: technicianId, p_period: period })
  if (error) throw error
  return employeeCostSchema.parse(data)
}
