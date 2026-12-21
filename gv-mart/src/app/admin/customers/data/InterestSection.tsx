import { useState } from "react"
import { useTranslation } from "react-i18next"
import type { TFunction } from "i18next"
import { Loader2, Pencil, Plus } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { DatePicker } from "@/components/ui/date-picker"
import { ChoiceSelect } from "@/components/shared/ChoiceSelect"
import { useToast } from "@/components/ui/toast-context"
import { useSaveInterest } from "@/hooks/useCustomerData"
import { getIstNow } from "@/lib/ist"
import { formatDate } from "@/lib/formatDate"
import { formatCurrency } from "@/lib/sale-calc"
import { FIELD_W, NO_SPINNER } from "@/lib/fieldWidth"
import { cn } from "@/lib/utils"
import { interestError } from "@/lib/validation/customerData"
import type { CustomerData } from "@/services/customerData"
import { gvPrice, pendingSuggestions, type CustomerInterest, type Interest, type SuggestionReason } from "@/services/customerInterest"
import { DataSection, YesNo } from "./shared"
import { TEXTAREA_CLASS, errorText, numOrNull } from "./helpers"

/** The engine's reasons in words, e.g. "Problem: Hard water · Hardness 800 ppm (limit 1500)". */
function whyText(reasons: SuggestionReason[], t: TFunction): string {
  return reasons
    .map((r) => {
      switch (r.k) {
        case "problem":
          return t("customers.data.interest.why.problem", { name: r.name })
        case "need":
          return t("customers.data.interest.why.need")
        case "tds":
          return t("customers.data.interest.why.tds", { ppm: r.ppm, limit: r.limit })
        case "hardness":
          return t("customers.data.interest.why.hardness", { ppm: r.ppm, limit: r.limit })
        case "hardness_unknown":
          return t("customers.data.interest.why.hardnessUnknown")
      }
    })
    .join(" · ")
}

type Ctx = { customerId: string; data: CustomerData; interest: CustomerInterest }

/** Section 5: the system's suggestions waiting for an answer, then every saved answer; staff can add a product by hand. */
export function InterestSection({ customerId, data, interest }: Ctx) {
  const { t } = useTranslation()
  const [adding, setAdding] = useState(false)
  const categoryName = (id: string) => data.categories.find((c) => c.id === id)?.name ?? t("customers.data.products.uncategorised")
  const pending = pendingSuggestions(interest).sort((a, b) => categoryName(a.category_id).localeCompare(categoryName(b.category_id)))

  return (
    <DataSection
      n={5}
      title={t("customers.data.interest.title")}
      actions={
        <Button size="sm" variant="outline" onClick={() => setAdding(true)} disabled={adding}>
          <Plus className="size-3.5" />
          {t("customers.data.interest.addProduct")}
        </Button>
      }
    >
      <p className="text-xs text-text-muted">{t("customers.data.interest.hint")}</p>
      {adding ? <AddProduct ctx={{ customerId, data, interest }} onClose={() => setAdding(false)} /> : null}
      {pending.length === 0 && interest.interests.length === 0 && !adding ? (
        <p className="text-sm text-text-muted">{t("customers.data.interest.empty")}</p>
      ) : null}
      {pending.length ? (
        <div className="space-y-2">
          <h3 className="text-sm font-semibold text-text">{t("customers.data.interest.suggested")}</h3>
          {pending.map((s) => {
            const need = data.answers.find((a) => a.category_id === s.category_id && a.needs_it)
            return (
              <div key={s.category_id} className="space-y-2 rounded-lg border border-border p-3">
                <div>
                  <p className="text-sm font-medium text-text">{categoryName(s.category_id)}</p>
                  <p className="text-xs text-text-muted">{whyText(s.reasons, t)}</p>
                </div>
                <AnswerForm
                  ctx={{ customerId, data, interest }}
                  categoryId={s.category_id}
                  saved={null}
                  // Section 3 "needs it": its budget and date start the answer; staff add the reason
                  initial={need ? { wants: true, budget: need.budget, expectedDate: need.expected_date } : null}
                />
              </div>
            )
          })}
        </div>
      ) : null}
      {interest.interests.length ? (
        <div className="space-y-2">
          <h3 className="text-sm font-semibold text-text">{t("customers.data.interest.answered")}</h3>
          {interest.interests.map((i) => (
            <AnsweredRow key={`${i.id}|${i.answered_at}`} ctx={{ customerId, data, interest }} item={i} categoryName={categoryName(i.category_id)} />
          ))}
        </div>
      ) : null}
    </DataSection>
  )
}

function PriceLine({ price }: { price: number | null }) {
  const { t } = useTranslation()
  return (
    <span className="text-xs text-text-muted">
      {t("customers.data.interest.gvPrice")}: {price != null ? formatCurrency(price) : t("customers.data.interest.noPrice")}
    </span>
  )
}

function AnsweredRow({ ctx, item, categoryName }: { ctx: Ctx; item: Interest; categoryName: string }) {
  const { t } = useTranslation()
  const [editing, setEditing] = useState(false)
  const productName = ctx.interest.products.find((p) => p.id === item.product_id)?.name
  const opp = ctx.interest.opportunities.find(
    (o) => o.type === "sales" && o.category_id === item.category_id && o.product_id === item.product_id && (o.status === "open" || o.status === "moved_to_lead")
  )
  return (
    <div className="space-y-1.5 rounded-lg border border-border p-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-sm font-medium text-text">
            {categoryName}
            {productName ? ` – ${productName}` : ""}
          </p>
          <p className="text-xs text-text-muted">{item.reasons.length ? whyText(item.reasons, t) : t("customers.data.interest.why.manual")}</p>
        </div>
        <div className="flex items-center gap-1.5">
          <Badge variant={item.wants ? "success" : "secondary"}>{item.wants ? t("common.yes") : t("common.no")}</Badge>
          {opp ? <Badge variant="info">{t(`customers.data.opportunities.status.${opp.status}`)}</Badge> : null}
          {!editing ? (
            <Button size="icon-sm" variant="ghost" aria-label={t("customers.data.interest.editAnswer", { name: categoryName })} onClick={() => setEditing(true)}>
              <Pencil className="size-3.5" />
            </Button>
          ) : null}
        </div>
      </div>
      <div className="flex flex-wrap gap-x-4 gap-y-0.5">
        <PriceLine price={gvPrice(ctx.interest.products, item.product_id)} />
        {item.budget != null ? <span className="text-xs text-text-muted">{t("customers.data.interest.budgetValue", { amount: formatCurrency(item.budget) })}</span> : null}
        {item.expected_date ? <span className="text-xs text-text-muted">{t("customers.data.interest.whenValue", { date: formatDate(item.expected_date) })}</span> : null}
      </div>
      <p className="text-sm text-text">“{item.reason}”</p>
      {editing ? (
        <AnswerForm
          ctx={ctx}
          categoryId={item.category_id}
          saved={item}
          initial={{ wants: item.wants, budget: item.budget, expectedDate: item.expected_date }}
          onDone={() => setEditing(false)}
        />
      ) : null}
    </div>
  )
}

/** "Add product": any active category (and product), answered like a suggestion; saved with source "manual". */
function AddProduct({ ctx, onClose }: { ctx: Ctx; onClose: () => void }) {
  const { t } = useTranslation()
  const [categoryId, setCategoryId] = useState("")
  const categories = ctx.data.categories.filter((c) => c.is_active)
  return (
    <div className="space-y-2 rounded-lg border border-dashed border-border p-3">
      <ChoiceSelect
        id="cdf-interest-category"
        label={t("customers.data.interest.category")}
        value={categoryId}
        options={categories.map((c) => ({ value: c.id, label: c.name }))}
        onChange={setCategoryId}
      />
      {categoryId ? <AnswerForm key={categoryId} ctx={ctx} categoryId={categoryId} saved={null} initial={null} onDone={onClose} /> : null}
      <div className="flex justify-end">
        <Button size="sm" variant="ghost" onClick={onClose}>
          {t("common.cancel")}
        </Button>
      </div>
    </div>
  )
}

/** Yes / No, the customer's reason (mandatory for both), budget, and "when" for a Yes. The product is chosen only once. */
function AnswerForm({
  ctx,
  categoryId,
  saved,
  initial,
  onDone,
}: {
  ctx: Ctx
  categoryId: string
  saved: Interest | null
  initial: { wants: boolean; budget: number | null; expectedDate: string | null } | null
  onDone?: () => void
}) {
  const { t } = useTranslation()
  const { toast } = useToast()
  const save = useSaveInterest(ctx.customerId)
  const today = getIstNow().date
  const products = ctx.interest.products.filter((p) => p.category_id === categoryId && p.is_active)
  const id = `${categoryId}-${saved?.id ?? "new"}`
  const [productId, setProductId] = useState(saved?.product_id ?? "")
  const [wants, setWants] = useState<boolean | null>(initial?.wants ?? null)
  const [reason, setReason] = useState(saved?.reason ?? "")
  const [budget, setBudget] = useState(initial?.budget?.toString() ?? "")
  // a pre-filled date that has already passed is dropped rather than shown as an error
  const [expectedDate, setExpectedDate] = useState(initial?.expectedDate && (saved || initial.expectedDate >= today) ? initial.expectedDate : "")
  const budgetNum = numOrNull(budget)
  const error = interestError({ wants, reason, budget: budgetNum, expectedDate: expectedDate || null, savedDate: saved?.expected_date ?? null }, today)
  const [showError, setShowError] = useState(false)

  const submit = () => {
    if (error || wants === null) {
      setShowError(true)
      return
    }
    save.mutate(
      { categoryId, productId: productId || null, wants, reason, budget: budgetNum, expectedDate: expectedDate || null },
      {
        onSuccess: (r) => {
          if (!wants && r.opportunity_status === "moved_to_lead") toast.info(t("customers.data.interest.stillWithLead"))
          onDone?.()
        },
      }
    )
  }

  return (
    <div className="space-y-2">
      {saved ? null : products.length ? (
        <ChoiceSelect
          id={`cdf-interest-product-${id}`}
          label={t("customers.data.interest.product")}
          value={productId}
          options={products.map((p) => ({ value: p.id, label: p.name }))}
          onChange={setProductId}
          emptyLabel={t("customers.data.interest.anyProduct")}
        />
      ) : null}
      {saved ? null : <PriceLine price={gvPrice(ctx.interest.products, productId || null)} />}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-sm text-text">{t("customers.data.interest.wants")}</span>
        <YesNo label={t("customers.data.interest.wants")} value={wants} onChange={setWants} />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor={`cdf-interest-reason-${id}`}>{t("customers.data.interest.reason")}</Label>
        <textarea
          id={`cdf-interest-reason-${id}`}
          rows={2}
          maxLength={500}
          required
          placeholder={t("customers.data.interest.reasonPlaceholder")}
          className={TEXTAREA_CLASS}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor={`cdf-interest-budget-${id}`}>{t("customers.data.products.budget")}</Label>
          <Input
            id={`cdf-interest-budget-${id}`}
            type="number"
            inputMode="decimal"
            min={0}
            className={cn(FIELD_W.amount, NO_SPINNER)}
            value={budget}
            onChange={(e) => setBudget(e.target.value)}
          />
        </div>
        {wants ? (
          <div className="space-y-1.5">
            <Label htmlFor={`cdf-interest-when-${id}`}>{t("customers.data.interest.when")}</Label>
            <DatePicker id={`cdf-interest-when-${id}`} value={expectedDate} min={today} onChange={setExpectedDate} />
          </div>
        ) : null}
      </div>
      {(showError && error) || save.isError ? (
        <p role="alert" className="text-xs text-danger">
          {showError && error ? t(error) : errorText(save.error)}
        </p>
      ) : null}
      <div className="flex justify-end gap-1.5">
        {onDone && saved ? (
          <Button size="sm" variant="ghost" onClick={onDone}>
            {t("common.cancel")}
          </Button>
        ) : null}
        <Button size="sm" onClick={submit} disabled={save.isPending}>
          {save.isPending ? <Loader2 className="size-3.5 animate-spin" /> : t("common.save")}
        </Button>
      </div>
    </div>
  )
}
