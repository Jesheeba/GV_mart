import type { Enums, TablesInsert } from "@/types/database"

/** New Sale quick-create product / spare (2026-12-21): pure rules, kept out of the dialogs so they can be unit-tested. */

export const PRODUCT_LINES = ["ro", "ac", "inverter", "battery"] as const satisfies readonly Enums<"brand_category">[]

type ProductLike = { id: string; name: string; brand_id: string; model_id: string; is_active: boolean }

const norm = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase()

/** Same name + brand + model already in Masters (active or switched off) — creating it again would duplicate it. */
export function findProductClash<T extends ProductLike>(products: T[], name: string, brandId: string, modelId: string): T | undefined {
  const n = norm(name)
  return products.find((p) => norm(p.name) === n && p.brand_id === brandId && p.model_id === modelId)
}

/** Same name (case/space-insensitive) already in Masters → Spares, active or switched off. Spares have no brand/model. */
export function findSpareClash<T extends { name: string }>(spares: T[], name: string): T | undefined {
  const n = norm(name)
  return spares.find((s) => norm(s.name) === n)
}

/** Picker shows "+ Create product" only for typed text that isn't already an active product's exact name. */
export function canOfferCreate(products: { name: string; is_active: boolean }[], typed: string): boolean {
  const n = norm(typed)
  return n.length > 0 && !products.some((p) => p.is_active && norm(p.name) === n)
}

/** Form values → products insert, same mapping as Masters → Products (blank optional fields saved as null). */
export function quickProductInsert(orgId: string, v: Record<string, string>): TablesInsert<"products"> {
  return {
    org_id: orgId,
    name: v.name.trim().replace(/\s+/g, " "),
    brand_id: v.brand_id,
    model_id: v.model_id,
    category: v.category as Enums<"brand_category">,
    product_category_id: v.product_category_id || null,
    price: Number(v.price),
    hsn_code: (v.hsn_code ?? "").trim() || null,
    warranty_months: (v.warranty_months ?? "").trim() === "" ? 12 : Number(v.warranty_months),
  }
}

/** Spare form values → spares insert, same mapping as Masters → Spares (blank HSN saved as null). */
export function quickSpareInsert(orgId: string, v: Record<string, string>): TablesInsert<"spares"> {
  return { org_id: orgId, name: v.name.trim().replace(/\s+/g, " "), price: Number(v.price), hsn_code: (v.hsn_code ?? "").trim() || null }
}

/** Cart qty for the new item: what was typed in the qty box, never above the opening stock just added. */
export function quickCreateLineQty(qtyBox: string, openingStock: number): number {
  const want = Math.max(1, Math.floor(Number(qtyBox) || 1))
  return Math.min(want, openingStock)
}
