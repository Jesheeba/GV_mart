import { useState } from "react"
import { useTranslation } from "react-i18next"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { useDeactivateExpenseCategory, useDeleteExpenseCategory, useExpenseCategories, useRenameExpenseCategory } from "@/hooks/useAccountsFollowup"
import { cn } from "@/lib/utils"
import { errorText } from "./accountsFormat"
import { classKeys } from "./accountsLogic"
import { CategoryClassForm } from "./CategoryClassForm"
import { ErrorNote, Loaded } from "./accountsUi"

/** Add / rename / deactivate / delete-if-unused, and each category's group and class. System categories keep their
 * name (locked in the database) but their class can be changed. Categories still on the default class show "Check" first. */
export function ManageCategoriesDialog({ orgId, onClose }: { orgId: string | undefined; onClose: () => void }) {
  const { t } = useTranslation()
  const query = useExpenseCategories(orgId)
  const rename = useRenameExpenseCategory()
  const deactivate = useDeactivateExpenseCategory()
  const remove = useDeleteExpenseCategory()
  /** One thing open at a time: a new category, or one row's name or class. */
  const [open, setOpen] = useState<{ id: string; mode: "name" | "class" } | "new" | null>(null)
  const [name, setName] = useState("")
  const [error, setError] = useState<string | null>(null)
  const busy = rename.isPending || deactivate.isPending || remove.isPending

  async function run(action: Promise<unknown>) {
    setError(null)
    try {
      await action
      setOpen(null)
    } catch (e) {
      setError(errorText(e, t))
    }
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogTitle>{t("accounts.manageCategories")}</DialogTitle>
        <DialogDescription>{t("accounts.manageCategoriesHint")}</DialogDescription>
        {open === "new" ? (
          <CategoryClassForm onDone={() => setOpen(null)} onCancel={() => setOpen(null)} />
        ) : (
          <Button size="sm" variant="outline" className="self-start" onClick={() => setOpen("new")}>{t("accounts.createNewCategory")}</Button>
        )}
        <ErrorNote>{error}</ErrorNote>
        <Loaded query={query}>
          {(categories) => (
            <ul className="space-y-1.5">
              {categories.toSorted((a, b) => Number(!b.is_classified && b.is_active) - Number(!a.is_classified && a.is_active)).map((c) => {
                const mode = open !== "new" && open?.id === c.id ? open.mode : null
                const isStock = c.enum_value === "purchase"
                return (
                  <li key={c.id} className="space-y-2 rounded-xl border border-border px-3 py-2">
                    {mode === "name" ? (
                      <div className="flex flex-wrap gap-1.5">
                        <Input autoFocus aria-label={t("accounts.newCategoryName")} value={name} maxLength={80} onChange={(e) => setName(e.target.value)} className="h-8 min-w-0 flex-1" />
                        <Button size="sm" disabled={busy || !name.trim()} onClick={() => run(rename.mutateAsync({ id: c.id, name: name.trim() }))}>{t("common.save")}</Button>
                        <Button size="sm" variant="ghost" onClick={() => setOpen(null)}>{t("common.cancel")}</Button>
                      </div>
                    ) : (
                      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
                        <div className="min-w-0">
                          <p className={cn("text-sm font-medium text-text", !c.is_active && "text-text-muted line-through")}>
                            {c.name}
                            {c.is_system ? <span className="ml-1.5 text-xs font-normal text-text-muted">({t("accounts.systemCategory")})</span> : null}
                            {!c.is_classified && c.is_active ? <span className="ml-1.5 rounded-full bg-warning/15 px-2 py-0.5 text-xs font-semibold text-warning">{t("accounts.check")}</span> : null}
                          </p>
                          <p className="text-xs text-text-muted">
                            {isStock ? t("accounts.stockTitle") : [`accounts.group.${c.main_group}`, ...classKeys(c)].map((k) => t(k)).join(" · ")}
                          </p>
                        </div>
                        <div className="flex flex-wrap gap-1">
                          {isStock ? null : <Button size="xs" variant="ghost" onClick={() => setOpen({ id: c.id, mode: "class" })}>{t("accounts.changeGroup")}</Button>}
                          {c.is_system ? null : (
                            <>
                              <Button size="xs" variant="ghost" onClick={() => { setName(c.name); setOpen({ id: c.id, mode: "name" }) }}>{t("accounts.rename")}</Button>
                              {c.is_active ? <Button size="xs" variant="ghost" disabled={busy} onClick={() => run(deactivate.mutateAsync(c.id))}>{t("accounts.deactivate")}</Button> : null}
                              <Button size="xs" variant="ghost" disabled={busy} onClick={() => run(remove.mutateAsync(c.id))}>{t("common.delete")}</Button>
                            </>
                          )}
                        </div>
                      </div>
                    )}
                    {mode === "class" ? <CategoryClassForm category={c} onDone={() => setOpen(null)} onCancel={() => setOpen(null)} /> : null}
                  </li>
                )
              })}
            </ul>
          )}
        </Loaded>
      </DialogContent>
    </Dialog>
  )
}
