// Draws the shared invoice PDF (invoice-share, 2026-12-19). Content and maths come from invoice-pdf-model.ts; this file
// only lays it out with pdf-lib (same library and A4 layout style as quote-pdf.ts). Long item names wrap; many lines
// continue on a new page with the table header repeated.
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from "npm:pdf-lib@1.17.1"
import { formatRs, invoicePdfLines, invoicePdfTotals, lineTotal, paymentMethodLabel, pdfSafeText, wrapText, type InvoicePdfInput } from "./invoice-pdf-model.ts"

const W = 595.28
const H = 841.89
const M = 40
const BLACK = rgb(0, 0, 0)
const GRAY = rgb(0.4, 0.4, 0.4)
// Numeric columns are right edges, spaced so 'Rs. 99,999.00' never touches its neighbour.
const COL = { sno: M, item: M + 32, qty: M + 285, price: M + 365, disc: M + 440, total: W - M - 4 }

function right(page: PDFPage, text: string, xRight: number, y: number, size: number, font: PDFFont, color = BLACK) {
  page.drawText(text, { x: xRight - font.widthOfTextAtSize(text, size), y, size, font, color })
}

export async function buildInvoicePdf(input: InvoicePdfInput): Promise<Uint8Array> {
  const doc = await PDFDocument.create()
  const font = await doc.embedFont(StandardFonts.Helvetica)
  const bold = await doc.embedFont(StandardFonts.HelveticaBold)
  let page = doc.addPage([W, H])
  let y = H - M

  // Letterhead
  page.drawText(pdfSafeText(input.orgName, "GV MART"), { x: M, y, size: 18, font: bold })
  y -= 18
  for (const l of wrapText(pdfSafeText(input.orgAddress), 95)) {
    if (!l) continue
    page.drawText(l, { x: M, y, size: 9, font, color: GRAY })
    y -= 12
  }
  const contact = [input.orgPhone ? `Phone: ${pdfSafeText(input.orgPhone)}` : null, input.orgGstNo ? `GSTIN: ${pdfSafeText(input.orgGstNo)}` : null].filter(Boolean).join("   |   ")
  if (contact) {
    page.drawText(contact, { x: M, y, size: 9, font, color: GRAY })
    y -= 12
  }
  y -= 4
  page.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: 1 })
  y -= 24

  // Title + bill no/date
  page.drawText("INVOICE", { x: M, y, size: 14, font: bold })
  right(page, `Invoice No: ${pdfSafeText(input.invoiceNo)}`, W - M, y + 4, 10, font)
  right(page, `Date: ${new Date(input.invoiceDate).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric" })}`, W - M, y - 9, 10, font)
  y -= 30

  // Bill to
  page.drawText("Bill to", { x: M, y, size: 9, font: bold, color: GRAY })
  y -= 13
  page.drawText(pdfSafeText(input.customerName, "Customer"), { x: M, y, size: 11, font: bold })
  y -= 13
  for (const l of wrapText(pdfSafeText(input.customerAddress), 90)) {
    if (!l) continue
    page.drawText(l, { x: M, y, size: 9, font })
    y -= 12
  }
  if (input.customerMobile) {
    page.drawText(`Mobile: ${pdfSafeText(input.customerMobile)}`, { x: M, y, size: 9, font })
    y -= 12
  }
  if (input.customerGstNo) {
    page.drawText(`GSTIN: ${pdfSafeText(input.customerGstNo)}`, { x: M, y, size: 9, font })
    y -= 12
  }
  y -= 12

  // Items table
  const header = () => {
    page.drawRectangle({ x: M, y: y - 6, width: W - 2 * M, height: 20, color: rgb(0.93, 0.93, 0.93) })
    page.drawText("#", { x: COL.sno + 4, y, size: 9, font: bold })
    page.drawText("Item", { x: COL.item, y, size: 9, font: bold })
    right(page, "Qty", COL.qty, y, 9, bold)
    right(page, "Selling price", COL.price, y, 9, bold)
    right(page, "Discount", COL.disc, y, 9, bold)
    right(page, "Amount", COL.total, y, 9, bold)
    y -= 22
  }
  header()
  invoicePdfLines(input).forEach((line, i) => {
    const nameLines = wrapText(pdfSafeText(line.name, "Item"), 44)
    const rowH = 13 * nameLines.length + 6
    if (y - rowH < M + 40) {
      page = doc.addPage([W, H])
      y = H - M
      header()
    }
    page.drawText(String(i + 1), { x: COL.sno + 4, y, size: 9, font })
    nameLines.forEach((n, k) => page.drawText(n, { x: COL.item, y: y - 13 * k, size: 9, font }))
    right(page, String(line.qty), COL.qty, y, 9, font)
    right(page, formatRs(line.price), COL.price, y, 9, font)
    right(page, line.discount > 0 ? formatRs(-line.discount) : "-", COL.disc, y, 9, font)
    right(page, formatRs(lineTotal(line)), COL.total, y, 9, font)
    y -= rowH
    // 7pt under the row's last text line, clear of the next row's capitals.
    page.drawLine({ start: { x: M, y: y + 12 }, end: { x: W - M, y: y + 12 }, thickness: 0.3, color: GRAY })
  })
  y -= 10

  // Totals
  const totals = invoicePdfTotals(input)
  if (y - 16 * totals.length < M + 30) {
    page = doc.addPage([W, H])
    y = H - M
  }
  for (const row of totals) {
    const f = row.bold ? bold : font
    right(page, row.label, W - M - 120, y, 10, f)
    right(page, formatRs(row.amount), W - M - 4, y, 10, f)
    y -= 16
  }
  if (input.paymentMethod) {
    y -= 4
    right(page, `Paid by: ${paymentMethodLabel(input.paymentMethod)}`, W - M - 4, y, 9, font, GRAY)
  }

  page.drawText("Thank you for choosing GV MART.", { x: M, y: M, size: 9, font, color: GRAY })
  return doc.save()
}
