import { useState } from "react"
import { useTranslation } from "react-i18next"
import { Link } from "react-router-dom"
import { ExternalLink, Loader2 } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { ChoiceSelect } from "@/components/shared/ChoiceSelect"
import { useToast } from "@/components/ui/toast-context"
import { useCustomerPaidService, useMoveToLead } from "@/hooks/useCustomerData"
import { formatDate } from "@/lib/formatDate"
import { getIstNow } from "@/lib/ist"
import { formatCurrency } from "@/lib/sale-calc"
import type { CustomerData } from "@/services/customerData"
import { dueTone, type PaidServiceUnit } from "@/services/paidService"
import { filterOpportunities, type CustomerInterest, type Opportunity, type OpportunityStatus } from "@/services/customerInterest"
import { errorText } from "./helpers"

const STATUS_VARIANT: Record<OpportunityStatus, "info" | "warning" | "success" | "secondary"> = {
  open: "warning",
  moved_to_lead: "info",
  won: "success",
  lost: "secondary",
}

/** Sales Opportunity block: every opportunity (newest first), filter by product, Move to Lead on an open sales one. */
export function OpportunitiesBlock({ customerId, data, interest }: { customerId: string; data: CustomerData; interest: CustomerInterest }) {
  const { t } = useTranslation()
  const [categoryId, setCategoryId] = useState("")
  const categoryName = (id: string) => data.categories.find((c) => c.id === id)?.name ?? t("customers.data.products.uncategorised")
  const usedCategories = [...new Set(interest.opportunities.map((o) => o.category_id))]
  const rows = filterOpportunities(interest.opportunities, categoryId)

  return (
    <Card size="default">
      <section aria-labelledby="cdf-opportunities" className="space-y-3">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <h2 id="cdf-opportunities" className="text-base font-semibold text-text">
            {t("customers.data.opportunities.title")}
          </h2>
          {usedCategories.length > 1 ? (
            <ChoiceSelect
              id="cdf-opportunities-filter"
              label={t("customers.data.opportunities.filter")}
              value={categoryId}
              options={usedCategories.map((id) => ({ value: id, label: categoryName(id) }))}
              onChange={setCategoryId}
              emptyLabel={t("customers.data.opportunities.allProducts")}
              className="w-56"
            />
          ) : null}
        </div>
        {rows.length === 0 ? <p className="text-sm text-text-muted">{t("customers.data.opportunities.empty")}</p> : null}
        <ul className="space-y-2">
          {rows.map((o) => (
            <OpportunityRow
              key={o.id}
              customerId={customerId}
              opp={o}
              name={categoryName(o.category_id) + (o.product_id ? ` – ${interest.products.find((p) => p.id === o.product_id)?.name ?? ""}` : "")}
              canMove={interest.can_move_to_lead}
            />
          ))}
        </ul>
      </section>
    </Card>
  )
}

function OpportunityRow({ customerId, opp, name, canMove }: { customerId: string; opp: Opportunity; name: string; canMove: boolean }) {
  const { t } = useTranslation()
  const { toast } = useToast()
  const move = useMoveToLead(customerId)
  const facts = [
    t(`customers.data.opportunities.type.${opp.type}`),
    t(`customers.data.opportunities.source.${opp.source}`),
    `${t("customers.data.interest.gvPrice")}: ${opp.gv_price != null ? formatCurrency(opp.gv_price) : t("customers.data.interest.noPrice")}`,
    opp.budget != null ? t("customers.data.interest.budgetValue", { amount: formatCurrency(opp.budget) }) : null,
    opp.expected_date ? t("customers.data.interest.whenValue", { date: formatDate(opp.expected_date) }) : null,
    opp.owner_name ? t("customers.data.opportunities.owner", { name: opp.owner_name }) : null,
  ].filter(Boolean)

  const onMove = () =>
    move.mutate(opp.id, {
      onSuccess: (r) => toast.success(t(r.existing ? "customers.data.opportunities.linkedExisting" : "customers.data.opportunities.leadCreated")),
      onError: (e) => toast.error(errorText(e)),
    })

  return (
    <li className="space-y-1 rounded-lg border border-border p-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <p className="min-w-0 text-sm font-medium text-text">{name}</p>
        <Badge variant={STATUS_VARIANT[opp.status]}>{t(`customers.data.opportunities.status.${opp.status}`)}</Badge>
      </div>
      <p className="text-xs text-text-muted">{facts.join(" · ")}</p>
      <p className="text-sm text-text">“{opp.reason}”</p>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs text-text-muted">
          {t("customers.data.opportunities.created", { date: formatDate(opp.created_at) })}
          {opp.closed_at ? ` · ${t("customers.data.opportunities.closed", { date: formatDate(opp.closed_at) })}` : ""}
        </span>
        {opp.lead ? (
          <Button size="sm" variant="outline" nativeButton={false} render={<Link to={`/admin/leads/${opp.lead.id}`} />}>
            <ExternalLink className="size-3.5" />
            {t("customers.data.opportunities.openLead")}
          </Button>
        ) : opp.status === "open" && opp.type === "sales" && canMove ? (
          <Button size="sm" onClick={onMove} disabled={move.isPending}>
            {move.isPending ? <Loader2 className="size-3.5 animate-spin" /> : null}
            {t("customers.data.opportunities.moveToLead")}
          </Button>
        ) : null}
      </div>
    </li>
  )
}

/** Existing Products block: the customer's active units as one flat list. */
export function ExistingProductsBlock({ customerId, data }: { customerId: string; data: CustomerData }) {
  const { t } = useTranslation()
  const categoryName = (id: string | null) => data.categories.find((c) => c.id === id)?.name ?? t("customers.data.products.uncategorised")
  const paid = useCustomerPaidService(customerId)
  const paidOf = (unitId: string) => paid.data?.units.find((p) => p.unit_id === unitId)
  const anyDue = !!paid.data?.units.some((p) => p.status === "due")
  return (
    <Card size="default">
      <section aria-labelledby="cdf-existing" className="space-y-3">
        <h2 id="cdf-existing" className="text-base font-semibold text-text">
          {t("customers.data.existing.title")}
        </h2>
        {data.units.length === 0 ? (
          <p className="text-sm text-text-muted">{t("customers.data.existing.empty")}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs text-text-muted">
                  <th className="py-1 pr-3 font-medium">{t("customers.data.existing.product")}</th>
                  <th className="py-1 pr-3 font-medium">{t("customers.data.products.brandModel")}</th>
                  <th className="py-1 pr-3 font-medium">{t("customers.data.products.purchaseDate")}</th>
                  <th className="py-1 pr-3 font-medium">{t("customers.data.products.purchasedFrom")}</th>
                  <th className="py-1 font-medium">{t("customers.data.existing.paidService")}</th>
                </tr>
              </thead>
              <tbody>
                {data.units.map((u) => (
                  <tr key={u.id} className="border-t border-border">
                    <td className="py-1.5 pr-3 text-text">{u.product_name ?? categoryName(u.category_id)}</td>
                    <td className="py-1.5 pr-3 text-text">{u.brand_model ?? "—"}</td>
                    <td className="py-1.5 pr-3 text-text">{u.purchase_date ? formatDate(u.purchase_date) : "—"}</td>
                    <td className="py-1.5 pr-3 text-text">{u.purchased_from ? t(`customers.data.products.from.${u.purchased_from}`) : "—"}</td>
                    <td className="py-1.5 text-text">
                      {paid.isError ? "—" : paid.isLoading ? <Loader2 className="size-3.5 animate-spin" aria-label={t("common.loading")} /> : <PaidServiceCell unit={paidOf(u.id)} windowDays={paid.data?.window_days ?? 7} />}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {paid.isError ? (
          <p role="alert" className="text-xs text-danger">
            {t("customers.data.existing.paidServiceError")}
          </p>
        ) : null}
        {anyDue ? (
          <Button size="sm" variant="outline" nativeButton={false} render={<Link to={`/admin/service/new?customerId=${customerId}`} />}>
            {t("customers.data.existing.bookService")}
          </Button>
        ) : null}
      </section>
    </Card>
  )
}

/** One unit's paid service: due date (overdue / due soon), or why there is none. */
function PaidServiceCell({ unit, windowDays }: { unit: PaidServiceUnit | undefined; windowDays: number }) {
  const { t } = useTranslation()
  if (!unit) return <>—</>
  if (unit.status !== "due" || !unit.due_date) return <span className="text-text-muted">{t(`customers.data.existing.paidStatus.${unit.status}`)}</span>
  const tone = dueTone(unit.due_date, getIstNow().date, windowDays)
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5">
      {formatDate(unit.due_date)}
      {tone === "later" ? null : <Badge variant={tone === "overdue" ? "danger" : "warning"}>{t(`customers.data.existing.tone.${tone}`)}</Badge>}
    </span>
  )
}
