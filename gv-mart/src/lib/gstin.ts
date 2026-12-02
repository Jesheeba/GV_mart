/** Optional customer GSTIN (sale-delivery, 20270122100100). Same pattern as the DB checks on customers.gst_no / invoices.customer_gst_no. */
export const GSTIN_PATTERN = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/

export function normaliseGstin(raw: string): string {
  return raw.replace(/\s+/g, "").toUpperCase()
}

/** Blank is valid (the field is optional). */
export function gstinValid(raw: string): boolean {
  const v = normaliseGstin(raw)
  return v === "" || GSTIN_PATTERN.test(v)
}
