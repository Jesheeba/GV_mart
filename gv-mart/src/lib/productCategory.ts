// Product categories (build-docs/features/product-categories.md). Same rules as the DB
// (20270115100000): trimmed, not blank, at most 60 chars, unique per org ignoring case.
// Checked here first so the user gets a clear message instead of a constraint error.
export const PRODUCT_CATEGORY_NAME_MAX = 60

export type ProductCategoryNameCheck =
  | { ok: true; name: string }
  | { ok: false; error: "blank" | "tooLong" }
  | { ok: false; error: "duplicate"; existingId: string }

export function checkProductCategoryName(
  raw: string,
  existing: readonly { id: string; name: string }[],
  selfId?: string
): ProductCategoryNameCheck {
  const name = raw.trim()
  if (!name) return { ok: false, error: "blank" }
  if (name.length > PRODUCT_CATEGORY_NAME_MAX) return { ok: false, error: "tooLong" }
  const clash = existing.find((c) => c.id !== selfId && c.name.toLowerCase() === name.toLowerCase())
  if (clash) return { ok: false, error: "duplicate", existingId: clash.id }
  return { ok: true, name }
}

/** Category filter shared by Masters → Products and Inventory: "" = all, "none" = Not set, else that category id. */
export function matchesCategoryFilter(categoryId: string | null | undefined, filter: string): boolean {
  if (!filter) return true
  if (filter === "none") return !categoryId
  return categoryId === filter
}
