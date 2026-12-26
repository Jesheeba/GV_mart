import { useEffect, useRef, useState } from "react"
import { productSearchLabel } from "@/lib/productSearch"
import { OFFICE_PAYMENT_MODES, paymentDetailPayload } from "@/lib/paymentModes"
import { ticketRef } from "@/lib/docRefs"
import { PaymentModeFields } from "@/components/shared/PaymentModeFields"
import { ReferrerField } from "@/components/shared/ReferrerField"
import { EMPTY_REFERRER, type ReferrerValue } from "@/lib/referrer"
import { useTranslation } from "react-i18next"
import { useNavigate, useSearchParams } from "react-router-dom"
import { Loader2, Search } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Stepper } from "@/components/shared/Stepper"
import { ChoiceSelect } from "@/components/shared/ChoiceSelect"
import { Autocomplete } from "@/components/shared/Autocomplete"
import { FullPageLoader } from "@/components/shared/FullPageLoader"
import { DraftBanner } from "@/components/shared/DraftBanner"
import { useProfile } from "@/hooks/useProfile"
import { useCustomer, useCustomerAutocomplete, useLogMemberGoogleReview } from "@/hooks/useCustomers"
import { useToast } from "@/components/ui/toast-context"
import { useSettings, giftsHooks, productsHooks, sparesHooks } from "@/hooks/useMasters"
import { useInventoryList } from "@/hooks/useInventory"
import { useCreateSale, useCustomerReferralBalance } from "@/hooks/useSales"
import { useQuotation } from "@/hooks/useQuotations"
import { useTechnicians, useTicket } from "@/hooks/useService"
import { useLead } from "@/hooks/useAutomation"
import { useLocalDraft } from "@/hooks/useLocalDraft"
import { discountPercentOf } from "@/lib/quotationDiscount"
import { printParts, type QuoteContent } from "@/lib/quoteBuilder"
import { discountNeedsApproval, isAmountPaidBlocked, isDiscountBlocked, paymentDetailsSchema, PAYMENT_METHOD_REQUIRED } from "@/lib/validation/sale"
import { focusChoice } from "@/lib/utils"
import { formatDate } from "@/lib/formatDate"
import { getIstNow } from "@/lib/ist"
import { SALE_DATE_STAFF_DAYS, minSaleDate, saleDateError } from "@/lib/saleDate"
import { formatCurrency, findStockGap, defaultGstMode, gstModeParts, saleDiscountPercent, toGstMode, type GstMode, billBreakdown } from "@/lib/sale-calc"
import { ItemsStep } from "./ItemsStep"
import { SaleDiscussionCard } from "./SaleDiscussionCard"
import { localToday } from "./DeliveryDetailsCard"
import { gstinValid, normaliseGstin } from "@/lib/gstin"
import { SaleFamilyReviewSection } from "./SaleFamilyReviewSection"
import { SaleSummaryPanel } from "./SaleSummaryPanel"
import { cartIsEmpty, combinedSubtotal, deliveryCharge, deliveryComplete, deliveryPayload, discussionComplete, needsPaymentFollowup, payableTotal, paymentFollowupError, exchangeBillError, exchangeErrors, exchangePayload, exchangeValue, loggedGoogleReview, productBillSubtotal, reviewComplete, reviewToLog, serialCount, serialsComplete, serialsPayload, lineSerials, type CartProductLine, type CartSpareLine, type SaleCartState } from "./types"
import type { Enums } from "@/types/database"

const STEP_KEYS = ["customer", "items", "gift", "payment", "review"] as const
const DRAFT_KEY = "gv_mart_draft:admin_new_sale"

/** Restorable subset of the wizard's state — see useLocalDraft. Skipped
 * entirely (key is null) for the "convert this quotation" entry point,
 * where resurrecting an unrelated older draft over the fresh quotation
 * prefill would silently discard/overwrite that prefill instead of helping. */
type NewSaleDraftData = {
  step: number
  customerId: string | null
  customerLabel: string
  customerSearch: string
  cart: SaleCartState
  discountEnabled: boolean
  discountInput: string
  discountAmountInput: string
  discountByAmount?: boolean
  giftId: string | null
  paymentMethod: Enums<"payment_method"> | null
  txnId: string
  paymentDescription: string
  redeemPointsInput: string
  amountPaidInput: string
  amountPaidTouched: boolean
  /** payment-followup: optional so older drafts restore (asked again). */
  paymentFollowupDate?: string
  /** sale-date: optional so older drafts restore; "" = today. */
  saleDate?: string
  /** Optional so drafts saved before the GST switch existed still restore. */
  gstModeChoice?: GstMode | null
  /** Drafts saved before no-gst-bill (true = included). */
  gstInclusiveChoice?: boolean | null
  // Optional: drafts saved before 2026-11-26 don't have it (the referrer was silently dropped on restore).
  /** Pre-2026-11-26 drafts only; restored as a technician referrer. */
  referredByTechnicianId?: string
  referrer?: ReferrerValue
}

/**
 * ADM-05 (New Sale) and ADM-06 (Product Sale sub-flow) are one stepper, not
 * two screens: choosing "Product" in the Items step is what surfaces the
 * per-line Warranty/Installation toggles ADM-06 describes — see ItemsStep.
 * The cart itself is a genuine mix of product + spare lines (not an
 * exclusive type choice), which is what makes the "two separate bills"
 * rule in create_sale meaningful.
 */
export function NewSalePage() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const quotationId = searchParams.get("fromQuotation")
  const prefillCustomerId = searchParams.get("customerId")
  // service-to-sale (2026-12-02): "Start sale" on a lead opens New Sale with ?leadId=
  const leadIdParam = searchParams.get("leadId")

  const { data: profile, isLoading: profileLoading } = useProfile()
  const orgId = profile?.org_id

  const [step, setStep] = useState(0)
  // Only ever grows — tracks the furthest step reached so navigating back
  // (which decreases `step`) doesn't make already-completed steps lose their
  // checkmark in the Stepper below. See Stepper's `maxCompletedIndex` doc.
  const [maxStepReached, setMaxStepReached] = useState(0)
  const [customerId, setCustomerId] = useState<string | null>(null)
  const [customerLabel, setCustomerLabel] = useState("")
  const [customerSearch, setCustomerSearch] = useState("")
  const customerResults = useCustomerAutocomplete(orgId, customerSearch)

  const [cart, setCart] = useState<SaleCartState>({ productLines: [], spareLines: [], amc: null })
  // Off by default — discount is an exception the cashier opts into at the
  // last step, not a mandatory question on every sale.
  const [discountEnabled, setDiscountEnabled] = useState(false)
  const [discountInput, setDiscountInput] = useState("0")
  const [discountAmountInput, setDiscountAmountInput] = useState("0")
  // exact-rupee-discount: which box the cashier typed in. Typed in ₹ → create_sale gets the exact % so the
  // bill's discount is exactly that ₹ amount; the other box is just shown derived.
  const [discountByAmount, setDiscountByAmount] = useState(false)
  const [giftId, setGiftId] = useState<string | null>(null)
  // Unchosen until staff pick one (choice-no-preselect).
  const [paymentMethod, setPaymentMethod] = useState<Enums<"payment_method"> | null>(null)
  const [txnId, setTxnId] = useState("")
  const [paymentDescription, setPaymentDescription] = useState("")
  const [paymentError, setPaymentError] = useState<string | null>(null)
  const [redeemPointsInput, setRedeemPointsInput] = useState("0")
  // Amount actually collected — defaults to (and keeps tracking) the live
  // payable total until the cashier types over it, so a normal
  // fully-paid-now sale needs zero extra input; only a genuine partial/due
  // sale requires typing a smaller number.
  const [amountPaidInput, setAmountPaidInput] = useState("")
  const [paymentFollowupDate, setPaymentFollowupDate] = useState("")
  // sale-date: "" = untouched = today at save time (a page left open past midnight must not back-date the sale)
  const [saleDate, setSaleDate] = useState("")
  const today = getIstNow().date
  const isMaster = profile?.role === "master"
  const saleDateErr = saleDateError(saleDate, today, isMaster)
  const [amountPaidTouched, setAmountPaidTouched] = useState(false)
  const [gstModeChoice, setGstModeChoice] = useState<GstMode | null>(null)
  const [referrer, setReferrer] = useState<ReferrerValue>(EMPTY_REFERRER)

  const { data: settings } = useSettings(orgId)
  const { data: technicians } = useTechnicians(orgId)
  const { data: gifts } = giftsHooks.useList(orgId)
  // Stock is informational here, not a hard gate — an out-of-stock gift is
  // still selectable (it just won't physically decrement below 0; see
  // gift_logs_decrement_stock trigger). A gift is a bonus, never a blocker
  // to a paying customer, so this only helps the cashier pick an in-stock
  // gift when more than one qualifies.
  const { data: giftInventory } = useInventoryList(orgId, "gift")
  // Hard pre-flight gate (handleGenerate, below) for product/spare lines --
  // distinguishes "no inventory row exists yet" from "row exists but too
  // little qty", which _sale_create_line_invoice's single UPDATE...WHERE
  // cannot tell apart server-side (both produce the same generic
  // "insufficient stock" exception). Checked here, client-side, read-only,
  // precisely so that money-moving function never has to be touched.
  const { data: productStockForGate } = useInventoryList(orgId, "product")
  const { data: spareStockForGate } = useInventoryList(orgId, "spare")
  const [stockError, setStockError] = useState<string | null>(null)
  const { data: referralBalance } = useCustomerReferralBalance(customerId ?? undefined)
  const createSale = useCreateSale()

  // Referral point redemption (v2.2 §6.8): points are worth an admin-set ₹
  // amount (settings.referral_point_value). The raw input can exceed the
  // balance while typing — redeemPoints (what's actually sent to
  // create_sale) is always clamped to the customer's current balance; the
  // server re-derives and re-validates that same balance independently, so
  // this clamp is a UX nicety, not the real guard.
  const referralPointValue = settings ? Number(settings.referral_point_value) : 50
  const referralBalanceNum = referralBalance ?? 0
  const redeemPointsRaw = Math.max(0, Math.floor(Number(redeemPointsInput) || 0))
  const redeemPoints = Math.min(redeemPointsRaw, referralBalanceNum)
  const redeemAmount = redeemPoints * referralPointValue

  // Convert-a-quotation: prefill the cart once from the quotation's items,
  // and preselect its customer — the sale itself is still built through the
  // normal stepper. quotation-edit-discount (2026-11-27): lines carry the QUOTED
  // price (create_sale bills it too) and the quote's ₹ discount is pre-switched on;
  // gift/payment still aren't carried over.
  const quotationData = useQuotation(orgId, quotationId ?? undefined)
  const { data: allProducts } = productsHooks.useList(orgId)
  const { data: allSpares } = sparesHooks.useList(orgId)
  const quotedPayable = quotationData.data ? billBreakdown(quotationData.data.total, 0, quotationData.data.no_gst || quotationData.data.gst_inclusive === null ? 0 : Number(settings?.gst_rate ?? 0), !!quotationData.data.gst_inclusive).total : 0
  const quotedAdvance = quotationData.data ? printParts([], (quotationData.data.content ?? {}) as QuoteContent, quotedPayable, String).advance?.amount : undefined
  const quotationCustomer = useCustomer(quotationData.data?.customer_id ?? undefined)
  // Launched from Customer Detail's "New Sale" button (?customerId=...) —
  // same preselect-only behavior as the quotation path above, just without
  // a cart to prefill.
  const fromLead = useLead(leadIdParam ?? undefined)
  const leadOpen = !!fromLead.data && fromLead.data.status !== "won" && fromLead.data.status !== "lost"
  const leadTicket = useTicket(fromLead.data?.source_ticket_id ?? undefined)
  const leadTicketCovered = !!leadTicket.data && (!!leadTicket.data.contract_id || !!leadTicket.data.warranty_id || leadTicket.data.type === "amc" || leadTicket.data.type === "warranty")
  const prefillCustomer = useCustomer(prefillCustomerId ?? (leadOpen ? fromLead.data?.customer_id ?? undefined : undefined))
  const leadPrefilledRef = useRef(false)
  // sale-delivery: optional customer GSTIN on the bill; follows the customer's saved one until typed over.
  const selectedCustomer = useCustomer(customerId ?? undefined)
  const [gstNoInput, setGstNoInput] = useState<string | null>(null)
  useEffect(() => setGstNoInput(null), [customerId])
  const customerGstNo = gstNoInput ?? selectedCustomer.data?.gst_no ?? ""
  // getCustomer already drops moved-out members, so these are the ones a review can be credited to.
  const activeMembers = selectedCustomer.data?.customer_members ?? []
  const activeMemberIds = activeMembers.map((m) => m.id)
  const givenReview = loggedGoogleReview(activeMembers)
  const reviewDone = givenReview != null || reviewComplete(cart, activeMemberIds)
  const logReview = useLogMemberGoogleReview(customerId ?? "")
  const { toast } = useToast()
  // A ref, not state: state set inside an effect isn't guaranteed visible to
  // a StrictMode-driven second invocation of the same effect (dev-only
  // double-invoke), which duplicated every prefilled line the first time
  // this used useState — a ref mutates synchronously so the guard holds.
  const prefilledRef = useRef(false)

  useEffect(() => {
    if (prefilledRef.current || !quotationData.data || !allProducts || !allSpares) return
    prefilledRef.current = true
    // Carry the quotation's GST choice into the bill so the customer pays what was quoted.
    if (quotationData.data.no_gst) setGstModeChoice("none")
    else if (quotationData.data.gst_inclusive !== null) setGstModeChoice(toGstMode(quotationData.data.gst_inclusive))
    const productLines: CartProductLine[] = []
    const spareLines: CartSpareLine[] = []
    for (const item of quotationData.data.quotation_items) {
      if (item.item_type === "product") {
        const p = allProducts.find((x) => x.id === item.item_id)
        if (!p) continue
        productLines.push({
          productId: p.id,
          name: productSearchLabel(p),
          category: p.category,
          price: Number(item.price),
          qty: item.qty,
          warranty: false,
          warrantyMonths: p.warranty_months,
          installation: false,
        })
      } else {
        const s = allSpares.find((x) => x.id === item.item_id)
        if (!s) continue
        spareLines.push({ spareId: s.id, name: s.name, price: Number(item.price), qty: item.qty })
      }
    }
    setCart((c) => ({ ...c, productLines: [...c.productLines, ...productLines], spareLines: [...c.spareLines, ...spareLines] }))
    const quotedDiscount = Number(quotationData.data.discount_amount) || 0
    if (quotedDiscount > 0) {
      const quotedSubtotal = [...productLines, ...spareLines].reduce((sum, l) => sum + l.price * l.qty, 0)
      setDiscountEnabled(true)
      setDiscountByAmount(true)
      setDiscountAmountInput(quotedDiscount.toFixed(2))
      setDiscountInput(discountPercentOf(quotedSubtotal, quotedDiscount).toFixed(2))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [quotationData.data, allProducts, allSpares])

  useEffect(() => {
    if (leadPrefilledRef.current || !leadOpen || !fromLead.data?.product_id || !allProducts) return
    const p = allProducts.find((x) => x.id === fromLead.data!.product_id && x.is_active)
    leadPrefilledRef.current = true
    // the conversion said the customer will hand over the old unit -> start the exchange section filled in
    if (leadTicket.data?.old_unit_handover === "yes") {
      setCart((c) => (c.exchange ? c : { ...c, exchange: { enabled: true, description: leadTicket.data?.products?.name ?? "", serial: "", condition: "", value: "" } }))
    }
    if (!p) return
    setCart((c) => ({
      ...c,
      productLines: [
        ...c.productLines,
        {
          productId: p.id,
          name: productSearchLabel(p),
          category: p.category,
          price: Number(p.price),
          qty: Math.max(1, fromLead.data!.qty ?? 1),
          warranty: false,
          warrantyMonths: p.warranty_months,
          installation: false,
        },
      ],
    }))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fromLead.data, allProducts])

  useEffect(() => {
    if (quotationCustomer.data && !customerId) {
      setCustomerId(quotationCustomer.data.id)
      setCustomerLabel(quotationCustomer.data.mobile ? `${quotationCustomer.data.name} — ${quotationCustomer.data.mobile}` : quotationCustomer.data.name)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [quotationCustomer.data])

  useEffect(() => {
    if (prefillCustomer.data && !customerId) {
      setCustomerId(prefillCustomer.data.id)
      setCustomerLabel(prefillCustomer.data.mobile ? `${prefillCustomer.data.name} — ${prefillCustomer.data.mobile}` : prefillCustomer.data.name)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prefillCustomer.data])

  // Local draft persistence — see useLocalDraft's doc comment. Disabled for
  // the fromQuotation and customerId (Customer Detail "New Sale") entry
  // points (see NewSaleDraftData) — same reasoning as fromQuotation:
  // resurrecting an unrelated older draft would silently overwrite the
  // fresh preselected customer.
  const draftKey = quotationId || prefillCustomerId || leadIdParam ? null : DRAFT_KEY
  const draftSnapshot: NewSaleDraftData = {
    step,
    customerId,
    customerLabel,
    customerSearch,
    cart,
    discountEnabled,
    discountInput,
    discountAmountInput,
    discountByAmount,
    giftId,
    paymentMethod,
    txnId,
    paymentDescription,
    redeemPointsInput,
    amountPaidInput,
    amountPaidTouched,
    paymentFollowupDate,
    saleDate,
    gstModeChoice,
    referrer,
  }
  const { restoredDraft, wasRestored, discardDraft, clearDraft } = useLocalDraft<NewSaleDraftData>(draftKey, draftSnapshot)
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
    if (restoredDraft.cart) setCart(restoredDraft.cart)
    if (restoredDraft.discountEnabled != null) setDiscountEnabled(restoredDraft.discountEnabled)
    if (restoredDraft.discountInput != null) setDiscountInput(restoredDraft.discountInput)
    if (restoredDraft.discountAmountInput != null) setDiscountAmountInput(restoredDraft.discountAmountInput)
    if (restoredDraft.discountByAmount != null) setDiscountByAmount(restoredDraft.discountByAmount)
    if (restoredDraft.giftId !== undefined) setGiftId(restoredDraft.giftId)
    if (restoredDraft.paymentMethod) setPaymentMethod(restoredDraft.paymentMethod)
    if (restoredDraft.txnId) setTxnId(restoredDraft.txnId)
    if (restoredDraft.paymentDescription) setPaymentDescription(restoredDraft.paymentDescription)
    if (restoredDraft.redeemPointsInput != null) setRedeemPointsInput(restoredDraft.redeemPointsInput)
    if (restoredDraft.amountPaidInput != null) setAmountPaidInput(restoredDraft.amountPaidInput)
    if (restoredDraft.paymentFollowupDate) setPaymentFollowupDate(restoredDraft.paymentFollowupDate)
    if (restoredDraft.saleDate) setSaleDate(restoredDraft.saleDate)
    if (restoredDraft.amountPaidTouched != null) setAmountPaidTouched(restoredDraft.amountPaidTouched)
    const restoredGst = toGstMode(restoredDraft.gstModeChoice ?? restoredDraft.gstInclusiveChoice)
    if (restoredGst) setGstModeChoice(restoredGst)
    if (restoredDraft.referrer) setReferrer(restoredDraft.referrer)
    else if (restoredDraft.referredByTechnicianId) setReferrer({ ...EMPTY_REFERRER, kind: "technician", userId: restoredDraft.referredByTechnicianId })
  }, [restoredDraft])

  const techMax = settings ? Number(settings.discount_tech_max) : 5
  const adminMax = settings ? Number(settings.discount_admin_max) : 10
  const combined = combinedSubtotal(cart)
  const discountPercent = saleDiscountPercent({
    enabled: discountEnabled,
    byAmount: discountByAmount,
    percentInput: discountInput,
    amountInput: discountAmountInput,
    // sale-delivery: the discount also covers the delivery charge (owner), so a ₹ discount converts over goods + charge
    subtotal: combined + deliveryCharge(cart),
  })
  // Skip/Revoke (20260923) — a new sale never offers an archived gift.
  const eligibleGifts = (gifts ?? []).filter((g) => g.is_active && combined >= Number(g.threshold_amount))
  const selectedGift = (gifts ?? []).find((g) => g.id === giftId) ?? null
  const giftStockById = new Map((giftInventory ?? []).map((r) => [r.item_id, r.stock_qty]))

  const gstRate = settings ? Number(settings.gst_rate) : 0
  // null = follow the org default (Masters -> Settings) until the cashier flips the switch.
  const gstMode = gstModeChoice ?? defaultGstMode(settings?.prices_include_gst)
  const { gstInclusive, noGst, rate: billGstRate } = gstModeParts(gstMode, gstRate)
  const computedPayable = payableTotal(cart, discountPercent, billGstRate, redeemAmount, gstInclusive)
  useEffect(() => {
    if (!amountPaidTouched) setAmountPaidInput(computedPayable.toFixed(2))
  }, [computedPayable, amountPaidTouched])
  const amountPaid = Math.max(0, Number(amountPaidInput) || 0)
  const amountDue = Math.max(0, computedPayable - amountPaid)

  const steps = STEP_KEYS.map((key) => ({ key, label: t(`sales.steps.${key}`) }))

  function canAdvanceFrom(index: number) {
    if (index === 0) return !!customerId && !saleDateErr
    if (index === 1) return !cartIsEmpty(cart) && discussionComplete(cart) && deliveryComplete(cart, localToday()) && Object.keys(exchangeErrors(cart)).length === 0 && serialsComplete(cart)
    return true
  }

  function handlePaymentContinue() {
    const result = paymentDetailsSchema.safeParse({ method: paymentMethod, txnId, description: paymentDescription, amountPaid })
    if (!result.success) {
      const message = result.error.issues[0]?.message ?? "sales.errors.paymentInvalid"
      setPaymentError(message)
      if (message === PAYMENT_METHOD_REQUIRED) focusChoice("sale-payment-method")
      return
    }
    if (isAmountPaidBlocked(amountPaid, computedPayable)) {
      setPaymentError("sales.errors.amountPaidExceedsTotal")
      return
    }
    const followupError = paymentFollowupError(amountDue, paymentFollowupDate, localToday())
    if (followupError) {
      setPaymentError(followupError)
      document.getElementById("sale-payment-followup")?.focus()
      return
    }
    setPaymentError(null)
    setStep(4)
    setMaxStepReached((m) => Math.max(m, 4))
  }

  function stockGapMessage(): string | null {
    const gap =
      findStockGap(cart.productLines.map((l) => ({ itemId: l.productId, name: l.name, qty: l.qty })), productStockForGate) ??
      findStockGap(cart.spareLines.map((l) => ({ itemId: l.spareId, name: l.name, qty: l.qty })), spareStockForGate)
    if (!gap) return null
    return gap.kind === "no_record"
      ? t("sales.errors.noStockRecord", { name: gap.name })
      : t("sales.errors.insufficientStock", { name: gap.name, available: gap.available })
  }

  async function handleGenerate() {
    if (!orgId || !customerId) return
    // Only reachable through the payment step, which already requires a method; a restored draft can't skip it.
    if (!paymentMethod) {
      setStep(3)
      setPaymentError(PAYMENT_METHOD_REQUIRED)
      return
    }
    if (saleDateErr) {
      setStep(0)
      return
    }
    // AMC discussion check (owner 2026-12-01) — a restored draft must not skip it.
    if (!discussionComplete(cart) || !deliveryComplete(cart, localToday()) || !serialsComplete(cart)) {
      setStep(1)
      return
    }
    // payment-followup: a restored draft (or a date that has since passed) goes back to the payment step
    const followupError = paymentFollowupError(amountDue, paymentFollowupDate, localToday())
    if (followupError) {
      setStep(3)
      setPaymentError(followupError)
      return
    }
    if (!gstinValid(customerGstNo)) return // field on this step shows why; the button is disabled too
    if (!reviewDone) return // Google review question sits on this step; the button is disabled too.
    // old-unit exchange: below the product bill and within the cap unless a master bills it (create_sale re-checks)
    if (Object.keys(exchangeErrors(cart)).length > 0) {
      setStep(1)
      return
    }
    const exchangeErr = exchangeBillError(
      exchangeValue(cart),
      billBreakdown(productBillSubtotal(cart), discountPercent, billGstRate, gstInclusive).total,
      Number(settings?.max_exchange_percent ?? 30),
      profile?.role === "master"
    )
    if (exchangeErr) {
      setStockError(t(exchangeErr.key, { cap: formatCurrency(exchangeErr.cap ?? 0), percent: Number(settings?.max_exchange_percent ?? 30) }))
      return
    }
    const gap = stockGapMessage()
    if (gap) {
      setStockError(gap)
      return
    }
    setStockError(null)
    const result = await createSale.mutateAsync({
      orgId,
      customerId,
      cart: {
        spareItems: cart.spareLines.map((l) => ({ itemId: l.spareId, qty: l.qty })),
        productItems: cart.productLines.map((l, i) => ({
          itemId: l.productId,
          qty: l.qty,
          warranty: l.warranty,
          warrantyMonths: l.warrantyMonths,
          installation: l.installation,
          delivery: !!l.delivery,
          serials: serialsPayload(cart, i),
        })),
        amc: cart.amc ? { productId: cart.amc.productId, planId: cart.amc.planId } : null,
        discountPercent,
        giftId,
        paymentMethod,
        ...paymentDetailPayload(paymentMethod, txnId, paymentDescription),
        redeemPoints,
        gstInclusive,
        noGst,
        delivery: deliveryPayload(cart),
        customerGstNo: normaliseGstin(customerGstNo) || null,
        paymentFollowupDate: needsPaymentFollowup(amountDue) ? paymentFollowupDate || null : null,
        // only while the lead is still open and belongs to the customer on this sale (create_sale re-checks both)
        saleDate: saleDate || null,
        leadId: leadOpen && fromLead.data?.customer_id === customerId ? leadIdParam : null,
        exchange: exchangePayload(cart),
      },
      quotationId,
      referredByTechnicianId: referrer.kind === "technician" ? referrer.userId || null : null,
      referrer,
      amountPaid,
    })
    clearDraft()
    const primaryInvoiceId = result.product_invoice_id ?? result.spare_invoice_id ?? result.amc_invoice_id
    // sale-review-member: the sale exists now, so the review can carry its invoice. A failure here must not
    // undo or block the sale — staff are told to log it from Customer Detail instead.
    const review = givenReview == null ? reviewToLog(cart, activeMemberIds) : null
    if (review) {
      try {
        await logReview.mutateAsync({ ...review, invoiceId: primaryInvoiceId ?? null })
      } catch {
        toast.warning(t("sales.discussion.reviewSaveFailed"))
      }
    }
    if (primaryInvoiceId) navigate(`/admin/sales/invoices/${primaryInvoiceId}`)
    else navigate("/admin/sales")
  }

  if (profileLoading || !orgId) return <FullPageLoader label={t("common.loading")} />

  return (
    <div className="mx-auto max-w-5xl space-y-4 pt-2">
      <h1 className="text-2xl font-bold text-text">{t("sales.newSale.title")}</h1>
      {draftKey ? (
        <DraftBanner
          restored={wasRestored}
          autosaveNote={t("sales.newSale.draft.autosaveNote")}
          restoredNote={t("sales.newSale.draft.restoredNote")}
          discardLabel={t("sales.newSale.draft.discard")}
          discardWarning={t("sales.newSale.draft.discardWarning")}
          confirmDiscardLabel={t("sales.newSale.draft.confirmDiscard")}
          cancelLabel={t("common.cancel")}
          onConfirmDiscard={() => {
            discardDraft()
            setStep(0)
            setMaxStepReached(0)
            setCustomerId(null)
            setCustomerLabel("")
            setCustomerSearch("")
            setCart({ productLines: [], spareLines: [], amc: null })
            setDiscountEnabled(false)
            setDiscountInput("0")
            setDiscountAmountInput("0")
            setGiftId(null)
            setPaymentMethod(null)
            setTxnId("")
            setPaymentDescription("")
            setRedeemPointsInput("0")
            setAmountPaidInput("")
            setAmountPaidTouched(false)
            setReferrer(EMPTY_REFERRER)
            setSaleDate("")
          }}
        />
      ) : null}
      <Card className="px-5">
        <Stepper steps={steps} currentIndex={step} maxCompletedIndex={maxStepReached} />
      </Card>

      {/* service-to-sale (2026-12-02): sale started from a lead */}
      {leadIdParam && fromLead.data ? (
        <div role="status" className={`rounded-xl px-3.5 py-2.5 text-sm ${leadOpen ? "bg-info/10 text-info" : "bg-warning/10 text-warning"}`}>
          {!leadOpen
            ? t("serviceToSale.leadClosed", { status: t(`leads.status.${fromLead.data.status}`) })
            : fromLead.data.source_ticket_id
              ? t("serviceToSale.saleForTicket", { ticket: ticketRef(leadTicket.data ?? { id: fromLead.data.source_ticket_id }) })
              : t("serviceToSale.saleForLead", { name: fromLead.data.name })}
          {leadOpen && leadTicketCovered ? <span className="mt-1 block font-medium text-warning">{t("serviceToSale.coveredWarning")}</span> : null}
        </div>
      ) : null}

      <div className="grid gap-4 lg:grid-cols-[1fr_320px]">
        <div className="space-y-4">
          {step === 0 ? (
            <Card className="gap-3 px-5">
              <Label htmlFor="customer-search">{t("sales.customer.searchLabel")}</Label>
              <Autocomplete
                id="customer-search"
                value={customerId ? customerLabel : customerSearch}
                onChange={(v) => {
                  setCustomerSearch(v)
                  setCustomerId(null)
                }}
                suggestions={customerResults.data ?? []}
                loading={customerResults.isFetching}
                icon={<Search className="size-4" />}
                placeholder={t("sales.customer.searchPlaceholder")}
                emptyMessage={t("common.noData")}
                getKey={(c) => c.id}
                getLabel={(c) => (
                  <span>
                    <span className="font-medium">{c.name}</span> <span className="text-text-muted">{c.mobile}</span>
                  </span>
                )}
                onSelect={(c) => {
                  setCustomerId(c.id)
                  setCustomerLabel(c.mobile ? `${c.name} — ${c.mobile}` : c.name)
                }}
              />
              <p className="px-1 text-xs text-text-muted">
                {t("sales.customer.notFound")}{" "}
                <a className="text-accent underline" href="/admin/customers/new" target="_blank" rel="noreferrer">
                  {t("sales.customer.addNew")}
                </a>
              </p>
              <div className="space-y-1.5 border-t border-border pt-3">
                <Label htmlFor="sale-date">{t("sales.saleDate.label")}</Label>
                <Input
                  id="sale-date"
                  type="date"
                  min={minSaleDate(today, isMaster)}
                  max={today}
                  value={saleDate || today}
                  onChange={(e) => setSaleDate(e.target.value === today ? "" : e.target.value)}
                  className="w-48"
                  aria-invalid={saleDateErr ? true : undefined}
                  aria-describedby="sale-date-hint"
                />
                <p id="sale-date-hint" role={saleDateErr ? "alert" : undefined} className={`text-xs ${saleDateErr ? "text-danger" : "text-text-muted"}`}>
                  {t(saleDateErr ?? "sales.saleDate.hint", { days: SALE_DATE_STAFF_DAYS })}
                </p>
              </div>
            </Card>
          ) : null}

          {step === 0 && customerId ? <SaleFamilyReviewSection orgId={orgId} customerId={customerId} /> : null}

          {step === 1 ? <ItemsStep orgId={orgId} customerId={customerId ?? undefined} cart={cart} setCart={setCart} /> : null}

          {step === 2 ? (
            <Card className="gap-3 px-5">
              <p className="text-sm font-semibold text-text">{t("sales.gift.title")}</p>
              {eligibleGifts.length === 0 ? (
                <p className="text-sm text-text-muted">{t("sales.gift.noneEligible")}</p>
              ) : (
                <div className="space-y-2">
                  <button
                    type="button"
                    onClick={() => setGiftId(null)}
                    className={`block w-full rounded-xl border px-3.5 py-2.5 text-left text-sm ${!giftId ? "border-accent bg-accent-soft text-accent" : "border-border text-text"}`}
                  >
                    {t("sales.gift.none")}
                  </button>
                  {eligibleGifts.map((g) => {
                    const stock = giftStockById.get(g.id)
                    const outOfStock = stock !== undefined && stock <= 0
                    return (
                      <button
                        key={g.id}
                        type="button"
                        onClick={() => setGiftId(g.id)}
                        className={`flex w-full items-center justify-between gap-2 rounded-xl border px-3.5 py-2.5 text-left text-sm ${giftId === g.id ? "border-accent bg-accent-soft text-accent" : "border-border text-text"}`}
                      >
                        <span>
                          {g.name} — {t("sales.gift.thresholdNote", { amount: formatCurrency(Number(g.threshold_amount)) })}
                        </span>
                        {outOfStock ? (
                          <span className="shrink-0 rounded-full bg-danger/10 px-2 py-0.5 text-[11px] font-bold text-danger">
                            {t("inventory.status.out")}
                          </span>
                        ) : null}
                      </button>
                    )
                  })}
                </div>
              )}
            </Card>
          ) : null}

          {step === 3 ? (
            <Card className="gap-3 px-5">
              <ChoiceSelect
                id="sale-payment-method"
                label={t("sales.payment.method")}
                value={paymentMethod}
                options={OFFICE_PAYMENT_MODES.map((m) => ({ value: m, label: t(`sales.payment.${m}`) }))}
                onChange={(v) => {
                  setPaymentMethod(v || null)
                  if (paymentError === PAYMENT_METHOD_REQUIRED) setPaymentError(null)
                }}
                error={paymentError === PAYMENT_METHOD_REQUIRED ? t(PAYMENT_METHOD_REQUIRED) : undefined}
                className="sm:max-w-xs"
              />
              <PaymentModeFields
                idPrefix="sale-payment"
                mode={paymentMethod}
                refValue={txnId}
                descValue={paymentDescription}
                onRefChange={setTxnId}
                onDescChange={setPaymentDescription}
              />
              <p className="text-xs text-text-muted">{t("sales.payment.noGatewayNote")}</p>

              {referralBalanceNum > 0 ? (
                <div className="space-y-1.5 border-t border-border pt-3">
                  <Label htmlFor="redeemPoints">{t("sales.redeem.label")}</Label>
                  <p className="text-xs text-text-muted">{t("sales.redeem.balance", { count: referralBalanceNum })}</p>
                  <Input
                    id="redeemPoints"
                    type="number"
                    min={0}
                    max={referralBalanceNum}
                    step="1"
                    value={redeemPointsInput}
                    onChange={(e) => setRedeemPointsInput(e.target.value)}
                    className="w-32"
                  />
                  <p className="text-xs text-text-muted">{t("sales.redeem.hint", { value: formatCurrency(referralPointValue) })}</p>
                  {redeemPointsRaw > referralBalanceNum ? (
                    <p className="text-xs text-danger">{t("sales.redeem.exceedsBalance")}</p>
                  ) : redeemPoints > 0 ? (
                    <p className="text-xs text-success">{t("sales.redeem.discountPreview", { amount: formatCurrency(redeemAmount) })}</p>
                  ) : null}
                </div>
              ) : null}

              <div className="space-y-1.5 border-t border-border pt-3">
                <Label htmlFor="amountPaid">{t("sales.payment.amountCollected")}</Label>
                <Input
                  id="amountPaid"
                  type="number"
                  min={0}
                  step="0.01"
                  value={amountPaidInput}
                  onChange={(e) => {
                    setAmountPaidTouched(true)
                    setAmountPaidInput(e.target.value)
                  }}
                  className="w-40"
                />
                <p className="text-xs text-text-muted">{t("sales.payment.payableNote", { amount: formatCurrency(computedPayable) })}</p>
                {/* Never filled in by itself: an advance that was only agreed must not be recorded as received. */}
                {quotedAdvance ? (
                  <Button type="button" size="xs" variant="outline" onClick={() => { setAmountPaidTouched(true); setAmountPaidInput(String(quotedAdvance)) }}>
                    {t("quotations.builder.advanceAgreed", { amount: formatCurrency(quotedAdvance) })}
                  </Button>
                ) : null}
                {amountDue > 0.01 ? (
                  <p className="rounded-xl bg-warning/10 px-3.5 py-2.5 text-sm text-warning">
                    {amountPaid <= 0
                      ? t("sales.payment.willBeDue")
                      : t("sales.payment.willBePartial", { amount: formatCurrency(amountDue) })}
                  </p>
                ) : null}
              </div>

              {/* payment-followup (2026-12-01, owner): a part-paid bill needs the date the balance will be chased; it
                  becomes a task for whoever makes the bill (and the master). */}
              {needsPaymentFollowup(amountDue) ? (
                <div className="space-y-1.5">
                  <Label htmlFor="sale-payment-followup">{t("sales.payment.followupDate")}</Label>
                  <Input
                    id="sale-payment-followup"
                    type="date"
                    min={localToday()}
                    value={paymentFollowupDate}
                    onChange={(e) => {
                      setPaymentFollowupDate(e.target.value)
                      if (paymentError?.startsWith("sales.payment.followup")) setPaymentError(null)
                    }}
                    className="w-48"
                    aria-invalid={paymentError?.startsWith("sales.payment.followup") ? true : undefined}
                    aria-describedby="sale-payment-followup-hint"
                  />
                  <p id="sale-payment-followup-hint" className="text-xs text-text-muted">{t("sales.payment.followupHint")}</p>
                </div>
              ) : null}

              {paymentError && paymentError !== PAYMENT_METHOD_REQUIRED ? <p className="text-xs text-danger">{t(paymentError)}</p> : null}
            </Card>
          ) : null}

          {step === 4 ? (
            <Card className="gap-3 px-5">
              <p className="text-sm font-semibold text-text">{t("sales.review.title")}</p>
              <p className="text-sm text-text">{t("sales.review.customer", { customer: customerLabel })}</p>
              {saleDate && saleDate !== today ? (
                <p className="rounded-xl bg-warning/10 px-3.5 py-2.5 text-sm text-warning">{t("sales.saleDate.review", { date: formatDate(saleDate) })}</p>
              ) : null}
              <p className="text-sm text-text">{t("sales.review.payment", { method: t(`sales.payment.${paymentMethod}`) })}</p>
              {selectedGift ? <p className="text-sm text-success">{t("sales.summary.giftApplied", { gift: selectedGift.name })}</p> : null}
              {redeemPoints > 0 ? (
                <p className="text-sm text-success">{t("sales.review.redeemPoints", { points: redeemPoints, amount: formatCurrency(redeemAmount) })}</p>
              ) : null}

              {cart.serialsAnswer === "yes" && serialCount(cart).total > 0 ? (
                <div className="space-y-1 border-t border-border pt-3">
                  <p className="text-sm font-medium text-text">
                    {t("sales.serials.reviewCount", { entered: serialCount(cart).entered, total: serialCount(cart).total })}
                  </p>
                  <ul className="space-y-0.5 text-xs text-text-muted">
                    {cart.productLines.map((l, li) =>
                      l.warranty ? (
                        <li key={li}>
                          <span className="font-medium text-text">{l.name}:</span>{" "}
                          {lineSerials(l).map((s) => s.trim() || "—").join(", ")}
                        </li>
                      ) : null
                    )}
                  </ul>
                </div>
              ) : null}

              <div className="space-y-1.5 border-t border-border pt-3">
                <Label htmlFor="sale-customer-gst">{t("sales.review.customerGst")}</Label>
                <Input
                  id="sale-customer-gst"
                  value={customerGstNo}
                  maxLength={20}
                  autoCapitalize="characters"
                  placeholder="33AAAAA0000A1Z5"
                  className="sm:max-w-xs"
                  onChange={(e) => setGstNoInput(e.target.value.toUpperCase())}
                  aria-invalid={!gstinValid(customerGstNo) ? true : undefined}
                  aria-describedby="sale-customer-gst-hint"
                />
                <p id="sale-customer-gst-hint" className={`text-xs ${gstinValid(customerGstNo) ? "text-text-muted" : "text-danger"}`} role={gstinValid(customerGstNo) ? undefined : "alert"}>
                  {t(gstinValid(customerGstNo) ? "sales.review.customerGstHint" : "sales.review.customerGstInvalid")}
                </p>
              </div>

              <div className="space-y-1.5 border-t border-border pt-3">
                <div className="flex items-center justify-between">
                  <Label>{t("sales.discount.label")}</Label>
                  <div className="flex w-fit gap-1 rounded-full bg-surface-alt p-1">
                    {([false, true] as const).map((v) => (
                      <button
                        key={String(v)}
                        type="button"
                        onClick={() => {
                          setDiscountEnabled(v)
                          if (!v) {
                            setDiscountInput("0")
                            setDiscountAmountInput("0")
                            setDiscountByAmount(false)
                          }
                        }}
                        className={`rounded-full px-4 py-1.5 text-sm font-medium transition-colors ${discountEnabled === v ? "bg-ink text-white" : "text-text-muted"}`}
                      >
                        {t(v ? "common.yes" : "common.no")}
                      </button>
                    ))}
                  </div>
                </div>
                {discountEnabled ? (
                  <>
                    <div className="flex flex-wrap items-start gap-3">
                      <div className="space-y-1.5">
                        <Label htmlFor="discount" className="text-xs text-text-muted">
                          {t("sales.discount.percentLabel")}
                        </Label>
                        <Input
                          id="discount"
                          type="number"
                          min={0}
                          max={adminMax}
                          step="0.5"
                          value={discountByAmount ? discountPercent.toFixed(2) : discountInput}
                          onChange={(e) => {
                            const raw = e.target.value
                            setDiscountByAmount(false)
                            setDiscountInput(raw)
                            const pct = Math.max(0, Number(raw) || 0)
                            setDiscountAmountInput(((pct / 100) * combined).toFixed(2))
                          }}
                          className="w-32"
                        />
                      </div>
                      <div className="space-y-1.5">
                        <Label htmlFor="discountAmount" className="text-xs text-text-muted">
                          {t("sales.discount.amountLabel")}
                        </Label>
                        <Input
                          id="discountAmount"
                          type="number"
                          min={0}
                          step="0.01"
                          value={discountByAmount ? discountAmountInput : ((discountPercent / 100) * combined).toFixed(2)}
                          onChange={(e) => {
                            const raw = e.target.value
                            setDiscountByAmount(true)
                            setDiscountAmountInput(raw)
                            const amt = Math.max(0, Number(raw) || 0)
                            const pct = combined > 0 ? (amt / combined) * 100 : 0
                            setDiscountInput(pct.toFixed(2))
                          }}
                          className="w-32"
                        />
                      </div>
                    </div>
                    <p className="text-xs text-text-muted">{t("sales.discount.freeUpTo", { max: techMax })}</p>
                    <p className="text-xs text-warning">{t("sales.discount.approvalBand", { min: techMax, max: adminMax })}</p>
                    <p className="text-xs text-danger">{t("sales.discount.blockedAbove", { max: adminMax })}</p>
                    {isDiscountBlocked(discountPercent, adminMax) ? (
                      <p className="rounded-xl bg-danger/10 px-3.5 py-2.5 text-sm text-danger">{t("sales.discount.blockedMessage", { max: adminMax })}</p>
                    ) : discountNeedsApproval(discountPercent, techMax, adminMax) ? (
                      <p className="rounded-xl bg-warning/10 px-3.5 py-2.5 text-sm text-warning">{t("sales.discount.needsApprovalMessage")}</p>
                    ) : null}
                  </>
                ) : (
                  <p className="text-sm text-text">{t("sales.review.discount", { percent: 0 })}</p>
                )}
              </div>

              <div className="space-y-1.5 border-t border-border pt-3">
                <ReferrerField
                  idPrefix="new-sale-referrer"
                  orgId={orgId}
                  value={referrer}
                  onChange={setReferrer}
                  technicians={technicians ?? []}
                  excludeCustomerId={customerId || null}
                  allowQuickAdd={true}
                />
              </div>

              {stockError ? (
                <p className="rounded-xl bg-danger/10 px-3.5 py-2.5 text-sm text-danger">{stockError}</p>
              ) : createSale.isError ? (
                <p className="rounded-xl bg-danger/10 px-3.5 py-2.5 text-sm text-danger">{(createSale.error as Error).message}</p>
              ) : null}
            </Card>
          ) : null}

          {step === 4 ? (
            givenReview != null ? (
              <Card size="sm" className="gap-1 px-4">
                <p className="px-1 text-sm font-semibold text-text">{t("sales.discussion.reviewTitle")}</p>
                <p className="px-1 text-sm text-success">{t("sales.discussion.reviewAlreadyGiven", { name: givenReview.name, stars: givenReview.stars })}</p>
              </Card>
            ) : (
              <SaleDiscussionCard cart={cart} setCart={setCart} keys={["review"]} title="sales.discussion.reviewTitle" members={activeMembers} />
            )
          ) : null}
        </div>

        <SaleSummaryPanel
          orgId={orgId}
          cart={cart}
          discountPercent={discountPercent}
          giftName={selectedGift?.name}
          redeemAmount={redeemAmount}
          gstMode={gstMode}
          onGstModeChange={setGstModeChoice}
        />
      </div>

      <div className="flex justify-between">
        <Button type="button" variant="outline" onClick={() => (step === 0 ? navigate(-1) : setStep(step - 1))}>
          {step === 0 ? t("common.cancel") : t("sales.newSale.back")}
        </Button>
        {step < 3 ? (
          <Button
            type="button"
            disabled={!canAdvanceFrom(step)}
            onClick={() => {
              const next = step + 1
              setStep(next)
              setMaxStepReached((m) => Math.max(m, next))
            }}
          >
            {t("sales.newSale.next")}
          </Button>
        ) : step === 3 ? (
          <Button type="button" onClick={handlePaymentContinue}>
            {t("sales.newSale.next")}
          </Button>
        ) : (
          <Button type="button" onClick={handleGenerate} disabled={createSale.isPending || isDiscountBlocked(discountPercent, adminMax) || !reviewDone || !gstinValid(customerGstNo)}>
            {createSale.isPending ? <Loader2 className="size-4 animate-spin" /> : t("sales.newSale.generate")}
          </Button>
        )}
      </div>
    </div>
  )
}
