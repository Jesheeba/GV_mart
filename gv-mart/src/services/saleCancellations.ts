import { supabase } from "@/lib/supabase"
import { fetchAllPages } from "@/lib/fetchAllPages"
import { itemNameLookup } from "@/services/sales"
import { addressLocalityText } from "@/lib/address"
import type { Deduction } from "@/lib/saleCancellation"
import type { Enums, Json, Tables } from "@/types/database"

/**
 * Sale cancellation (build-docs/features/sale-cancellation.md). Every write goes through the SECURITY DEFINER RPCs of
 * migration 20270128100000; clients only read sale_cancellations / returns.
 */
export type SaleCancellationRow = Tables<"sale_cancellations">
export type SaleBill = Pick<Tables<"invoices">, "id" | "invoice_no" | "type" | "total" | "gst" | "amount_paid" | "payment_status" | "cancelled_at" | "gift_id">

/** The bills of one sale: create_sale writes them in one transaction, so they share customer + created_at exactly. */
export async function listSaleBills(orgId: string, customerId: string, createdAt: string): Promise<SaleBill[]> {
  const { data, error } = await supabase
    .from("invoices")
    .select("id, invoice_no, type, total, gst, amount_paid, payment_status, cancelled_at, gift_id")
    .eq("org_id", orgId)
    .eq("customer_id", customerId)
    .eq("created_at", createdAt)
    .in("type", ["product", "spare", "amc"])
    .order("type")
  if (error) throw error
  return data ?? []
}

/** The latest cancellation (any status) that covers this bill, or null. */
export async function getCancellationForBill(invoiceId: string): Promise<SaleCancellationRow | null> {
  const { data, error } = await supabase
    .from("sale_cancellations")
    .select("*")
    .contains("invoice_ids", [invoiceId])
    .order("requested_at", { ascending: false })
    .limit(1)
    .maybeSingle()
  if (error) throw error
  return data
}

export type ReturnedItem = Pick<
  Tables<"returns">,
  "id" | "item_type" | "item_id" | "qty" | "status" | "stock_action" | "service_task_id" | "collected_at" | "restocked_at" | "invoice_id"
> & {
  itemName: string
  service_task: { id: string; status: Enums<"task_status">; due_date: string | null; status_reason: string | null; assignee: { full_name: string } | null } | null
}

export type CancellationListItem = SaleCancellationRow & {
  customers: { name: string; mobile: string | null } | null
  requester: { full_name: string } | null
  decider: { full_name: string } | null
  pickup_assignee: { full_name: string } | null
  pickup_task: { id: string; status: Enums<"task_status">; due_date: string | null; status_reason: string | null } | null
  returns: ReturnedItem[]
}

const LIST_SELECT =
  "*, customers(name, mobile), requester:requested_by(full_name), decider:decided_by(full_name), pickup_assignee:pickup_assignee_id(full_name)," +
  " pickup_task:pickup_task_id(id, status, due_date, status_reason)," +
  " returns(id, item_type, item_id, qty, status, stock_action, service_task_id, collected_at, restocked_at, invoice_id," +
  " service_task:service_task_id(id, status, due_date, status_reason, assignee:assignee_id(full_name)))"

async function withItemNames(orgId: string, rows: CancellationListItem[]): Promise<CancellationListItem[]> {
  const items = rows.flatMap((r) => r.returns)
  const names = await itemNameLookup(orgId, items.filter((i) => i.item_type !== "gift"))
  const giftIds = [...new Set(items.filter((i) => i.item_type === "gift").map((i) => i.item_id))]
  if (giftIds.length) {
    const { data, error } = await supabase.from("gifts").select("id, name").eq("org_id", orgId).in("id", giftIds)
    if (error) throw error
    for (const g of data ?? []) names.set(g.id, g.name)
  }
  return rows.map((r) => ({ ...r, returns: r.returns.map((i) => ({ ...i, itemName: names.get(i.item_id) ?? "—" })) }))
}

export async function listCancellations(orgId: string): Promise<CancellationListItem[]> {
  const rows = await fetchAllPages((from, to) =>
    supabase
      .from("sale_cancellations")
      .select(LIST_SELECT)
      .eq("org_id", orgId)
      .order("requested_at", { ascending: false })
      .order("id")
      .range(from, to)
  )
  return withItemNames(orgId, rows as unknown as CancellationListItem[])
}

export async function getCancellation(orgId: string, id: string): Promise<CancellationListItem | null> {
  const { data, error } = await supabase.from("sale_cancellations").select(LIST_SELECT).eq("org_id", orgId).eq("id", id).maybeSingle()
  if (error) throw error
  return data ? (await withItemNames(orgId, [data as unknown as CancellationListItem]))[0] : null
}

export type PickupInput = { assigneeId: string; date: string; addressId: string | null } | null

export async function requestSaleCancellation(input: { invoiceId: string; reason: string; deductions: Deduction[]; pickup: PickupInput }): Promise<string> {
  const { data, error } = await supabase.rpc("request_sale_cancellation", {
    p_invoice_id: input.invoiceId,
    p_reason: input.reason,
    p_deductions: input.deductions as unknown as Json,
    p_pickup: !!input.pickup,
    p_pickup_assignee_id: input.pickup?.assigneeId ?? null,
    p_pickup_date: input.pickup?.date ?? null,
    p_pickup_address_id: input.pickup?.addressId ?? null,
  })
  if (error) throw error
  return data
}

export type ApproveResult = { credit_note_no: string; refund_amount: number; pickup_task_id: string | null }

export async function approveSaleCancellation(input: {
  id: string
  deductions: Deduction[]
  refundMethod: Enums<"payment_method"> | null
  refundReference: string | null
  giftReturned: boolean
  /** undefined = keep what the request said */
  pickup?: PickupInput
}): Promise<ApproveResult> {
  const keepPickup = input.pickup === undefined
  const { data, error } = await supabase.rpc("approve_sale_cancellation", {
    p_id: input.id,
    p_deductions: input.deductions as unknown as Json,
    p_refund_method: input.refundMethod,
    p_refund_reference: input.refundReference,
    p_gift_returned: input.giftReturned,
    p_pickup: keepPickup ? null : !!input.pickup,
    p_pickup_assignee_id: keepPickup ? null : (input.pickup?.assigneeId ?? null),
    p_pickup_date: keepPickup ? null : (input.pickup?.date ?? null),
    p_pickup_address_id: keepPickup ? null : (input.pickup?.addressId ?? null),
  })
  if (error) throw error
  return data as unknown as ApproveResult
}

export async function rejectSaleCancellation(id: string, reason: string): Promise<void> {
  const { error } = await supabase.rpc("reject_sale_cancellation", { p_id: id, p_reason: reason })
  if (error) throw error
}

export async function markReturnCollected(cancellationId: string): Promise<number> {
  const { data, error } = await supabase.rpc("mark_return_collected", { p_cancellation_id: cancellationId })
  if (error) throw error
  return data
}

export async function decideReturnedStock(input: { returnId: string; action: "restock" | "service"; assigneeId?: string | null; dueDate?: string | null }) {
  const { data, error } = await supabase.rpc("decide_returned_stock", {
    p_return_id: input.returnId,
    p_action: input.action,
    p_assignee_id: input.assigneeId ?? null,
    p_due_date: input.dueDate ?? null,
  })
  if (error) throw error
  return data
}

export type AddressOption = { id: string; label: string; isPrimary: boolean }

export function toAddressOptions(rows: { id: string; is_primary: boolean; area: string | null; pincode: string | null; full_address: string | null }[]): AddressOption[] {
  return rows.map((a) => ({
    id: a.id,
    isPrimary: a.is_primary,
    label: [addressLocalityText(a as Parameters<typeof addressLocalityText>[0]), a.area, a.pincode].filter(Boolean).join(", "),
  }))
}

/** The customer's saved addresses for the pick-up picker (approve screen, where the bill isn't loaded). */
export async function listCustomerAddressOptions(orgId: string, customerId: string): Promise<AddressOption[]> {
  const { data, error } = await supabase
    .from("addresses")
    .select("id, is_primary, full_address, door_no, flat_no, building_no, building_name, plot_no, street_cross, landmark, area, pincode")
    .eq("org_id", orgId)
    .eq("customer_id", customerId)
    .order("is_primary", { ascending: false })
  if (error) throw error
  return toAddressOptions(data ?? [])
}
