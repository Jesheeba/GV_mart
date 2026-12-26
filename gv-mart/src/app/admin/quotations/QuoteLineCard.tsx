import { useState } from "react"
import { useTranslation } from "react-i18next"
import { Trash2 } from "lucide-react"
import { ProductPicker } from "@/components/shared/ItemPicker"
import { MinNumberInput } from "@/components/shared/MinNumberInput"
import { QuoteClausesEditor, TEXTAREA } from "@/components/shared/QuoteClausesEditor"
import { QuoteRowsEditor } from "@/components/shared/QuoteRowsEditor"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import type { DraftLine, QuoteFigures } from "@/lib/quoteBuilder"
import type { ProductForSearch } from "@/lib/productSearch"
import { FIELD_W } from "@/lib/fieldWidth"
import { formatCurrency } from "@/lib/sale-calc"

export function ShowSwitch({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  const { t } = useTranslation()
  return (
    <label className="flex shrink-0 items-center gap-1.5 text-xs text-text-muted">
      <input type="checkbox" role="switch" className="size-4 accent-accent" aria-label={`${t("quotations.builder.show")}: ${label}`} checked={checked} onChange={(e) => onChange(e.target.checked)} />
      {t("quotations.builder.show")}
    </label>
  )
}

/** One product on the quotation: price on this quote, description, specs, quantity-only items, its own terms. */
export function QuoteLineCard<P extends ProductForSearch & { id: string }>({ figure, onChange, onRemove, onSavePrice, products, onMatch, orgId }: {
  figure: QuoteFigures["lines"][number]
  onChange: (patch: Partial<DraftLine>) => void
  onRemove: () => void
  /** master only */
  onSavePrice?: (price: number) => void
  /** Catalogue items a "this quote only" line can be matched to. */
  products: P[]
  onMatch: (productId: string) => void
  orgId: string
}) {
  const { t } = useTranslation()
  const { line, catalogPrice, price, priceOk } = figure
  const [confirmSave, setConfirmSave] = useState(false)
  const diff = catalogPrice === null || !priceOk ? 0 : price - catalogPrice
  const id = `line-${line.key}`
  return (
    <section aria-label={line.name} className="space-y-3 rounded-2xl border border-border p-3">
      <div className="flex items-center gap-2">
        <Input className="min-w-0 flex-1 font-medium" maxLength={200} aria-label={t("quotations.builder.itemName")} value={line.name} aria-invalid={!line.name.trim() || undefined} onChange={(e) => onChange({ name: e.target.value })} />
        <Button size="icon-xs" variant="ghost" aria-label={`${t("common.remove")}: ${line.name}`} onClick={onRemove}><Trash2 className="size-3.5 text-danger" /></Button>
      </div>
      <div className="flex flex-wrap items-end gap-3">
        <div className="space-y-1">
          <Label htmlFor={`${id}-qty`}>{t("sales.items.qty")}</Label>
          <MinNumberInput id={`${id}-qty`} className={FIELD_W.qty} value={line.qty} onValueChange={(qty) => onChange({ qty })} />
        </div>
        <div className="space-y-1">
          <Label htmlFor={`${id}-price`}>{t("quotations.builder.price")}</Label>
          <Input
            id={`${id}-price`} type="number" min={0} step="0.01" inputMode="decimal" className={FIELD_W.amount} aria-invalid={!priceOk || undefined} aria-describedby={`${id}-note`}
            value={line.price ?? (catalogPrice === null ? "" : String(catalogPrice))}
            onChange={(e) => { onChange({ price: e.target.value }); setConfirmSave(false) }}
          />
        </div>
        {priceOk ? <p className="pb-2.5 text-sm font-medium text-text">= {formatCurrency(price * line.qty)}</p> : null}
      </div>
      <div id={`${id}-note`} className="text-xs text-text-muted">
        {line.itemId === null ? t("quotations.builder.quoteOnly") : catalogPrice === null ? null : (
          <>
            {t("quotations.builder.catalogue", { price: formatCurrency(catalogPrice) })}
            {diff ? <b className="ml-1 text-text">{t(diff < 0 ? "quotations.builder.lower" : "quotations.builder.higher", { amount: formatCurrency(Math.abs(diff)) })}</b> : null}
          </>
        )}
      </div>
      {diff ? (
        <div className="flex flex-wrap items-center gap-2">
          <Button size="xs" variant="outline" onClick={() => onChange({ price: line.savedCatalogPrice == null ? null : String(line.savedCatalogPrice) })}>{t("quotations.builder.reset")}</Button>
          {onSavePrice ? (
            confirmSave ? (
              <span role="alert" className="flex flex-wrap items-center gap-2 text-xs text-text">
                {t("quotations.builder.savePriceAsk", { price: formatCurrency(price) })}
                <Button size="xs" onClick={() => { setConfirmSave(false); onSavePrice(price) }}>{t("common.yes")}</Button>
                <Button size="xs" variant="ghost" onClick={() => setConfirmSave(false)}>{t("common.cancel")}</Button>
              </span>
            ) : <Button size="xs" variant="ghost" onClick={() => setConfirmSave(true)}>{t("quotations.builder.savePrice")}</Button>
          ) : null}
        </div>
      ) : null}
      {line.itemId === null ? (
        <ProductPicker products={products} value="" onChange={(v) => v && onMatch(v)} placeholder={t("quotations.builder.match")} quickAdd={{ orgId }} />
      ) : null}

      <div className="space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <Label htmlFor={`${id}-desc`} className="text-xs text-text-muted">{t("quotations.builder.description")}</Label>
          <ShowSwitch label={t("quotations.builder.description")} checked={line.show.description} onChange={(description) => onChange({ show: { ...line.show, description } })} />
        </div>
        {line.show.description ? <textarea id={`${id}-desc`} rows={2} maxLength={2000} className={TEXTAREA} value={line.description} onChange={(e) => onChange({ description: e.target.value })} /> : <p className="text-xs text-text-muted">{t("quotations.builder.hidden")}</p>}
      </div>
      <Block title={t("quoteTemplate.specs")} show={line.show.specs} onShow={(specs) => onChange({ show: { ...line.show, specs } })}>
        <QuoteRowsEditor title={t("quoteTemplate.specs")} hideTitle withQty placeholder={t("quoteTemplate.specPlaceholder")} rows={line.specs} onChange={(specs) => onChange({ specs })} />
      </Block>
      <div className="space-y-1.5">
        <p className="text-xs text-text-muted"><b>{t("quotations.builder.extras")}</b> {t("quotations.builder.extrasHint")}</p>
        <QuoteRowsEditor title={t("quotations.builder.extras")} hideTitle withQty newQty="1" rows={line.extras} onChange={(extras) => onChange({ extras })} />
      </div>
      {line.clauses.length ? (
        <div className="space-y-1.5">
          <p className="text-xs font-semibold text-text-muted">{t("quoteTemplate.clauses")}</p>
          <QuoteClausesEditor clauses={line.clauses} onChange={(clauses) => onChange({ clauses })} />
        </div>
      ) : null}
    </section>
  )
}

/** A titled block with its "show" switch. Off = not printed, text kept. */
export function Block({ title, show, onShow, children }: { title: string; show: boolean; onShow: (v: boolean) => void; children: React.ReactNode }) {
  const { t } = useTranslation()
  return (
    <section aria-label={title} className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs font-semibold text-text-muted">{title}</p>
        <ShowSwitch label={title} checked={show} onChange={onShow} />
      </div>
      {show ? children : <p className="text-xs text-text-muted">{t("quotations.builder.hidden")}</p>}
    </section>
  )
}
