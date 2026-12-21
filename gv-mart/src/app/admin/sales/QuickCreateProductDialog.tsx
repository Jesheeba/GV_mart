import { useRef } from "react"
import { useTranslation } from "react-i18next"
import type { CrudFieldDef } from "@/components/shared/EntityCrudTable"
import { brandsHooks, modelsHooks, productCategoriesHooks, productsHooks } from "@/hooks/useMasters"
import type { BrandRow, ModelRow, ProductRow } from "@/services/masters"
import type { Enums } from "@/types/database"
import { QuickCreateItemDialog } from "./QuickCreateItemDialog"
import { PRODUCT_LINES, findProductClash, quickProductInsert } from "./quickCreate"

export type QuickCreatedProduct = { product: ProductRow; brandName: string; modelName: string; openingStock: number }

/** New Sale → Items → Product: "+ Create product" for something not in Masters yet (see QuickCreateItemDialog). */
export function QuickCreateProductDialog({
  open,
  orgId,
  initialName,
  initialQty,
  onOpenChange,
  onCreated,
}: {
  open: boolean
  orgId: string
  initialName: string
  initialQty: string
  onOpenChange: (open: boolean) => void
  onCreated: (created: QuickCreatedProduct) => void
}) {
  const { t } = useTranslation()
  const { data: brands } = brandsHooks.useList(orgId)
  const { data: models } = modelsHooks.useList(orgId)
  const { data: products } = productsHooks.useList(orgId)
  const { data: productCategories } = productCategoriesHooks.useList(orgId)
  const createProduct = productsHooks.useCreate()
  const createBrand = brandsHooks.useCreate()
  const createModel = modelsHooks.useCreate()

  // A brand/model made in this dialog may not be in the refetched list yet when Save runs.
  const createdLabels = useRef<Record<string, string>>({})

  const fields: CrudFieldDef[] = [
    { key: "name", label: t("masters.products.name"), type: "text", required: true },
    {
      key: "brand_id",
      label: t("masters.products.brand"),
      type: "creatable",
      required: true,
      options: (brands ?? []).map((b) => ({ value: b.id, label: b.name })),
      placeholder: t("masters.products.brandPlaceholder"),
      onCreateOption: async (query, values) => {
        const created = (await createBrand.mutateAsync({
          org_id: orgId,
          name: query,
          category: (values.category as Enums<"brand_category">) || PRODUCT_LINES[0],
        })) as BrandRow
        createdLabels.current[created.id] = created.name
        return { value: created.id, label: created.name }
      },
    },
    {
      key: "model_id",
      label: t("masters.products.model"),
      type: "creatable",
      required: true,
      options: (values) => (models ?? []).filter((m) => m.brand_id === values.brand_id).map((m) => ({ value: m.id, label: m.name })),
      placeholder: t("masters.products.modelPlaceholder"),
      createDisabled: (values) => (values.brand_id ? null : t("masters.products.selectBrandFirst")),
      onCreateOption: async (query, values) => {
        const created = (await createModel.mutateAsync({ org_id: orgId, brand_id: values.brand_id, name: query, type: null })) as ModelRow
        createdLabels.current[created.id] = created.name
        return { value: created.id, label: created.name }
      },
    },
    {
      key: "category",
      label: t("masters.products.category"),
      type: "select",
      options: PRODUCT_LINES.map((c) => ({ value: c, label: t(`masters.categories.${c}`) })),
    },
    {
      key: "product_category_id",
      label: t("masters.products.productCategory"),
      type: "select",
      options: [{ value: "", label: t("common.notSet") }, ...(productCategories ?? []).filter((c) => c.is_active).map((c) => ({ value: c.id, label: c.name }))],
    },
    { key: "price", label: t("masters.products.price"), type: "number", step: "0.01", required: true, min: 1 },
    { key: "hsn_code", label: t("masters.products.hsn"), type: "text", pattern: "\\d{4,8}", patternMessage: t("masters.errors.hsnInvalid") },
    { key: "warranty_months", label: t("masters.products.warrantyMonths"), type: "number", pattern: "\\d+", patternMessage: t("sales.items.quickCreate.wholeNumber"), placeholder: "12" },
  ]

  const label = (id: string, list: { id: string; name: string }[] | undefined) => list?.find((r) => r.id === id)?.name ?? createdLabels.current[id] ?? "—"

  return (
    <QuickCreateItemDialog<ProductRow>
      open={open}
      orgId={orgId}
      itemType="product"
      title={t("sales.items.quickCreate.title")}
      fields={fields}
      initialName={initialName}
      initialQty={initialQty}
      findClash={(v) => {
        const clash = findProductClash(products ?? [], v.name, v.brand_id, v.model_id)
        return clash ? t(clash.is_active ? "sales.items.quickCreate.exists" : "sales.items.quickCreate.switchedOff", { name: clash.name }) : null
      }}
      create={(v) => createProduct.mutateAsync(quickProductInsert(orgId, v))}
      onOpenChange={onOpenChange}
      onCreated={(product, openingStock) =>
        onCreated({ product, brandName: label(product.brand_id, brands), modelName: label(product.model_id, models), openingStock })
      }
    />
  )
}
