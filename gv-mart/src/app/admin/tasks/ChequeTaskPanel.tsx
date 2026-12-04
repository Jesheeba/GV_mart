import { useState } from "react"
import { useTranslation } from "react-i18next"
import { Link } from "react-router-dom"
import { Loader2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { useToast } from "@/components/ui/toast-context"
import { useCheque, useMarkChequeBounced, useMarkChequeCleared } from "@/hooks/useSales"
import { formatCurrency } from "@/lib/sale-calc"
import { bounceFormError } from "@/lib/paymentModes"

/**
 * payment-modes (2026-12-02, owner): "Has cheque #… cleared?" task (ref_type cheque_clearance, ref_id = the cheque).
 * Cleared closes it. Bounced needs a reason + the date to chase the money again: the bill goes back to due and a
 * payment follow-up task is made (mark_cheque_bounced). Master / sales staff only (the RPCs check it too).
 */
export function ChequeTaskPanel({ chequeId, canDecide }: { chequeId: string; canDecide: boolean }) {
  const { t } = useTranslation()
  const { toast } = useToast()
  const cheque = useCheque(chequeId)
  const cleared = useMarkChequeCleared()
  const bounced = useMarkChequeBounced()
  const [bouncing, setBouncing] = useState(false)
  const [reason, setReason] = useState("")
  const [followup, setFollowup] = useState("")
  const [formError, setFormError] = useState<string | null>(null)
  const c = cheque.data
  if (!c) return null
  const busy = cleared.isPending || bounced.isPending
  const fail = (e: unknown) => toast.error(e instanceof Error && e.message ? e.message : t("common.actionFailed"))

  return (
    <div className="space-y-2 rounded-xl border border-border bg-surface-alt px-3 py-2.5 text-sm">
      <p className="font-medium text-text">{t("payment.chequeLine", { no: c.cheque_no, bank: c.bank, amount: formatCurrency(Number(c.amount)) })}</p>
      <p className="text-xs">
        <span className={c.status === "cleared" ? "text-success" : c.status === "bounced" ? "text-danger" : "text-warning"}>{t(`payment.chequeStatus.${c.status}`)}</span>
        {" · "}
        <Link to={`/admin/sales/invoices/${c.invoice_id}`} className="text-accent underline">
          {t("tasks.paymentFollowupOpenBill")}
        </Link>
      </p>
      {canDecide && c.status === "pending" ? (
        bouncing ? (
          <div className="space-y-2">
            <div className="space-y-1">
              <Label htmlFor="cheque-bounce-reason">{t("payment.bounceReason")}</Label>
              <Input id="cheque-bounce-reason" maxLength={200} value={reason} onChange={(e) => setReason(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="cheque-bounce-followup">{t("payment.bounceFollowup")}</Label>
              <Input id="cheque-bounce-followup" type="date" min={new Date().toLocaleDateString("en-CA")} value={followup} onChange={(e) => setFollowup(e.target.value)} className="w-44" />
            </div>
            {formError ? (
              <p role="alert" className="text-xs text-danger">
                {t(formError)}
              </p>
            ) : null}
            <div className="flex gap-2">
              <Button
                type="button"
                size="sm"
                variant="destructive"
                disabled={busy}
                onClick={() => {
                  const err = bounceFormError(reason, followup, new Date().toLocaleDateString("en-CA"))
                  setFormError(err)
                  if (err) return
                  bounced.mutate({ chequeId: c.id, reason, followupDate: followup }, { onSuccess: () => toast.success(t("payment.bouncedDone")), onError: fail })
                }}
              >
                {bounced.isPending ? <Loader2 className="size-3.5 animate-spin" /> : t("payment.confirmBounced")}
              </Button>
              <Button type="button" size="sm" variant="ghost" onClick={() => setBouncing(false)} disabled={busy}>
                {t("common.cancel")}
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex gap-2">
            <Button
              type="button"
              size="sm"
              disabled={busy}
              onClick={() => cleared.mutate(c.id, { onSuccess: () => toast.success(t("payment.clearedDone")), onError: fail })}
            >
              {cleared.isPending ? <Loader2 className="size-3.5 animate-spin" /> : t("payment.markCleared")}
            </Button>
            <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => setBouncing(true)}>
              {t("payment.markBounced")}
            </Button>
          </div>
        )
      ) : null}
    </div>
  )
}
