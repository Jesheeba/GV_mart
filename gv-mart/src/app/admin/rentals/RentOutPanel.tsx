import { useEffect, useMemo, useState } from "react"
import { OFFICE_PAYMENT_MODES, paymentDetailPayload } from "@/lib/paymentModes"
import { PaymentModeFields } from "@/components/shared/PaymentModeFields"
import { getIstNow } from "@/lib/ist"
import { useTranslation } from "react-i18next"
import { zodResolver } from "@hookform/resolvers/zod"
import { useForm } from "react-hook-form"
import { Loader2, Search } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Label } from "@/components/ui/label"
import { DatePicker } from "@/components/ui/date-picker"
import { Autocomplete } from "@/components/shared/Autocomplete"
import { ChoiceSelect } from "@/components/shared/ChoiceSelect"
import { GstSummary } from "@/components/shared/GstSummary"
import { defaultGstMode, gstModeParts, type GstMode } from "@/lib/sale-calc"
import { useProfile } from "@/hooks/useProfile"
import { useCustomer, useCustomerAutocomplete } from "@/hooks/useCustomers"
import { productsHooks, rentalPlansHooks, useSettings } from "@/hooks/useMasters"
import { useCreateRental } from "@/hooks/useRentals"
import { rentOutSchema, type RentOutInput } from "@/lib/validation/rentals"
import { addressLocalityText } from "@/lib/address"
import { focusChoice } from "@/lib/utils"
import { ProductPicker } from "@/components/shared/ItemPicker"


function addressLine(
  a: Parameters<typeof addressLocalityText>[0] & { area: string | null; pincode: string | null }
) {
  return [addressLocalityText(a), a.area, a.pincode].filter(Boolean).join(", ")
}

/** Inline "Rent Out" panel (Item D5) — same inline-expand pattern
 * SellAmcPanel.tsx already uses for AMC, on its own dedicated Rentals page
 * rather than folded into the New Sale wizard (rent has no cart, no
 * warranty, no gift threshold — a genuinely different lifecycle). */
export function RentOutPanel({ onClose, onRented }: { onClose: () => void; onRented: () => void }) {
  const { t } = useTranslation()
  const { data: profile } = useProfile()
  const orgId = profile?.org_id

  const [customerSearch, setCustomerSearch] = useState("")
  const [customerLabel, setCustomerLabel] = useState("")
  const customerAutocomplete = useCustomerAutocomplete(orgId, customerSearch)
  const { data: products } = productsHooks.useList(orgId)
  const activeProducts = useMemo(() => (products ?? []).filter((p) => p.is_active), [products])
  const { data: plans } = rentalPlansHooks.useList(orgId)
  const createRental = useCreateRental()
  const { data: orgSettings } = useSettings(orgId)
  // null = org default until staff flip the switch; the choice is kept on the contract for every monthly bill
  const [gstChoice, setGstChoice] = useState<GstMode | null>(null)
  const gstMode = gstChoice ?? defaultGstMode(orgSettings?.prices_include_gst)
  const { gstInclusive, noGst } = gstModeParts(gstMode, 0)
  const gstRate = Number(orgSettings?.gst_rate ?? 0)

  const form = useForm<RentOutInput>({
    resolver: zodResolver(rentOutSchema),
    mode: "onChange",
    defaultValues: {
      customerId: "",
      productId: "",
      planId: "",
      addressId: "",
      startDate: getIstNow().date,
      // Unchosen until staff pick one (choice-no-preselect).
      paymentMethod: undefined,
      txnId: "",
      paymentDescription: "",
    },
  })

  const customerId = form.watch("customerId")
  const { data: customer } = useCustomer(customerId || undefined)
  const addresses = customer?.addresses ?? []

  // Reset the address choice whenever the customer changes — an address id
  // from the previous customer would otherwise silently linger selected.
  useEffect(() => {
    form.setValue("addressId", "")
  }, [customerId, form])

  const paymentMethod = form.watch("paymentMethod")
  const selectedPlan = (plans ?? []).find((p) => p.id === form.watch("planId"))

  async function onSubmit(values: RentOutInput) {
    await createRental.mutateAsync({
      orgId: orgId!,
      customerId: values.customerId,
      productId: values.productId,
      planId: values.planId,
      addressId: values.addressId,
      startDate: values.startDate,
      paymentMethod: values.paymentMethod,
      ...paymentDetailPayload(values.paymentMethod, values.txnId, values.paymentDescription),
      gstInclusive,
      noGst,
    })
    onRented()
  }

  return (
    <Card className="gap-3 px-5">
      <div className="flex items-center justify-between">
        <h2 className="text-sm font-semibold text-text">{t("rentals.rentOut.title")}</h2>
        <Button size="sm" variant="ghost" onClick={onClose}>
          {t("common.cancel")}
        </Button>
      </div>

      <div className="space-y-1.5">
        <Label>{t("rentals.rentOut.customer")}</Label>
        <Autocomplete
          value={customerId ? customerLabel : customerSearch}
          onChange={(v) => {
            setCustomerSearch(v)
            form.setValue("customerId", "", { shouldValidate: true })
          }}
          suggestions={customerAutocomplete.data ?? []}
          loading={customerAutocomplete.isFetching}
          icon={<Search className="size-4" />}
          emptyMessage={t("common.noData")}
          getKey={(c) => c.id}
          getLabel={(c) => (
            <span>
              <span className="font-medium">{c.name}</span> <span className="text-text-muted">{c.mobile}</span>
            </span>
          )}
          onSelect={(c) => {
            form.setValue("customerId", c.id, { shouldValidate: true })
            setCustomerLabel(c.mobile ? `${c.name} · ${c.mobile}` : c.name)
          }}
        />
        {form.formState.errors.customerId ? <p className="text-xs text-danger">{t(form.formState.errors.customerId.message!)}</p> : null}
      </div>

      {customerId ? (
        <div className="space-y-1.5">
          <Label>{t("rentals.rentOut.address")}</Label>
          <select {...form.register("addressId")} className="h-10 w-full rounded-xl border border-border bg-surface px-3 text-sm text-text outline-none">
            <option value="">{t("common.notSet")}</option>
            {addresses.map((a) => (
              <option key={a.id} value={a.id}>
                {addressLine(a)}
              </option>
            ))}
          </select>
          {form.formState.errors.addressId ? <p className="text-xs text-danger">{t(form.formState.errors.addressId.message!)}</p> : null}
        </div>
      ) : null}

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div className="space-y-1.5">
          <Label>{t("rentals.rentOut.product")}</Label>
          <ProductPicker
            products={activeProducts}
            value={form.watch("productId")}
            onChange={(id) => form.setValue("productId", id, { shouldValidate: true })}
            placeholder={t("sales.items.selectProduct")}
            inputClassName="h-10"
            ariaInvalid={!!form.formState.errors.productId}
            // Renting out takes one unit from the warehouse, so a new product needs opening stock.
            quickAdd={{ orgId, stockQty: "1" }}
          />
          {form.formState.errors.productId ? <p className="text-xs text-danger">{t(form.formState.errors.productId.message!)}</p> : null}
        </div>
        <div className="space-y-1.5">
          <Label>{t("rentals.rentOut.plan")}</Label>
          <select {...form.register("planId")} className="h-10 w-full rounded-xl border border-border bg-surface px-3 text-sm text-text outline-none">
            <option value="">{t("common.notSet")}</option>
            {(plans ?? []).map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} · ₹{p.monthly_rate}/mo
              </option>
            ))}
          </select>
          {form.formState.errors.planId ? <p className="text-xs text-danger">{t(form.formState.errors.planId.message!)}</p> : null}
        </div>
        <div className="space-y-1.5">
          <Label>{t("rentals.rentOut.startDate")}</Label>
          <DatePicker value={form.watch("startDate")} onChange={(v) => form.setValue("startDate", v, { shouldValidate: true })} className="w-44" />
        </div>
      </div>

      {selectedPlan ? (
        <div className="space-y-1 px-1">
          <p className="text-sm text-text">{t("rentals.rentOut.monthlyTotal", { amount: `₹${selectedPlan.monthly_rate}` })}</p>
          <GstSummary net={Number(selectedPlan.monthly_rate)} rate={gstRate} mode={gstMode} onModeChange={setGstChoice} totalLabel={t("rentals.rentOut.monthlyPayable")} />
        </div>
      ) : null}

      <div className="space-y-1.5">
        <ChoiceSelect
          id="rent-payment-method"
          label={t("sales.payment.method")}
          value={paymentMethod}
          options={OFFICE_PAYMENT_MODES.map((m) => ({ value: m, label: t(`sales.payment.${m}`) }))}
          // "" (Not set) is kept as-is so the schema rejects it with the method-required message.
          onChange={(v) => form.setValue("paymentMethod", v as RentOutInput["paymentMethod"], { shouldValidate: true })}
          error={form.formState.errors.paymentMethod ? t(form.formState.errors.paymentMethod.message!) : undefined}
          className="sm:max-w-xs"
        />
        <div className="pt-2">
          <PaymentModeFields
            idPrefix="rent-payment"
            mode={paymentMethod}
            refValue={form.watch("txnId") ?? ""}
            descValue={form.watch("paymentDescription") ?? ""}
            onRefChange={(v) => form.setValue("txnId", v, { shouldValidate: form.formState.isSubmitted })}
            onDescChange={(v) => form.setValue("paymentDescription", v, { shouldValidate: form.formState.isSubmitted })}
            errors={{
              ref: form.formState.errors.txnId ? t(form.formState.errors.txnId.message!) : undefined,
              desc: form.formState.errors.paymentDescription ? t(form.formState.errors.paymentDescription.message!) : undefined,
            }}
          />
        </div>
      </div>

      {createRental.error ? <p className="rounded-xl bg-danger/10 px-3.5 py-2.5 text-sm text-danger">{(createRental.error as Error).message}</p> : null}

      <div className="flex justify-end">
        <Button
          onClick={form.handleSubmit(onSubmit, (errs) => {
            // The method select isn't a registered input, so react-hook-form can't focus it itself.
            if (errs.paymentMethod && Object.keys(errs).length === 1) focusChoice("rent-payment-method")
          })}
          disabled={createRental.isPending}>
          {createRental.isPending ? <Loader2 className="size-4 animate-spin" /> : t("rentals.rentOut.submit")}
        </Button>
      </div>
    </Card>
  )
}
