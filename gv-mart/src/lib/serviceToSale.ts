/** service-to-sale (2026-12-02): rules shared by the technician visit, the ticket page and the lead page. */
export type ConversionReason = "repair_too_costly" | "product_too_old" | "customer_choice" | "other"
export type OldUnitHandover = "yes" | "no" | "unsure"
export const CONVERSION_REASONS: readonly ConversionReason[] = ["repair_too_costly", "product_too_old", "customer_choice", "other"]
export const OLD_UNIT_OPTIONS: readonly OldUnitHandover[] = ["yes", "no", "unsure"]

export type ConversionForm = { reason: ConversionReason | ""; productId: string; oldUnit: OldUnitHandover | ""; note: string }

/** i18n error key, or null when the form can be sent (same rules as convert_ticket_to_sale). */
export function conversionFormError(f: ConversionForm): string | null {
  if (!f.reason) return "serviceToSale.errors.reasonRequired"
  if (!f.oldUnit) return "serviceToSale.errors.oldUnitRequired"
  if (f.note.trim().length > 500) return "serviceToSale.errors.noteTooLong"
  return null
}

/** Technician: only on their open visit, before the service bill is made. */
export function technicianCanConvert(s: { visitOpen: boolean; billMade: boolean; ticketStatus: string | null | undefined }): boolean {
  return s.visitOpen && !s.billMade && s.ticketStatus !== "completed" && s.ticketStatus !== "cancelled" && s.ticketStatus !== "converted"
}

/** Office: any ticket not cancelled and not already converted to a live replacement. */
export function officeCanConvert(t: { status: string | null | undefined; replacement_lead_id?: string | null }, replacementLeadStatus?: string | null): boolean {
  if (t.status === "cancelled" || t.status === "converted") return false
  // a completed ticket converted earlier (bill kept) shows its lead instead of a second button, unless that lead was lost
  return !t.replacement_lead_id || replacementLeadStatus === "lost"
}

/** "Reopen service": converted, not sold, and the replacement lead is lost (or gone). */
export function canReopenService(t: { status: string | null | undefined; replacement_invoice_id?: string | null }, replacementLeadStatus?: string | null): boolean {
  return t.status === "converted" && !t.replacement_invoice_id && (replacementLeadStatus == null || replacementLeadStatus === "lost")
}
