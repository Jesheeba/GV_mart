import { useTranslation } from "react-i18next"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { detailLabels, modeNeedsDetails } from "@/lib/paymentModes"

/**
 * payment-modes (2026-12-02): the two detail fields a payment mode needs — transfer (transaction ID + description),
 * card (machine reference + last 4 digits), cheque (cheque number + bank). Nothing for cash/UPI. One component for
 * every payment screen so the fields and their rules never drift apart.
 */
export function PaymentModeFields({
  idPrefix,
  mode,
  refValue,
  descValue,
  onRefChange,
  onDescChange,
  errors,
}: {
  idPrefix: string
  mode: string | null | undefined
  refValue: string
  descValue: string
  onRefChange: (v: string) => void
  onDescChange: (v: string) => void
  /** Already-translated messages per field. */
  errors?: { ref?: string; desc?: string }
}) {
  const { t } = useTranslation()
  if (!modeNeedsDetails(mode)) return null
  const labels = detailLabels(mode)
  const refId = `${idPrefix}-ref`
  const descId = `${idPrefix}-desc`
  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
      <div className="space-y-1.5">
        <Label htmlFor={refId}>{t(labels.ref)}</Label>
        <Input
          id={refId}
          value={refValue}
          maxLength={60}
          onChange={(e) => onRefChange(e.target.value)}
          aria-invalid={errors?.ref ? true : undefined}
          aria-describedby={errors?.ref ? `${refId}-error` : undefined}
        />
        {errors?.ref ? (
          <p id={`${refId}-error`} role="alert" className="text-xs text-danger">
            {errors.ref}
          </p>
        ) : null}
      </div>
      <div className="space-y-1.5">
        <Label htmlFor={descId}>{t(labels.desc)}</Label>
        <Input
          id={descId}
          value={descValue}
          inputMode={mode === "card" ? "numeric" : undefined}
          maxLength={mode === "card" ? 4 : 120}
          onChange={(e) => onDescChange(mode === "card" ? e.target.value.replace(/\D/g, "") : e.target.value)}
          className={mode === "card" ? "max-w-24" : undefined}
          aria-invalid={errors?.desc ? true : undefined}
          aria-describedby={errors?.desc ? `${descId}-error` : undefined}
        />
        {errors?.desc ? (
          <p id={`${descId}-error`} role="alert" className="text-xs text-danger">
            {errors.desc}
          </p>
        ) : null}
      </div>
    </div>
  )
}
