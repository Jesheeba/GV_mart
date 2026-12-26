import { useEffect, useRef, useState } from "react"
import { OldUnitCard } from "@/components/shared/OldUnitCard"
import { useTradeInForDeliveryTicket } from "@/hooks/useSales"
import { paymentDetailPayload, technicianPaymentModes } from "@/lib/paymentModes"
import { PaymentModeFields } from "@/components/shared/PaymentModeFields"
import { useTranslation } from "react-i18next"
import { useNavigate, useParams } from "react-router-dom"
import { CheckCircle2, Loader2, Plus, Save, Trash2, TriangleAlert, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { ConvertToSaleDialog } from "@/components/shared/ConvertToSaleDialog"
import { technicianCanConvert, type ConversionReason, type OldUnitHandover } from "@/lib/serviceToSale"
import { cn } from "@/lib/utils"
import { Stepper } from "@/components/shared/Stepper"
import { SegButton } from "@/components/shared/SegButton"
import { ChoiceSelect } from "@/components/shared/ChoiceSelect"
import { GstModeToggle } from "@/components/shared/GstModeToggle"
import { FullPageError, FullPageLoader } from "@/components/shared/FullPageLoader"
import { useToast } from "@/components/ui/toast-context"
import { PhotoCapture } from "../components/PhotoCapture"
import { PaymentProofUpload } from "../components/PaymentProofUpload"
import { SignaturePad } from "../components/SignaturePad"
import { VoiceNoteRecorder } from "../components/VoiceNoteRecorder"
import { SpareSelectStep, type SelectedSpare } from "./SpareSelectStep"
import { CUSTOM_SPARE_PRICE_MAX, customSparesPriced, customSparesTotal, parseCustomSparePrice, toCustomSparesPayload, type CustomSpare } from "@/lib/customSpares"
import { InstallationSelectStep, type SelectedInstallation } from "./InstallationSelectStep"
import { SellAmcSection } from "./SellAmcSection"
import { PaymentQRCode } from "@/app/customer/components/PaymentQRCode"
import { OverrunBadge } from "../components/JobBadges"
import { useProfile } from "@/hooks/useProfile"
import { useDebouncedValue } from "@/hooks/useDebouncedValue"
import { sopStepTemplatesHooks } from "@/hooks/useMasters"
import { computeJobOverrun } from "@/lib/job-overrun"
import { computeAllowedDurationMinutes } from "@/lib/job-allowance"
import { formatElapsed, planMinutes, stepStartMs, workLeftMinutes } from "@/lib/onsite-timer"
import { BRAND_STICKER_STEP_ID, toServerSopStepId } from "./sopStepIds"
import { checkPartPayment } from "@/lib/partPayment"
import { getIstNow } from "@/lib/ist"
import {
  useCacheVisitSignature,
  useCacheVisitVoiceNote,
  useCreateServiceInvoice,
  useGenerateEnquiry,
  useGenerateVisitOtp,
  useJobDetail,
  useMySpareStock,
  useMyTechnician,
  useQueueRoChecklist,
  useQueueSopStepComplete,
  useQueueVisitEvidencePhotos,
  useQueueVisitImage,
  useRecordUpiPayment,
  useTechnicianPaymentSettings,
  useTechnicianSettings,
  useUploadPaymentProof,
  useVerifyVisitOtp,
  useVisitPaymentState,
  useConvertTicketToSaleQueued,
  useRecordOldUnitQueued,
} from "@/hooks/useTechnician"
import { findOpenVisit, isChargeableTicketType, isTicketClosed, openAppointmentOf } from "@/services/technician"
import { PassJobButton } from "../components/PassJobButton"
import { JobSerialsCard } from "./JobSerialsCard"
import { TechInvoiceShare } from "./TechInvoiceShare"
import { ProblemButton } from "../components/ProblemButton"
import { discountNeedsApproval, isDiscountBlocked, roChecklistSchema, servicePaymentSchema, enquiryLeadSchema, fromYesNo, toYesNo, ENQUIRY_TYPE_REQUIRED, type YesNo } from "@/lib/validation/technician"
import { billBreakdown, defaultGstMode, formatCurrency, gstModeParts, toGstMode, type GstMode } from "@/lib/sale-calc"
import { isReworkChargeable, type ReworkChoice } from "@/lib/rework"
import { db } from "@/lib/offline/db"
import { flushVisitBill, startSyncEngine } from "@/lib/offline/sync"
import type { Enums } from "@/types/database"
import { FIELD_W } from "@/lib/fieldWidth"
import { installationsOverCap, sparesStepBlocked } from "@/lib/ownStock"

// GV.md 1.1/D4: the SOP checklist is now populated from the job's actual
// inventory items (each carrying its admin-set standard time), not free
// text — which means item selection has to happen BEFORE the checklist can
// be built from it. "spares" moved ahead of "sop" for exactly that reason
// (previously sop→spares). The before-photo capture lives on the "spares"
// screen (first step of the visit); the "sop" screen holds only the
// checklist — see the sync effect below for how sopSteps gets seeded from
// selectedSpares.
const STEP_KEYS = ["spares", "sop", "charges", "ro", "afterphoto", "invoice", "signatures", "payment"] as const
// `spareId` is set only for a step auto-derived from a selected spare (GV.md
// 1.1/D4) — undefined means a technician-added free-text step (still
// supported: a "SOP master" screen covering every possible task, e.g. a
// diagnostic step with no matching spare, is explicitly out of v2.2 scope —
// see the existing sopAllDone comment below). Purely a local reconciliation
// key; service_sop_steps has no spare_id column, so it never gets queued.
type SopStep = {
  id: string
  name: string
  expectedMinutes: number
  doneAt: string | null
  spareId?: string
  mandatory?: boolean
  /** Minutes over `expectedMinutes` at the moment this step was marked done — 0 if on time, undefined until toggled. Persists the transient "overdue" red flag past completion instead of it disappearing once checked off. */
  overdueMinutes?: number
}
/** Fallback expected-minutes for a spare with no standard_time_minutes set yet (GV.md 1.1: null = "not yet timed" by admin). */
const DEFAULT_SOP_STEP_MINUTES = 10
// Task 6 — "Pasted the brand sticker on the product after service" is
// seeded onto every visit's SOP checklist (not admin/picker-driven, unlike
// every other step here) and can't be removed. Because canAdvanceFrom("sop")
// already requires every checklist item done (sopAllDone) before the
// technician can leave this step, and "afterphoto" only comes later in
// STEP_KEYS, this one seeded item is enough to gate the after-service image
// upload behind it — no separate visibility condition needed on that step.
function makeBrandStickerStep(t: (key: string) => string): SopStep {
  return { id: BRAND_STICKER_STEP_ID, name: t("technician.onsite.sopBrandStickerStep"), expectedMinutes: DEFAULT_SOP_STEP_MINUTES, doneAt: null, mandatory: true }
}

const textareaClass =
  "w-full min-w-0 rounded-xl border border-input bg-surface px-3.5 py-2.5 text-sm text-text transition-colors outline-none placeholder:text-text-muted focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/30"

/**
 * Everything in the stepper that has no server representation until its own
 * section's explicit save button is tapped — SOP items not yet marked done,
 * spares picked but no invoice created yet, typed-but-unsaved charges/RO
 * fields, captured-but-unsynced photos/signatures, which step/payment
 * fields, and the enquiry sub-form. Snapshotted into `visitFormDrafts` on
 * every change (debounced for text fields, immediate for discrete captures)
 * and restored on mount so navigating away and back — accidental or not —
 * never silently discards work in progress.
 */
type VisitDraftData = {
  beforeImage: string | null
  afterImage: string | null
  visitNotes: string
  voiceNoteUrl: string | null
  sopSteps: SopStep[]
  evidenceImages: string[]
  selectedSpares: SelectedSpare[]
  /** Technician-added spares (not in inventory); optional: older drafts lack it. */
  customSpares?: CustomSpare[]
  selectedInstallations: SelectedInstallation[]
  // Rework jobs only: the technician's Free rework / Paid choice (optional: older drafts lack it).
  reworkChoice?: ReworkChoice | null
  discountEnabled: boolean
  discountInput: string
  discountMode: "percent" | "amount"
  discountAmountInput: string
  /** Per-bill GST switch; null = org default (gst-everywhere). */
  gstModeChoice?: GstMode | null
  /** Drafts saved before no-gst-bill (true = included). */
  gstInclusiveChoice?: boolean | null
  serviceChargeInput: string
  tdsBefore: string
  tdsAfter: string
  tankCleaned: boolean | null
  productExplained: boolean | null
  roClientName: string
  waterTds: string
  waterPh: string
  waterHardness: string
  waterSource: "corporation" | "borewater" | "other" | null
  waterSourceOther: string
  extraReadings: { label: string; value: string }[]
  techSign: string | null
  customerSign: string | null
  paymentMethod: Enums<"payment_method"> | null
  txnId: string
  paymentDescription: string
  enquiryGenerated: boolean | null
  paymentProofUploaded: boolean
  step: number
  invoiceQueued: boolean
  showEnquiry: boolean
  enquiryName: string
  enquiryMobile: string
  enquiryType: Enums<"enquiry_type"> | ""
  enquiryNote: string
}

function useVisitTimer(startedAt: number | null) {
  const [elapsedSec, setElapsedSec] = useState(0)
  useEffect(() => {
    if (!startedAt) return
    const interval = setInterval(() => setElapsedSec(Math.floor((Date.now() - startedAt) / 1000)), 1000)
    return () => clearInterval(interval)
  }, [startedAt])
  return elapsedSec
}

export function OnSiteVisitPage() {
  const { t } = useTranslation()
  const yesNoOptions: { value: YesNo; label: string }[] = [
    { value: "yes", label: t("common.yes") },
    { value: "no", label: t("common.no") },
  ]
  const { toast } = useToast()
  const navigate = useNavigate()
  const { ticketId } = useParams<{ ticketId: string }>()
  const { data: profile } = useProfile()
  const technician = useMyTechnician()
  const settings = useTechnicianSettings(profile?.org_id)
  const paymentSettings = useTechnicianPaymentSettings(profile?.org_id)
  const jobDetail = useJobDetail(ticketId)
  // old-unit exchange (2026-12-04): a delivery that takes the customer's old unit — record it before the bill
  const tradeIn = useTradeInForDeliveryTicket(jobDetail.data?.includes_delivery ? ticketId : undefined)
  const recordOldUnit = useRecordOldUnitQueued()
  const [oldUnitDecided, setOldUnitDecided] = useState<string | null>(null)
  const oldUnitPending = !!tradeIn.data && tradeIn.data.status === "awaiting_collection" && !oldUnitDecided
  const sopStepTemplatesQuery = sopStepTemplatesHooks.useList(profile?.org_id)

  const queueVisitImage = useQueueVisitImage()
  const queueVisitEvidencePhotos = useQueueVisitEvidencePhotos()
  const queueSopStepComplete = useQueueSopStepComplete()
  const queueRoChecklist = useQueueRoChecklist()
  const createInvoice = useCreateServiceInvoice()
  const generateEnquiry = useGenerateEnquiry()
  const generateOtp = useGenerateVisitOtp()
  const verifyOtp = useVerifyVisitOtp()
  const recordUpiPayment = useRecordUpiPayment()
  const uploadPaymentProof = useUploadPaymentProof()
  const cacheSignature = useCacheVisitSignature()
  const cacheVoiceNote = useCacheVisitVoiceNote()

  const [visitId, setVisitId] = useState<string | null>(null)
  // Technician stock 1.2: "My stock" minus bills for other visits still waiting in the outbox.
  const mySpareStock = useMySpareStock(technician.data?.id, visitId)
  const [startedAt, setStartedAt] = useState<number | null>(null)
  const elapsedSec = useVisitTimer(startedAt)
  // Whole-visit overrun popup: fires exactly once per visit the instant the
  // technician crosses the allowed time, regardless of which checklist step
  // is active (see `overrun` below) — a new visitId re-arms it for the next
  // visit.
  const [overrunDialogOpen, setOverrunDialogOpen] = useState(false)
  const overrunAcknowledgedForVisitRef = useRef<string | null>(null)

  const [beforeImage, setBeforeImage] = useState<string | null>(null)
  const [afterImage, setAfterImage] = useState<string | null>(null)
  // Task 6 — extra evidence beyond the single before/after image (damaged/
  // replaced/installed parts). Same "local state + draft, queued per change"
  // pattern as beforeImage/afterImage above.
  const [evidenceImages, setEvidenceImages] = useState<string[]>([])
  const [visitNotes, setVisitNotes] = useState("")
  const [voiceNoteUrl, setVoiceNoteUrl] = useState<string | null>(null)
  const [sopSteps, setSopSteps] = useState<SopStep[]>([])
  // Task 5 — SOP steps not covered by a spare are picked from an admin-
  // curated list (sop_step_templates), never free-typed. Transient UI
  // selection only, not part of VisitDraftData: unlike sopSteps (the actual
  // added/completed steps), which picker option is currently highlighted has
  // no meaning to restore across a page reload.
  const [selectedTemplateId, setSelectedTemplateId] = useState("")

  const [selectedSpares, setSelectedSpares] = useState<SelectedSpare[]>([])
  // Technician-added spares (not in inventory): billed at the price typed at the Invoice step, no stock, master notified.
  const [customSpares, setCustomSpares] = useState<CustomSpare[]>([])
  const [reworkChoice, setReworkChoice] = useState<ReworkChoice | null>(null)
  // Installation Tracking + Incentive (2026-09-25) — separate from
  // selectedSpares: logs which products were newly installed, for incentive
  // counting, not parts consumed as a repair.
  const [selectedInstallations, setSelectedInstallations] = useState<SelectedInstallation[]>([])
  // Off by default — discount is an exception the technician opts into at
  // the invoice step, not a mandatory question on every job.
  const [discountEnabled, setDiscountEnabled] = useState(false)
  const [discountInput, setDiscountInput] = useState("0")
  // Task 1 — technician can enter the discount as a ₹ amount instead of a
  // %; the underlying `discountPercent` (derived below, right after
  // `subtotal`) stays the single source of truth either way, so every
  // downstream consumer (validation, invoice total, create_service_invoice
  // payload) is unaffected by which mode was used to arrive at it.
  const [discountMode, setDiscountMode] = useState<"percent" | "amount">("percent")
  // null = follow the org default (Masters -> Settings) until the technician flips the switch
  const [gstModeChoice, setGstModeChoice] = useState<GstMode | null>(null)
  const [discountAmountInput, setDiscountAmountInput] = useState("0")
  const [serviceChargeInput, setServiceChargeInput] = useState("0")

  const [tdsBefore, setTdsBefore] = useState("")
  const [tdsAfter, setTdsAfter] = useState("")
  const [tankCleaned, setTankCleaned] = useState<boolean | null>(null)
  const [productExplained, setProductExplained] = useState<boolean | null>(null)
  const [roClientName, setRoClientName] = useState("")
  const [waterTds, setWaterTds] = useState("")
  const [waterPh, setWaterPh] = useState("")
  const [waterHardness, setWaterHardness] = useState("")
  const [waterSource, setWaterSource] = useState<"corporation" | "borewater" | "other" | null>(null)
  const [waterSourceOther, setWaterSourceOther] = useState("")
  const [extraReadings, setExtraReadings] = useState<{ label: string; value: string }[]>([])

  const [techSign, setTechSign] = useState<string | null>(null)
  const [customerSign, setCustomerSign] = useState<string | null>(null)

  // Chosen on the invoice step (the invoice records it), never pre-selected; null until picked.
  const [paymentMethod, setPaymentMethod] = useState<Enums<"payment_method"> | null>(null)
  const [txnId, setTxnId] = useState("")
  const [paymentDescription, setPaymentDescription] = useState("")
  const [paymentError, setPaymentError] = useState<string | null>(null)
  // F8 part payment: empty = paid in full; less than the total needs a follow-up date
  const [amountCollected, setAmountCollected] = useState("")
  const [paymentFollowupDate, setPaymentFollowupDate] = useState("")
  // Task 5 — mandatory "did you generate a new customer enquiry during this
  // visit?" confirmation. `null` means unanswered; verify_visit_otp rejects
  // a null value server-side, so this can never silently complete unanswered.
  const [enquiryGenerated, setEnquiryGenerated] = useState<boolean | null>(null)
  const [enquiryConfirmError, setEnquiryConfirmError] = useState<string | null>(null)
  // Task 2 — set once record_payment_proof succeeds; verify_visit_otp
  // completion is blocked below (handlePaymentSubmit) until this is true
  // for a UPI-paid visit.
  const [paymentProofUploaded, setPaymentProofUploaded] = useState(false)
  const [paymentProofError, setPaymentProofError] = useState<string | null>(null)

  // GV.md §2 — OTP completion confirmation. Deliberately NOT part of
  // VisitDraftData/local autosave: the code the technician types is
  // ephemeral input, never the source of truth (that lives server-side —
  // see the migration's design decisions), and otpGenerated tracks
  // "already requested a code for this visit" purely for this mounted
  // session so revisiting the Payment step doesn't spam generate_visit_otp.
  const [otpCode, setOtpCode] = useState("")
  const [otpErrorKey, setOtpErrorKey] = useState<string | null>(null)
  // Server reason a queued bill was refused, shown under the billNotSent message so the office can act on it.
  const [billError, setBillError] = useState<string | null>(null)
  const [billSending, setBillSending] = useState(false)
  const [otpRemaining, setOtpRemaining] = useState<number | null>(null)
  const [otpGenerating, setOtpGenerating] = useState(false)
  const otpRequestedForVisitRef = useRef<string | null>(null)

  const [step, setStep] = useState(0)
  // Only ever grows — tracks the furthest step reached so navigating back
  // (which decreases `step`) doesn't make already-completed steps lose their
  // checkmark in the Stepper below. See Stepper's `maxCompletedIndex` doc.
  const [maxStepReached, setMaxStepReached] = useState(0)
  const [invoiceQueued, setInvoiceQueued] = useState(false)
  // service-to-sale (2026-12-02): "Customer wants a new product" — ends the visit and hands it to sales
  const [convertOpen, setConvertOpen] = useState(false)
  const convertToSale = useConvertTicketToSaleQueued()
  const [showEnquiry, setShowEnquiry] = useState(false)
  const [enquiryName, setEnquiryName] = useState("")
  const [enquiryMobile, setEnquiryMobile] = useState("")
  const [enquiryType, setEnquiryType] = useState<Enums<"enquiry_type"> | "">("")
  const [enquiryNote, setEnquiryNote] = useState("")
  const [enquirySent, setEnquirySent] = useState(false)
  const [enquiryError, setEnquiryError] = useState<string | null>(null)

  const [draftHydrated, setDraftHydrated] = useState(false)
  const [draftRestored, setDraftRestored] = useState(false)
  const [showDiscardConfirm, setShowDiscardConfirm] = useState(false)
  const hydratingTicketRef = useRef<string | null>(null)

  // Tap-again-to-confirm state for the small, frequently-mis-tapped
  // destructive controls on this page (SOP-step / evidence-photo removal) —
  // a lighter-weight version of the Card-based discard-draft confirm above,
  // sized for a single list row / grid tile instead of a whole-draft wipe.
  // Each auto-reverts a few seconds after the first tap so a stray tap never
  // leaves the UI stuck in a "confirm?" state.
  const [pendingRemoveStepId, setPendingRemoveStepId] = useState<string | null>(null)
  const [pendingRemoveEvidenceIndex, setPendingRemoveEvidenceIndex] = useState<number | null>(null)
  const pendingRemoveStepTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pendingRemoveEvidenceTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => {
    return () => {
      if (pendingRemoveStepTimeoutRef.current) clearTimeout(pendingRemoveStepTimeoutRef.current)
      if (pendingRemoveEvidenceTimeoutRef.current) clearTimeout(pendingRemoveEvidenceTimeoutRef.current)
    }
  }, [])

  // GV.md offline-first — completing a visit (OTP verify) is the one action
  // in this flow that can't be queued (see handlePaymentSubmit's doc
  // comment), so this tracks live connectivity to surface that requirement
  // proactively on the Payment step instead of only at the final submit
  // attempt.
  const [isOnline, setIsOnline] = useState(() => navigator.onLine)
  useEffect(() => {
    function handleOnline() { setIsOnline(true) }
    function handleOffline() { setIsOnline(false) }
    window.addEventListener("online", handleOnline)
    window.addEventListener("offline", handleOffline)
    return () => {
      window.removeEventListener("online", handleOnline)
      window.removeEventListener("offline", handleOffline)
    }
  }, [])

  // Moves focus to the (visually hidden) heading for the new step and
  // scrolls back to the top on every step change, so advancing/going back
  // through this long stepper is announced to screen readers and never
  // leaves a technician stranded mid-scroll on the new step's content.
  const stepHeadingRef = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    stepHeadingRef.current?.focus()
    window.scrollTo({ top: 0, behavior: "smooth" })
  }, [step])
  // Set right before discardDraft() resets every field to its default —
  // without this, the reset itself changes draftSnapshot, and ~500ms later
  // the still-active autosave effect below would dutifully write that
  // all-defaults snapshot right back to Dexie, resurrecting an empty draft
  // moments after the technician explicitly deleted it.
  const suppressNextAutosaveRef = useRef(false)

  // Idempotent — guards its own "already started" flag — so this is safe even
  // if this screen ends up routed outside TechnicianShell (a full-screen
  // stepper pushed on top, per the BuildSpec), where the shell's own
  // startSyncEngine() call wouldn't otherwise run.
  useEffect(() => {
    startSyncEngine()
  }, [])

  // Arrival: MapPage's arrival detection (auto or the "I've arrived"
  // fallback tap) is the only place a service_visits row is created, so this
  // page can be reached with one already open for this ticket — adopt it.
  // Task 4 — arrival confirmation is mandatory: this page must NEVER create
  // a visit itself. If none exists yet (e.g. a stale URL, or JobDetailPage's
  // "Start visit" reached this route before its own guard was added), redirect
  // back to the arrival-confirmation screen instead of silently starting a
  // visit with no geofence check. A closed ticket (stale URL/browser-back
  // into a finished job) also skips this — the render below shows a blocking
  // "already closed" state instead.
  useEffect(() => {
    if (!ticketId || !jobDetail.data || visitId) return
    const existing = findOpenVisit(jobDetail.data.service_visits)
    if (existing) {
      setVisitId(existing.id)
      setStartedAt(new Date(existing.timer_start!).getTime())
      return
    }
    if (isTicketClosed(jobDetail.data.status)) return
    toast.error(t("technician.onsite.arrivalRequired"))
    navigate(`/technician/map?ticketId=${ticketId}`, { replace: true })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ticketId, jobDetail.data, visitId])

  // Restores whatever was locally saved for this ticket before rendering
  // proceeds any further — runs once per ticketId (guarded via the ref, not
  // state, so it can't fire twice from a render caused by its own restore).
  useEffect(() => {
    if (!ticketId || hydratingTicketRef.current === ticketId) return
    hydratingTicketRef.current = ticketId
    db.visitFormDrafts.get(ticketId).then((draft) => {
      if (!draft) {
        setDraftHydrated(true)
        return
      }
      const d = draft.data as Partial<VisitDraftData>
      if (d.beforeImage) setBeforeImage(d.beforeImage)
      if (d.afterImage) setAfterImage(d.afterImage)
      if (d.visitNotes) setVisitNotes(d.visitNotes)
      if (d.voiceNoteUrl) setVoiceNoteUrl(d.voiceNoteUrl)
      if (d.sopSteps?.length) {
        const hasStickerStep = d.sopSteps.some((s) => s.id === BRAND_STICKER_STEP_ID)
        setSopSteps(hasStickerStep ? d.sopSteps : [...d.sopSteps, makeBrandStickerStep(t)])
      }
      if (d.evidenceImages?.length) setEvidenceImages(d.evidenceImages)
      if (d.selectedSpares?.length) setSelectedSpares(d.selectedSpares)
      if (d.customSpares?.length) setCustomSpares(d.customSpares)
      if (d.selectedInstallations?.length) setSelectedInstallations(d.selectedInstallations)
      if (d.reworkChoice) setReworkChoice(d.reworkChoice)
      if (d.discountEnabled != null) setDiscountEnabled(d.discountEnabled)
      if (d.discountInput != null) setDiscountInput(d.discountInput)
      if (d.discountMode) setDiscountMode(d.discountMode)
      if (d.discountAmountInput != null) setDiscountAmountInput(d.discountAmountInput)
      const restoredGst = toGstMode(d.gstModeChoice ?? d.gstInclusiveChoice)
      if (restoredGst) setGstModeChoice(restoredGst)
      if (d.serviceChargeInput != null) setServiceChargeInput(d.serviceChargeInput)
      if (d.tdsBefore != null) setTdsBefore(d.tdsBefore)
      if (d.tdsAfter != null) setTdsAfter(d.tdsAfter)
      if (d.tankCleaned !== undefined) setTankCleaned(d.tankCleaned)
      if (d.productExplained !== undefined) setProductExplained(d.productExplained)
      if (d.roClientName) setRoClientName(d.roClientName)
      if (d.waterTds != null) setWaterTds(d.waterTds)
      if (d.waterPh != null) setWaterPh(d.waterPh)
      if (d.waterHardness != null) setWaterHardness(d.waterHardness)
      if (d.waterSource !== undefined) setWaterSource(d.waterSource)
      if (d.waterSourceOther) setWaterSourceOther(d.waterSourceOther)
      if (d.extraReadings?.length) setExtraReadings(d.extraReadings)
      if (d.techSign) setTechSign(d.techSign)
      if (d.customerSign) setCustomerSign(d.customerSign)
      // Only once the invoice is queued: older drafts saved the old "cash" default before anyone chose.
      if (d.paymentMethod && d.invoiceQueued) setPaymentMethod(d.paymentMethod)
      if (d.txnId) setTxnId(d.txnId)
      if (d.paymentDescription) setPaymentDescription(d.paymentDescription)
      if (d.enquiryGenerated !== undefined) setEnquiryGenerated(d.enquiryGenerated)
      if (d.paymentProofUploaded) setPaymentProofUploaded(d.paymentProofUploaded)
      if (d.step != null) {
        const restoredStep = d.step
        setStep(restoredStep)
        setMaxStepReached((m) => Math.max(m, restoredStep))
      }
      if (d.invoiceQueued != null) setInvoiceQueued(d.invoiceQueued)
      if (d.showEnquiry != null) setShowEnquiry(d.showEnquiry)
      if (d.enquiryName) setEnquiryName(d.enquiryName)
      if (d.enquiryMobile) setEnquiryMobile(d.enquiryMobile)
      if (d.enquiryType) setEnquiryType(d.enquiryType)
      if (d.enquiryNote) setEnquiryNote(d.enquiryNote)
      setDraftRestored(true)
      setDraftHydrated(true)
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ticketId])

  // Debounced local autosave — covers every text/selection field that has no
  // server representation until its own section is explicitly saved (see
  // VisitDraftData's doc comment). Skipped until hydration has run once, so
  // restoring a draft can't immediately overwrite itself with the
  // pre-restore defaults it started from.
  const draftSnapshot: VisitDraftData = {
    beforeImage,
    afterImage,
    visitNotes,
    voiceNoteUrl,
    sopSteps,
    evidenceImages,
    selectedSpares,
    customSpares,
    selectedInstallations,
    reworkChoice,
    discountEnabled,
    discountInput,
    discountMode,
    discountAmountInput,
    gstModeChoice,
    serviceChargeInput,
    tdsBefore,
    tdsAfter,
    tankCleaned,
    productExplained,
    roClientName,
    waterTds,
    waterPh,
    waterHardness,
    waterSource,
    waterSourceOther,
    extraReadings,
    techSign,
    customerSign,
    paymentMethod,
    txnId,
    paymentDescription,
    enquiryGenerated,
    paymentProofUploaded,
    step,
    invoiceQueued,
    showEnquiry,
    enquiryName,
    enquiryMobile,
    enquiryType,
    enquiryNote,
  }
  const debouncedDraftKey = useDebouncedValue(JSON.stringify(draftSnapshot), 500)

  useEffect(() => {
    if (!ticketId || !draftHydrated) return
    if (suppressNextAutosaveRef.current) {
      suppressNextAutosaveRef.current = false
      return
    }
    void db.visitFormDrafts.put({ ticketId, visitId, data: JSON.parse(debouncedDraftKey), updatedAt: Date.now() })
  }, [debouncedDraftKey, ticketId, draftHydrated, visitId])

  async function discardDraft() {
    if (ticketId) await db.visitFormDrafts.delete(ticketId)
    suppressNextAutosaveRef.current = true
    setBeforeImage(null)
    setAfterImage(null)
    setVisitNotes("")
    setVoiceNoteUrl(null)
    setSopSteps([])
    setSelectedTemplateId("")
    setEvidenceImages([])
    setSelectedSpares([])
    setReworkChoice(null)
    setDiscountEnabled(false)
    setDiscountInput("0")
    setDiscountMode("percent")
    setDiscountAmountInput("0")
    setServiceChargeInput("0")
    setTdsBefore("")
    setTdsAfter("")
    setTankCleaned(null)
    setProductExplained(null)
    setRoClientName("")
    setTechSign(null)
    setCustomerSign(null)
    setPaymentMethod(null)
    setTxnId("")
    setPaymentDescription("")
    setEnquiryGenerated(null)
    setEnquiryConfirmError(null)
    setPaymentProofUploaded(false)
    setPaymentProofError(null)
    setOtpCode("")
    setOtpErrorKey(null)
    setOtpRemaining(null)
    setStep(0)
    setMaxStepReached(0)
    setInvoiceQueued(false)
    setShowEnquiry(false)
    setEnquiryName("")
    setEnquiryMobile("")
    setEnquiryType("")
    setEnquiryNote("")
    setEnquirySent(false)
    setEnquiryError(null)
    setDraftRestored(false)
    setShowDiscardConfirm(false)
  }

  const ticket = jobDetail.data
  // Rework (owner Q1/Q2/Q6): the technician picks Free rework (no spares, no charge) or Paid (normal bill).
  // The server re-derives this from the bill, so a tampered app cannot make a charged visit free or vice versa.
  const isRework = ticket?.type === "rework"
  const chargeable = ticket ? (isRework ? isReworkChargeable(reworkChoice) : isChargeableTicketType(ticket.type)) : false
  const isRo = ticket?.products?.category === "ro"

  // Whole-visit overrun — the AUTHORITATIVE "is the technician late" signal
  // for this screen, using the same job-overrun.ts/job-allowance.ts pair
  // already shared by 5 other screens. Never resets between checklist steps
  // — measured from the visit's own timer_start the whole time it's open.
  // Computed here (before the loading/error guards below) rather than
  // alongside the per-step block further down, because the popup effect
  // that reacts to it must itself run unconditionally on every render
  // (Rules of Hooks) — see that effect below.
  //
  // Deliberately does NOT use computeTicketAllowedDuration (which sums the
  // OPEN VISIT's server-side service_spares_used) — that junction table is
  // only ever populated by create_service_invoice, called at the Invoice
  // step (step 5 of 7). Right after Spares/SOP (steps 1-2), it's still
  // empty server-side even though the technician has already picked spares
  // and the checklist is already built from them, which made this compute a
  // 0-item sum → fall back to the ticket's (often unset) type-default
  // estimate → allowedDuration null → overrun never fires, no matter how
  // late the visit actually runs. `selectedSpares` (local state, already
  // driving the SOP checklist's own expectedMinutes below) is known the
  // instant spares are picked, so summing from it instead keeps this in
  // sync with reality throughout the visit, not just after the invoice is
  // created.
  const nowMs = startedAt != null ? startedAt + elapsedSec * 1000 : Date.now()
  const openVisit = findOpenVisit(ticket?.service_visits ?? [])
  // F1: the limit is the WHOLE checklist (spares incl. untimed ones at the
  // 10-min default, template steps, brand sticker), the same total "work
  // left" counts down from. Until real work is on the checklist (only the
  // sticker step), the ticket's estimate is used, as before.
  const hasPlannedWork = sopSteps.some((s) => s.id !== BRAND_STICKER_STEP_ID)
  const planTotalMinutes = hasPlannedWork ? planMinutes(sopSteps) : 0
  const allowedDuration = computeAllowedDurationMinutes({
    itemsStandardMinutesSum: planTotalMinutes,
    ticketEstimatedDurationMinutes: ticket?.estimated_duration_minutes ?? null,
    reviewAllowanceMinutes: settings.data?.review_incentives_enabled ? (settings.data?.review_time_allowance_minutes ?? 0) : 0,
    enquiryAllowanceMinutes: settings.data?.enquiry_time_allowance_minutes ?? 0,
    // A review can only be collected after the visit closes (the customer rates
    // post-completion) — always false for a still-open visit, same rule
    // job-allowance.ts's own doc comment already documents for every caller.
    reviewCollected: false,
    enquiryLoggedThisVisit: enquirySent,
  })
  // F7 "Need more time": minutes the technician added (office alerted past 30) extend the allowed time
  const extraMinutes = openVisit?.extra_minutes ?? 0
  const allowedWithExtra = allowedDuration != null ? allowedDuration + extraMinutes : null
  const overrun = computeJobOverrun(
    { timerStart: openVisit?.timer_start, timerEnd: openVisit?.timer_end, estimatedDurationMinutes: allowedWithExtra },
    nowMs,
    settings.data?.job_overrun_buffer_minutes
  )

  // Fires the one-time acknowledge-required popup the instant the visit
  // crosses into overrun, regardless of which checklist step is active —
  // never re-fires for the same visitId once acknowledged (see the ref's
  // declaration above); a new visit gets a fresh visitId so it can fire again.
  useEffect(() => {
    if (!overrun.isOverrun || !visitId) return
    if (overrunAcknowledgedForVisitRef.current === visitId) return
    overrunAcknowledgedForVisitRef.current = visitId
    setOverrunDialogOpen(true)
  }, [overrun.isOverrun, visitId])

  // Task 5 — SOP steps not covered by a spare are picked from this
  // admin-curated list instead of free-typed: templates scoped to the
  // ticket's own product, plus org-wide generic ones (product_id null),
  // excluding a name already added to this visit's checklist so the picker
  // doesn't keep offering a step the technician already has.
  const addedStepNames = new Set(sopSteps.map((s) => s.name))
  const sopStepTemplates = (sopStepTemplatesQuery.data ?? []).filter(
    (tpl) => tpl.active && (tpl.product_id === null || tpl.product_id === ticket?.product_id) && !addedStepNames.has(tpl.name)
  )

  useEffect(() => {
    if (!chargeable) setServiceChargeInput("0")
  }, [chargeable])

  // GV.md §2 — request the completion code the moment the technician
  // reaches the Payment step (the last one), so the customer has the most
  // possible lead time before it's actually needed. Kept above the early
  // returns below, alongside every other hook in this component (rules of
  // hooks — this must run unconditionally every render). Computed here
  // rather than reusing the `currentKey` derived further down, since that
  // derivation happens after the loading/error guards and this effect must
  // not. Guarded by a ref (not state) keyed on visitId so revisiting this
  // step doesn't re-request a code the customer may already be reading out.
  const activeStepKeysForOtp = STEP_KEYS.filter((k) => k !== "ro" || isRo)
  const isOnPaymentStepForOtp = activeStepKeysForOtp[step] === "payment"
  const isUpi = paymentMethod === "upi"
  // QR Payment (2026-08-06): gates the auto-code-generation effect below on
  // payment being confirmed first when UPI is selected — the server-side
  // gate in generate_visit_otp is the real enforcement (see the migration),
  // this just avoids firing a request that would only bounce with
  // payment_pending.
  const paymentStateQuery = useVisitPaymentState(profile?.org_id, visitId ?? undefined, isUpi && isOnPaymentStepForOtp)
  const isUpiPaid = paymentStateQuery.data?.invoice_found === true && paymentStateQuery.data.payment_status === "paid"
  useEffect(() => {
    if (!isOnPaymentStepForOtp || !visitId || !profile) return
    if (isUpi && !isUpiPaid) return
    if (otpRequestedForVisitRef.current === visitId) return
    otpRequestedForVisitRef.current = visitId
    setOtpGenerating(true)
    generateOtp.mutate(
      { orgId: profile.org_id, visitId },
      {
        onSettled: () => setOtpGenerating(false),
        onError: () => {
          otpRequestedForVisitRef.current = null
          toast.error(t("technician.onsite.otp.errors.generateFailed"))
        },
      }
    )
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOnPaymentStepForOtp, visitId, profile, isUpi, isUpiPaid])

  // GV.md 1.1/D4: reconciles the SOP checklist against the technician's
  // current spare selection — adds a checklist step (name + admin-set
  // standard time) for every selected spare that doesn't have one yet, and
  // drops a spare-derived step whose spare was deselected again (unless
  // it's already marked done — a completed step is never silently removed).
  // Technician-added free-text steps (spareId undefined) are left alone.
  // Runs on every selectedSpares change, not gated to the "spares"/"sop"
  // step, so the checklist is already correct by the time the technician
  // reaches it (including after a draft restore).
  useEffect(() => {
    setSopSteps((prev) => {
      const selectedIds = new Set(selectedSpares.map((sp) => sp.spareId))
      const existingBySpare = new Map(prev.filter((s) => s.spareId).map((s) => [s.spareId!, s]))
      // One step per currently-selected spare — reuses the existing step
      // (keeps its id/doneAt) when the technician already has one. Expected
      // time = per-unit time x qty (F1), refreshed while the step isn't done,
      // so the checklist total matches the work actually picked.
      const forSelected: SopStep[] = selectedSpares.map((sp) => {
        const expectedMinutes = (sp.standardTimeMinutes ?? DEFAULT_SOP_STEP_MINUTES) * Math.max(1, sp.qty)
        const existing = existingBySpare.get(sp.spareId)
        if (existing) return existing.doneAt ? existing : { ...existing, expectedMinutes }
        return { id: crypto.randomUUID(), name: sp.name, expectedMinutes, doneAt: null, spareId: sp.spareId }
      })
      // A spare-derived step whose spare was deselected again is dropped —
      // unless it's already marked done, in which case completed work is
      // never silently erased from the checklist.
      const doneButDeselected = prev.filter((s) => s.spareId && !selectedIds.has(s.spareId) && s.doneAt)
      const manual = prev.filter((s) => !s.spareId && s.id !== BRAND_STICKER_STEP_ID)
      // Task 6 — always present, reusing the existing one (keeps its doneAt)
      // if this visit already has it, otherwise seeding a fresh one.
      const stickerStep = prev.find((s) => s.id === BRAND_STICKER_STEP_ID) ?? makeBrandStickerStep(t)
      return [...forSelected, ...doneButDeselected, ...manual, stickerStep]
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedSpares])

  // OnSiteVisitPage is a sibling route outside TechnicianShell (see
  // router.tsx), so unlike every other technician screen it gets no header
  // to provide the top safe-area inset and no <main className="px-4"> to
  // provide horizontal margins — every returned state here has to supply
  // both itself.
  const SAFE_AREA_CLASS = "pt-[calc(env(safe-area-inset-top)+0.75rem)] px-4"

  if (technician.isLoading || settings.isLoading || jobDetail.isLoading) return <FullPageLoader label={t("common.loading")} className={SAFE_AREA_CLASS} />
  if (technician.isError || !technician.data) {
    return <FullPageError message={t("technician.errors.loadFailed")} onRetry={() => technician.refetch()} retryLabel={t("common.retry")} className={SAFE_AREA_CLASS} />
  }
  if (jobDetail.isError || !ticket) {
    return <FullPageError message={t("technician.errors.loadFailed")} onRetry={() => jobDetail.refetch()} retryLabel={t("common.retry")} className={SAFE_AREA_CLASS} />
  }
  if (settings.isError || !settings.data) {
    return <FullPageError message={t("technician.errors.loadFailed")} onRetry={() => settings.refetch()} retryLabel={t("common.retry")} className={SAFE_AREA_CLASS} />
  }
  if (isTicketClosed(ticket.status) && !visitId) {
    return (
      <div className={SAFE_AREA_CLASS}>
        <Card className="items-center gap-2 py-8 text-center">
          <CheckCircle2 className="size-8 text-success" />
          <p className="text-sm font-medium text-text">{t("technician.onsite.jobClosedTitle")}</p>
          <p className="text-xs text-text-muted">{t("technician.onsite.jobClosedBody")}</p>
          <Button type="button" variant="outline" onClick={() => navigate(-1)}>
            {t("common.back")}
          </Button>
        </Card>
      </div>
    )
  }

  const techMax = Number(settings.data.discount_tech_max)
  const adminMax = Number(settings.data.discount_admin_max)
  const serviceCharge = chargeable ? Math.max(0, Number(serviceChargeInput) || 0) : 0

  const spareLinesTotal = selectedSpares.reduce((sum, s) => sum + (chargeable ? s.price * s.qty : 0), 0)
  // Same rule as create_service_invoice: a spare not in inventory is never covered, so it is billed even on a free visit.
  const subtotal = serviceCharge + spareLinesTotal + customSparesTotal(customSpares)
  const customSparesReady = customSparesPriced(customSpares)
  // Task 1 — ₹-amount entry mode converts to the equivalent % against this
  // visit's own subtotal; every existing consumer below (blocked/approval
  // banners, invoice total, create_service_invoice payload) only ever sees
  // the resulting `discountPercent`, so the admin's existing % policy and
  // approval logic apply identically regardless of which mode was used.
  const discountPercent = !discountEnabled
    ? 0
    : discountMode === "amount"
      ? subtotal > 0
        ? Math.max(0, ((Number(discountAmountInput) || 0) / subtotal) * 100)
        : 0
      : Math.max(0, Number(discountInput) || 0)
  const gstMode = gstModeChoice ?? defaultGstMode(settings.data.prices_include_gst)
  const gstRate = Number(settings.data.gst_rate ?? 0)
  const { gstInclusive, noGst, rate: billGstRate } = gstModeParts(gstMode, gstRate)
  // Same math as create_service_invoice (_gst_amount): GST on top when Extra, carved out when Included.
  // Before gst-everywhere this total left GST out, so the QR / cash amount was 18% short of the invoice.
  const bill = billBreakdown(subtotal, discountPercent, billGstRate, gstInclusive)
  const discountAmount = bill.discount
  const invoiceTotal = Math.max(0, bill.total)
  // Nothing to collect on a free / zero-total job, so no method is asked; the invoice records cash as before.
  const collectsPayment = invoiceTotal > 0
  // payment-modes (2026-12-02): card + cheque added; UPI (QR) only when online payments are on
  const paymentMethods = technicianPaymentModes(!!paymentSettings.data?.payment_enabled)
  // Technician-side payment QR: shown for both "transfer" and "upi" so the
  // technician can present their own screen when the customer doesn't have
  // their booking page open (previously the QR only ever rendered on the
  // customer's own device — see PaymentStatusCard). Same payment_enabled
  // gate PaymentStatusCard.tsx uses, plus an amount check since a ₹0/free
  // job has nothing to collect.
  const showPaymentQr = !!paymentSettings.data?.payment_enabled && !!paymentSettings.data?.upi_id && invoiceTotal > 0

  const steps = STEP_KEYS.filter((k) => k !== "ro" || isRo).map((key) => ({ key, label: t(`technician.onsite.steps.${key}`) }))
  const activeStepKeys = STEP_KEYS.filter((k) => k !== "ro" || isRo)
  const currentKey = activeStepKeys[step]

  // Vacuously true when empty — a job with nothing worth logging (no spares
  // used, no extra template steps picked) must not be stuck forever waiting
  // for an item that will never be added.
  const sopAllDone = sopSteps.every((s) => s.doneAt)
  // Task 6 — direct gate on the after-photo section itself, not just step
  // order: a visit already past the "sop" step before this mandatory item
  // existed would otherwise never be asked for it (canAdvanceFrom("sop")
  // only ever re-checks at the moment of leaving that step, not
  // retroactively for a visit that left it under the old rules).
  const stickerStep = sopSteps.find((s) => s.id === BRAND_STICKER_STEP_ID)
  const stickerStepDone = !!stickerStep?.doneAt
  const roValid = !isRo || roChecklistSchema.safeParse({
    tdsBefore: tdsBefore === "" ? undefined : Number(tdsBefore),
    tdsAfter: tdsAfter === "" ? undefined : Number(tdsAfter),
    tankCleaned,
    productExplained,
    clientName: roClientName,
    waterTds: waterTds === "" ? undefined : Number(waterTds),
    waterPh: waterPh === "" ? undefined : Number(waterPh),
    waterHardness: waterHardness === "" ? undefined : Number(waterHardness),
    waterSource,
    waterSourceOther,
    extraReadings,
  }).success

  // Purely visual, NON-AUTHORITATIVE "over expected time" hint for the
  // current step only. Compares live elapsed time against the step's own
  // `expectedMinutes` (the spare's standard_time or the picked template's
  // default_expected_minutes — see addSopStep below). The "current" step is
  // the first one not yet marked done; its start is either the previous
  // step's doneAt timestamp or, for the first step, the visit's own
  // timer_start — both already-recorded technician data, nothing new is
  // captured for this. `nowMs` derives from the already-ticking `elapsedSec`
  // (useVisitTimer) rather than a fresh Date.now()/interval, so this
  // recomputes on the same per-second tick the header timer already uses.
  //
  // Deliberately RESETS to 0 every time a step is marked done (measured from
  // that step's own start, not the visit's) — this is fine for its purpose
  // (flagging "this one step is dragging"), but it must never be read as the
  // overall "is the technician late" signal: a technician who spends 20 min
  // on a single 10-min step, then moves on, would otherwise show as
  // "on time" the instant they advance, even though the whole job is already
  // 10 min behind. `overrun` (computed earlier, alongside `nowMs`, right
  // after `ticket` — see its own comment) is the whole-visit, never-resets
  // authoritative signal for that.
  const currentSopStepIndex = sopSteps.findIndex((s) => !s.doneAt)
  const currentSopStep = currentSopStepIndex >= 0 ? sopSteps[currentSopStepIndex] : null
  // F1: a step's work starts at the latest tick of any other step (or the
  // visit start) — order-independent, so ticking out of list order no longer
  // produces false "completed late" flags.
  const currentSopStepStartMs = currentSopStep ? stepStartMs(sopSteps, currentSopStep, startedAt, nowMs) : null
  const currentSopStepElapsedMin = currentSopStepStartMs != null ? (nowMs - currentSopStepStartMs) / 60_000 : 0
  const isCurrentSopStepOverdue = !!currentSopStep && currentSopStepElapsedMin > currentSopStep.expectedMinutes

  // Technician stock 1.2: with "bill only from own stock" ON, typed spares or more than he holds block the Spares step
  // (unknown stock never blocks; the server re-checks every bill).
  const ownStockOnly = !!settings.data?.technicians_own_stock_only
  const sparesBlocked = sparesStepBlocked(ownStockOnly, customSpares.length, selectedSpares, mySpareStock.data)
  // Installation cap (owner): no more units of the ticket's product than the sale allows.
  const installCap =
    ticket?.type === "installation" && ticket.product_id && typeof ticket.installation_units_left === "number"
      ? { productId: ticket.product_id, name: ticket.products?.name || t("technician.onsite.installations.thisProduct"), left: ticket.installation_units_left }
      : null
  const installOverCap = installationsOverCap(selectedInstallations, installCap)
  const nextBlockedOnSpares = currentKey === "spares" && (sparesBlocked || installOverCap)

  function canAdvanceFrom(key: (typeof STEP_KEYS)[number]) {
    if (key === "sop") return sopAllDone
    if (key === "spares") return !!beforeImage && (!isRework || !!reworkChoice) && !sparesBlocked && !installOverCap
    if (key === "ro") return roValid
    if (key === "afterphoto") return !!afterImage && stickerStepDone
    if (key === "invoice") return invoiceQueued
    if (key === "signatures") return !!techSign && !!customerSign
    return true
  }

  async function toggleSopStep(s: SopStep) {
    if (s.doneAt || !visitId || !profile) return
    const doneAt = new Date().toISOString()
    const startMs = stepStartMs(sopSteps, s, startedAt, Date.parse(doneAt))
    const elapsedMin = startMs != null ? (new Date(doneAt).getTime() - startMs) / 60_000 : 0
    const overdueMinutes = Math.max(0, Math.round(elapsedMin - s.expectedMinutes))
    setSopSteps((prev) => prev.map((p) => (p.id === s.id ? { ...p, doneAt, overdueMinutes } : p)))
    await queueSopStepComplete.mutateAsync({ id: toServerSopStepId(s.id), orgId: profile.org_id, visitId, stepName: s.name, expectedMinutes: s.expectedMinutes, doneAt, overdueMinutes })
  }

  function addSopStep() {
    const template = sopStepTemplates.find((tpl) => tpl.id === selectedTemplateId)
    if (!template) return
    setSopSteps((prev) => [
      ...prev,
      { id: crypto.randomUUID(), name: template.name, expectedMinutes: template.default_expected_minutes, doneAt: null },
    ])
    setSelectedTemplateId("")
  }

  function removeSopStep(id: string) {
    if (id === BRAND_STICKER_STEP_ID) return
    setSopSteps((prev) => prev.filter((s) => s.id !== id))
  }

  async function handleBeforeImage(dataUrl: string) {
    setBeforeImage(dataUrl)
    if (visitId) await queueVisitImage.mutateAsync({ visitId, kind: "before", url: dataUrl })
  }
  async function handleAfterImage(dataUrl: string) {
    setAfterImage(dataUrl)
    if (visitId) await queueVisitImage.mutateAsync({ visitId, kind: "after", url: dataUrl })
  }
  // Task 6 — appends to the evidence array (damaged/replaced/installed
  // parts), full-array replace on every add/remove (see
  // queueVisitEvidencePhotos' doc comment in services/technician.ts).
  async function handleAddEvidencePhoto(dataUrl: string) {
    const next = [...evidenceImages, dataUrl]
    setEvidenceImages(next)
    if (visitId) await queueVisitEvidencePhotos.mutateAsync({ visitId, urls: next })
  }
  async function removeEvidencePhoto(index: number) {
    const next = evidenceImages.filter((_, i) => i !== index)
    setEvidenceImages(next)
    if (visitId) await queueVisitEvidencePhotos.mutateAsync({ visitId, urls: next })
  }

  /** Build Order A3 — cached/queued immediately (like signatures), not batched into handlePaymentSubmit's end-of-visit patch, so it survives the app closing mid-visit. `null` clears an already-recorded note. */
  async function handleVoiceNote(dataUrl: string | null) {
    setVoiceNoteUrl(dataUrl)
    if (visitId) await cacheVoiceNote.mutateAsync({ visitId, dataUrl })
  }

  async function handleCreateInvoice() {
    if (!visitId || !profile) return
    if (collectsPayment) {
      const check = servicePaymentSchema.safeParse({ method: paymentMethod, txnId, description: paymentDescription })
      if (!check.success) {
        const field = check.error.issues[0]?.path[0]
        setPaymentError(field === "method" ? "technician.onsite.payment.methodRequired" : (check.error.issues[0]?.message ?? "technician.errors.paymentInvalid"))
        document.getElementById(field === "method" ? "invoice-payment-method" : field === "txnId" ? "txnId" : "paymentDescription")?.focus()
        return
      }
    }
    const method = collectsPayment && paymentMethod ? paymentMethod : "cash"
    // F8: checked here because the invoice is queued offline — a server refusal would only surface as a stuck job
    const part = collectsPayment && method !== "upi" ? checkPartPayment(amountCollected, invoiceTotal, paymentFollowupDate, getIstNow().date) : null
    if (part && !part.ok) {
      setPaymentError(part.error)
      document.getElementById("onsite-amount-collected")?.focus()
      return
    }
    setPaymentError(null)
    await createInvoice.mutateAsync({
      orgId: profile.org_id,
      visitId,
      serviceCharge,
      discountPercent,
      spares: selectedSpares.map((s) => ({ spareId: s.spareId, qty: s.qty })),
      customSpares: toCustomSparesPayload(customSpares),
      installations: selectedInstallations.map((s) => ({ productId: s.productId, qty: s.qty })),
      paymentMethod: method,
      txnId: paymentDetailPayload(method, txnId, paymentDescription).txnId ?? undefined,
      paymentDescription: paymentDetailPayload(method, txnId, paymentDescription).paymentDescription ?? undefined,
      isChargeable: chargeable,
      amountPaid: method === "upi" ? 0 : part?.ok ? part.amountPaid : undefined,
      paymentFollowupDate: part?.ok ? part.followupDate : null,
      gstInclusive,
      noGst,
    })
    setInvoiceQueued(true)
  }

  function addExtraReading() {
    setExtraReadings((prev) => [...prev, { label: "", value: "" }])
  }
  function updateExtraReading(index: number, field: "label" | "value", val: string) {
    setExtraReadings((prev) => prev.map((r, i) => (i === index ? { ...r, [field]: val } : r)))
  }
  function removeExtraReading(index: number) {
    setExtraReadings((prev) => prev.filter((_, i) => i !== index))
  }

  async function handleRoSave() {
    if (!visitId || !profile) return
    await queueRoChecklist.mutateAsync({
      orgId: profile.org_id,
      visitId,
      tdsBefore: tdsBefore === "" ? undefined : Number(tdsBefore),
      tdsAfter: tdsAfter === "" ? undefined : Number(tdsAfter),
      tankCleaned,
      productExplained,
      clientName: roClientName,
      waterTds: waterTds === "" ? undefined : Number(waterTds),
      waterPh: waterPh === "" ? undefined : Number(waterPh),
      waterHardness: waterHardness === "" ? undefined : Number(waterHardness),
      waterSource,
      waterSourceOther,
      extraReadings,
    })
  }

  /**
   * GV.md §2 — the OTP entered here is verified server-side (verify_visit_otp)
   * in the SAME call that closes the visit (timer_end); there is no separate
   * "complete" step client-side any more, on purpose (see the migration's
   * design decision #2 — never trust a client-supplied code).
   */
  async function handlePaymentSubmit() {
    const result = servicePaymentSchema.safeParse({ method: paymentMethod ?? "cash", txnId, description: paymentDescription })
    if (!result.success) {
      setPaymentError(result.error.issues[0]?.message ?? "technician.errors.paymentInvalid")
      return
    }
    setPaymentError(null)

    if (isUpi && !paymentProofUploaded) {
      setPaymentProofError("technician.onsite.paymentProof.errors.required")
      return
    }

    if (enquiryGenerated === null) {
      setEnquiryConfirmError("technician.onsite.enquiryConfirm.required")
      return
    }
    setEnquiryConfirmError(null)

    const trimmedCode = otpCode.trim()
    if (!navigator.onLine) {
      setOtpErrorKey("technician.onsite.otp.errors.offline")
      return
    }
    if (!visitId || !profile) return

    setOtpErrorKey(null)
    setOtpRemaining(null)
    setBillError(null)
    try {
      // The bill is queued offline; the visit may only close once it has reached the server (verify_visit_otp
      // also refuses with bill_missing). Otherwise a refused bill leaves a closed visit on an open job.
      setBillSending(true)
      const bill = await flushVisitBill(visitId).finally(() => setBillSending(false))
      if (!bill.sent) {
        setBillError(bill.error ?? null)
        setOtpErrorKey("technician.onsite.otp.errors.billNotSent")
        return
      }
      const outcome = await verifyOtp.mutateAsync({ orgId: profile.org_id, visitId, code: trimmedCode, enquiryGenerated, notes: visitNotes })
      if (!outcome.ok) {
        setOtpRemaining(outcome.remaining_attempts)
        setOtpErrorKey("technician.onsite.otp.errors.incorrect")
        setOtpCode("")
        return
      }
      // The visit is done — its local draft has served its purpose and would
      // otherwise sit around as stale dead data (or, worse, confusingly
      // "resume" into a job this ticket can no longer be re-entered for).
      if (ticketId) await db.visitFormDrafts.delete(ticketId)
      // The customer now rates from a WhatsApp link (build-docs/features/customer-whatsapp-rating.md), not on the
      // technician's phone.
      toast.success(t("technician.onsite.otp.jobDoneRatingSent"))
      navigate("/technician", { replace: true })
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      if (message.includes("otp_expired")) setOtpErrorKey("technician.onsite.otp.errors.expired")
      else if (message.includes("otp_locked")) setOtpErrorKey("technician.onsite.otp.errors.locked")
      else if (message.includes("otp_missing")) setOtpErrorKey("technician.onsite.otp.errors.missing")
      else if (message.includes("bill_missing")) setOtpErrorKey("technician.onsite.otp.errors.billNotSent")
      else if (message.includes("handover_missing")) setOtpErrorKey("technician.onsite.otp.errors.handoverMissing")
      else toast.error(t("common.actionFailed"))
    }
  }

  /** Mints a brand-new code (resets expiry + attempts) — see generate_visit_otp's `p_force`. Used when the current code expired, locked out, or the customer never received it. */
  function handleResendOtp() {
    if (!visitId || !profile) return
    setOtpErrorKey(null)
    setOtpRemaining(null)
    setOtpCode("")
    setOtpGenerating(true)
    generateOtp.mutate(
      { orgId: profile.org_id, visitId, force: true },
      {
        onSuccess: () => toast.success(t("technician.onsite.otp.resent")),
        onSettled: () => setOtpGenerating(false),
        onError: () => toast.error(t("technician.onsite.otp.errors.generateFailed")),
      }
    )
  }

  function handleTechSign(dataUrl: string | null) {
    setTechSign(dataUrl)
    if (dataUrl && visitId) void cacheSignature.mutateAsync({ visitId, kind: "signature_tech", dataUrl })
  }

  function handleCustomerSign(dataUrl: string | null) {
    setCustomerSign(dataUrl)
    if (dataUrl && visitId) void cacheSignature.mutateAsync({ visitId, kind: "signature_customer", dataUrl })
  }

  async function handleSendEnquiry() {
    if (!profile) return
    const parsed = enquiryLeadSchema.safeParse({ name: enquiryName, mobile: enquiryMobile, enquiryType, note: enquiryNote })
    if (!parsed.success) {
      setEnquiryError(parsed.error.issues[0]?.message ?? "common.actionFailed")
      return
    }
    setEnquiryError(null)
    if (!ticket) return
    try {
      await generateEnquiry.mutateAsync({
        orgId: profile.org_id,
        customerId: ticket.customer_id,
        name: parsed.data.name,
        mobile: parsed.data.mobile || undefined,
        enquiryType: parsed.data.enquiryType,
        note: parsed.data.note || undefined,
        // GV.md 1.2: stamps leads.visit_id so this visit's enquiry-time
        // allowance condition is a real join, not a guess.
        visitId: visitId ?? undefined,
      })
      setEnquirySent(true)
    } catch {
      toast.error(t("common.actionFailed"))
    }
  }

  // F1 header: "work left" counts down as checklist steps are ticked; time
  // spent is secondary. Before any work is on the checklist, the ticket's
  // estimate stands in (null when there is none -> "—").
  const workLeft = hasPlannedWork ? workLeftMinutes(sopSteps) : (allowedDuration ?? null)
  const workDone = hasPlannedWork ? planTotalMinutes - workLeftMinutes(sopSteps) : 0

  return (
    <div className={cn("space-y-4 pb-24", SAFE_AREA_CLASS)}>
      <Dialog
        open={overrunDialogOpen}
        onOpenChange={(open, eventDetails) => {
          // Only the explicit acknowledge button (DialogClose below) may
          // close this — an Escape-key attempt is cancelled here, and
          // disablePointerDismissal (below) blocks outside-press. A silent
          // dismiss would defeat the point of an interruptive, must-
          // acknowledge alert.
          if (eventDetails.reason === "escape-key") {
            eventDetails.cancel()
            return
          }
          setOverrunDialogOpen(open)
        }}
        disablePointerDismissal
      >
        <DialogContent showClose={false}>
          <DialogTitle>{t("technician.onsite.overrunDialog.title")}</DialogTitle>
          <DialogDescription>
            {t("technician.onsite.overrunDialog.body", { minutes: Math.round(overrun.overrunByMinutes ?? 0) })}
          </DialogDescription>
          <DialogClose render={<Button type="button" className="mt-2 w-full" />}>
            {t("technician.onsite.overrunDialog.acknowledge")}
          </DialogClose>
        </DialogContent>
      </Dialog>

      <div className="flex items-center justify-between gap-3">
        <h1 className="text-xl font-bold text-text">{t("technician.onsite.title")}</h1>
        <div
          role="timer"
          className={cn(
            "min-w-32 rounded-xl px-3 py-1.5 text-right",
            overrun.isOverrun ? "bg-danger text-white" : "bg-primary text-primary-foreground"
          )}
        >
          <p className="text-[11px] leading-tight opacity-90">{t("technician.onsite.timer.workLeft")}</p>
          <p className="font-mono text-lg leading-tight font-bold">
            {workLeft != null ? t("technician.onsite.timer.minutes", { minutes: workLeft }) : "—"}
          </p>
          <p className="font-mono text-[11px] leading-tight opacity-90">
            {t("technician.onsite.timer.timeSpent", { time: formatElapsed(elapsedSec) })}
          </p>
          {extraMinutes > 0 ? <p className="text-[11px] leading-tight opacity-90">{t("technician.onsite.timer.extra", { minutes: extraMinutes })}</p> : null}
        </div>
      </div>
      {hasPlannedWork && planTotalMinutes > 0 ? (
        <div className="space-y-1 px-1">
          <div
            role="progressbar"
            aria-label={t("technician.onsite.timer.progressLabel")}
            aria-valuemin={0}
            aria-valuemax={planTotalMinutes}
            aria-valuenow={workDone}
            className="h-2 overflow-hidden rounded-full bg-surface-alt"
          >
            <div className="h-full rounded-full bg-success transition-all" style={{ width: `${Math.round((workDone / planTotalMinutes) * 100)}%` }} />
          </div>
          <p className="text-right text-[11px] text-text-muted">{t("technician.onsite.timer.ofPlan", { done: workDone, minutes: planTotalMinutes })}</p>
        </div>
      ) : null}
      <p className="px-1 text-sm text-text-muted">{ticket.customers?.name} — {ticket.products?.name ?? ticket.name_of_complaint}</p>

      {visitId && technicianCanConvert({ visitOpen: true, billMade: invoiceQueued, ticketStatus: ticket.status }) ? (
        <div className="px-1">
          <Button type="button" variant="outline" size="sm" onClick={() => setConvertOpen(true)}>
            {t("serviceToSale.techButton")}
          </Button>
        </div>
      ) : null}
      {convertOpen ? (
        <ConvertToSaleDialog
          open
          onOpenChange={setConvertOpen}
          orgId={profile?.org_id}
          busy={convertToSale.isPending}
          error={convertToSale.isError ? t("common.actionFailed") : null}
          onSubmit={async (f) => {
            if (!ticketId) return
            await convertToSale.mutateAsync({
              ticketId,
              reason: f.reason as ConversionReason,
              productId: f.productId || undefined,
              oldUnit: f.oldUnit as OldUnitHandover,
              note: f.note.trim() || undefined,
            })
            // the visit ends here: the unsaved service form (spares etc.) is dropped — nothing was taken from stock
            await discardDraft()
            setConvertOpen(false)
            toast.success(t("serviceToSale.sentToSales"))
            navigate("/technician")
          }}
        />
      ) : null}

      {overrun.isOverrun ? (
        <Card className="flex-row items-center gap-2 border-danger/40 bg-danger/5 px-4">
          <OverrunBadge overrunByMinutes={overrun.overrunByMinutes!} />
          <p className="text-xs text-danger">{t("technician.onsite.overrunBanner")}</p>
        </Card>
      ) : null}

      {/* F2: hidden once the bill is queued — after that the job is being completed, not passed */}
      {!invoiceQueued && openAppointmentOf(ticket.appointments) ? (
        <div className="grid grid-cols-2 gap-2">
          <PassJobButton appointmentId={openAppointmentOf(ticket.appointments)!.id} ticketId={ticket.id} className="w-full" />
          <ProblemButton
            stage="onsite"
            appointmentId={openAppointmentOf(ticket.appointments)!.id}
            orgId={ticket.org_id}
            technicianId={technician.data?.id ?? null}
            ticketId={ticket.id}
            customer={ticket.customers ? { id: ticket.customers.id, mobile: ticket.customers.mobile } : null}
            className="w-full"
          />
        </div>
      ) : null}

      <div className="flex items-center justify-between gap-2 px-1">
        <p className="flex items-center gap-1.5 text-xs text-text-muted">
          <Save className="size-3.5" />
          {draftRestored ? t("technician.onsite.draft.restoredNote") : t("technician.onsite.draft.autosaveNote")}
        </p>
        {draftRestored ? (
          <Button type="button" variant="ghost" size="sm" className="text-danger hover:text-danger" onClick={() => setShowDiscardConfirm((v) => !v)}>
            {t("technician.onsite.draft.discard")}
          </Button>
        ) : null}
      </div>
      {showDiscardConfirm ? (
        <Card className="gap-2 px-3.5 py-3">
          <p className="text-xs text-text-muted">{t("technician.onsite.draft.discardWarning")}</p>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => setShowDiscardConfirm(false)}>
              {t("common.cancel")}
            </Button>
            <Button type="button" variant="destructive" size="sm" onClick={() => void discardDraft()}>
              {t("technician.onsite.draft.confirmDiscard")}
            </Button>
          </div>
        </Card>
      ) : null}

      <Card>
        <Stepper steps={steps} currentIndex={step} maxCompletedIndex={maxStepReached} />
      </Card>

      <h2 ref={stepHeadingRef} tabIndex={-1} aria-live="polite" className="sr-only">
        {steps[step]?.label}
      </h2>

      {currentKey === "sop" ? (
        <div className="space-y-4">
          <Card className="gap-3">
            <p className="px-1 text-sm font-semibold text-text">{t("technician.onsite.sopTitle")}</p>
            <p className="px-1 text-xs text-text-muted">{t("technician.onsite.sopHint")}</p>
            {sopSteps.length === 0 ? (
              <p className="px-1 text-sm text-text-muted">{t("technician.onsite.sopEmpty")}</p>
            ) : (
              <div className="space-y-2">
                {sopSteps.map((s, idx) => {
                  const isOverdue = idx === currentSopStepIndex && isCurrentSopStepOverdue
                  // Technician request (2026-08-07) — unlike `isOverdue`
                  // (only true for the current in-progress step, and
                  // resolves back to "normal" the instant it's marked
                  // done), this stays true forever once a step is
                  // completed late, so the flag doesn't just silently
                  // disappear on toggle.
                  const completedLate = !!s.doneAt && !!s.overdueMinutes && s.overdueMinutes > 0
                  const flagged = isOverdue || completedLate
                  return (
                    <div
                      key={s.id}
                      className={cn(
                        "flex items-center gap-2.5 rounded-xl border px-3.5 py-2.5",
                        flagged ? "border-danger bg-danger/5" : "border-border"
                      )}
                    >
                      {/* Whole row (circle + text) is the tap target — the bare
                          borderless circle was invisible on the overdue tint, so
                          technicians tapped the text and nothing happened. */}
                      <button
                        type="button"
                        onClick={() => toggleSopStep(s)}
                        disabled={!!s.doneAt}
                        aria-pressed={!!s.doneAt}
                        className="flex min-w-0 flex-1 items-center gap-2.5 text-left disabled:cursor-default"
                      >
                        <span className="flex size-11 shrink-0 items-center justify-center rounded-full border-2 border-text-muted bg-surface">
                          {s.doneAt ? <CheckCircle2 className="size-6 text-success" /> : null}
                        </span>
                        <span className="block min-w-0 flex-1">
                          <span className="block truncate text-sm text-text">{s.name}</span>
                          <span className={cn("block text-xs", flagged ? "font-medium text-danger" : "text-text-muted")}>
                            {t("technician.onsite.sopExpected", { minutes: s.expectedMinutes })}
                          </span>
                          {isOverdue ? (
                            <span className="mt-0.5 flex items-center gap-1 text-xs text-danger">
                              <TriangleAlert className="size-3" /> {t("technician.onsite.sopOverdue")}
                            </span>
                          ) : null}
                          {completedLate ? (
                            <span className="mt-0.5 flex items-center gap-1 text-xs text-danger">
                              <TriangleAlert className="size-3" /> {t("technician.onsite.sopCompletedLate", { minutes: s.overdueMinutes })}
                            </span>
                          ) : null}
                        </span>
                      </button>
                      {!s.doneAt && !s.mandatory ? (
                        pendingRemoveStepId === s.id ? (
                          <div className="flex shrink-0 items-center gap-1">
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon-sm"
                              aria-label={t("common.cancel")}
                              onClick={() => {
                                if (pendingRemoveStepTimeoutRef.current) clearTimeout(pendingRemoveStepTimeoutRef.current)
                                setPendingRemoveStepId(null)
                              }}
                            >
                              <X className="size-3.5" />
                            </Button>
                            <Button
                              type="button"
                              variant="destructive"
                              size="icon-sm"
                              aria-label={t("common.remove")}
                              onClick={() => {
                                if (pendingRemoveStepTimeoutRef.current) clearTimeout(pendingRemoveStepTimeoutRef.current)
                                removeSopStep(s.id)
                                setPendingRemoveStepId(null)
                              }}
                            >
                              <Trash2 className="size-3.5" />
                            </Button>
                          </div>
                        ) : (
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-sm"
                            aria-label={t("common.remove")}
                            onClick={() => {
                              setPendingRemoveStepId(s.id)
                              if (pendingRemoveStepTimeoutRef.current) clearTimeout(pendingRemoveStepTimeoutRef.current)
                              pendingRemoveStepTimeoutRef.current = setTimeout(() => setPendingRemoveStepId(null), 4000)
                            }}
                          >
                            <Trash2 className="size-3.5 text-danger" />
                          </Button>
                        )
                      ) : null}
                    </div>
                  )
                })}
              </div>
            )}
            {sopStepTemplates.length > 0 ? (
              <div className="flex items-end gap-2 px-1">
                <div className="flex-1 space-y-1">
                  <Label htmlFor="stepTemplate">{t("technician.onsite.sopStepName")}</Label>
                  <select
                    id="stepTemplate"
                    value={selectedTemplateId}
                    onChange={(e) => setSelectedTemplateId(e.target.value)}
                    className="h-10 w-full rounded-xl border border-border bg-surface px-3 text-sm text-text outline-none"
                  >
                    <option value="">{t("technician.onsite.sopStepPickPlaceholder")}</option>
                    {sopStepTemplates.map((tpl) => (
                      <option key={tpl.id} value={tpl.id}>
                        {tpl.name} ({t("technician.onsite.sopExpected", { minutes: tpl.default_expected_minutes })})
                      </option>
                    ))}
                  </select>
                </div>
                <Button type="button" variant="outline" size="icon" onClick={addSopStep} disabled={!selectedTemplateId}>
                  <Plus className="size-4" />
                </Button>
              </div>
            ) : null}
          </Card>
        </div>
      ) : null}

      {currentKey === "spares" ? (
        <div className="space-y-4">
          <PhotoCapture label={t("technician.onsite.beforeImage")} dataUrl={beforeImage} onCaptured={handleBeforeImage} />
          {isRework ? (
            <Card className="gap-2.5 border-danger/30 bg-danger/5" role="group" aria-labelledby="rework-choice-title">
              <p id="rework-choice-title" className="px-1 text-sm font-semibold text-text">
                {t("technician.onsite.rework.question")}
              </p>
              {ticket.rework_reason ? <p className="px-1 text-xs text-text-muted">{ticket.rework_reason}</p> : null}
              <div className="flex flex-wrap gap-2 px-1">
                <SegButton
                  active={reworkChoice === "free"}
                  onClick={() => {
                    setReworkChoice("free")
                    setSelectedSpares([])
                  }}
                >
                  {t("technician.onsite.rework.free")}
                </SegButton>
                <SegButton active={reworkChoice === "paid"} onClick={() => setReworkChoice("paid")}>
                  {t("technician.onsite.rework.paid")}
                </SegButton>
              </div>
              <p className="px-1 text-xs text-text-muted">
                {reworkChoice === "paid"
                  ? t("technician.onsite.rework.paidHelp")
                  : reworkChoice === "free"
                    ? t("technician.onsite.rework.freeHelp")
                    : t("technician.onsite.rework.chooseHelp")}
              </p>
            </Card>
          ) : null}
          {/* Product Lifecycle & Automated Service Reminder System — customerId/visitId feed SpareSelectStep's due-parts warning list (see its own doc comment). */}
          {/* Free rework = no spares (owner Q2: any spare makes it Paid). */}
          {!isRework || reworkChoice === "paid" ? (
            <SpareSelectStep
              orgId={profile?.org_id}
              complaintTypeId={ticket.complaint_type_id}
              customerId={ticket.customer_id}
              visitId={visitId}
              selected={selectedSpares}
              onChange={setSelectedSpares}
              custom={customSpares}
              onCustomChange={setCustomSpares}
              myStock={mySpareStock.data}
              myStockFailed={mySpareStock.isError}
              onRetryMyStock={() => void mySpareStock.refetch()}
              ownStockOnly={ownStockOnly}
            />
          ) : null}
          {ticket.type === "installation" && (ticket.installation_charge_snapshot ?? 0) > 0 ? (
            <p className="rounded-xl bg-surface-alt px-3 py-2 text-sm text-text">
              {t("technician.onsite.installIncentive", { amount: `₹${ticket.installation_charge_snapshot!.toLocaleString("en-IN")}` })}
            </p>
          ) : null}
          <InstallationSelectStep
            orgId={profile?.org_id}
            selected={selectedInstallations}
            onChange={setSelectedInstallations}
            cap={installCap}
          />
        </div>
      ) : null}

      {currentKey === "charges" ? (
        <Card className="gap-3">
          <div className="space-y-1.5 px-1">
            <Label htmlFor="serviceCharge">{t("technician.onsite.charges.serviceCharge")}</Label>
            <Input id="serviceCharge" type="number" inputMode="decimal" min={0} className={FIELD_W.amount} value={serviceChargeInput} onChange={(e) => setServiceChargeInput(e.target.value)} disabled={!chargeable} />
            {!chargeable ? <p className="text-xs text-text-muted">{t("technician.onsite.charges.notChargeableNote", { type: t(`service.type.${ticket.type ?? "warranty"}`) })}</p> : null}
          </div>

          <div className="space-y-1 px-1 text-sm">
            <div className="flex justify-between"><span className="text-text-muted">{t("technician.onsite.charges.subtotal")}</span><span className="text-text">{formatCurrency(subtotal)}</span></div>
          </div>
        </Card>
      ) : null}

      {currentKey === "ro" ? (
        <Card className="gap-3">
          <p className="px-1 text-sm font-semibold text-text">{t("technician.onsite.ro.title")}</p>
          <div className="grid grid-cols-2 gap-3 px-1">
            <div className="space-y-1.5">
              <Label htmlFor="tdsBefore">{t("technician.onsite.ro.tdsBefore")}</Label>
              <Input id="tdsBefore" type="number" inputMode="numeric" min={0} className={FIELD_W.reading} value={tdsBefore} onChange={(e) => setTdsBefore(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="tdsAfter">{t("technician.onsite.ro.tdsAfter")}</Label>
              <Input id="tdsAfter" type="number" inputMode="numeric" min={0} className={FIELD_W.reading} value={tdsAfter} onChange={(e) => setTdsAfter(e.target.value)} />
            </div>
          </div>
          <ChoiceSelect
            id="tankCleaned"
            className="px-1"
            label={t("technician.onsite.ro.tankCleaned")}
            value={toYesNo(tankCleaned)}
            options={yesNoOptions}
            onChange={(v) => setTankCleaned(fromYesNo(v))}
          />
          <ChoiceSelect
            id="productExplained"
            className="px-1"
            label={t("technician.onsite.ro.productExplained")}
            value={toYesNo(productExplained)}
            options={yesNoOptions}
            onChange={(v) => setProductExplained(fromYesNo(v))}
          />
          <div className="space-y-1.5 px-1">
            <Label htmlFor="roClientName">{t("technician.onsite.ro.clientName")}</Label>
            <Input id="roClientName" value={roClientName} onChange={(e) => setRoClientName(e.target.value)} />
          </div>

          <div className="mt-1 border-t border-border pt-3">
            <p className="px-1 text-sm font-semibold text-text">{t("technician.onsite.ro.waterQualityTitle")}</p>
          </div>
          <div className="grid grid-cols-3 gap-3 px-1">
            <div className="space-y-1.5">
              <Label htmlFor="waterTds">{t("technician.onsite.ro.waterTds")}</Label>
              <Input id="waterTds" type="number" inputMode="numeric" min={0} className={FIELD_W.reading} value={waterTds} onChange={(e) => setWaterTds(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="waterPh">{t("technician.onsite.ro.waterPh")}</Label>
              <Input id="waterPh" type="number" inputMode="decimal" min={0} max={14} className={FIELD_W.reading} value={waterPh} onChange={(e) => setWaterPh(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="waterHardness">{t("technician.onsite.ro.waterHardness")}</Label>
              <Input id="waterHardness" type="number" inputMode="numeric" min={0} className={FIELD_W.reading} value={waterHardness} onChange={(e) => setWaterHardness(e.target.value)} />
            </div>
          </div>

          <div className="space-y-1.5 px-1">
            <ChoiceSelect
              id="waterSource"
              label={t("technician.onsite.ro.waterSource")}
              value={waterSource}
              options={(["corporation", "borewater", "other"] as const).map((opt) => ({ value: opt, label: t(`technician.onsite.ro.sourceOptions.${opt}`) }))}
              onChange={(v) => setWaterSource(v || null)}
            />
            {waterSource === "other" ? (
              <Input
                placeholder={t("technician.onsite.ro.sourceOtherPlaceholder")}
                value={waterSourceOther}
                onChange={(e) => setWaterSourceOther(e.target.value)}
              />
            ) : null}
          </div>

          <div className="space-y-2 px-1">
            <Label>{t("technician.onsite.ro.extraFieldsTitle")}</Label>
            {extraReadings.map((reading, i) => (
              <div key={i} className="flex items-center gap-2">
                <Input
                  placeholder={t("technician.onsite.ro.extraFieldLabelPlaceholder")}
                  value={reading.label}
                  onChange={(e) => updateExtraReading(i, "label", e.target.value)}
                  className="flex-1"
                />
                <Input
                  placeholder={t("technician.onsite.ro.extraFieldValuePlaceholder")}
                  value={reading.value}
                  onChange={(e) => updateExtraReading(i, "value", e.target.value)}
                  className={FIELD_W.reading}
                />
                <Button type="button" variant="ghost" size="icon" title={t("technician.onsite.ro.removeExtraField")} onClick={() => removeExtraReading(i)}>
                  <Trash2 className="size-4" />
                </Button>
              </div>
            ))}
            <Button type="button" variant="outline" size="sm" onClick={addExtraReading}>
              {t("technician.onsite.ro.addExtraField")}
            </Button>
          </div>

          <Button type="button" variant="outline" onClick={handleRoSave} disabled={!roValid || queueRoChecklist.isPending}>
            {queueRoChecklist.isPending ? <Loader2 className="size-4 animate-spin" /> : t("technician.onsite.ro.save")}
          </Button>
        </Card>
      ) : null}

      {currentKey === "afterphoto" ? (
        <div className="space-y-4">
          {/* Task 6 — the brand-sticker checklist item is confirmable right
              here (not just back on the "sop" step) so the technician never
              has to leave this screen to unlock the photo upload below;
              toggleSopStep is the same handler the SOP step itself uses, so
              marking it done here is the exact same server-synced action. */}
          <Card className={cn("gap-2", !stickerStepDone && "border-warning/60 bg-warning/5")}>
            <p className="px-1 text-sm font-semibold text-text">{t("technician.onsite.afterPhotoLocked.title")}</p>
            {stickerStep ? (
              <div className="flex items-center gap-2.5 rounded-xl border border-border px-3.5 py-2.5">
                <button
                  type="button"
                  onClick={() => toggleSopStep(stickerStep)}
                  disabled={stickerStepDone}
                  className="flex size-11 shrink-0 items-center justify-center rounded-full bg-surface-alt text-text-muted disabled:opacity-100"
                >
                  {stickerStepDone ? <CheckCircle2 className="size-6 text-success" /> : null}
                </button>
                <p className="text-sm text-text">{stickerStep.name}</p>
              </div>
            ) : null}
            {!stickerStepDone ? <p className="px-1 text-xs text-text-muted">{t("technician.onsite.afterPhotoLocked.hint")}</p> : null}
          </Card>

          {stickerStepDone ? (
            <>
              <p className="px-1 text-sm text-text-muted">{t("technician.onsite.afterImageHint")}</p>
              <PhotoCapture label={t("technician.onsite.afterImage")} dataUrl={afterImage} onCaptured={handleAfterImage} />

              {/* Task 6 — additional evidence: damaged/replaced/installed parts,
                  beyond the single before/after image. */}
              <Card className="gap-2">
                <p className="px-1 text-sm font-medium text-text">{t("technician.onsite.evidence.title")}</p>
                <p className="px-1 text-xs text-text-muted">{t("technician.onsite.evidence.hint")}</p>
                {evidenceImages.length > 0 ? (
                  <div className="grid grid-cols-3 gap-2 px-1">
                    {evidenceImages.map((url, idx) => (
                      <div key={idx} className="relative">
                        <img src={url} alt="" className="aspect-square w-full rounded-lg border border-border object-cover" />
                        {pendingRemoveEvidenceIndex === idx ? (
                          <div className="absolute inset-0 flex items-center justify-center gap-1.5 rounded-lg bg-bg/90">
                            <Button
                              type="button"
                              variant="outline"
                              size="icon-xs"
                              aria-label={t("common.cancel")}
                              onClick={() => {
                                if (pendingRemoveEvidenceTimeoutRef.current) clearTimeout(pendingRemoveEvidenceTimeoutRef.current)
                                setPendingRemoveEvidenceIndex(null)
                              }}
                            >
                              <X className="size-3.5" />
                            </Button>
                            <Button
                              type="button"
                              variant="destructive"
                              size="icon-xs"
                              aria-label={t("common.remove")}
                              onClick={() => {
                                if (pendingRemoveEvidenceTimeoutRef.current) clearTimeout(pendingRemoveEvidenceTimeoutRef.current)
                                void removeEvidencePhoto(idx)
                                setPendingRemoveEvidenceIndex(null)
                              }}
                            >
                              <Trash2 className="size-3.5" />
                            </Button>
                          </div>
                        ) : (
                          <Button
                            type="button"
                            variant="destructive"
                            size="icon-xs"
                            aria-label={t("common.remove")}
                            className="absolute top-1 right-1 rounded-full"
                            onClick={() => {
                              setPendingRemoveEvidenceIndex(idx)
                              if (pendingRemoveEvidenceTimeoutRef.current) clearTimeout(pendingRemoveEvidenceTimeoutRef.current)
                              pendingRemoveEvidenceTimeoutRef.current = setTimeout(() => setPendingRemoveEvidenceIndex(null), 4000)
                            }}
                          >
                            <Trash2 className="size-3.5" />
                          </Button>
                        )}
                      </div>
                    ))}
                  </div>
                ) : null}
                <PhotoCapture label={t("technician.onsite.evidence.addLabel")} dataUrl={null} onCaptured={handleAddEvidencePhoto} />
              </Card>

              <Card className="gap-2">
                <div className="space-y-1 px-1">
                  <Label htmlFor="visitNotes">{t("technician.onsite.visitNotes.label")}</Label>
                  <p className="text-xs text-text-muted">{t("technician.onsite.visitNotes.hint")}</p>
                </div>
                <textarea
                  id="visitNotes"
                  value={visitNotes}
                  onChange={(e) => setVisitNotes(e.target.value)}
                  placeholder={t("technician.onsite.visitNotes.placeholder")}
                  rows={4}
                  className={textareaClass}
                />
              </Card>

              <Card className="gap-2">
                <div className="space-y-1 px-1">
                  <p className="text-xs text-text-muted">{t("technician.voiceNote.hint")}</p>
                </div>
                <VoiceNoteRecorder label={t("technician.voiceNote.label")} dataUrl={voiceNoteUrl} onChange={handleVoiceNote} />
              </Card>
            </>
          ) : null}
        </div>
      ) : null}

      {currentKey === "invoice" ? (
        <Card className="gap-3">
          <p className="px-1 text-sm font-semibold text-text">{t("technician.onsite.invoice.title")}</p>
          <div className="space-y-1 px-1 text-sm">
            {chargeable ? (
              <div className="flex justify-between"><span className="text-text-muted">{t("technician.onsite.charges.serviceCharge")}</span><span className="text-text">{formatCurrency(serviceCharge)}</span></div>
            ) : (
              <div className="flex justify-between"><span className="text-text-muted">{t("technician.onsite.charges.serviceCharge")}</span><span className="text-text">{formatCurrency(0)}</span></div>
            )}
            {selectedSpares.map((s) => (
              <div key={s.spareId} className="flex justify-between text-text-muted">
                <span>{s.name} × {s.qty}</span>
                <span>{formatCurrency(chargeable ? s.price * s.qty : 0)}</span>
              </div>
            ))}
            {customSpares.map((c) => {
              const price = parseCustomSparePrice(c.price)
              return (
                <div key={c.id} className="space-y-1 text-text-muted">
                  <label htmlFor={`custom-price-${c.id}`} className="block break-words">
                    {c.name} × {c.qty} <span className="text-xs text-warning">· {t("technician.onsite.spares.customShort")}</span>
                  </label>
                  <span className="flex items-center justify-end gap-2">
                    <Input
                      id={`custom-price-${c.id}`}
                      type="number"
                      inputMode="decimal"
                      min={0}
                      max={CUSTOM_SPARE_PRICE_MAX}
                      step="0.01"
                      placeholder="₹"
                      value={c.price}
                      disabled={invoiceQueued}
                      aria-label={t("technician.onsite.spares.customPriceLabel", { name: c.name })}
                      aria-invalid={c.price !== "" && price === null}
                      onChange={(e) => setCustomSpares((prev) => prev.map((x) => (x.id === c.id ? { ...x, price: e.target.value } : x)))}
                      className="h-8 w-24 px-2 text-right"
                    />
                    <span className="w-20 text-right">{formatCurrency((price ?? 0) * c.qty)}</span>
                  </span>
                </div>
              )
            })}
          </div>
          {!customSparesReady && !invoiceQueued ? <p className="px-1 text-xs text-danger" role="alert">{t("technician.onsite.spares.customPriceRequired")}</p> : null}
          {!chargeable ? <p className="px-1 text-xs text-text-muted">{t("technician.jobDetail.costingRuleFree")}</p> : null}

          {chargeable && subtotal > 0 ? (
            <div className="space-y-1.5 border-t border-border px-1 pt-3">
              <div className="flex items-center justify-between">
                <Label htmlFor="discount">{t("technician.onsite.charges.discountLabel")}</Label>
                <div className="flex w-fit gap-[3px] rounded-full border border-border bg-surface-alt p-1">
                  {([false, true] as const).map((v) => (
                    <SegButton
                      key={String(v)}
                      active={discountEnabled === v}
                      onClick={() => {
                        setDiscountEnabled(v)
                        if (!v) {
                          setDiscountInput("0")
                          setDiscountAmountInput("0")
                        }
                      }}
                    >
                      {t(v ? "common.yes" : "common.no")}
                    </SegButton>
                  ))}
                </div>
              </div>
              {discountEnabled ? (
                <>
                  <div className="flex w-fit gap-[3px] rounded-full border border-border bg-surface-alt p-1">
                    {(["percent", "amount"] as const).map((m) => (
                      <SegButton key={m} active={discountMode === m} onClick={() => setDiscountMode(m)}>
                        {t(`technician.onsite.charges.discountMode.${m}`)}
                      </SegButton>
                    ))}
                  </div>
                  {discountMode === "amount" ? (
                    <>
                      <Input
                        id="discountAmount"
                        type="number"
                        min={0}
                        step="1"
                        inputMode="numeric"
                        value={discountAmountInput}
                        onChange={(e) => setDiscountAmountInput(e.target.value)}
                        className="w-32"
                      />
                      <p className="text-xs text-text-muted">
                        {t("technician.onsite.charges.computedPercent", { percent: discountPercent.toFixed(1) })}
                      </p>
                    </>
                  ) : (
                    <Input id="discount" type="number" inputMode="decimal" min={0} max={adminMax} step="0.5" value={discountInput} onChange={(e) => setDiscountInput(e.target.value)} className="w-32" />
                  )}
                  <p className="text-xs text-text-muted">{t("technician.onsite.charges.freeUpTo", { max: techMax })}</p>
                  <p className="text-xs text-warning">{t("technician.onsite.charges.approvalBand", { min: techMax, max: adminMax })}</p>
                  <p className="text-xs text-danger">{t("technician.onsite.charges.blockedAbove", { max: adminMax })}</p>
                  {isDiscountBlocked(discountPercent, adminMax) ? (
                    <p className="rounded-xl bg-danger/10 px-3.5 py-2.5 text-sm text-danger">{t("technician.onsite.charges.blockedMessage", { max: adminMax })}</p>
                  ) : discountNeedsApproval(discountPercent, techMax, adminMax) ? (
                    <p className="rounded-xl bg-warning/10 px-3.5 py-2.5 text-sm text-warning">{t("technician.onsite.charges.needsApprovalMessage")}</p>
                  ) : null}
                </>
              ) : null}
            </div>
          ) : null}

          <div className="space-y-1 px-1 text-sm">
            <div className="flex justify-between"><span className="text-text-muted">{t("technician.onsite.charges.subtotal")}</span><span className="text-text">{formatCurrency(subtotal)}</span></div>
            {discountEnabled ? (
              <div className="flex justify-between"><span className="text-text-muted">{t("technician.onsite.charges.discountAmount")}</span><span className="text-text">-{formatCurrency(discountAmount)}</span></div>
            ) : null}
            {gstRate > 0 && subtotal > 0 ? (
              <div className="flex justify-between"><span className="text-text-muted">{noGst ? t("sales.gst.notCharged") : t(gstInclusive ? "sales.gst.includedLine" : "sales.summary.gst", { rate: gstRate })}</span><span className="text-text">{formatCurrency(bill.gst)}</span></div>
            ) : null}
            <div className="flex justify-between border-t border-border pt-1 font-semibold"><span className="text-text">{t("technician.onsite.charges.total")}</span><span className="text-text">{formatCurrency(invoiceTotal)}</span></div>
            {!invoiceQueued && subtotal > 0 && gstRate > 0 ? (
              <div className="pt-1"><GstModeToggle value={gstMode} onChange={setGstModeChoice} /></div>
            ) : null}
          </div>

          {collectsPayment && !invoiceQueued ? (
            <div className="space-y-2 border-t border-border px-1 pt-3">
              <ChoiceSelect
                id="invoice-payment-method"
                label={t("technician.onsite.payment.method")}
                value={paymentMethod}
                options={paymentMethods.map((m) => ({ value: m, label: t(`technician.onsite.payment.${m}`) }))}
                onChange={(v) => {
                  setPaymentMethod(v || null)
                  setPaymentError(null)
                }}
                error={paymentError ? t(paymentError) : undefined}
              />
              {paymentMethod === "transfer" ? (
                <>
                  {showPaymentQr ? (
                    <div className="space-y-2 rounded-xl border border-border bg-surface-alt/40 px-3.5 py-3">
                      <p className="text-sm font-semibold text-text">{t("technician.onsite.payment.qr.title")}</p>
                      <p className="text-xs text-text-muted">{t("technician.onsite.payment.qr.hint")}</p>
                      <PaymentQRCode
                        upiId={paymentSettings.data!.upi_id}
                        merchantName={paymentSettings.data!.merchant_name}
                        amount={invoiceTotal}
                        invoiceNumber={visitId ?? ticket.id}
                      />
                    </div>
                  ) : null}
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="space-y-1.5">
                      <Label htmlFor="txnId">{t("technician.onsite.payment.txnId")}</Label>
                      <Input id="txnId" value={txnId} onChange={(e) => setTxnId(e.target.value)} />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="paymentDescription">{t("technician.onsite.payment.description")}</Label>
                      <Input id="paymentDescription" value={paymentDescription} onChange={(e) => setPaymentDescription(e.target.value)} />
                    </div>
                  </div>
                </>
              ) : null}
              {paymentMethod === "card" || paymentMethod === "cheque" ? (
                <PaymentModeFields
                  idPrefix="onsite-payment"
                  mode={paymentMethod}
                  refValue={txnId}
                  descValue={paymentDescription}
                  onRefChange={setTxnId}
                  onDescChange={setPaymentDescription}
                />
              ) : null}
              {paymentMethod && paymentMethod !== "upi" && invoiceTotal > 0 ? (
                <div className="space-y-1.5">
                  <Label htmlFor="onsite-amount-collected">{t("technician.onsite.partPay.amountLabel")}</Label>
                  <Input
                    id="onsite-amount-collected"
                    inputMode="decimal"
                    placeholder={String(invoiceTotal)}
                    value={amountCollected}
                    onChange={(e) => {
                      setAmountCollected(e.target.value)
                      setPaymentError(null)
                    }}
                    className="w-40"
                    aria-describedby="onsite-amount-hint"
                  />
                  <p id="onsite-amount-hint" className="text-xs text-text-muted">{t("technician.onsite.partPay.amountHint")}</p>
                  {amountCollected.trim() !== "" && Number(amountCollected) < invoiceTotal - 1 ? (
                    <div className="space-y-1">
                      <p className="text-xs font-medium text-warning">
                        {t("technician.onsite.partPay.balance", { amount: formatCurrency(Math.max(0, invoiceTotal - Number(amountCollected) || 0)) })}
                      </p>
                      <Label htmlFor="onsite-followup-date">{t("technician.onsite.partPay.dateLabel")}</Label>
                      <Input
                        id="onsite-followup-date"
                        type="date"
                        min={getIstNow().date}
                        value={paymentFollowupDate}
                        onChange={(e) => {
                          setPaymentFollowupDate(e.target.value)
                          setPaymentError(null)
                        }}
                        className="w-44"
                      />
                    </div>
                  ) : null}
                </div>
              ) : null}
              {paymentMethod === "cash" ? <p className="text-xs text-text-muted">{t("technician.onsite.payment.noGatewayNote")}</p> : null}
              {paymentMethod === "upi" ? <p className="text-xs text-text-muted">{t("technician.onsite.payment.upiAfterInvoiceNote")}</p> : null}
            </div>
          ) : null}

          {ticket && (ticket.type === "installation" || ticket.type === "delivery") ? <JobSerialsCard ticketId={ticket.id} /> : null}

          {invoiceQueued ? (
            <>
              <p className="flex items-center gap-1.5 rounded-xl bg-success/10 px-3.5 py-2.5 text-sm text-success">
                <CheckCircle2 className="size-4" /> {t("technician.onsite.invoice.queued")}
              </p>
              {ticket ? <TechInvoiceShare ticketId={ticket.id} customerMobile={ticket.customers?.mobile} /> : null}
            </>
          ) : (
            <>
            {tradeIn.data ? (
              <OldUnitCard
                unit={{ ...tradeIn.data, status: oldUnitDecided ?? tradeIn.data.status }}
                canAct
                busy={recordOldUnit.isPending}
                onCollected={() => recordOldUnit.mutate({ tradeInId: tradeIn.data!.id, collected: true }, { onSuccess: () => setOldUnitDecided("collected") })}
                onKept={(reason) => recordOldUnit.mutate({ tradeInId: tradeIn.data!.id, collected: false, reason }, { onSuccess: () => setOldUnitDecided("kept_by_customer") })}
              />
            ) : null}
            {oldUnitPending ? <p className="px-1 text-xs text-warning">{t("exchange.recordBeforeBill")}</p> : null}
            <Button type="button" onClick={handleCreateInvoice} disabled={createInvoice.isPending || !visitId || isDiscountBlocked(discountPercent, adminMax) || oldUnitPending || !customSparesReady}>
              {createInvoice.isPending ? <Loader2 className="size-4 animate-spin" /> : t("technician.onsite.invoice.create")}
            </Button>
            </>
          )}
          {createInvoice.isError ? <p className="px-1 text-xs text-danger">{t("technician.errors.loadFailed")}</p> : null}
        </Card>
      ) : null}

      {currentKey === "signatures" ? (
        <div className="space-y-4">
          <Card className="gap-3">
            <p className="px-1 text-sm font-semibold text-text">{t("technician.onsite.signatures.techTitle")}</p>
            <SignaturePad onChange={handleTechSign} />
          </Card>
          <Card className="gap-3">
            <p className="px-1 text-sm font-semibold text-text">{t("technician.onsite.signatures.customerTitle")}</p>
            <SignaturePad onChange={handleCustomerSign} />
          </Card>
        </div>
      ) : null}

      {currentKey === "payment" ? (
        <Card className="gap-3">
          {!isOnline ? (
            <p className="flex items-center gap-1.5 rounded-xl bg-warning/10 px-3.5 py-2.5 text-sm text-warning">
              <TriangleAlert className="size-4 shrink-0" /> {t("technician.onsite.otp.errors.offline")}
            </p>
          ) : null}
          {collectsPayment && paymentMethod ? (
            <div className="space-y-1 rounded-xl border border-border bg-surface-alt/40 px-3.5 py-2.5 text-sm">
              <p>
                <span className="text-text-muted">{t("technician.onsite.payment.method")}: </span>
                <span className="font-semibold text-text">{t(`technician.onsite.payment.${paymentMethod}`)}</span>
              </p>
              {paymentMethod === "transfer" && txnId ? (
                <p className="text-xs text-text-muted">
                  {t("technician.onsite.payment.txnId")}: {txnId}
                </p>
              ) : null}
              <p className="text-xs text-text-muted">{t("technician.onsite.payment.methodLockedNote")}</p>
            </div>
          ) : null}
          {paymentError ? <p className="text-xs text-danger">{t(paymentError)}</p> : null}

          {isUpi ? (
            isUpiPaid ? (
              <>
                <p className="flex items-center gap-1.5 rounded-xl bg-success/10 px-3.5 py-2.5 text-sm text-success">
                  <CheckCircle2 className="size-4" /> {t("technician.onsite.payment.upiCollect.confirmed")}
                </p>
                <PaymentProofUpload
                  uploaded={paymentProofUploaded}
                  uploading={uploadPaymentProof.isPending}
                  error={paymentProofError}
                  onSelectFile={(file, transactionReference) => {
                    if (!visitId || !profile) return
                    setPaymentProofError(null)
                    uploadPaymentProof.mutate(
                      { orgId: profile.org_id, visitId, file, transactionReference: transactionReference.trim() || undefined },
                      {
                        onSuccess: () => setPaymentProofUploaded(true),
                        onError: (err) => {
                          const message = err instanceof Error ? err.message : String(err)
                          setPaymentProofError(
                            message.includes("invoice_pending")
                              ? t("technician.onsite.paymentProof.errors.invoicePending")
                              : message.includes("payment_missing")
                                ? t("technician.onsite.paymentProof.errors.paymentMissing")
                                : t("technician.onsite.paymentProof.errors.uploadFailed")
                          )
                        },
                      }
                    )
                  }}
                />
              </>
            ) : (
              <div className="space-y-2 rounded-xl border border-border bg-surface-alt/40 px-3.5 py-3">
                <p className="text-sm font-semibold text-text">{t("technician.onsite.payment.upiCollect.title")}</p>
                <p className="text-xs text-text-muted">{t("technician.onsite.payment.upiCollect.hint")}</p>
                {showPaymentQr ? (
                  <PaymentQRCode
                    upiId={paymentSettings.data!.upi_id}
                    merchantName={paymentSettings.data!.merchant_name}
                    amount={invoiceTotal}
                    invoiceNumber={visitId ?? ticket.id}
                  />
                ) : null}
                <Button
                  type="button"
                  onClick={() => {
                    if (!visitId || !profile) return
                    recordUpiPayment.mutate(
                      { orgId: profile.org_id, visitId },
                      {
                        onError: (err) => {
                          const message = err instanceof Error ? err.message : String(err)
                          toast.error(message.includes("invoice_pending") ? t("technician.onsite.payment.upiCollect.invoicePending") : t("common.actionFailed"))
                        },
                      }
                    )
                  }}
                  disabled={recordUpiPayment.isPending}
                >
                  {recordUpiPayment.isPending ? <Loader2 className="size-4 animate-spin" /> : t("technician.onsite.payment.upiCollect.confirmButton")}
                </Button>
              </div>
            )
          ) : null}

          {!isUpi || isUpiPaid ? (
            <>
              <div className="space-y-2 rounded-xl border border-border bg-surface-alt/40 px-3.5 py-3">
                <ChoiceSelect
                  id="enquiryGenerated"
                  label={t("technician.onsite.enquiryConfirm.title")}
                  labelClassName="text-sm font-semibold text-text"
                  value={toYesNo(enquiryGenerated)}
                  options={yesNoOptions}
                  onChange={(v) => {
                    setEnquiryGenerated(fromYesNo(v))
                    setEnquiryConfirmError(null)
                  }}
                  error={enquiryConfirmError ? t(enquiryConfirmError) : undefined}
                />
              </div>

              <div className="space-y-2 rounded-xl border border-border bg-surface-alt/40 px-3.5 py-3">
                <p className="text-sm font-semibold text-text">{t("technician.onsite.otp.title")}</p>
                <p className="text-xs text-text-muted">{t("technician.onsite.otp.hint")}</p>
                <div className="flex items-end gap-2">
                  <div className="space-y-1">
                    <Label htmlFor="otpCode">{t("technician.onsite.otp.codeLabel")}</Label>
                    <Input
                      id="otpCode"
                      inputMode="numeric"
                      maxLength={4}
                      value={otpCode}
                      onChange={(e) => setOtpCode(e.target.value.replace(/\D/g, "").slice(0, 4))}
                      placeholder="••••"
                      className={cn(FIELD_W.otp, "text-center text-lg tracking-[0.5em]")}
                    />
                  </div>
                  <Button type="button" variant="outline" size="sm" onClick={handleResendOtp} disabled={otpGenerating || !visitId}>
                    {otpGenerating ? <Loader2 className="size-3.5 animate-spin" /> : t("technician.onsite.otp.resendButton")}
                  </Button>
                </div>
                {otpErrorKey ? (
                  <p className="text-xs text-danger" role="alert">
                    {t(otpErrorKey, { remaining: otpRemaining ?? 0 })}
                    {otpErrorKey === "technician.onsite.otp.errors.billNotSent" && billError ? (
                      <span className="mt-1 block break-words text-muted-foreground">{billError}</span>
                    ) : null}
                  </p>
                ) : null}
              </div>

              <Button type="button" onClick={handlePaymentSubmit} disabled={verifyOtp.isPending || billSending}>
                {verifyOtp.isPending || billSending ? <Loader2 className="size-4 animate-spin" /> : t("technician.onsite.payment.complete")}
              </Button>
            </>
          ) : null}
        </Card>
      ) : null}

      {isRo ? (
        <SellAmcSection orgId={profile?.org_id} customerId={ticket.customer_id} productId={ticket.product_id!} productName={ticket.products?.name ?? ""} />
      ) : null}

      <Card className="gap-2.5">
        <button type="button" className="px-1 text-left text-sm font-semibold text-accent" onClick={() => setShowEnquiry((v) => !v)}>
          {t("technician.onsite.enquiry.toggle")}
        </button>
        {showEnquiry ? <p className="px-1 text-xs text-text-muted">{t("technician.onsite.enquiry.hint")}</p> : null}
        {showEnquiry ? (
          enquirySent ? (
            <p className="px-1 text-sm text-success">{t("technician.onsite.enquiry.sent")}</p>
          ) : (
            <div className="space-y-2.5 px-1">
              <div className="space-y-1.5">
                <Label htmlFor="enquiryName">{t("technician.onsite.enquiry.namePlaceholder")}</Label>
                <Input id="enquiryName" value={enquiryName} onChange={(e) => setEnquiryName(e.target.value)} placeholder={t("technician.onsite.enquiry.namePlaceholder")} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="enquiryMobile">{t("technician.onsite.enquiry.mobilePlaceholder")}</Label>
                <Input
                  id="enquiryMobile"
                  type="tel"
                  inputMode="numeric"
                  maxLength={10}
                  className={FIELD_W.mobile}
                  value={enquiryMobile}
                  onChange={(e) => setEnquiryMobile(e.target.value)}
                  placeholder={t("technician.onsite.enquiry.mobilePlaceholder")}
                />
              </div>
              <ChoiceSelect
                id="enquiryType"
                label={t("leads.new.enquiryType")}
                value={enquiryType}
                options={(["online", "price", "quality", "customization", "water_premium", "budget"] as const).map((et) => ({
                  value: et,
                  label: t(`technician.onsite.enquiry.type.${et}`),
                }))}
                onChange={(v) => {
                  setEnquiryType(v)
                  if (enquiryError === ENQUIRY_TYPE_REQUIRED) setEnquiryError(null)
                }}
                error={enquiryError === ENQUIRY_TYPE_REQUIRED ? t(enquiryError) : undefined}
              />
              <div className="space-y-1.5">
                <Label htmlFor="enquiryNote">{t("technician.onsite.enquiry.notePlaceholder")}</Label>
                <Input id="enquiryNote" value={enquiryNote} onChange={(e) => setEnquiryNote(e.target.value)} placeholder={t("technician.onsite.enquiry.notePlaceholder")} />
              </div>
              {enquiryError && enquiryError !== ENQUIRY_TYPE_REQUIRED ? <p className="text-xs text-danger">{t(enquiryError)}</p> : null}
              <Button type="button" variant="outline" onClick={handleSendEnquiry} disabled={generateEnquiry.isPending || !enquiryName.trim()}>
                {generateEnquiry.isPending ? <Loader2 className="size-4 animate-spin" /> : t("technician.onsite.enquiry.send")}
              </Button>
            </div>
          )
        ) : null}
      </Card>

      <div className="fixed inset-x-0 bottom-0 z-40 flex flex-wrap justify-between gap-3 border-t border-border bg-surface px-4 py-3 [padding-bottom:calc(env(safe-area-inset-bottom)+0.75rem)]">
        {nextBlockedOnSpares ? (
          <p id="onsite-next-blocked" role="status" className="w-full text-xs text-danger">
            {t("technician.onsite.nextBlockedSpares")}
          </p>
        ) : null}
        <Button type="button" variant="outline" onClick={() => (step === 0 ? navigate(-1) : setStep(step - 1))}>
          {step === 0 ? t("common.cancel") : t("common.back")}
        </Button>
        {currentKey !== "payment" ? (
          <Button
            type="button"
            disabled={!canAdvanceFrom(currentKey)}
            aria-describedby={nextBlockedOnSpares ? "onsite-next-blocked" : undefined}
            onClick={() => {
              const next = step + 1
              setStep(next)
              setMaxStepReached((m) => Math.max(m, next))
            }}
          >
            {t("technician.onsite.next")}
          </Button>
        ) : null}
      </div>
    </div>
  )
}
