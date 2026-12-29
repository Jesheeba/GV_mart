import { supabase } from "@/lib/supabase"
import { serviceOutcomeAsks, type ApprovalInput, type ServiceCallInput, type ServiceVisit } from "@/lib/serviceVisitCall"

/** The visit behind a call task; null when it is gone or not this person's to see. */
export async function getServiceVisit(commitmentId: string): Promise<ServiceVisit | null> {
  const { data, error } = await supabase.rpc("get_service_visit", { p_commitment_id: commitmentId })
  if (error) throw error
  return data as unknown as ServiceVisit | null
}

export type ApprovalResult = { approved: boolean; assigned?: boolean; reason_key?: string | null; technician_name?: string | null }

/** Books date, time and technician together, or nothing (approved false + reason_key). No technician = Automatic. */
export async function approveServiceVisit(commitmentId: string, v: ApprovalInput): Promise<ApprovalResult> {
  const { data, error } = await supabase.rpc("approve_service_visit", {
    p_commitment_id: commitmentId,
    p_date: v.date,
    p_from: v.from,
    p_to: v.to,
    p_technician_id: v.technicianId || null,
    p_reason: v.reason.trim() || null,
  })
  if (error) throw error
  return data as unknown as ApprovalResult
}

/** Sends only what the chosen result asks for, so a leftover value from another choice is never saved. */
export async function logServiceCall(commitmentId: string, v: ServiceCallInput): Promise<void> {
  const pick = (f: Parameters<typeof serviceOutcomeAsks>[1], value: string) => (serviceOutcomeAsks(v.outcome, f) && value ? value : null)
  const { error } = await supabase.rpc("log_service_call", {
    p_commitment_id: commitmentId,
    p_outcome: v.outcome,
    p_note: v.note.trim() || null,
    p_date: pick("date", v.date),
    p_time: pick("time", v.time),
    p_assignee_id: pick("assignee", v.assigneeId),
  })
  if (error) throw error
}
