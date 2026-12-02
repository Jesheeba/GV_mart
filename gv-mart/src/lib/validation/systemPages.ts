import { z } from "zod"

/** Messages are i18n keys, resolved via t() at the call site (matches lib/validation/service.ts convention). */

export const createTaskSchema = z.object({
  title: z.string().trim().min(3, "workspace.errors.titleRequired").max(200),
  dueDate: z.string().optional().or(z.literal("")),
})
export type CreateTaskFormInput = z.infer<typeof createTaskSchema>

export const createReturnSchema = z.object({
  invoiceId: z.string().uuid("returns.errors.invoiceRequired"),
  itemType: z.enum(["product", "spare"], { message: "returns.errors.itemTypeRequired" }),
  itemId: z.string().uuid("returns.errors.itemRequired"),
  qty: z.number().int().positive("returns.errors.qtyPositive"),
  reason: z.string().trim().max(500).optional().or(z.literal("")),
  isReplacement: z.boolean(),
})
export type CreateReturnFormInput = z.infer<typeof createReturnSchema>
