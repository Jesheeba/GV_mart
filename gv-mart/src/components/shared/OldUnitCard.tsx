import { useState } from "react"
import { useTranslation } from "react-i18next"
import { Loader2, Repeat } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { formatCurrency } from "@/lib/sale-calc"

type OldUnit = { description: string; serial: string | null; condition: string; value: number; status: string; kept_reason: string | null }

/**
 * old-unit exchange (2026-12-04): the exchanged old unit and, while it is still with the customer, the two choices —
 * Collected, or Customer kept it (reason). Used on the bill page (counter sale, office) and on the technician's
 * delivery job; the caller decides how it is saved (direct RPC or the offline queue).
 */
export function OldUnitCard({
  unit,
  canAct,
  busy,
  onCollected,
  onKept,
}: {
  unit: OldUnit
  canAct: boolean
  busy?: boolean
  onCollected: () => void
  onKept: (reason: string) => void
}) {
  const { t } = useTranslation()
  const [keeping, setKeeping] = useState(false)
  const [reason, setReason] = useState("")
  const [reasonError, setReasonError] = useState(false)
  const tone = unit.status === "collected" ? "text-success" : unit.status === "kept_by_customer" ? "text-danger" : "text-warning"

  return (
    <div className="space-y-2 rounded-xl border border-border bg-surface-alt px-3 py-2.5 text-sm">
      <p className="flex items-center gap-1.5 font-medium text-text">
        <Repeat className="size-4 text-text-muted" />
        {t("exchange.cardTitle", { description: unit.description, value: formatCurrency(Number(unit.value)) })}
      </p>
      <p className="text-xs text-text-muted">
        {t(`exchange.conditions.${unit.condition}`)}
        {unit.serial ? ` · SN ${unit.serial}` : ""}
        {" · "}
        <span className={`font-medium ${tone}`}>{t(`exchange.status.${unit.status}`)}</span>
        {unit.status === "kept_by_customer" && unit.kept_reason ? ` — ${unit.kept_reason}` : ""}
      </p>
      {canAct && unit.status === "awaiting_collection" ? (
        keeping ? (
          <div className="space-y-2">
            <div className="space-y-1">
              <Label htmlFor="old-unit-kept-reason">{t("exchange.keptReason")}</Label>
              <Input
                id="old-unit-kept-reason"
                maxLength={200}
                value={reason}
                onChange={(e) => {
                  setReason(e.target.value)
                  setReasonError(false)
                }}
                aria-invalid={reasonError ? true : undefined}
                aria-describedby={reasonError ? "old-unit-kept-reason-error" : undefined}
              />
              {reasonError ? (
                <p id="old-unit-kept-reason-error" role="alert" className="text-xs text-danger">
                  {t("exchange.errors.keptReasonRequired")}
                </p>
              ) : null}
            </div>
            <div className="flex gap-2">
              <Button
                type="button"
                size="sm"
                variant="destructive"
                disabled={busy}
                onClick={() => {
                  if (!reason.trim()) {
                    setReasonError(true)
                    return
                  }
                  onKept(reason.trim())
                }}
              >
                {busy ? <Loader2 className="size-3.5 animate-spin" /> : t("exchange.confirmKept")}
              </Button>
              <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => setKeeping(false)}>
                {t("common.cancel")}
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" disabled={busy} onClick={onCollected}>
              {busy ? <Loader2 className="size-3.5 animate-spin" /> : t("exchange.markCollected")}
            </Button>
            <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => setKeeping(true)}>
              {t("exchange.markKept")}
            </Button>
          </div>
        )
      ) : null}
    </div>
  )
}
