// serial numbers S4/S5 (2026-12-08): who may change a warranty serial on screen, and the DB error text to show.
// set_warranty_serial re-checks everything; this only decides what the screen offers.

/** Office: master or sales person (owner D5). operation_admin is not offered it. */
export const canEditWarrantySerial = (role: string | null | undefined) => role === "master" || role === "sales_admin"

/** create_sale / set_warranty_serial raise "fn: message" — show only the message. */
export function serialErrorText(err: unknown, fallback: string): string {
  const msg = err instanceof Error ? err.message : typeof err === "object" && err && "message" in err ? String((err as { message: unknown }).message) : ""
  return msg ? msg.replace(/^(set_warranty_serial|create_sale): /, "") : fallback
}

/** Invoice page/print: entered serials per product (voided warranties and blank units left out). */
export function serialsByProduct(warranties: readonly { product_id: string; serial_no: string | null; voided_at?: string | null }[]): Map<string, string[]> {
  const out = new Map<string, string[]>()
  for (const w of warranties) {
    if (w.voided_at || !w.serial_no) continue
    out.set(w.product_id, [...(out.get(w.product_id) ?? []), w.serial_no])
  }
  return out
}
