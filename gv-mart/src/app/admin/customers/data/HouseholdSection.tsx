import { useState } from "react"
import { useTranslation } from "react-i18next"
import { Loader2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { ChoiceSelect } from "@/components/shared/ChoiceSelect"
import { useSaveHousehold } from "@/hooks/useCustomerData"
import { ADDRESS_TYPES, WATER_SOURCES } from "@/lib/validation/customer"
import { FIELD_W, NO_SPINNER } from "@/lib/fieldWidth"
import { cn } from "@/lib/utils"
import type { CustomerData, WaterSourceValue } from "@/services/customerData"
import type { Enums } from "@/types/database"
import { DataSection } from "./shared"
import { errorText } from "./helpers"

const EXTERNAL_SOURCES = WATER_SOURCES.filter((s) => s !== "other")

type Form = {
  familySize: string
  addressType: Enums<"address_type"> | ""
  ownership: Enums<"ownership_type"> | ""
  waterSource: WaterSourceValue | ""
  waterSourceOther: string
  externalWaterSource: WaterSourceValue | ""
}

const toForm = (h: CustomerData["household"]): Form => ({
  familySize: h.family_size?.toString() ?? "",
  addressType: h.address_type ?? "",
  ownership: h.ownership ?? "",
  waterSource: h.water_source ?? "",
  waterSourceOther: h.water_source_other ?? "",
  externalWaterSource: h.external_water_source ?? "",
})

/** Section 1: family size, property type + ownership (on the primary address), drinking and external water source. */
export function HouseholdSection({ customerId, household }: { customerId: string; household: CustomerData["household"] }) {
  const { t } = useTranslation()
  const save = useSaveHousehold(customerId)
  const saved = toForm(household)
  const [form, setForm] = useState<Form>(saved)
  const set = <K extends keyof Form>(k: K, v: Form[K]) => setForm((f) => ({ ...f, [k]: v }))
  const dirty = JSON.stringify(form) !== JSON.stringify(saved)
  const family = form.familySize.trim() === "" ? null : Number(form.familySize)
  const familyBad = family != null && !(Number.isInteger(family) && family >= 1 && family <= 30)
  const noAddress = !household.address_id

  const onSave = () => {
    if (familyBad) return
    save.mutate({
      familySize: family,
      addressType: form.addressType || null,
      ownership: form.ownership || null,
      waterSource: form.waterSource || null,
      waterSourceOther: form.waterSourceOther.trim() || null,
      externalWaterSource: form.externalWaterSource || null,
    })
  }

  return (
    <DataSection n={1} title={t("customers.data.household.title")}>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="cdf-family">{t("customers.data.household.familySize")}</Label>
          <Input
            id="cdf-family"
            type="number"
            inputMode="numeric"
            min={1}
            max={30}
            className={cn(FIELD_W.qty, NO_SPINNER)}
            value={form.familySize}
            aria-invalid={familyBad || undefined}
            aria-describedby={familyBad ? "cdf-family-error" : undefined}
            onChange={(e) => set("familySize", e.target.value)}
          />
          {familyBad ? (
            <p id="cdf-family-error" role="alert" className="text-xs text-danger">
              {t("customers.data.household.familySizeRange")}
            </p>
          ) : null}
        </div>
        <div />
        <ChoiceSelect
          id="cdf-property"
          label={t("customers.data.household.propertyType")}
          value={form.addressType}
          disabled={noAddress}
          options={ADDRESS_TYPES.map((v) => ({ value: v, label: t(`customers.form.${v}`) }))}
          onChange={(v) => set("addressType", v)}
        />
        <ChoiceSelect
          id="cdf-ownership"
          label={t("customers.data.household.ownership")}
          value={form.ownership}
          disabled={noAddress}
          options={(["own", "rental"] as const).map((v) => ({ value: v, label: t(`customers.data.household.ownershipOptions.${v}`) }))}
          onChange={(v) => set("ownership", v)}
        />
        {noAddress ? <p className="text-xs text-text-muted sm:col-span-2">{t("customers.data.household.noAddressHint")}</p> : null}
        <ChoiceSelect
          id="cdf-drinking"
          label={t("customers.data.household.drinkingSource")}
          value={form.waterSource}
          options={WATER_SOURCES.map((s) => ({ value: s, label: t(`customers.detail.waterSourceOptions.${s}`) }))}
          onChange={(v) => set("waterSource", v)}
        />
        <ChoiceSelect
          id="cdf-external"
          label={t("customers.data.household.externalSource")}
          value={form.externalWaterSource}
          options={EXTERNAL_SOURCES.map((s) => ({ value: s, label: t(`customers.detail.waterSourceOptions.${s}`) }))}
          onChange={(v) => set("externalWaterSource", v)}
        />
        {form.waterSource === "other" ? (
          <Input
            aria-label={t("customers.detail.waterSourceOtherPlaceholder")}
            placeholder={t("customers.detail.waterSourceOtherPlaceholder")}
            maxLength={100}
            value={form.waterSourceOther}
            onChange={(e) => set("waterSourceOther", e.target.value)}
          />
        ) : null}
      </div>
      {save.isError ? (
        <p role="alert" className="text-xs text-danger">
          {errorText(save.error)}
        </p>
      ) : null}
      <div className="flex justify-end">
        <Button size="sm" onClick={onSave} disabled={!dirty || familyBad || save.isPending}>
          {save.isPending ? <Loader2 className="size-3.5 animate-spin" /> : t("common.save")}
        </Button>
      </div>
    </DataSection>
  )
}
