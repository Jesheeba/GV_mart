import { useMemo, useState } from "react"
import { useTranslation } from "react-i18next"
import { ClipboardList, Image as ImageIcon, Link2, Settings2, Sparkles, Timer, ToggleLeft, Wrench } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { EntityCrudTable, type CrudFieldDef } from "@/components/shared/EntityCrudTable"
import { brandsHooks, modelsHooks, productCategoriesHooks, productsHooks } from "@/hooks/useMasters"
import { checkProductCategoryName } from "@/lib/productCategory"
import { ManageBrandsModelsPanel } from "./ManageBrandsModelsPanel"
import { useProductsWithoutLifecycleConfig } from "@/hooks/useProductLifecycle"
import { useProfile } from "@/hooks/useProfile"
import { productHasReferences, type BrandRow, type ModelRow } from "@/services/masters"
import type { Enums, Json } from "@/types/database"
import { ProductAttributesPanel } from "./ProductAttributesPanel"
import { ProductComplaintsPanel } from "./ProductComplaintsPanel"
import { ProductCtaOverridesPanel } from "./ProductCtaOverridesPanel"
import { ProductFeaturesAndRelatedPanel } from "./ProductFeaturesAndRelatedPanel"
import { ProductLifecyclePanel } from "./ProductLifecyclePanel"
import { ProductMediaPanel } from "./ProductMediaPanel"
import { ProductSparesPanel } from "./ProductSparesPanel"

const CATEGORIES = ["ro", "ac", "inverter", "battery"] as const satisfies readonly Enums<"brand_category">[]

type ProductWithRefs = {
  id: string
  org_id: string
  brand_id: string
  model_id: string
  name: string
  category: Enums<"brand_category">
  price: number
  cost_price: number | null
  hsn_code: string | null
  item_code: string | null
  description: string | null
  warranty_months: number
  // GV.md 1.1 — same admin-set standard time as spares (SparesTab.tsx).
  standard_time_minutes: number | null
  // Batch-2 item 3 - per-unit technician incentive for installing this product (never billed). Master-only via RLS.
  installation_charge: number | null
  // Task 6 (2026-07-30) — enable/disable, see
  // 20260730170000_product_spare_mapping_and_active_flags.sql.
  is_active: boolean
  // Product Enquiry rebuild (2026-08-04) — see
  // 20260804090000_product_media_and_attributes.sql.
  custom_attributes: Json
  feature_bullets: string[]
  created_at: string
  updated_at: string
  brands: { name: string } | null
  models: { name: string } | null
  // product-categories (20270115100000): Domestic RO, Softener, ... — separate from `category` (Product line).
  product_category_id: string | null
  product_categories: { name: string } | null
}

type StatusFilter = "all" | "active" | "inactive"
// "" = all, "none" = Not set, otherwise a product_categories.id.
type CategoryFilter = string

// Product Lifecycle & Automated Service Reminder System, Drop 3 — cheap,
// read-only "products without a lifecycle configured" filter.
type LifecycleFilter = "all" | "noLifecycle"

export function ProductsTab() {
  const { t } = useTranslation()
  const { data: profile } = useProfile()
  const orgId = profile?.org_id

  const { data: brands } = brandsHooks.useList(orgId)
  const { data: models } = modelsHooks.useList(orgId)
  const { data: rows, isLoading, isError, refetch } = productsHooks.useList(orgId)
  const createMut = productsHooks.useCreate()
  const updateMut = productsHooks.useUpdate()
  const deleteMut = productsHooks.useDelete()
  const createBrandMut = brandsHooks.useCreate()
  const createModelMut = modelsHooks.useCreate()
  const { data: productCategories } = productCategoriesHooks.useList(orgId)
  const createCategoryMut = productCategoriesHooks.useCreate()
  const isMaster = profile?.role === "master"

  const [search, setSearch] = useState("")
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all")
  const [lifecycleFilter, setLifecycleFilter] = useState<LifecycleFilter>("all")
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>("")
  const { data: productsWithoutLifecycle } = useProductsWithoutLifecycleConfig()
  const noLifecycleIds = useMemo(
    () => new Set((productsWithoutLifecycle ?? []).map((p) => p.product_id)),
    [productsWithoutLifecycle]
  )
  const filteredRows = useMemo(() => {
    const term = search.trim().toLowerCase()
    return ((rows ?? []) as ProductWithRefs[]).filter((r) => {
      if (statusFilter === "active" && !r.is_active) return false
      if (statusFilter === "inactive" && r.is_active) return false
      if (lifecycleFilter === "noLifecycle" && !noLifecycleIds.has(r.id)) return false
      if (categoryFilter === "none" && r.product_category_id) return false
      if (categoryFilter && categoryFilter !== "none" && r.product_category_id !== categoryFilter) return false
      if (term && !r.name.toLowerCase().includes(term) && !(r.item_code ?? "").toLowerCase().includes(term)) return false
      return true
    })
  }, [rows, search, statusFilter, lifecycleFilter, categoryFilter, noLifecycleIds])

  // Admin-side product↔complaints connector (see ProductComplaintsPanel.tsx)
  // — opened per-row via the ClipboardList action column below.
  const [complaintsProductId, setComplaintsProductId] = useState<string | null>(null)
  const complaintsProduct = (rows ?? []).find((r) => r.id === complaintsProductId) as ProductWithRefs | undefined

  // Task 6 — product↔spares connector (see ProductSparesPanel.tsx), same
  // per-row-action pattern as complaints above.
  const [sparesProductId, setSparesProductId] = useState<string | null>(null)
  const sparesProduct = (rows ?? []).find((r) => r.id === sparesProductId) as ProductWithRefs | undefined

  // Product Lifecycle & Automated Service Reminder System, W1 — product↔
  // lifecycle/spare-schedule connector (see ProductLifecyclePanel.tsx), same
  // per-row-action pattern as spares/complaints above.
  const [lifecycleProductId, setLifecycleProductId] = useState<string | null>(null)
  const lifecycleProduct = (rows ?? []).find((r) => r.id === lifecycleProductId) as ProductWithRefs | undefined

  // Product Enquiry rebuild (2026-08-04) — 4 more per-row connectors, same
  // per-row-action pattern as complaints/spares above.
  const [mediaProductId, setMediaProductId] = useState<string | null>(null)
  const mediaProduct = (rows ?? []).find((r) => r.id === mediaProductId) as ProductWithRefs | undefined

  const [attributesProductId, setAttributesProductId] = useState<string | null>(null)
  const attributesProduct = (rows ?? []).find((r) => r.id === attributesProductId) as ProductWithRefs | undefined

  const [featuresProductId, setFeaturesProductId] = useState<string | null>(null)
  const featuresProduct = (rows ?? []).find((r) => r.id === featuresProductId) as ProductWithRefs | undefined

  const [ctaOverridesProductId, setCtaOverridesProductId] = useState<string | null>(null)
  const ctaOverridesProduct = (rows ?? []).find((r) => r.id === ctaOverridesProductId) as ProductWithRefs | undefined

  const [manageBrandsModelsOpen, setManageBrandsModelsOpen] = useState(false)

  // Switched-off categories are hidden from the picker but kept for a product already using one.
  const categoryOptions = (values: Record<string, string>) =>
    (productCategories ?? [])
      .filter((c) => c.is_active || c.id === values.product_category_id)
      .map((c) => ({ value: c.id, label: c.name }))

  const brandOptions = useMemo(() => (brands ?? []).map((b) => ({ value: b.id, label: b.name })), [brands])
  // Scoped to the brand currently picked in the open form — same "derived
  // from in-progress values" pattern CrudFieldDef.options already supports.
  const modelOptionsForBrand = (values: Record<string, string>) =>
    (models ?? []).filter((m) => m.brand_id === values.brand_id).map((m) => ({ value: m.id, label: m.name }))

  const fields: CrudFieldDef[] = [
    { key: "name", label: t("masters.products.name"), type: "text", required: true },
    {
      key: "brand_id",
      label: t("masters.products.brand"),
      type: "creatable",
      required: true,
      options: brandOptions,
      placeholder: t("masters.products.brandPlaceholder"),
      onCreateOption: async (query, values) => {
        const created = (await createBrandMut.mutateAsync({
          org_id: orgId!,
          name: query,
          category: (values.category as Enums<"brand_category">) || CATEGORIES[0],
        })) as BrandRow
        return { value: created.id, label: created.name }
      },
    },
    {
      key: "model_id",
      label: t("masters.products.model"),
      type: "creatable",
      required: true,
      options: modelOptionsForBrand,
      placeholder: t("masters.products.modelPlaceholder"),
      createDisabled: (values) => (values.brand_id ? null : t("masters.products.selectBrandFirst")),
      onCreateOption: async (query, values) => {
        const created = (await createModelMut.mutateAsync({ org_id: orgId!, brand_id: values.brand_id, name: query, type: null })) as ModelRow
        return { value: created.id, label: created.name }
      },
    },
    {
      key: "product_category_id",
      label: t("masters.products.productCategory"),
      type: "creatable",
      options: categoryOptions,
      placeholder: t(isMaster ? "masters.products.productCategoryPlaceholder" : "masters.products.productCategoryPlaceholderReadOnly"),
      createOptionLabel: (query) => t("masters.products.addNewCategory", { value: query }),
      // Only the master may add categories (RLS) — other roles just pick.
      onCreateOption: isMaster
        ? async (query) => {
            const check = checkProductCategoryName(query, productCategories ?? [])
            if (!check.ok && check.error === "duplicate") {
              const existing = (productCategories ?? []).find((c) => c.id === check.existingId)!
              if (!existing.is_active) throw new Error(t("masters.productCategories.errors.switchedOff", { name: existing.name }))
              return { value: existing.id, label: existing.name }
            }
            if (!check.ok) throw new Error(t(`masters.productCategories.errors.${check.error}`))
            const created = await createCategoryMut.mutateAsync({ org_id: orgId!, name: check.name })
            return { value: created.id, label: created.name }
          }
        : undefined,
    },
    {
      key: "category",
      label: t("masters.products.category"),
      type: "select",
      options: CATEGORIES.map((c) => ({ value: c, label: t(`masters.categories.${c}`) })),
    },
    { key: "price", label: t("masters.products.price"), type: "number", step: "0.01", required: true, min: 0 },
    { key: "cost_price", label: t("masters.products.costPrice"), type: "number", step: "0.01", placeholder: t("masters.costPriceNotSet"), min: 0 },
    { key: "hsn_code", label: t("masters.products.hsn"), type: "text", pattern: "\\d{4,8}", patternMessage: t("masters.errors.hsnInvalid") },
    { key: "item_code", label: t("masters.products.itemCode"), type: "text", pattern: "[A-Za-z0-9_-]+", patternMessage: t("masters.errors.skuInvalid") },
    { key: "warranty_months", label: t("masters.products.warrantyMonths"), type: "number", step: "1", min: 0 },
    { key: "standard_time_minutes", label: t("masters.products.standardTime"), type: "number", step: "1", min: 0 },
    { key: "installation_charge", label: t("masters.products.installationCharge"), type: "number", step: "0.01", min: 0, placeholder: t("masters.products.installationChargeHint") },
    { key: "description", label: t("masters.products.description"), type: "textarea", placeholder: t("masters.products.descriptionPlaceholder") },
  ]

  return (
    <>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t("masters.spares.searchPlaceholder")} className="max-w-xs" />
        <select
          aria-label={t("masters.spares.filterStatusLabel")}
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as StatusFilter)}
          className="h-10 rounded-xl border border-border bg-surface px-3 text-sm text-text outline-none"
        >
          <option value="all">{t("masters.spares.filterAll")}</option>
          <option value="active">{t("masters.spares.filterActive")}</option>
          <option value="inactive">{t("masters.spares.filterInactive")}</option>
        </select>
        <select
          aria-label={t("productLifecycle.noLifecycleFilterLabel")}
          value={lifecycleFilter}
          onChange={(e) => setLifecycleFilter(e.target.value as LifecycleFilter)}
          className="h-10 rounded-xl border border-border bg-surface px-3 text-sm text-text outline-none"
        >
          <option value="all">{t("productLifecycle.noLifecycleFilterAll")}</option>
          <option value="noLifecycle">
            {t("productLifecycle.noLifecycleFilterOnly", { count: noLifecycleIds.size })}
          </option>
        </select>
        <select
          aria-label={t("masters.products.productCategoryFilterLabel")}
          value={categoryFilter}
          onChange={(e) => setCategoryFilter(e.target.value)}
          className="h-10 rounded-xl border border-border bg-surface px-3 text-sm text-text outline-none"
        >
          <option value="">{t("masters.products.productCategoryFilterAll")}</option>
          <option value="none">{t("common.notSet")}</option>
          {(productCategories ?? []).map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
        <Button size="sm" variant="outline" onClick={() => setManageBrandsModelsOpen(true)} className="ml-auto">
          <Settings2 className="size-3.5" />
          {t("masters.manageBrandsModels.open")}
        </Button>
      </div>

      <EntityCrudTable<ProductWithRefs>
        fields={fields}
        rows={filteredRows}
        getId={(r) => r.id}
        loading={isLoading}
        error={isError ? t("masters.loadFailed") : null}
        onRetry={() => refetch()}
        isMutating={createMut.isPending || updateMut.isPending}
        addLabel={t("masters.products.add")}
        emptyMessage={search || statusFilter !== "all" || categoryFilter ? t("masters.spares.noResults") : t("masters.products.empty")}
        toFormValues={(r) => ({
          name: r.name,
          brand_id: r.brand_id,
          model_id: r.model_id,
          product_category_id: r.product_category_id ?? "",
          category: r.category,
          price: String(r.price),
          cost_price: r.cost_price != null ? String(r.cost_price) : "",
          hsn_code: r.hsn_code ?? "",
          item_code: r.item_code ?? "",
          warranty_months: String(r.warranty_months),
          standard_time_minutes: r.standard_time_minutes != null ? String(r.standard_time_minutes) : "",
          installation_charge: r.installation_charge != null ? String(r.installation_charge) : "",
          description: r.description ?? "",
        })}
        columns={[
          { key: "name", header: t("masters.products.name"), render: (r) => <span className="font-medium text-text">{r.name}</span> },
          { key: "brand", header: t("masters.products.brand"), render: (r) => r.brands?.name ?? "—" },
          { key: "model", header: t("masters.products.model"), render: (r) => r.models?.name ?? "—" },
          { key: "productCategory", header: t("masters.products.productCategory"), render: (r) => r.product_categories?.name ?? t("common.notSet") },
          { key: "price", header: t("masters.products.price"), render: (r) => `₹${r.price}` },
          { key: "cost_price", header: t("masters.products.costPrice"), render: (r) => (r.cost_price != null ? `₹${r.cost_price}` : t("masters.costPriceNotSet")) },
          { key: "item_code", header: t("masters.products.itemCode"), render: (r) => r.item_code || "—" },
          { key: "warranty", header: t("masters.products.warrantyMonths"), render: (r) => r.warranty_months },
          {
            key: "standard_time_minutes",
            header: t("masters.products.standardTime"),
            render: (r) => (r.standard_time_minutes != null ? t("masters.spares.standardTimeValue", { minutes: r.standard_time_minutes }) : "—"),
          },
          {
            key: "is_active",
            header: t("masters.products.status"),
            render: (r) => (
              <button
                type="button"
                disabled={updateMut.isPending}
                onClick={() => updateMut.mutate({ id: r.id, patch: { is_active: !r.is_active } })}
                className={`rounded-full px-2 py-0.5 text-xs font-semibold ${
                  r.is_active ? "bg-success/10 text-success" : "bg-danger/10 text-danger"
                }`}
              >
                {r.is_active ? t("masters.active") : t("masters.inactive")}
              </button>
            ),
          },
          {
            key: "spares",
            header: "",
            className: "text-right",
            render: (r) => (
              <Button size="icon-xs" variant="ghost" title={t("masters.productSpares.manage")} onClick={() => setSparesProductId(r.id)}>
                <Wrench className="size-3.5" />
              </Button>
            ),
          },
          {
            key: "lifecycle",
            header: "",
            className: "text-right",
            render: (r) => (
              <span className="inline-flex items-center gap-1">
                {noLifecycleIds.has(r.id) ? (
                  <span
                    className="rounded-full bg-warning/10 px-1.5 py-0.5 text-[10px] font-semibold text-warning"
                    title={t("productLifecycle.noLifecycleBadgeHint")}
                  >
                    {t("productLifecycle.noLifecycleBadge")}
                  </span>
                ) : null}
                <Button size="icon-xs" variant="ghost" title={t("productLifecycle.manage")} onClick={() => setLifecycleProductId(r.id)}>
                  <Timer className="size-3.5" />
                </Button>
              </span>
            ),
          },
          {
            key: "complaints",
            header: "",
            className: "text-right",
            render: (r) => (
              <Button
                size="icon-xs"
                variant="ghost"
                title={t("masters.productComplaints.manage")}
                onClick={() => setComplaintsProductId(r.id)}
              >
                <ClipboardList className="size-3.5" />
              </Button>
            ),
          },
          {
            key: "media",
            header: "",
            className: "text-right",
            render: (r) => (
              <Button size="icon-xs" variant="ghost" title={t("masters.productMedia.manage")} onClick={() => setMediaProductId(r.id)}>
                <ImageIcon className="size-3.5" />
              </Button>
            ),
          },
          {
            key: "attributes",
            header: "",
            className: "text-right",
            render: (r) => (
              <Button size="icon-xs" variant="ghost" title={t("masters.productAttributes.manage")} onClick={() => setAttributesProductId(r.id)}>
                <Sparkles className="size-3.5" />
              </Button>
            ),
          },
          {
            key: "features",
            header: "",
            className: "text-right",
            render: (r) => (
              <Button size="icon-xs" variant="ghost" title={t("masters.productFeatures.manage")} onClick={() => setFeaturesProductId(r.id)}>
                <Link2 className="size-3.5" />
              </Button>
            ),
          },
          {
            key: "ctaOverrides",
            header: "",
            className: "text-right",
            render: (r) => (
              <Button size="icon-xs" variant="ghost" title={t("masters.productCtaOverrides.manage")} onClick={() => setCtaOverridesProductId(r.id)}>
                <ToggleLeft className="size-3.5" />
              </Button>
            ),
          },
        ]}
        onCreate={(v) =>
          createMut.mutateAsync({
            org_id: orgId!,
            name: v.name,
            brand_id: v.brand_id,
            model_id: v.model_id,
            product_category_id: v.product_category_id || null,
            category: v.category as Enums<"brand_category">,
            price: Number(v.price) || 0,
            cost_price: v.cost_price ? Number(v.cost_price) : null,
            hsn_code: v.hsn_code || null,
            item_code: v.item_code || null,
            warranty_months: Number(v.warranty_months) || 12,
            standard_time_minutes: v.standard_time_minutes ? Number(v.standard_time_minutes) : null,
            installation_charge: v.installation_charge ? Number(v.installation_charge) : null,
            description: v.description || null,
          })
        }
        onUpdate={(id, v) =>
          updateMut.mutateAsync({
            id,
            patch: {
              name: v.name,
              brand_id: v.brand_id,
              model_id: v.model_id,
              product_category_id: v.product_category_id || null,
              category: v.category as Enums<"brand_category">,
              price: Number(v.price) || 0,
              cost_price: v.cost_price ? Number(v.cost_price) : null,
              hsn_code: v.hsn_code || null,
              item_code: v.item_code || null,
              warranty_months: Number(v.warranty_months) || 12,
              standard_time_minutes: v.standard_time_minutes ? Number(v.standard_time_minutes) : null,
              installation_charge: v.installation_charge ? Number(v.installation_charge) : null,
              description: v.description || null,
            },
          })
        }
        onDelete={(id) => deleteMut.mutateAsync(id)}
        checkCanDelete={async (id) => !(await productHasReferences(id))}
        cannotDeleteMessage={t("masters.cannotDeleteInUse")}
      />

      {complaintsProduct ? (
        <ProductComplaintsPanel
          key={complaintsProduct.id}
          orgId={orgId}
          productId={complaintsProduct.id}
          productCategory={complaintsProduct.category}
          productName={complaintsProduct.name}
          onClose={() => setComplaintsProductId(null)}
        />
      ) : null}

      {sparesProduct ? (
        <ProductSparesPanel
          key={sparesProduct.id}
          orgId={orgId}
          productId={sparesProduct.id}
          productName={sparesProduct.name}
          onClose={() => setSparesProductId(null)}
        />
      ) : null}

      {lifecycleProduct ? (
        <ProductLifecyclePanel
          key={lifecycleProduct.id}
          orgId={orgId}
          productId={lifecycleProduct.id}
          productName={lifecycleProduct.name}
          onClose={() => setLifecycleProductId(null)}
        />
      ) : null}

      {mediaProduct ? (
        <ProductMediaPanel
          key={mediaProduct.id}
          orgId={orgId}
          productId={mediaProduct.id}
          productName={mediaProduct.name}
          onClose={() => setMediaProductId(null)}
        />
      ) : null}

      {attributesProduct ? (
        <ProductAttributesPanel
          key={attributesProduct.id}
          orgId={orgId}
          productId={attributesProduct.id}
          productName={attributesProduct.name}
          customAttributes={attributesProduct.custom_attributes}
          onClose={() => setAttributesProductId(null)}
        />
      ) : null}

      {featuresProduct ? (
        <ProductFeaturesAndRelatedPanel
          key={featuresProduct.id}
          orgId={orgId}
          productId={featuresProduct.id}
          productName={featuresProduct.name}
          featureBullets={featuresProduct.feature_bullets}
          onClose={() => setFeaturesProductId(null)}
        />
      ) : null}

      {ctaOverridesProduct ? (
        <ProductCtaOverridesPanel
          key={ctaOverridesProduct.id}
          orgId={orgId}
          productId={ctaOverridesProduct.id}
          productName={ctaOverridesProduct.name}
          onClose={() => setCtaOverridesProductId(null)}
        />
      ) : null}

      {manageBrandsModelsOpen ? <ManageBrandsModelsPanel onClose={() => setManageBrandsModelsOpen(false)} /> : null}
    </>
  )
}
