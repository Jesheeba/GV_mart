import { z } from "zod"
import { OFFICE_PAYMENT_MODES, addPaymentDetailIssues } from "@/lib/paymentModes"

/**
 * The New Sale wizard (ADM-05/06) is a cart builder, not a fixed-shape
 * form — react-hook-form's field-array model doesn't fit a dynamic
 * add/remove/edit cart well, so cart state lives in plain React state
 * (see NewSalePage) and these schemas validate the payment step and the
 * final submit payload only, matching the pattern of validating at the
 * server-action boundary (lib/validation/customer.ts's comment on why
 * messages are i18n keys applies here too).
 */
/** i18n key for "no payment method picked" — pages compare against it to show the error under the method buttons. */
export const PAYMENT_METHOD_REQUIRED = "sales.errors.paymentMethodRequired"

export const paymentDetailsSchema = z
  .object({
    // No default (choice-no-preselect): staff must pick how the money came in.
    // payment-modes (2026-12-02): office = cash / transfer / card / cheque
    method: z.enum(OFFICE_PAYMENT_MODES, { message: PAYMENT_METHOD_REQUIRED }),
    txnId: z
      .string()
      .trim()
      .max(120)
      .optional()
      .or(z.literal("")),
    description: z
      .string()
      .trim()
      .max(200)
      .optional()
      .or(z.literal("")),
    amountPaid: z.number().min(0, "sales.errors.amountPaidInvalid"),
  })
  .superRefine((v, ctx) => addPaymentDetailIssues(ctx, v.method, v.txnId, v.description, { ref: "txnId", desc: "description" }))
export type PaymentDetailsInput = z.infer<typeof paymentDetailsSchema>

/** amount actually collected can never exceed what the sale comes to — total isn't known to the zod schema itself (same reason isDiscountBlocked below is a plain function, not baked into a schema), so this is checked separately in the component. */
export function isAmountPaidBlocked(amountPaid: number, payableTotal: number) {
  return amountPaid < 0 || amountPaid > payableTotal + 0.01
}

/** Mirrors the DB bound in `create_sale` (settings.discount_admin_max) — checked client-side for instant feedback, re-checked server-side as the source of truth. */
export function isDiscountBlocked(percent: number, adminMax: number) {
  return percent < 0 || percent > adminMax
}
/** 5–10% band (v2.2 §6.1): allowed, but flags an approvals row for a master to review. */
export function discountNeedsApproval(percent: number, techMax: number, adminMax: number) {
  return percent > techMax && percent <= adminMax
}
