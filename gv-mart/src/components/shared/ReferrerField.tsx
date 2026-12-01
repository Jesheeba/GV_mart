import { useState } from "react"
import { useTranslation } from "react-i18next"
import { Search, UserPlus, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Autocomplete } from "@/components/shared/Autocomplete"
import { ReferrerPicker } from "@/components/shared/ReferrerPicker"
import { QuickAddCustomerDialog } from "@/components/shared/QuickAddCustomerDialog"
import { useCustomerAutocomplete } from "@/hooks/useCustomers"
import { useActiveReferrers } from "@/hooks/useReferrals"
import {
  DEFAULT_REFERRER_KINDS,
  decodeStaffOption,
  encodeStaffOption,
  isOwnCustomerHidden,
  kindForChoice,
  referrerChoice,
  referrerChoices,
  switchReferrerKind,
  type ReferrerChoice,
  type ReferrerKind,
  type ReferrerValue,
} from "@/lib/referrer"

const selectClass = "h-10 w-full rounded-xl border border-border bg-surface px-3 text-sm text-text outline-none sm:max-w-xs"

/**
 * One "Referred by" control for every screen (build-docs/features/referral-sources.md).
 * Owner 2026-12-01: the chooser offers only two categories — GV staff
 * (technicians + sales/office staff in one grouped list) or Customer (search,
 * with an "Add new customer" button for referrers not in the system yet).
 * Internally a GV staff pick is still kind technician/staff, so every save
 * path and finder-credit rule is unchanged.
 *
 * `kinds` narrows what the screen can save (e.g. the lead edit card can't save
 * technician/staff). With a single choice the chooser is hidden.
 * `legacyChooser`: the lead form keeps its original one-option-per-kind chooser
 * (Technician / Sales person / Existing customer / Someone else) — owner
 * 2026-12-01: "leave the lead section".
 * `excludeCustomerId` keeps the customer being billed/created out of the
 * results — nobody refers themselves (the DB rejects it too).
 */
export function ReferrerField({
  idPrefix,
  orgId,
  value,
  onChange,
  kinds = DEFAULT_REFERRER_KINDS,
  excludeCustomerId,
  label,
  technicians,
  allowQuickAdd = true,
  legacyChooser = false,
}: {
  idPrefix: string
  orgId: string | undefined
  value: ReferrerValue
  onChange: (next: ReferrerValue) => void
  kinds?: readonly ReferrerKind[]
  excludeCustomerId?: string | null
  label?: string
  /**
   * Sale / Complaint / AMC: their technician referrer is a technicians.id (finder
   * credit), not a profile id. Passing the screen's list makes the GV staff
   * list's technician group come from it, so `value.userId` holds a technicians.id there.
   */
  technicians?: { id: string; full_name: string }[]
  /** Only master/sales staff can create customers (RLS) — hide quick-add for other roles. */
  allowQuickAdd?: boolean
  legacyChooser?: boolean
}) {
  const { t } = useTranslation()
  const [search, setSearch] = useState("")
  const [quickAddOpen, setQuickAddOpen] = useState(false)
  const choices = referrerChoices(kinds)
  const ownChoice = referrerChoice(value.kind)
  const choice: ReferrerChoice = choices.includes(ownChoice) ? ownChoice : choices[0]
  const legacyKind = kinds.includes(value.kind) ? value.kind : kinds[0]
  const showCustomer = legacyChooser ? legacyKind === "customer" : choice === "customer"
  const customerResults = useCustomerAutocomplete(showCustomer ? orgId : undefined, search)
  const suggestions = (customerResults.data ?? []).filter((c) => c.id !== excludeCustomerId)
  const ownCustomerHidden = search.trim() !== "" && isOwnCustomerHidden(customerResults.data ?? [], excludeCustomerId)

  const referrers = useActiveReferrers(!legacyChooser && choice === "gv_staff" ? orgId : undefined)
  const techOptions = !kinds.includes("technician")
    ? []
    : (technicians ?? (referrers.data ?? []).filter((r) => r.kind === "technician"))
  const staffOptions = kinds.includes("staff") ? (referrers.data ?? []).filter((r) => r.kind === "staff") : []
  const staffValue = value.kind === "technician" || value.kind === "staff" ? (value.userId ? encodeStaffOption(value.kind, value.userId) : "") : ""
  // audit 2026-12-01: a saved referrer who has since been deactivated is not in the active lists; keep them shown
  // instead of the select silently reading "None" (same rule as the task assignee select)
  const savedNotListed =
    !!staffValue && !referrers.isLoading && ![...techOptions, ...staffOptions].some((r) => r.id === value.userId)

  return (
    <div className="space-y-1.5">
      {legacyChooser && kinds.length > 1 ? (
        <div className="space-y-1">
          <label htmlFor={`${idPrefix}-kind`} className="block text-xs font-medium text-text-muted">
            {label ?? t("referrer.label")}
          </label>
          <select
            id={`${idPrefix}-kind`}
            value={legacyKind}
            onChange={(e) => {
              setSearch("")
              onChange(switchReferrerKind(value, e.target.value as ReferrerKind))
            }}
            className={selectClass}
          >
            {kinds.map((k) => (
              <option key={k} value={k}>
                {t(`referrer.kind.${k}`)}
              </option>
            ))}
          </select>
        </div>
      ) : null}

      {legacyChooser && (legacyKind === "technician" || legacyKind === "staff") ? (
        <ReferrerPicker
          id={`${idPrefix}-${legacyKind}`}
          orgId={orgId}
          kindFilter={legacyKind}
          label={t(legacyKind === "technician" ? "leads.referredBy.pickTechnician" : "referrer.pickStaff")}
          value={value.userId}
          onChange={(userId) => onChange({ ...value, kind: legacyKind, userId })}
        />
      ) : null}

      {!legacyChooser && choices.length > 1 ? (
        <div className="space-y-1">
          <label htmlFor={`${idPrefix}-kind`} className="block text-xs font-medium text-text-muted">
            {label ?? t("referrer.label")}
          </label>
          <select
            id={`${idPrefix}-kind`}
            value={choice}
            onChange={(e) => {
              setSearch("")
              onChange(switchReferrerKind(value, kindForChoice(e.target.value as ReferrerChoice, kinds)))
            }}
            className={selectClass}
          >
            {choices.map((c) => (
              <option key={c} value={c}>
                {t(`referrer.choice.${c}`)}
              </option>
            ))}
          </select>
        </div>
      ) : null}

      {!legacyChooser && choice === "gv_staff" ? (
        <div className="space-y-1">
          <label htmlFor={`${idPrefix}-staff`} className="block text-xs font-medium text-text-muted">
            {t("referrer.pickGvStaff")}
          </label>
          <select
            id={`${idPrefix}-staff`}
            value={staffValue}
            onChange={(e) => {
              const picked = decodeStaffOption(e.target.value)
              onChange(picked ? { ...value, kind: picked.kind, userId: picked.id } : { ...value, userId: "" })
            }}
            className={selectClass}
          >
            <option value="">{t("common.none")}</option>
            {savedNotListed ? <option value={staffValue}>{value.name.trim() || t("referrer.formerStaff")}</option> : null}
            {techOptions.length > 0 ? (
              <optgroup label={t("referrer.group.technicians")}>
                {techOptions.map((r) => (
                  <option key={r.id} value={encodeStaffOption("technician", r.id)}>
                    {r.full_name}
                  </option>
                ))}
              </optgroup>
            ) : null}
            {staffOptions.length > 0 ? (
              <optgroup label={t("referrer.group.staff")}>
                {staffOptions.map((r) => (
                  <option key={r.id} value={encodeStaffOption("staff", r.id)}>
                    {r.full_name}
                  </option>
                ))}
              </optgroup>
            ) : null}
          </select>
        </div>
      ) : null}

      {showCustomer ? (
        // A name without an id = an old typed referrer ("someone else", or saved before referred_by_customer_id existed); still show it.
        value.customerId || value.name.trim() ? (
          <div className="flex items-center gap-2 text-sm">
            <span className="font-medium">{value.name}</span>
            {value.phone ? <span className="text-text-muted">{value.phone}</span> : null}
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label={t("referrer.clearCustomer")}
              onClick={() => onChange({ ...value, customerId: "", name: "", phone: "" })}
            >
              <X />
            </Button>
          </div>
        ) : (
          <div className="space-y-1">
            <Autocomplete
              id={`${idPrefix}-customer`}
              // Owner 2026-12-01: a quarter of the row on wider screens (min 12rem so the placeholder fits); lead section untouched.
              className={legacyChooser ? undefined : "sm:w-1/4 sm:min-w-48"}
              value={search}
              onChange={setSearch}
              suggestions={suggestions}
              loading={customerResults.isFetching}
              placeholder={t("leads.referredBy.searchCustomerPlaceholder")}
              icon={<Search className="size-4" />}
              emptyMessage={t(ownCustomerHidden ? "referrer.ownCustomerHidden" : "common.noData")}
              getKey={(c) => c.id}
              getLabel={(c) => (
                <span>
                  <span className="font-medium">{c.name}</span> <span className="text-text-muted">{c.mobile}</span>
                </span>
              )}
              onSelect={(c) => {
                onChange({ ...value, kind: "customer", customerId: c.id, name: c.name, phone: c.mobile ?? "" })
                setSearch("")
              }}
              onCreate={allowQuickAdd ? () => setQuickAddOpen(true) : undefined}
              createLabel={t("referrer.addNewCustomer")}
            />
            {ownCustomerHidden ? (
              <p role="status" className="text-xs text-text-muted">
                {t("referrer.ownCustomerHidden")}
              </p>
            ) : null}
            {allowQuickAdd ? (
              <Button type="button" variant="outline" size="xs" onClick={() => setQuickAddOpen(true)}>
                <UserPlus data-icon="inline-start" />
                {t("referrer.addNewCustomer")}
              </Button>
            ) : null}
          </div>
        )
      ) : null}

      {legacyChooser && legacyKind === "other" ? (
        <div className="grid grid-cols-2 gap-2">
          <Input
            aria-label={t("leads.new.referredByName")}
            placeholder={t("leads.new.referredByName")}
            className="h-8 px-2.5"
            maxLength={120}
            value={value.name}
            onChange={(e) => onChange({ ...value, kind: "other", name: e.target.value })}
          />
          <Input
            aria-label={t("leads.new.referredByPhone")}
            type="tel"
            inputMode="tel"
            maxLength={20}
            placeholder={t("leads.new.referredByPhone")}
            className="h-8 max-w-40 px-2.5"
            value={value.phone}
            onChange={(e) => onChange({ ...value, kind: "other", phone: e.target.value })}
          />
        </div>
      ) : null}

      {/* Mounted per open so the typed search text prefills it fresh each time. */}
      {quickAddOpen ? (
        <QuickAddCustomerDialog
          open
          onOpenChange={setQuickAddOpen}
          orgId={orgId}
          initialText={search}
          onPicked={(c) => {
            if (c.id === excludeCustomerId) return
            onChange({ ...value, kind: "customer", customerId: c.id, name: c.name, phone: c.mobile })
            setSearch("")
          }}
        />
      ) : null}
    </div>
  )
}
