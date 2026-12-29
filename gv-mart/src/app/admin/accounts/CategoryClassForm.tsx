import { useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { Loader2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { ChoiceSelect } from "@/components/shared/ChoiceSelect"
import { useSetExpenseCategoryClass } from "@/hooks/useAccounts"
import { useCreateExpenseCategory } from "@/hooks/useAccountsFollowup"
import { guardReentry } from "@/lib/async-guard"
import { MAIN_GROUPS, type MainGroup } from "@/services/accounts"
import type { ExpenseCategoryRow } from "@/services/accountsFollowup"
import { errorText } from "./accountsFormat"
import type { ClassOverride } from "./accountsLogic"
import { ClassFields, ErrorNote, Field } from "./accountsUi"

/** Group and class of a category: for a new one (with its name) or an existing one. */
export function CategoryClassForm({ category, initialName = "", onDone, onCancel }: {
  category?: ExpenseCategoryRow; initialName?: string; onDone: (id: string) => void; onCancel: () => void
}) {
  const { t } = useTranslation()
  const create = useCreateExpenseCategory()
  const setClass = useSetExpenseCategoryClass()
  const [name, setName] = useState(initialName)
  const [group, setGroup] = useState<MainGroup | "">(category?.main_group ?? "")
  const [cls, setCls] = useState<ClassOverride>(category ?? { cost_centre: "common", nature: "indirect", behaviour: "fixed" })
  const [error, setError] = useState<string | null>(null)
  const running = useRef(false)
  // Kept when only the second step fails, so trying again does not create the category twice.
  const savedId = useRef(category?.id)
  const idPrefix = `category-${category?.id ?? "new"}`

  const save = () =>
    guardReentry(running, async () => {
      if (!savedId.current && !name.trim()) return setError(t("accounts.errors.categoryName"))
      if (!group || !cls.cost_centre || !cls.nature || !cls.behaviour) return setError(t("accounts.errors.categoryClass"))
      setError(null)
      try {
        savedId.current ??= (await create.mutateAsync(name.trim())).id
        await setClass.mutateAsync({ id: savedId.current, main_group: group, cost_centre: cls.cost_centre, nature: cls.nature, behaviour: cls.behaviour })
        onDone(savedId.current)
      } catch (e) {
        setError(errorText(e, t))
      }
    })

  return (
    <div className="space-y-3 rounded-xl border border-border bg-surface-alt/50 p-3">
      {category ? null : (
        <Field id={`${idPrefix}-name`} label={t("accounts.newCategoryName")}>
          <Input id={`${idPrefix}-name`} autoFocus maxLength={80} value={name} onChange={(e) => setName(e.target.value)} />
        </Field>
      )}
      <ChoiceSelect id={`${idPrefix}-group`} label={t("accounts.classGroup")} value={group} options={MAIN_GROUPS.map((g) => ({ value: g, label: t(`accounts.group.${g}`) }))} onChange={setGroup} />
      <ClassFields idPrefix={idPrefix} value={cls} onChange={setCls} />
      <p className="text-xs text-text-muted">{t("accounts.terms.class.help")}</p>
      <ErrorNote>{error}</ErrorNote>
      <div className="flex justify-end gap-2">
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>{t("common.cancel")}</Button>
        <Button type="button" size="sm" onClick={save} disabled={create.isPending || setClass.isPending}>
          {create.isPending || setClass.isPending ? <Loader2 className="size-4 animate-spin" /> : null}
          {t("common.save")}
        </Button>
      </div>
    </div>
  )
}
