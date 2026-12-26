import { useState } from "react"
import { useTranslation } from "react-i18next"
import { Loader2, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Label } from "@/components/ui/label"
import { Skeleton } from "@/components/ui/skeleton"
import { DatePicker } from "@/components/ui/date-picker"
import { useCustomerData, useCustomerInterest, useSetGoogleReviewRequested } from "@/hooks/useCustomerData"
import { useCustomerWaterFollowup, useSaveWaterHousehold } from "@/hooks/useCustomers"
import { followUpDateError } from "@/lib/validation/customer"
import { formatDateTime } from "@/lib/formatDate"
import { getIstNow } from "@/lib/ist"
import { HouseholdSection } from "./HouseholdSection"
import { ProblemsSection } from "./ProblemsSection"
import { ProductsSection } from "./ProductsSection"
import { WaterTestsSection } from "./WaterTestsSection"
import { InterestSection } from "./InterestSection"
import { ExistingProductsBlock, OpportunitiesBlock } from "./OpportunitiesBlock"
import type { CustomerData } from "@/services/customerData"
import { TEXTAREA_CLASS, errorText } from "./helpers"

/**
 * Customer detail page's "Customer Data" tab (build-docs/features/customer-data-form.md): four sections that each
 * save on their own, section 5 with the sales opportunities and existing products (customer-opportunities.md), then
 * the recommended solution + follow-up date and the Google review request. Only for the
 * roles that may edit customer data (canEditWaterHousehold); the RPCs check the same.
 */
export function CustomerDataPanel({ customerId, orgId, recommendedSolution }: { customerId: string; orgId: string; recommendedSolution: string | null }) {
  const { t } = useTranslation()
  const query = useCustomerData(customerId)

  if (query.isLoading) {
    return (
      <div className="space-y-3" aria-busy="true">
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-32 w-full rounded-2xl" />
        ))}
      </div>
    )
  }
  if (query.isError || !query.data) {
    return (
      <Card size="default">
        <p role="alert" className="text-sm text-danger">
          {errorText(query.error)}
        </p>
        <Button size="sm" variant="outline" className="mt-2 w-fit" onClick={() => query.refetch()}>
          {t("common.retry")}
        </Button>
      </Card>
    )
  }

  const data = query.data
  return (
    <div className="space-y-3">
      {/* keys reset a section's local form to the saved values after its save comes back */}
      <HouseholdSection key={JSON.stringify(data.household)} customerId={customerId} household={data.household} />
      <ProblemsSection key={`${[...data.problems.selected].sort().join()}|${data.problems.reviewed_at}`} customerId={customerId} data={data} />
      <ProductsSection customerId={customerId} orgId={orgId} data={data} />
      <WaterTestsSection customerId={customerId} orgId={orgId} data={data} />
      <InterestBlocks customerId={customerId} data={data} />
      <ExistingProductsBlock customerId={customerId} data={data} />
      <FollowUpBlock key={recommendedSolution ?? ""} customerId={customerId} recommendedSolution={recommendedSolution} />
      <GoogleReviewRequested customerId={customerId} review={data.google_review} />
    </div>
  )
}

/** Section 5 + the opportunities; loaded on their own so a slow or failed read never hides sections 1-4. */
function InterestBlocks({ customerId, data }: { customerId: string; data: CustomerData }) {
  const { t } = useTranslation()
  const query = useCustomerInterest(customerId)
  if (query.isLoading) return <Skeleton className="h-32 w-full rounded-2xl" aria-busy="true" />
  if (query.isError || !query.data) {
    return (
      <Card size="default">
        <p role="alert" className="text-sm text-danger">
          {errorText(query.error)}
        </p>
        <Button size="sm" variant="outline" className="mt-2 w-fit" onClick={() => query.refetch()}>
          {t("common.retry")}
        </Button>
      </Card>
    )
  }
  return (
    <>
      <InterestSection customerId={customerId} data={data} interest={query.data} />
      <OpportunitiesBlock customerId={customerId} data={data} interest={query.data} />
    </>
  )
}

/** Recommended solution + follow-up date (the existing water follow-up task; same save path as before). */
function FollowUpBlock({ customerId, recommendedSolution }: { customerId: string; recommendedSolution: string | null }) {
  const { t } = useTranslation()
  const followup = useCustomerWaterFollowup(customerId)
  const save = useSaveWaterHousehold()
  const savedDate = followup.data?.dueDate ?? null
  const [solution, setSolution] = useState(recommendedSolution ?? "")
  const [date, setDate] = useState<string | null>(null) // null = untouched, show the saved date
  const shownDate = date ?? savedDate ?? ""
  const today = getIstNow().date
  const dateError = followUpDateError(shownDate || undefined, savedDate, today)
  const solutionDirty = (solution.trim() || null) !== (recommendedSolution || null)
  const dirty = solutionDirty || (shownDate || null) !== savedDate

  const submit = async () => {
    if (dateError) return
    await save.mutateAsync({
      customerId,
      patch: { waterRecommendedSolution: solution.trim() || null },
      profileDirty: solutionDirty,
      followUpDate: shownDate || null,
      savedFollowUpDate: savedDate,
    })
    setDate(null)
  }

  return (
    <Card size="default">
      <section aria-labelledby="cdf-followup" className="space-y-3">
        <h2 id="cdf-followup" className="text-base font-semibold text-text">
          {t("customers.data.followUp.title")}
        </h2>
        <div className="space-y-1.5">
          <Label htmlFor="cdf-solution">{t("customers.detail.recommendedSolution")}</Label>
          <textarea
            id="cdf-solution"
            rows={2}
            maxLength={500}
            placeholder={t("customers.detail.recommendedSolutionPlaceholder")}
            className={TEXTAREA_CLASS}
            value={solution}
            onChange={(e) => setSolution(e.target.value)}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="cdf-followup-date">{t("customers.detail.followUpDate")}</Label>
          <div className="flex items-center gap-1.5">
            <DatePicker id="cdf-followup-date" value={shownDate} min={today} aria-invalid={!!dateError} onChange={setDate} />
            {shownDate ? (
              <Button
                type="button"
                size="icon"
                variant="ghost"
                aria-label={t("customers.detail.clearFollowUpDate")}
                title={t("customers.detail.clearFollowUpDate")}
                onClick={() => setDate("")}
              >
                <X className="size-4" />
              </Button>
            ) : null}
          </div>
          <p className="text-xs text-text-muted">{t("customers.detail.followUpDateHint")}</p>
          {dateError ? (
            <p role="alert" className="text-xs text-danger">
              {t(dateError)}
            </p>
          ) : null}
        </div>
        {save.isError ? (
          <p role="alert" className="text-xs text-danger">
            {errorText(save.error)}
          </p>
        ) : null}
        <div className="flex justify-end">
          <Button size="sm" onClick={submit} disabled={!dirty || !!dateError || save.isPending || followup.isLoading}>
            {save.isPending ? <Loader2 className="size-3.5 animate-spin" /> : t("common.save")}
          </Button>
        </div>
      </section>
    </Card>
  )
}

function GoogleReviewRequested({ customerId, review }: { customerId: string; review: { requested_at: string | null; requested_by_name: string | null } }) {
  const { t } = useTranslation()
  const set = useSetGoogleReviewRequested(customerId)
  return (
    <Card size="default">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="text-sm">
          <p className="font-semibold text-text">{t("customers.data.googleReview.title")}</p>
          <p className="text-xs text-text-muted">
            {review.requested_at
              ? t("customers.data.googleReview.requestedOn", { date: formatDateTime(review.requested_at), name: review.requested_by_name ?? "—" })
              : t("customers.data.googleReview.notRequested")}
          </p>
          {set.isError ? (
            <p role="alert" className="text-xs text-danger">
              {errorText(set.error)}
            </p>
          ) : null}
        </div>
        <Button size="sm" variant={review.requested_at ? "ghost" : "outline"} onClick={() => set.mutate(!review.requested_at)} disabled={set.isPending}>
          {set.isPending ? (
            <Loader2 className="size-3.5 animate-spin" />
          ) : review.requested_at ? (
            t("customers.data.googleReview.clear")
          ) : (
            t("customers.data.googleReview.markRequested")
          )}
        </Button>
      </div>
    </Card>
  )
}
