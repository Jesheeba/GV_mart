import { supabase } from "@/lib/supabase"
import { fetchAllPages } from "@/lib/fetchAllPages"
import { istDayStartIso, istDayEndIso } from "@/lib/ist"
import type { Enums, Json, Tables } from "@/types/database"
import type { DateRange } from "./reports"

export type QuotationRow = Tables<"quotations">
export type QuotationItemRow = Tables<"quotation_items">

export type QuotationListItem = QuotationRow & {
  customers: { name: string; mobile: string; is_test?: boolean } | null
  leads: { name: string; is_test?: boolean } | null
}

/** `dateRange` is optional and additive (Owner request 2026-07-29, Sales
 *  Dashboard's period-filtered quotation stats) — every existing caller
 *  (QuotationsListPage, SalesListPage) keeps getting all-time quotations. */
export async function listQuotations(orgId: string, dateRange?: DateRange, opts: { excludeTest?: boolean } = {}): Promise<QuotationListItem[]> {
  const build = () => {
    let query = supabase
      .from("quotations")
      .select("*, customers(name,mobile,is_test), leads(name,is_test)")
      .eq("org_id", orgId)
      .order("created_at", { ascending: false })
      .order("id")
    if (dateRange) {
      query = query.gte("created_at", istDayStartIso(dateRange.from)).lte("created_at", istDayEndIso(dateRange.to))
    }
    return query
  }
  const rows = (await fetchAllPages((from, to) => build().range(from, to))) as QuotationListItem[]
  // KPI step 1b: `excludeTest` (dashboards only) drops quotations of a flagged customer or of a flagged lead. Done after the
  // fetch because a quotation can hang off either a customer or a lead (or both), so no single PostgREST predicate covers it.
  return opts.excludeTest ? rows.filter((r) => !r.customers?.is_test && !r.leads?.is_test) : rows
}

/** quote-pick-list: what the latest quotations said, to suggest their lines again. */
export async function listRecentQuoteContents(orgId: string): Promise<Json[]> {
  const { data, error } = await supabase.from("quotations").select("content").eq("org_id", orgId).order("created_at", { ascending: false }).limit(300)
  if (error) throw error
  return data.map((q) => q.content)
}

export type QuotationDetail = QuotationRow & {
  customers: { name: string; mobile: string } | null
  leads: { name: string; mobile: string | null } | null
  // itemCode: a camelCase alias of quotation_items.item_code (20261104110000), stamped by a BEFORE INSERT
  // trigger at line-creation time — read straight off the row, not looked up from the live catalog.
  // itemName: the name as quoted (quote-line-pricing), so a catalogue rename never changes an old quote.
  quotation_items: (QuotationItemRow & { itemName: string; itemCode: string | null })[]
}

export async function getQuotation(orgId: string, id: string): Promise<QuotationDetail> {
  const { data, error } = await supabase
    .from("quotations")
    .select("*, customers(name,mobile), leads(name,mobile), quotation_items(*)")
    .eq("org_id", orgId)
    .eq("id", id)
    .order("sort_order", { referencedTable: "quotation_items" })
    .single()
  if (error) throw error

  return {
    ...data,
    quotation_items: data.quotation_items.map((it) => ({ ...it, itemName: it.name, itemCode: it.item_code ?? null })),
  } as QuotationDetail
}

/** quote-line-pricing: a field left out keeps what is stored (or the catalogue's value on a new line).
 *  itemId null = quote-only item: needs name + price when new, `id` when it is already on the quote. */
export type QuotationCartItem = {
  itemType: Enums<"item_type">
  itemId: string | null
  qty: number
  id?: string
  name?: string
  price?: number
  details?: Json
}

// JSON drops the undefined keys, which is exactly "keep the stored value".
const toRpcItems = (items: QuotationCartItem[]) =>
  items.map((i) => ({ item_type: i.itemType, item_id: i.itemId, qty: i.qty, id: i.id, name: i.name, price: i.price, details: i.details })) as Json

export async function createQuotation(
  orgId: string,
  customerId: string | null,
  validUntil: string | null,
  items: QuotationCartItem[],
  leadId: string | null = null,
  /** null = org default (settings.prices_include_gst). */
  gstInclusive: boolean | null = null,
  /** No GST (no-gst-bill): stored on the quotation and carried into the sale. */
  noGst = false,
  /** quotation-edit-discount: ₹ off the subtotal (capped like a sale's discount); reason required when > 0. */
  discountAmount = 0,
  discountReason: string | null = null,
  /** quote-line-pricing: inclusions, exclusions, terms, advance, show switches. */
  content: Json | null = null
): Promise<string> {
  const { data, error } = await supabase.rpc("create_quotation", {
    p_org_id: orgId,
    p_customer_id: customerId,
    p_valid_until: validUntil,
    p_items: toRpcItems(items),
    p_lead_id: leadId,
    p_gst_inclusive: gstInclusive,
    p_no_gst: noGst,
    p_discount_amount: discountAmount,
    p_discount_reason: discountReason,
    p_content: content,
  })
  if (error) throw error
  return data as string
}

export async function markQuotationLost(id: string, reason: string) {
  const { error } = await supabase.from("quotations").update({ status: "lost", lost_reason: reason }).eq("id", id)
  if (error) throw error
}

/** quotation-edit-discount (2026-11-27) — replaces the 2026-09-16 valid-until-only edit. Open quotations
 * only (the RPC and a table trigger refuse otherwise); lines already on the quote keep their quoted price;
 * every save writes a quotation_revisions row with `reason`. */
export async function updateQuotation(input: {
  id: string
  items: QuotationCartItem[]
  discountAmount: number
  discountReason: string | null
  validUntil: string | null
  reason: string
  /** Left out = keep the stored content. */
  content?: Json
}) {
  const { error } = await supabase.rpc("update_quotation", {
    p_quotation_id: input.id,
    p_items: toRpcItems(input.items),
    p_discount_amount: input.discountAmount,
    p_discount_reason: input.discountReason,
    p_valid_until: input.validUntil,
    p_reason: input.reason,
    p_content: input.content ?? null,
  })
  if (error) throw error
}

export type QuotationRevision = Tables<"quotation_revisions"> & { editor: { full_name: string | null } | null }

export async function listQuotationRevisions(quotationId: string): Promise<QuotationRevision[]> {
  const { data, error } = await supabase
    .from("quotation_revisions")
    .select("*, editor:profiles!quotation_revisions_edited_by_fkey(full_name)")
    .eq("quotation_id", quotationId)
    .order("edited_at", { ascending: false })
  if (error) throw error
  return (data ?? []) as unknown as QuotationRevision[]
}

export type LeadQuotationListItem = Pick<QuotationRow, "id" | "status" | "total" | "created_at">

/** Item 6 (2026-09-16) — the missing linkage LeadDetailPanel never showed:
 * quotations.lead_id was already set correctly by create_quotation, just
 * never queried back from the lead side. */
export async function listQuotationsForLead(leadId: string): Promise<LeadQuotationListItem[]> {
  const { data, error } = await supabase
    .from("quotations")
    .select("id, status, total, created_at")
    .eq("lead_id", leadId)
    .order("created_at", { ascending: false })
  if (error) throw error
  return data ?? []
}
