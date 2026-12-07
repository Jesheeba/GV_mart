import { useTranslation } from "react-i18next"
import { Repeat } from "lucide-react"
import { Card } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { ChoiceSelect } from "@/components/shared/ChoiceSelect"
import { EMPTY_EXCHANGE, EXCHANGE_CONDITIONS, exchangeErrors, type SaleCartState, type SaleExchange } from "./types"

/**
 * old-unit exchange (2026-12-04, owner): the customer's old unit taken as part payment. The value comes off the product
 * bill after GST; sales staff are capped at Settings' % (a master can go above) — checked at Generate and by create_sale.
 * The unit is collected on the delivery trip (or at the counter from the bill page).
 */
export function ExchangeCard({ cart, setCart }: { cart: SaleCartState; setCart: (updater: (c: SaleCartState) => SaleCartState) => void }) {
  const { t } = useTranslation()
  if (cart.productLines.length === 0) return null
  const e = { ...EMPTY_EXCHANGE, ...cart.exchange }
  const errors = exchangeErrors(cart)
  const update = (patch: Partial<SaleExchange>) => setCart((c) => ({ ...c, exchange: { ...EMPTY_EXCHANGE, ...c.exchange, ...patch } }))
  const err = (k: keyof typeof errors) =>
    errors[k] ? (
      <p id={`exchange-${k}-error`} role="alert" className="text-xs text-danger">
        {t(errors[k]!)}
      </p>
    ) : null

  return (
    <Card size="sm" className="gap-3 px-4">
      <label className="flex items-center gap-2 px-1 text-sm font-semibold text-text">
        <input type="checkbox" checked={e.enabled} onChange={(ev) => update({ enabled: ev.target.checked })} />
        <Repeat className="size-4 text-text-muted" />
        {t("exchange.toggle")}
      </label>
      {e.enabled ? (
        <div className="space-y-3 px-1">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="exchange-description">{t("exchange.description")}</Label>
              <Input
                id="exchange-description"
                maxLength={200}
                placeholder={t("exchange.descriptionPlaceholder")}
                value={e.description}
                onChange={(ev) => update({ description: ev.target.value })}
                aria-invalid={errors.description ? true : undefined}
                aria-describedby={errors.description ? "exchange-description-error" : undefined}
              />
              {err("description")}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="exchange-serial">{t("exchange.serial")}</Label>
              <Input id="exchange-serial" maxLength={60} value={e.serial} onChange={(ev) => update({ serial: ev.target.value })} />
              {err("serial")}
            </div>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <ChoiceSelect
              id="exchange-condition"
              label={t("exchange.condition")}
              value={e.condition}
              options={EXCHANGE_CONDITIONS.map((c) => ({ value: c, label: t(`exchange.conditions.${c}`) }))}
              onChange={(v) => update({ condition: v })}
              error={errors.condition ? t(errors.condition) : undefined}
            />
            <div className="space-y-1.5">
              <Label htmlFor="exchange-value">{t("exchange.value")}</Label>
              <Input
                id="exchange-value"
                type="number"
                inputMode="decimal"
                min={0}
                step="0.01"
                value={e.value}
                onChange={(ev) => update({ value: ev.target.value })}
                aria-invalid={errors.value ? true : undefined}
                aria-describedby={errors.value ? "exchange-value-error" : "exchange-value-hint"}
              />
              {errors.value ? err("value") : <p id="exchange-value-hint" className="text-xs text-text-muted">{t("exchange.valueHint")}</p>}
            </div>
          </div>
        </div>
      ) : null}
    </Card>
  )
}
