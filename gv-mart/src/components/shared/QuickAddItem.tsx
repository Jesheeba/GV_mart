import { useState } from "react"
import { useTranslation } from "react-i18next"
import { useQueryClient } from "@tanstack/react-query"
import { Loader2, Plus } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import type { CrudFieldDef } from "@/components/shared/EntityCrudTable"
import { brandsHooks, productCategoriesHooks, productsHooks, sparesHooks } from "@/hooks/useMasters"
import { useCanQuickAddItem, type QuickAddItemOptions } from "@/hooks/useCanQuickAddItem"
import { resolveOptions, selectNeedsChoice, validateFields } from "@/lib/crudForm"
import { cn } from "@/lib/utils"
import { findItemClash, productLineFor, quickAddItemArgs, type QuickItemType } from "@/lib/quickAddItem"
import { quickAddItem, type QuickAddedItem } from "@/services/masters"

/**
 * "+ Add product" / "+ Add spare" button and its form, for every place a product or spare is chosen
 * (product-one-name). Shows nothing to people who may not add. One RPC saves everything or nothing;
 * lists are refreshed before `onAdded`, so the caller can select the new id straight away.
 */
export function QuickAddItem({
  itemType,
  options,
  typed = "",
  open: openProp,
  onOpenChange,
  hideButton,
  onAdded,
  className,
}: {
  itemType: QuickItemType
  options: QuickAddItemOptions
  /** Text already typed in the picker, used as the new item's name. */
  typed?: string
  /** Only when something besides the button also opens the form (the picker's "+ Add" option). */
  open?: boolean
  onOpenChange?: (open: boolean) => void
  /** The caller has its own way in (the picker's list option), so only the form is rendered. */
  hideButton?: boolean
  onAdded: (item: QuickAddedItem, openingStock: number) => void
  className?: string
}) {
  const { t } = useTranslation()
  const allowed = useCanQuickAddItem(options)
  const [ownOpen, setOwnOpen] = useState(false)
  const open = openProp ?? ownOpen
  const setOpen = onOpenChange ?? setOwnOpen
  if (!allowed) return null
  return (
    <>
      {hideButton ? null : <Button type="button" size="xs" variant="ghost" className={cn("px-0 text-accent hover:bg-transparent hover:text-accent hover:underline", className)} onClick={() => setOpen(true)}>
        <Plus className="size-3.5" />
        {t(`common.quickAddItem.${itemType}`)}
      </Button>}
      {open ? <QuickAddItemDialog itemType={itemType} options={options} typed={typed} onClose={() => setOpen(false)} onAdded={onAdded} /> : null}
    </>
  )
}

function QuickAddItemDialog({
  itemType,
  options: { orgId, stockQty, category },
  typed,
  onClose,
  onAdded,
}: {
  itemType: QuickItemType
  options: QuickAddItemOptions
  typed: string
  onClose: () => void
  onAdded: (item: QuickAddedItem, openingStock: number) => void
}) {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const isProduct = itemType === "product"
  const { data: products } = productsHooks.useList(isProduct ? orgId : undefined)
  const { data: spares } = sparesHooks.useList(isProduct ? undefined : orgId)
  const { data: productCategories } = productCategoriesHooks.useList(isProduct ? orgId : undefined)
  const { data: brands } = brandsHooks.useList(isProduct ? orgId : undefined)
  // Every other field starts blank / "Not set" (no preselected choices).
  const [values, setValues] = useState<Record<string, string>>(() => ({
    name: typed.trim(),
    ...(stockQty !== undefined ? { opening_stock: String(Math.max(1, Math.floor(Number(stockQty) || 1))) } : {}),
  }))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<{ key?: string; message: string } | null>(null)

  const wholeNumber = { pattern: "\\d+", patternMessage: t("common.quickAddItem.wholeNumber") }
  const productFields: CrudFieldDef[] = [
    {
      key: "product_category_id",
      label: t("masters.products.productCategory"),
      type: "select",
      options: [{ value: "", label: t("common.notSet") }, ...(productCategories ?? []).filter((c) => c.is_active).map((c) => ({ value: c.id, label: c.name }))],
    },
  ]
  const fields: CrudFieldDef[] = [
    ...(isProduct ? productFields : []),
    { key: "name", label: t(isProduct ? "masters.products.name" : "masters.spares.name"), type: "text", required: true, placeholder: isProduct ? t("masters.products.namePlaceholder") : undefined },
    { key: "price", label: t("masters.products.price"), type: "number", step: "0.01", required: true, min: 1 },
    { key: "hsn_code", label: t("masters.products.hsn"), type: "text", pattern: "\\d{4,8}", patternMessage: t("masters.errors.hsnInvalid") },
    ...(isProduct ? [{ key: "warranty_months", label: t("masters.products.warrantyMonths"), type: "number" as const, min: 1, placeholder: "12", ...wholeNumber }] : []),
    ...(stockQty !== undefined ? [{ key: "opening_stock", label: t("common.quickAddItem.openingStock"), type: "number" as const, required: true, min: 1, ...wholeNumber }] : []),
  ]

  const setField = (key: string, value: string) => {
    setValues((v) => ({ ...v, [key]: value }))
    setError(null)
  }

  async function save() {
    if (saving) return
    const invalid = validateFields(fields, values, t)
    if (invalid) return setError(invalid)
    const clash = findItemClash<{ name: string; is_active: boolean }>((isProduct ? products : spares) ?? [], values.name)
    if (clash) return setError({ key: "name", message: t(clash.is_active ? "common.quickAddItem.exists" : "common.quickAddItem.switchedOff", { name: clash.name }) })

    setSaving(true)
    setError(null)
    let item: QuickAddedItem
    try {
      const categoryName = productCategories?.find((c) => c.id === values.product_category_id)?.name
      const line = category ?? productLineFor(values.name, categoryName, brands ?? [])
      item = await quickAddItem(quickAddItemArgs(itemType, isProduct ? { ...values, category: line } : values))
    } catch (e) {
      setSaving(false)
      const code = (e as { code?: string }).code
      if (code === "23505") return setError({ key: "name", message: t("common.quickAddItem.exists", { name: values.name.trim() }) })
      return setError({ message: t(code === "42501" ? "common.quickAddItem.notAllowed" : "common.quickAddFailed") })
    }
    // Waits for the refetch, so the picker already lists the new item when it gets selected.
    await Promise.all(["products", "spares", "brands", "models", "inventory", "suppliers"].map((key) => qc.invalidateQueries({ queryKey: [key] })))
    onClose()
    onAdded(item, Number(values.opening_stock) || 0)
  }

  return (
    <Dialog open onOpenChange={(next) => !next && !saving && onClose()}>
      <DialogContent className="sm:max-w-2xl">
        <DialogTitle>{t(`common.quickAddItem.${itemType}Title`)}</DialogTitle>
        <DialogDescription>{t(stockQty !== undefined ? "common.quickAddItem.hintStock" : "common.quickAddItem.hint")}</DialogDescription>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {fields.map((f) => (
            <QuickAddField key={f.key} field={f} values={values} error={error?.key === f.key ? error.message : null} onChange={(v) => setField(f.key, v)} />
          ))}
        </div>
        {error && !error.key ? (
          <p role="alert" className="text-sm text-danger">
            {error.message}
          </p>
        ) : null}
        <div className="flex justify-end gap-2 pt-1">
          <Button type="button" size="sm" variant="ghost" disabled={saving} onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button type="button" size="sm" disabled={saving} onClick={save}>
            {saving ? <Loader2 className="size-3.5 animate-spin" /> : null}
            {t("common.quickAddItem.save")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}

function QuickAddField({ field: f, values, error, onChange }: { field: CrudFieldDef; values: Record<string, string>; error: string | null; onChange: (v: string) => void }) {
  const { t } = useTranslation()
  // Own prefix: this form can open on top of a Masters form whose fields use f-<key>.
  const id = `qa-${f.key}`
  const describedBy = error ? `${id}-error` : undefined
  return (
    <div className={f.key === "name" ? "space-y-1 sm:col-span-2" : "space-y-1"}>
      <Label htmlFor={id}>
        {f.label}
        {f.required || selectNeedsChoice(f, values) ? <span aria-hidden className="text-danger"> *</span> : null}
      </Label>
      {f.type === "select" ? (
        <select
          id={id}
          value={values[f.key] ?? ""}
          onChange={(e) => onChange(e.target.value)}
          aria-invalid={!!error || undefined}
          aria-describedby={describedBy}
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
          id={id}
          type={f.type === "number" ? "number" : "text"}
          inputMode={f.type === "number" ? "decimal" : undefined}
          min={f.min}
          step={f.step}
          maxLength={f.key === "name" ? 120 : undefined}
          value={values[f.key] ?? ""}
          placeholder={f.placeholder}
          onChange={(e) => onChange(e.target.value)}
          aria-invalid={!!error || undefined}
          aria-describedby={describedBy}
          autoFocus={f.key === "name"}
        />
      )}
      {error ? (
        <p id={describedBy} role="alert" className="text-xs text-danger">
          {error}
        </p>
      ) : null}
    </div>
  )
}
