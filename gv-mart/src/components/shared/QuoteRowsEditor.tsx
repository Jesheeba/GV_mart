import { useId, useState } from "react"
import { useTranslation } from "react-i18next"
import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react"
import { Autocomplete } from "@/components/shared/Autocomplete"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { matchesAllWords } from "@/lib/productSearch"
import { cn } from "@/lib/utils"

export type DraftRow = { text: string; qty: string }
/** `note` is shown after the text, never added to the row. */
export type RowSuggestion = { text: string; note?: string }

/** Short rows of text, optionally with a quantity (never a price): specs, inclusions, exclusions. The rows live in the caller. */
export function QuoteRowsEditor({ title, rows, onChange, withQty = false, newQty = "", hideTitle, placeholder, suggestions }: {
  title: string
  rows: DraftRow[]
  onChange: (rows: DraftRow[]) => void
  withQty?: boolean
  /** Quantity a new row starts with. */
  newQty?: string
  /** The caller shows the heading itself. */
  hideTitle?: boolean
  placeholder?: string
  /** Pick list under each row; typing something else stays possible. */
  suggestions?: RowSuggestion[]
}) {
  const { t } = useTranslation()
  const id = useId()
  // The row just added gets the cursor, so its pick list opens at once.
  const [added, setAdded] = useState(-1)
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
            <li key={i} className={cn("flex items-center gap-1", suggestions && "max-sm:flex-wrap max-sm:justify-end")}>
              {suggestions ? (
                <Autocomplete className="min-w-0 flex-1 max-sm:basis-full" inputClassName="h-9" maxLength={300} ariaLabel={`${title} ${i + 1}`} placeholder={placeholder} openOnFocus autoFocus={i === added}
                  value={r.text} onChange={(text) => set(i, { text })} onSelect={(s) => set(i, { text: s.text })}
                  suggestions={suggestions.filter((s) => matchesAllWords(s.text, r.text)).slice(0, 50)} getKey={(s) => s.text}
                  getLabel={(s) => <>{s.text}{s.note ? <span className="text-text-muted"> — {s.note}</span> : null}</>} />
              ) : <Input className="h-9 min-w-0 flex-1" maxLength={300} aria-label={`${title} ${i + 1}`} placeholder={placeholder} value={r.text} onChange={(e) => set(i, { text: e.target.value })} />}
              {withQty ? (
                <Input className="h-9 w-16 shrink-0" type="number" min="0" step="any" inputMode="decimal" aria-label={`${t("quoteTemplate.qty")} ${i + 1}`} placeholder={t("quoteTemplate.qty")} value={r.qty} onChange={(e) => set(i, { qty: e.target.value })} />
              ) : null}
              <Button size="icon-xs" variant="ghost" aria-label={label("quoteTemplate.moveUp", i)} disabled={i === 0} onClick={() => move(i, -1)}><ArrowUp className="size-3" /></Button>
              <Button size="icon-xs" variant="ghost" aria-label={label("quoteTemplate.moveDown", i)} disabled={i === rows.length - 1} onClick={() => move(i, 1)}><ArrowDown className="size-3" /></Button>
              <Button size="icon-xs" variant="ghost" aria-label={label("quoteTemplate.remove", i)} onClick={() => { setAdded(-1); onChange(rows.filter((_, j) => j !== i)) }}><Trash2 className="size-3 text-danger" /></Button>
            </li>
          ))}
        </ul>
      ) : null}
      <Button size="sm" variant="outline" aria-label={`${t("quoteTemplate.addRow")}: ${title}`} disabled={rows.length >= 40} onClick={() => { setAdded(rows.length); onChange([...rows, { text: "", qty: newQty }]) }}>
        <Plus className="size-3.5" />
        {t("quoteTemplate.addRow")}
      </Button>
    </section>
  )
}
