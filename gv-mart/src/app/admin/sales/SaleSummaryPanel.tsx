import { useTranslation } from "react-i18next"
import { GstModeToggle } from "@/components/shared/GstModeToggle"
import { Card } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import { useSettings } from "@/hooks/useMasters"
import { billBreakdown, formatCurrency, gstModeParts, type GstMode } from "@/lib/sale-calc"
import { amcSubtotal, deliveryCharge, exchangeValue, payableTotal, productBillSubtotal, productSubtotal, spareSubtotal, type SaleCartState } from "./types"

export function SaleSummaryPanel({
  orgId,
  cart,
  discountPercent,
  giftName,
  redeemAmount,
  gstMode,
  onGstModeChange,
}: {
  orgId: string
  cart: SaleCartState
  discountPercent: number
  giftName?: string | null
  /** ₹ value of the referral points about to be redeemed (points * referral_point_value), for a live preview only — create_sale applies this against one designated invoice server-side, so this floor-at-zero preview can undercount by a rounding cent or two, never overcount. */
  redeemAmount?: number
  /** GST extra / included / none for this bill — owned by NewSalePage so it's sent with the sale and saved in the draft. */
  gstMode: GstMode
  onGstModeChange: (mode: GstMode) => void
}) {
  const { t } = useTranslation()
  const { data: settings, isLoading: settingsLoading, isError: settingsError } = useSettings(orgId)
  const gstRate = settings ? Number(settings.gst_rate) : 0
  const { gstInclusive, noGst, rate } = gstModeParts(gstMode, gstRate)

  const spareBill = spareSubtotal(cart) > 0 ? billBreakdown(spareSubtotal(cart), discountPercent, rate, gstInclusive) : null
  // sale-delivery: the delivery charge sits inside the product bill (discount + GST apply), shown as its own line.
  const delivery = deliveryCharge(cart)
  const productBill = productSubtotal(cart) > 0 ? billBreakdown(productBillSubtotal(cart), discountPercent, rate, gstInclusive) : null
  const amcBill = amcSubtotal(cart) > 0 ? billBreakdown(amcSubtotal(cart), discountPercent, rate, gstInclusive) : null
  // old-unit exchange: off the product bill after tax, same as create_sale
  const exchange = productBill ? Math.min(exchangeValue(cart), productBill.total) : 0
  const grandTotal = (spareBill?.total ?? 0) + (productBill?.total ?? 0) + (amcBill?.total ?? 0) - exchange
  const redeemDiscount = Math.min(redeemAmount ?? 0, grandTotal)
  const payable = payableTotal(cart, discountPercent, rate, redeemAmount ?? 0, gstInclusive)

  const bills = [
    { key: "product", label: t("sales.summary.productBill"), bill: productBill },
    { key: "spare", label: t("sales.summary.spareBill"), bill: spareBill },
    { key: "amc", label: t("sales.summary.amcBill"), bill: amcBill },
  ].filter((b) => b.bill)

  return (
    <Card className="sticky top-4 gap-3 px-5">
      <div className="flex flex-wrap items-center justify-between gap-2 px-1">
        <p className="text-sm font-semibold text-text">{t("sales.summary.title")}</p>
        <GstModeToggle value={gstMode} onChange={onGstModeChange} />
      </div>
      {settingsLoading ? (
        <div className="space-y-2 px-1 py-1">
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-2/3" />
          <Skeleton className="h-4 w-1/2" />
        </div>
      ) : settingsError ? (
        <p className="px-1 text-sm text-danger">{t("common.error")}</p>
      ) : bills.length === 0 ? (
        <p className="px-1 text-sm text-text-muted">{t("sales.items.emptyCart")}</p>
      ) : (
        <>
          {bills.map(({ key, label, bill }) => (
            <div key={key} className="space-y-1 border-b border-border px-1 pb-2 last:border-0">
              <p className="text-xs font-medium text-text-muted">{label}</p>
              <div className="flex justify-between text-sm text-text">
                <span>{t("sales.summary.subtotal")}</span>
                <span>{formatCurrency(bill!.subtotal)}</span>
              </div>
              {key === "product" && delivery > 0 ? (
                <div className="flex justify-between text-xs text-text-muted">
                  <span>{t("sales.delivery.inclCharge")}</span>
                  <span>{formatCurrency(delivery)}</span>
                </div>
              ) : null}
              {bill!.discount > 0 ? (
                <div className="flex justify-between text-sm text-danger">
                  <span>{t("sales.summary.discount")}</span>
                  <span>−{formatCurrency(bill!.discount)}</span>
                </div>
              ) : null}
              <div className="flex justify-between text-sm text-text-muted">
                <span>{noGst ? t("sales.gst.notCharged") : t(gstInclusive ? "sales.gst.includedLine" : "sales.summary.gst", { rate: gstRate })}</span>
                <span>{formatCurrency(bill!.gst)}</span>
              </div>
              <div className="flex justify-between text-sm font-semibold text-text">
                <span>{t("sales.summary.total")}</span>
                <span>{formatCurrency(bill!.total)}</span>
              </div>
              {key === "product" && exchange > 0 ? (
                <>
                  <div className="flex justify-between text-sm text-success">
                    <span>{t("exchange.summaryLine")}</span>
                    <span>−{formatCurrency(exchange)}</span>
                  </div>
                  <div className="flex justify-between text-sm font-semibold text-text">
                    <span>{t("exchange.afterExchange")}</span>
                    <span>{formatCurrency(bill!.total - exchange)}</span>
                  </div>
                </>
              ) : null}
            </div>
          ))}
          {bills.length > 1 ? (
            <div className="flex justify-between px-1 text-sm font-bold text-text" aria-live="polite" aria-atomic="true">
              <span>{t("sales.summary.grandTotal")}</span>
              <span>{formatCurrency(grandTotal)}</span>
            </div>
          ) : null}
          {bills.length > 1 ? <p className="px-1 text-xs text-info">{t("sales.summary.twoBillNotice")}</p> : null}
          {giftName ? <p className="px-1 text-xs text-success">{t("sales.summary.giftApplied", { gift: giftName })}</p> : null}
          {redeemDiscount > 0 ? (
            <>
              <div className="flex justify-between px-1 text-sm text-success">
                <span>{t("sales.summary.redeemDiscount")}</span>
                <span>−{formatCurrency(redeemDiscount)}</span>
              </div>
              <div className="flex justify-between px-1 text-sm font-bold text-text" aria-live="polite" aria-atomic="true">
                <span>{t("sales.summary.payable")}</span>
                <span>{formatCurrency(payable)}</span>
              </div>
            </>
          ) : null}
        </>
      )}
    </Card>
  )
}
