import { useRef, useState } from "react"
import { useTranslation } from "react-i18next"
import { zodResolver } from "@hookform/resolvers/zod"
import { Controller, useForm } from "react-hook-form"
import { Loader2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { DatePicker } from "@/components/ui/date-picker"
import { Input } from "@/components/ui/input"
import { useToast } from "@/components/ui/toast-context"
import { useAccountsExpenses, useUpdateExpense } from "@/hooks/useAccounts"
import { useExpenseCategories } from "@/hooks/useAccountsFollowup"
import { useProfile } from "@/hooks/useProfile"
import { useCreateExpense, useOpenRecurringTasks } from "@/hooks/useReports"
import { guardReentry } from "@/lib/async-guard"
import { getIstNow } from "@/lib/ist"
import { createExpenseSchema, type CreateExpenseFormInput, type CreateExpenseOutput } from "@/lib/validation/reports"
import { BILL_TYPES, type AccountsExpenseLine, type ExpenseClass } from "@/services/accounts"
import { resolveLegacyExpenseCategoryEnum } from "@/services/reportMappers"
import { addDaysIso } from "@/services/reports"
import { errorText } from "./accountsFormat"
import { classKeys, effectiveClass, NO_OVERRIDE, overrideToSave, recentCategoryIds, suggestAsset, type AssetPrefill, type ClassOverride } from "./accountsLogic"
import { CategoryPicker } from "./CategoryPicker"
import { ClassFields, ErrorNote, Field, SidePanel, Term, ViewBillButton } from "./accountsUi"
import { useBillUpload } from "./useBillUpload"

const CATEGORY_ID = "accounts-expense-category"

/** Add an expense, or correct one (`line`). */
export function ExpensePanel({ orgId, line, onClose, onMakeAsset }: {
  orgId: string | undefined; line?: AccountsExpenseLine; onClose: () => void; onMakeAsset: (prefill: AssetPrefill) => void
}) {
  const { t } = useTranslation()
  const { toast } = useToast()
  const { data: profile } = useProfile()
  const today = getIstNow().date
  const { data: categories = [], isError: categoriesFailed, refetch } = useExpenseCategories(orgId)
  const { data: recentLines = [] } = useAccountsExpenses(orgId, { from: addDaysIso(today, -90), to: today })
  const { data: tasks = [] } = useOpenRecurringTasks(orgId)
  const create = useCreateExpense()
  const update = useUpdateExpense()
  const uploadBill = useBillUpload(orgId)

  const form = useForm<CreateExpenseFormInput, unknown, CreateExpenseOutput>({
    resolver: zodResolver(createExpenseSchema),
    defaultValues: line
      ? { categoryId: line.category_id ?? "", amount: line.amount, date: line.date, note: line.note ?? "", recurringTaskId: "" }
      : { categoryId: "", amount: "", date: today, note: "", recurringTaskId: "" },
  })
  const [own, setOwn] = useState<ClassOverride>(line ? { cost_centre: line.own_cost_centre, nature: line.own_nature, behaviour: line.own_behaviour } : NO_OVERRIDE)
  const [showClass, setShowClass] = useState(false)
  const [file, setFile] = useState<File | null>(null)
  const [fileKey, setFileKey] = useState(0)
  const [keptBill, setKeptBill] = useState(line?.bill_path ?? null)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const running = useRef(false)

  const [categoryId, amount, note = "", date] = form.watch(["categoryId", "amount", "note", "date"])
  const category = categories.find((c) => c.id === categoryId)
  const isStock = category?.enum_value === "purchase"
  // An untouched expense keeps the class the report gave it (a staff salary follows the person's role, not the category).
  const base: ExpenseClass | undefined =
    line && category && category.id === line.category_id
      ? {
          cost_centre: line.own_cost_centre ? category.cost_centre : line.cost_centre,
          nature: line.own_nature ? category.nature : line.nature,
          behaviour: line.own_behaviour ? category.behaviour : line.behaviour,
        }
      : category
  const cls = base && effectiveClass(base, own)
  const suggestion = !line && !isStock ? suggestAsset({ note, categoryName: category?.name ?? "", mainGroup: category?.main_group, amount: Number(amount) }) : null
  const errors = form.formState.errors
  const message = (key: string | undefined) => (key ? t(key) : undefined)

  const save = (addAnother: boolean) =>
    form.handleSubmit(
      (v) =>
        guardReentry(running, async () => {
          if (!orgId || !category || !base) return
          setError(null)
          setSaving(true)
          try {
            const billPath = (await uploadBill(file)) ?? keptBill
            const o = overrideToSave(base, own)
            const cleanNote = v.note?.trim() || null
            if (line) {
              await update.mutateAsync({
                id: line.id, categoryId: v.categoryId, amount: v.amount, date: v.date, note: cleanNote,
                costCentre: o.cost_centre, nature: o.nature, behaviour: o.behaviour, billPath,
              })
            } else {
              await create.mutateAsync({
                orgId, category: resolveLegacyExpenseCategoryEnum(category), categoryId: v.categoryId, amount: v.amount, date: v.date, note: cleanNote,
                recurringTaskId: v.recurringTaskId || null, loggedBy: profile?.id ?? null,
                costCentre: o.cost_centre, nature: o.nature, behaviour: o.behaviour, billPath,
              })
            }
            toast.success(t("accounts.expenseSaved"))
            if (!addAnother) return onClose()
            form.reset({ categoryId: "", amount: "", date: v.date, note: "", recurringTaskId: "" })
            setOwn(NO_OVERRIDE)
            setShowClass(false)
            setFile(null)
            setFileKey((k) => k + 1)
            document.getElementById("accounts-expense-amount")?.focus()
          } catch (e) {
            setError(errorText(e, t))
          } finally {
            setSaving(false)
          }
        }),
      (errs) => { if (errs.categoryId && !errs.amount) document.getElementById(CATEGORY_ID)?.focus() }
    )()

  return (
    <SidePanel
      title={t(line ? "accounts.editExpense" : "accounts.addExpense")}
      description={t("accounts.expensePanelHint")}
      onClose={onClose}
      footer={
        <>
          {line ? null : <Button variant="outline" onClick={() => save(true)} disabled={saving || !orgId}>{t("accounts.saveAndAdd")}</Button>}
          <Button onClick={() => save(false)} disabled={saving || !orgId}>
            {saving ? <Loader2 className="size-4 animate-spin" /> : null}
            {t("common.save")}
          </Button>
        </>
      }
    >
      <Field id="accounts-expense-amount" label={t("accounts.amount")} error={message(errors.amount?.message)}>
        <Input
          id="accounts-expense-amount" type="number" inputMode="decimal" min={0} step="0.01" autoFocus
          aria-invalid={errors.amount ? true : undefined} aria-describedby={errors.amount ? "accounts-expense-amount-error" : undefined}
          className="h-12 text-lg font-bold" {...form.register("amount")}
        />
      </Field>

      <Field id={CATEGORY_ID} label={t("accounts.category")} error={message(errors.categoryId?.message)}>
        <Controller
          control={form.control} name="categoryId"
          render={({ field }) => (
            <CategoryPicker
              id={CATEGORY_ID} categories={categories} recentIds={recentCategoryIds(recentLines)} value={field.value} error={errors.categoryId?.message}
              onChange={(id) => { field.onChange(id); form.clearErrors("categoryId"); setOwn(NO_OVERRIDE) }}
            />
          )}
        />
        {categoriesFailed ? <ErrorNote>{t("reports.loadFailed")} <button type="button" className="underline" onClick={() => refetch()}>{t("common.retry")}</button></ErrorNote> : null}
        {isStock ? <p className="text-xs text-text-muted">{t("accounts.stockHint")}</p> : null}
        {cls && !isStock ? (
          <div className="flex flex-wrap items-center gap-x-2 text-sm text-text-muted">
            <Term term="class" label={classKeys(cls).map((k) => t(k)).join(" · ")} />
            <button type="button" aria-expanded={showClass} className="font-medium text-accent underline-offset-2 hover:underline focus-visible:underline" onClick={() => setShowClass((s) => !s)}>
              {t("common.change")}
            </button>
          </div>
        ) : null}
        {showClass && base && !isStock ? <ClassFields idPrefix="accounts-expense" base={base} value={own} onChange={setOwn} /> : null}
      </Field>

      <Field id="accounts-expense-date" label={t("accounts.date")} error={message(errors.date?.message)}>
        <Controller control={form.control} name="date" render={({ field }) => <DatePicker id="accounts-expense-date" value={field.value ?? ""} onChange={field.onChange} className="w-44" />} />
      </Field>

      <Field id="accounts-expense-note" label={t("accounts.note")}>
        <Input id="accounts-expense-note" placeholder={t("accounts.notePlaceholder")} {...form.register("note")} />
      </Field>

      {suggestion ? (
        <div role="status" className="space-y-2 rounded-xl bg-primary/10 px-3.5 py-3 text-sm text-text">
          <p>{t("accounts.spreadHint")}</p>
          <Button
            type="button" size="sm" variant="outline"
            onClick={() => onMakeAsset({ name: note.trim() || category?.name || "", category: suggestion.category, cost: Number(amount) || 0, date, costCentre: cls?.cost_centre ?? "", note: note.trim(), file })}
          >
            {t("accounts.spread")}
          </Button>
        </div>
      ) : null}

      <Field id="accounts-expense-bill" label={t("accounts.billPhoto")}>
        {keptBill && !file ? (
          <div className="flex items-center gap-1">
            <ViewBillButton path={keptBill} />
            <Button type="button" size="xs" variant="ghost" onClick={() => setKeptBill(null)}>{t("accounts.removeBill")}</Button>
          </div>
        ) : null}
        <Input id="accounts-expense-bill" key={fileKey} type="file" accept={BILL_TYPES} onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
      </Field>

      {line ? null : (
        <details className="text-sm">
          <summary className="cursor-pointer font-medium text-text">{t("accounts.more")}</summary>
          <div className="mt-3">
            <Field id="accounts-expense-task" label={t("accounts.linkToTask")}>
              <select
                id="accounts-expense-task" {...form.register("recurringTaskId")}
                className="h-10 w-full rounded-xl border border-border bg-surface px-3 text-sm text-text outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/30"
              >
                <option value="">{t("accounts.noTaskLink")}</option>
                {tasks.map((task) => <option key={task.id} value={task.id}>{task.title} {task.due_date ? `(${task.due_date})` : ""}</option>)}
              </select>
            </Field>
          </div>
        </details>
      )}
      <ErrorNote>{error}</ErrorNote>
    </SidePanel>
  )
}
