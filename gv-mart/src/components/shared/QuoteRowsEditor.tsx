import { useId } from "react"
import { useTranslation } from "react-i18next"
import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"

export type DraftRow = { text: string; qty: string }

/** Short rows of text, optionally with a quantity (never a price): specs, inclusions, exclusions. Holds no state. */
export function QuoteRowsEditor({ title, rows, onChange, withQty = false, newQty = "", hideTitle, placeholder }: {
  title: string
  rows: DraftRow[]
  onChange: (rows: DraftRow[]) => void
  withQty?: boolean
  /** Quantity a new row starts with. */
  newQty?: string
  /** The caller shows the heading itself. */
  hideTitle?: boolean
  placeholder?: string
}) {
  const { t } = useTranslation()
  const id = useId()
  const set = (i: number, patch: Partial<DraftRow>) => onChange(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)))
  function move(i: number, by: -1 | 1) {
    const next = [...rows]
    ;[next[i], next[i + by]] = [next[i + by], next[i]]
    onChange(next)
  }
  const label = (key: string, i: number) => `${t(key)}: ${rows[i].text || `${title} ${i + 1}`}`
  return (
    <section aria-labelledby={id} className="space-y-1.5">
      <h3 id={id} className={hideTitle ? "sr-only" : "px-0.5 text-xs font-semibold text-text-muted"}>{title}</h3>
      {rows.length ? (
        <ul className="space-y-1">
          {rows.map((r, i) => (
            <li key={i} className="flex items-center gap-1">
              <Input className="h-9 min-w-0 flex-1" maxLength={300} aria-label={`${title} ${i + 1}`} placeholder={placeholder} value={r.text} onChange={(e) => set(i, { text: e.target.value })} />
              {withQty ? (
                <Input className="h-9 w-16 shrink-0" type="number" min="0" step="any" inputMode="decimal" aria-label={`${t("quoteTemplate.qty")} ${i + 1}`} placeholder={t("quoteTemplate.qty")} value={r.qty} onChange={(e) => set(i, { qty: e.target.value })} />
              ) : null}
              <Button size="icon-xs" variant="ghost" aria-label={label("quoteTemplate.moveUp", i)} disabled={i === 0} onClick={() => move(i, -1)}><ArrowUp className="size-3" /></Button>
              <Button size="icon-xs" variant="ghost" aria-label={label("quoteTemplate.moveDown", i)} disabled={i === rows.length - 1} onClick={() => move(i, 1)}><ArrowDown className="size-3" /></Button>
              <Button size="icon-xs" variant="ghost" aria-label={label("quoteTemplate.remove", i)} onClick={() => onChange(rows.filter((_, j) => j !== i))}><Trash2 className="size-3 text-danger" /></Button>
            </li>
          ))}
        </ul>
      ) : null}
      <Button size="sm" variant="outline" aria-label={`${t("quoteTemplate.addRow")}: ${title}`} disabled={rows.length >= 40} onClick={() => onChange([...rows, { text: "", qty: newQty }])}>
        <Plus className="size-3.5" />
        {t("quoteTemplate.addRow")}
      </Button>
    </section>
  )
}
