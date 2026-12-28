import { supabase } from "@/lib/supabase"
import type { Database, Enums } from "@/types/database"
import { outcomeAsks, type RenewalCallInput } from "@/lib/amcRenewal"
import type { SellAmcResult } from "@/services/amc"

export type AmcRenewalRow = Database["public"]["Functions"]["list_amc_renewals"]["Returns"][number]

/** One AMC's renewal, or null when it was cancelled. */
export async function getAmcRenewal(contractId: string): Promise<AmcRenewalRow | null> {
  const { data, error } = await supabase.rpc("list_amc_renewals", { p_contract_id: contractId })
  if (error) throw error
  return data?.[0] ?? null
}

export async function listRenewalPeople(orgId: string) {
  const { data, error } = await supabase.rpc("list_renewal_people", { p_org: orgId })
  if (error) throw error
  return data ?? []
}

/** Sends only what the chosen result asks for, so a leftover value from another choice is never saved. */
export async function logRenewalCall(contractId: string, v: RenewalCallInput): Promise<void> {
  const pick = (f: Parameters<typeof outcomeAsks>[1], value: string) => (outcomeAsks(v.outcome, f) && value ? value : null)
  const amount = pick("amount", v.amount)
  const { error } = await supabase.rpc("log_amc_renewal_followup", {
    p_contract_id: contractId,
    p_outcome: v.outcome,
    p_note: v.note.trim() || null,
    p_next_date: pick("date", v.date),
    p_next_time: pick("time", v.time),
    p_reason: pick("reason", v.reason),
    p_amount: amount === null ? null : Number(amount),
    p_assignee_id: pick("assignee", v.assigneeId),
  })
  if (error) throw error
}

export type RenewAmcInput = {
  contractId: string
  planId: string
  paymentMethod: Enums<"payment_method">
  txnId?: string | null
  paymentDescription?: string | null
  gstInclusive: boolean
  noGst: boolean
}

export async function renewAmcContract(input: RenewAmcInput): Promise<SellAmcResult> {
  const { data, error } = await supabase.rpc("renew_amc_contract", {
    p_contract_id: input.contractId,
    p_plan_id: input.planId,
    p_payment_method: input.paymentMethod,
    p_txn_id: input.txnId || null,
    p_payment_description: input.paymentDescription || null,
    p_gst_inclusive: input.gstInclusive,
    p_no_gst: input.noGst,
  })
  if (error) throw error
  return data as unknown as SellAmcResult
}

export type AmcRunResult = { renewal?: number; service?: number; carried?: number; error?: string | null }

/** Master only: does the nightly AMC work now. Safe to repeat. */
export async function runAmcAutomationNow(): Promise<AmcRunResult> {
  const { data, error } = await supabase.rpc("run_amc_automation_now")
  if (error) throw error
  return (data ?? {}) as AmcRunResult
}
