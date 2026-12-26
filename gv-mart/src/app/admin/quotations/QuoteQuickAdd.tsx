import { useState } from "react"
import { useTranslation } from "react-i18next"
import { QuickAddItem } from "@/components/shared/QuickAddItem"
import { TEXTAREA } from "@/components/shared/QuoteClausesEditor"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { useCanQuickAddItem } from "@/hooks/useCanQuickAddItem"
import { newLine, type DraftLine, type QuoteDraft } from "@/lib/quoteBuilder"
import { CLAUSE_KINDS, parsePositive, type ClauseKind } from "@/lib/quoteTemplate"
import type { QuickAddedItem } from "@/services/masters"

const KINDS = ["product", "specs", "extras", "inclusions", "exclusions", "terms"] as const
type Kind = (typeof KINDS)[number]
const SELECT = "h-10 w-full rounded-xl border border-border bg-surface px-3 text-sm text-text outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/30"

/** Adds any kind of row to this quotation. The catalogue changes only with "Also save to catalogue". */
export function QuoteQuickAdd({ orgId, draft, onChange, onCatalogItem, onClose }: {
  orgId: string
  draft: QuoteDraft
  onChange: (draft: QuoteDraft) => void
  onCatalogItem: (item: QuickAddedItem) => void
  onClose: () => void
}) {
  const { t } = useTranslation()
  const canSave = useCanQuickAddItem({ orgId })
  const [kind, setKind] = useState<Kind>("product")
  const [text, setText] = useState("")
  const [price, setPrice] = useState("")
  const [qty, setQty] = useState("1")
  const [toCatalog, setToCatalog] = useState(false)
  const [lineKey, setLineKey] = useState(draft.lines[0]?.key ?? "")
  const [clauseKind, setClauseKind] = useState<ClauseKind>("other")
  const [body, setBody] = useState("")
  const [error, setError] = useState<string | null>(null)
  const [catalogForm, setCatalogForm] = useState(false)
  const onLine = kind === "specs" || kind === "extras"

  function submit(e: React.FormEvent) {
    e.preventDefault()
    const name = text.trim()
    if (!name) return setError(t("quotations.builder.quick.errorText"))
    if (kind === "product") {
      if (toCatalog) return setCatalogForm(true)
      if (!parsePositive(price)) return setError(t("quotations.builder.errorPrice", { name }))
      onChange({ ...draft, lines: [...draft.lines, newLine({ itemType: "product", itemId: null, name, price })] })
    } else if (onLine) {
      const n = parsePositive(qty)
      if (!lineKey) return setError(t("quotations.builder.errorNoItems"))
      if (Number.isNaN(n) || (kind === "extras" && n === null)) return setError(t("quoteTemplate.errors.qty"))
      const add = (l: DraftLine): DraftLine => ({ ...l, [kind]: [...l[kind], { text: name, qty }], show: kind === "specs" ? { ...l.show, specs: true } : l.show })
      onChange({ ...draft, lines: draft.lines.map((l) => (l.key === lineKey ? add(l) : l)) })
    } else if (kind === "terms") {
      if (!body.trim()) return setError(t("quoteTemplate.errors.clause"))
      onChange({ ...draft, terms: [...draft.terms, { kind: clauseKind, title: name, body: body.trim() }], show: { ...draft.show, terms: true } })
    } else {
      onChange({ ...draft, [kind]: [...draft[kind], { text: name, qty: "" }], show: { ...draft.show, [kind]: true } })
    }
    onClose()
  }

  if (catalogForm) {
    return (
      <QuickAddItem itemType="product" options={{ orgId }} typed={text} open hideButton onOpenChange={(o) => !o && setCatalogForm(false)}
        onAdded={(item) => { onCatalogItem(item); onClose() }} />
    )
  }
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogTitle>{t("quotations.builder.quick.title")}</DialogTitle>
        <form className="space-y-3" onSubmit={submit} noValidate onChange={() => setError(null)}>
          <div className="space-y-1">
            <Label htmlFor="qa-kind">{t("quotations.builder.quick.kind")}</Label>
            <select id="qa-kind" className={SELECT} value={kind} onChange={(e) => { setKind(e.target.value as Kind); setQty(e.target.value === "specs" ? "" : "1") }}>
              {KINDS.map((k) => <option key={k} value={k}>{t(`quotations.builder.quick.kinds.${k}`)}</option>)}
            </select>
          </div>
          {onLine ? (
            <div className="space-y-1">
              <Label htmlFor="qa-line">{t("quotations.builder.quick.line")}</Label>
              <select id="qa-line" className={SELECT} value={lineKey} onChange={(e) => setLineKey(e.target.value)}>
                {draft.lines.map((l) => <option key={l.key} value={l.key}>{l.name}</option>)}
              </select>
            </div>
          ) : null}
          {kind === "terms" ? (
            <div className="space-y-1">
              <Label htmlFor="qa-clause">{t("quoteTemplate.kind")}</Label>
              <select id="qa-clause" className={SELECT} value={clauseKind} onChange={(e) => setClauseKind(e.target.value as ClauseKind)}>
                {CLAUSE_KINDS.map((k) => <option key={k} value={k}>{t(`quoteTemplate.kinds.${k}`)}</option>)}
              </select>
            </div>
          ) : null}
          <div className="space-y-1">
            <Label htmlFor="qa-text">{t(kind === "product" ? "quotations.builder.itemName" : kind === "terms" ? "quoteTemplate.clauseTitle" : "quoteTemplate.clauseBody")}</Label>
            <Input id="qa-text" autoFocus maxLength={kind === "product" ? 200 : kind === "terms" ? 120 : 300} value={text} onChange={(e) => setText(e.target.value)} />
          </div>
          {kind === "terms" ? (
            <div className="space-y-1">
              <Label htmlFor="qa-body">{t("quoteTemplate.clauseBody")}</Label>
              <textarea id="qa-body" rows={3} maxLength={2000} className={TEXTAREA} value={body} onChange={(e) => setBody(e.target.value)} />
            </div>
          ) : null}
          {onLine ? (
            <div className="space-y-1">
              <Label htmlFor="qa-qty">{t("quoteTemplate.qty")}</Label>
              <Input id="qa-qty" className="w-24" type="number" min={0} step="any" inputMode="decimal" value={qty} onChange={(e) => setQty(e.target.value)} />
            </div>
          ) : null}
          {kind === "product" && canSave ? (
            <fieldset className="space-y-1 text-sm">
              <legend className="sr-only">{t("quotations.builder.quick.where")}</legend>
              {[false, true].map((v) => (
                <label key={String(v)} className="flex items-center gap-2">
                  <input type="radio" name="qa-where" className="accent-accent" checked={toCatalog === v} onChange={() => setToCatalog(v)} />
                  {t(v ? "quotations.builder.quick.alsoCatalog" : "quotations.builder.quick.onlyHere")}
                </label>
              ))}
            </fieldset>
          ) : null}
          {kind === "product" && !toCatalog ? (
            <div className="space-y-1">
              <Label htmlFor="qa-price">{t("quotations.builder.price")}</Label>
              <Input id="qa-price" className="w-36" type="number" min={0} step="0.01" inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} />
            </div>
          ) : null}
          {error ? <p role="alert" className="text-sm text-danger">{error}</p> : null}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={onClose}>{t("common.cancel")}</Button>
            <Button type="submit">{t("quotations.builder.quick.add")}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}
