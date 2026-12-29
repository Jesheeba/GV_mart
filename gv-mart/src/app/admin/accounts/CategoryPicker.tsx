import { useState } from "react"
import { useTranslation } from "react-i18next"
import { ChevronDown, Plus } from "lucide-react"
import { Input } from "@/components/ui/input"
import { cn } from "@/lib/utils"
import { MAIN_GROUPS } from "@/services/accounts"
import type { ExpenseCategoryRow } from "@/services/accountsFollowup"
import { CategoryClassForm } from "./CategoryClassForm"

/** Searchable category list, by main group, recently used first. Opens in place, so it works the same on a phone. */
export function CategoryPicker({ id, categories, recentIds, value, onChange, error }: {
  id: string; categories: ExpenseCategoryRow[]; recentIds: string[]; value: string; onChange: (id: string) => void; error?: string
}) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [creating, setCreating] = useState(false)
  const [search, setSearch] = useState("")
  const selected = categories.find((c) => c.id === value)
  const term = search.trim().toLowerCase()
  const usable = categories.filter((c) => (c.is_active || c.id === value) && (!term || `${c.name} ${t(`accounts.group.${c.main_group}`)}`.toLowerCase().includes(term)))
  const recent = term ? [] : recentIds.flatMap((r) => usable.filter((c) => c.id === r))
  const sections = [
    { key: "recent", label: t("accounts.recentlyUsed"), rows: recent },
    ...MAIN_GROUPS.map((g) => ({ key: g as string, label: t(`accounts.group.${g}`), rows: usable.filter((c) => c.main_group === g) })),
  ].filter((s) => s.rows.length > 0)

  function pick(categoryId: string) {
    onChange(categoryId)
    setOpen(false)
    setCreating(false)
    setSearch("")
    document.getElementById(id)?.focus()
  }

  return (
    <div className="space-y-2">
      <button
        id={id} type="button" aria-expanded={open} aria-invalid={error ? true : undefined} aria-describedby={error ? `${id}-error` : undefined}
        onClick={() => setOpen((o) => !o)}
        className="flex h-10 w-full items-center justify-between gap-2 rounded-xl border border-border bg-surface px-3 text-left text-sm text-text outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/30 aria-invalid:border-danger"
      >
        <span className={cn("truncate", !selected && "text-text-muted")}>{selected?.name ?? t("common.notSet")}</span>
        <ChevronDown className={cn("size-4 shrink-0 text-text-muted transition-transform", open && "rotate-180")} aria-hidden />
      </button>
      {open && creating ? <CategoryClassForm initialName={search.trim()} onDone={pick} onCancel={() => setCreating(false)} /> : null}
      {open && !creating ? (
        <div className="space-y-2 rounded-xl border border-border p-2">
          <Input
            autoFocus aria-label={t("accounts.searchCategory")} placeholder={t("accounts.searchCategory")} value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== "Enter") return
              e.preventDefault()
              if (term && sections[0]) pick(sections[0].rows[0].id)
            }}
          />
          <div className="max-h-64 space-y-2 overflow-y-auto">
            {sections.map((s) => (
              <div key={s.key} role="group" aria-label={s.label}>
                <p className="px-2 py-1 text-xs font-semibold text-text-muted">{s.label}</p>
                {s.rows.map((c) => (
                  <button
                    key={c.id} type="button" aria-pressed={c.id === value} onClick={() => pick(c.id)}
                    className="block w-full rounded-lg px-2 py-2 text-left text-sm text-text outline-none hover:bg-surface-alt focus-visible:bg-surface-alt aria-pressed:font-bold"
                  >
                    {c.name}
                  </button>
                ))}
              </div>
            ))}
            {sections.length === 0 ? <p className="px-2 py-1 text-sm text-text-muted">{t("common.noMatches")}</p> : null}
          </div>
          <button type="button" onClick={() => setCreating(true)} className="flex w-full items-center gap-1.5 rounded-lg px-2 py-2 text-left text-sm font-medium text-accent outline-none hover:bg-surface-alt focus-visible:bg-surface-alt">
            <Plus className="size-4" aria-hidden />
            {t("accounts.newCategory")}
          </button>
        </div>
      ) : null}
    </div>
  )
}
