import type { z } from "zod"

/**
 * payment-modes (2026-12-02, owner): office screens take Cash / Transfer / Card / Cheque; the technician on-site screens
 * also keep UPI (QR). Card and cheque reuse the two columns transfer already had (DB 20270127100100 checks the same):
 *   transfer: txn_id = transaction ID,      payment_description = description
 *   card:     txn_id = machine reference no, payment_description = last 4 digits of the card
 *   cheque:   txn_id = cheque number,        payment_description = bank name
 */
export const OFFICE_PAYMENT_MODES = ["cash", "transfer", "card", "cheque"] as const
export type OfficePaymentMode = (typeof OFFICE_PAYMENT_MODES)[number]
export type PaymentMode = OfficePaymentMode | "upi"

/** Technician on-site: UPI (QR) only when online payments are switched on. */
export function technicianPaymentModes(upiEnabled: boolean): readonly PaymentMode[] {
  return upiEnabled ? ["cash", "transfer", "upi", "card", "cheque"] : OFFICE_PAYMENT_MODES
}

export function modeNeedsDetails(mode: string | null | undefined): mode is "transfer" | "card" | "cheque" {
  return mode === "transfer" || mode === "card" || mode === "cheque"
}

/** i18n label keys for the two detail fields of a mode. */
export function detailLabels(mode: "transfer" | "card" | "cheque"): { ref: string; desc: string } {
  if (mode === "card") return { ref: "payment.cardRef", desc: "payment.cardLast4" }
  if (mode === "cheque") return { ref: "payment.chequeNo", desc: "payment.chequeBank" }
  return { ref: "sales.payment.txnId", desc: "sales.payment.description" }
}

/** i18n error keys per field; empty when the details are fine. `ns` keeps the existing transfer messages per app. */
export function paymentDetailErrors(mode: string | null | undefined, ref: string | null | undefined, desc: string | null | undefined, ns: "sales" | "technician" = "sales"): { ref?: string; desc?: string } {
  const r = (ref ?? "").trim()
  const d = (desc ?? "").trim()
  if (mode === "transfer") return { ...(r ? {} : { ref: `${ns}.errors.txnIdRequired` }), ...(d ? {} : { desc: `${ns}.errors.paymentDescriptionRequired` }) }
  if (mode === "card") return { ...(r ? {} : { ref: "payment.errors.cardRefRequired" }), ...(/^[0-9]{4}$/.test(d) ? {} : { desc: "payment.errors.cardLast4" }) }
  if (mode === "cheque") return { ...(r ? {} : { ref: "payment.errors.chequeNoRequired" }), ...(d ? {} : { desc: "payment.errors.chequeBankRequired" }) }
  return {}
}

/** For a zod superRefine: adds the same errors at the form's field paths. */
export function addPaymentDetailIssues(
  ctx: z.RefinementCtx,
  mode: string | null | undefined,
  ref: string | null | undefined,
  desc: string | null | undefined,
  paths: { ref: string; desc: string },
  ns: "sales" | "technician" = "sales"
) {
  const e = paymentDetailErrors(mode, ref, desc, ns)
  if (e.ref) ctx.addIssue({ code: "custom", message: e.ref, path: [paths.ref] })
  if (e.desc) ctx.addIssue({ code: "custom", message: e.desc, path: [paths.desc] })
}

/** What to send: the two fields trimmed for modes that use them, null otherwise (cash/UPI never send stale text). */
export function paymentDetailPayload(mode: string | null | undefined, ref: string | null | undefined, desc: string | null | undefined) {
  if (!modeNeedsDetails(mode)) return { txnId: null, paymentDescription: null }
  return { txnId: (ref ?? "").trim() || null, paymentDescription: (desc ?? "").trim() || null }
}

/** Invoice line: "Card ••••1234 · ref R9", "Cheque #000123 · SBI", "Transfer · TXN-1". */
export function paymentSummaryParts(mode: string | null | undefined, ref: string | null | undefined, desc: string | null | undefined): string[] {
  const r = (ref ?? "").trim()
  const d = (desc ?? "").trim()
  if (mode === "card") return [d ? `••••${d}` : "", r ? `ref ${r}` : ""].filter(Boolean)
  if (mode === "cheque") return [r ? `#${r}` : "", d].filter(Boolean)
  if (mode === "transfer") return [r, d].filter(Boolean)
  return []
}

/** Bounced cheque form (same rules as mark_cheque_bounced): reason + a follow-up date today or later. `today` = yyyy-mm-dd. */
export function bounceFormError(reason: string, followupDate: string, today: string): string | null {
  if (!reason.trim()) return "payment.errors.bounceReasonRequired"
  if (!/^\d{4}-\d{2}-\d{2}$/.test(followupDate)) return "payment.errors.bounceFollowupRequired"
  if (followupDate < today) return "payment.errors.bounceFollowupPast"
  return null
}
