import { supabase } from "@/lib/supabase"
import { fetchAllPages } from "@/lib/fetchAllPages"
import { normaliseGstin } from "@/lib/gstin"
import { itemNameLookup } from "@/services/sales"
import { pickHistoryVisit } from "@/services/techniciansAdmin"
import type { Enums, Tables } from "@/types/database"
import type { FamilyRelation } from "@/lib/validation/customer"
import type { DuplicateContactMatch } from "@/lib/duplicateContactWarning"

export type CustomerRow = Tables<"customers">
// `relation` (migration 20260703130000_family_member_relation.sql) and
// `profession` (20260915100000_family_member_profession.sql) both post-date
// the last database.ts regen — extended locally, same precedent as
// SettingsWithSla in services/service.ts.
export type MemberRow = Tables<"customer_members"> & {
  relation: FamilyRelation | null
  moved_out_at: string | null
  profession: string | null
  /** Optional member email (20261012110000_customer_member_email.sql). */
  email: string | null
  google_review_stars: number | null
  google_review_logged_at: string | null
  // Technician KPI review attribution (2026-09-22) — see
  // 20260922120000_technician_kpi_review_attribution.sql. Only set by
  // log_technician_google_review (technician-side, photo mandatory); the
  // admin-side logMemberGoogleReview below never sets these, so an
  // admin-logged claim has no job/technician attribution and doesn't count
  // toward any technician's KPI.
  google_review_ticket_id: string | null
  google_review_technician_id: string | null
  google_review_photo_url: string | null
  /** sale-review-member (20270205100000): staff who logged the review + the sale's primary invoice, set by trigger. */
  google_review_logged_by?: string | null
  google_review_invoice_id?: string | null
}
export type AddressRow = Tables<"addresses">

export type CustomerListItem = CustomerRow & {
  addresses: Pick<AddressRow, "area" | "pincode" | "address_type" | "is_primary" | "lat" | "lng">[]
  member_count: { count: number }[]
}

export type CustomerListFilters = {
  search?: string
  addressType?: Enums<"address_type">
  area?: string
  pincode?: string
  hasAmc?: boolean
  hasWarranty?: boolean
  /** AMC contract within the org's renewal window (amc_contracts.status = 'due_soon'). */
  amcDueSoon?: boolean
  /** Registered 180+ days ago with no invoice or service ticket in the last 180 days. */
  dormant?: boolean
  /** source = 'customer_app' — auto-onboarded via Google sign-in, not entered by staff. */
  appSourced?: boolean
  /** needs_review = true — auto-onboarding couldn't link a confident match; flagged for a human. */
  needsReview?: boolean
}

const PAGE_SIZE = 20
const DORMANT_WINDOW_DAYS = 180

async function idsMatchingAddressFilter(
  orgId: string,
  { addressType, area, pincode }: CustomerListFilters
): Promise<string[] | null> {
  if (!addressType && !area && !pincode) return null
  const build = () => {
    let q = supabase.from("addresses").select("customer_id").eq("org_id", orgId).order("id")
    if (addressType) q = q.eq("address_type", addressType)
    if (area) q = q.eq("area", area)
    if (pincode) q = q.eq("pincode", pincode)
    return q
  }
  // Paged: max_rows = 1000 would otherwise silently drop matching customers.
  const data = await fetchAllPages((from, to) => build().range(from, to))
  return [...new Set(data.map((r) => r.customer_id))]
}

/**
 * The quick search box's free text — matches name/mobile on the customer
 * itself OR area/pincode on any of their addresses (unlike the dedicated
 * Area/Pincode filter inputs above, which are exact matches on a single
 * chosen value).
 */
async function idsMatchingSearchTerm(orgId: string, term: string): Promise<string[]> {
  const q = term.trim().replace(/[%,]/g, "")
  if (!q) return []
  // paged (audit 2026-12-01): a broad term like an area name can match more than 1000 rows
  const [byNameOrMobile, byAddress] = await Promise.all([
    fetchAllPages((from, to) =>
      supabase.from("customers").select("id").eq("org_id", orgId).or(`name.ilike.%${q}%,mobile.ilike.%${q}%,email.ilike.%${q}%`).order("id").range(from, to)
    ),
    fetchAllPages((from, to) =>
      supabase.from("addresses").select("customer_id").eq("org_id", orgId).or(`area.ilike.%${q}%,pincode.ilike.%${q}%`).order("id").range(from, to)
    ),
  ])
  return [...new Set([...byNameOrMobile.map((r) => r.id), ...byAddress.map((r) => r.customer_id)])]
}

async function idsWithAmc(orgId: string): Promise<string[]> {
  const data = await fetchAllPages((from, to) => supabase.from("amc_contracts").select("customer_id").eq("org_id", orgId).order("id").range(from, to))
  return [...new Set(data.map((r) => r.customer_id))]
}

async function idsWithWarranty(orgId: string): Promise<string[]> {
  const data = await fetchAllPages((from, to) => supabase.from("warranties").select("customer_id").eq("org_id", orgId).order("id").range(from, to))
  return [...new Set(data.map((r) => r.customer_id))]
}

async function idsByAmcStatus(orgId: string, status: Enums<"amc_status">): Promise<string[]> {
  const data = await fetchAllPages((from, to) =>
    supabase.from("amc_contracts").select("customer_id").eq("org_id", orgId).eq("status", status).order("id").range(from, to)
  )
  return [...new Set(data.map((r) => r.customer_id))]
}

/**
 * Registered before the dormancy window with no invoice or service ticket
 * inside it — the only "inactivity" signal the schema actually supports
 * (there's no CRM engagement/last-contacted field to lean on instead).
 */
async function idsDormant(orgId: string, days = DORMANT_WINDOW_DAYS): Promise<string[]> {
  const cutoff = new Date(Date.now() - days * 86_400_000).toISOString()
  // All three paged: a truncated recent-activity list would wrongly mark active customers dormant.
  const [oldCustomers, recentInvoices, recentTickets] = await Promise.all([
    fetchAllPages((from, to) => supabase.from("customers").select("id").eq("org_id", orgId).lt("created_at", cutoff).order("id").range(from, to)),
    fetchAllPages((from, to) => supabase.from("invoices").select("customer_id").eq("org_id", orgId).gte("created_at", cutoff).order("id").range(from, to)),
    fetchAllPages((from, to) => supabase.from("service_tickets").select("customer_id").eq("org_id", orgId).gte("created_at", cutoff).order("id").range(from, to)),
  ])
  const recentIds = new Set([...recentInvoices.map((r) => r.customer_id), ...recentTickets.map((r) => r.customer_id)])
  return oldCustomers.map((r) => r.id).filter((id) => !recentIds.has(id))
}

export async function listCustomers(orgId: string, filters: CustomerListFilters, page: number) {
  // None of these id-gathering queries depend on each other's result -- they
  // used to run one `await` after another, serializing up to 6 independent
  // round trips whenever several filters were active at once.
  const [addrIds, searchIds, amcIds, warrantyIds, dueSoonIds, dormantIds] = await Promise.all([
    idsMatchingAddressFilter(orgId, filters),
    filters.search?.trim() ? idsMatchingSearchTerm(orgId, filters.search) : null,
    filters.hasAmc ? idsWithAmc(orgId) : null,
    filters.hasWarranty ? idsWithWarranty(orgId) : null,
    filters.amcDueSoon ? idsByAmcStatus(orgId, "due_soon") : null,
    filters.dormant ? idsDormant(orgId) : null,
  ])
  const idSets = [addrIds, searchIds, amcIds, warrantyIds, dueSoonIds, dormantIds].filter((s): s is string[] => s !== null)

  if (idSets.length > 0) {
    // Set-based intersection (was Array.includes, O(n*m) across every set) —
    // sort smallest-first so each pass filters against the smallest lookup set.
    const sorted = [...idSets].sort((a, b) => a.length - b.length)
    const intersected = sorted.slice(1).reduce((acc, set) => {
      const lookup = new Set(set)
      return acc.filter((id) => lookup.has(id))
    }, sorted[0])
    if (intersected.length === 0) return { rows: [] as CustomerListItem[], count: 0, pageSize: PAGE_SIZE }
    return queryCustomers(orgId, page, intersected, filters)
  }
  return queryCustomers(orgId, page, null, filters)
}

export type CustomerFilterCounts = { total: number; hasAmc: number; amcDueSoon: number; dormant: number }

/**
 * Real counts for the quick-filter chip row — no fabricated numbers.
 *
 * SQL-aggregated server-side (20261024170000_customer_filter_counts_sql.sql):
 * this used to run on every Customers-list page load and download entire raw
 * row sets (every amc_contracts.customer_id, every customers.id older than
 * the dormancy window, every invoices/service_tickets.customer_id in that
 * window) just to count them in JS — the single slowest page in the app.
 * `orgId` is unused now (the RPC derives it from the caller's own session)
 * but kept in the signature so every call site stays unchanged.
 */
export async function getCustomerFilterCounts(_orgId: string): Promise<CustomerFilterCounts> {
  const { data, error } = await supabase.rpc("customer_filter_counts")
  if (error) throw error
  return data as CustomerFilterCounts
}

/**
 * Exact count of the org's is_test customers — the Customers list itself
 * never excludes them (they stay visible with the TEST badge; decision
 * 2026-10-26), but customer_filter_counts().total does exclude them, so the
 * unfiltered pagination total needs this added back on top. Filtered on the
 * partial index customers_is_test_idx (org_id) where is_test
 * (20261016110000_test_customer_flag.sql), so this stays a cheap head count
 * even though it's a real COUNT(*) — unlike the unfiltered total count this
 * page used to run (20261024171000_customers_org_created_index.sql), there
 * is no sort/range alongside it to make a real scan expensive.
 */
export async function getIsTestCustomerCount(orgId: string): Promise<number> {
  const { count, error } = await supabase
    .from("customers")
    .select("id", { count: "exact", head: true })
    .eq("org_id", orgId)
    .eq("is_test", true)
  if (error) throw error
  return count ?? 0
}

export type CustomerRowEnrichment = {
  productCount: number
  amcStatus: Enums<"amc_status"> | null
  lastServiceAt: string | null
}

/**
 * Batched per-page enrichment for the list table's Products / AMC / Last
 * service columns — one round-trip per page of rows instead of N+1 queries.
 * "Products owned" mirrors the same three sources service.ts's
 * listOwnedEquipment uses for a single customer (product invoices,
 * warranties, AMC contracts), just batched across a page of customer ids.
 */
export async function getCustomerListEnrichment(
  orgId: string,
  customerIds: string[]
): Promise<Map<string, CustomerRowEnrichment>> {
  const map = new Map<string, CustomerRowEnrichment>()
  if (customerIds.length === 0) return map

  const [invoiceItemsRes, warrantiesRes, amcRes, ticketsRes] = await Promise.all([
    supabase
      .from("invoice_items")
      .select("item_id, invoices!inner(customer_id, org_id, type)")
      .eq("invoices.org_id", orgId)
      .eq("invoices.type", "product")
      .eq("item_type", "product")
      .in("invoices.customer_id", customerIds),
    supabase.from("warranties").select("customer_id, product_id").eq("org_id", orgId).in("customer_id", customerIds),
    supabase.from("amc_contracts").select("customer_id, product_id, status").eq("org_id", orgId).in("customer_id", customerIds),
    supabase
      .from("service_tickets")
      .select("customer_id, updated_at")
      .eq("org_id", orgId)
      .eq("status", "completed")
      .in("customer_id", customerIds),
  ])
  if (invoiceItemsRes.error) throw invoiceItemsRes.error
  if (warrantiesRes.error) throw warrantiesRes.error
  if (amcRes.error) throw amcRes.error
  if (ticketsRes.error) throw ticketsRes.error

  const productSets = new Map<string, Set<string>>()
  const addProduct = (customerId: string, productId: string) => {
    if (!productSets.has(customerId)) productSets.set(customerId, new Set())
    productSets.get(customerId)!.add(productId)
  }
  for (const row of invoiceItemsRes.data ?? []) {
    const customerId = (row as unknown as { invoices: { customer_id: string } }).invoices.customer_id
    addProduct(customerId, row.item_id)
  }
  for (const row of warrantiesRes.data ?? []) addProduct(row.customer_id, row.product_id)
  for (const row of amcRes.data ?? []) addProduct(row.customer_id, row.product_id)

  const amcStatusesByCustomer = new Map<string, Set<Enums<"amc_status">>>()
  for (const row of amcRes.data ?? []) {
    if (!amcStatusesByCustomer.has(row.customer_id)) amcStatusesByCustomer.set(row.customer_id, new Set())
    amcStatusesByCustomer.get(row.customer_id)!.add(row.status)
  }

  const lastServiceByCustomer = new Map<string, string>()
  for (const row of ticketsRes.data ?? []) {
    const existing = lastServiceByCustomer.get(row.customer_id)
    if (!existing || row.updated_at > existing) lastServiceByCustomer.set(row.customer_id, row.updated_at)
  }

  for (const id of customerIds) {
    const statuses = amcStatusesByCustomer.get(id)
    const amcStatus: Enums<"amc_status"> | null = statuses?.has("active")
      ? "active"
      : statuses?.has("due_soon")
        ? "due_soon"
        : statuses?.has("expired")
          ? "expired"
          : null
    map.set(id, {
      productCount: productSets.get(id)?.size ?? 0,
      amcStatus,
      lastServiceAt: lastServiceByCustomer.get(id) ?? null,
    })
  }
  return map
}

async function queryCustomers(orgId: string, page: number, ids: string[] | null, filters: Pick<CustomerListFilters, "appSourced" | "needsReview"> = {}) {
  // `count: "exact"` runs a real COUNT(*) over every matching row on every
  // single page load — for a growing customers table that alone took 5+
  // seconds, dwarfing everything else the Customers list fetches (see
  // 20261024170000_customer_filter_counts_sql.sql's header for the sibling
  // fix to this same page's filter-chip counts). Two ways out of that scan:
  //   - filtered (`ids` already the full, exhaustive matching id list from
  //     listCustomers above): ids.length IS the exact count, for free —
  //     no need to ask Postgres to count it again.
  //   - unfiltered: "planned" asks PostgREST to use the query planner's row
  //     estimate (from table statistics) instead of actually scanning —
  //     near-instant, and "~N customers" / "page X of Y" doesn't need to be
  //     exact to the row for a count this large.
  let query = supabase
    .from("customers")
    .select("*, addresses(area,pincode,address_type,is_primary,lat,lng), member_count:customer_members(count)", {
      count: ids ? undefined : "planned",
    })
    .eq("org_id", orgId)
    .is("archived_at", null)
    // Moved-out members are not family any more (same rule as getCustomer).
    .is("member_count.moved_out_at", null)
    .order("created_at", { ascending: false })

  if (filters.appSourced) query = query.eq("source", "customer_app")
  if (filters.needsReview) query = query.eq("needs_review", true)
  if (ids) query = query.in("id", ids)

  const from = (page - 1) * PAGE_SIZE
  const { data, error, count } = await query.range(from, from + PAGE_SIZE - 1)
  if (error) throw error
  return { rows: (data ?? []) as CustomerListItem[], count: ids ? ids.length : (count ?? 0), pageSize: PAGE_SIZE }
}

// "*" keeps deploy-order safety for the water columns: a column that doesn't exist yet simply
// isn't in the row, no error, nothing to special-case.
export async function getCustomer(id: string) {
  const { data, error } = await supabase
    .from("customers")
    .select("*, addresses(*), customer_members(*)")
    .eq("id", id)
    // Item D3: a member "moved out" to their own customer record is soft-
    // detached (moved_out_at set), not deleted — excluded here so every
    // consumer of customer.customer_members (Family tab count, the family
    // chip, this panel's own list) only ever sees active members.
    .is("customer_members.moved_out_at", null)
    .order("is_primary", { referencedTable: "addresses", ascending: false })
    .order("is_primary", { referencedTable: "customer_members", ascending: false })
    .single()
  if (error) throw error
  // customer_members(*) is typed from the pre-`relation`-column generated
  // schema (see MemberRow comment) — the column IS in the actual row, just
  // not the generated type.
  return { ...data, customer_members: data.customer_members as MemberRow[] }
}

/** The customer's one water & household profile (customers columns). Only the keys passed are written. */
export type WaterProfilePatch = {
  waterSource?: Enums<"water_source_type"> | null
  waterSourceOther?: string | null
  waterTdsPpm?: number | null
  waterPh?: number | null
  waterHardnessPpm?: number | null
  householdProblems?: string[]
  waterRecommendedSolution?: string | null
}

export async function updateCustomerWaterProfile(customerId: string, patch: WaterProfilePatch) {
  const { error } = await supabase
    .from("customers")
    .update({
      water_source: patch.waterSource,
      water_source_other: patch.waterSourceOther,
      water_tds_ppm: patch.waterTdsPpm,
      water_ph: patch.waterPh,
      water_hardness_ppm: patch.waterHardnessPpm,
      household_problems: patch.householdProblems,
      water_recommended_solution: patch.waterRecommendedSolution,
    })
    .eq("id", customerId)
  if (error) throw error
}

// ── Water solution follow-up (20261216110000). The open task's due_date IS the follow-up date. ──

export type WaterFollowup = { taskId: string; dueDate: string | null }

export async function getCustomerWaterFollowup(customerId: string): Promise<WaterFollowup | null> {
  const { data, error } = await supabase.rpc("get_customer_water_followup", { p_customer_id: customerId })
  if (error) throw error
  const row = (data ?? [])[0]
  return row ? { taskId: row.task_id, dueDate: row.due_date } : null
}

/** Creates/moves the one open follow-up task; null closes it. Returns the open task id (null when cleared). */
export async function setCustomerWaterFollowup(customerId: string, dueDate: string | null): Promise<string | null> {
  const { data, error } = await supabase.rpc("set_customer_water_followup", { p_customer_id: customerId, p_due_date: dueDate })
  if (error) throw error
  return data ?? null
}

export async function postponeWaterFollowup(taskId: string, newDate: string, reason: string) {
  const { error } = await supabase.rpc("postpone_water_followup", { p_task_id: taskId, p_new_date: newDate, p_reason: reason })
  if (error) throw error
}

/**
 * One save for the Water & household step/panel: profile first (so the follow-up task's description is current),
 * then create/move/clear the follow-up task. The task is touched only when the date changed, or when a date is set
 * and the profile changed (refreshes the task description).
 */
export async function saveWaterHousehold(args: {
  customerId: string
  patch: WaterProfilePatch
  profileDirty: boolean
  followUpDate: string | null
  savedFollowUpDate: string | null
}) {
  if (args.profileDirty) await updateCustomerWaterProfile(args.customerId, args.patch)
  if (args.followUpDate !== args.savedFollowUpDate || (args.followUpDate && args.profileDirty)) {
    await setCustomerWaterFollowup(args.customerId, args.followUpDate)
  }
}

export async function closeWaterFollowupAsLead(taskId: string, leadId: string) {
  const { error } = await supabase.rpc("close_water_followup_as_lead", { p_task_id: taskId, p_lead_id: leadId })
  if (error) throw error
}

/**
 * Matches on the customer's own name/mobile, their address (area, pincode —
 * a search like "600028" or "Anna Nagar" only exists on the addresses table),
 * AND a family member's name/mobile (customer_members) — a family member's
 * number resolves back to their PRIMARY customer record, the same way
 * checkMobileInUse() already does for duplicate-mobile validation.
 */
export async function autocompleteCustomers(orgId: string, term: string, signal?: AbortSignal) {
  const q = term.trim().replace(/[%,]/g, "")
  if (!q) return []
  // supabase-js's .abortSignal() wants a real AbortSignal, not undefined --
  // callers outside React Query (e.g. tests, scripts) that don't pass one
  // get a signal that simply never fires.
  const effectiveSignal = signal ?? new AbortController().signal
  const [byNameOrMobile, byAddress, byMember] = await Promise.all([
    supabase.from("customers").select("id,name,mobile").eq("org_id", orgId).is("archived_at", null).or(`name.ilike.%${q}%,mobile.ilike.%${q}%,email.ilike.%${q}%`).limit(6).abortSignal(effectiveSignal),
    supabase
      .from("addresses")
      .select("customers(id,name,mobile)")
      .eq("org_id", orgId)
      .or(`area.ilike.%${q}%,pincode.ilike.%${q}%`)
      .limit(6)
      .abortSignal(effectiveSignal),
    supabase
      .from("customer_members")
      .select("customers(id,name,mobile)")
      .eq("org_id", orgId)
      .or(`name.ilike.%${q}%,mobile.ilike.%${q}%`)
      .limit(6)
      .abortSignal(effectiveSignal),
  ])
  if (byNameOrMobile.error) throw byNameOrMobile.error
  if (byAddress.error) throw byAddress.error
  if (byMember.error) throw byMember.error

  const results = new Map<string, { id: string; name: string; mobile: string | null }>()
  for (const c of byNameOrMobile.data ?? []) results.set(c.id, c)
  for (const row of (byAddress.data ?? []) as unknown as { customers: { id: string; name: string; mobile: string | null } | null }[]) {
    if (row.customers && !results.has(row.customers.id)) results.set(row.customers.id, row.customers)
  }
  for (const row of (byMember.data ?? []) as unknown as { customers: { id: string; name: string; mobile: string | null } | null }[]) {
    if (row.customers && !results.has(row.customers.id)) results.set(row.customers.id, row.customers)
  }
  return [...results.values()].slice(0, 6)
}

export async function checkMobileInUse(orgId: string, mobile: string, excludeCustomerId?: string) {
  const [customersRes, membersRes] = await Promise.all([
    supabase.from("customers").select("id,name,mobile").eq("org_id", orgId).eq("mobile", mobile),
    supabase.from("customer_members").select("id,customer_id,name,mobile").eq("org_id", orgId).eq("mobile", mobile),
  ])
  if (customersRes.error) throw customersRes.error
  if (membersRes.error) throw membersRes.error

  const customerMatch = (customersRes.data ?? []).find((c) => c.id !== excludeCustomerId)
  const memberMatch = (membersRes.data ?? []).find((m) => m.customer_id !== excludeCustomerId)
  if (!customerMatch && !memberMatch) return null

  return {
    customerId: customerMatch?.id ?? memberMatch!.customer_id,
    name: customerMatch?.name ?? memberMatch!.name,
  }
}

/**
 * Backs the Main Area/Landmark/Street-Cross/Sub Area suggestion dropdowns.
 * An empty term returns the org's most-recently-entered distinct values for
 * that column (shown on focus, before anyone types) instead of nothing —
 * a non-empty term filters those same recent rows by substring, so typing
 * narrows the same recency-ordered list rather than switching to a
 * different ordering.
 */
async function searchRecentAddressText(orgId: string, column: "area" | "landmark" | "street_cross" | "sub_area", term: string): Promise<string[]> {
  const q = term.trim().replace(/[%,]/g, "")
  let query = supabase.from("addresses").select(column).eq("org_id", orgId).not(column, "is", null)
  if (q) query = query.ilike(column, `%${q}%`)
  const { data, error } = await query.order("created_at", { ascending: false }).limit(40)
  if (error) throw error
  const seen = new Set<string>()
  for (const row of (data ?? []) as Record<string, string | null>[]) {
    const value = row[column]
    if (value) seen.add(value)
    if (seen.size >= 8) break
  }
  return [...seen]
}

export async function searchAreas(orgId: string, term: string) {
  return searchRecentAddressText(orgId, "area", term)
}

export async function searchLandmarks(orgId: string, term: string) {
  return searchRecentAddressText(orgId, "landmark", term)
}

export async function searchStreetCrossValues(orgId: string, term: string) {
  return searchRecentAddressText(orgId, "street_cross", term)
}

export async function searchSubAreas(orgId: string, term: string) {
  return searchRecentAddressText(orgId, "sub_area", term)
}

export type PincodeSuggestion = { pincode: string; area: string | null; district: string | null; state: string | null }

/**
 * Same recent-first, filter-as-you-narrow shape as searchRecentAddressText
 * above, but for Pincode — matched by prefix (how a 6-digit PIN is actually
 * typed) and carrying the area/district/state already on file for it, so
 * picking a suggestion can fill those in the same way onAddressSelect does.
 *
 * Org-fed addresses alone only ever suggested pincodes a customer had
 * already been saved with — typing a real, valid pincode nobody had used
 * yet (e.g. 622302, Tiruchirappalli) showed nothing. `pincode_directory`
 * (20261212100000_pincode_directory.sql) is the India Post reference list,
 * seeded for Tamil Nadu — this org's own recent pincodes still come first
 * (most relevant to how this org actually works), topped up with directory
 * matches for anything the org hasn't typed yet.
 */
export async function searchPincodes(orgId: string, term: string): Promise<PincodeSuggestion[]> {
  const q = term.trim().replace(/\D/g, "")
  let recentQuery = supabase.from("addresses").select("pincode,area,district,state").eq("org_id", orgId).not("pincode", "is", null)
  let directoryQuery = supabase.from("pincode_directory").select("pincode,district,state")
  if (q) {
    recentQuery = recentQuery.ilike("pincode", `${q}%`)
    directoryQuery = directoryQuery.ilike("pincode", `${q}%`)
  }
  const [recentRes, directoryRes] = await Promise.all([
    recentQuery.order("created_at", { ascending: false }).limit(40),
    directoryQuery.order("pincode", { ascending: true }).limit(40),
  ])
  if (recentRes.error) throw recentRes.error
  if (directoryRes.error) throw directoryRes.error

  const seen = new Map<string, PincodeSuggestion>()
  for (const row of recentRes.data ?? []) {
    if (!row.pincode || seen.has(row.pincode)) continue
    seen.set(row.pincode, { pincode: row.pincode, area: row.area, district: row.district, state: row.state })
  }
  for (const row of directoryRes.data ?? []) {
    if (seen.has(row.pincode)) continue
    seen.set(row.pincode, { pincode: row.pincode, area: null, district: row.district, state: row.state })
  }
  return [...seen.values()].slice(0, 8)
}

export async function lookupByPincode(orgId: string, pincode: string) {
  if (!/^\d{6}$/.test(pincode)) return null
  const { data, error } = await supabase
    .from("addresses")
    .select("area,district,state")
    .eq("org_id", orgId)
    .eq("pincode", pincode)
    .limit(1)
  if (error) throw error
  if (data?.[0]) return data[0]
  // Nobody at this org has used this pincode yet -- fall back to the India
  // Post reference directory so District/State still auto-fill for any
  // real pincode, not only ones already fed into this org's own data.
  const { data: directoryRow, error: directoryError } = await supabase
    .from("pincode_directory")
    .select("district,state")
    .eq("pincode", pincode)
    .maybeSingle()
  if (directoryError) throw directoryError
  return directoryRow ? { area: null, district: directoryRow.district, state: directoryRow.state } : null
}

export type CreateCustomerInput = {
  orgId: string
  profession?: string
  source?: string
  // Referral incentives — capture-at-creation only (customers.referred_by_user_id,
  // first-write-wins, never settable in edit mode). See CustomerFormPage.tsx.
  referredByUserId?: string
  /** Referral sources (20261228100000): existing customer who referred this one -> create_customer_with_referrer. */
  referredByCustomerId?: string
  members: { name: string; mobile: string; isPrimary: boolean; relation?: FamilyRelation; profession?: string; email?: string }[]
  address: {
    fullAddress?: string
    area?: string
    pincode?: string
    district?: string
    state?: string
    /** Omitted = "Not set": written as null, never defaulted (20261229100000_address_choice_not_set). */
    addressType?: Enums<"address_type">
    ownership?: Enums<"ownership_type">
    lat?: number
    lng?: number
  }
}

export async function createCustomerWithDetails(input: CreateCustomerInput) {
  const args = {
    p_org_id: input.orgId,
    // Supabase's generated Args type marks this non-null even though the SQL
    // parameter accepts null (a generator limitation, not a real constraint).
    p_profession: input.profession || "",
    p_source: input.source ?? "other",
    // Referral incentives — additive RPC parameter, pending the DB stream
    // (create_customer_with_details doesn't accept this yet; see
    // plan.md §3.2 / stage2_corrections_addendum.md item 9). Passed through
    // unconditionally so the DB stream can wire it up without a client change.
    p_referred_by_user_id: input.referredByUserId || null,
    p_members: input.members.map((m) => ({
      name: m.name,
      mobile: m.mobile,
      is_primary: m.isPrimary,
      relation: m.relation ?? null,
      profession: m.profession?.trim() || null,
      email: m.email?.trim() || null,
    })),
    p_address: {
      full_address: input.address.fullAddress ?? "",
      area: input.address.area ?? "",
      pincode: input.address.pincode ?? "",
      district: input.address.district ?? "",
      state: input.address.state ?? "",
      address_type: input.address.addressType ?? null,
      ownership: input.address.ownership ?? null,
      lat: input.address.lat ?? null,
      lng: input.address.lng ?? null,
    },
  }
  const { data, error } = input.referredByCustomerId
    ? await supabase.rpc("create_customer_with_referrer", { ...args, p_referred_by_customer_id: input.referredByCustomerId })
    : await supabase.rpc("create_customer_with_details", args)
  if (error) throw error
  return data
}

/**
 * Staff-side duplicate-contact warning (urgent item, 2026-11-02 investigation
 * into "error popup yet one entry still gets created" — see
 * 20261204130000_duplicate_contact_warning_rpc.sql, NOT applied yet). Looks
 * up existing customers (by mobile or email) and leads (mobile only) in the
 * caller's own org, excluding is_test rows, so CustomerFormPage / NewLeadForm
 * can show a non-blocking "existing record found" banner before Save — never
 * a hard block, matching this RPC having no server-side enforcement either.
 * Returns [] (not an error) when neither field is given or the RPC isn't
 * live yet is NOT handled here — callers gate the query on
 * shouldLookUpDuplicates (lib/duplicateContactWarning.ts) so this is only
 * called once there's something real to look up.
 */
export async function findDuplicateContacts(mobile?: string, email?: string): Promise<DuplicateContactMatch[]> {
  const { data, error } = await supabase.rpc("find_duplicate_contacts", {
    p_mobile: mobile?.trim() || null,
    p_email: email?.trim() || null,
  })
  if (error) throw error
  // The RPC's generated Returns type widens `source` to `string` (a
  // database.ts hand-patch limitation, same as elsewhere in this file) --
  // the SQL body only ever emits the literals 'customer' or 'lead'.
  return (data ?? []) as DuplicateContactMatch[]
}

export async function updateCustomerProfession(id: string, profession: string) {
  const { data, error } = await supabase.from("customers").update({ profession }).eq("id", id).select().single()
  if (error) throw error
  return data
}

/**
 * customers.email -- the account holder's own email, matched against on Google auto-onboard
 * (customer_auto_onboard, 20261130100001). Normalized the same way the RPC compares it
 * (trim+lowercase) so a staff-entered email always matches correctly regardless of how it was
 * typed. Direct table UPDATE, same write-access shape as updateCustomerProfession above.
 */
/** sale-delivery (20270122100100): optional GSTIN printed on bills; blank clears it. DB check enforces the format. */
export async function updateCustomerGstNo(id: string, gstNo: string) {
  const normalized = normaliseGstin(gstNo) || null
  const { data, error } = await supabase.from("customers").update({ gst_no: normalized }).eq("id", id).select().single()
  if (error) throw error
  return data
}

export async function updateCustomerEmail(id: string, email: string) {
  const normalized = email.trim().toLowerCase() || null
  const { data, error } = await supabase.from("customers").update({ email: normalized }).eq("id", id).select().single()
  if (error) throw error
  return data
}

/** customers.family_size (null = not set). Direct UPDATE: master/sales_admin only by RLS — `.single()` turns a silent 0-row update into an error. */
export async function updateCustomerFamilySize(id: string, familySize: number | null) {
  const { error } = await supabase.from("customers").update({ family_size: familySize }).eq("id", id).select("id").single()
  if (error) throw error
}

export type CustomerDeleteImpact = {
  tickets: number
  amc_contracts: number
  warranties: number
  rental_contracts: number
  quotations: number
  addresses: number
  members: number
  invoices: number
  has_login: boolean
}

/** What deleting this customer would remove / what blocks it (see 20261005140000_delete_customer.sql). */
export async function getCustomerDeleteImpact(customerId: string) {
  const { data, error } = await supabase.rpc("customer_delete_impact", { p_customer_id: customerId })
  if (error) throw error
  return data as unknown as CustomerDeleteImpact
}

/** Master only. The server re-checks the typed name, so the UI gate can't be bypassed. */
export async function deleteCustomer(customerId: string, confirmName: string) {
  const { error } = await supabase.rpc("delete_customer", { p_customer_id: customerId, p_confirm_name: confirmName })
  if (error) throw error
}

/** Clears the needs_setup flag update_lead_status sets when it auto-creates
 * a customer from a won lead (20260916091000_lead_won_customer_conversion.sql)
 * — staff dismiss it once address/family details are filled in. */
export async function clearCustomerNeedsSetup(id: string) {
  const { error } = await supabase.from("customers").update({ needs_setup: false }).eq("id", id)
  if (error) throw error
}

/**
 * Master-only stopgap while OTP linking is parked — see
 * 20261121100000_admin_link_customer_google_account.sql for the trust model
 * (match by Google sign-in email, not by a typed mobile number) and why the
 * old customer-facing link_customer_google_account RPC stays revoked.
 */
export async function adminLinkCustomerGoogleAccount(customerId: string, googleEmail: string) {
  const { error } = await supabase.rpc("admin_link_customer_google_account", { p_customer_id: customerId, p_google_email: googleEmail })
  if (error) throw error
}

/** Undoes a mistaken link: clears the customer's primary_profile_id and deletes the orphaned profiles row. */
export async function adminUnlinkCustomerGoogleAccount(customerId: string, reason: string) {
  const { error } = await supabase.rpc("admin_unlink_customer_google_account", { p_customer_id: customerId, p_reason: reason })
  if (error) throw error
}

/**
 * Moves an auto-created ('app') customer's Google sign-in onto an existing customer record --
 * for a returning customer who signed in before staff found their real record. Refuses unless
 * the auto-created side is completely empty (no invoices/tickets/AMC/rental/warranty/quotation)
 * and the target isn't already linked. Archives the emptied auto-created record.
 */
export async function adminMergeAutoCustomer(fromCustomerId: string, toCustomerId: string, reason: string) {
  const { error } = await supabase.rpc("admin_merge_auto_customer", { p_from_customer_id: fromCustomerId, p_to_customer_id: toCustomerId, p_reason: reason })
  if (error) throw error
}

export async function addMember(
  orgId: string,
  customerId: string,
  member: { name: string; mobile: string; relation?: FamilyRelation; profession?: string | null; email?: string | null }
) {
  const { data, error } = await supabase
    .from("customer_members")
    // `relation`/`profession`/`email` aren't in the generated Insert type yet (see MemberRow comment) — same
    // locally-extended-row precedent, cast narrows back to `never` only on this one call.
    .insert({
      org_id: orgId,
      customer_id: customerId,
      name: member.name,
      mobile: member.mobile,
      is_primary: false,
      relation: member.relation ?? null,
      profession: member.profession || null,
      email: member.email?.trim() || null,
    } as never)
    .select()
    .single()
  if (error) throw error
  return data as unknown as MemberRow
}

// The primary member IS the customer: the DB trigger zz_sync_primary_member_to_customer copies name/mobile/email/
// profession onto the customers row (20261216120000), so no second client-side write here.
export async function updateMember(
  memberId: string,
  member: { name: string; mobile: string; relation?: FamilyRelation | null; profession?: string | null; email?: string | null }
) {
  const { data, error } = await supabase
    .from("customer_members")
    // Same locally-extended-row cast as addMember above — relation/profession
    // aren't in the generated Update type yet either.
    .update({ name: member.name, mobile: member.mobile, relation: member.relation ?? null, profession: member.profession || null, email: member.email?.trim() || null } as never)
    .eq("id", memberId)
    .select()
    .single()
  if (error) throw error
  return data as unknown as MemberRow
}

export async function removeMember(memberId: string) {
  const { error } = await supabase.from("customer_members").delete().eq("id", memberId)
  if (error) throw error
}

/**
 * Item D4: staff-logged Google review (which family member, what star
 * rating). No real API integration is feasible — Google only ever exposes
 * a bare public display name for a reviewer (blank if anonymous), never a
 * phone/email/customer id, so matching a pulled review back to a specific
 * family member can't be automated; this is manually entered after staff
 * checks the business's Google listing themselves.
 */
/** sale-review-member: `invoiceId` ties the review to the sale it was logged on (New Sale only). Who logged it
 * (google_review_logged_by) and when are set by the DB trigger, never by the client. */
export async function logMemberGoogleReview(memberId: string, stars: number, invoiceId: string | null = null) {
  const { data, error } = await supabase
    .from("customer_members")
    .update({ google_review_stars: stars, google_review_logged_at: new Date().toISOString(), ...(invoiceId ? { google_review_invoice_id: invoiceId } : {}) } as never)
    .eq("id", memberId)
    .select()
    .single()
  if (error) throw error
  return data as unknown as MemberRow
}

export async function setPrimaryMember(customerId: string, memberId: string) {
  const { error } = await supabase.rpc("set_primary_member", { p_customer_id: customerId, p_member_id: memberId })
  if (error) throw error
}

export async function moveMemberOut(orgId: string, member: MemberRow) {
  const { data: newCustomer, error: createError } = await supabase
    .from("customers")
    .insert({ org_id: orgId, name: member.name, mobile: member.mobile })
    .select()
    .single()
  if (createError) throw createError
  // Detached, not deleted (Item D3) — preserves the record instead of
  // silently erasing it; getCustomer filters moved_out_at is not null so it
  // no longer shows as an active family member anywhere.
  const { error: updateError } = await supabase.from("customer_members").update({ moved_out_at: new Date().toISOString() } as never).eq("id", member.id)
  if (updateError) throw updateError
  return newCustomer
}

export async function upsertPrimaryAddress(
  orgId: string,
  customerId: string,
  existingAddressId: string | null,
  patch: {
    doorNo?: string
    plotNo?: string
    buildingName?: string
    streetCross?: string
    subArea?: string
    landmark?: string
    fullAddress?: string
    area?: string
    pincode?: string
    district?: string
    state?: string
    zone?: string
    /** Omitted = "Not set": written as null, never defaulted (20261229100000_address_choice_not_set). */
    addressType?: Enums<"address_type">
    ownership?: Enums<"ownership_type">
    lat?: number
    lng?: number
    /** True when the address's pin is technician-verified (locked): lat/lng are left out of the write entirely — the DB guard rejects any change to them. */
    keepLocation?: boolean
  }
) {
  const row = {
    door_no: patch.doorNo || null,
    plot_no: patch.plotNo || null,
    building_name: patch.buildingName || null,
    street_cross: patch.streetCross || null,
    sub_area: patch.subArea || null,
    landmark: patch.landmark || null,
    full_address: patch.fullAddress || null,
    area: patch.area || null,
    pincode: patch.pincode || null,
    district: patch.district || null,
    state: patch.state || null,
    zone: patch.zone || null,
    address_type: patch.addressType ?? null,
    ownership: patch.ownership ?? null,
    ...(patch.keepLocation ? {} : { lat: patch.lat ?? null, lng: patch.lng ?? null }),
  }
  if (existingAddressId) {
    const { data, error } = await supabase.from("addresses").update(row).eq("id", existingAddressId).select().single()
    if (error) throw error
    // Emptying the address again puts the flag back.
    const { error: flagError } = await supabase
      .from("customers")
      .update({ needs_setup: !(patch.fullAddress || patch.area || patch.pincode) })
      .eq("id", customerId)
    if (flagError) throw flagError
    return data
  }
  const { data, error } = await supabase
    .from("addresses")
    .insert({ org_id: orgId, customer_id: customerId, ...row, is_primary: true })
    .select()
    .single()
  if (error) throw error
  // Saving the primary address is what "set up" means — the orange flag
  // clears itself here instead of via a manual dismiss button.
  await clearCustomerNeedsSetup(customerId)
  return data
}

/**
 * The create-customer RPC (create_customer_with_details) doesn't accept a
 * zone yet (out of scope to touch here — see Phase 1 of the technician
 * assignment logic change doc), so the zone tag on a brand-new customer's
 * primary address is set as a small direct follow-up write instead, once the
 * RPC has returned the new address's id via getPrimaryAddressId below.
 */
export async function getPrimaryAddressId(customerId: string) {
  const { data, error } = await supabase.from("addresses").select("id").eq("customer_id", customerId).eq("is_primary", true).single()
  if (error) throw error
  return data.id
}

export async function setAddressZone(addressId: string, zone: string | null) {
  const { error } = await supabase.from("addresses").update({ zone }).eq("id", addressId)
  if (error) throw error
}

/**
 * Same follow-up-write pattern as setAddressZone above — create_customer_with_details
 * only accepts full_address/area/pincode/district/state (2026-11-03), so a brand-new
 * customer's Door no/Plot no/Building Name/Street-Cross/Landmark get patched on right
 * after creation.
 */
export async function setAddressStructuredFields(
  addressId: string,
  patch: { doorNo?: string; plotNo?: string; buildingName?: string; streetCross?: string; subArea?: string; landmark?: string }
) {
  const { error } = await supabase
    .from("addresses")
    .update({
      door_no: patch.doorNo || null,
      plot_no: patch.plotNo || null,
      building_name: patch.buildingName || null,
      street_cross: patch.streetCross || null,
      sub_area: patch.subArea || null,
      landmark: patch.landmark || null,
    })
    .eq("id", addressId)
  if (error) throw error
}

// ── Customer detail page: Products / Service history / Invoices / lifetime ──

export type CustomerProductRow = {
  productId: string
  productName: string
  brandName: string | null
  modelName: string | null
  category: Enums<"brand_category"> | null
  boughtAt: string | null
  serialNo: string | null
  warrantyExpiry: string | null
  amcStatus: Enums<"amc_status"> | null
  amcPlanName: string | null
  amcExpiry: string | null
}

/**
 * A customer's owned equipment, enriched with purchase date, serial number
 * and coverage (warranty or AMC) — the same three sources
 * service.ts#listOwnedEquipment unions for a single customer, extended here
 * with the extra fields the detail page's Products tab needs to render.
 */
export async function getCustomerProducts(orgId: string, customerId: string): Promise<CustomerProductRow[]> {
  const [invoiceItemsRes, warrantiesRes, amcRes] = await Promise.all([
    supabase
      .from("invoice_items")
      .select("item_id, invoices!inner(customer_id, org_id, type, created_at)")
      .eq("invoices.customer_id", customerId)
      .eq("invoices.org_id", orgId)
      .eq("invoices.type", "product")
      .eq("item_type", "product"),
    supabase.from("warranties").select("*").eq("org_id", orgId).eq("customer_id", customerId),
    supabase.from("amc_contracts").select("*, amc_plans(name,years)").eq("org_id", orgId).eq("customer_id", customerId),
  ])
  if (invoiceItemsRes.error) throw invoiceItemsRes.error
  if (warrantiesRes.error) throw warrantiesRes.error
  if (amcRes.error) throw amcRes.error

  const invoiceItems = (invoiceItemsRes.data ?? []) as unknown as { item_id: string; invoices: { created_at: string } }[]
  const warranties = warrantiesRes.data ?? []
  const amcContracts = (amcRes.data ?? []) as unknown as (Tables<"amc_contracts"> & { amc_plans: { name: string; years: number } | null })[]

  const productIds = new Set<string>([
    ...invoiceItems.map((i) => i.item_id),
    ...warranties.map((w) => w.product_id),
    ...amcContracts.map((a) => a.product_id),
  ])
  if (productIds.size === 0) return []

  const { data: products, error: productsError } = await supabase
    .from("products")
    .select("id, name, category, brands(name), models(name)")
    .in("id", [...productIds])
  if (productsError) throw productsError

  return [...productIds].map((productId) => {
    const product = (products ?? []).find((p) => p.id === productId)
    const invoiceItem = invoiceItems.find((i) => i.item_id === productId)
    const warranty = warranties.find((w) => w.product_id === productId)
    const amcContract = amcContracts.find((a) => a.product_id === productId)
    return {
      productId,
      productName: product?.name ?? "—",
      brandName: product?.brands?.name ?? null,
      modelName: product?.models?.name ?? null,
      category: product?.category ?? null,
      boughtAt: invoiceItem?.invoices.created_at ?? warranty?.start_date ?? amcContract?.start_date ?? null,
      serialNo: warranty?.serial_no ?? null,
      warrantyExpiry: warranty?.expiry_date ?? null,
      amcStatus: amcContract?.status ?? null,
      amcPlanName: amcContract?.amc_plans?.name ?? null,
      amcExpiry: amcContract?.expiry_date ?? null,
    }
  })
}

export type CustomerServiceHistoryRow = {
  ticketId: string
  title: string
  type: Enums<"ticket_type"> | null
  status: Enums<"ticket_status">
  technicianName: string | null
  amount: number
  date: string
}

export async function getCustomerServiceHistory(orgId: string, customerId: string, limit = 12): Promise<CustomerServiceHistoryRow[]> {
  const { data, error } = await supabase
    .from("service_tickets")
    .select(
      "id, name_of_complaint, type, status, created_at, updated_at, appointments(technicians(profiles(full_name))), invoices(total)"
    )
    .eq("org_id", orgId)
    .eq("customer_id", customerId)
    .order("created_at", { ascending: false })
    .limit(limit)
  if (error) throw error

  return (data ?? []).map((row) => {
    const r = row as unknown as {
      id: string
      name_of_complaint: string | null
      type: Enums<"ticket_type"> | null
      status: Enums<"ticket_status">
      created_at: string
      updated_at: string
      appointments: { technicians: { profiles: { full_name: string } | null } | null }[]
      invoices: { total: number } | null
    }
    const technicianName = r.appointments.find((a) => a.technicians?.profiles?.full_name)?.technicians?.profiles?.full_name ?? null
    return {
      ticketId: r.id,
      title: r.name_of_complaint ?? "—",
      type: r.type,
      status: r.status,
      technicianName,
      amount: r.invoices?.total ? Number(r.invoices.total) : 0,
      date: r.status === "completed" ? r.updated_at : r.created_at,
    }
  })
}

// ── Customer detail page: merged chronological timeline (Req 1/9/10) ──

/**
 * A single point on the customer's merged timeline. Each variant carries
 * only the fields that source actually has — the component branches on
 * `kind` to render a one-line summary + detail line, same visual pattern
 * as the old ticket-only list.
 */
export type CustomerTimelineEntry =
  | {
      kind: "ticket"
      id: string
      date: string
      title: string
      status: Enums<"ticket_status">
      ticketType: Enums<"ticket_type"> | null
      technicianName: string | null
      amount: number
      /** Admin-side only (see CustomerDetailPage.tsx) — actual time taken on the completed visit, if any. */
      durationMinutes: number | null
      /** Admin-side only — null means no estimate existed to compare against at close time. */
      completedLate: boolean | null
    }
  | {
      kind: "amc"
      id: string
      date: string
      status: Enums<"amc_status">
      /** True when this is a later amc_contracts row for a product the
       * customer already had covered (a renewal creates a new row rather
       * than updating the old one — see 20260715220000_legacy_amc_visit_backfill.sql). */
      isRenewal: boolean
      productName: string
      planName: string
      amount: number
    }
  | {
      kind: "invoice"
      id: string
      date: string
      invoiceType: Enums<"invoice_type">
      itemsLabel: string
      amount: number
      /** sale-cancellation: the bill was cancelled (credit note issued) */
      cancelled: boolean
    }

/**
 * Genuinely interleaves three real sources by date, instead of the
 * ticket-only feed getCustomerServiceHistory returns:
 *   1. Service tickets (same proxy-date rule as before: completed tickets
 *      use updated_at, everything else uses created_at).
 *   2. AMC contract events — every amc_contracts row is its own event
 *      (sign-up or renewal; renewals get their own row, see comment above).
 *   3. Standalone invoices — invoices not already linked via a ticket's or
 *      an AMC contract's own invoice_id, so a plain product/spare sale with
 *      no service call still shows up, without double-counting invoices
 *      that are already represented by their ticket/AMC entry.
 * Each source is capped at `limit` rows before merging, then the merged,
 * date-sorted result is capped at `limit` again.
 */
export async function getCustomerTimeline(orgId: string, customerId: string, limit = 20): Promise<CustomerTimelineEntry[]> {
  const [ticketsRes, amcRes, invoicesRes] = await Promise.all([
    supabase
      .from("service_tickets")
      .select(
        "id, name_of_complaint, type, status, created_at, updated_at, invoice_id, appointments(technicians(profiles(full_name))), invoices(total), service_visits(timer_start, timer_end, actual_duration_minutes, completed_late)"
      )
      .eq("org_id", orgId)
      .eq("customer_id", customerId)
      .order("created_at", { ascending: false })
      .limit(limit),
    supabase
      .from("amc_contracts")
      .select("id, product_id, start_date, status, invoice_id, products(name), amc_plans(name), invoices(total)")
      .eq("org_id", orgId)
      .eq("customer_id", customerId)
      .order("start_date", { ascending: false })
      .limit(limit),
    supabase
      .from("invoices")
      .select("id, type, total, created_at, cancelled_at, invoice_items(item_type, item_id)")
      .eq("org_id", orgId)
      .eq("customer_id", customerId)
      .order("created_at", { ascending: false })
      .limit(limit),
  ])
  if (ticketsRes.error) throw ticketsRes.error
  if (amcRes.error) throw amcRes.error
  if (invoicesRes.error) throw invoicesRes.error

  type TicketRow = {
    id: string
    name_of_complaint: string | null
    type: Enums<"ticket_type"> | null
    status: Enums<"ticket_status">
    created_at: string
    updated_at: string
    invoice_id: string | null
    appointments: { technicians: { profiles: { full_name: string } | null } | null }[]
    invoices: { total: number } | null
    service_visits: { timer_start: string | null; timer_end: string | null; actual_duration_minutes: number | null; completed_late: boolean | null }[]
  }
  const tickets = (ticketsRes.data ?? []) as unknown as TicketRow[]
  const ticketEntries: CustomerTimelineEntry[] = tickets.map((r) => {
    const technicianName = r.appointments.find((a) => a.technicians?.profiles?.full_name)?.technicians?.profiles?.full_name ?? null
    const visit = pickHistoryVisit(r.service_visits)
    return {
      kind: "ticket",
      id: r.id,
      title: r.name_of_complaint ?? "—",
      status: r.status,
      ticketType: r.type,
      technicianName,
      amount: r.invoices?.total ? Number(r.invoices.total) : 0,
      date: r.status === "completed" ? r.updated_at : r.created_at,
      durationMinutes: visit?.actual_duration_minutes ?? null,
      completedLate: visit?.completed_late ?? null,
    }
  })

  type AmcRow = {
    id: string
    product_id: string
    start_date: string
    status: Enums<"amc_status">
    invoice_id: string | null
    products: { name: string } | null
    amc_plans: { name: string } | null
    invoices: { total: number } | null
  }
  const amcContracts = (amcRes.data ?? []) as unknown as AmcRow[]
  // Walk oldest-first to flag each product's first contract as a sign-up and
  // every later one as a renewal, independent of the descending fetch order above.
  const chronological = [...amcContracts].sort((a, b) => (a.start_date < b.start_date ? -1 : a.start_date > b.start_date ? 1 : 0))
  const isRenewalById = new Map<string, boolean>()
  const seenProducts = new Set<string>()
  for (const r of chronological) {
    isRenewalById.set(r.id, seenProducts.has(r.product_id))
    seenProducts.add(r.product_id)
  }
  const amcEntries: CustomerTimelineEntry[] = amcContracts.map((r) => ({
    kind: "amc",
    id: r.id,
    date: r.start_date,
    status: r.status,
    isRenewal: isRenewalById.get(r.id) ?? false,
    productName: r.products?.name ?? "—",
    planName: r.amc_plans?.name ?? "—",
    amount: r.invoices?.total ? Number(r.invoices.total) : 0,
  }))

  type InvoiceRow = {
    id: string
    type: Enums<"invoice_type">
    total: number
    created_at: string
    cancelled_at: string | null
    invoice_items: { item_type: Enums<"item_type">; item_id: string }[]
  }
  const allInvoices = (invoicesRes.data ?? []) as unknown as InvoiceRow[]
  const ticketInvoiceIds = new Set(tickets.map((t) => t.invoice_id).filter((id): id is string => !!id))
  const amcInvoiceIds = new Set(amcContracts.map((a) => a.invoice_id).filter((id): id is string => !!id))
  const standaloneInvoices = allInvoices.filter((inv) => !ticketInvoiceIds.has(inv.id) && !amcInvoiceIds.has(inv.id))

  const names = await itemNameLookup(
    orgId,
    standaloneInvoices.flatMap((r) => r.invoice_items)
  )
  const invoiceEntries: CustomerTimelineEntry[] = standaloneInvoices.map((r) => ({
    kind: "invoice",
    id: r.id,
    date: r.created_at,
    invoiceType: r.type,
    itemsLabel: r.invoice_items.map((i) => names.get(i.item_id) ?? "—").join(" + ") || "—",
    amount: Number(r.total),
    cancelled: !!r.cancelled_at,
  }))

  // No final cap: the detail page filters this list into Service / AMC tabs, and a merged cap would
  // let one busy kind push the other out. Each source above is already capped at `limit`.
  return [...ticketEntries, ...amcEntries, ...invoiceEntries].sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0))
}

export type CustomerSpareRow = { id: string; name: string; qty: number; amount: number; date: string }

/** Every spare line billed to the customer — standalone spare sales and spares on service-visit bills alike. */
export async function getCustomerSpares(orgId: string, customerId: string, limit = 50): Promise<CustomerSpareRow[]> {
  const { data, error } = await supabase
    .from("invoice_items")
    .select("id, item_type, item_id, qty, price, discount, invoices!inner(customer_id, org_id, created_at)")
    .eq("invoices.customer_id", customerId)
    .eq("invoices.org_id", orgId)
    .eq("item_type", "spare")
    .order("created_at", { ascending: false })
    .limit(limit)
  if (error) throw error
  const rows = (data ?? []) as unknown as {
    id: string
    item_type: Enums<"item_type">
    item_id: string
    qty: number
    price: number
    discount: number
    invoices: { created_at: string }
  }[]
  const names = await itemNameLookup(orgId, rows)
  return rows.map((r) => ({
    id: r.id,
    name: names.get(r.item_id) ?? "—",
    qty: Number(r.qty),
    amount: Number(r.qty) * Number(r.price) - Number(r.discount),
    date: r.invoices.created_at,
  }))
}

export type CustomerNextAmcAction = { productName: string; planName: string; expiryDate: string; daysUntil: number }
export type CustomerRevenueByType = Record<Enums<"invoice_type">, number>
export type CustomerRewardPoints = { balance: number; lifetimeEarned: number }
export type CustomerLifetimeSummary = {
  total: number
  /** Same figure as `total` (all four invoice types combined) — a distinct
   * KPI label rather than a distinct number, by explicit product decision. */
  sales: number
  invoiceCount: number
  nextAmcAction: CustomerNextAmcAction | null
  revenueByType: CustomerRevenueByType
  rewardPoints: CustomerRewardPoints
}

/**
 * Lifetime value = real sum of the customer's own invoices (no fabricated
 * "customer tier" system exists in the schema). "Next best action" is
 * likewise derived from a real signal — the soonest AMC contract that's
 * entered the org's renewal window — rather than an AI suggestion.
 * revenueByType (product/spare/amc/rent split, Item D10) reuses this same
 * invoices fetch — no second query needed, invoices.type is already an
 * indexed column on the row. rewardPoints sums the customer's referral_points
 * ledger (see services/customerApp.ts's "Referral Wallet" for the same
 * sum-the-ledger pattern) — there is no running-balance column, each row is
 * a signed delta (positive = earned, negative = redeemed).
 */
export async function getCustomerLifetimeSummary(orgId: string, customerId: string): Promise<CustomerLifetimeSummary> {
  const [invoicesRes, amcRes, pointsRes] = await Promise.all([
    // sale-cancellation: a cancelled sale is not lifetime spend
    supabase.from("invoices").select("total, type").eq("org_id", orgId).eq("customer_id", customerId).is("cancelled_at", null),
    supabase
      .from("amc_contracts")
      .select("expiry_date, products(name), amc_plans(name)")
      .eq("org_id", orgId)
      .eq("customer_id", customerId)
      .eq("status", "due_soon")
      .order("expiry_date", { ascending: true })
      .limit(1),
    supabase.from("referral_points").select("points").eq("org_id", orgId).eq("customer_id", customerId),
  ])
  if (invoicesRes.error) throw invoicesRes.error
  if (amcRes.error) throw amcRes.error
  if (pointsRes.error) throw pointsRes.error

  const invoices = invoicesRes.data ?? []
  const total = invoices.reduce((sum, r) => sum + Number(r.total), 0)
  const revenueByType: CustomerRevenueByType = { product: 0, spare: 0, amc: 0, rent: 0 }
  for (const r of invoices) revenueByType[r.type] += Number(r.total)

  const points = pointsRes.data ?? []
  const rewardPoints: CustomerRewardPoints = {
    balance: points.reduce((sum, r) => sum + r.points, 0),
    lifetimeEarned: points.filter((r) => r.points > 0).reduce((sum, r) => sum + r.points, 0),
  }

  const nextContract = amcRes.data?.[0] as unknown as
    | { expiry_date: string; products: { name: string } | null; amc_plans: { name: string } | null }
    | undefined
  const nextAmcAction: CustomerNextAmcAction | null = nextContract
    ? {
        productName: nextContract.products?.name ?? "—",
        planName: nextContract.amc_plans?.name ?? "—",
        expiryDate: nextContract.expiry_date,
        daysUntil: Math.max(0, Math.ceil((new Date(nextContract.expiry_date).getTime() - Date.now()) / 86_400_000)),
      }
    : null

  return { total, sales: total, invoiceCount: invoices.length, nextAmcAction, revenueByType, rewardPoints }
}

// ── Exemption windows (B4, Build Order Step 4 / Meeting spec Section B4) ──
// Per-customer short recurring "never assign a technician here" windows
// (school run, medical) — admin-managed here; read-only mirrors exist for
// the customer's own booking wizard (services/customerApp.ts) and are
// consulted server-side by book_service_ticket/create_complaint_ticket/
// assign_ticket_technician (20260723100000/101000/102000 migrations).
export type ExemptionWindowRow = Tables<"customer_exemption_windows">

export async function listExemptionWindows(customerId: string): Promise<ExemptionWindowRow[]> {
  const { data, error } = await supabase
    .from("customer_exemption_windows")
    .select("*")
    .eq("customer_id", customerId)
    .order("start_time")
  if (error) throw error
  return data ?? []
}

export type ExemptionWindowInput = {
  label: string
  dayOfWeek: number | null
  startTime: string
  endTime: string
}

export async function addExemptionWindow(orgId: string, customerId: string, input: ExemptionWindowInput) {
  const { data, error } = await supabase
    .from("customer_exemption_windows")
    .insert({
      org_id: orgId,
      customer_id: customerId,
      label: input.label,
      day_of_week: input.dayOfWeek,
      start_time: input.startTime,
      end_time: input.endTime,
    })
    .select()
    .single()
  if (error) throw error
  return data
}

export async function updateExemptionWindowActive(id: string, isActive: boolean) {
  const { error } = await supabase.from("customer_exemption_windows").update({ is_active: isActive }).eq("id", id)
  if (error) throw error
}

export async function removeExemptionWindow(id: string) {
  const { error } = await supabase.from("customer_exemption_windows").delete().eq("id", id)
  if (error) throw error
}

/** Staff: set or clear the customer's preferred WhatsApp language (null = not set, English). */
export async function setCustomerPreferredLanguage(customerId: string, language: "en" | "ta" | null) {
  // RPC, not a table UPDATE: the customers write policy covers master and sales_admin only, so an operations-only
  // user's direct UPDATE would silently change nothing.
  const { error } = await supabase.rpc("set_customer_preferred_language", { p_customer_id: customerId, p_language: language })
  if (error) throw error
}

// ── Arrival location lock (20261214100000) ──────────────────────────────

export async function getTechnicianName(technicianId: string): Promise<string | null> {
  const { data, error } = await supabase.from("technicians").select("profiles(full_name)").eq("id", technicianId).maybeSingle()
  if (error) throw error
  const profile = (data as { profiles: { full_name: string | null } | null } | null)?.profiles
  return profile?.full_name ?? null
}

/** Latest pin event for an address (pin-autocorrect chip). Staff-only via RLS. */
export async function getLatestAddressLocationEvent(addressId: string) {
  const { data, error } = await supabase
    .from("address_location_events")
    .select("event, new_lat, new_lng")
    .eq("address_id", addressId)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle()
  if (error) throw error
  return data
}

/** Master-only (enforced server-side). Lifts the lock but keeps the pin; the next technician arrival re-verifies it. */
export async function resetVerifiedLocation(addressId: string, reason: string) {
  const { error } = await supabase.rpc("reset_address_location_verification", { p_address_id: addressId, p_reason: reason })
  if (error) throw error
}

/** Referral sources (20261228100000): the referring customer's name for the "Referred by" chip. */
export async function getCustomerName(id: string): Promise<string | null> {
  const { data, error } = await supabase.from("customers").select("name").eq("id", id).maybeSingle()
  if (error) throw error
  return data?.name ?? null
}
