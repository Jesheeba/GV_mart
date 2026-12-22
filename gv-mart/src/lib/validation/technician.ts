import { z } from "zod"
import { addPaymentDetailIssues } from "@/lib/paymentModes"

// Indian mobile: 10 digits, starts 6-9 — same rule as lib/validation/customer.ts.
const MOBILE_REGEX = /^[6-9]\d{9}$/

/**
 * Messages are i18n *keys*, not literal English text (see
 * lib/validation/customer.ts for why) — forms render `t(errors.field.message)`.
 */

// TECH-01 Attendance — the three ticks are sequential (Affirmation -> Pledge
// -> Meeting per v2.2 §6.8) but modeled as independent booleans; the UI
// enforces the order, this schema just validates the final payload.
export const attendanceSchema = z.object({
  selfieDataUrl: z.string().min(1, "technician.errors.selfieRequired"),
  affirmation: z.boolean(),
  pledge: z.boolean(),
  meeting: z.boolean(),
})
export type AttendanceInput = z.infer<typeof attendanceSchema>

// TECH-02 Spare receipt (technician stock 1.1): Accept stays disabled, with one plain reason, until the hand-over can go.
// The server (accept_spare_handover) enforces the same rules; this only saves the round trip.
export type HandoverAcceptLine = { id: string; given: number; received: number | null }

export function handoverAcceptBlock(input: { adminSigned: boolean; techSign: string | null; lines: HandoverAcceptLine[] }): string | null {
  if (!input.adminSigned) return "technician.spareHandover.blockOfficeNotSigned"
  if (input.lines.length === 0) return "technician.spareHandover.noItems"
  if (input.lines.some((l) => l.received == null || !Number.isInteger(l.received) || l.received < 0 || l.received > l.given)) {
    return "technician.spareHandover.blockQty"
  }
  if (!input.techSign) return "technician.errors.signatureRequired"
  return null
}

// Technician stock 1.3 — stock return lines (technician request and office direct entry). Same rules as
// request_spare_return / create_spare_return: a Damaged line needs a photo OR a note; per item, Unused + Damaged
// together may not exceed what is free to return (`available`: held minus open requests). The server re-checks all.
export type ReturnReasonChoice = "unused" | "damaged"
export type ReturnDraftLine = { itemKey: string; qty: number; reason: ReturnReasonChoice | ""; note: string; photo: string | null }

export function returnLinesBlock(input: { lines: ReturnDraftLine[]; available: ReadonlyMap<string, number>; sign?: string | null; signRequired: boolean }): string | null {
  const { lines } = input
  if (lines.length === 0 || lines.some((l) => !l.itemKey)) return "technician.returnStock.block.item"
  if (lines.some((l) => !Number.isInteger(l.qty) || l.qty < 1)) return "technician.returnStock.block.qty"
  if (lines.some((l) => !l.reason)) return "technician.returnStock.block.reason"
  if (lines.some((l) => l.reason === "damaged" && !l.note.trim() && !l.photo)) return "technician.returnStock.block.damaged"
  if (new Set(lines.map((l) => `${l.itemKey}|${l.reason}`)).size !== lines.length) return "technician.returnStock.block.duplicate"
  const asked = new Map<string, number>()
  for (const l of lines) asked.set(l.itemKey, (asked.get(l.itemKey) ?? 0) + l.qty)
  if ([...asked].some(([key, qty]) => qty > (input.available.get(key) ?? 0))) return "technician.returnStock.block.overHeld"
  if (lines.some((l) => l.note.trim().length > 1000)) return "technician.returnStock.block.noteTooLong"
  if (input.signRequired && !input.sign) return "technician.errors.signatureRequired"
  return null
}

// TECH-07 step 6 — Charges / discount
export const chargesStepSchema = z.object({
  serviceCharge: z.coerce.number().min(0, "technician.errors.nonNegative"),
  discountPercent: z.coerce.number().min(0, "technician.errors.nonNegative").max(100),
})
export type ChargesStepInput = z.infer<typeof chargesStepSchema>

/** Mirrors settings.discount_admin_max / discount_tech_max, same shape as lib/validation/sale.ts. */
export function isDiscountBlocked(percent: number, adminMax: number) {
  return percent < 0 || percent > adminMax
}
export function discountNeedsApproval(percent: number, techMax: number, adminMax: number) {
  return percent > techMax && percent <= adminMax
}

// TECH-07 step 7 — RO checklist
export const waterExtraReadingSchema = z.object({
  label: z.string().trim().min(1),
  value: z.string().trim(),
})
export type WaterExtraReadingInput = z.infer<typeof waterExtraReadingSchema>

export const roChecklistSchema = z
  .object({
    tdsBefore: z.coerce.number().min(0, "technician.errors.nonNegative").optional(),
    tdsAfter: z.coerce.number().min(0, "technician.errors.nonNegative").optional(),
    tankCleaned: z.boolean().nullable(),
    productExplained: z.boolean().nullable(),
    clientName: z.string().trim().min(1, "technician.errors.clientNameRequired"),
    // On-site water quality reading — distinct from tdsBefore/tdsAfter above
    // (filter effectiveness), this is the property's general water profile.
    waterTds: z.coerce.number().min(0, "technician.errors.nonNegative").optional(),
    waterPh: z.coerce.number().min(0, "technician.errors.nonNegative").max(14, "technician.errors.nonNegative").optional(),
    waterHardness: z.coerce.number().min(0, "technician.errors.nonNegative").optional(),
    waterSource: z.enum(["corporation", "borewater", "other"]).nullish(),
    waterSourceOther: z.string().trim().optional(),
    extraReadings: z.array(waterExtraReadingSchema).default([]),
  })
  .refine((v) => v.waterSource !== "other" || !!v.waterSourceOther, {
    message: "technician.errors.waterSourceOtherRequired",
    path: ["waterSourceOther"],
  })
export type RoChecklistInput = z.infer<typeof roChecklistSchema>

/** Yes/No dropdown <-> nullable boolean column: "Not set" ("") is null. */
export type YesNo = "yes" | "no"
export const toYesNo = (v: boolean | null): YesNo | "" => (v === null ? "" : v ? "yes" : "no")
export const fromYesNo = (v: YesNo | ""): boolean | null => (v === "" ? null : v === "yes")

// TECH-07 step 10 — Payment. Same transfer-requires-txn+description rule as
// lib/validation/sale.ts's paymentDetailsSchema (v2.2 §6.1, "NO gateway" in
// staff billing).
export const servicePaymentSchema = z
  .object({
    // "upi" is offered on-site when online payments are enabled; it is collected after the invoice (OnSiteVisitPage).
    // payment-modes (2026-12-02): card + cheque added; same detail rules as the office screens
    method: z.enum(["cash", "transfer", "upi", "card", "cheque"]),
    txnId: z.string().trim().max(120).optional().or(z.literal("")),
    description: z.string().trim().max(200).optional().or(z.literal("")),
  })
  .superRefine((v, ctx) => addPaymentDetailIssues(ctx, v.method, v.txnId, v.description, { ref: "txnId", desc: "description" }, "technician"))
export type ServicePaymentInput = z.infer<typeof servicePaymentSchema>

// TECH-07 "Generate Enquiry"
/** i18n key for "no enquiry type picked" — the page shows it under the dropdown. */
export const ENQUIRY_TYPE_REQUIRED = "common.chooseOption"
export const enquiryLeadSchema = z.object({
  name: z.string().trim().min(2, "technician.errors.nameRequired"),
  mobile: z.string().regex(MOBILE_REGEX, "technician.errors.mobileInvalid").optional().or(z.literal("")),
  // No default (was "online"): Send is blocked until a type is chosen.
  enquiryType: z.enum(["online", "price", "quality", "customization", "water_premium", "budget"], { message: ENQUIRY_TYPE_REQUIRED }),
  note: z.string().trim().max(500).optional().or(z.literal("")),
})
export type EnquiryLeadInput = z.infer<typeof enquiryLeadSchema>

