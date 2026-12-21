import { useEffect, useMemo, useRef, useState } from "react"
import { ReferrerField } from "@/components/shared/ReferrerField"
import { EMPTY_REFERRER, type ReferrerValue } from "@/lib/referrer"
import { useTranslation } from "react-i18next"
import { useNavigate, useSearchParams } from "react-router-dom"
import { zodResolver } from "@hookform/resolvers/zod"
import { Controller, useForm } from "react-hook-form"
import { Loader2, Pencil, Search, ShieldCheck, TriangleAlert } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { DatePicker } from "@/components/ui/date-picker"
import { Label } from "@/components/ui/label"
import { Card } from "@/components/ui/card"
import { Stepper } from "@/components/shared/Stepper"
import { SegButton } from "@/components/shared/SegButton"
import { ChoiceSelect } from "@/components/shared/ChoiceSelect"
import { Autocomplete } from "@/components/shared/Autocomplete"
import { DraftBanner } from "@/components/shared/DraftBanner"
import { NotInInventoryProductDialog } from "@/components/shared/NotInInventoryProductDialog"
import { AvailabilityTimeline } from "@/app/customer/components/AvailabilityTimeline"
import { addressLine } from "@/lib/address"
import type { TimeWindow } from "@/lib/booking-window"
import { useProfile } from "@/hooks/useProfile"
import { useCustomer, useCustomerAutocomplete, useCustomerExemptionWindows } from "@/hooks/useCustomers"
import { complaintTypesHooks, productCategoriesHooks, productsHooks, useQuickAddComplaintType, useSettings } from "@/hooks/useMasters"
import { matchesCategoryFilter } from "@/lib/productCategory"
import { quickAddText } from "@/lib/quickAdd"
import { useLocalDraft } from "@/hooks/useLocalDraft"
import {
  useCreateComplaintTicket,
  useCustomerAddresses,
  useDetectTicketType,
  useOwnedEquipment,
  useTechnicians,
} from "@/hooks/useService"
import {
  complaintAppointmentStepSchema,
  complaintDateOrToday,
  complaintDetailsStepSchema,
  EMPTY_COMPLAINT_DETAILS,
  type ComplaintAppointmentStepInput,
  type ComplaintDetailsForm,
  type ComplaintDetailsStepInput,
} from "@/lib/validation/service"
import { getIstNow } from "@/lib/ist"
import { formatDateTime } from "@/lib/formatDate"
import { useToast } from "@/components/ui/toast-context"
import { getConflictAppointmentInfo } from "@/services/service"
import { TicketTypeBadge } from "./TicketBadges"
import { productExtraParts, productMatchesQuery, productSearchLabel } from "@/lib/productSearch"
import { useReworkCandidate } from "@/hooks/useRework"

function todayInput() {
  return getIstNow().date
}

const PRIORITIES = ["very_urgent", "urgent", "normal"] as const
const DRAFT_KEY = "gv_mart_draft:admin_new_complaint"

/** Restorable subset of the wizard's state — see useLocalDraft. Skipped
 * entirely (key is null) when arriving via a customer's own "New Ticket"
 * link (?customerId=…): that's a fresh, context-established flow, and
 * resurrecting an older draft for a different customer over it would be
 * actively wrong, not helpful. */
type NewComplaintDraftData = {
  step: number
  customerId: string
  customerLabel: string
  customerSearch: string
  addressId: string
  equipmentMode: "owned" | "new" | "notInInventory"
  selectedOwnedProductId: string
  newProductId: string
  unlistedProductName: string
  // Drafts saved before 2026-11-26 carry the old "normal" default; restored as saved.
  details: ComplaintDetailsForm
  appointment: ComplaintAppointmentStepInput
  // Optional: drafts saved before 2026-11-26 don't have them. Without complaintTypeId a restored draft kept the
  // complaint text but lost its link to the complaint type (spare suggestions, standard minutes).
  complaintTypeId?: string | null
  /** Pre-2026-11-26 drafts only; restored as a technician referrer. */
  referredByTechnicianId?: string
  referrer?: ReferrerValue
}

export function NewComplaintPage() {
  const { t } = useTranslation()
  const { toast } = useToast()
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const prefilledCustomerId = searchParams.get("customerId")
  const { data: profile } = useProfile()
  const orgId = profile?.org_id

  const [step, setStep] = useState(0)
  // Only ever grows — tracks the furthest step reached so navigating back
  // (which decreases `step`) doesn't make already-completed steps lose their
  // checkmark in the Stepper below. See Stepper's `maxCompletedIndex` doc.
  const [maxStepReached, setMaxStepReached] = useState(0)

  // Step 1: customer
  const [customerSearch, setCustomerSearch] = useState("")
  const [customerId, setCustomerId] = useState("")
  const [customerLabel, setCustomerLabel] = useState("")
  const customerAutocomplete = useCustomerAutocomplete(orgId, customerSearch)

  // Arrived here from a customer's own detail page ("New Ticket") — that
  // customer is already established by context, so skip straight past the
  // redundant "search for them again" step instead of re-asking.
  const prefilledCustomer = useCustomer(prefilledCustomerId ?? undefined)

  // Step 2: equipment
  const owned = useOwnedEquipment(orgId, customerId || undefined)
  const addresses = useCustomerAddresses(customerId || undefined)
  const [addressId, setAddressId] = useState("")
  const [equipmentMode, setEquipmentMode] = useState<"owned" | "new" | "notInInventory">("owned")
  const [selectedOwnedProductId, setSelectedOwnedProductId] = useState("")
  const [newProductId, setNewProductId] = useState("")
  const [newProductSearch, setNewProductSearch] = useState("")
  const [unlistedProductName, setUnlistedProductName] = useState("")
  const [notInInventoryDialogOpen, setNotInInventoryDialogOpen] = useState(false)
  const { data: products } = productsHooks.useList(orgId)
  // Category filter above the product search (2026-12-02, owner): "" = all, "none" = Not set, else a product_categories.id.
  const [categoryFilter, setCategoryFilter] = useState("")
  const { data: productCategories } = productCategoriesHooks.useList(orgId)

  useEffect(() => {
    if (prefilledCustomer.data && !customerId) {
      setCustomerId(prefilledCustomer.data.id)
      setCustomerLabel(prefilledCustomer.data.mobile ? `${prefilledCustomer.data.name} · ${prefilledCustomer.data.mobile}` : prefilledCustomer.data.name)
      setEquipmentMode("owned")
      setStep(1)
      setMaxStepReached((m) => Math.max(m, 1))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prefilledCustomer.data])

  // `listCustomerAddresses` orders is_primary first, so [0] is always the
  // customer's primary address when one exists — default the ticket's
  // service address there instead of "None" (the previous default), since a
  // service call with no address is the exceptional case, not the norm.
  // Only fires while addressId is still empty, so it never clobbers an
  // admin's deliberate choice (including "None").
  useEffect(() => {
    if (!addressId && addresses.data && addresses.data.length > 0) {
      setAddressId(addresses.data[0].id)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [addresses.data])

  // Product first (2026-11-30, owner): every product row has exactly one brand + model, so they
  // follow from the product instead of being picked by hand. Skip/Revoke (20260923): active-only.
  const productSuggestions = useMemo(
    () =>
      (products ?? []).filter(
        (p) => p.is_active && matchesCategoryFilter(p.product_category_id, categoryFilter) && productMatchesQuery(p, newProductSearch)
      ),
    [products, newProductSearch, categoryFilter]
  )
  const newProduct = (products ?? []).find((p) => p.id === newProductId)

  const resolvedProductId = equipmentMode === "owned" ? selectedOwnedProductId : newProductId
  const resolvedProduct = (owned.data ?? []).find((o) => o.productId === resolvedProductId)
  const resolvedBrandId = equipmentMode === "owned" ? (resolvedProduct?.brandId ?? "") : (newProduct?.brand_id ?? "")
  const resolvedModelId = equipmentMode === "owned" ? (resolvedProduct?.modelId ?? "") : (newProduct?.model_id ?? "")
  // category comes from the products master (owned-equipment rows don't carry it).
  const resolvedProductCategory = (products ?? []).find((p) => p.id === resolvedProductId)?.category

  // Step 3: complaint details
  // Issue-based spare suggestions (2026-08-06) — the complaint_types row
  // resolved when the admin picked a suggestion from the "Name of complaint"
  // Autocomplete, rather than free-typing. Not form-managed (react-hook-form
  // only tracks nameOfComplaint's text) since it needs to reset to null
  // whenever that text is edited away from the selected suggestion.
  const [complaintTypeId, setComplaintTypeId] = useState<string | null>(null)
  const detailsForm = useForm<ComplaintDetailsForm, unknown, ComplaintDetailsStepInput>({
    resolver: zodResolver<ComplaintDetailsForm, unknown, ComplaintDetailsStepInput>(complaintDetailsStepSchema),
    mode: "onChange",
    defaultValues: EMPTY_COMPLAINT_DETAILS,
  })

  // Meeting spec E1: complaint-name master, filtered auto-suggest by the
  // resolved product's category, merged with any complaints scoped to this
  // specific product (product_id set). No product resolved -> no filter ->
  // empty suggestion list, field stays plain free text.
  const { data: complaintTypes } = complaintTypesHooks.useList(orgId)
  const nameOfComplaintValue = detailsForm.watch("nameOfComplaint")
  const filteredComplaintTypes = useMemo(() => {
    if (!resolvedProductId && !resolvedProductCategory) return []
    const term = (nameOfComplaintValue ?? "").trim().toLowerCase()
    const matches = (complaintTypes ?? []).filter(
      (ct) =>
        ((ct.product_id === null && ct.product_category === resolvedProductCategory) || ct.product_id === resolvedProductId) &&
        (!term || ct.label.toLowerCase().includes(term))
    )
    // Dedupe case-insensitive/trimmed label: a product-specific row copied
    // verbatim from its category default would otherwise show twice.
    const seenLabels = new Set<string>()
    return matches.filter((ct) => {
      const key = ct.label.trim().toLowerCase()
      if (seenLabels.has(key)) return false
      seenLabels.add(key)
      return true
    })
  }, [complaintTypes, resolvedProductId, resolvedProductCategory, nameOfComplaintValue])

  // Quick-add (2026-11-26): save a typed complaint name to the master list
  // for this product's category. Needs a resolved category (the master row
  // is category-scoped) and no exact match already in the suggestions.
  const quickAddComplaint = useQuickAddComplaintType()
  const newComplaintName =
    resolvedProductCategory && (profile?.role === "master" || profile?.role === "operation_admin")
      ? quickAddText(nameOfComplaintValue ?? "", filteredComplaintTypes.map((ct) => ct.label))
      : null
  function addComplaintName() {
    if (!newComplaintName || !resolvedProductCategory) return
    quickAddComplaint.mutate(
      { label: newComplaintName, category: resolvedProductCategory },
      {
        onSuccess: (ct) => {
          detailsForm.setValue("nameOfComplaint", ct.label, { shouldValidate: true })
          setComplaintTypeId(ct.id)
          toast.success(t("service.newComplaint.complaintNameAdded"))
        },
        onError: () => toast.error(t("service.newComplaint.complaintNameAddFailed")),
      }
    )
  }

  // Step 4: type auto-detect
  const detected = useDetectTicketType(orgId, customerId, resolvedProductId || null)

  // Step 5: appointment — exact UI/logic parity with the customer app's own
  // booking flow (BookServicePage.tsx's address + date + AvailabilityTimeline
  // step), replacing the admin-configured appointment-slot picker this
  // previously matched. See 20261024160000_admin_complaint_unavailable_
  // windows.sql for the RPC side of this change.
  const appointmentForm = useForm<ComplaintAppointmentStepInput>({
    resolver: zodResolver(complaintAppointmentStepSchema),
    mode: "onChange",
    defaultValues: { scheduledDate: todayInput(), unavailableWindows: [], autoAssign: true, technicianId: "" },
  })
  const { data: settings } = useSettings(orgId)
  // Rework suggestion: same customer + product finished inside the rework window -> offer the rework path.
  const reworkCandidate = useReworkCandidate(orgId, customerId || undefined, resolvedProductId || undefined, settings?.rework_window_days ?? 30)
  const exemptionWindows = useCustomerExemptionWindows(customerId || undefined)
  const workStart = (settings?.work_start ?? "09:00").slice(0, 5)
  const workEnd = (settings?.work_end ?? "19:30").slice(0, 5)
  const narrowThreshold = settings?.narrow_window_threshold_minutes ?? 90
  const estimatedMinutes = settings?.default_duration_paid_minutes ?? 45
  const exemptionBlocks: TimeWindow[] = (exemptionWindows.data ?? [])
    .filter((w) => w.is_active)
    .map((w) => ({ start: w.start_time.slice(0, 5), end: w.end_time.slice(0, 5) }))

  const createTicket = useCreateComplaintTicket()
  const { data: technicians } = useTechnicians(orgId)
  const [referrer, setReferrer] = useState<ReferrerValue>(EMPTY_REFERRER)

  // Local draft persistence — see useLocalDraft's doc comment. Disabled for
  // the prefilled-customer entry point (see NewComplaintDraftData).
  const draftKey = prefilledCustomerId ? null : DRAFT_KEY
  const draftSnapshot: NewComplaintDraftData = {
    step,
    customerId,
    customerLabel,
    customerSearch,
    addressId,
    equipmentMode,
    selectedOwnedProductId,
    newProductId,
    unlistedProductName,
    details: detailsForm.watch(),
    appointment: appointmentForm.watch(),
    complaintTypeId,
    referrer,
  }
  const { restoredDraft, wasRestored, discardDraft, clearDraft } = useLocalDraft<NewComplaintDraftData>(draftKey, draftSnapshot)
  const appliedDraftRef = useRef(false)
  useEffect(() => {
    if (appliedDraftRef.current || !restoredDraft) return
    appliedDraftRef.current = true
    if (restoredDraft.step != null) {
      setStep(restoredDraft.step)
      setMaxStepReached((m) => Math.max(m, restoredDraft.step))
    }
    if (restoredDraft.customerId) setCustomerId(restoredDraft.customerId)
    if (restoredDraft.customerLabel) setCustomerLabel(restoredDraft.customerLabel)
    if (restoredDraft.customerSearch) setCustomerSearch(restoredDraft.customerSearch)
    if (restoredDraft.addressId) setAddressId(restoredDraft.addressId)
    if (restoredDraft.equipmentMode) setEquipmentMode(restoredDraft.equipmentMode)
    if (restoredDraft.selectedOwnedProductId) setSelectedOwnedProductId(restoredDraft.selectedOwnedProductId)
    if (restoredDraft.newProductId) setNewProductId(restoredDraft.newProductId)
    if (restoredDraft.unlistedProductName) setUnlistedProductName(restoredDraft.unlistedProductName)
    if (restoredDraft.details) detailsForm.reset(restoredDraft.details)
    if (restoredDraft.appointment) {
      appointmentForm.reset({
        ...restoredDraft.appointment,
        scheduledDate: complaintDateOrToday(restoredDraft.appointment.scheduledDate, todayInput()),
      })
    }
    if (restoredDraft.complaintTypeId) setComplaintTypeId(restoredDraft.complaintTypeId)
    if (restoredDraft.referrer) setReferrer(restoredDraft.referrer)
    else if (restoredDraft.referredByTechnicianId) setReferrer({ ...EMPTY_REFERRER, kind: "technician", userId: restoredDraft.referredByTechnicianId })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [restoredDraft])

  function discardComplaintDraft() {
    discardDraft()
    setStep(0)
    setMaxStepReached(0)
    setCustomerId("")
    setCustomerLabel("")
    setCustomerSearch("")
    setAddressId("")
    setEquipmentMode("owned")
    setSelectedOwnedProductId("")
    setNewProductId("")
    setNewProductSearch("")
    setUnlistedProductName("")
    detailsForm.reset(EMPTY_COMPLAINT_DETAILS)
    appointmentForm.reset({ scheduledDate: todayInput(), unavailableWindows: [], autoAssign: true, technicianId: "" })
  }

  const steps = [
    { key: "customer", label: t("service.newComplaint.stepCustomer") },
    { key: "equipment", label: t("service.newComplaint.stepEquipment") },
    { key: "complaint", label: t("service.newComplaint.stepComplaint") },
    { key: "type", label: t("service.newComplaint.stepType") },
    { key: "priority", label: t("service.newComplaint.stepPriority") },
    { key: "appointment", label: t("service.newComplaint.stepAppointment") },
  ]

  async function goNext() {
    if (step === 0 && !customerId) return
    if (step === 2) {
      const valid = await detailsForm.trigger(["nameOfComplaint", "natureOfComplaint"])
      if (!valid) return
    }
    if (step === 4) {
      const valid = await detailsForm.trigger(["priority"])
      if (!valid) return
    }
    const next = Math.min(step + 1, steps.length - 1)
    setStep(next)
    setMaxStepReached((m) => Math.max(m, next))
  }

  async function handleSubmit() {
    // The stepper can jump back past a step: a priority set back to Not set (or an emptied name) must not slip through.
    if (!(await detailsForm.trigger())) {
      setStep(detailsForm.getFieldState("priority").invalid ? 4 : 2)
      return
    }
    const appointmentValid = await appointmentForm.trigger()
    if (!appointmentValid) return
    const appt = appointmentForm.getValues()
    const details = detailsForm.getValues()

    const result = await createTicket.mutateAsync({
      orgId: orgId!,
      customerId,
      addressId: addressId || null,
      productId: equipmentMode === "notInInventory" ? null : resolvedProductId || null,
      brandId: equipmentMode === "notInInventory" ? null : resolvedBrandId || null,
      modelId: equipmentMode === "notInInventory" ? null : resolvedModelId || null,
      unlistedProductName: equipmentMode === "notInInventory" ? unlistedProductName || null : null,
      nameOfComplaint: details.nameOfComplaint,
      natureOfComplaint: details.natureOfComplaint || null,
      complaintTypeId,
      priority: details.priority as ComplaintDetailsStepInput["priority"], // validated above
      channel: "call",
      // "always"/anytime mode was dropped from this form — every admin-
      // created ticket now gets a real date + slot, same as the customer app.
      appointmentMode: "datetime",
      autoAssign: appt.autoAssign,
      // Same plain date-string + unavailable-windows pair as
      // BookServicePage.tsx's own p_scheduled_date/p_unavailable_windows —
      // the RPC's p_scheduled_date is a `date`, not a timestamp, so no
      // UTC-midnight anchoring is needed here.
      scheduledDate: appt.scheduledDate || null,
      unavailableWindows: appt.unavailableWindows ?? [],
      referredByTechnicianId: referrer.kind === "technician" ? referrer.userId || null : null,
      referrer,
      // Urgent item 1 fix (2026-11-02): the master's explicit "Assign to"
      // pick, if any — "" (nothing picked) must become null, never a
      // fallback technician. The RPC gives this priority over autoAssign.
      technicianId: appt.technicianId || null,
    })

    // Urgent hotfix (2026-11-02): creating a complaint with an explicit
    // technician pick (or auto-assign) can silently fail the ASSIGNMENT
    // step even though the ticket itself is created fine -- most commonly
    // customerBusy (this customer already has another open job, even on a
    // completely different day -- that check has no date filter yet) or
    // technicianBusy. _create_complaint_ticket_internal never raises for a
    // failed assignment, it just returns assign_result.assigned=false, and
    // this page used to silently navigate away without ever looking at it
    // -- the master would see a brand-new unassigned ticket with zero
    // explanation of why. Always tell them, and always still navigate (the
    // ticket is never left orphaned/unknown-to-the-master): Force-reassign
    // is already available on the ticket detail page for both reason keys.
    const assignResult = result.assign_result as
      | { assigned?: boolean; reason_key?: string; conflict_appointment_id?: string }
      | null
      | undefined
    if (assignResult && assignResult.assigned === false) {
      let detail: string | null = null
      if (assignResult.conflict_appointment_id) {
        try {
          const info = await getConflictAppointmentInfo(assignResult.conflict_appointment_id)
          if (info) {
            detail = t(
              assignResult.reason_key === "service.assign.customerBusy"
                ? "service.assign.customerBusyDetail"
                : "service.assign.technicianBusyDetail",
              { job: info.jobLabel, from: formatDateTime(info.scheduledAt), to: formatDateTime(info.endsAt) }
            )
          }
        } catch {
          // fall through to the plain reason_key message below
        }
      }
      toast.error(
        `${t("service.newComplaint.createdUnassigned")} ${detail ?? t(assignResult.reason_key ?? "service.assign.technicianBusy")}`
      )
    }

    clearDraft()
    navigate(`/admin/service/${result.ticket_id}`)
  }

  const canGoNext =
    (step === 0 && !!customerId) ||
    (step === 1 && (!!resolvedProductId || (equipmentMode === "notInInventory" && !!unlistedProductName.trim()))) ||
    step === 2 ||
    step === 3 ||
    // Next stays enabled so goNext can show "Choose an option" under Not set.
    step === 4 ||
    false

  return (
    <div className="mx-auto max-w-4xl space-y-4 pt-2">
      <h1 className="text-2xl font-bold text-text">{t("service.newComplaint.title")}</h1>

      {draftKey ? (
        <DraftBanner
          restored={wasRestored}
          autosaveNote={t("service.newComplaint.draft.autosaveNote")}
          restoredNote={t("service.newComplaint.draft.restoredNote")}
          discardLabel={t("service.newComplaint.draft.discard")}
          discardWarning={t("service.newComplaint.draft.discardWarning")}
          confirmDiscardLabel={t("service.newComplaint.draft.confirmDiscard")}
          cancelLabel={t("common.cancel")}
          onConfirmDiscard={discardComplaintDraft}
        />
      ) : null}

      <Card className="px-5">
        <Stepper steps={steps} currentIndex={step} maxCompletedIndex={maxStepReached} onStepClick={setStep} />
      </Card>

      {step >= 2 && reworkCandidate.data ? (
        <Card className="gap-2 border-danger/30 bg-danger/5 px-5" role="status">
          <p className="text-sm font-semibold text-danger">{t("service.rework.suggestTitle")}</p>
          <p className="text-sm text-text">
            {t("service.rework.suggestBody", {
              id: reworkCandidate.data.ticketNo ?? reworkCandidate.data.id.slice(0, 8),
              date: formatDateTime(reworkCandidate.data.completedAt),
              technician: reworkCandidate.data.technicianName ?? "—",
            })}
          </p>
          <div>
            <Button type="button" size="sm" variant="outline" onClick={() => navigate(`/admin/service/${reworkCandidate.data!.id}?rework=1`)}>
              {t("service.rework.suggestAction")}
            </Button>
          </div>
        </Card>
      ) : null}

      {step === 0 ? (
        <Card className="gap-3 px-5">
          <Label htmlFor="customer-search">{t("service.newComplaint.customerSearch")}</Label>
          <Autocomplete
            id="customer-search"
            value={customerId ? customerLabel : customerSearch}
            onChange={(v) => {
              setCustomerSearch(v)
              setCustomerId("")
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
              setCustomerId(c.id)
              setCustomerLabel(c.mobile ? `${c.name} · ${c.mobile}` : c.name)
              setEquipmentMode("owned")
              setSelectedOwnedProductId("")
              setAddressId("")
            }}
          />
          {!customerId ? <p className="text-xs text-text-muted">{t("service.newComplaint.customerSearchHint")}</p> : null}
        </Card>
      ) : null}

      {step === 1 ? (
        <Card className="gap-3 px-5">
          <div className="space-y-1.5">
            <Label>{t("service.newComplaint.address")}</Label>
            <select
              value={addressId}
              onChange={(e) => setAddressId(e.target.value)}
              className="h-10 w-full rounded-xl border border-border bg-surface px-3 text-sm text-text outline-none"
            >
              <option value="">{t("service.newComplaint.addressNone")}</option>
              {(addresses.data ?? []).map((a) => (
                <option key={a.id} value={a.id}>
                  {addressLine(a) || a.id.slice(0, 8)}
                  {a.is_primary ? ` (${t("customers.detail.primary")})` : ""}
                </option>
              ))}
            </select>
          </div>

          <div className="flex gap-1 rounded-full bg-surface-alt p-1">
            {(["owned", "new", "notInInventory"] as const).map((m) => (
              <SegButton
                key={m}
                active={equipmentMode === m}
                onClick={() => (m === "notInInventory" ? setNotInInventoryDialogOpen(true) : setEquipmentMode(m))}
                className="flex-1 py-1.5 text-sm font-medium"
              >
                {t(`service.newComplaint.equipmentMode.${m}`)}
              </SegButton>
            ))}
          </div>

          {equipmentMode === "notInInventory" ? (
            <div className="flex items-center justify-between rounded-xl border border-border px-3.5 py-2.5">
              <span className="text-sm text-text">{unlistedProductName}</span>
              <Button type="button" size="icon-xs" variant="ghost" onClick={() => setNotInInventoryDialogOpen(true)}>
                <Pencil className="size-3.5" />
              </Button>
            </div>
          ) : equipmentMode === "owned" ? (
            owned.isLoading ? (
              <p className="text-sm text-text-muted">{t("common.loading")}</p>
            ) : (owned.data ?? []).length === 0 ? (
              <p className="text-sm text-text-muted">{t("service.newComplaint.noOwnedEquipment")}</p>
            ) : (
              <div className="space-y-2">
                {(owned.data ?? []).map((o) => (
                  <button
                    key={o.productId}
                    type="button"
                    onClick={() => setSelectedOwnedProductId(o.productId)}
                    className={`block w-full rounded-xl border px-3.5 py-2.5 text-left text-sm transition-colors ${
                      selectedOwnedProductId === o.productId ? "border-accent bg-accent-soft" : "border-border"
                    }`}
                  >
                    <span className="font-medium text-text">{o.productName}</span>{" "}
                    <span className="text-text-muted">{[...productExtraParts(o.productName ?? "", o.brandName, o.modelName), ...(o.categoryName ? [o.categoryName] : [])].join(" · ")}</span>
                  </button>
                ))}
              </div>
            )
          ) : (
            <div className="space-y-3">
              <div className="space-y-1.5">
                <Label htmlFor="new-complaint-category">{t("masters.products.productCategory")}</Label>
                <select
                  id="new-complaint-category"
                  value={categoryFilter}
                  onChange={(e) => {
                    const next = e.target.value
                    setCategoryFilter(next)
                    // A product already picked from another category no longer fits: clear it.
                    if (newProduct && !matchesCategoryFilter(newProduct.product_category_id, next)) setNewProductId("")
                  }}
                  className="h-10 w-full rounded-xl border border-border bg-surface px-3 text-sm text-text outline-none"
                >
                  <option value="">{t("masters.products.productCategoryFilterAll")}</option>
                  <option value="none">{t("common.notSet")}</option>
                  {(productCategories ?? [])
                    .filter((c) => c.is_active)
                    .map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                </select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="new-complaint-product">{t("service.newComplaint.product")}</Label>
                <Autocomplete
                  id="new-complaint-product"
                  value={newProduct ? productSearchLabel(newProduct) : newProductSearch}
                  onChange={(v) => {
                    setNewProductSearch(v)
                    setNewProductId("")
                  }}
                  onSelect={(p) => {
                    setNewProductId(p.id)
                    setNewProductSearch("")
                  }}
                  suggestions={productSuggestions}
                  openOnFocus
                  placeholder={t("service.newComplaint.productSearchPlaceholder")}
                  icon={<Search className="size-4" />}
                  emptyMessage={t("common.noData")}
                  getKey={(p) => p.id}
                  getLabel={(p) => productSearchLabel(p)}
                  inputClassName="h-10"
                />
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="new-complaint-brand">{t("service.newComplaint.brand")}</Label>
                  <Input id="new-complaint-brand" readOnly tabIndex={-1} value={newProduct?.brands?.name ?? ""} placeholder={t("common.notSet")} className="h-10 bg-surface-alt" />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="new-complaint-model">{t("service.newComplaint.model")}</Label>
                  <Input id="new-complaint-model" readOnly tabIndex={-1} value={newProduct?.models?.name ?? ""} placeholder={t("common.notSet")} className="h-10 bg-surface-alt" />
                </div>
              </div>
            </div>
          )}
        </Card>
      ) : null}

      <NotInInventoryProductDialog
        open={notInInventoryDialogOpen}
        initialValue={unlistedProductName}
        onOpenChange={setNotInInventoryDialogOpen}
        onSave={(name) => {
          setUnlistedProductName(name)
          setEquipmentMode("notInInventory")
          setNotInInventoryDialogOpen(false)
        }}
      />

      {step === 2 ? (
        <Card className="gap-3 overflow-visible px-5">
          <div className="space-y-1.5">
            <Label htmlFor="nameOfComplaint">{t("service.newComplaint.nameOfComplaint")}</Label>
            <Autocomplete
              id="nameOfComplaint"
              value={nameOfComplaintValue ?? ""}
              onChange={(v) => {
                detailsForm.setValue("nameOfComplaint", v, { shouldValidate: true })
                setComplaintTypeId(null)
              }}
              suggestions={filteredComplaintTypes}
              placeholder={t("service.newComplaint.nameOfComplaintPlaceholder")}
              emptyMessage={t("common.noData")}
              getKey={(ct) => ct.id}
              getLabel={(ct) => ct.label}
              onSelect={(ct) => {
                detailsForm.setValue("nameOfComplaint", ct.label, { shouldValidate: true })
                setComplaintTypeId(ct.id)
              }}
              openOnFocus
              onCreate={newComplaintName ? addComplaintName : undefined}
              createLabel={t("common.quickAdd", { text: newComplaintName })}
              creating={quickAddComplaint.isPending}
            />
            {detailsForm.formState.errors.nameOfComplaint ? (
              <p className="text-xs text-danger">{t(detailsForm.formState.errors.nameOfComplaint.message!)}</p>
            ) : null}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="natureOfComplaint">{t("service.newComplaint.natureOfComplaint")}</Label>
            <Input
              id="natureOfComplaint"
              placeholder={t("service.newComplaint.natureOfComplaintPlaceholder")}
              {...detailsForm.register("natureOfComplaint")}
            />
            <p className="text-xs text-text-muted">{t("service.newComplaint.natureOfComplaintHint")}</p>
          </div>
        </Card>
      ) : null}

      {step === 3 ? (
        <Card className="gap-3 px-5">
          {detected.isLoading ? (
            <p className="flex items-center gap-2 text-sm text-text-muted">
              <Loader2 className="size-4 animate-spin" /> {t("common.loading")}
            </p>
          ) : detected.data ? (
            <div className="space-y-2">
              <div className="flex items-center gap-2">
                <TicketTypeBadge type={detected.data.type} />
                {detected.data.type === "paid" ? (
                  <span className="flex items-center gap-1 text-xs text-text-muted">
                    <TriangleAlert className="size-3.5" /> {t("service.newComplaint.typeNotSelectable")}
                  </span>
                ) : (
                  <span className="flex items-center gap-1 text-xs text-success">
                    <ShieldCheck className="size-3.5" /> {t(detected.data.reason_key)}
                  </span>
                )}
              </div>
              {detected.data.type === "amc" ? (
                <p className="text-xs text-text-muted">
                  {t("service.newComplaint.amcCoverage", {
                    start: detected.data.amc_start_date,
                    expiry: detected.data.amc_expiry_date,
                  })}
                </p>
              ) : null}
              {detected.data.type === "warranty" ? (
                <p className="text-xs text-text-muted">
                  {t("service.newComplaint.warrantyCoverage", {
                    start: detected.data.warranty_start_date,
                    expiry: detected.data.warranty_expiry_date,
                  })}
                </p>
              ) : null}
              {detected.data.type === "paid" ? <p className="text-xs text-text-muted">{t("service.newComplaint.paidHint")}</p> : null}
            </div>
          ) : null}
        </Card>
      ) : null}

      {step === 4 ? (
        <Card className="gap-3 px-5">
          <ChoiceSelect
            id="complaintPriority"
            label={t("service.newComplaint.priority")}
            value={detailsForm.watch("priority")}
            options={PRIORITIES.map((p) => ({ value: p, label: t(`service.priority.${p}`) }))}
            onChange={(v) => detailsForm.setValue("priority", v, { shouldValidate: true })}
            error={detailsForm.formState.errors.priority ? t(detailsForm.formState.errors.priority.message!) : undefined}
          />
        </Card>
      ) : null}

      {step === 5 ? (
        <Card className="gap-3 px-5">
          <div className="space-y-1.5">
            <Label>{t("service.newComplaint.address")}</Label>
            {(() => {
              const a = (addresses.data ?? []).find((row) => row.id === addressId)
              return a ? (
                <div className="rounded-xl border border-border bg-surface-alt px-3.5 py-2.5 text-sm">
                  <span className="text-text">{addressLine(a)}</span>
                  {a.is_primary ? <span className="ml-1.5 text-xs text-accent">{t("customers.detail.primary")}</span> : null}
                </div>
              ) : (
                <p className="rounded-xl border border-dashed border-border px-3.5 py-2.5 text-sm text-warning">{t("service.newComplaint.addressNone")}</p>
              )
            })()}
            <Button type="button" size="sm" variant="outline" onClick={() => setStep(1)}>
              {t("customerApp.addressPicker.changeAddress")}
            </Button>
          </div>

          <div className="space-y-3 border-t border-border pt-3">
            <div className="space-y-1.5">
              <Label htmlFor="scheduledDate">{t("service.newComplaint.scheduledAt")}</Label>
              <Controller
                control={appointmentForm.control}
                name="scheduledDate"
                render={({ field }) => (
                  <DatePicker
                    id="scheduledDate"
                    className="w-44"
                    min={todayInput()}
                    value={field.value ?? ""}
                    onChange={field.onChange}
                    aria-invalid={!!appointmentForm.formState.errors.scheduledDate}
                  />
                )}
              />
              {appointmentForm.formState.errors.scheduledDate ? (
                <p className="text-xs text-danger">{t(appointmentForm.formState.errors.scheduledDate.message!)}</p>
              ) : null}
            </div>

            <Controller
              control={appointmentForm.control}
              name="unavailableWindows"
              render={({ field }) => (
                <AvailabilityTimeline
                  workStart={workStart}
                  workEnd={workEnd}
                  windows={field.value ?? []}
                  onChange={field.onChange}
                  exemptionWindows={exemptionBlocks}
                  narrowThresholdMinutes={narrowThreshold}
                  estimatedMinutes={estimatedMinutes}
                />
              )}
            />

            {/* Urgent item #5's technician-first/date-first availability
                picker stays hidden here -- it depends on
                get_technician_availability_for_date, which is still not
                live (separate migration, blocked on its own version-
                collision issue). Restore it once that migration is
                applied through its own pipeline. */}
          </div>

          <label className="flex items-center gap-2 text-sm text-text">
            <input
              type="checkbox"
              {...appointmentForm.register("autoAssign")}
              disabled={!!appointmentForm.watch("technicianId")}
              onChange={(e) => {
                appointmentForm.setValue("autoAssign", e.target.checked)
                // Mutually exclusive with an explicit pick below -- checking
                // this clears any manual pick so the two can't silently
                // disagree about who actually gets the job.
                if (e.target.checked) appointmentForm.setValue("technicianId", "")
              }}
              className="size-4 rounded border-border"
            />
            {t("service.newComplaint.autoAssign")}
          </label>

          <div className="space-y-1.5">
            <Label htmlFor="newComplaintTechnicianId">{t("service.newComplaint.assignTechnician")}</Label>
            <Controller
              control={appointmentForm.control}
              name="technicianId"
              render={({ field }) => (
                <select
                  id="newComplaintTechnicianId"
                  value={field.value ?? ""}
                  onChange={(e) => {
                    field.onChange(e.target.value)
                    // Explicitly picking someone here always wins over
                    // auto-assign -- uncheck it so the UI never implies both
                    // are active at once (the RPC would prioritise this pick
                    // regardless, but showing autoAssign still checked would
                    // be misleading).
                    if (e.target.value) appointmentForm.setValue("autoAssign", false)
                  }}
                  className="h-10 w-full rounded-xl border border-border bg-surface px-3 text-sm text-text outline-none sm:max-w-xs"
                >
                  <option value="">{t("service.detail.pickTechnician")}</option>
                  {(technicians ?? []).map((tech) => (
                    <option key={tech.id} value={tech.id}>
                      {tech.full_name} {tech.is_on_duty ? "" : `(${t("service.detail.offDuty")})`}{tech.is_test ? ` · ${t("technicians.test.badge")}` : ""}
                    </option>
                  ))}
                </select>
              )}
            />
          </div>

          <div className="space-y-1.5">
            <ReferrerField
              idPrefix="new-complaint-referrer"
              orgId={orgId}
              value={referrer}
              onChange={setReferrer}
              technicians={technicians ?? []}
              excludeCustomerId={customerId || null}
              allowQuickAdd={profile?.role === "master" || profile?.role === "sales_admin"}
            />
          </div>

          {createTicket.error ? (
            <p className="rounded-xl bg-danger/10 px-3.5 py-2.5 text-sm text-danger">{(createTicket.error as Error).message}</p>
          ) : null}
        </Card>
      ) : null}

      <div className="flex justify-between">
        <Button type="button" variant="outline" onClick={() => (step === 0 ? navigate(-1) : setStep((s) => s - 1))}>
          {step === 0 ? t("common.cancel") : t("customers.form.back")}
        </Button>
        {step < steps.length - 1 ? (
          <Button type="button" onClick={goNext} disabled={!canGoNext}>
            {t("customers.form.next")}
          </Button>
        ) : (
          <Button type="button" onClick={handleSubmit} disabled={createTicket.isPending}>
            {createTicket.isPending ? <Loader2 className="size-4 animate-spin" /> : t("service.newComplaint.create")}
          </Button>
        )}
      </div>
    </div>
  )
}
