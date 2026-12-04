import { z } from "zod"
import { OFFICE_PAYMENT_MODES, addPaymentDetailIssues } from "@/lib/paymentModes"

/** Messages are i18n keys — see lib/validation/customer.ts. */

export const rentOutSchema = z.object({
  customerId: z.string().uuid("rentals.errors.customerRequired"),
  productId: z.string().uuid("rentals.errors.productRequired"),
  planId: z.string().uuid("rentals.errors.planRequired"),
  addressId: z.string().uuid("rentals.errors.addressRequired"),
  startDate: z.string().min(1, "rentals.errors.startDateRequired"),
  paymentMethod: z.enum(OFFICE_PAYMENT_MODES, { message: "sales.errors.paymentMethodRequired" }),
  txnId: z.string().optional().or(z.literal("")),
  paymentDescription: z.string().optional().or(z.literal("")),
}).superRefine((v, ctx) => addPaymentDetailIssues(ctx, v.paymentMethod, v.txnId, v.paymentDescription, { ref: "txnId", desc: "paymentDescription" }))
export type RentOutInput = z.infer<typeof rentOutSchema>
