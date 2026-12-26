import { useId } from "react"
import { useTranslation } from "react-i18next"
import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react"
import { ChoiceSelect } from "@/components/shared/ChoiceSelect"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { CLAUSE_KINDS, type ClauseKind, type QuoteClause } from "@/lib/quoteTemplate"

export type ClauseDraft = Omit<QuoteClause, "kind"> & { kind: ClauseKind | "" }
export const TEXTAREA = "w-full rounded-xl border border-border bg-surface px-3 py-2 text-sm text-text outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/30"

/** Terms: type, title, text. Used for a product's own terms (Masters and quotation) and the quotation's terms. */
export function QuoteClausesEditor({ clauses, onChange }: { clauses: ClauseDraft[]; onChange: (clauses: ClauseDraft[]) => void }) {
  const { t } = useTranslation()
  const id = useId()
  const set = (i: number, p: Partial<ClauseDraft>) => onChange(clauses.map((c, j) => (j === i ? { ...c, ...p } : c)))
  function move(i: number, by: -1 | 1) {
    const next = [...clauses]
    ;[next[i], next[i + by]] = [next[i + by], next[i]]
    onChange(next)
  }
  return (
    <div className="space-y-1.5">
      {clauses.map((c, i) => (
        <div key={i} className="space-y-2 rounded-xl border border-border p-2.5">
          <div className="flex flex-wrap items-end gap-2">
            <ChoiceSelect id={`${id}-${i}`} className="w-32 shrink-0" label={t("quoteTemplate.kind")} value={c.kind} options={CLAUSE_KINDS.map((k) => ({ value: k, label: t(`quoteTemplate.kinds.${k}`) }))} onChange={(kind) => set(i, { kind })} />
            <Input className="min-w-28 flex-1" maxLength={120} aria-label={t("quoteTemplate.clauseTitle")} placeholder={t("quoteTemplate.clauseTitle")} value={c.title} onChange={(e) => set(i, { title: e.target.value })} />
            <span className="flex pb-2">
              <Button size="icon-xs" variant="ghost" aria-label={`${t("quoteTemplate.moveUp")}: ${c.title || i + 1}`} disabled={i === 0} onClick={() => move(i, -1)}><ArrowUp className="size-3" /></Button>
              <Button size="icon-xs" variant="ghost" aria-label={`${t("quoteTemplate.moveDown")}: ${c.title || i + 1}`} disabled={i === clauses.length - 1} onClick={() => move(i, 1)}><ArrowDown className="size-3" /></Button>
              <Button size="icon-xs" variant="ghost" aria-label={`${t("quoteTemplate.remove")}: ${c.title || i + 1}`} onClick={() => onChange(clauses.filter((_, j) => j !== i))}><Trash2 className="size-3 text-danger" /></Button>
            </span>
          </div>
          <textarea rows={2} maxLength={2000} aria-label={t("quoteTemplate.clauseBody")} placeholder={t("quoteTemplate.clauseBody")} value={c.body} onChange={(e) => set(i, { body: e.target.value })} className={TEXTAREA} />
        </div>
      ))}
      <Button size="sm" variant="outline" disabled={clauses.length >= 40} onClick={() => onChange([...clauses, { kind: "", title: "", body: "" }])}>
        <Plus className="size-3.5" />
        {t("quoteTemplate.addClause")}
      </Button>
    </div>
  )
}
