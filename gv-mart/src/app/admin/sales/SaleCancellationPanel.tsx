import { useState } from "react"
import { useTranslation } from "react-i18next"
import { Link } from "react-router-dom"
import { Ban, Loader2, Printer, Undo2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { useApproveSaleCancellation, useCancellationForBill, useRejectSaleCancellation, useRequestSaleCancellation, useSaleBills } from "@/hooks/useSaleCancellations"
import { formatCurrency } from "@/lib/sale-calc"
import { formatDate } from "@/lib/formatDate"
import { amountInWords } from "@/lib/amount-in-words"
import { creditNoteNo, fromDeductions } from "@/lib/saleCancellation"
import { toAddressOptions, type SaleCancellationRow } from "@/services/saleCancellations"
import type { InvoiceDetail } from "@/services/sales"
import type { Enums } from "@/types/database"
import { CancellationForm } from "@/app/admin/returns/CancellationForm"
import { rpcMessage } from "@/lib/saleCancellation"
import { ApproveCancellationDialog } from "@/app/admin/returns/ApproveCancellationDialog"

type Role = Enums<"user_role"> | undefined
const canAsk = (role: Role) => role === "master" || role === "sales_admin"
const SALE_TYPES = new Set(["product", "spare", "amc"])

/** Header button: sales admin asks the master; the master cancels and records the refund in one go. */
export function CancelSaleButton({ invoice, orgId, role }: { invoice: InvoiceDetail; orgId: string; role: Role }) {
  const { t } = useTranslation()
  const current = useCancellationForBill(invoice.id)
  const bills = useSaleBills(orgId, invoice.customer_id, invoice.created_at)
  const request = useRequestSaleCancellation()
  const approve = useApproveSaleCancellation()
  const [open, setOpen] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // a master's request that saved but whose approval failed: retry the approval only, never a second request
  const [createdId, setCreatedId] = useState<string | null>(null)
  const isMaster = role === "master"

  if (!canAsk(role) || !SALE_TYPES.has(invoice.type) || invoice.cancelled_at || current.isLoading || current.data?.status === "requested") return null

  const saleBills = bills.data ?? []
  return (
    <>
      <Button type="button" variant="outline" onClick={() => setOpen(true)} disabled={bills.isLoading}>
        <Undo2 className="size-4" />
        {t("saleCancel.button")}
      </Button>
      {open ? (
        <CancellationForm
          mode="request"
          orgId={orgId}
          bills={saleBills}
          addresses={toAddressOptions(invoice.customers?.addresses ?? [])}
          withRefund={isMaster}
          hasGift={saleBills.some((b) => b.gift_id)}
          pending={request.isPending || approve.isPending}
          error={error}
          onClose={() => {
            setOpen(false)
            setError(null)
          }}
          onSubmit={async (v) => {
            setError(null)
            let id = createdId
            try {
              if (!id) {
                id = await request.mutateAsync({ invoiceId: invoice.id, reason: v.reason, deductions: v.deductions, pickup: v.pickup })
                setCreatedId(id)
              }
            } catch (e) {
              setError(rpcMessage(e, t("common.actionFailed")))
              return
            }
            if (!isMaster || !v.refund) {
              setOpen(false)
              return
            }
            try {
              await approve.mutateAsync({
                id,
                deductions: v.deductions,
                refundMethod: v.refund.method,
                refundReference: v.refund.reference,
                giftReturned: v.refund.giftReturned,
                pickup: v.pickup,
              })
              setOpen(false)
            } catch (e) {
              setError(t("saleCancel.savedNotApproved", { message: rpcMessage(e, t("common.actionFailed")) }))
            }
          }}
        />
      ) : null}
    </>
  )
}

/** Under the header: waiting for the master / cancelled with its credit note / last request rejected. */
export function CancellationBanner({
  invoice,
  orgId,
  role,
  userId,
  onPrintCreditNote,
}: {
  invoice: InvoiceDetail
  orgId: string
  role: Role
  userId: string | undefined
  onPrintCreditNote: () => void
}) {
  const { t } = useTranslation()
  const { data: c } = useCancellationForBill(invoice.id)
  const reject = useRejectSaleCancellation()
  const [approving, setApproving] = useState(false)
  const [rejecting, setRejecting] = useState(false)
  const [rejectReason, setRejectReason] = useState("")
  const [error, setError] = useState<string | null>(null)

  if (!c) return null

  if (c.status === "rejected" && !invoice.cancelled_at) {
    return (
      <p className="rounded-xl border border-border bg-surface-alt px-4 py-2 text-xs text-text-muted print:hidden">
        {t("saleCancel.lastRejected", { reason: c.reject_reason ?? "—", date: formatDate(c.decided_at ?? c.requested_at) })}
      </p>
    )
  }

  if (c.status === "requested") {
    const isMaster = role === "master"
    const isRequester = !!userId && c.requested_by === userId
    return (
      <Card className="gap-2 border-warning/50 bg-warning/5 px-4 print:hidden" role="status">
        <p className="text-sm font-semibold text-text">{t("saleCancel.pendingTitle")}</p>
        <p className="text-sm text-text">{t("saleCancel.pendingBody", { date: formatDate(c.requested_at), reason: c.reason })}</p>
        {!isMaster ? <p className="text-xs text-text-muted">{t("saleCancel.pendingWaiting")}</p> : null}
        {rejecting ? (
          <div className="flex flex-wrap items-center gap-2">
            <Input
              aria-label={t("saleCancel.rejectReason")}
              placeholder={t(isMaster ? "saleCancel.rejectReason" : "saleCancel.withdrawReason")}
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
              className="min-w-0 flex-1"
            />
            <Button type="button" size="sm" variant="ghost" onClick={() => setRejecting(false)} disabled={reject.isPending}>
              {t("common.cancel")}
            </Button>
            <Button
              type="button"
              size="sm"
              variant="destructive"
              disabled={!rejectReason.trim() || reject.isPending}
              onClick={() =>
                reject.mutate(
                  { id: c.id, reason: rejectReason.trim() },
                  { onSuccess: () => setRejecting(false), onError: (e) => setError(rpcMessage(e, t("common.actionFailed"))) }
                )
              }
            >
              {reject.isPending ? <Loader2 className="size-3.5 animate-spin" /> : t("common.confirm")}
            </Button>
          </div>
        ) : (
          <div className="flex flex-wrap gap-2">
            {isMaster ? (
              <Button type="button" size="sm" onClick={() => setApproving(true)}>
                {t("saleCancel.review")}
              </Button>
            ) : null}
            {isMaster || isRequester ? (
              <Button type="button" size="sm" variant="outline" onClick={() => setRejecting(true)}>
                {t(isMaster ? "saleCancel.reject" : "saleCancel.withdraw")}
              </Button>
            ) : null}
          </div>
        )}
        {error ? (
          <p role="alert" className="text-xs text-danger">
            {error}
          </p>
        ) : null}
        {approving ? <ApproveCancellationDialog orgId={orgId} cancellation={c} onClose={() => setApproving(false)} /> : null}
      </Card>
    )
  }

  // approved
  const deductions = fromDeductions(c.deductions)
  return (
    <Card className="gap-2 border-danger/50 bg-danger/5 px-4 print:hidden" role="status">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="flex items-center gap-2 text-base font-bold text-danger">
          <Ban className="size-5" />
          {t("saleCancel.cancelledTitle", { cn: creditNoteNo(c.credit_note_seq) })}
        </p>
        <Button type="button" size="sm" variant="outline" onClick={onPrintCreditNote}>
          <Printer className="size-4" />
          {t("saleCancel.printCreditNote")}
        </Button>
      </div>
      <p className="text-sm text-text">{t("saleCancel.cancelledBody", { date: formatDate(c.decided_at ?? c.requested_at), reason: c.reason })}</p>
      <div className="grid grid-cols-1 gap-x-6 gap-y-0.5 text-sm sm:grid-cols-2">
        <p className="flex justify-between">
          <span className="text-text-muted">{t("saleCancel.refundToCustomer")}</span>
          <span className="font-semibold tabular-nums">{formatCurrency(c.refund_amount ?? 0)}</span>
        </p>
        {c.refund_method ? (
          <p className="flex justify-between">
            <span className="text-text-muted">{t("saleCancel.refundMethod")}</span>
            <span>
              {t(`sales.payment.${c.refund_method}`)}
              {c.refund_reference ? ` · ${c.refund_reference}` : ""}
            </span>
          </p>
        ) : null}
        {(c.deduction_total ?? 0) > 0 ? (
          <p className="flex justify-between">
            <span className="text-text-muted">{t("saleCancel.deductionsKept")}</span>
            <span className="tabular-nums">{formatCurrency(c.deduction_total ?? 0)}</span>
          </p>
        ) : null}
        {(c.written_off ?? 0) > 0 ? (
          <p className="flex justify-between">
            <span className="text-text-muted">{t("saleCancel.writtenOff")}</span>
            <span className="tabular-nums">{formatCurrency(c.written_off ?? 0)}</span>
          </p>
        ) : null}
      </div>
      {deductions.length > 0 ? (
        <ul className="list-disc pl-5 text-xs text-text-muted">
          {deductions.map((d, i) => (
            <li key={i}>
              {d.type ? t(`saleCancel.deductionTypes.${d.type}`) : "—"}: {formatCurrency(Number(d.amount))} — {d.note}
            </li>
          ))}
        </ul>
      ) : null}
      <Link to="/admin/returns" className="text-sm font-medium text-accent underline">
        {t("saleCancel.seeReturnedItems")}
      </Link>
    </Card>
  )
}

/** Printed instead of the bill when "Print credit note" is pressed (hidden on screen). */
export function CreditNotePrint({
  org,
  invoice,
  cancellation,
  visible,
}: {
  org: { name: string; address: string | null; phone: string | null; gst_no: string | null } | null | undefined
  invoice: InvoiceDetail
  cancellation: SaleCancellationRow | null | undefined
  visible: boolean
}) {
  const { t } = useTranslation()
  const bills = useSaleBills(invoice.org_id, invoice.customer_id, invoice.created_at)
  if (!visible || !cancellation || cancellation.status !== "approved") return null
  const c = cancellation
  const deductions = fromDeductions(c.deductions)
  const cell = "border border-[#444] p-2 align-top"
  const billNos = (bills.data ?? []).filter((b) => c.invoice_ids.includes(b.id)).map((b) => `#${b.id.slice(0, 8).toUpperCase()}`).join(", ")
  return (
    <div className="hidden bg-white text-black print:block">
      <div className="text-center">
        <h2 className="m-1 text-xl font-bold">{org?.name ?? t("common.appName")}</h2>
        {org?.address ? <div>{org.address}</div> : null}
        <div>
          <strong>GSTIN:</strong> {org?.gst_no ?? "—"} {org?.phone ? ` · ${org.phone}` : ""}
        </div>
        <h3 className="m-2 text-lg font-bold">{t("saleCancel.print.title")}</h3>
      </div>
      <table className="w-full border-collapse text-sm">
        <tbody>
          <tr>
            <td className={cell}>
              <strong>{t("saleCancel.print.number")}:</strong> {creditNoteNo(c.credit_note_seq)}
              <br />
              <strong>{t("saleCancel.print.date")}:</strong> {formatDate(c.decided_at ?? "")}
            </td>
            <td className={cell}>
              <strong>{t("saleCancel.print.againstBills")}:</strong> {billNos || `#${invoice.id.slice(0, 8).toUpperCase()}`}
              <br />
              <strong>{t("saleCancel.print.billDate")}:</strong> {formatDate(invoice.created_at)}
            </td>
          </tr>
          <tr>
            <td className={cell} colSpan={2}>
              <strong>{t("sales.invoice.billedTo")}:</strong> {invoice.customers?.name} · {invoice.customers?.mobile}
              {invoice.customer_gst_no ? ` · GSTIN ${invoice.customer_gst_no}` : ""}
              <br />
              <strong>{t("saleCancel.reason")}:</strong> {c.reason}
            </td>
          </tr>
          <tr>
            <td className={cell}>{t("saleCancel.print.billValue")}</td>
            <td className={`${cell} text-right`}>{formatCurrency(c.bill_total ?? 0)}</td>
          </tr>
          {deductions.map((d, i) => (
            <tr key={i}>
              <td className={cell}>
                {t("saleCancel.print.lessKept")}: {d.type ? t(`saleCancel.deductionTypes.${d.type}`) : "—"} — {d.note}
              </td>
              <td className={`${cell} text-right`}>−{formatCurrency(Number(d.amount))}</td>
            </tr>
          ))}
          <tr>
            <td className={`${cell} font-bold`}>{t("saleCancel.print.creditValue")}</td>
            <td className={`${cell} text-right font-bold`}>{formatCurrency(c.credit_total ?? 0)}</td>
          </tr>
          <tr>
            <td className={cell}>{t("saleCancel.print.gstReversed")}</td>
            <td className={`${cell} text-right`}>{formatCurrency(c.credit_gst ?? 0)}</td>
          </tr>
          <tr>
            <td className={cell}>
              {t("saleCancel.refundToCustomer")}
              {c.refund_method ? ` (${t(`sales.payment.${c.refund_method}`)}${c.refund_reference ? ` · ${c.refund_reference}` : ""})` : ""}
            </td>
            <td className={`${cell} text-right`}>{formatCurrency(c.refund_amount ?? 0)}</td>
          </tr>
          {(c.written_off ?? 0) > 0 ? (
            <tr>
              <td className={cell}>{t("saleCancel.writtenOff")}</td>
              <td className={`${cell} text-right`}>{formatCurrency(c.written_off ?? 0)}</td>
            </tr>
          ) : null}
          <tr>
            <td className={cell} colSpan={2}>
              <strong>{t("saleCancel.print.inWords")}:</strong> {amountInWords(c.credit_total ?? 0)}
            </td>
          </tr>
        </tbody>
      </table>
      <div className="mt-10 flex justify-between text-sm">
        <span>{t("saleCancel.print.customerSign")}</span>
        <span>{t("saleCancel.print.authorisedSign")}</span>
      </div>
    </div>
  )
}
