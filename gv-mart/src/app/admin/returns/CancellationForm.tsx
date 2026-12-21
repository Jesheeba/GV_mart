import { useMemo, useState } from "react"
import { useTranslation } from "react-i18next"
import { invoiceRef } from "@/lib/docRefs"
import { Loader2, Plus, Trash2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { ChoiceSelect } from "@/components/shared/ChoiceSelect"
import { useAssignableProfiles } from "@/hooks/useTasks"
import { formatCurrency } from "@/lib/sale-calc"
import { getIstNow } from "@/lib/ist"
import {
  DEDUCTION_TYPES,
  MAX_DEDUCTION_LINES,
  MAX_REASON,
  MAX_REFERENCE,
  deductionLineError,
  refundNeedsReference,
  refundPreview,
  toDeductions,
  type DeductionDraft,
} from "@/lib/saleCancellation"
import type { Deduction } from "@/lib/saleCancellation"
import type { PickupInput, SaleBill } from "@/services/saleCancellations"
import type { Enums } from "@/types/database"

const REFUND_METHODS = ["cash", "transfer", "upi", "card", "cheque"] as const
const textareaClass =
  "w-full min-w-0 rounded-xl border border-input bg-surface px-3.5 py-2.5 text-sm text-text outline-none placeholder:text-text-muted focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/30"
const selectClass = "h-10 w-full rounded-xl border border-border bg-surface px-3 text-sm text-text outline-none"

export type CancellationSubmit = {
  reason: string
  deductions: Deduction[]
  pickup: PickupInput
  refund: { method: Enums<"payment_method"> | null; reference: string | null; giftReturned: boolean } | null
}

/**
 * One form for "ask to cancel" (sales admin / master, from the bill) and "approve" (master, from Returns or the bill).
 * `withRefund` shows the refund part — only the master records money going out.
 */
export function CancellationForm({
  mode,
  orgId,
  bills,
  addresses,
  initial,
  withRefund,
  hasGift,
  pending,
  error,
  onSubmit,
  onClose,
}: {
  mode: "request" | "approve"
  orgId: string
  bills: SaleBill[]
  addresses: { id: string; label: string; isPrimary: boolean }[]
  initial?: { reason: string; deductions: DeductionDraft[]; pickup: { assigneeId: string; date: string; addressId: string } | null }
  withRefund: boolean
  hasGift: boolean
  pending: boolean
  error: string | null
  onSubmit: (v: CancellationSubmit) => void
  onClose: () => void
}) {
  const { t } = useTranslation()
  const people = useAssignableProfiles(orgId)
  const primary = addresses.find((a) => a.isPrimary) ?? addresses[0]

  const [reason, setReason] = useState(initial?.reason ?? "")
  const [lines, setLines] = useState<DeductionDraft[]>(initial?.deductions ?? [])
  const [pickupOn, setPickupOn] = useState(!!initial?.pickup)
  const [assigneeId, setAssigneeId] = useState(initial?.pickup?.assigneeId ?? "")
  const [pickupDate, setPickupDate] = useState(initial?.pickup?.date ?? getIstNow().date)
  const [addressId, setAddressId] = useState(initial?.pickup?.addressId ?? primary?.id ?? "")
  const [method, setMethod] = useState<Enums<"payment_method"> | null>(null)
  const [reference, setReference] = useState("")
  const [giftReturned, setGiftReturned] = useState(false)
  const [tried, setTried] = useState(false)
  const [confirming, setConfirming] = useState(false)

  const billTotal = bills.reduce((s, b) => s + b.total, 0)
  const paid = bills.reduce((s, b) => s + b.amount_paid, 0)
  const parsed = toDeductions(lines)
  const preview = useMemo(
    () => refundPreview(billTotal, paid, lines.map((l) => ({ amount: deductionLineError(l) ? 0 : Number(l.amount) }))),
    [billTotal, paid, lines]
  )

  const problems: string[] = []
  if (mode === "request" && !reason.trim()) problems.push("saleCancel.errors.reason")
  if (reason.trim().length > MAX_REASON) problems.push("saleCancel.errors.reasonLong")
  if (!parsed) problems.push("saleCancel.errors.fixDeductions")
  if (preview.overCap) problems.push("saleCancel.errors.overCap")
  if (pickupOn && !assigneeId) problems.push("saleCancel.errors.pickupWho")
  if (pickupOn && (!pickupDate || pickupDate < getIstNow().date)) problems.push("saleCancel.errors.pickupDate")
  if (pickupOn && !addressId) problems.push("saleCancel.errors.pickupAddress")
  if (withRefund && preview.refund > 0 && !method) problems.push("saleCancel.errors.refundMethod")
  if (withRefund && preview.refund > 0 && refundNeedsReference(method) && !reference.trim()) problems.push("saleCancel.errors.refundReference")

  function setLine(i: number, patch: Partial<DeductionDraft>) {
    setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)))
    setConfirming(false)
  }

  function submit() {
    setTried(true)
    if (problems.length > 0 || !parsed) return
    // money goes out on approval: ask once more, with the amount, before sending
    if (withRefund && !confirming) {
      setConfirming(true)
      return
    }
    onSubmit({
      reason: reason.trim(),
      deductions: parsed,
      pickup: pickupOn ? { assigneeId, date: pickupDate, addressId: addressId || null } : null,
      refund: withRefund ? { method: preview.refund > 0 ? method : null, reference: preview.refund > 0 && reference.trim() ? reference.trim() : null, giftReturned } : null,
    })
  }

  const title = mode === "approve" ? t("saleCancel.approveTitle") : withRefund ? t("saleCancel.cancelNowTitle") : t("saleCancel.requestTitle")

  return (
    <Dialog open onOpenChange={(open) => !open && !pending && onClose()}>
      <DialogContent className="max-w-xl">
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{t(withRefund ? "saleCancel.masterHint" : "saleCancel.requestHint")}</DialogDescription>

        {/* the bills that go together */}
        <div className="rounded-xl border border-border bg-surface-alt px-3 py-2 text-sm">
          <p className="mb-1 text-xs font-medium text-text-muted">{t("saleCancel.billsOfSale", { count: bills.length })}</p>
          {bills.map((b) => (
            <p key={b.id} className="flex justify-between gap-2 text-text">
              <span>
                {invoiceRef(b)} · {t(`sales.invoice.type.${b.type}`)}
              </span>
              <span className="tabular-nums">
                {formatCurrency(b.total)} · {t("saleCancel.paidShort", { amount: formatCurrency(b.amount_paid) })}
              </span>
            </p>
          ))}
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="sc-reason">{t("saleCancel.reason")}</Label>
          {mode === "request" ? (
            <textarea
              id="sc-reason"
              rows={2}
              maxLength={MAX_REASON}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder={t("saleCancel.reasonPlaceholder")}
              className={textareaClass}
              aria-invalid={tried && !reason.trim()}
            />
          ) : (
            <p id="sc-reason" className="text-sm text-text">
              {reason}
            </p>
          )}
        </div>

        {/* deductions */}
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium text-text">{t("saleCancel.deductions")}</legend>
          <p className="text-xs text-text-muted">{t("saleCancel.deductionsHint")}</p>
          {lines.map((l, i) => {
            const lineErr = tried ? deductionLineError(l) : null
            return (
              <div key={i} className="grid grid-cols-[1fr_7rem_auto] gap-2 rounded-xl border border-border p-2 sm:grid-cols-[10rem_7rem_1fr_auto]">
                <select
                  aria-label={t("saleCancel.deductionType")}
                  value={l.type}
                  onChange={(e) => setLine(i, { type: e.target.value as DeductionDraft["type"] })}
                  className={selectClass}
                >
                  <option value="" disabled>
                    {t("common.chooseOption")}
                  </option>
                  {DEDUCTION_TYPES.map((d) => (
                    <option key={d} value={d}>
                      {t(`saleCancel.deductionTypes.${d}`)}
                    </option>
                  ))}
                </select>
                <Input
                  aria-label={t("saleCancel.deductionAmount")}
                  type="number"
                  inputMode="decimal"
                  min={0}
                  step="0.01"
                  value={l.amount}
                  onChange={(e) => setLine(i, { amount: e.target.value })}
                  placeholder="₹"
                />
                <Input
                  aria-label={t("saleCancel.deductionNote")}
                  value={l.note}
                  maxLength={200}
                  onChange={(e) => setLine(i, { note: e.target.value })}
                  placeholder={t("saleCancel.deductionNotePlaceholder")}
                  className="col-span-2 sm:col-span-1"
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t("saleCancel.removeDeduction")}
                  onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))}
                  className="row-start-1 col-start-3 sm:col-start-4"
                >
                  <Trash2 className="size-4" />
                </Button>
                {lineErr ? (
                  <p role="alert" className="col-span-full text-xs text-danger">
                    {t(lineErr)}
                  </p>
                ) : null}
              </div>
            )
          })}
          {lines.length < MAX_DEDUCTION_LINES ? (
            <Button type="button" variant="outline" size="sm" onClick={() => setLines((ls) => [...ls, { type: "", amount: "", note: "" }])}>
              <Plus className="size-3.5" />
              {t("saleCancel.addDeduction")}
            </Button>
          ) : null}
        </fieldset>

        {/* what happens to the money */}
        <div className="space-y-1 rounded-xl border border-border px-3 py-2 text-sm" aria-live="polite">
          <p className="flex justify-between text-text-muted">
            <span>{t("saleCancel.customerPaid")}</span>
            <span className="tabular-nums">{formatCurrency(paid)}</span>
          </p>
          {preview.deductionTotal > 0 ? (
            <p className="flex justify-between text-text-muted">
              <span>{t("saleCancel.deductionsKept")}</span>
              <span className="tabular-nums">−{formatCurrency(preview.deductionTotal)}</span>
            </p>
          ) : null}
          <p className="flex justify-between border-t border-border pt-1 text-base font-bold text-text">
            <span>{t("saleCancel.refundToCustomer")}</span>
            <span className="tabular-nums">{formatCurrency(preview.refund)}</span>
          </p>
          {preview.writtenOff > 0 ? (
            <p className="flex justify-between text-xs text-warning">
              <span>{t("saleCancel.writtenOff")}</span>
              <span className="tabular-nums">{formatCurrency(preview.writtenOff)}</span>
            </p>
          ) : null}
          {preview.overCap ? (
            <p role="alert" className="text-xs text-danger">
              {t("saleCancel.errors.overCap")}
            </p>
          ) : null}
        </div>

        {/* pick-up */}
        <div className="space-y-2">
          <label className="flex items-center gap-2 text-sm text-text">
            <input type="checkbox" checked={pickupOn} onChange={(e) => setPickupOn(e.target.checked)} className="size-4" />
            {t("saleCancel.pickupTick")}
          </label>
          {pickupOn ? (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <div className="space-y-1">
                <Label htmlFor="sc-pickup-who">{t("saleCancel.pickupWho")}</Label>
                <select id="sc-pickup-who" value={assigneeId} onChange={(e) => setAssigneeId(e.target.value)} className={selectClass}>
                  <option value="">{t("common.chooseOption")}</option>
                  {(people.data ?? []).map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.full_name} · {t(`tasks.roleLabel.${p.role}`)}
                    </option>
                  ))}
                </select>
              </div>
              <div className="space-y-1">
                <Label htmlFor="sc-pickup-date">{t("saleCancel.pickupDate")}</Label>
                <Input id="sc-pickup-date" type="date" min={getIstNow().date} value={pickupDate} onChange={(e) => setPickupDate(e.target.value)} />
              </div>
              <div className="space-y-1 sm:col-span-2">
                <Label htmlFor="sc-pickup-address">{t("saleCancel.pickupAddress")}</Label>
                <select id="sc-pickup-address" value={addressId} onChange={(e) => setAddressId(e.target.value)} className={selectClass}>
                  <option value="">{addresses.length ? t("common.chooseOption") : t("saleCancel.noAddress")}</option>
                  {addresses.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.label || "—"}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          ) : (
            <p className="text-xs text-text-muted">{t("saleCancel.noPickupHint")}</p>
          )}
        </div>

        {/* refund (master) */}
        {withRefund ? (
          <div className="space-y-2 border-t border-border pt-3">
            {preview.refund > 0 ? (
              <>
                <ChoiceSelect
                  id="sc-refund-method"
                  label={t("saleCancel.refundMethod")}
                  value={method}
                  options={REFUND_METHODS.map((m) => ({ value: m, label: t(`sales.payment.${m}`) }))}
                  onChange={(v) => {
                    setMethod(v || null)
                    setConfirming(false)
                  }}
                  error={tried && !method ? t("saleCancel.errors.refundMethod") : undefined}
                  className="sm:max-w-xs"
                />
                {refundNeedsReference(method) ? (
                  <div className="space-y-1">
                    <Label htmlFor="sc-refund-ref">{t(`saleCancel.refundReferenceBy.${method}`)}</Label>
                    <Input id="sc-refund-ref" maxLength={MAX_REFERENCE} value={reference} onChange={(e) => setReference(e.target.value)} className="sm:max-w-xs" />
                  </div>
                ) : null}
              </>
            ) : (
              <p className="text-xs text-text-muted">{t("saleCancel.nothingToRefund")}</p>
            )}
            {hasGift ? (
              <label className="flex items-center gap-2 text-sm text-text">
                <input type="checkbox" checked={giftReturned} onChange={(e) => setGiftReturned(e.target.checked)} className="size-4" />
                {t("saleCancel.giftReturned")}
              </label>
            ) : null}
          </div>
        ) : null}

        {tried && problems.length > 0 ? (
          <ul role="alert" className="list-disc space-y-0.5 pl-5 text-xs text-danger">
            {[...new Set(problems)].map((p) => (
              <li key={p}>{t(p)}</li>
            ))}
          </ul>
        ) : null}
        {error ? (
          <p role="alert" className="rounded-lg bg-danger/10 px-3 py-2 text-sm text-danger">
            {error}
          </p>
        ) : null}
        {confirming ? (
          <p className="rounded-lg bg-warning/10 px-3 py-2 text-sm text-text">
            {t("saleCancel.confirmText", { refund: formatCurrency(preview.refund), count: bills.length })}
          </p>
        ) : null}

        <div className="flex flex-wrap justify-end gap-2 pt-1">
          <Button type="button" variant="outline" onClick={onClose} disabled={pending}>
            {t("common.cancel")}
          </Button>
          <Button type="button" variant={withRefund ? "destructive" : "default"} onClick={submit} disabled={pending}>
            {pending ? <Loader2 className="size-4 animate-spin" /> : null}
            {withRefund ? (confirming ? t("saleCancel.confirmButton") : t("saleCancel.approveButton")) : t("saleCancel.sendRequest")}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
