import { useMemo, useState } from "react"
import { useTranslation } from "react-i18next"
import { useNavigate } from "react-router-dom"
import { Receipt, Search, TriangleAlert } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { useInventoryList } from "@/hooks/useInventory"
import { productCategoriesHooks } from "@/hooks/useMasters"
import { useLinkedItemKeys } from "@/hooks/useSuppliers"
import { useProfile } from "@/hooks/useProfile"
import type { ItemType } from "@/services/inventory"
import { InventoryTable } from "./InventoryTable"

export function InventoryPage() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const { data: profile } = useProfile()
  const orgId = profile?.org_id

  const [itemType, setItemType] = useState<ItemType>("product")
  const [search, setSearch] = useState("")
  // product-categories Phase 3: "" = all, "none" = Not set, else a product_categories.id. Products tab only.
  const [categoryFilter, setCategoryFilter] = useState("")
  const { data: productCategories } = productCategoriesHooks.useList(itemType === "product" ? orgId : undefined)

  // Fetched again here (queryKey-deduped against InventoryTable's own fetch,
  // same pattern OwnerDashboard.tsx uses for its "low stock" stat) purely to
  // compute the header counts across BOTH segments, since the design's
  // subtitle (line 1166) counts the whole catalog, not just the active tab.
  const { data: products } = useInventoryList(orgId, "product")
  const { data: spares } = useInventoryList(orgId, "spare")
  const { data: gifts } = useInventoryList(orgId, "gift")
  // Needed to tell "will actually auto-reorder" apart from "below min but no
  // supplier linked, so _auto_draft_purchase_order silently no-ops" — see
  // stats.autoPo/needsSupplier below.
  const { data: linkedItems } = useLinkedItemKeys(orgId)
  const linkedKeys = useMemo(
    () => new Set((linkedItems ?? []).map((l) => `${l.item_type}:${l.item_id}`)),
    [linkedItems]
  )

  // Real counts derived from stock_qty vs min_stock on the fetched rows.
  // The design's subtitle also shows a "₹8.4L stock value" figure — omitted
  // here on purpose: products/spares only carry a sale `price`
  // (types/database.ts), not a per-unit cost, so a ₹ stock-value total would
  // be fabricated rather than real.
  const stats = useMemo(() => {
    const all = [...(products ?? []), ...(spares ?? []), ...(gifts ?? [])]
    const belowMin = all.filter((r) => r.stock_qty > 0 && r.stock_qty <= r.min_stock)
    // "low" (the subtitle's plain low-stock count) stays every below-min
    // item — that's genuinely true regardless of supplier linkage. Only the
    // Auto-PO badge needs the supplier-link split, since that badge
    // specifically claims a reorder is in progress.
    return {
      total: all.length,
      low: belowMin.length,
      out: all.filter((r) => r.stock_qty <= 0).length,
      autoPo: belowMin.filter((r) => linkedKeys.has(`${r.item_type}:${r.item_id}`)).length,
      needsSupplier: belowMin.filter((r) => !linkedKeys.has(`${r.item_type}:${r.item_id}`)).length,
    }
  }, [products, spares, gifts, linkedKeys])

  const statsReady = !!products && !!spares && !!gifts

  return (
    <div className="space-y-4 pt-2">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <div className="mb-1.75 text-xs font-semibold tracking-wide text-text-muted">{t("inventory.eyebrow")}</div>
          <h1 className="mb-1.5 text-[28px] font-extrabold leading-[1.05] tracking-tight text-text">{t("inventory.pageTitle")}</h1>
          <p className="text-sm font-medium text-text-muted">
            {statsReady ? t("inventory.headerStats", stats) : t("inventory.subtitle")}
          </p>
        </div>
        <div className="flex items-center gap-2.5">
          {stats.needsSupplier > 0 ? (
            <Button
              variant="ghost"
              size="sm"
              className="gap-2 bg-warning/10 text-warning hover:bg-warning/15"
              onClick={() => navigate("/admin/suppliers")}
              title={t("inventory.needsSupplierLinkHint")}
            >
              <TriangleAlert className="size-3.5" />
              {t("inventory.needsSupplierLink", { count: stats.needsSupplier })}
            </Button>
          ) : null}
          <Button
            variant="ghost"
            size="sm"
            className="gap-2 bg-accent-soft text-accent hover:bg-accent-soft/80"
            onClick={() => navigate("/admin/purchase")}
          >
            <Receipt className="size-3.5" />
            {t("inventory.autoPo", { count: stats.autoPo })}
          </Button>
        </div>
      </div>

      <Card className="gap-0 py-0">
        <div className="flex flex-wrap items-center justify-between gap-3 px-5.5 py-4">
          <Tabs value={itemType} onValueChange={(v) => setItemType(v as ItemType)}>
            <TabsList>
              <TabsTrigger value="product">{t("masters.tabs.products")}</TabsTrigger>
              <TabsTrigger value="spare">{t("masters.tabs.spares")}</TabsTrigger>
              <TabsTrigger value="gift">{t("masters.tabs.gifts")}</TabsTrigger>
            </TabsList>
          </Tabs>

          <div className="flex flex-wrap items-center gap-2">
          {itemType === "product" ? (
            <select
              aria-label={t("masters.products.productCategoryFilterLabel")}
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
              className="h-9 rounded-full border border-border bg-surface-alt px-3 text-xs font-medium text-text outline-none"
            >
              <option value="">{t("masters.products.productCategoryFilterAll")}</option>
              <option value="none">{t("common.notSet")}</option>
              {(productCategories ?? []).map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          ) : null}
          <div className="flex w-70 items-center gap-2.25 rounded-full border border-border bg-surface-alt px-3.5 py-2">
            <Search className="size-3.75 shrink-0 text-text-muted" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={
                itemType === "product"
                  ? t("inventory.searchProducts")
                  : itemType === "spare"
                    ? t("inventory.searchSpares")
                    : t("inventory.searchGifts")
              }
              className="w-full bg-transparent text-xs font-medium text-text outline-none placeholder:text-text-muted"
            />
          </div>
          </div>
        </div>

        <InventoryTable itemType={itemType} search={search} categoryFilter={itemType === "product" ? categoryFilter : ""} />
      </Card>
    </div>
  )
}
