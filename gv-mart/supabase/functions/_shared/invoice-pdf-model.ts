// Pure model for the shared invoice PDF (invoice-share, 2026-12-19): what lines and totals the PDF prints. Kept free of
// pdf-lib so vitest can check it; invoice-pdf.ts only draws what this returns. Totals follow InvoicePage.tsx exactly.

export type InvoicePdfLine = { name: string; qty: number; price: number; discount: number }

export type InvoicePdfInput = {
  orgName: string
  orgAddress: string | null
  orgPhone: string | null
  orgGstNo: string | null
  invoiceNo: string
  invoiceDate: string // ISO
  customerName: string
  customerMobile: string | null
  customerAddress: string | null
  customerGstNo: string | null
  lines: InvoicePdfLine[]
  /** True when the bill came from a service visit: the part of the subtotal not on any line is the service charge. */
  isServiceBill: boolean
  deliveryCharge: number
  subtotal: number
  discount: number
  gst: number
  gstInclusive: boolean
  total: number
  exchangeValue: number
  amountPaid: number
  paymentMethod: string | null
}

export type PdfRow = { label: string; amount: number; bold?: boolean }

const round2 = (n: number) => Math.round(n * 100) / 100

export function lineTotal(l: InvoicePdfLine): number {
  return round2(l.qty * l.price - l.discount)
}

/** Lines to print: the bill's own lines, plus the service charge (or other charges) that the subtotal holds but no line shows. */
export function invoicePdfLines(input: InvoicePdfInput): InvoicePdfLine[] {
  const linesSum = input.lines.reduce((s, l) => s + lineTotal(l), 0)
  const rest = round2(input.subtotal - input.deliveryCharge - linesSum)
  if (rest <= 0.005) return input.lines
  return [...input.lines, { name: input.isServiceBill ? "Service charge" : "Other charges", qty: 1, price: rest, discount: 0 }]
}

/** Totals block, same order and maths as InvoicePage.tsx. */
export function invoicePdfTotals(input: InvoicePdfInput): PdfRow[] {
  const rows: PdfRow[] = []
  if (input.deliveryCharge > 0) rows.push({ label: "Delivery charges", amount: input.deliveryCharge })
  rows.push({ label: "Subtotal", amount: input.subtotal })
  if (input.discount > 0) rows.push({ label: "Discount", amount: -input.discount })
  const withoutGst = round2(input.total + input.exchangeValue - input.gst)
  rows.push({ label: "Total without GST", amount: withoutGst })
  rows.push({ label: input.gst === 0 ? "GST (not charged)" : input.gstInclusive ? "GST (included)" : "GST", amount: input.gst })
  rows.push({ label: input.gst === 0 ? "Total" : "Total with GST", amount: round2(input.total + input.exchangeValue), bold: true })
  if (input.exchangeValue > 0) {
    rows.push({ label: "Old unit exchange", amount: -input.exchangeValue })
    rows.push({ label: "After exchange", amount: input.total, bold: true })
  }
  rows.push({ label: "Amount paid", amount: input.amountPaid })
  const balance = round2(Math.max(0, input.total - input.amountPaid))
  if (balance > 0.01) rows.push({ label: "Balance due", amount: balance, bold: true })
  return rows
}

/** "Rs. 4,400.00" (en-IN grouping). The standard PDF fonts have no ₹ glyph, so "Rs." is used. */
export function formatRs(n: number): string {
  const sign = n < 0 ? "-" : ""
  return `${sign}Rs. ${Math.abs(n).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

/**
 * The standard PDF fonts only cover Latin-1 (WinAnsi). Anything else (Tamil, emoji, ₹) would make pdf-lib throw, so it is
 * dropped; whitespace is collapsed. `fallback` is used when nothing printable is left (e.g. a name typed only in Tamil).
 */
export function pdfSafeText(s: string | null | undefined, fallback = ""): string {
  const cleaned = (s ?? "").replace(/₹/g, "Rs.").replace(/[^\x20-\x7E\xA0-\xFF]/g, "").replace(/\s+/g, " ").trim()
  return cleaned || fallback
}

/** Greedy word wrap to `maxChars` per line (character count is a safe stand-in at the fixed font sizes used). */
// Same words as the app's sales.payment.* labels.
const PAYMENT_LABELS: Record<string, string> = { cash: "Cash", upi: "UPI", card: "Card", transfer: "Bank transfer", cheque: "Cheque" }

export function paymentMethodLabel(method: string | null | undefined): string {
  const m = pdfSafeText(method).trim()
  return PAYMENT_LABELS[m.toLowerCase()] ?? m.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase())
}

export function wrapText(s: string, maxChars: number): string[] {
  const words = s.split(" ").filter(Boolean)
  const out: string[] = []
  let cur = ""
  for (const w of words) {
    const chunk = w.length > maxChars ? w.match(new RegExp(`.{1,${maxChars}}`, "g"))! : [w]
    for (const c of chunk) {
      if (!cur) cur = c
      else if ((cur + " " + c).length <= maxChars) cur += " " + c
      else {
        out.push(cur)
        cur = c
      }
    }
  }
  if (cur) out.push(cur)
  return out.length ? out : [""]
}

/** Same rule as src/lib/productSearch.ts fullProductName (Edge Functions can't import src/): name, model, brand on one line, nothing repeated, no import placeholder. */
export function fullProductName(name: string, brand?: string | null, model?: string | null): string {
  let full = name
  for (const part of [model, brand])
    if (part && part !== "—" && !/\(spreadsheet import\)\s*$/i.test(part) && !full.toLowerCase().includes(part.toLowerCase())) full += ` ${part}`
  return full
}
