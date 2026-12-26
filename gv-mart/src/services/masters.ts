import { supabase } from "@/lib/supabase"
import type { Database, Enums, Tables, TablesInsert, TablesUpdate } from "@/types/database"

// delete_product/delete_spare/delete_gift (20260923100000/100100) raise
// "ITEM_IN_USE: <message>" when the item is referenced elsewhere — the real
// guard is the DB function (a pre-check + hidden button is UI-only and can't
// stop a direct API call), so this just turns its message into something an
// admin can read without the internal marker.
function throwDeleteError(error: { message: string }): never {
  throw new Error(error.message.replace(/^ITEM_IN_USE:\s*/, ""))
}

// ── Brands ───────────────────────────────────────────────────────────────
export async function listBrands(orgId: string) {
  const { data, error } = await supabase.from("brands").select("*").eq("org_id", orgId).order("name")
  if (error) throw error
  return data
}
export async function createBrand(row: TablesInsert<"brands">) {
  const { data, error } = await supabase.from("brands").insert(row).select().single()
  if (error) throw error
  return data
}
export async function updateBrand(id: string, patch: TablesUpdate<"brands">) {
  const { data, error } = await supabase.from("brands").update(patch).eq("id", id).select().single()
  if (error) throw error
  return data
}
export async function deleteBrand(id: string) {
  const { error } = await supabase.from("brands").delete().eq("id", id)
  if (error) throw error
}

// ── Product categories (20270115100000) ──────────────────────────────────
// Per-org list (Domestic RO, Softener, ...), separate from products.category (the "Product line" enum).
export async function listProductCategories(orgId: string) {
  const { data, error } = await supabase.from("product_categories").select("*").eq("org_id", orgId).order("name")
  if (error) throw error
  return data
}
export async function createProductCategory(row: { org_id: string; name: string; is_active?: boolean; service_interval_months?: number }) {
  const { data, error } = await supabase.from("product_categories").insert(row).select().single()
  if (error) throw error
  return data
}
// Only name / is_active / service_interval_months: the DB grants nothing else (is_default is seed-only).
export async function updateProductCategory(id: string, patch: { name?: string; is_active?: boolean; service_interval_months?: number }) {
  const { data, error } = await supabase.from("product_categories").update(patch).eq("id", id).select().single()
  if (error) throw error
  return data
}
export async function deleteProductCategory(id: string) {
  const { error } = await supabase.from("product_categories").delete().eq("id", id)
  if (error) throw error
}

// ── Models ───────────────────────────────────────────────────────────────
export async function listModels(orgId: string) {
  const { data, error } = await supabase.from("models").select("*, brands(name)").eq("org_id", orgId).order("name")
  if (error) throw error
  return data
}
export async function createModel(row: TablesInsert<"models">) {
  const { data, error } = await supabase.from("models").insert(row).select().single()
  if (error) throw error
  return data
}
export async function updateModel(id: string, patch: TablesUpdate<"models">) {
  const { data, error } = await supabase.from("models").update(patch).eq("id", id).select().single()
  if (error) throw error
  return data
}
export async function deleteModel(id: string) {
  const { error } = await supabase.from("models").delete().eq("id", id)
  if (error) throw error
}

// ── Products ─────────────────────────────────────────────────────────────
export async function listProducts(orgId: string) {
  const { data, error } = await supabase
    .from("products")
    .select("*, brands(name), models(name), product_categories(name)")
    .eq("org_id", orgId)
    .order("name")
  if (error) throw error
  return data
}
export async function createProduct(row: TablesInsert<"products">) {
  const { data, error } = await supabase.from("products").insert(row).select().single()
  if (error) throw error
  return data
}
export async function updateProduct(id: string, patch: TablesUpdate<"products">) {
  const { data, error } = await supabase.from("products").update(patch).eq("id", id).select().single()
  if (error) throw error
  return data
}
// Hard delete goes through delete_product (20260923100000/100100), which
// re-checks every referencing table server-side and raises "ITEM_IN_USE: ..."
// if any exist — the products_write_master RLS grant alone isn't a guard,
// it just says a master *may* delete rows, not that this particular row is
// safe to delete. Direct DELETE on products is revoked for authenticated,
// so this RPC is the only path.
export async function deleteProduct(id: string) {
  const { error } = await supabase.rpc("delete_product", { p_id: id })
  if (error) throwDeleteError(error)
}
export async function productHasReferences(id: string) {
  const { data, error } = await supabase.rpc("product_has_references", { p_id: id })
  if (error) throw error
  return data ?? false
}

export type QuickAddedItem = Pick<Tables<"products">, "id" | "name" | "price"> & Partial<Pick<Tables<"products">, "category" | "warranty_months">>
/** "+ Add product / spare" from any office picker. One transaction: item, brand/model and opening stock. See 20270304100000_product_one_name.sql. */
export async function quickAddItem(args: Database["public"]["Functions"]["quick_add_item"]["Args"]) {
  const { data, error } = await supabase.rpc("quick_add_item", args)
  if (error) throw error
  return data as unknown as QuickAddedItem
}

// ── Spares ───────────────────────────────────────────────────────────────
export async function listSpares(orgId: string) {
  // Technician-added spares (one hidden row per billed line) are not catalog items: kept out of the master list.
  const { data, error } = await supabase.from("spares").select("*").eq("org_id", orgId).is("added_by_technician", null).order("name")
  if (error) throw error
  return data
}
export async function createSpare(row: TablesInsert<"spares">) {
  const { data, error } = await supabase.from("spares").insert(row).select().single()
  if (error) throw error
  return data
}
export async function updateSpare(id: string, patch: TablesUpdate<"spares">) {
  const { data, error } = await supabase.from("spares").update(patch).eq("id", id).select().single()
  if (error) throw error
  return data
}
export async function deleteSpare(id: string) {
  const { error } = await supabase.rpc("delete_spare", { p_id: id })
  if (error) throwDeleteError(error)
}
export async function spareHasReferences(id: string) {
  const { data, error } = await supabase.rpc("spare_has_references", { p_id: id })
  if (error) throw error
  return data ?? false
}

// ── Appointment slots (Customer Dashboard Booking Audit, Tasks 2/3) ───────
export async function listAppointmentSlots(orgId: string) {
  const { data, error } = await supabase.from("appointment_slots").select("*").eq("org_id", orgId).order("sort_order")
  if (error) throw error
  return data
}
export async function createAppointmentSlot(row: TablesInsert<"appointment_slots">) {
  const { data, error } = await supabase.from("appointment_slots").insert(row).select().single()
  if (error) throw error
  return data
}
export async function updateAppointmentSlot(id: string, patch: TablesUpdate<"appointment_slots">) {
  const { data, error } = await supabase.from("appointment_slots").update(patch).eq("id", id).select().single()
  if (error) throw error
  return data
}
export async function deleteAppointmentSlot(id: string) {
  const { error } = await supabase.from("appointment_slots").delete().eq("id", id)
  if (error) throw error
}

// Task 6 (2026-07-30) — bulk import (paste-in add) and bulk enable/disable,
// both plain client calls: is_master() write RLS already covers insert and
// update on spares, same as the single-row create/update above.
export async function bulkCreateSpares(rows: TablesInsert<"spares">[]) {
  const { data, error } = await supabase.from("spares").insert(rows).select()
  if (error) throw error
  return data
}
export async function bulkSetSparesActive(ids: string[], isActive: boolean) {
  const { error } = await supabase.from("spares").update({ is_active: isActive }).in("id", ids)
  if (error) throw error
}

// ── Product <-> Spare mapping (Task 6, "assign multiple spare parts to
// products") ────────────────────────────────────────────────────────────
export async function listProductSpares(productId: string) {
  const { data, error } = await supabase
    .from("product_spares")
    .select("*, spares(id, name, sku, is_active)")
    .eq("product_id", productId)
  if (error) throw error
  return data
}
export async function addProductSpare(orgId: string, productId: string, spareId: string) {
  const { data, error } = await supabase
    .from("product_spares")
    .insert({ org_id: orgId, product_id: productId, spare_id: spareId })
    .select()
    .single()
  if (error) throw error
  return data
}
export async function removeProductSpare(id: string) {
  const { error } = await supabase.from("product_spares").delete().eq("id", id)
  if (error) throw error
}

// ── Complaint type <-> Spare mapping (2026-08-06, "which spares fix this
// issue") — same shape as product_spares above, keyed by complaint_type_id
// instead of product_id. Feeds the on-site "Suggested for this issue" chips
// (SpareSelectStep.tsx), replacing the old product-based suggestion. ──────
export async function listComplaintTypeSpares(complaintTypeId: string) {
  const { data, error } = await supabase
    .from("complaint_type_spares")
    .select("*, spares(id, name, sku, is_active)")
    .eq("complaint_type_id", complaintTypeId)
  if (error) throw error
  return data
}
export async function addComplaintTypeSpare(orgId: string, complaintTypeId: string, spareId: string) {
  const { data, error } = await supabase
    .from("complaint_type_spares")
    .insert({ org_id: orgId, complaint_type_id: complaintTypeId, spare_id: spareId })
    .select()
    .single()
  if (error) throw error
  return data
}
export async function removeComplaintTypeSpare(id: string) {
  const { error } = await supabase.from("complaint_type_spares").delete().eq("id", id)
  if (error) throw error
}

// ── Gifts ────────────────────────────────────────────────────────────────
export async function listGifts(orgId: string) {
  const { data, error } = await supabase.from("gifts").select("*").eq("org_id", orgId).order("threshold_amount")
  if (error) throw error
  return data
}
export async function createGift(row: TablesInsert<"gifts">) {
  const { data, error } = await supabase.from("gifts").insert(row).select().single()
  if (error) throw error
  return data
}
export async function updateGift(id: string, patch: TablesUpdate<"gifts">) {
  const { data, error } = await supabase.from("gifts").update(patch).eq("id", id).select().single()
  if (error) throw error
  return data
}
export async function deleteGift(id: string) {
  const { error } = await supabase.rpc("delete_gift", { p_id: id })
  if (error) throwDeleteError(error)
}
export async function giftHasReferences(id: string) {
  const { data, error } = await supabase.rpc("gift_has_references", { p_id: id })
  if (error) throw error
  return data ?? false
}

// ── Gift Exclusion Products (Enhancement spec Task 4) ───────────────────────
// Products a customer's cart still doesn't earn the standard threshold-based
// gift for, even though the cart as a whole clears the threshold — see
// create_sale's gift block (20260807090000_gift_exclusion_products.sql).
// Joined with the product name for display; same shape as gifts above.
export async function listGiftExclusionProducts(orgId: string) {
  const { data, error } = await supabase
    .from("gift_exclusion_products")
    .select("*, products(id, name)")
    .eq("org_id", orgId)
    .order("created_at")
  if (error) throw error
  return data
}
export async function createGiftExclusionProduct(row: TablesInsert<"gift_exclusion_products">) {
  const { data, error } = await supabase.from("gift_exclusion_products").insert(row).select().single()
  if (error) throw error
  return data
}
export async function updateGiftExclusionProduct(id: string, patch: TablesUpdate<"gift_exclusion_products">) {
  const { data, error } = await supabase.from("gift_exclusion_products").update(patch).eq("id", id).select().single()
  if (error) throw error
  return data
}
export async function deleteGiftExclusionProduct(id: string) {
  const { error } = await supabase.from("gift_exclusion_products").delete().eq("id", id)
  if (error) throw error
}

// ── Water quality / TDS-based RO recommendation (standalone feature, see
// 20260902100000_water_quality_tds_recommendation.sql) ─────────────────────
// Government CGWB data, imported once (scripts/import-water-quality.ts) —
// this is a static local table, never queried live. Staff can correct a
// district's figures here if local knowledge is more accurate than the
// government dataset for a specific area.
export async function listWaterQualityReference(orgId: string) {
  const { data, error } = await supabase.from("water_quality_reference").select("*").eq("org_id", orgId).order("district")
  if (error) throw error
  return data
}
export async function createWaterQualityReference(row: TablesInsert<"water_quality_reference">) {
  const { data, error } = await supabase.from("water_quality_reference").insert(row).select().single()
  if (error) throw error
  return data
}
export async function updateWaterQualityReference(id: string, patch: TablesUpdate<"water_quality_reference">) {
  const { data, error } = await supabase.from("water_quality_reference").update(patch).eq("id", id).select().single()
  if (error) throw error
  return data
}
export async function deleteWaterQualityReference(id: string) {
  const { error } = await supabase.from("water_quality_reference").delete().eq("id", id)
  if (error) throw error
}

// District-name resolution for districts that don't match a
// water_quality_reference row directly (old names, genuinely different
// spellings — see getCustomerTdsSuggestion in services/waterQuality.ts).
export async function listWaterQualityDistrictAliases(orgId: string) {
  const { data, error } = await supabase.from("water_quality_district_aliases").select("*").eq("org_id", orgId).order("alias")
  if (error) throw error
  return data
}
export async function createWaterQualityDistrictAlias(row: TablesInsert<"water_quality_district_aliases">) {
  const { data, error } = await supabase.from("water_quality_district_aliases").insert(row).select().single()
  if (error) throw error
  return data
}
export async function updateWaterQualityDistrictAlias(id: string, patch: TablesUpdate<"water_quality_district_aliases">) {
  const { data, error } = await supabase.from("water_quality_district_aliases").update(patch).eq("id", id).select().single()
  if (error) throw error
  return data
}
export async function deleteWaterQualityDistrictAlias(id: string) {
  const { error } = await supabase.from("water_quality_district_aliases").delete().eq("id", id)
  if (error) throw error
}

// Band (low/medium/high, see bandForTds in services/waterQuality.ts) →
// product picks. No product carries structured capacity/TDS-controller
// data, so this mapping can't be derived automatically.
export async function listProductTdsRecommendations(orgId: string) {
  const { data, error } = await supabase
    .from("product_tds_recommendations")
    .select("*, products(id, name)")
    .eq("org_id", orgId)
    .order("band")
    .order("sort_order")
  if (error) throw error
  return data
}
export async function createProductTdsRecommendation(row: TablesInsert<"product_tds_recommendations">) {
  const { data, error } = await supabase.from("product_tds_recommendations").insert(row).select().single()
  if (error) throw error
  return data
}
export async function updateProductTdsRecommendation(id: string, patch: TablesUpdate<"product_tds_recommendations">) {
  const { data, error } = await supabase.from("product_tds_recommendations").update(patch).eq("id", id).select().single()
  if (error) throw error
  return data
}
export async function deleteProductTdsRecommendation(id: string) {
  const { error } = await supabase.from("product_tds_recommendations").delete().eq("id", id)
  if (error) throw error
}

// ── SOP step templates (Technician Module Audit, Task 5) ───────────────────
// Read is org-wide (technicians pick from this list on-site), write is
// master-only — same shape as gifts/spares/products above.
export async function listSopStepTemplates(orgId: string) {
  const { data, error } = await supabase
    .from("sop_step_templates")
    .select("*, products(name)")
    .eq("org_id", orgId)
    .order("name")
  if (error) throw error
  return data
}
export async function createSopStepTemplate(row: TablesInsert<"sop_step_templates">) {
  const { data, error } = await supabase.from("sop_step_templates").insert(row).select().single()
  if (error) throw error
  return data
}
export async function updateSopStepTemplate(id: string, patch: TablesUpdate<"sop_step_templates">) {
  const { data, error } = await supabase.from("sop_step_templates").update(patch).eq("id", id).select().single()
  if (error) throw error
  return data
}
export async function deleteSopStepTemplate(id: string) {
  const { error } = await supabase.from("sop_step_templates").delete().eq("id", id)
  if (error) throw error
}

// ── Saved quotation clauses (quote-templates) — staff read, master writes ──
export async function listQuoteClauses(orgId: string) {
  const { data, error } = await supabase.from("quote_clauses").select("*").eq("org_id", orgId).order("sort_order")
  if (error) throw error
  return data
}
export async function createQuoteClause(row: TablesInsert<"quote_clauses">) {
  const { data, error } = await supabase.from("quote_clauses").insert(row).select().single()
  if (error) throw error
  return data
}
export async function updateQuoteClause(id: string, patch: TablesUpdate<"quote_clauses">) {
  const { data, error } = await supabase.from("quote_clauses").update(patch).eq("id", id).select().single()
  if (error) throw error
  return data
}
export async function deleteQuoteClause(id: string) {
  const { error } = await supabase.from("quote_clauses").delete().eq("id", id)
  if (error) throw error
}

// ── AMC plans ────────────────────────────────────────────────────────────
export async function listAmcPlans(orgId: string): Promise<AmcPlanRow[]> {
  const { data, error } = await supabase.from("amc_plans").select("*").eq("org_id", orgId).order("years")
  if (error) throw error
  return data ?? []
}
export async function createAmcPlan(row: TablesInsert<"amc_plans">) {
  const { data, error } = await supabase.from("amc_plans").insert(row).select().single()
  if (error) throw error
  return data
}
export async function updateAmcPlan(id: string, patch: TablesUpdate<"amc_plans">) {
  const { data, error } = await supabase.from("amc_plans").update(patch).eq("id", id).select().single()
  if (error) throw error
  return data
}
export async function deleteAmcPlan(id: string) {
  const { error } = await supabase.from("amc_plans").delete().eq("id", id)
  if (error) throw error
}

// ── Rental plans (Item D5) ───────────────────────────────────────────────
export async function listRentalPlans(orgId: string): Promise<RentalPlanRow[]> {
  const { data, error } = await supabase.from("rental_plans").select("*").eq("org_id", orgId).order("name")
  if (error) throw error
  return data ?? []
}
export async function createRentalPlan(row: TablesInsert<"rental_plans">) {
  const { data, error } = await supabase.from("rental_plans").insert(row).select().single()
  if (error) throw error
  return data
}
export async function updateRentalPlan(id: string, patch: TablesUpdate<"rental_plans">) {
  const { data, error } = await supabase.from("rental_plans").update(patch).eq("id", id).select().single()
  if (error) throw error
  return data
}
export async function deleteRentalPlan(id: string) {
  const { error } = await supabase.from("rental_plans").delete().eq("id", id)
  if (error) throw error
}

// ── AMC plan covered spares (Fix 2: hard-gate uncovered spares on AMC
// visits) ───────────────────────────────────────────────────────────────
function fromCoveredSpares() {
  return supabase.from("amc_plan_covered_spares")
}

export async function listAmcPlanCoveredSpareIds(planId: string): Promise<string[]> {
  const { data, error } = await fromCoveredSpares().select("spare_id").eq("plan_id", planId)
  if (error) throw error
  return (data ?? []).map((r) => r.spare_id)
}

export async function setAmcPlanCoveredSpares(planId: string, spareIds: string[]) {
  const { error: delErr } = await fromCoveredSpares().delete().eq("plan_id", planId)
  if (delErr) throw delErr
  if (spareIds.length === 0) return
  const rows = spareIds.map((spare_id) => ({ plan_id: planId, spare_id }))
  const { error: insErr } = await fromCoveredSpares().insert(rows)
  if (insErr) throw insErr
}

// ── Incentive rules ──────────────────────────────────────────────────────
// v2.2: no hardcoded incentive %/₹ anywhere — every rate is admin-set here.
export async function listIncentiveRules(orgId: string) {
  const { data, error } = await supabase.from("incentive_rules").select("*").eq("org_id", orgId).order("type")
  if (error) throw error
  return data
}
export async function createIncentiveRule(row: TablesInsert<"incentive_rules">) {
  const { data, error } = await supabase.from("incentive_rules").insert(row).select().single()
  if (error) throw error
  return data
}
export async function updateIncentiveRule(id: string, patch: TablesUpdate<"incentive_rules">) {
  const { data, error } = await supabase.from("incentive_rules").update(patch).eq("id", id).select().single()
  if (error) throw error
  return data
}
export async function deleteIncentiveRule(id: string) {
  const { error } = await supabase.from("incentive_rules").delete().eq("id", id)
  if (error) throw error
}

// ── Role base salaries (Salary/Incentive Phase 1, Part A) ───────────────
// Master-only (RLS). Non-technician staff only — technician_tiers stays the
// sole source of technician base pay.
export async function listRoleBaseSalaries(orgId: string) {
  const { data, error } = await supabase.from("role_base_salaries").select("*").eq("org_id", orgId).order("label")
  if (error) throw error
  return data
}
export async function createRoleBaseSalary(row: TablesInsert<"role_base_salaries">) {
  const { data, error } = await supabase.from("role_base_salaries").insert(row).select().single()
  if (error) throw error
  return data
}
export async function updateRoleBaseSalary(id: string, patch: TablesUpdate<"role_base_salaries">) {
  const { data, error } = await supabase.from("role_base_salaries").update(patch).eq("id", id).select().single()
  if (error) throw error
  return data
}
export async function deleteRoleBaseSalary(id: string) {
  const { error } = await supabase.from("role_base_salaries").delete().eq("id", id)
  if (error) throw error
}

// ── Installation incentive rates (Salary/Incentive Phase 3, Part E) ─────
// Per-unit payout, additive to the flat-threshold 'installation' rule above.
// Master-only (RLS); every amount is admin-set, nothing seeded.
export async function listInstallationRates(orgId: string) {
  const { data, error } = await supabase.from("installation_incentive_rates").select("*").eq("org_id", orgId).order("created_at")
  if (error) throw error
  return data
}
export async function createInstallationRate(row: TablesInsert<"installation_incentive_rates">) {
  const { data, error } = await supabase.from("installation_incentive_rates").insert(row).select().single()
  if (error) throw error
  return data
}
export async function updateInstallationRate(id: string, patch: TablesUpdate<"installation_incentive_rates">) {
  const { data, error } = await supabase.from("installation_incentive_rates").update(patch).eq("id", id).select().single()
  if (error) throw error
  return data
}
export async function deleteInstallationRate(id: string) {
  const { error } = await supabase.from("installation_incentive_rates").delete().eq("id", id)
  if (error) throw error
}

// ── Complaint types (Meeting spec E1) ───────────────────────────────────
// Product-category-tagged, admin-editable — feeds the filtered auto-suggest
// on the customer booking screen and the admin new-complaint screen.
export async function listComplaintTypes(orgId: string) {
  const { data, error } = await supabase.from("complaint_types").select("*").eq("org_id", orgId).order("label")
  if (error) throw error
  return data
}
export async function createComplaintType(row: TablesInsert<"complaint_types">) {
  const { data, error } = await supabase.from("complaint_types").insert(row).select().single()
  if (error) throw error
  return data
}
/** Quick-add from New Complaint (master + operation_admin) — RPC dedupes by label, see 20261226100000_quick_add_complaint_type.sql. */
export async function quickAddComplaintType(label: string, category: Enums<"brand_category">) {
  const { data, error } = await supabase.rpc("quick_add_complaint_type", { p_label: label, p_category: category })
  if (error) throw error
  return data
}
export async function updateComplaintType(id: string, patch: TablesUpdate<"complaint_types">) {
  const { data, error } = await supabase.from("complaint_types").update(patch).eq("id", id).select().single()
  if (error) throw error
  return data
}
export async function deleteComplaintType(id: string) {
  const { error } = await supabase.from("complaint_types").delete().eq("id", id)
  if (error) throw error
}

// ── Settings (one row per org) ───────────────────────────────────────────
export async function getSettings(orgId: string) {
  const { data, error } = await supabase.from("settings").select("*").eq("org_id", orgId).maybeSingle()
  if (error) throw error
  return data
}
export async function updateSettings(orgId: string, patch: TablesUpdate<"settings">) {
  const { data, error } = await supabase.from("settings").update(patch).eq("org_id", orgId).select().single()
  if (error) throw error
  return data
}

export type BrandRow = Tables<"brands">
export type ProductCategoryRow = Tables<"product_categories">
export type ModelRow = Tables<"models">
export type ProductRow = Tables<"products">
export type SpareRow = Tables<"spares">
export type GiftRow = Tables<"gifts">
export type GiftExclusionProductRow = Tables<"gift_exclusion_products"> & { products: Pick<Tables<"products">, "id" | "name"> | null }
export type WaterQualityReferenceRow = Tables<"water_quality_reference">
export type WaterQualityDistrictAliasRow = Tables<"water_quality_district_aliases">
export type ProductTdsRecommendationRow = Tables<"product_tds_recommendations"> & { products: Pick<Tables<"products">, "id" | "name"> | null }
export type AmcPlanRow = Tables<"amc_plans">
export type RentalPlanRow = Tables<"rental_plans">
export type IncentiveRuleRow = Tables<"incentive_rules">
/** incentive_rules.is_active was added in 20261007100000; src/types/database.ts has not been
 * regenerated for it yet, so the column is typed here instead. */
export type IncentiveRuleWithActive = IncentiveRuleRow & { is_active: boolean }
export type RoleBaseSalaryRow = Tables<"role_base_salaries">
export type InstallationRateRow = Tables<"installation_incentive_rates">
export type ComplaintTypeRow = Tables<"complaint_types">
export type ProductSpareRow = Tables<"product_spares"> & { spares: Pick<Tables<"spares">, "id" | "name" | "sku" | "is_active"> | null }
export type ComplaintTypeSpareRow = Tables<"complaint_type_spares"> & { spares: Pick<Tables<"spares">, "id" | "name" | "sku" | "is_active"> | null }
// Monthly Expenses spec's own_bike_allowance_base and FEATURE_TECHNICIAN_LEAVE_REQUEST.md's
// leave_notice_days (20261106100000) both post-date the last real codegen, widened locally the
// same way as other recently-added columns in this file.
export type SettingsRow = Tables<"settings"> & { own_bike_allowance_base: number; leave_notice_days: number }
export type SopStepTemplateRow = Tables<"sop_step_templates"> & { products: Pick<Tables<"products">, "name"> | null }
export type AppointmentSlotRow = Tables<"appointment_slots">

// ── Lead sources (2026-10-05) ────────────────────────────────────────────
// Admin-editable list behind leads.source / customers.source (text keys).
// is_system rows are the six built-ins the code keys off — never deleted.
export async function listLeadSources(orgId: string) {
  const { data, error } = await supabase.from("lead_sources").select("*").eq("org_id", orgId).order("created_at")
  if (error) throw error
  return data
}
export type LeadOptionList = "source" | "kind" | "product_type"
/** Quick-add from the lead forms (master + sales_admin). Returns the option's key — existing one when the label/key already exists. See 20261226120000_quick_add_lead_option.sql. */
export async function quickAddLeadOption(list: LeadOptionList, label: string) {
  const { data, error } = await supabase.rpc("quick_add_lead_option", { p_list: list, p_label: label })
  if (error) throw error
  return data
}
export async function createLeadSource(row: TablesInsert<"lead_sources">) {
  const { data, error } = await supabase.from("lead_sources").insert(row).select().single()
  if (error) throw error
  return data
}
export async function updateLeadSource(id: string, patch: TablesUpdate<"lead_sources">) {
  const { data, error } = await supabase.from("lead_sources").update({ ...patch, updated_at: new Date().toISOString() }).eq("id", id).select().single()
  if (error) throw error
  return data
}
export async function deleteLeadSource(id: string) {
  const { error } = await supabase.from("lead_sources").delete().eq("id", id).eq("is_system", false)
  if (error) throw error
}
/** True when any lead or customer still carries this source key. */
export async function leadSourceInUse(orgId: string, key: string) {
  const [leads, customers] = await Promise.all([
    supabase.from("leads").select("id", { count: "exact", head: true }).eq("org_id", orgId).eq("source", key),
    supabase.from("customers").select("id", { count: "exact", head: true }).eq("org_id", orgId).eq("source", key),
  ])
  if (leads.error) throw leads.error
  if (customers.error) throw customers.error
  return (leads.count ?? 0) + (customers.count ?? 0) > 0
}
export type LeadSourceRow = Tables<"lead_sources">

// ── Post-service call outcomes (batch-17 item 13) ────────────────────────────
// Master-editable list of results for the post-service follow-up call. Built-in rows can be turned off but not
// deleted; a row that already has calls logged against it cannot be deleted either (database FK) — deactivate it.
export type PostServiceOutcomeRow = Tables<"post_service_outcomes">
export async function listPostServiceOutcomes(orgId: string) {
  const { data, error } = await supabase.from("post_service_outcomes").select("*").eq("org_id", orgId).order("sort_order")
  if (error) throw error
  return data
}
export async function createPostServiceOutcome(row: TablesInsert<"post_service_outcomes">) {
  const { data, error } = await supabase.from("post_service_outcomes").insert(row).select().single()
  if (error) throw error
  return data
}
export async function updatePostServiceOutcome(id: string, patch: TablesUpdate<"post_service_outcomes">) {
  const { data, error } = await supabase.from("post_service_outcomes").update({ ...patch, updated_at: new Date().toISOString() }).eq("id", id).select().single()
  if (error) throw error
  return data
}
export async function deletePostServiceOutcome(id: string) {
  const { error } = await supabase.from("post_service_outcomes").delete().eq("id", id).eq("is_system", false)
  if (error) throw error
}
/** True when any logged call used this outcome. */
export async function postServiceOutcomeInUse(id: string) {
  const { count, error } = await supabase.from("post_service_calls").select("id", { count: "exact", head: true }).eq("outcome_id", id)
  if (error) throw error
  return (count ?? 0) > 0
}

// ── Lead kinds + lead product types (batch 17) ────────────────────────────
// Admin-editable lists behind leads.kind_key / leads.product_type_key (text keys).
// is_system rows are the built-ins the code keys off — never deleted; custom rows
// can be deleted only while no lead carries the key (also enforced by a DB trigger).
export type LeadKindRow = Tables<"lead_kinds">
export type LeadProductTypeRow = Tables<"lead_product_types">

export async function listLeadKinds(orgId: string) {
  const { data, error } = await supabase.from("lead_kinds").select("*").eq("org_id", orgId).order("created_at")
  if (error) throw error
  return data
}
export async function createLeadKind(row: TablesInsert<"lead_kinds">) {
  const { data, error } = await supabase.from("lead_kinds").insert(row).select().single()
  if (error) throw error
  return data
}
export async function updateLeadKind(id: string, patch: TablesUpdate<"lead_kinds">) {
  const { data, error } = await supabase.from("lead_kinds").update({ ...patch, updated_at: new Date().toISOString() }).eq("id", id).select().single()
  if (error) throw error
  return data
}
export async function deleteLeadKind(id: string) {
  const { error } = await supabase.from("lead_kinds").delete().eq("id", id).eq("is_system", false)
  if (error) throw error
}
/** True when any lead still carries this kind key. */
export async function leadKindInUse(orgId: string, key: string) {
  const { count, error } = await supabase.from("leads").select("id", { count: "exact", head: true }).eq("org_id", orgId).eq("kind_key", key)
  if (error) throw error
  return (count ?? 0) > 0
}

export async function listLeadProductTypes(orgId: string) {
  const { data, error } = await supabase.from("lead_product_types").select("*").eq("org_id", orgId).order("created_at")
  if (error) throw error
  return data
}
export async function createLeadProductType(row: TablesInsert<"lead_product_types">) {
  const { data, error } = await supabase.from("lead_product_types").insert(row).select().single()
  if (error) throw error
  return data
}
export async function updateLeadProductType(id: string, patch: TablesUpdate<"lead_product_types">) {
  const { data, error } = await supabase.from("lead_product_types").update({ ...patch, updated_at: new Date().toISOString() }).eq("id", id).select().single()
  if (error) throw error
  return data
}
export async function deleteLeadProductType(id: string) {
  const { error } = await supabase.from("lead_product_types").delete().eq("id", id).eq("is_system", false)
  if (error) throw error
}
/** True when any lead still carries this product type key. */
export async function leadProductTypeInUse(orgId: string, key: string) {
  const { count, error } = await supabase.from("leads").select("id", { count: "exact", head: true }).eq("org_id", orgId).eq("product_type_key", key)
  if (error) throw error
  return (count ?? 0) > 0
}
