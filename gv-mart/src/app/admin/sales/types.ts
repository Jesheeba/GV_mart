import { billBreakdown } from "@/lib/sale-calc"
import type { Enums } from "@/types/database"

export type CartProductLine = {
  productId: string
  name: string
  brandName: string
  modelName: string
  category: Enums<"brand_category">
  price: number
  qty: number
  warranty: boolean
  warrantyMonths: number
  installation: boolean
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
 * Owner 2026-12-01: before billing, staff confirm they discussed warranty and
 * AMC with the customer; "No" needs a reason. Screen check only — not saved
 * (owner chose this, knowing the reason is lost after billing).
 */
export type SaleDiscussion = {
  warranty: DiscussedAnswer | ""
  warrantyReason: string
  amc: DiscussedAnswer | ""
  amcReason: string
  /** Owner 2026-12-01: "Google review taken?" on the Review step, every sale. */
  review: DiscussedAnswer | ""
  reviewReason: string
}
export type DiscussionKey = "warranty" | "amc" | "review"

export const EMPTY_DISCUSSION: SaleDiscussion = { warranty: "", warrantyReason: "", amc: "", amcReason: "", review: "", reviewReason: "" }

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
}

/** Warranty is asked once per sale whenever it has a product. */
export function needsWarrantyQuestion(cart: SaleCartState): boolean {
  return cart.productLines.length > 0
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
  return key === "warranty" ? needsWarrantyQuestion(cart) : key === "amc" ? needsAmcQuestion(cart) : true
}

/** Which questions still block: unanswered, or "No" without a reason. */
export function discussionGaps(cart: SaleCartState): Record<DiscussionKey, boolean> {
  const d = readDiscussion(cart)
  return {
    warranty: needsWarrantyQuestion(cart) && !answered(d.warranty, d.warrantyReason),
    amc: needsAmcQuestion(cart) && !answered(d.amc, d.amcReason),
    review: !answered(d.review, d.reviewReason),
  }
}

/** Items step: warranty + AMC. */
export function discussionComplete(cart: SaleCartState): boolean {
  const gaps = discussionGaps(cart)
  return !gaps.warranty && !gaps.amc
}

/** Review step: Google review answered, every sale. */
export function reviewComplete(cart: SaleCartState): boolean {
  return !discussionGaps(cart).review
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
export function amcSubtotal(cart: SaleCartState) {
  return cart.amc ? cart.amc.price : 0
}
export function combinedSubtotal(cart: SaleCartState) {
  return productSubtotal(cart) + spareSubtotal(cart) + amcSubtotal(cart)
}

/** Same per-invoice-type breakdown SaleSummaryPanel shows as "Amount payable" — shared so the payment step's amount-collected default can never drift from what the summary panel displays. Client-side preview only, create_sale recomputes authoritatively. */
export function payableTotal(cart: SaleCartState, discountPercent: number, gstRatePercent: number, redeemAmount: number, gstInclusive = false) {
  const spareTotal = spareSubtotal(cart) > 0 ? billBreakdown(spareSubtotal(cart), discountPercent, gstRatePercent, gstInclusive).total : 0
  const productTotal = productSubtotal(cart) > 0 ? billBreakdown(productSubtotal(cart), discountPercent, gstRatePercent, gstInclusive).total : 0
  const amcTotal = amcSubtotal(cart) > 0 ? billBreakdown(amcSubtotal(cart), discountPercent, gstRatePercent, gstInclusive).total : 0
  const grandTotal = spareTotal + productTotal + amcTotal
  return Math.max(0, grandTotal - Math.min(redeemAmount, grandTotal))
}
