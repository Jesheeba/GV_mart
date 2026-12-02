import { useMemo, useState } from "react"
import { useTranslation } from "react-i18next"
import { Loader2, Search } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { Label } from "@/components/ui/label"
import { Autocomplete } from "@/components/shared/Autocomplete"
import { ChoiceSelect } from "@/components/shared/ChoiceSelect"
import { productsHooks } from "@/hooks/useMasters"
import { productMatchesQuery, productSearchLabel } from "@/lib/productSearch"
import { formatCurrency } from "@/lib/sale-calc"
import { CONVERSION_REASONS, OLD_UNIT_OPTIONS, conversionFormError, type ConversionForm } from "@/lib/serviceToSale"

/**
 * service-to-sale (2026-12-02, owner): "the customer would rather buy a new one". Same form for the technician on the
 * visit and the office on the ticket page — no prices or repair estimates (technicians don't know them while
 * working). The product is optional; sales picks it if the technician doesn't know. The caller saves.
 */
export function ConvertToSaleDialog({
  open,
  onOpenChange,
  orgId,
  busy,
  error,
  onSubmit,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  orgId: string | undefined
  busy?: boolean
  /** Already-translated server error, if the save failed. */
  error?: string | null
  onSubmit: (form: ConversionForm) => void
}) {
  const { t } = useTranslation()
  const [form, setForm] = useState<ConversionForm>({ reason: "", productId: "", oldUnit: "", note: "" })
  const [query, setQuery] = useState("")
  const [label, setLabel] = useState("")
  const [formError, setFormError] = useState<string | null>(null)
  const { data: products } = productsHooks.useList(orgId)
  const suggestions = useMemo(() => (products ?? []).filter((p) => p.is_active && productMatchesQuery(p, query)).slice(0, 20), [products, query])

  function submit() {
    const err = conversionFormError(form)
    setFormError(err)
    if (!err) onSubmit(form)
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogTitle>{t("serviceToSale.title")}</DialogTitle>
        <DialogDescription>{t("serviceToSale.subtitle")}</DialogDescription>
        <div className="space-y-3">
          <ChoiceSelect
            id="convert-reason"
            label={t("serviceToSale.reason")}
            value={form.reason}
            options={CONVERSION_REASONS.map((r) => ({ value: r, label: t(`serviceToSale.reasons.${r}`) }))}
            onChange={(v) => setForm((f) => ({ ...f, reason: v }))}
            error={formError === "serviceToSale.errors.reasonRequired" ? t(formError) : undefined}
          />
          <div className="space-y-1.5">
            <Label htmlFor="convert-product">{t("serviceToSale.product")}</Label>
            <Autocomplete
              id="convert-product"
              value={form.productId ? label : query}
              onChange={(v) => {
                setQuery(v)
                setForm((f) => ({ ...f, productId: "" }))
              }}
              onSelect={(p) => {
                setForm((f) => ({ ...f, productId: p.id }))
                setLabel(productSearchLabel(p))
              }}
              suggestions={suggestions}
              openOnFocus
              icon={<Search className="size-4" />}
              placeholder={t("serviceToSale.productPlaceholder")}
              emptyMessage={t("common.noData")}
              getKey={(p) => p.id}
              getLabel={(p) => (
                <span>
                  {productSearchLabel(p)} <span className="text-text-muted">— {formatCurrency(Number(p.price))}</span>
                </span>
              )}
            />
            <p className="text-xs text-text-muted">{t("serviceToSale.productHint")}</p>
          </div>
          <ChoiceSelect
            id="convert-old-unit"
            label={t("serviceToSale.oldUnit")}
            value={form.oldUnit}
            options={OLD_UNIT_OPTIONS.map((o) => ({ value: o, label: t(`serviceToSale.oldUnitOptions.${o}`) }))}
            onChange={(v) => setForm((f) => ({ ...f, oldUnit: v }))}
            error={formError === "serviceToSale.errors.oldUnitRequired" ? t(formError) : undefined}
          />
          <div className="space-y-1.5">
            <Label htmlFor="convert-note">{t("serviceToSale.note")}</Label>
            <textarea
              id="convert-note"
              rows={2}
              maxLength={500}
              value={form.note}
              onChange={(e) => setForm((f) => ({ ...f, note: e.target.value }))}
              className="w-full rounded-xl border border-border bg-surface px-3 py-2 text-sm text-text outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/30"
            />
          </div>
          {error ? (
            <p role="alert" className="text-xs text-danger">
              {error}
            </p>
          ) : null}
        </div>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)} disabled={busy}>
            {t("common.cancel")}
          </Button>
          <Button type="button" onClick={submit} disabled={busy}>
            {busy ? <Loader2 className="size-4 animate-spin" /> : t("serviceToSale.confirm")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
