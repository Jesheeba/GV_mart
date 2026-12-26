import { useEffect, useMemo, useState } from "react"
import { OldUnitCard } from "@/components/shared/OldUnitCard"
import { invoiceRef } from "@/lib/docRefs"
import { useTranslation } from "react-i18next"
import { useNavigate, useParams } from "react-router-dom"
import { MessageCircle, Printer } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { StatusDot } from "@/components/shared/StatusDot"
import { FullPageError, FullPageLoader } from "@/components/shared/FullPageLoader"
import { useProfile } from "@/hooks/useProfile"
import { useChequesForInvoice, useRecordOldUnitCollection, useTradeInForInvoice, useInvoice, useInvoiceExtras, useOrganization } from "@/hooks/useSales"
import { paymentSummaryParts } from "@/lib/paymentModes"
import { formatCurrency } from "@/lib/sale-calc"
import { formatDate } from "@/lib/formatDate"
import { amountInWords } from "@/lib/amount-in-words"
import { toWhatsappLink } from "@/lib/whatsapp-link"
import { addressLocalityText } from "@/lib/address"
import { RecordPaymentDialog } from "./RecordPaymentDialog"
import { WarrantySerialDialog } from "../amc/WarrantySerialDialog"
import { canEditWarrantySerial, serialsByProduct } from "@/lib/warrantySerial"
import { CancelSaleButton, CancellationBanner, CreditNotePrint } from "./SaleCancellationPanel"
import { useCancellationForBill } from "@/hooks/useSaleCancellations"
import { creditNoteNo } from "@/lib/saleCancellation"
import type { StatusTone } from "@/components/shared/StatusDot"

const PAYMENT_STATUS_TONE: Record<string, StatusTone> = { paid: "success", partial: "warning", due: "danger" }
const CELL = "border border-[#444] p-2 align-top"


export function InvoicePage() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const { id } = useParams<{ id: string }>()
  const { data: profile } = useProfile()
  const orgId = profile?.org_id

  const { data: invoice, isLoading, isError, refetch } = useInvoice(orgId, id)
  const { data: org } = useOrganization(orgId)
  const { data: extras } = useInvoiceExtras(id)
  // serial numbers S4: "SN: …" under each product line (screen + print); office can add/edit on the warranty
  const serials = useMemo(() => serialsByProduct(extras?.warranties ?? []), [extras?.warranties])
  const [editingSerial, setEditingSerial] = useState<{ id: string; serial_no: string | null; productName: string } | null>(null)
  const [recordPaymentOpen, setRecordPaymentOpen] = useState(false)
  const { data: cancellation } = useCancellationForBill(id)
  // payment-modes (2026-12-02): cheques on this bill + their bank status
  const cheques = useChequesForInvoice(id)
  // old-unit exchange (2026-12-04): the old unit taken on this bill; collected at the counter when there's no delivery
  const tradeIn = useTradeInForInvoice(id)
  const recordOldUnit = useRecordOldUnitCollection()
  // sale-cancellation: "Print credit note" swaps the printed page for the credit note, then puts the bill back
  const [printWhat, setPrintWhat] = useState<"invoice" | "creditNote">("invoice")
  useEffect(() => {
    if (printWhat !== "creditNote") return
    const back = () => setPrintWhat("invoice")
    window.addEventListener("afterprint", back, { once: true })
    const frame = requestAnimationFrame(() => window.print())
    return () => {
      cancelAnimationFrame(frame)
      window.removeEventListener("afterprint", back)
    }
  }, [printWhat])

  if (isLoading) return <FullPageLoader label={t("common.loading")} />
  if (isError || !invoice) {
    return <FullPageError message={t("sales.invoice.loadFailed")} onRetry={() => refetch()} retryLabel={t("common.retry")} />
  }
  const paymentDetails = paymentSummaryParts(invoice.payment_method, invoice.txn_id, invoice.payment_description)

  // total - gst is the taxable value in both GST modes (in "Included" mode subtotal - discount still contains the GST).
  // old-unit exchange: total is after the exchange, so add it back to get the taxable value
  const exchange = Number(invoice.exchange_value ?? 0)
  const withoutGst = invoice.total + exchange - invoice.gst
  // gst 0 = a No GST bill (no-gst-bill) or an org rate of 0: either way no GST was charged.
  const gstLabel = t(invoice.gst === 0 ? "sales.gst.notCharged" : invoice.gst_inclusive ? "sales.gst.includedAmount" : "sales.invoice.gstAmount")
  const paymentTone = PAYMENT_STATUS_TONE[invoice.payment_status] ?? "neutral"
  const balanceDue = Math.max(0, invoice.total - invoice.amount_paid)

  // Cost/margin tracking (stage 1) — cost is a snapshot taken at sale time
  // (see _sale_create_line_invoice / create_service_invoice), null when the
  // item had no cost_price set yet. Profit only sums lines with a known
  // cost — a missing cost is surfaced as a count, never folded in as 0
  // (that would silently overstate profit).
  const itemsMissingCost = invoice.invoice_items.filter((it) => it.cost == null).length
  const invoiceProfit = invoice.invoice_items
    .filter((it) => it.cost != null)
    .reduce((sum, it) => sum + (it.qty * it.price - it.discount - it.qty * (it.cost ?? 0)), 0)

  const primaryAddress = invoice.customers?.addresses.find((a) => a.is_primary) ?? invoice.customers?.addresses[0]
  const addressLine = primaryAddress
    ? [addressLocalityText(primaryAddress), primaryAddress.area, primaryAddress.pincode].filter(Boolean).join(", ")
    : ""
  const invoiceNo = invoiceRef(invoice)

  return (
    <div className="mx-auto max-w-3xl space-y-4 pt-2">
      <div className="flex flex-wrap items-center justify-between gap-2 print:hidden">
        <Button type="button" variant="outline" onClick={() => navigate(-1)}>
          {t("sales.newSale.back")}
        </Button>
        <div className="flex flex-wrap items-center gap-2">
          {orgId ? <CancelSaleButton invoice={invoice} orgId={orgId} role={profile?.role} /> : null}
          <Button type="button" variant="outline" onClick={() => window.print()}>
            <Printer className="size-4" />
            {t("sales.invoice.print")}
          </Button>
          <Button
            variant="accent"
            nativeButton={false}
            render={
              <a
                href={toWhatsappLink(
                  invoice.customers?.mobile ?? "",
                  t("sales.invoice.whatsappMessage", { id: invoiceNo, total: formatCurrency(invoice.total) })
                )}
                target="_blank"
                rel="noreferrer"
              />
            }
          >
            <MessageCircle className="size-4" />
            {t("sales.invoice.shareWhatsapp")}
          </Button>
        </div>
      </div>

      {orgId ? (
        <CancellationBanner invoice={invoice} orgId={orgId} role={profile?.role} userId={profile?.id} onPrintCreditNote={() => setPrintWhat("creditNote")} />
      ) : null}
      <CreditNotePrint org={org} invoice={invoice} cancellation={cancellation} visible={printWhat === "creditNote"} />

      {/* Customer-facing printout — matches the shop's standard bill format
          (letterhead + bordered fields table + items table + amount in
          words) rather than the staff-facing card below, which carries
          internal margin/profit data that has no place on a printed bill. */}
      <div className={printWhat === "creditNote" ? "hidden" : "hidden bg-white text-black print:block"}>
        <table className="w-full border-collapse">
          <tbody>
            <tr>
              <td className="p-2 align-top">
                <strong>GSTIN:</strong> {org?.gst_no ?? "—"}
              </td>
              <td className="p-2 text-center align-top">
                <h2 className="m-1 text-xl font-bold">{org?.name ?? t("common.appName")}</h2>
                {org?.address ? <div>{org.address}</div> : null}
                <h3 className="m-1 text-lg font-bold">{t(`sales.invoice.printTitle.${invoice.type}`)}</h3>
              </td>
              <td className="p-2 text-right align-top">
                {invoice.cancelled_at ? `(${t("saleCancel.print.cancelledStamp", { cn: creditNoteNo(cancellation?.credit_note_seq) })})` : "(ORIGINAL)"}
                {org?.phone ? (
                  <>
                    <br />
                    {org.phone}
                  </>
                ) : null}
              </td>
            </tr>
          </tbody>
        </table>

        <table className="mt-2 w-full border-collapse">
          <tbody>
            <tr>
              <td className={`${CELL} w-[55%]`}>
                <b>To:</b> {invoice.customers?.name} - {invoice.customers?.mobile}
                {addressLine ? (
                  <>
                    <br />
                    {addressLine}
                  </>
                ) : null}
                {invoice.customer_gst_no ? (
                  <>
                    <br />
                    <b>GSTIN:</b> {invoice.customer_gst_no}
                  </>
                ) : null}
              </td>
              <td className="p-0 align-top">
                <table className="w-full border-collapse">
                  <tbody>
                    <tr>
                      <td className={CELL}>{t("sales.invoice.paymentMethod")}</td>
                      <td className={CELL}>
                        {invoice.payment_method ? t(`sales.payment.${invoice.payment_method}`) : "—"}
                        {paymentDetails.length ? ` — ${paymentDetails.join(" · ")}` : ""}
                      </td>
                    </tr>
                    <tr>
                      <td className={CELL}>{t("sales.invoice.invoiceNoLabel")}</td>
                      <td className={CELL}>{invoiceNo}</td>
                    </tr>
                    <tr>
                      <td className={CELL}>{t("sales.invoice.dateLabel")}</td>
                      <td className={`${CELL} whitespace-nowrap`}>{formatDate(invoice.created_at)}</td>
                    </tr>
                  </tbody>
                </table>
              </td>
            </tr>
          </tbody>
        </table>

        <table className="mt-2 w-full border-collapse">
          <thead>
            <tr>
              <th className={CELL}>{t("sales.invoice.sno")}</th>
              <th className={CELL}>{t("sales.invoice.description")}</th>
              <th className={CELL}>{t("sales.invoice.qty")}</th>
              <th className={CELL}>{t("sales.invoice.price")}</th>
              <th className={CELL}>{t("sales.invoice.value")}</th>
            </tr>
          </thead>
          <tbody>
            {invoice.invoice_items.map((item, i) => (
              <tr key={item.id}>
                <td className={CELL}>{i + 1}</td>
                <td className={CELL}>
                  {item.itemName} {item.itemCode ? <span className="text-text-muted"> ({item.itemCode})</span> : null}
                  {item.item_type === "product" && serials.get(item.item_id)?.length ? (
                    <div className="text-[11px]">{t("sales.invoice.serials", { list: serials.get(item.item_id)!.join(", ") })}</div>
                  ) : null}
                </td>
                <td className={`${CELL} text-right`}>{item.qty}</td>
                <td className={`${CELL} text-right`}>{item.price.toFixed(2)}</td>
                <td className={`${CELL} text-right`}>{(item.qty * item.price - item.discount).toFixed(2)}</td>
              </tr>
            ))}
            {invoice.delivery_charge > 0 ? (
              <tr>
                <td className={CELL}>{invoice.invoice_items.length + 1}</td>
                <td className={CELL}>{t("sales.invoice.deliveryCharges")}</td>
                <td className={`${CELL} text-right`}>1</td>
                <td className={`${CELL} text-right`}>{invoice.delivery_charge.toFixed(2)}</td>
                <td className={`${CELL} text-right`}>{invoice.delivery_charge.toFixed(2)}</td>
              </tr>
            ) : null}
            <tr>
              <td colSpan={4} className={`${CELL} text-right`}>
                <b>{t("sales.summary.subtotal")}</b>
              </td>
              <td className={`${CELL} text-right`}>
                <b>{invoice.subtotal.toFixed(2)}</b>
              </td>
            </tr>
            {invoice.discount > 0 ? (
              <tr>
                <td colSpan={4} className={`${CELL} text-right`}>
                  {t("sales.summary.discount")}
                </td>
                <td className={`${CELL} text-right`}>−{invoice.discount.toFixed(2)}</td>
              </tr>
            ) : null}
            <tr>
              <td colSpan={4} className={`${CELL} text-right`}>
                {gstLabel}
              </td>
              <td className={`${CELL} text-right`}>{invoice.gst.toFixed(2)}</td>
            </tr>
            {exchange > 0 ? (
              <tr>
                <td colSpan={4} className={`${CELL} text-right`}>
                  {t("exchange.billLine", { description: tradeIn.data?.description ?? "" })}
                </td>
                <td className={`${CELL} text-right`}>−{exchange.toFixed(2)}</td>
              </tr>
            ) : null}
            <tr>
              <td colSpan={4} className={`${CELL} text-right`}>
                <b>{t("sales.invoice.netAmount")}</b>
              </td>
              <td className={`${CELL} text-right`}>
                <b>{invoice.total.toFixed(2)}</b>
              </td>
            </tr>
            <tr>
              <td colSpan={5} className={CELL}>
                <b>{amountInWords(invoice.total)}</b>
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <Card className="gap-4 px-5 print:hidden">
        <div className="flex items-start justify-between border-b border-border px-1 pb-3">
          <div>
            <p className="text-lg font-bold text-text">{org?.name ?? t("common.appName")}</p>
            {org?.gst_no ? <p className="text-xs text-text-muted">{t("sales.invoice.gstNo", { gst: org.gst_no })}</p> : null}
          </div>
          <div className="text-right">
            <p className="text-sm font-semibold text-text">{t("sales.invoice.invoiceNo", { id: invoiceNo })}</p>
            <p className="text-xs text-text-muted">{formatDate(invoice.created_at)}</p>
            {invoice.entered_at && formatDate(invoice.entered_at) !== formatDate(invoice.created_at) ? (
              <p className="text-xs text-text-muted">{t("sales.saleDate.entered", { date: formatDate(invoice.entered_at) })}</p>
            ) : null}
            <p className="text-xs text-text-muted">{t(`sales.invoice.type.${invoice.type}`)}</p>
          </div>
        </div>

        <div className="px-1">
          <p className="text-xs font-medium text-text-muted">{t("sales.invoice.billedTo")}</p>
          <p className="text-sm font-semibold text-text">{invoice.customers?.name}</p>
          <p className="text-sm text-text-muted">{invoice.customers?.mobile}</p>
          {invoice.customer_gst_no ? <p className="text-sm text-text-muted">{t("sales.invoice.customerGst", { gst: invoice.customer_gst_no })}</p> : null}
        </div>

        {invoice.invoice_items.length > 0 ? (
          <div className="overflow-x-auto rounded-subcard border border-border">
            <table className="w-full min-w-[560px] text-sm">
              <thead className="bg-surface-alt text-text-muted">
                <tr>
                  <th className="px-3 py-2 text-left font-medium">{t("sales.invoice.item")}</th>
                  <th className="px-3 py-2 text-right font-medium">{t("sales.invoice.qty")}</th>
                  <th className="px-3 py-2 text-right font-medium">{t("sales.invoice.price")}</th>
                  <th className="px-3 py-2 text-right font-medium">{t("sales.invoice.lineDiscount")}</th>
                  <th className="px-3 py-2 text-right font-medium">{t("sales.invoice.lineTotal")}</th>
                  <th className="px-3 py-2 text-right font-medium">{t("sales.invoice.lineProfit")}</th>
                </tr>
              </thead>
              <tbody>
                {invoice.invoice_items.map((item) => (
                  <tr key={item.id} className="border-t border-border">
                    <td className="px-3 py-2 text-text">
                      {item.itemName} {item.itemCode ? <span className="text-text-muted"> ({item.itemCode})</span> : null}
                      {item.item_type === "product" && serials.get(item.item_id)?.length ? (
                        <div className="text-xs text-text-muted">{t("sales.invoice.serials", { list: serials.get(item.item_id)!.join(", ") })}</div>
                      ) : null}
                    </td>
                    <td className="px-3 py-2 text-right text-text">{item.qty}</td>
                    <td className="px-3 py-2 text-right text-text">{formatCurrency(item.price)}</td>
                    <td className="px-3 py-2 text-right text-text-muted">{item.discount > 0 ? `−${formatCurrency(item.discount)}` : "—"}</td>
                    <td className="px-3 py-2 text-right font-medium text-text">{formatCurrency(item.qty * item.price - item.discount)}</td>
                    <td className="px-3 py-2 text-right text-text-muted">
                      {item.cost != null ? formatCurrency(item.qty * item.price - item.discount - item.qty * item.cost) : t("sales.invoice.costNotSet")}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="px-1 text-sm text-text-muted">{t("sales.invoice.noLineItemsNote")}</p>
        )}

        <div className="ml-auto w-full max-w-64 space-y-1 px-1">
          {invoice.delivery_charge > 0 ? (
            <div className="flex justify-between text-xs text-text-muted">
              <span>{t("sales.invoice.deliveryCharges")}</span>
              <span>{formatCurrency(invoice.delivery_charge)}</span>
            </div>
          ) : null}
          <div className="flex justify-between text-sm text-text">
            <span>{t("sales.summary.subtotal")}</span>
            <span>{formatCurrency(invoice.subtotal)}</span>
          </div>
          {invoice.discount > 0 ? (
            <div className="flex justify-between text-sm text-danger">
              <span>{t("sales.summary.discount")}</span>
              <span>−{formatCurrency(invoice.discount)}</span>
            </div>
          ) : null}
          <div className="flex justify-between text-sm text-text-muted">
            <span>{t("sales.invoice.totalWithoutGst")}</span>
            <span>{formatCurrency(withoutGst)}</span>
          </div>
          <div className="flex justify-between text-sm text-text-muted">
            <span>{gstLabel}</span>
            <span>{formatCurrency(invoice.gst)}</span>
          </div>
          <div className="flex justify-between border-t border-border pt-1 text-base font-bold text-text">
            <span>{t(invoice.gst === 0 ? "sales.summary.total" : "sales.invoice.totalWithGst")}</span>
            <span>{formatCurrency(invoice.total + exchange)}</span>
          </div>
          {exchange > 0 ? (
            <>
              <div className="flex justify-between text-sm text-success">
                <span>{t("exchange.billLine", { description: tradeIn.data?.description ?? "" })}</span>
                <span>−{formatCurrency(exchange)}</span>
              </div>
              <div className="flex justify-between text-sm font-semibold text-text">
                <span>{t("exchange.afterExchange")}</span>
                <span>{formatCurrency(invoice.total)}</span>
              </div>
            </>
          ) : null}
          <div className="flex justify-between text-sm text-text-muted">
            <span>{t("sales.invoice.amountCollected")}</span>
            <span>{formatCurrency(invoice.amount_paid)}</span>
          </div>
          {balanceDue > 0.01 ? (
            <div className="flex justify-between text-sm font-semibold text-warning">
              <span>{t("sales.invoice.balanceDue")}</span>
              <span>{formatCurrency(balanceDue)}</span>
            </div>
          ) : null}
          {invoice.invoice_items.length > 0 ? (
            <div className="flex justify-between border-t border-border pt-1 text-sm font-semibold text-success">
              <span>{t("sales.invoice.profit")}</span>
              <span>{formatCurrency(invoiceProfit)}</span>
            </div>
          ) : null}
        </div>

        {itemsMissingCost > 0 ? (
          <p className="px-1 text-xs text-text-muted">{t("sales.invoice.profitMissingCostNote", { count: itemsMissingCost })}</p>
        ) : null}

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-1 pt-3">
          <div className="text-sm text-text">
            <p>
              {t("sales.invoice.paymentMethod")}: <span className="font-medium">{invoice.payment_method ? t(`sales.payment.${invoice.payment_method}`) : "—"}</span>
            </p>
            {paymentDetails.length ? <p className="text-xs text-text-muted">{paymentDetails.join(" · ")}</p> : null}
            {tradeIn.data ? (
              <div className="mt-2 max-w-md">
                <OldUnitCard
                  unit={tradeIn.data}
                  canAct={!tradeIn.data.delivery_ticket_id && ["master", "sales_admin", "operation_admin"].includes(profile?.role ?? "")}
                  busy={recordOldUnit.isPending}
                  onCollected={() => recordOldUnit.mutate({ tradeInId: tradeIn.data!.id, collected: true })}
                  onKept={(reason) => recordOldUnit.mutate({ tradeInId: tradeIn.data!.id, collected: false, reason })}
                />
                {tradeIn.data.delivery_ticket_id && tradeIn.data.status === "awaiting_collection" ? (
                  <p className="mt-1 text-xs text-text-muted">{t("exchange.collectedOnDelivery")}</p>
                ) : null}
              </div>
            ) : null}
            {(cheques.data ?? []).map((c) => (
              <p key={c.id} className="text-xs">
                <span className="text-text-muted">{t("payment.chequeLine", { no: c.cheque_no, bank: c.bank, amount: formatCurrency(Number(c.amount)) })}</span>{" "}
                <span className={c.status === "cleared" ? "font-medium text-success" : c.status === "bounced" ? "font-medium text-danger" : "font-medium text-warning"}>
                  {t(`payment.chequeStatus.${c.status}`)}
                </span>
                {c.status === "bounced" && c.bounce_reason ? <span className="text-text-muted"> — {c.bounce_reason}</span> : null}
              </p>
            ))}
          </div>
          <div className="flex items-center gap-2">
            <StatusDot tone={paymentTone} label={t(`sales.invoice.paymentStatus.${invoice.payment_status}`)} />
            {invoice.payment_status !== "paid" && !invoice.cancelled_at ? (
              <Button type="button" size="sm" variant="outline" onClick={() => setRecordPaymentOpen(true)}>
                {t("sales.invoice.recordPayment")}
              </Button>
            ) : null}
          </div>
        </div>

        {recordPaymentOpen && orgId ? (
          <RecordPaymentDialog orgId={orgId} invoiceId={invoice.id} remaining={balanceDue} onClose={() => setRecordPaymentOpen(false)} />
        ) : null}

        {invoice.gifts ? (
          <p className="px-1 text-sm text-success">{t("sales.summary.giftApplied", { gift: invoice.gifts.name })}</p>
        ) : null}
      </Card>

      {extras && (extras.warranties.length > 0 || extras.tickets.length > 0 || extras.amcContract) ? (
        <Card className="gap-2 px-5 print:hidden">
          <p className="px-1 text-sm font-semibold text-text">{t("sales.invoice.generatedTitle")}</p>
          {extras.warranties.map((w) => {
            const productName = invoice.invoice_items.find((it) => it.item_id === w.product_id)?.itemName ?? "—"
            return (
              <div key={w.id} className="flex flex-wrap items-center gap-x-2 px-1 text-sm text-text-muted">
                <span>{t("sales.invoice.warrantyLine", { date: formatDate(w.expiry_date) })}</span>
                <span className="text-text">{w.serial_no ? t("sales.invoice.serials", { list: w.serial_no }) : null}</span>
                {canEditWarrantySerial(profile?.role) && !w.voided_at ? (
                  <button type="button" className="text-xs font-semibold text-accent hover:underline" onClick={() => setEditingSerial({ id: w.id, serial_no: w.serial_no, productName })}>
                    {t(w.serial_no ? "amc.serial.editTitle" : "amc.serial.add")}
                  </button>
                ) : null}
              </div>
            )
          })}
          {extras.tickets.map((tk) => (
            <p key={tk.id} className="px-1 text-sm text-text-muted">
              {t("sales.invoice.ticketLine", { status: t(`sales.invoice.ticketStatus.${tk.status}`) })}
            </p>
          ))}
          {extras.amcContract ? (
            <p className="px-1 text-sm text-text-muted">
              {t("sales.invoice.amcLine", {
                plan: (extras.amcContract as { amc_plans: { name: string } | null }).amc_plans?.name ?? "—",
                date: formatDate(extras.amcContract.expiry_date),
              })}
            </p>
          ) : null}
        </Card>
      ) : null}
      {editingSerial ? (
        <WarrantySerialDialog
          warranty={{ ...editingSerial, customerName: invoice.customers?.name ?? "—" }}
          onClose={() => setEditingSerial(null)}
        />
      ) : null}
    </div>
  )
}
