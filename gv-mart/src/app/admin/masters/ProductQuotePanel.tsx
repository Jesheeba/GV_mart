import { useState } from "react"
import { useTranslation } from "react-i18next"
import { Loader2 } from "lucide-react"
import { QuoteAdvanceField } from "@/components/shared/QuoteAdvanceField"
import { QuoteClausesEditor, type ClauseDraft } from "@/components/shared/QuoteClausesEditor"
import { QuoteRowsEditor, type DraftRow } from "@/components/shared/QuoteRowsEditor"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { productsHooks } from "@/hooks/useMasters"
import { parseAdvance, parsePositive, readQuoteTemplate } from "@/lib/quoteTemplate"
import { errorMessage } from "@/lib/utils"
import type { Json } from "@/types/database"

function toDraft(template: Json | undefined) {
  const tpl = readQuoteTemplate(template)
  const texts = (list: string[]): DraftRow[] => list.map((text) => ({ text, qty: "" }))
  return {
    specs: tpl.specs.map((s): DraftRow => ({ text: s.text, qty: s.qty == null ? "" : String(s.qty) })),
    inclusions: texts(tpl.inclusions),
    exclusions: texts(tpl.exclusions),
    clauses: tpl.clauses as ClauseDraft[],
    advance: { type: tpl.advance?.type ?? "", value: tpl.advance ? String(tpl.advance.value) : "" },
  }
}

/** quote-templates: what picking this product fills in on a quotation. Quotes already made keep their own copy. */
export function ProductQuotePanel({ productId, productName, template, onClose }: { productId: string; productName: string; template: Json | undefined; onClose: () => void }) {
  const { t } = useTranslation()
  const updateMut = productsHooks.useUpdate()
  const [saved] = useState(() => toDraft(template))
  const [draft, setDraft] = useState(saved)
  const [error, setError] = useState<string | null>(null)
  const [confirmClose, setConfirmClose] = useState(false)
  const dirty = JSON.stringify(draft) !== JSON.stringify(saved)
  const patch = (p: Partial<typeof draft>) => {
    setDraft((d) => ({ ...d, ...p }))
    setError(null)
    setConfirmClose(false)
  }

  async function save() {
    const specs = draft.specs.filter((r) => r.text.trim())
    const clauses = draft.clauses.filter((c) => c.title.trim() || c.body.trim())
    const advance = parseAdvance(draft.advance.type, draft.advance.value)
    if (draft.specs.some((r) => !r.text.trim() && r.qty.trim())) return setError(t("quoteTemplate.errors.specText"))
    if (specs.some((r) => Number.isNaN(parsePositive(r.qty)))) return setError(t("quoteTemplate.errors.qty"))
    if (clauses.some((c) => !c.kind || !c.title.trim() || !c.body.trim())) return setError(t("quoteTemplate.errors.clause"))
    if (advance === "invalid") return setError(t("quoteTemplate.errors.advance"))
    const texts = (rows: DraftRow[]) => rows.map((r) => r.text.trim()).filter(Boolean)
    try {
      await updateMut.mutateAsync({
        id: productId,
        patch: {
          quote_template: {
            specs: specs.map((r) => ({ text: r.text.trim(), ...(r.qty.trim() ? { qty: Number(r.qty) } : {}) })),
            inclusions: texts(draft.inclusions),
            exclusions: texts(draft.exclusions),
            clauses,
            ...(advance ? { advance } : {}),
          },
        },
      })
      onClose()
    } catch (e) {
      setError(errorMessage(e))
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (next) return
        if (dirty) setConfirmClose(true)
        else onClose()
      }}
    >
      <DialogContent className="max-w-xl">
        <DialogTitle className="pr-8">{t("quoteTemplate.title")} — {productName}</DialogTitle>
        <p className="text-xs text-text-muted">{t("quoteTemplate.hint")}</p>

        <QuoteRowsEditor title={t("quoteTemplate.specs")} rows={draft.specs} onChange={(specs) => patch({ specs })} withQty placeholder={t("quoteTemplate.specPlaceholder")} />
        <QuoteRowsEditor title={t("quoteTemplate.inclusions")} rows={draft.inclusions} onChange={(inclusions) => patch({ inclusions })} />
        <QuoteRowsEditor title={t("quoteTemplate.exclusions")} rows={draft.exclusions} onChange={(exclusions) => patch({ exclusions })} />

        <section className="space-y-1.5" aria-label={t("quoteTemplate.clauses")}>
          <h3 className="px-0.5 text-xs font-semibold text-text-muted">{t("quoteTemplate.clauses")}</h3>
          <p className="px-0.5 text-xs text-text-muted">{t("quoteTemplate.clausesHint")}</p>
          <QuoteClausesEditor clauses={draft.clauses} onChange={(clauses) => patch({ clauses })} />
        </section>

        <QuoteAdvanceField id="tpl-advance" draft={draft.advance} onChange={(advance) => patch({ advance })} emptyLabel={t("quoteTemplate.useDefault")} />

        {error ? <p role="alert" className="text-sm text-danger">{error}</p> : null}
        {confirmClose ? (
          <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-warning/10 px-3 py-2 text-sm">
            {t("quoteTemplate.unsaved")}
            <Button size="sm" variant="outline" onClick={onClose}>{t("quoteTemplate.discard")}</Button>
          </div>
        ) : null}
        <Button className="self-end" disabled={!dirty || updateMut.isPending} onClick={save}>
          {updateMut.isPending ? <Loader2 className="size-4 animate-spin" /> : null}
          {t("common.save")}
        </Button>
      </DialogContent>
    </Dialog>
  )
}
