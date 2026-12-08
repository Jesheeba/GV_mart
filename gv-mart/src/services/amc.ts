import { supabase } from "@/lib/supabase"
import { fetchAllPages } from "@/lib/fetchAllPages"
import { nonTechnicianReferrerArgs, type ReferrerValue } from "@/lib/referrer"
import type { Enums, Tables } from "@/types/database"

export type AmcContractRow = Tables<"amc_contracts">
export type WarrantyRow = Tables<"warranties">
export type AmcStatus = Enums<"amc_status">

export type AmcContractListItem = AmcContractRow & {
  customers: { name: string; mobile: string } | null
  products: { name: string } | null
  amc_plans: { name: string; years: number; price: number; price_per_year: number | null } | null
}

export type WarrantyListItem = WarrantyRow & {
  customers: { name: string; mobile: string } | null
  products: { name: string } | null
}

/** `excludeTest` (KPI step 1): dashboards pass true so tiles skip contracts of a customer flagged `is_test`. */
export async function listAmcContracts(orgId: string, opts: { excludeTest?: boolean } = {}): Promise<AmcContractListItem[]> {
  const customers = opts.excludeTest ? "customers!inner(name, mobile)" : "customers(name, mobile)"
  const build = () => {
    let query = supabase
      .from("amc_contracts")
      .select(`*, ${customers}, products(name), amc_plans(name, years, price, price_per_year)`)
      .eq("org_id", orgId)
      .order("expiry_date")
      .order("id")
    if (opts.excludeTest) query = query.eq("customers.is_test", false)
    return query
  }
  const data = await fetchAllPages((from, to) => build().range(from, to))
  return data as unknown as AmcContractListItem[]
}

/** serial numbers S4/S5: set, change or clear (office) / fill an empty one (job technician). Blank clears. */
export async function setWarrantySerial(input: { warrantyId: string; serial: string }): Promise<void> {
  const { error } = await supabase.rpc("set_warranty_serial", { p_warranty_id: input.warrantyId, p_serial: input.serial })
  if (error) throw error
}

export async function listWarranties(orgId: string): Promise<WarrantyListItem[]> {
  const data = await fetchAllPages((from, to) =>
    supabase
      .from("warranties")
      .select("*, customers(name, mobile), products(name)")
      .eq("org_id", orgId)
      .order("expiry_date")
      .order("id")
      .range(from, to)
  )
  return data as unknown as WarrantyListItem[]
}

export async function refreshAmcStatuses(orgId: string) {
  const { error } = await supabase.rpc("refresh_amc_statuses", { p_org_id: orgId })
  if (error) throw error
}

export type SellAmcInput = {
  orgId: string
  customerId: string
  productId: string
  planId: string
  startDate: string
  /** Fix 1: choose a duration other than the plan's own default `years`.
   * Optional — sell_amc_plan falls back to the plan's own years when
   * omitted, for backward compatibility. */
  years?: number
  /** Rewards spec (2026-08-04) — optional finder-credit referral. Ignored server-side if the id doesn't resolve to a technician in this org. */
  referredByTechnicianId?: string | null
  /** Only a master's confirmation is honoured server-side; a start date beyond amc_backdate_max_days is refused without it. */
  confirmBackdated?: boolean
  /** Referral sources (20261228100000): a non-technician referrer routes through sell_amc_plan_with_referrer. */
  referrer?: ReferrerValue | null
  /** gst-everywhere: the sale bills an AMC invoice. No method -> invoice left due. */
  paymentMethod?: Enums<"payment_method"> | null
  txnId?: string | null
  paymentDescription?: string | null
  /** Per-bill GST switch. Omitted -> org default. */
  gstInclusive?: boolean
  /** No GST on this bill (no-gst-bill): rate 0. */
  noGst?: boolean
}

export type SellAmcResult = {
  contract_id: string
  invoice_id: string
  total: number
  ticket_ids: string[]
  expiry_date: string
  visits_expected: number
  visits_created: number
  /** Visits that were NOT created because their date was already past: number and the date each would have been on. */
  visits_skipped: { visit_no: number; would_have_been_on: string }[]
  backdated_confirmed: boolean
}

export async function sellAmcPlan(input: SellAmcInput) {
  const args = {
    p_org_id: input.orgId,
    p_customer_id: input.customerId,
    p_product_id: input.productId,
    p_plan_id: input.planId,
    p_start_date: input.startDate,
    p_years: input.years ?? null,
    p_referred_by_technician_id: input.referredByTechnicianId ?? null,
    p_confirm_backdated: input.confirmBackdated ?? false,
    p_payment_method: input.paymentMethod ?? null,
    p_txn_id: input.txnId || null,
    p_payment_description: input.paymentDescription || null,
    p_gst_inclusive: input.gstInclusive ?? null,
    p_no_gst: input.noGst ?? null,
  }
  const extra = nonTechnicianReferrerArgs(input.referrer)
  const { data, error } = extra ? await supabase.rpc("sell_amc_plan_with_referrer", { ...args, ...extra }) : await supabase.rpc("sell_amc_plan", args)
  if (error) throw error
  return data as unknown as SellAmcResult
}

export type AmcContractDetail = AmcContractListItem

export async function getAmcContract(id: string): Promise<AmcContractDetail> {
  const { data, error } = await supabase
    .from("amc_contracts")
    .select("*, customers(name, mobile), products(name), amc_plans(name, years, price, price_per_year)")
    .eq("id", id)
    .single()
  if (error) throw error
  return data as unknown as AmcContractDetail
}

export type AmcContractVisit = {
  id: string
  name_of_complaint: string | null
  status: Enums<"ticket_status">
  appointments: { id: string; scheduled_at: string | null; status: Enums<"appointment_status"> }[]
}

/** All visit tickets `sell_amc_plan`/`renew_amc_plan` scheduled for one contract (IMPROVEMENT #4). */
export async function listAmcContractVisits(contractId: string): Promise<AmcContractVisit[]> {
  // `contract_id` (migration 20260713090000) predates the next regeneration of
  // types/database.ts, so the generated service_tickets Row type doesn't know
  // it yet — cast the column name so `.eq()` accepts the real, live column.
  const { data, error } = await supabase
    .from("service_tickets")
    .select("id, name_of_complaint, status, appointments(id, scheduled_at, status)")
    .eq("contract_id" as "id", contractId)
    .order("created_at")
  if (error) throw error
  return (data ?? []) as unknown as AmcContractVisit[]
}

/** RO products only — AMC (Design Deltas §14/17) is sold only on RO. */
export async function listRoProducts(orgId: string) {
  const { data, error } = await supabase
    .from("products")
    .select("id, name, brands(name), models(name), product_categories(name)")
    .eq("org_id", orgId)
    .eq("category", "ro")
    // Task 6 (2026-07-30): don't offer an admin-disabled product for a new
    // AMC sale — see 20260730170000_product_spare_mapping_and_active_flags.sql.
    .eq("is_active", true)
    .order("name")
  if (error) throw error
  return data ?? []
}
