// Pure rules for the invoice-share Edge Function (2026-12-19), kept here so vitest can check them.
// Owner decisions: a technician shares only the bill of his own job, right after creating it; office staff (master /
// operation_admin) share from the Service page. Always to a number the customer confirmed, with their consent.

// D5 (whatsapp-stage-messages-fix): gvm_invoice_document was approved WITHOUT a document header (Wasi's API drops header
// fields), so it cannot carry the PDF. The owner creates gvm_invoice_pdf in the Wasi dashboard with Header = Document.
export const INVOICE_TEMPLATE = "gvm_invoice_pdf"
/** A technician's share window after the bill is created (covers an offline phone syncing late). */
export const TECH_SHARE_WINDOW_MS = 24 * 60 * 60 * 1000
/** The synced template cache must be this fresh to trust an "approved" row (old WABA rows linger with old synced_at). */
export const TEMPLATE_CACHE_MAX_AGE_MS = 3 * 24 * 60 * 60 * 1000
export const MAX_SHARES_PER_WINDOW = 5
export const SHARE_RATE_WINDOW_MS = 10 * 60 * 1000

const OFFICE_ROLES = new Set(["master", "operation_admin"])

/** Same rule as src/lib/mobile.ts normalizeIndianMobile (Edge Functions can't import src/): +91 / 0 prefix allowed. */
export function normalizeMobile(raw: string | null | undefined): string | null {
  let d = (raw ?? "").replace(/\D/g, "")
  if (d.length === 12 && d.startsWith("91")) d = d.slice(2)
  else if (d.length === 11 && d.startsWith("0")) d = d.slice(1)
  return /^[6-9]\d{9}$/.test(d) ? d : null
}

export type ShareAccess = { ok: true } | { ok: false; reason: "inactive" | "not_allowed" | "not_own_job" | "window_closed" }

export function canShareInvoice(a: {
  role: string
  isActive: boolean
  /** True when one of the bill's ticket appointments belongs to this technician. */
  isOwnJob: boolean
  invoiceCreatedAt: string
  now: number
}): ShareAccess {
  if (!a.isActive) return { ok: false, reason: "inactive" }
  if (OFFICE_ROLES.has(a.role)) return { ok: true }
  if (a.role !== "technician") return { ok: false, reason: "not_allowed" }
  if (!a.isOwnJob) return { ok: false, reason: "not_own_job" }
  const age = a.now - Date.parse(a.invoiceCreatedAt)
  return age >= 0 && age <= TECH_SHARE_WINDOW_MS ? { ok: true } : { ok: false, reason: "window_closed" }
}

export type TemplateCacheRow = { wasi_name: string; status: string; header_type: string | null; synced_at: string }

/** The business send needs an approved template that can carry the PDF (a DOCUMENT header). */
export function businessTemplateReady(rows: TemplateCacheRow[], now: number): boolean {
  return rows.some(
    (r) =>
      r.wasi_name === INVOICE_TEMPLATE &&
      r.status.toLowerCase() === "approved" &&
      (r.header_type ?? "").toUpperCase() === "DOCUMENT" &&
      now - Date.parse(r.synced_at) <= TEMPLATE_CACHE_MAX_AGE_MS
  )
}

/** The bill's GST number (`2026-27/5`, invoice-numbers); the old uuid code only if the number is missing. */
export function invoiceNumber(i: { id: string; invoice_no?: string | null }): string {
  return i.invoice_no ?? i.id.slice(0, 8).toUpperCase()
}

/** File-name safe form of a bill number: `2026-27/5` -> `2026-27-5` ("/" is not allowed in file names). */
export function invoiceFileRef(number: string): string {
  return number.replace(/[^A-Za-z0-9-]/g, "-")
}

/** Body params of gvm_invoice_document, names as submitted to Wasi. invoices.total is already after any old-unit
 * exchange (the PDF's "After exchange" row), so it is the amount the customer pays. No "Rs." — the template has it. */
export function invoiceTemplateParams(i: { id: string; invoiceNo?: string | null; createdAt: string; total: number; customerName: string }) {
  const payable = Math.round(i.total * 100) / 100
  return {
    customer_name: i.customerName.trim() || "Customer",
    invoice_number: invoiceNumber({ id: i.id, invoice_no: i.invoiceNo }),
    invoice_date: new Date(i.createdAt).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric" }),
    amount: payable.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
  }
}
