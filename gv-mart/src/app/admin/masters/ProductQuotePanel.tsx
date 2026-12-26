import { useState } from "react"
import { useTranslation } from "react-i18next"
import { Loader2, Plus, Trash2 } from "lucide-react"
import { ChoiceSelect } from "@/components/shared/ChoiceSelect"
import { QuoteAdvanceField } from "@/components/shared/QuoteAdvanceField"
import { QuoteRowsEditor, type DraftRow } from "@/components/shared/QuoteRowsEditor"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { productsHooks } from "@/hooks/useMasters"
import { CLAUSE_KINDS, parseAdvance, parsePositive, readQuoteTemplate, type ClauseKind, type QuoteClause } from "@/lib/quoteTemplate"
import { errorMessage } from "@/lib/utils"
import type { Json } from "@/types/database"

type ClauseDraft = Omit<QuoteClause, "kind"> & { kind: ClauseKind | "" }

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
  const setClause = (i: number, p: Partial<ClauseDraft>) => patch({ clauses: draft.clauses.map((c, j) => (j === i ? { ...c, ...p } : c)) })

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
          {draft.clauses.map((c, i) => (
            <div key={i} className="space-y-2 rounded-xl border border-border p-2.5">
              <div className="flex items-end gap-2">
                <ChoiceSelect id={`tpl-clause-${i}`} className="w-36 shrink-0" label={t("quoteTemplate.kind")} value={c.kind} options={CLAUSE_KINDS.map((k) => ({ value: k, label: t(`quoteTemplate.kinds.${k}`) }))} onChange={(kind) => setClause(i, { kind })} />
                <Input className="min-w-0 flex-1" maxLength={120} aria-label={t("quoteTemplate.clauseTitle")} placeholder={t("quoteTemplate.clauseTitle")} value={c.title} onChange={(e) => setClause(i, { title: e.target.value })} />
                <Button size="icon-xs" variant="ghost" className="mb-2" aria-label={`${t("quoteTemplate.remove")}: ${c.title || i + 1}`} onClick={() => patch({ clauses: draft.clauses.filter((_, j) => j !== i) })}>
                  <Trash2 className="size-3 text-danger" />
                </Button>
              </div>
              <textarea rows={2} maxLength={2000} aria-label={t("quoteTemplate.clauseBody")} placeholder={t("quoteTemplate.clauseBody")} value={c.body} onChange={(e) => setClause(i, { body: e.target.value })} className="w-full rounded-xl border border-border bg-surface px-3 py-2 text-sm text-text outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/30" />
            </div>
          ))}
          <Button size="sm" variant="outline" disabled={draft.clauses.length >= 40} onClick={() => patch({ clauses: [...draft.clauses, { kind: "", title: "", body: "" }] })}>
            <Plus className="size-3.5" />
            {t("quoteTemplate.addClause")}
          </Button>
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
