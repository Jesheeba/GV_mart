import { useEffect, useState } from "react"
import { useTranslation } from "react-i18next"
import { useQueryClient } from "@tanstack/react-query"
import { Loader2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { CreatableSelectField, type CrudFieldDef } from "@/components/shared/EntityCrudTable"
import { resolveOptions, selectNeedsChoice, validateFields } from "@/lib/crudForm"
import { addOpeningStock, type ItemType } from "@/services/inventory"

/**
 * New Sale → Items: shared "create it here" dialog behind QuickCreateProductDialog and QuickCreateSpareDialog
 * (master only — products/spares/inventory are master/ops writes under RLS). Runs: validate → duplicate check →
 * create → opening warehouse stock → hand back to the cart. Not atomic: if the stock step fails the item stays
 * saved with 0 stock, and the dialog says so instead of letting Save run again (which would duplicate it).
 */
export function QuickCreateItemDialog<R extends { id: string; name: string }>({
  open,
  orgId,
  itemType,
  title,
  fields: itemFields,
  initialName,
  initialQty,
  findClash,
  create,
  onOpenChange,
  onCreated,
}: {
  open: boolean
  orgId: string
  itemType: ItemType
  title: string
  /** The item's own fields; "name" must be first. Opening stock is appended here. */
  fields: CrudFieldDef[]
  initialName: string
  initialQty: string
  /** Message when an item like this already exists (blocks Save), else null. */
  findClash: (values: Record<string, string>) => string | null
  create: (values: Record<string, string>) => Promise<R>
  onOpenChange: (open: boolean) => void
  onCreated: (row: R, openingStock: number) => void
}) {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const [values, setValues] = useState<Record<string, string>>({})
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<{ key?: string; message: string } | null>(null)
  const [stockFailed, setStockFailed] = useState(false)

  const fields: CrudFieldDef[] = [
    ...itemFields,
    { key: "opening_stock", label: t("sales.items.quickCreate.openingStock"), type: "number", required: true, min: 1, pattern: "\\d+", patternMessage: t("sales.items.quickCreate.wholeNumber") },
  ]

  useEffect(() => {
    if (!open) return
    // Every other field starts blank / "Not set" (no preselected choices).
    setValues({ name: initialName.trim(), opening_stock: String(Math.max(1, Math.floor(Number(initialQty) || 1))) })
    setError(null)
    setStockFailed(false)
  }, [open, initialName, initialQty])

  const setField = (key: string, value: string) => {
    setValues((v) => ({ ...v, [key]: value, ...(key === "brand_id" && value !== v.brand_id ? { model_id: "" } : {}) }))
    setError(null)
  }

  async function save() {
    const invalid = validateFields(fields, values, t)
    if (invalid) return setError(invalid)
    const clash = findClash(values)
    if (clash) return setError({ key: "name", message: clash })

    setSaving(true)
    setError(null)
    let row: R
    try {
      row = await create(values)
    } catch (e) {
      setSaving(false)
      const code = (e as { code?: string }).code
      return setError({ message: t(code === "42501" ? "sales.items.quickCreate.notAllowed" : "common.quickAddFailed") })
    }
    const openingStock = Number(values.opening_stock)
    try {
      await addOpeningStock(orgId, itemType, row.id, openingStock)
    } catch {
      setSaving(false)
      setStockFailed(true)
      return setError({ message: t("sales.items.quickCreate.stockFailed", { name: row.name }) })
    }
    await qc.invalidateQueries({ queryKey: ["inventory", "list"] })
    setSaving(false)
    onCreated(row, openingStock)
    onOpenChange(false)
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !saving && onOpenChange(next)}>
      <DialogContent className="sm:max-w-2xl">
        <DialogTitle>{title}</DialogTitle>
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
