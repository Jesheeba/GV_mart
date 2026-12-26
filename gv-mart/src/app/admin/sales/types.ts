import { billBreakdown } from "@/lib/sale-calc"
import { planTotalOf } from "@/lib/amc-window"
import type { Enums } from "@/types/database"

export type CartProductLine = {
  productId: string
  /** the one full product name (product-one-name) */
  name: string
  category: Enums<"brand_category">
  price: number
  qty: number
  warranty: boolean
  warrantyMonths: number
  installation: boolean
  /** sale-delivery (2026-12-01): technician picks it up at the office and delivers it. Optional = old drafts/quotation carts. */
  delivery?: boolean
  /** serial numbers (2026-12-07): one box per unit, as typed/scanned; only the first `qty` are used. */
  serials?: string[]
}

export type CartSpareLine = {
  spareId: string
  name: string
  price: number
  qty: number
}

export type CartAmc = {
  productId: string
  productName: string
  planId: string
  planName: string
  price: number
}

export type DiscussedAnswer = "yes" | "no"

/**
 * Owner 2026-12-01: before billing, staff confirm they discussed AMC with the
 * customer (warranty question removed by owner 2026-12-02); "No" needs a reason. Screen check only — not saved
 * (owner chose this, knowing the reason is lost after billing).
 */
export type SaleDiscussion = {
  amc: DiscussedAnswer | ""
  amcReason: string
  /** Owner 2026-12-01: "Google review taken?" on the Review step, every sale. */
  review: DiscussedAnswer | ""
  reviewReason: string
  /** sale-review-member (owner 2026-12-04): "Yes" names the family member and their stars; saved after Generate. */
  reviewMemberId: string
  /** 0 = not picked. */
  reviewStars: number
}
export type DiscussionKey = "amc" | "review"

export const EMPTY_DISCUSSION: SaleDiscussion = { amc: "", amcReason: "", review: "", reviewReason: "", reviewMemberId: "", reviewStars: 0 }

/** Missing fields (drafts saved before a question existed) read as unanswered. */
export function readDiscussion(cart: SaleCartState): SaleDiscussion {
  return { ...EMPTY_DISCUSSION, ...cart.discussion }
}

export type SaleCartState = {
  productLines: CartProductLine[]
  spareLines: CartSpareLine[]
  amc: CartAmc | null
  /** Optional so older drafts and quotation-built carts still type-check; missing = not answered. */
  discussion?: SaleDiscussion
  /** sale-delivery: one delivery block per sale, used when any product line has `delivery`. */
  delivery?: SaleDelivery
  /** old-unit exchange (2026-12-04): the customer's old unit taken as part payment. */
  exchange?: SaleExchange
  /** serial numbers (2026-12-07): "Add serial numbers?" — asked when a product line has Warranty. Missing = not answered. */
  serialsAnswer?: DiscussedAnswer | ""
}

export type ExchangeCondition = "working" | "not_working" | "parts_only"
export const EXCHANGE_CONDITIONS: readonly ExchangeCondition[] = ["working", "not_working", "parts_only"]
export type SaleExchange = { enabled: boolean; description: string; serial: string; condition: ExchangeCondition | ""; value: string }
export const EMPTY_EXCHANGE: SaleExchange = { enabled: false, description: "", serial: "", condition: "", value: "" }

/** ₹ taken off the product bill after GST; 0 when off, no product, or not a positive number. */
export function exchangeValue(cart: SaleCartState): number {
  const e = cart.exchange
  if (!e?.enabled || cart.productLines.length === 0) return 0
  const n = Number(e.value)
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : 0
}

/** Item-step checks (same as create_sale): i18n key per field, empty when fine or off. */
export function exchangeErrors(cart: SaleCartState): Partial<Record<"description" | "serial" | "condition" | "value", string>> {
  const e = cart.exchange
  if (!e?.enabled || cart.productLines.length === 0) return {}
  const out: Partial<Record<"description" | "serial" | "condition" | "value", string>> = {}
  const d = e.description.trim()
  if (!d || d.length > 200) out.description = "exchange.errors.descriptionRequired"
  if (e.serial.trim().length > 60) out.serial = "exchange.errors.serialTooLong"
  if (!e.condition) out.condition = "exchange.errors.conditionRequired"
  if (!(Number(e.value) > 0)) out.value = "exchange.errors.valueRequired"
  return out
}

/** Bill-level checks at Generate: below the product bill, and within the cap unless a master bills it. */
export function exchangeBillError(value: number, productBillTotal: number, capPercent: number, isMaster: boolean): { key: string; cap?: number } | null {
  if (value <= 0) return null
  if (value >= productBillTotal) return { key: "exchange.errors.notBelowBill" }
  const cap = Math.round(productBillTotal * capPercent) / 100
  if (!isMaster && value > cap) return { key: "exchange.errors.aboveCap", cap }
  return null
}

export function exchangePayload(cart: SaleCartState) {
  const v = exchangeValue(cart)
  if (!v || !cart.exchange) return null
  const e = cart.exchange
  return { description: e.description.trim(), serial: e.serial.trim() || null, condition: e.condition, value: v }
}

/** Form values as typed (strings), validated by deliveryErrors and re-checked by create_sale. */
export type SaleDelivery = {
  /** yyyy-mm-dd */
  date: string
  addressId: string
  /** ₹, blank = 0 */
  charge: string
  description: string
}

export const EMPTY_DELIVERY: SaleDelivery = { date: "", addressId: "", charge: "0", description: "" }
export const DELIVERY_MAX_CHARGE = 100000
export const DELIVERY_MAX_DESCRIPTION = 500

export function hasDeliveryLines(cart: SaleCartState): boolean {
  return cart.productLines.some((l) => l.delivery)
}

/** ₹ added to the product bill (discount + GST apply to it — owner 2026-12-01). 0 without delivery lines or for bad input. */
export function deliveryCharge(cart: SaleCartState): number {
  if (!hasDeliveryLines(cart)) return 0
  const n = Number((cart.delivery?.charge ?? "").trim() || 0)
  return Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : 0
}

export type DeliveryField = "date" | "addressId" | "charge" | "description"

/** i18n error key per invalid field; empty when there are no delivery lines. `today` = yyyy-mm-dd (local). */
export function deliveryErrors(cart: SaleCartState, today: string): Partial<Record<DeliveryField, string>> {
  if (!hasDeliveryLines(cart)) return {}
  const d = { ...EMPTY_DELIVERY, ...cart.delivery }
  const errors: Partial<Record<DeliveryField, string>> = {}
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d.date)) errors.date = "sales.delivery.errors.dateRequired"
  else if (d.date < today) errors.date = "sales.delivery.errors.datePast"
  if (!d.addressId) errors.addressId = "sales.delivery.errors.addressRequired"
  const charge = d.charge.trim() === "" ? 0 : Number(d.charge)
  if (!Number.isFinite(charge) || charge < 0 || charge > DELIVERY_MAX_CHARGE) errors.charge = "sales.delivery.errors.chargeInvalid"
  if (d.description.trim().length > DELIVERY_MAX_DESCRIPTION) errors.description = "sales.delivery.errors.descriptionTooLong"
  return errors
}

export function deliveryComplete(cart: SaleCartState, today: string): boolean {
  return Object.keys(deliveryErrors(cart, today)).length === 0
}

/**
 * The create_sale `delivery` block, or null when nothing is delivered.
 * Owner 2026-12-02: no delivery time on the form. create_sale still needs one, so 09:00 IST is sent (same default as
 * date-only AMC visits); for a delivery today create_sale moves a past time up to "now".
 */
export const DELIVERY_DEFAULT_TIME = "09:00"

export function deliveryPayload(cart: SaleCartState) {
  if (!hasDeliveryLines(cart) || !cart.delivery) return null
  const d = cart.delivery
  return { date: d.date, time: DELIVERY_DEFAULT_TIME, address_id: d.addressId, charge: deliveryCharge(cart), description: d.description.trim() || null }
}


/** AMC is asked for an RO sale with no AMC plan added — adding a plan counts as Yes (owner). */
export function needsAmcQuestion(cart: SaleCartState): boolean {
  return cart.productLines.some((l) => l.category === "ro") && !cart.amc
}

const MIN_REASON = 3

function answered(answer: DiscussedAnswer | "", reason: string): boolean {
  return answer === "yes" || (answer === "no" && reason.trim().length >= MIN_REASON)
}

export function needsQuestion(cart: SaleCartState, key: DiscussionKey): boolean {
  return key === "amc" ? needsAmcQuestion(cart) : true
}

/** Google review "Yes" also needs a family member who is still on this customer and 1–5 stars. */
export function reviewYesGaps(d: SaleDiscussion, activeMemberIds: readonly string[]) {
  return {
    member: !activeMemberIds.includes(d.reviewMemberId),
    stars: !(Number.isInteger(d.reviewStars) && d.reviewStars >= 1 && d.reviewStars <= 5),
  }
}

/** Which questions still block: unanswered, "No" without a reason, or review "Yes" without member + stars.
 * `activeMemberIds`: the sale customer's active family members (a switched customer or moved-out member never matches). */
export function discussionGaps(cart: SaleCartState, activeMemberIds: readonly string[] = []): Record<DiscussionKey, boolean> {
  const d = readDiscussion(cart)
  const yes = reviewYesGaps(d, activeMemberIds)
  return {
    amc: needsAmcQuestion(cart) && !answered(d.amc, d.amcReason),
    review: d.review === "yes" ? yes.member || yes.stars : !answered(d.review, d.reviewReason),
  }
}

/** Items step: AMC. */
export function discussionComplete(cart: SaleCartState): boolean {
  return !discussionGaps(cart).amc
}

/** Review step: Google review answered, every sale. */
export function reviewComplete(cart: SaleCartState, activeMemberIds: readonly string[] = []): boolean {
  return !discussionGaps(cart, activeMemberIds).review
}

/** The review to save after Generate, or null when the answer wasn't a complete "Yes". */
export function reviewToLog(cart: SaleCartState, activeMemberIds: readonly string[]): { memberId: string; stars: number } | null {
  const d = readDiscussion(cart)
  const gaps = reviewYesGaps(d, activeMemberIds)
  return d.review === "yes" && !gaps.member && !gaps.stars ? { memberId: d.reviewMemberId, stars: d.reviewStars } : null
}

export function cartIsEmpty(cart: SaleCartState) {
  return cart.productLines.length === 0 && cart.spareLines.length === 0 && !cart.amc
}

export function productSubtotal(cart: SaleCartState) {
  return cart.productLines.reduce((sum, l) => sum + l.qty * l.price, 0)
}
export function spareSubtotal(cart: SaleCartState) {
  return cart.spareLines.reduce((sum, l) => sum + l.qty * l.price, 0)
}
/** AMC add-on cart line. Price = per-year rate × years (planTotalOf) — the same rule create_sale bills by,
 * so the screen total matches the invoice. Was plan.price, which showed ₹999 for a ₹999/yr × 4y plan (2026-12-04). */
export function cartAmcFromPlan(
  line: { productId: string; name: string },
  plan: { id: string; name: string; years: number; price: number | string; price_per_year?: number | string | null },
): CartAmc {
  const perYear = plan.price_per_year == null ? null : Number(plan.price_per_year)
  return {
    productId: line.productId,
    productName: line.name,
    planId: plan.id,
    planName: `${plan.name} (${plan.years}y)`,
    price: planTotalOf({ price: Number(plan.price), years: plan.years, price_per_year: perYear }),
  }
}
export function amcSubtotal(cart: SaleCartState) {
  return cart.amc ? cart.amc.price : 0
}
/** Goods only — gift thresholds never count the delivery charge (same as create_sale). */
export function combinedSubtotal(cart: SaleCartState) {
  return productSubtotal(cart) + spareSubtotal(cart) + amcSubtotal(cart)
}
/** Product bill base = goods + delivery charge (discount and GST apply to both). */
export function productBillSubtotal(cart: SaleCartState) {
  return productSubtotal(cart) + deliveryCharge(cart)
}

/** Same per-invoice-type breakdown SaleSummaryPanel shows as "Amount payable" — shared so the payment step's amount-collected default can never drift from what the summary panel displays. Client-side preview only, create_sale recomputes authoritatively. */
export function payableTotal(cart: SaleCartState, discountPercent: number, gstRatePercent: number, redeemAmount: number, gstInclusive = false) {
  const spareTotal = spareSubtotal(cart) > 0 ? billBreakdown(spareSubtotal(cart), discountPercent, gstRatePercent, gstInclusive).total : 0
  const productTotal = productSubtotal(cart) > 0 ? billBreakdown(productBillSubtotal(cart), discountPercent, gstRatePercent, gstInclusive).total : 0
  const amcTotal = amcSubtotal(cart) > 0 ? billBreakdown(amcSubtotal(cart), discountPercent, gstRatePercent, gstInclusive).total : 0
  // old-unit exchange: taken off the product bill after tax (create_sale does the same)
  const grandTotal = spareTotal + productTotal + amcTotal - Math.min(exchangeValue(cart), productTotal)
  return Math.max(0, grandTotal - Math.min(redeemAmount, grandTotal))
}

/** payment-followup (2026-12-01): more than ₹1 left unpaid = part-paid (paise rounding never counts, same as create_sale). */
export const FOLLOWUP_MIN_BALANCE = 1
export function needsPaymentFollowup(amountDue: number): boolean {
  return amountDue > FOLLOWUP_MIN_BALANCE
}
/** i18n error key for the follow-up date, or null when fine / not needed. `today` = yyyy-mm-dd (local). */
export function paymentFollowupError(amountDue: number, date: string, today: string): string | null {
  if (!needsPaymentFollowup(amountDue)) return null
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return "sales.payment.followupRequired"
  if (date < today) return "sales.payment.followupPast"
  return null
}

/**
 * Owner 2026-12-02: an out-of-stock item can't be picked on a sale, and a quantity can't exceed what's in stock
 * (counting what this cart already holds). Returns an i18n key + count, or null when it can be added.
 * No inventory record counts as 0 in stock (create_sale refuses it too).
 */
export function stockAddError(available: number | undefined, alreadyInCart: number, qty: number): { key: string; count: number } | null {
  const stock = Math.max(0, available ?? 0)
  if (stock <= 0) return { key: "sales.items.outOfStock", count: 0 }
  const left = Math.max(0, stock - alreadyInCart)
  if (qty > left) return { key: "sales.items.notEnoughStock", count: left }
  return null
}

/** A cart line's quantity edit: whole number ≥ 1, never above stock left after the cart's other lines of that item. */
export function capQty(requested: number, available: number | undefined, otherLinesQty: number): number {
  const want = Math.max(1, Math.floor(Number.isFinite(requested) ? requested : 1) || 1)
  const left = Math.max(1, Math.max(0, available ?? 0) - otherLinesQty)
  return Math.min(want, left)
}

/** Owner 2026-12-02: a Google review already logged for anyone in the family (still living there) answers the
 * Review-step question — it isn't asked again. Returns who gave the best logged stars, or null when none. */
export function loggedGoogleReview(
  members: readonly { name: string; google_review_stars: number | null; moved_out_at: string | null }[] | undefined,
): { name: string; stars: number } | null {
  let best: { name: string; stars: number } | null = null
  for (const m of members ?? []) {
    if (m.moved_out_at == null && m.google_review_stars != null && (!best || m.google_review_stars > best.stars)) best = { name: m.name, stars: m.google_review_stars }
  }
  return best
}

// ── serial numbers (2026-12-07, owner) — build-docs/features/serial-at-sale.md ──

export const SERIAL_MAX = 64
/** Same rule as _normalize_serial in the DB: scanners add spaces/tabs/CR/LF at the ends. */
export const cleanSerial = (s: string) => s.replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, "")
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/

export function needsSerialQuestion(cart: SaleCartState): boolean {
  return cart.productLines.some((l) => l.warranty)
}

/** One entry per unit (blank = not entered); empty when the line has no warranty. */
export function lineSerials(line: CartProductLine): string[] {
  if (!line.warranty) return []
  return Array.from({ length: line.qty }, (_, i) => line.serials?.[i] ?? "")
}

/** Serials that will be sent: only when the answer is Yes. */
const sentSerials = (cart: SaleCartState) => (cart.serialsAnswer === "yes" ? cart.productLines.map(lineSerials) : cart.productLines.map(() => []))

export type SerialProblem = { kind: "tooLong" | "invalid" | "duplicate"; serial: string }

/** First problem per box, keyed "line:unit"; duplicates compared case-insensitively (the DB re-checks). */
export function serialProblems(cart: SaleCartState): Record<string, SerialProblem> {
  const out: Record<string, SerialProblem> = {}
  const seen = new Map<string, string>()
  sentSerials(cart).forEach((serials, li) =>
    serials.forEach((raw, ui) => {
      const v = cleanSerial(raw)
      if (!v) return
      const key = `${li}:${ui}`
      if (v.length > SERIAL_MAX) out[key] = { kind: "tooLong", serial: v }
      else if (CONTROL.test(v)) out[key] = { kind: "invalid", serial: v }
      else if (seen.has(v.toUpperCase())) out[key] = { kind: "duplicate", serial: v }
      else seen.set(v.toUpperCase(), key)
    })
  )
  return out
}

/** Items step can move on: question answered (when asked) and no bad serial. Blank boxes are fine (add later). */
export function serialsComplete(cart: SaleCartState): boolean {
  if (!needsSerialQuestion(cart)) return true
  if (!cart.serialsAnswer) return false
  return Object.keys(serialProblems(cart)).length === 0
}

/** product_items[i].serials for create_sale: cleaned, blank = "" (DB stores null); null when nothing to send. */
export function serialsPayload(cart: SaleCartState, lineIndex: number): string[] | null {
  const serials = sentSerials(cart)[lineIndex] ?? []
  const cleaned = serials.map(cleanSerial)
  return cleaned.some(Boolean) ? cleaned : null
}

/** Review step: "2 of 3 serials entered". */
export function serialCount(cart: SaleCartState): { entered: number; total: number } {
  const all = sentSerials(cart).flat()
  return { entered: all.filter((s) => cleanSerial(s)).length, total: cart.productLines.reduce((n, l) => n + (l.warranty ? l.qty : 0), 0) }
}
