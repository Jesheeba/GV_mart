import { useEffect, useState } from "react"
import { useTranslation } from "react-i18next"
import { MapPin, Truck } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { AddressPickerModal } from "@/components/shared/AddressPickerModal"
import { useMyAddresses } from "@/hooks/useCustomerApp"
import { addressLine } from "@/lib/address"
import { DELIVERY_MAX_CHARGE, DELIVERY_MAX_DESCRIPTION, EMPTY_DELIVERY, deliveryErrors, hasDeliveryLines, type SaleCartState, type SaleDelivery } from "./types"

/** Local calendar date as yyyy-mm-dd (en-CA formats that way). */
export function localToday(): string {
  return new Date().toLocaleDateString("en-CA")
}

/**
 * sale-delivery (2026-12-01, owner): one Delivery details box per sale, shown when any product is ticked for
 * delivery. Date + time = when the technician delivers (the task is scheduled then); address = the customer's
 * primary by default, or another saved / newly added one (shared AddressPickerModal, staff may write addresses);
 * charge (₹0 default) goes on the product bill with discount + GST; description for the technician.
 */
export function DeliveryDetailsCard({
  orgId,
  customerId,
  cart,
  setCart,
}: {
  orgId: string
  customerId: string | undefined
  cart: SaleCartState
  setCart: (updater: (c: SaleCartState) => SaleCartState) => void
}) {
  const { t } = useTranslation()
  const [pickerOpen, setPickerOpen] = useState(false)
  const { data: addresses, isLoading } = useMyAddresses(customerId)
  const show = hasDeliveryLines(cart)
  const d = { ...EMPTY_DELIVERY, ...cart.delivery }
  const update = (patch: Partial<SaleDelivery>) => setCart((c) => ({ ...c, delivery: { ...EMPTY_DELIVERY, ...c.delivery, ...patch } }))

  // Preselect the primary address once the list loads (or when the chosen one no longer belongs to this customer).
  const chosen = (addresses ?? []).find((a) => a.id === d.addressId)
  const primary = (addresses ?? []).find((a) => a.is_primary) ?? (addresses ?? [])[0]
  useEffect(() => {
    if (show && addresses && !chosen && primary && d.addressId !== primary.id) update({ addressId: primary.id })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [show, addresses, chosen, primary?.id])

  if (!show) return null
  const errors = deliveryErrors(cart, localToday())
  const err = (field: keyof typeof errors) =>
    errors[field] ? (
      <p id={`sale-delivery-${field}-error`} role="alert" className="text-xs text-danger">
        {t(errors[field]!)}
      </p>
    ) : null

  return (
    <Card size="sm" className="gap-3 px-4">
      <div className="flex items-center gap-2 px-1">
        <Truck className="size-4 text-text-muted" />
        <p className="text-sm font-semibold text-text">{t("sales.delivery.title")}</p>
      </div>
      <p className="px-1 text-xs text-text-muted">{t("sales.delivery.subtitle")}</p>

      <div className="grid gap-3 px-1 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="sale-delivery-date">{t("sales.delivery.date")}</Label>
          <Input
            id="sale-delivery-date"
            type="date"
            min={localToday()}
            value={d.date}
            onChange={(e) => update({ date: e.target.value })}
            aria-invalid={errors.date ? true : undefined}
            aria-describedby={errors.date ? "sale-delivery-date-error" : undefined}
          />
          {err("date")}
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="sale-delivery-time">{t("sales.delivery.time")}</Label>
          <Input
            id="sale-delivery-time"
            type="time"
            value={d.time}
            onChange={(e) => update({ time: e.target.value })}
            aria-invalid={errors.time ? true : undefined}
            aria-describedby={errors.time ? "sale-delivery-time-error" : undefined}
          />
          {err("time")}
        </div>
      </div>

      <div className="space-y-1.5 px-1">
        <Label>{t("sales.delivery.address")}</Label>
        <div className="flex flex-wrap items-start gap-2">
          <p className="flex min-w-0 flex-1 items-start gap-1.5 text-sm text-text">
            <MapPin className="mt-0.5 size-3.5 shrink-0 text-text-muted" />
            <span>
              {isLoading ? t("common.loading") : chosen ? addressLine(chosen) || t("sales.delivery.addressNoText") : t("sales.delivery.noAddress")}
              {chosen?.is_primary ? <span className="ml-1.5 text-xs text-text-muted">({t("sales.delivery.primary")})</span> : null}
            </span>
          </p>
          <Button type="button" size="sm" variant="outline" onClick={() => setPickerOpen(true)} disabled={!customerId}>
            {t(chosen ? "sales.delivery.changeAddress" : "sales.delivery.addAddress")}
          </Button>
        </div>
        {err("addressId")}
      </div>

      <div className="grid gap-3 px-1 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="sale-delivery-charge">{t("sales.delivery.charge")}</Label>
          <Input
            id="sale-delivery-charge"
            type="number"
            inputMode="decimal"
            min={0}
            max={DELIVERY_MAX_CHARGE}
            step="0.01"
            value={d.charge}
            onChange={(e) => update({ charge: e.target.value })}
            aria-invalid={errors.charge ? true : undefined}
            aria-describedby={errors.charge ? "sale-delivery-charge-error" : "sale-delivery-charge-hint"}
          />
          {errors.charge ? err("charge") : <p id="sale-delivery-charge-hint" className="text-xs text-text-muted">{t("sales.delivery.chargeHint")}</p>}
        </div>
      </div>

      <div className="space-y-1.5 px-1">
        <Label htmlFor="sale-delivery-description">{t("sales.delivery.description")}</Label>
        <textarea
          id="sale-delivery-description"
          rows={2}
          maxLength={DELIVERY_MAX_DESCRIPTION}
          value={d.description}
          onChange={(e) => update({ description: e.target.value })}
          placeholder={t("sales.delivery.descriptionPlaceholder")}
          className="w-full rounded-xl border border-border bg-surface px-3 py-2 text-sm text-text outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/30"
        />
        {err("description")}
      </div>

      {pickerOpen ? (
        <AddressPickerModal
          open
          onOpenChange={setPickerOpen}
          orgId={orgId}
          customerId={customerId}
          selectedAddressId={d.addressId}
          onSelect={(a) => {
            update({ addressId: a.id })
            setPickerOpen(false)
          }}
        />
      ) : null}
    </Card>
  )
}
