import { useMemo, useState } from "react"
import { useTranslation } from "react-i18next"
import { CheckCircle2, Loader2, Package } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { SignaturePad } from "@/app/technician/components/SignaturePad"
import { useToast } from "@/components/ui/toast-context"
import { useProfile } from "@/hooks/useProfile"
import { useCancelDeliveryHandover, useCreateDeliveryHandover, useDeliveryChoices, useTicketDeliveryHandover } from "@/hooks/useDeliveryHandover"
import { buildDeliveryUnits, choiceKey, deliveryHandoverErrorKey, deliveryStockShort, type DeliverySource } from "@/services/deliveryHandover"
import { formatDateTime } from "@/lib/formatDate"

/**
 * Delivery hand-over (step F): the office hands the delivery job's units (serials) to the assigned technician and
 * signs; the technician accepts on his phone. Shown on the admin ticket detail and the "Deliveries due today" list.
 * Hand over / cancel: master + operation admin only (`canManage`); others see the status.
 * `pickedUpAt` (service_tickets.delivery_picked_up_at): set with no open hand-over = picked up with the old
 * "Picked up from office" tap before hand-over records existed; the server accepts it, so no second hand-over.
 */
export function DeliveryHandoverPanel({ ticketId, canManage, ticketOpen, hasTechnician, pickedUpAt = null }: {
  ticketId: string
  canManage: boolean
  ticketOpen: boolean
  hasTechnician: boolean
  pickedUpAt?: string | null
}) {
  const { t } = useTranslation()
  const { toast } = useToast()
  const { data: profile } = useProfile()
  // Same rule as set_warranty_serial: only master / sales change a serial a warranty already has.
  const canChangeSetSerial = profile?.role === "master" || profile?.role === "sales_admin"
  const current = useTicketDeliveryHandover(ticketId)
  const handover = current.data
  const openHandover = handover && handover.status !== "voided" ? handover : null
  const legacyPickUp = !openHandover && !!pickedUpAt
  const showForm = canManage && ticketOpen && hasTechnician && !current.isLoading && !openHandover && !legacyPickUp
  const choices = useDeliveryChoices(ticketId, showForm)
  const createMut = useCreateDeliveryHandover()
  const cancelMut = useCancelDeliveryHandover()

  // Every unit of the sale starts ticked (one delivery ticket per sale); the office unticks what is not going.
  const [unpicked, setUnpicked] = useState<Set<string>>(new Set())
  const [serials, setSerials] = useState<Record<string, string>>({})
  const [source, setSource] = useState<DeliverySource>("warehouse")
  const [sign, setSign] = useState<string | null>(null)

  const rows = useMemo(() => choices.data ?? [], [choices.data])
  const picked = useMemo(() => new Set(rows.map((c, i) => choiceKey(c, i)).filter((k) => !unpicked.has(k))), [rows, unpicked])

  if (current.isLoading) return <Loader2 className="size-4 animate-spin text-text-muted" aria-label={t("common.loading")} />
  if (current.isError) {
    return (
      <p role="alert" className="text-xs text-danger">
        {t("deliveryHandover.loadFailed")}{" "}
        <button type="button" className="underline" onClick={() => current.refetch()}>{t("common.retry")}</button>
      </p>
    )
  }

  const built = buildDeliveryUnits(rows, picked, serials)
  const short = source === "technician_stock" ? deliveryStockShort(rows, picked) : []
  const block = "error" in built ? built.error : short.length > 0 ? "deliveryHandover.errors.notHeld" : !sign ? "deliveryHandover.errors.signRequired" : null

  async function submit() {
    if (block || "error" in built || !sign) return
    try {
      await createMut.mutateAsync({ ticketId, units: built.units, staffSignUrl: sign, source })
      setSign(null)
      toast.success(t("deliveryHandover.saved"))
    } catch {
      // shown inline from createMut.error
    }
  }

  function cancel(id: string) {
    if (!window.confirm(t("deliveryHandover.cancelConfirm"))) return
    cancelMut.mutate(id, { onError: (e) => toast.error(t(deliveryHandoverErrorKey(e))) })
  }

  function toggle(key: string) {
    setUnpicked((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  return (
    <div className="space-y-3">
      {handover && handover.status !== "voided" ? (
        <div className="space-y-1.5 text-sm">
          <p className={handover.status === "accepted" ? "flex items-center gap-1.5 font-medium text-success" : "font-medium text-warning"}>
            {handover.status === "accepted" ? <CheckCircle2 className="size-4" /> : null}
            {handover.status === "accepted"
              ? t("deliveryHandover.acceptedAt", { time: formatDateTime(handover.accepted_at) })
              : t("deliveryHandover.waitingTech")}
          </p>
          <p className="text-xs text-text-muted">
            {t("deliveryHandover.givenAt", { time: formatDateTime(handover.given_at) })} · {t(`deliveryHandover.source.${handover.source}`)}
          </p>
          <ul className="space-y-0.5 text-xs text-text">
            {handover.delivery_handover_units.map((u) => (
              <li key={u.id}>
                {u.products?.name ?? "—"}
                {u.serial ? ` · ${t("deliveryHandover.serialShort", { serial: u.serial })}` : ""}
              </li>
            ))}
          </ul>
          {canManage && handover.status === "pending" ? (
            <Button size="sm" variant="outline" disabled={cancelMut.isPending} onClick={() => cancel(handover.id)}>
              {t("deliveryHandover.cancel")}
            </Button>
          ) : null}
        </div>
      ) : null}

      {handover?.status === "voided" && !legacyPickUp ? (
        <p role="status" className="rounded-xl bg-warning/10 px-3.5 py-2.5 text-xs text-warning">
          {t(`deliveryHandover.voided.${handover.void_reason ?? "office_cancelled"}`)}
        </p>
      ) : null}

      {legacyPickUp ? (
        <p className="flex items-center gap-1.5 text-sm font-medium text-success">
          <CheckCircle2 className="size-4" />
          {t("deliveryHandover.legacyPickedUp", { time: formatDateTime(pickedUpAt) })}
        </p>
      ) : null}

      {!handover && !showForm && !legacyPickUp ? (
        <p className="text-xs text-text-muted">
          {t(!hasTechnician && ticketOpen ? "deliveryHandover.assignFirst" : "deliveryHandover.notHandedOver")}
        </p>
      ) : null}

      {showForm ? (
        <div className="space-y-3 rounded-xl border border-border p-3">
          <p className="flex items-center gap-1.5 text-sm font-semibold text-text">
            <Package className="size-4 text-accent" />
            {t("deliveryHandover.formTitle")}
          </p>
          {choices.isLoading ? (
            <Loader2 className="size-4 animate-spin text-text-muted" aria-label={t("common.loading")} />
          ) : choices.isError ? (
            <p role="alert" className="text-xs text-danger">{t(deliveryHandoverErrorKey(choices.error))}</p>
          ) : rows.length === 0 ? (
            <p className="text-xs text-text-muted">{t("deliveryHandover.noUnits")}</p>
          ) : (
            <fieldset className="space-y-2" disabled={createMut.isPending}>
              <legend className="mb-1 text-xs text-text-muted">{t("deliveryHandover.unitsHint")}</legend>
              {rows.map((c, i) => {
                const key = choiceKey(c, i)
                const serialId = `delivery-serial-${ticketId}-${i}`
                const serialLocked = !!c.serial_no && !canChangeSetSerial
                return (
                  <div key={key} className="grid grid-cols-1 items-center gap-2 sm:grid-cols-[1fr_14rem]">
                    <label className="flex min-h-9 cursor-pointer items-center gap-2.5 text-sm text-text">
                      <input type="checkbox" className="size-4 accent-accent" checked={picked.has(key)} onChange={() => toggle(key)} />
                      <span>
                        {c.product_name}
                        <span className="block text-xs text-text-muted">
                          {c.warranty_id ? t("deliveryHandover.withWarranty") : t("deliveryHandover.noWarranty")}
                        </span>
                      </span>
                    </label>
                    <div>
                      <Label htmlFor={serialId} className="sr-only">{t("deliveryHandover.serialFor", { name: c.product_name })}</Label>
                      <Input
                        id={serialId}
                        className="h-9"
                        maxLength={64}
                        disabled={!picked.has(key)}
                        readOnly={serialLocked}
                        aria-describedby={serialLocked ? `${serialId}-locked` : undefined}
                        placeholder={t(c.warranty_id ? "deliveryHandover.serialRequiredPlaceholder" : "deliveryHandover.serialOptionalPlaceholder")}
                        value={serials[key] ?? c.serial_no ?? ""}
                        onChange={(e) => setSerials((prev) => ({ ...prev, [key]: e.target.value }))}
                      />
                      {serialLocked ? (
                        <p id={`${serialId}-locked`} className="mt-0.5 text-xs text-text-muted">{t("deliveryHandover.serialMasterOnly")}</p>
                      ) : null}
                    </div>
                  </div>
                )
              })}
            </fieldset>
          )}

          <div className="space-y-1">
            <Label htmlFor={`delivery-source-${ticketId}`}>{t("deliveryHandover.sourceLabel")}</Label>
            <select
              id={`delivery-source-${ticketId}`}
              value={source}
              onChange={(e) => setSource(e.target.value as DeliverySource)}
              disabled={createMut.isPending}
              className="h-10 w-full rounded-xl border border-border bg-surface px-3 text-sm text-text outline-none"
            >
              <option value="warehouse">{t("deliveryHandover.source.warehouse")}</option>
              <option value="technician_stock">{t("deliveryHandover.source.technician_stock")}</option>
            </select>
            {short.length > 0 ? (
              <p role="status" className="text-xs font-medium text-warning">{t("deliveryHandover.notHeldList", { names: short.join(", ") })}</p>
            ) : null}
          </div>

          <div className="space-y-1" role="group" aria-labelledby={`delivery-sign-${ticketId}`}>
            <Label id={`delivery-sign-${ticketId}`}>{t("deliveryHandover.staffSign")}</Label>
            <SignaturePad onChange={setSign} disabled={createMut.isPending} />
          </div>

          {createMut.error ? (
            <p role="alert" className="rounded-xl bg-danger/10 px-3.5 py-2.5 text-sm text-danger">{t(deliveryHandoverErrorKey(createMut.error))}</p>
          ) : null}
          <div className="flex flex-wrap items-center justify-end gap-2">
            {block && rows.length > 0 ? (
              <p id={`delivery-block-${ticketId}`} className="text-xs text-text-muted">{t(block)}</p>
            ) : null}
            <Button size="sm" onClick={submit} disabled={!!block || createMut.isPending} aria-describedby={block ? `delivery-block-${ticketId}` : undefined}>
              {createMut.isPending ? <Loader2 className="size-3.5 animate-spin" /> : t("deliveryHandover.handOver")}
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  )
}
