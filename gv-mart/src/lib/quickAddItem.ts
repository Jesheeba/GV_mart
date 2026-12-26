import type { Enums } from "@/types/database"
import { normalizeLabel } from "@/lib/quickAdd"

/** Quick-add of a product / spare from any office picker (product-one-name): pure rules, kept apart so they can be unit-tested. */

type ProductLine = Enums<"brand_category">

// Checked in this order: an "RO with inverter pump" is still water, an "inverter AC" is an AC, an "inverter battery" a battery.
const LINE_WORDS: [ProductLine, RegExp][] = [
  ["ro", /\b(ro|rop|water|purifier|softener|softner)\b/i],
  ["ac", /\b(ac|a\/c|air ?conditioner)\b/i],
  ["battery", /\bbatter(y|ies)\b/i],
  ["inverter", /\b(inverter|ups)\b/i],
]

/**
 * products.category ("product line") is no longer asked (owner, 2026-12-26) but AMC, technician skill matching and
 * reports read it. Taken from the words in the name / product category, else from a known brand in the name, else water.
 */
export function productLineFor(name: string, categoryName: string | undefined, brands: { name: string; category: ProductLine }[]): ProductLine {
  const text = `${name} ${categoryName ?? ""}`
  const byWord = LINE_WORDS.find(([, words]) => words.test(text))
  if (byWord) return byWord[0]
  const spaced = (s: string) => ` ${s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `
  return brands.find((b) => spaced(b.name).trim() && spaced(name).includes(spaced(b.name)))?.category ?? "ro"
}

export type QuickItemType = "product" | "spare"

/** Office staff may add items; adding opening stock with it (New Sale, Rent out) is the owner's. Same rule as the quick_add_item RPC. */
export function canQuickAddItem(role: string | null | undefined, withStock: boolean): boolean {
  return role === "master" || (!withStock && (role === "sales_admin" || role === "operation_admin"))
}

/** Same name (case/space-insensitive), active or switched off: adding it again would duplicate it. */
export function findItemClash<T extends { name: string }>(items: T[], name: string): T | undefined {
  const key = normalizeLabel(name).toLowerCase()
  return items.find((i) => normalizeLabel(i.name).toLowerCase() === key)
}

/** Form values → quick_add_item arguments. Blank optional fields are left out so the server's defaults apply. */
export function quickAddItemArgs(itemType: QuickItemType, v: Record<string, string>) {
  const text = (key: string) => (v[key] ?? "").trim() || undefined
  const num = (key: string) => (text(key) === undefined ? undefined : Number(v[key]))
  return {
    p_item_type: itemType,
    p_name: normalizeLabel(v.name ?? ""),
    p_price: Number(v.price),
    p_hsn_code: text("hsn_code"),
    p_opening_stock: num("opening_stock"),
    ...(itemType === "product"
      ? {
          p_category: text("category") as Enums<"brand_category"> | undefined,
          p_product_category_id: text("product_category_id"),
          p_warranty_months: num("warranty_months"),
        }
      : {}),
  }
}

/** Cart qty for the new item: what was typed in the qty box, never above the opening stock just added. */
export function quickCreateLineQty(qtyBox: string, openingStock: number): number {
  const want = Math.max(1, Math.floor(Number(qtyBox) || 1))
  return Math.min(want, openingStock)
}
