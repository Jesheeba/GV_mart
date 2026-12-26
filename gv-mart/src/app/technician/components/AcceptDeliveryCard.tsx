import { useEffect, useState } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { useTranslation } from "react-i18next"
import { CheckCircle2, Loader2, Package } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { useToast } from "@/components/ui/toast-context"
import { useAcceptDeliveryHandover, useMyDeliveryHandover } from "@/hooks/useTechnician"
import { formatDateTime } from "@/lib/formatDate"
import { SignaturePad } from "./SignaturePad"

/**
 * Delivery hand-over (step F): replaces "Picked up from office". The office hands over the units (serials) and signs;
 * he checks them and accepts with his signature. Only then is the route / arrival button offered.
 */
export function AcceptDeliveryCard({ ticketId, description, pickedUpAt, queued, onQueued }: {
  ticketId: string
  description: string | null
  pickedUpAt: string | null
  queued: boolean
  onQueued: () => void
}) {
  const { t } = useTranslation()
  const { toast } = useToast()
  const handover = useMyDeliveryHandover(ticketId, !pickedUpAt)
  const accept = useAcceptDeliveryHandover(ticketId)
  const [sign, setSign] = useState<string | null>(null)
  const h = handover.data
  // Accepted on the server (another device, or the cached job detail is older): show it as accepted, and re-read the
  // job so the route / arrival gate (delivery_picked_up_at) opens too. A repeat accept would be harmless but confusing.
  const acceptedAt = pickedUpAt ?? (h?.status === "accepted" ? h.accepted_at : null)
  const qc = useQueryClient()
  const staleJob = !pickedUpAt && h?.status === "accepted"
  useEffect(() => {
    if (staleJob) qc.invalidateQueries({ queryKey: ["jobDetail", ticketId] })
  }, [staleJob, qc, ticketId])

  async function handleAccept() {
    if (!h || !sign) return
    try {
      const result = await accept.mutateAsync({ handoverId: h.id, ticketId, techSignUrl: sign })
      if (result === "queued") {
        onQueued()
        toast.success(t("technician.delivery.acceptQueued"))
      } else {
        toast.success(t("technician.delivery.acceptDone"))
      }
    } catch {
      // shown inline from accept.error
    }
  }

  return (
    <Card className="gap-2 border-accent/40 px-4">
      <div className="flex items-center gap-2">
        <Package className="size-4 text-accent" />
        <p className="text-sm font-semibold text-text">{t("technician.delivery.title")}</p>
      </div>
      {description ? <p className="whitespace-pre-line text-sm text-text">{description}</p> : null}
      {acceptedAt ? (
        <p className="flex items-center gap-1.5 text-sm text-success">
          <CheckCircle2 className="size-4" />
          {t("technician.delivery.acceptedAt", { time: formatDateTime(acceptedAt) })}
        </p>
      ) : queued ? (
        <p role="status" className="flex items-center gap-1.5 text-sm text-success">
          <CheckCircle2 className="size-4" />
          {t("technician.delivery.acceptQueuedNote")}
        </p>
      ) : handover.isLoading ? (
        <Loader2 className="size-4 animate-spin text-text-muted" aria-label={t("common.loading")} />
      ) : handover.isError ? (
        <div className="space-y-1.5">
          <p role="alert" className="text-xs text-danger">{t("technician.delivery.loadFailed")}</p>
          <Button size="sm" variant="outline" onClick={() => handover.refetch()}>{t("common.retry")}</Button>
        </div>
      ) : !h ? (
        <div className="space-y-1.5">
          <p className="text-xs text-text-muted">{t("technician.delivery.waitOffice")}</p>
          <Button size="sm" variant="outline" onClick={() => handover.refetch()}>{t("technician.delivery.check")}</Button>
        </div>
      ) : (
        <div className="space-y-2">
          <p className="text-xs text-text-muted">{t("technician.delivery.checkUnits")}</p>
          <ul className="space-y-1 rounded-xl bg-surface-alt px-3 py-2 text-sm text-text">
            {h.delivery_handover_units.map((u) => (
              <li key={u.id}>
                {u.products?.name ?? "—"}
                {u.serial ? <span className="text-text-muted"> · {t("technician.delivery.serial", { serial: u.serial })}</span> : null}
              </li>
            ))}
          </ul>
          {h.source === "technician_stock" ? <p className="text-xs text-text-muted">{t("technician.delivery.fromYourStock")}</p> : null}
          <p className="text-xs font-medium text-text">{t("technician.delivery.signToAccept")}</p>
          <SignaturePad onChange={setSign} disabled={accept.isPending} />
          {accept.error ? (
            <p role="alert" className="text-xs text-danger">{t(accept.error.message || "technician.delivery.acceptFailed")}</p>
          ) : null}
          <Button type="button" className="w-full" onClick={handleAccept} disabled={!sign || accept.isPending} aria-describedby={!sign ? `accept-sign-${ticketId}` : undefined}>
            {accept.isPending ? <Loader2 className="size-4 animate-spin" /> : <Package className="size-4" />}
            {t("technician.delivery.acceptProducts")}
          </Button>
          {!sign ? <p id={`accept-sign-${ticketId}`} className="text-xs text-text-muted">{t("technician.delivery.signFirst")}</p> : null}
        </div>
      )}
    </Card>
  )
}
