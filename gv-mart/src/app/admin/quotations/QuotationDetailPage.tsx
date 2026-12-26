import { useState } from "react"
import { useTranslation } from "react-i18next"
import { Link, useNavigate, useParams } from "react-router-dom"
import { MessageCircle, Printer } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { StatusDot, type StatusTone } from "@/components/shared/StatusDot"
import { QuotePrintSheet } from "@/components/shared/QuotePrintSheet"
import { FullPageError, FullPageLoader } from "@/components/shared/FullPageLoader"
import { useProfile } from "@/hooks/useProfile"
import { useMarkQuotationLost, useQuotation, useQuotationRevisions } from "@/hooks/useQuotations"
import { useOrganization } from "@/hooks/useSales"
import { billBreakdown, formatCurrency } from "@/lib/sale-calc"
import { useSettings } from "@/hooks/useMasters"
import { formatDate } from "@/lib/formatDate"
import type { LineDetails, QuoteContent } from "@/lib/quoteBuilder"
import { toWhatsappLink } from "@/lib/whatsapp-link"
import { QuotationOriginBadge } from "./QuotationBadges"

const STATUS_TONE: Record<string, StatusTone> = { open: "info", converted: "success", lost: "danger" }

export function QuotationDetailPage() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const { id } = useParams<{ id: string }>()
  const { data: profile } = useProfile()
  const orgId = profile?.org_id

  const { data: quotation, isLoading, isError, refetch } = useQuotation(orgId, id)
  const { data: org } = useOrganization(orgId)
  const { data: settings } = useSettings(orgId)
  const markLost = useMarkQuotationLost()
  const [lostReason, setLostReason] = useState("")
  const [showLostForm, setShowLostForm] = useState(false)
  const revisions = useQuotationRevisions(id)

  if (isLoading) return <FullPageLoader label={t("common.loading")} />
  if (isError || !quotation) {
    return <FullPageError message={t("quotations.error.loadFailed")} onRetry={() => refetch()} retryLabel={t("common.retry")} />
  }

  // quote-line-pricing: a bill line needs a real catalogue item (the DB refuses the conversion too).
  const hasQuoteOnly = quotation.quotation_items.some((it) => it.item_id === null)
  const quotationNo = quotation.id.slice(0, 8).toUpperCase()
  const discount = Number(quotation.discount_amount) || 0
  // GST (2026-11-26): null = quotation made before the GST switch existed —
  // shown exactly as before (no GST lines). Uses today's org rate; a quote is
  // an estimate and create_sale recomputes at the rate in force when billed.
  const gstRate = settings ? Number(settings.gst_rate) : 0
  const gstBill = quotation.gst_inclusive === null ? null : billBreakdown(quotation.total, 0, quotation.no_gst ? 0 : gstRate, quotation.gst_inclusive)
  const payable = gstBill ? gstBill.total : quotation.total

  return (
    <div className="mx-auto max-w-2xl space-y-4 pt-2">
      <div className="flex items-center justify-between print:hidden">
        <Button type="button" variant="outline" onClick={() => navigate(-1)}>
          {t("sales.newSale.back")}
        </Button>
        <div className="flex items-center gap-2">
          <Button type="button" variant="outline" onClick={() => window.print()}>
            <Printer className="size-4" />
            {t("quotations.print")}
          </Button>
          {quotation.customers?.mobile ? (
            <Button
              variant="accent"
              nativeButton={false}
              render={
                <a
                  href={toWhatsappLink(
                    quotation.customers.mobile,
                    t("quotations.whatsappMessage", { id: quotationNo, total: formatCurrency(payable) })
                  )}
                  target="_blank"
                  rel="noreferrer"
                />
              }
            >
              <MessageCircle className="size-4" />
              {t("quotations.shareWhatsapp")}
            </Button>
          ) : null}
        </div>
      </div>

      {/* What the customer gets: on screen, printed and in the editor's preview it is the same sheet. */}
      <Card className="gap-4 px-5 print:border-0 print:p-0 print:shadow-none">
        <div className="overflow-x-auto print:overflow-visible">
          <div className="min-w-[440px] print:min-w-0">
            <QuotePrintSheet
              org={org}
              quotationNo={quotationNo}
              date={quotation.created_at}
              validUntil={quotation.valid_until}
              customer={quotation.customers ?? quotation.leads}
              lines={quotation.quotation_items.map((it) => ({ key: it.id, name: it.itemName, itemCode: it.itemCode, qty: it.qty, price: Number(it.price), details: (it.details ?? {}) as LineDetails }))}
              content={(quotation.content ?? {}) as QuoteContent}
              discount={discount}
              gst={{ rate: gstRate, inclusive: quotation.gst_inclusive, none: !!quotation.no_gst }}
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-1 pt-3 print:hidden">
          <StatusDot tone={STATUS_TONE[quotation.status] ?? "neutral"} label={t(`quotations.status.${quotation.status}`)} />
          <QuotationOriginBadge leadName={quotation.leads?.name ?? null} />
          {discount > 0 && quotation.discount_reason ? <p className="text-sm text-text-muted">{t("quotations.discount.label")}: {quotation.discount_reason}</p> : null}
          {quotation.lost_reason ? <p className="text-sm text-danger">{t("quotations.lostReasonLabel")}: {quotation.lost_reason}</p> : null}
        </div>
      </Card>

      {quotation.status === "open" ? (
        <div className="space-y-3 print:hidden">
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="accent" disabled={hasQuoteOnly} aria-describedby={hasQuoteOnly ? "quote-only-note" : undefined} onClick={() => navigate(`/admin/sales/new?fromQuotation=${quotation.id}`)}>
              {t("quotations.convertButton")}
            </Button>
            <Button type="button" variant="outline" onClick={() => setShowLostForm((v) => !v)}>
              {t("quotations.markLostButton")}
            </Button>
            <Button type="button" variant="outline" onClick={() => navigate(`/admin/quotations/${quotation.id}/edit`)}>
              {t("quotations.editButton")}
            </Button>
          </div>
          {hasQuoteOnly ? (
            <p id="quote-only-note" className="px-1 text-sm text-text-muted">
              {t("quotations.quoteOnlyNote")}{" "}
              <Link className="font-medium text-accent hover:underline" to={`/admin/quotations/${quotation.id}/edit`}>{t("quotations.builder.matchNow")}</Link>
            </p>
          ) : null}
          {showLostForm ? (
            <Card className="gap-2 px-5">
              <Input value={lostReason} onChange={(e) => setLostReason(e.target.value)} placeholder={t("quotations.lostReasonPlaceholder")} />
              <Button
                type="button"
                variant="destructive"
                size="sm"
                disabled={!lostReason.trim() || markLost.isPending}
                onClick={() => markLost.mutate({ id: quotation.id, reason: lostReason })}
              >
                {t("quotations.confirmLost")}
              </Button>
            </Card>
          ) : null}
        </div>
      ) : null}

      {revisions.data && revisions.data.length > 0 ? (
        <Card className="gap-2 px-5 print:hidden">
          <p className="px-1 text-sm font-semibold text-text">{t("quotations.history.title")}</p>
          <ul className="space-y-2 px-1">
            {revisions.data.map((r) => (
              <li key={r.id} className="rounded-xl border border-border px-3.5 py-2.5 text-sm">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="font-medium text-text">
                    {formatCurrency(r.old_total)} → {formatCurrency(r.new_total)}
                    {r.new_discount !== r.old_discount ? (
                      <span className="ml-2 text-xs font-normal text-text-muted">
                        {t("quotations.history.discountChange", { from: formatCurrency(r.old_discount), to: formatCurrency(r.new_discount) })}
                      </span>
                    ) : null}
                  </span>
                  <span className="text-xs text-text-muted">
                    {formatDate(r.edited_at)} · {r.editor?.full_name ?? t("quotations.history.unknownEditor")}
                  </span>
                </div>
                <p className="text-xs text-text-muted">{r.reason}</p>
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
    </div>
  )
}
