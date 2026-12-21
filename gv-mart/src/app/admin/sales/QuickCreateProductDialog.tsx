import { useEffect, useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { useQueryClient } from "@tanstack/react-query"
import { Loader2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { CreatableSelectField, type CrudFieldDef } from "@/components/shared/EntityCrudTable"
import { brandsHooks, modelsHooks, productCategoriesHooks, productsHooks } from "@/hooks/useMasters"
import { resolveOptions, selectNeedsChoice, validateFields } from "@/lib/crudForm"
import { addOpeningStock } from "@/services/inventory"
import type { BrandRow, ModelRow, ProductRow } from "@/services/masters"
import type { Enums } from "@/types/database"
import { PRODUCT_LINES, findProductClash, quickProductInsert } from "./quickCreateProduct"

export type QuickCreatedProduct = { product: ProductRow; brandName: string; modelName: string; openingStock: number }

/**
 * New Sale → Items → Product: "+ Create product" for something not in Masters yet (master only — products
 * and inventory are master/ops writes under RLS). Saves the product, adds its opening warehouse stock, then
 * hands it back so the sale can add it to the cart. Not atomic: if the stock step fails the product stays
 * saved with 0 stock, and the dialog says so instead of letting Save run again (which would duplicate it).
 */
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
  const qc = useQueryClient()
  const { data: brands } = brandsHooks.useList(orgId)
  const { data: models } = modelsHooks.useList(orgId)
  const { data: products } = productsHooks.useList(orgId)
  const { data: productCategories } = productCategoriesHooks.useList(orgId)
  const createProduct = productsHooks.useCreate()
  const createBrand = brandsHooks.useCreate()
  const createModel = modelsHooks.useCreate()

  // A brand/model made in this dialog may not be in the refetched list yet when Save runs.
  const createdLabels = useRef<Record<string, string>>({})
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<{ key?: string; message: string } | null>(null)
  const [stockFailed, setStockFailed] = useState(false)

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
    { key: "opening_stock", label: t("sales.items.quickCreate.openingStock"), type: "number", required: true, min: 1, pattern: "\\d+", patternMessage: t("sales.items.quickCreate.wholeNumber") },
  ]

  const [values, setValues] = useState<Record<string, string>>({})
  useEffect(() => {
    if (!open) return
    const qty = Math.max(1, Math.floor(Number(initialQty) || 1))
    // Every other field starts blank / "Not set" (no preselected choices).
    setValues({ name: initialName.trim(), opening_stock: String(qty) })
    setError(null)
    setStockFailed(false)
    createdLabels.current = {}
  }, [open, initialName, initialQty])

  const setField = (key: string, value: string) => {
    setValues((v) => ({ ...v, [key]: value, ...(key === "brand_id" && value !== v.brand_id ? { model_id: "" } : {}) }))
    setError(null)
  }

  async function save() {
    const invalid = validateFields(fields, values, t)
    if (invalid) return setError(invalid)
    const clash = findProductClash(products ?? [], values.name, values.brand_id, values.model_id)
    if (clash) return setError({ key: "name", message: t(clash.is_active ? "sales.items.quickCreate.exists" : "sales.items.quickCreate.switchedOff", { name: clash.name }) })

    setSaving(true)
    setError(null)
    let product: ProductRow
    try {
      product = await createProduct.mutateAsync(quickProductInsert(orgId, values))
    } catch (e) {
      setSaving(false)
      const code = (e as { code?: string }).code
      return setError({ message: t(code === "42501" ? "sales.items.quickCreate.notAllowed" : "common.quickAddFailed") })
    }
    const openingStock = Number(values.opening_stock)
    try {
      await addOpeningStock(orgId, "product", product.id, openingStock)
    } catch {
      setSaving(false)
      setStockFailed(true)
      return setError({ message: t("sales.items.quickCreate.stockFailed", { name: product.name }) })
    }
    await qc.invalidateQueries({ queryKey: ["inventory", "list"] })
    setSaving(false)
    const label = (id: string, list: { id: string; name: string }[] | undefined) => list?.find((r) => r.id === id)?.name ?? createdLabels.current[id] ?? "—"
    onCreated({ product, brandName: label(product.brand_id, brands), modelName: label(product.model_id, models), openingStock })
    onOpenChange(false)
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !saving && onOpenChange(next)}>
      <DialogContent className="sm:max-w-2xl">
        <DialogTitle>{t("sales.items.quickCreate.title")}</DialogTitle>
        <DialogDescription>{t("sales.items.quickCreate.hint")}</DialogDescription>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {fields.map((f) => (
            <div key={f.key} className="space-y-1">
              <Label htmlFor={`f-${f.key}`}>
                {f.label}
                {f.required || selectNeedsChoice(f, values) ? <span aria-hidden className="text-danger"> *</span> : null}
              </Label>
              {f.type === "creatable" ? (
                <CreatableSelectField field={f} value={values[f.key] ?? ""} values={values} onChange={(next) => setField(f.key, next)} />
              ) : f.type === "select" ? (
                <select
                  id={`f-${f.key}`}
                  value={values[f.key] ?? ""}
                  onChange={(e) => setField(f.key, e.target.value)}
                  aria-invalid={error?.key === f.key || undefined}
                  className="h-10 w-full rounded-xl border border-border bg-surface px-3 text-sm text-text outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/30 aria-invalid:border-destructive"
                >
                  {selectNeedsChoice(f, values) ? <option value="">{t("common.notSet")}</option> : null}
                  {resolveOptions(f, values).map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
              ) : (
                <Input
                  id={`f-${f.key}`}
                  type={f.type === "number" ? "number" : "text"}
                  inputMode={f.type === "number" ? "numeric" : undefined}
                  min={f.min}
                  step={f.step}
                  value={values[f.key] ?? ""}
                  placeholder={f.placeholder}
                  onChange={(e) => setField(f.key, e.target.value)}
                  aria-invalid={error?.key === f.key || undefined}
                  autoFocus={f.key === "name"}
                />
              )}
            </div>
          ))}
        </div>
        {error ? (
          <p role="alert" className="text-sm text-danger">
            {error.message}
          </p>
        ) : null}
        <div className="flex justify-end gap-2 pt-1">
          <Button type="button" size="sm" variant="ghost" disabled={saving} onClick={() => onOpenChange(false)}>
            {stockFailed ? t("common.close") : t("common.cancel")}
          </Button>
          {stockFailed ? null : (
            <Button type="button" size="sm" disabled={saving} onClick={save}>
              {saving ? <Loader2 className="size-3.5 animate-spin" /> : null}
              {t("sales.items.quickCreate.save")}
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}
