import { useState } from "react"
import { useTranslation } from "react-i18next"
import { useQueryClient } from "@tanstack/react-query"
import { Loader2, Pencil, Plus, Trash2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { DatePicker } from "@/components/ui/date-picker"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { ChoiceSelect } from "@/components/shared/ChoiceSelect"
import { useCustomerPaidService, useRemoveUnit, useSaveProductAnswer, useSaveUnit } from "@/hooks/useCustomerData"
import { productCategoriesHooks } from "@/hooks/useMasters"
import { getIstNow } from "@/lib/ist"
import { formatDate } from "@/lib/formatDate"
import { formatCurrency } from "@/lib/sale-calc"
import { FIELD_W, NO_SPINNER } from "@/lib/fieldWidth"
import { cn } from "@/lib/utils"
import { firstServiceDueError, productNeedError, purchaseDateError } from "@/lib/validation/customerData"
import { variantOptions, type CustomerData, type PurchasedFrom } from "@/services/customerData"
import { DataSection, YesNo } from "./shared"
import { TEXTAREA_CLASS, errorText, numOrNull } from "./helpers"

type Unit = CustomerData["units"][number]
type Answer = CustomerData["answers"][number]
type Category = CustomerData["categories"][number]
const PURCHASED_FROM: readonly PurchasedFrom[] = ["gv_mart", "other_shop", "online"]

/** Section 3: one row per product category — has it (with its units) or not (and whether they need it). */
export function ProductsSection({ customerId, orgId, data }: { customerId: string; orgId: string; data: CustomerData }) {
  const { t } = useTranslation()
  const [unitDialog, setUnitDialog] = useState<{ category: Category; unit: Unit | null } | null>(null)
  const [createOpen, setCreateOpen] = useState(false)

  return (
    <DataSection
      n={3}
      title={t("customers.data.products.title")}
      actions={
        data.can_create_category ? (
          <Button size="sm" variant="outline" onClick={() => setCreateOpen(true)}>
            <Plus className="size-3.5" />
            {t("customers.data.products.createCategory")}
          </Button>
        ) : null
      }
    >
      {data.categories.length === 0 ? <p className="text-sm text-text-muted">{t("customers.data.products.noCategories")}</p> : null}
      <ul className="divide-y divide-border">
        {data.categories.map((c) => (
          <CategoryRow
            key={c.id}
            customerId={customerId}
            category={c}
            answer={data.answers.find((a) => a.category_id === c.id)}
            units={data.units.filter((u) => u.category_id === c.id)}
            onUnit={(unit) => setUnitDialog({ category: c, unit })}
          />
        ))}
      </ul>
      {/* units of a product with no category (old sales): listed so nothing owned is hidden */}
      {data.units.some((u) => !u.category_id) ? (
        <div className="space-y-1">
          <p className="text-sm font-medium text-text">{t("customers.data.products.uncategorised")}</p>
          {data.units.filter((u) => !u.category_id).map((u) => (
            <UnitLine key={u.id} unit={u} />
          ))}
        </div>
      ) : null}
      {unitDialog ? (
        <UnitDialog customerId={customerId} category={unitDialog.category} unit={unitDialog.unit} onClose={() => setUnitDialog(null)} />
      ) : null}
      <CreateCategoryDialog open={createOpen} orgId={orgId} customerId={customerId} onClose={() => setCreateOpen(false)} />
    </DataSection>
  )
}

function CategoryRow({
  customerId,
  category,
  answer,
  units,
  onUnit,
}: {
  customerId: string
  category: Category
  answer: Answer | undefined
  units: Unit[]
  onUnit: (unit: Unit | null) => void
}) {
  const { t } = useTranslation()
  const saveAnswer = useSaveProductAnswer(customerId)
  const remove = useRemoveUnit(customerId)
  const hasIt = units.length > 0 ? true : (answer?.has_it ?? null)

  const answerHas = (v: boolean) => {
    if (v) {
      if (answer?.has_it !== true) saveAnswer.mutate({ categoryId: category.id, hasIt: true, needsIt: null, budget: null, expectedDate: null, variant: null, notes: answer?.notes ?? null })
      onUnit(null)
    } else if (answer?.has_it !== false) {
      saveAnswer.mutate({ categoryId: category.id, hasIt: false, needsIt: null, budget: null, expectedDate: null, variant: null, notes: answer?.notes ?? null })
    }
  }

  return (
    <li className="space-y-2 py-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm font-medium text-text">
          {category.name}
          {!category.is_active ? <span className="ml-1 text-xs text-text-muted">({t("customers.data.problems.inactive")})</span> : null}
        </p>
        <div className="flex items-center gap-2">
          <span className="text-xs text-text-muted">{t("customers.data.products.hasIt")}</span>
          <YesNo
            label={t("customers.data.products.hasItLabel", { name: category.name })}
            value={hasIt}
            disabled={saveAnswer.isPending || (units.length > 0 && hasIt === true)}
            onChange={answerHas}
          />
        </div>
      </div>
      {hasIt ? (
        <div className="space-y-1.5 pl-1">
          {units.map((u) => (
            <UnitLine
              key={u.id}
              unit={u}
              onEdit={() => onUnit(u)}
              onRemove={u.source === "staff" ? () => remove.mutate(u.id) : undefined}
              removing={remove.isPending && remove.variables === u.id}
            />
          ))}
          <Button size="sm" variant="outline" onClick={() => onUnit(null)}>
            <Plus className="size-3.5" />
            {t("customers.data.products.addUnit")}
          </Button>
        </div>
      ) : null}
      {hasIt === false ? <NeedForm customerId={customerId} category={category} answer={answer} key={answer?.answered_at ?? "new"} /> : null}
      {saveAnswer.isError || remove.isError ? (
        <p role="alert" className="text-xs text-danger">
          {errorText(saveAnswer.error ?? remove.error)}
        </p>
      ) : null}
    </li>
  )
}

function UnitLine({ unit, onEdit, onRemove, removing }: { unit: Unit; onEdit?: () => void; onRemove?: () => void; removing?: boolean }) {
  const { t } = useTranslation()
  const title = unit.brand_model || unit.product_name || t("customers.data.products.unitUnnamed")
  const bits = [
    unit.variant,
    unit.purchase_date ? formatDate(unit.purchase_date) : null,
    unit.purchased_from ? t(`customers.data.products.from.${unit.purchased_from}`) : null,
    unit.want_service == null ? null : unit.want_service ? t("customers.data.products.wantsService") : t("customers.data.products.noService"),
  ].filter(Boolean)
  return (
    <div className="flex items-center justify-between gap-2 rounded-lg bg-surface-alt px-3 py-2">
      <div className="min-w-0 text-sm">
        <p className="truncate text-text">
          {title}
          {unit.source === "sale" ? (
            <span className="ml-1.5 rounded bg-primary/10 px-1.5 py-0.5 text-[11px] font-medium text-primary">
              {t("customers.data.products.gvSale", { no: unit.invoice_no ?? "" })}
            </span>
          ) : null}
        </p>
        {bits.length ? <p className="text-xs text-text-muted">{bits.join(" · ")}</p> : null}
      </div>
      <div className="flex shrink-0 gap-1">
        {onEdit ? (
          <Button size="icon" variant="ghost" aria-label={t("common.edit")} title={t("common.edit")} onClick={onEdit}>
            <Pencil className="size-4" />
          </Button>
        ) : null}
        {onRemove ? (
          <Button size="icon" variant="ghost" aria-label={t("common.remove")} title={t("common.remove")} onClick={onRemove} disabled={removing}>
            {removing ? <Loader2 className="size-4 animate-spin" /> : <Trash2 className="size-4" />}
          </Button>
        ) : null}
      </div>
    </div>
  )
}

/** "Do you need it?" and, when yes, budget / expected date / variant / notes. */
function NeedForm({ customerId, category, answer }: { customerId: string; category: Category; answer: Answer | undefined }) {
  const { t } = useTranslation()
  const save = useSaveProductAnswer(customerId)
  const today = getIstNow().date
  const variants = variantOptions(category.name)
  const [needsIt, setNeedsIt] = useState<boolean | null>(answer?.needs_it ?? null)
  const [budget, setBudget] = useState(answer?.budget?.toString() ?? "")
  const [expectedDate, setExpectedDate] = useState(answer?.expected_date ?? "")
  const [variant, setVariant] = useState(answer?.variant ?? "")
  const [notes, setNotes] = useState(answer?.notes ?? "")
  const budgetNum = numOrNull(budget)
  const error = needsIt ? productNeedError({ budget: budgetNum, expectedDate: expectedDate || null, savedDate: answer?.expected_date ?? null }, today) : null

  const submit = () => {
    if (error) return
    save.mutate({
      categoryId: category.id,
      hasIt: false,
      needsIt,
      budget: budgetNum,
      expectedDate: expectedDate || null,
      variant: variant || null,
      notes: notes.trim() || null,
    })
  }

  return (
    <div className="space-y-2 rounded-lg border border-border p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-sm text-text">{t("customers.data.products.needsIt")}</span>
        <YesNo label={t("customers.data.products.needsItLabel", { name: category.name })} value={needsIt} onChange={setNeedsIt} />
      </div>
      {needsIt ? (
        <div className="grid gap-2 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor={`cdf-budget-${category.id}`}>{t("customers.data.products.budget")}</Label>
            <Input
              id={`cdf-budget-${category.id}`}
              type="number"
              inputMode="decimal"
              min={0}
              className={cn(FIELD_W.amount, NO_SPINNER)}
              value={budget}
              onChange={(e) => setBudget(e.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor={`cdf-expected-${category.id}`}>{t("customers.data.products.expectedDate")}</Label>
            <DatePicker id={`cdf-expected-${category.id}`} value={expectedDate} min={today} onChange={setExpectedDate} />
          </div>
          {variants.length ? (
            <ChoiceSelect
              id={`cdf-variant-${category.id}`}
              label={t("customers.data.products.variant")}
              value={variant}
              options={variants.map((v) => ({ value: v, label: v }))}
              onChange={setVariant}
            />
          ) : null}
        </div>
      ) : null}
      <div className="space-y-1.5">
        <Label htmlFor={`cdf-notes-${category.id}`}>{t("customers.data.products.notes")}</Label>
        <textarea id={`cdf-notes-${category.id}`} rows={2} maxLength={500} className={TEXTAREA_CLASS} value={notes} onChange={(e) => setNotes(e.target.value)} />
      </div>
      {error || save.isError ? (
        <p role="alert" className="text-xs text-danger">
          {error ? t(error) : errorText(save.error)}
        </p>
      ) : null}
      {answer?.budget != null && needsIt ? <p className="text-xs text-text-muted">{t("customers.data.products.savedBudget", { amount: formatCurrency(answer.budget) })}</p> : null}
      <div className="flex justify-end">
        <Button size="sm" onClick={submit} disabled={!!error || save.isPending}>
          {save.isPending ? <Loader2 className="size-3.5 animate-spin" /> : t("common.save")}
        </Button>
      </div>
    </div>
  )
}

/** Add or edit a unit. Sale / installation units only take "want service" (their details come from the bill). */
function UnitDialog({ customerId, category, unit, onClose }: { customerId: string; category: Category; unit: Unit | null; onClose: () => void }) {
  const { t } = useTranslation()
  const save = useSaveUnit(customerId)
  const today = getIstNow().date
  const locked = !!unit && unit.source !== "staff"
  const variants = variantOptions(category.name)
  const [brand, setBrand] = useState(unit?.brand_model ?? "")
  const [variant, setVariant] = useState(unit?.variant ?? "")
  const [purchaseDate, setPurchaseDate] = useState(unit?.purchase_date ?? "")
  const [from, setFrom] = useState<PurchasedFrom | "">(unit?.purchased_from ?? "")
  const [wantService, setWantService] = useState<"yes" | "no" | "">(unit?.want_service == null ? "" : unit.want_service ? "yes" : "no")
  const dateError = locked ? null : purchaseDateError(purchaseDate || null, today)
  // Paid service: with no purchase date the schedule needs a first due date from staff (paid-service-schedule.md).
  const paid = useCustomerPaidService(customerId)
  const [firstDue, setFirstDue] = useState(() => paid.data?.units.find((u) => u.unit_id === unit?.id)?.first_service_due ?? "")
  const askFirstDue = !locked && wantService === "yes" && !purchaseDate
  const firstDueError = askFirstDue ? firstServiceDueError(firstDue || null, today) : null

  const submit = async () => {
    if (dateError || firstDueError) return
    await save.mutateAsync({
      unitId: unit?.id ?? null,
      categoryId: category.id,
      brandModel: brand.trim() || null,
      variant: variant || null,
      purchaseDate: purchaseDate || null,
      purchasedFrom: from || null,
      wantService: wantService === "" ? null : wantService === "yes",
      firstServiceDue: askFirstDue ? firstDue || null : null,
    })
    onClose()
  }

  return (
    <Dialog open onOpenChange={(o) => !o && !save.isPending && onClose()}>
      <DialogContent>
        <DialogTitle>{t(unit ? "customers.data.products.editUnitTitle" : "customers.data.products.addUnitTitle", { name: category.name })}</DialogTitle>
        <DialogDescription>
          {locked ? t("customers.data.products.lockedHint", { no: unit?.invoice_no ?? "" }) : t("customers.data.products.unitHint")}
        </DialogDescription>
        <div className="space-y-1.5">
          <Label htmlFor="cdf-unit-brand">{t("customers.data.products.brandModel")}</Label>
          <Input id="cdf-unit-brand" maxLength={80} value={locked ? (unit?.brand_model ?? unit?.product_name ?? "") : brand} disabled={locked} onChange={(e) => setBrand(e.target.value)} />
        </div>
        {variants.length ? (
          <ChoiceSelect
            id="cdf-unit-variant"
            label={t("customers.data.products.variant")}
            value={variant}
            disabled={locked}
            options={variants.map((v) => ({ value: v, label: v }))}
            onChange={setVariant}
          />
        ) : null}
        <div className="space-y-1.5">
          <Label htmlFor="cdf-unit-date">{t("customers.data.products.purchaseDate")}</Label>
          <DatePicker id="cdf-unit-date" value={purchaseDate} max={today} disabled={locked} aria-invalid={!!dateError} onChange={setPurchaseDate} />
          {dateError ? (
            <p role="alert" className="text-xs text-danger">
              {t(dateError)}
            </p>
          ) : null}
        </div>
        <ChoiceSelect
          id="cdf-unit-from"
          label={t("customers.data.products.purchasedFrom")}
          value={from}
          disabled={locked}
          options={PURCHASED_FROM.map((v) => ({ value: v, label: t(`customers.data.products.from.${v}`) }))}
          onChange={setFrom}
        />
        <ChoiceSelect
          id="cdf-unit-service"
          label={t("customers.data.products.wantService")}
          value={wantService}
          options={[
            { value: "yes" as const, label: t("common.yes") },
            { value: "no" as const, label: t("common.no") },
          ]}
          onChange={setWantService}
        />
        {askFirstDue ? (
          <div className="space-y-1.5">
            <Label htmlFor="cdf-unit-first-due">{t("customers.data.products.firstServiceDue")}</Label>
            <DatePicker id="cdf-unit-first-due" value={firstDue} min={today} aria-invalid={!!firstDueError} onChange={setFirstDue} />
            <p className="text-xs text-text-muted">
              {t("customers.data.products.firstServiceDueHint")}
            </p>
            {firstDueError ? (
              <p role="alert" className="text-xs text-danger">
                {t(firstDueError)}
              </p>
            ) : null}
          </div>
        ) : null}
        {save.isError ? (
          <p role="alert" className="text-xs text-danger">
            {errorText(save.error)}
          </p>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" size="sm" onClick={onClose} disabled={save.isPending}>
            {t("common.cancel")}
          </Button>
          <Button size="sm" onClick={submit} disabled={!!dateError || !!firstDueError || save.isPending}>
            {save.isPending ? <Loader2 className="size-3.5 animate-spin" /> : t("common.save")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}

/** Create Product = a new product category (Masters list; master only by RLS). */
function CreateCategoryDialog({ open, orgId, customerId, onClose }: { open: boolean; orgId: string; customerId: string; onClose: () => void }) {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const create = productCategoriesHooks.useCreate()
  const [name, setName] = useState("")
  const trimmed = name.trim()
  const close = () => {
    if (create.isPending) return
    setName("")
    create.reset()
    onClose()
  }
  const submit = async () => {
    if (!trimmed || trimmed.length > 60) return
    await create.mutateAsync({ org_id: orgId, name: trimmed })
    await qc.invalidateQueries({ queryKey: ["customers", "data", customerId] })
    close()
  }
  const duplicate = (create.error as { code?: string } | null)?.code === "23505"
  return (
    <Dialog open={open} onOpenChange={(o) => !o && close()}>
      <DialogContent>
        <DialogTitle>{t("customers.data.products.createCategoryTitle")}</DialogTitle>
        <DialogDescription>{t("customers.data.products.createCategoryHint")}</DialogDescription>
        <div className="space-y-1.5">
          <Label htmlFor="cdf-category-name">{t("customers.data.products.categoryName")}</Label>
          <Input id="cdf-category-name" maxLength={60} value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        {create.isError ? (
          <p role="alert" className="text-xs text-danger">
            {duplicate ? t("customers.data.products.categoryExists") : errorText(create.error)}
          </p>
        ) : null}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" size="sm" onClick={close}>
            {t("common.cancel")}
          </Button>
          <Button size="sm" onClick={submit} disabled={!trimmed || create.isPending}>
            {create.isPending ? <Loader2 className="size-3.5 animate-spin" /> : t("common.save")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
