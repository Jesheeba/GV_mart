import { supabase } from "@/lib/supabase"
import type { Tables } from "@/types/database"
import type { ScorecardMetricEdit } from "@/lib/validation/scorecard"

// Technician scorecard feature 2 (20270217100100). Master only — enforced by RLS and the RPC.
export type ScorecardMetricRow = Tables<"scorecard_metrics">

export async function listScorecardMetrics(orgId: string): Promise<ScorecardMetricRow[]> {
  const { data, error } = await supabase.from("scorecard_metrics").select("*").eq("org_id", orgId).order("sort")
  if (error) throw error
  return data ?? []
}

/** Saves every row in one transaction; the RPC refuses unless active points total 100 and each pillar keeps a metric. */
export async function saveScorecardMetrics(rows: ScorecardMetricEdit[]): Promise<void> {
  const { error } = await supabase.rpc("set_scorecard_metrics", { p_rows: rows })
  if (error) throw error
}
