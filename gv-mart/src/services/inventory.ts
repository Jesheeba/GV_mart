import { supabase } from "@/lib/supabase"
import type { Enums, Tables } from "@/types/database"

export type InventoryRow = Tables<"inventory">
export type ItemType = Enums<"item_type">

export type InventoryListItem = InventoryRow & {
  itemName: string
  itemBrand: string | null
  // GV.md 1.1: admin-set standard service time for this item, surfaced here
  // so operation_admin (who has no direct write access to products/spares —
  // see set_item_standard_time's migration comment) can view/edit it from
  // the one screen that role already reaches.
  standardTimeMinutes: number | null
  // Read-only here (batch-2 item 3): the technician incentive per installed unit; edited on the product record in Masters.
  installationCharge: number | null
  // Technician stock 1.2 (D1): stock_qty is the warehouse; withTechnicians = sum of technician_stock_levels; total = both.
  withTechnicians: number
  total: number
  /** False for an item only technicians hold (no warehouse row yet): warehouse 0, no adjust / threshold controls. */
  hasWarehouseRow: boolean
}

async function nameLookup(orgId: string, itemType: ItemType) {
  if (itemType === "product") {
    const { data, error } = await supabase
      .from("products")
      .select("id,name,brands(name),standard_time_minutes,installation_charge")
      .eq("org_id", orgId)
    if (error) throw error
    return new Map((data ?? []).map((p) => [p.id, { name: p.name, brand: p.brands?.name ?? null, standardTimeMinutes: p.standard_time_minutes, installationCharge: p.installation_charge }]))
  }
  if (itemType === "gift") {
    // Gifts have no brand or admin-set standard time (set_item_standard_time
    // only covers products/spares — see its migration comment); both are
    // simply null here, same as a spare's brand.
    const { data, error } = await supabase.from("gifts").select("id,name").eq("org_id", orgId)
    if (error) throw error
    return new Map((data ?? []).map((g) => [g.id, { name: g.name, brand: null, standardTimeMinutes: null, installationCharge: null }]))
  }
  const { data, error } = await supabase.from("spares").select("id,name,standard_time_minutes").eq("org_id", orgId)
  if (error) throw error
  return new Map((data ?? []).map((s) => [s.id, { name: s.name, brand: null, standardTimeMinutes: s.standard_time_minutes, installationCharge: null }]))
}

export type StockItemRef = { item_type: ItemType; item_id: string }
export type StockItemName = { name: string; sku: string | null }

export const stockItemKey = (r: StockItemRef) => `${r.item_type}:${r.item_id}`

/** Names for a mixed list of product / spare / gift ids (item_id has no FK, so no PostgREST embed). RLS scopes the
 * catalogue reads to the caller's org; inactive items are included so old hand-overs still show a name. */
export async function stockItemNames(refs: StockItemRef[]): Promise<Map<string, StockItemName>> {
  const idsOf = (type: ItemType) => [...new Set(refs.filter((r) => r.item_type === type).map((r) => r.item_id))]
  const [products, spares, gifts] = await Promise.all([
    idsOf("product").length ? supabase.from("products").select("id,name").in("id", idsOf("product")) : null,
    idsOf("spare").length ? supabase.from("spares").select("id,name,sku").in("id", idsOf("spare")) : null,
    idsOf("gift").length ? supabase.from("gifts").select("id,name").in("id", idsOf("gift")) : null,
  ])
  const names = new Map<string, StockItemName>()
  for (const [type, res] of [["product", products], ["spare", spares], ["gift", gifts]] as const) {
    if (!res) continue
    if (res.error) throw res.error
    for (const row of (res.data ?? []) as { id: string; name: string; sku?: string | null }[]) {
      names.set(stockItemKey({ item_type: type, item_id: row.id }), { name: row.name, sku: row.sku ?? null })
    }
  }
  return names
}

/** includeTechnicianOnly: the Inventory page only - other screens (sale stock gate, dashboards, limits) keep reading
 * warehouse rows alone. */
export async function listInventory(
  orgId: string,
  itemType: ItemType,
  opts: { includeTechnicianOnly?: boolean } = {}
): Promise<InventoryListItem[]> {
  const [{ data, error }, names, vanTotals] = await Promise.all([
    // Warehouse rows only: the old pooled 'van' row is inert (20260921110000); technician-held stock is shown per item.
    supabase.from("inventory").select("*").eq("org_id", orgId).eq("item_type", itemType).eq("location", "warehouse").order("stock_qty"),
    nameLookup(orgId, itemType),
    vanStockTotals(orgId, itemType),
  ])
  if (error) throw error
  const rows = data ?? []
  const listed = new Set(rows.map((r) => r.item_id))
  // Items technicians hold but the warehouse has no row for (e.g. handed over while the warehouse was short) are
  // listed too, with warehouse 0, so their stock with technicians and Total still show.
  const techOnly: InventoryRow[] = !opts.includeTechnicianOnly ? [] : [...vanTotals]
    .filter(([itemId, qty]) => qty > 0 && !listed.has(itemId))
    .map(([itemId]) => ({
      id: `tech-only:${itemId}`,
      org_id: orgId,
      item_type: itemType,
      item_id: itemId,
      stock_qty: 0,
      min_stock: 0,
      max_stock: 0,
      location: "warehouse",
      created_at: "",
      updated_at: "",
    }))
  return [...rows, ...techOnly].map((row) => {
    const info = names.get(row.item_id)
    const withTechnicians = vanTotals.get(row.item_id) ?? 0
    return {
      ...row,
      itemName: info?.name ?? "—",
      itemBrand: info?.brand ?? null,
      standardTimeMinutes: info?.standardTimeMinutes ?? null,
      installationCharge: info?.installationCharge ?? null,
      withTechnicians,
      total: row.stock_qty + withTechnicians,
      hasWarehouseRow: listed.has(row.item_id),
    }
  })
}

async function vanStockTotals(orgId: string, itemType: ItemType): Promise<Map<string, number>> {
  const { data, error } = await supabase
    .from("technician_stock_levels")
    .select("item_id,stock_qty")
    .eq("org_id", orgId)
    .eq("item_type", itemType)
  if (error) throw error
  const totals = new Map<string, number>()
  for (const row of data ?? []) {
    totals.set(row.item_id, (totals.get(row.item_id) ?? 0) + row.stock_qty)
  }
  return totals
}

/** GV.md 1.1: admin AND operation_admin can set/edit this — see set_item_standard_time RPC (20260725100000_sop_item_times_and_allowances.sql) for why this is a narrow RPC rather than a direct products/spares table write. */
export async function setItemStandardTime(input: { orgId: string; itemType: ItemType; itemId: string; minutes: number | null }) {
  const { error } = await supabase.rpc("set_item_standard_time", {
    p_org_id: input.orgId,
    p_item_type: input.itemType,
    p_item_id: input.itemId,
    p_minutes: input.minutes,
  })
  if (error) throw error
}

export async function updateThresholds(id: string, patch: { min_stock: number; max_stock: number }) {
  const { data, error } = await supabase.from("inventory").update(patch).eq("id", id).select().single()
  if (error) throw error
  return data
}

/** Adjusts stock_qty by a signed delta and logs the change to inventory_movements. */
export async function adjustStock(input: {
  orgId: string
  inventoryId: string
  itemType: ItemType
  itemId: string
  delta: number
  reason: string
}) {
  const { data: current, error: fetchError } = await supabase
    .from("inventory")
    .select("stock_qty")
    .eq("id", input.inventoryId)
    .single()
  if (fetchError) throw fetchError

  const nextQty = current.stock_qty + input.delta
  if (nextQty < 0) throw new Error("Stock cannot go below zero")

  const { error: updateError } = await supabase.from("inventory").update({ stock_qty: nextQty }).eq("id", input.inventoryId)
  if (updateError) throw updateError

  const { error: movementError } = await supabase.from("inventory_movements").insert({
    org_id: input.orgId,
    item_type: input.itemType,
    item_id: input.itemId,
    change_qty: input.delta,
    reason: input.reason,
  })
  if (movementError) throw movementError

  return nextQty
}

/** New Sale quick-create product: a brand-new product's first warehouse stock, logged like a manual adjustment.
 * Insert (not upsert) — a product made seconds ago has no inventory row, and a clash means something is wrong. */
export async function addOpeningStock(orgId: string, itemType: ItemType, itemId: string, qty: number) {
  if (!Number.isInteger(qty) || qty < 1) throw new Error("Opening stock must be a whole number of at least 1")
  const { error } = await supabase.from("inventory").insert({ org_id: orgId, item_type: itemType, item_id: itemId, location: "warehouse", stock_qty: qty })
  if (error) throw error
  const { error: movementError } = await supabase
    .from("inventory_movements")
    .insert({ org_id: orgId, item_type: itemType, item_id: itemId, change_qty: qty, reason: "manual_adjustment" })
  if (movementError) throw movementError
}

/** Spare form (spare-stock-limits, 2026-11-27): set an item's warehouse min/max stock — creating its warehouse
 * row with stock 0 if it has none yet. Stock itself is never touched here (the upsert only sets these columns). */
export async function setWarehouseStockLimits(orgId: string, itemType: ItemType, itemId: string, min: number, max: number) {
  const { error } = await supabase
    .from("inventory")
    .upsert(
      { org_id: orgId, item_type: itemType, item_id: itemId, location: "warehouse", min_stock: min, max_stock: max },
      { onConflict: "org_id,item_type,item_id,location" }
    )
  if (error) throw error
}
