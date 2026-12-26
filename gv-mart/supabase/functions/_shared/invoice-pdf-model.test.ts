import { describe, expect, it } from "vitest"
import { fullProductName as appProductName } from "../../../src/lib/productSearch"
import { formatRs, fullProductName, invoicePdfLines, invoicePdfTotals, paymentMethodLabel, pdfSafeText, wrapText, type InvoicePdfInput } from "./invoice-pdf-model"

// Revathi's real service bill (19 Dec): 9 spare lines = 4,050, service charge 350 (not a line), no GST, cash paid.
const revathi: InvoicePdfInput = {
  orgName: "GV MART", orgAddress: null, orgPhone: null, orgGstNo: null,
  invoiceNo: "92933253", invoiceDate: "2026-12-19T09:00:00Z",
  customerName: "REVATHI", customerMobile: "9942041530", customerAddress: null, customerGstNo: null,
  lines: [
    { name: "ROS MEMBRANE HJC 80GPD", qty: 1, price: 2500, discount: 0 },
    { name: "ROS INLINE POST CARBON CRUZE PUSHFIT", qty: 1, price: 350, discount: 0 },
    { name: "ROS INLINE PRE CARBON CRUZE PUSH FIT", qty: 1, price: 350, discount: 0 },
    { name: "ROS INLINE SEDIMENT CARBON CRUZE PUSHFIT", qty: 1, price: 350, discount: 0 },
    { name: "ROS FR 450 K-FLOW", qty: 1, price: 150, discount: 0 },
    { name: 'ROS SPUN MASTRO 130G 10"', qty: 1, price: 150, discount: 0 },
    { name: "ROS PUSHFIT ELBOW H1/4 H1/4", qty: 6, price: 20, discount: 0 },
    { name: "ROS PRE FILTER HOUSING ELBOW H1/4", qty: 2, price: 20, discount: 0 },
    { name: "ROS TUBE CCK 1/4", qty: 2, price: 20, discount: 0 },
  ],
  isServiceBill: true, deliveryCharge: 0, subtotal: 4400, discount: 0, gst: 0, gstInclusive: false,
  total: 4400, exchangeValue: 0, amountPaid: 4400, paymentMethod: "cash",
}

describe("invoice PDF lines", () => {
  it("adds the service charge that the subtotal holds but no line shows (Revathi: 350)", () => {
    const lines = invoicePdfLines(revathi)
    expect(lines).toHaveLength(10)
    expect(lines[9]).toEqual({ name: "Service charge", qty: 1, price: 350, discount: 0 })
  })
  it("adds nothing when the lines already make up the subtotal", () => {
    expect(invoicePdfLines({ ...revathi, subtotal: 4050, total: 4050 })).toHaveLength(9)
  })
  it("labels the gap 'Other charges' on a non-service bill, and excludes delivery from it", () => {
    const sale = { ...revathi, isServiceBill: false, deliveryCharge: 100, subtotal: 4200 }
    expect(invoicePdfLines(sale).at(-1)).toEqual({ name: "Other charges", qty: 1, price: 50, discount: 0 })
  })
})

describe("invoice PDF totals (same maths as InvoicePage)", () => {
  it("no-GST, fully paid bill: total 4,400, no balance row", () => {
    const rows = invoicePdfTotals(revathi)
    expect(rows.map((r) => r.label)).toEqual(["Subtotal", "Total without GST", "GST (not charged)", "Total", "Amount paid"])
    expect(rows.find((r) => r.label === "Total")?.amount).toBe(4400)
  })
  it("GST added on top, discount and part payment show discount and balance", () => {
    const rows = invoicePdfTotals({ ...revathi, discount: 400, gst: 720, total: 4720, amountPaid: 2000 })
    expect(rows.find((r) => r.label === "Discount")?.amount).toBe(-400)
    expect(rows.find((r) => r.label === "Total without GST")?.amount).toBe(4000)
    expect(rows.find((r) => r.label === "Total with GST")?.amount).toBe(4720)
    expect(rows.find((r) => r.label === "Balance due")?.amount).toBe(2720)
  })
  it("GST included in price is labelled as included", () => {
    expect(invoicePdfTotals({ ...revathi, gst: 671.19, gstInclusive: true }).some((r) => r.label === "GST (included)")).toBe(true)
  })
  it("old-unit exchange shows the value and the after-exchange total", () => {
    const rows = invoicePdfTotals({ ...revathi, exchangeValue: 500, total: 3900, amountPaid: 3900 })
    expect(rows.find((r) => r.label === "Total")?.amount).toBe(4400)
    expect(rows.find((r) => r.label === "After exchange")?.amount).toBe(3900)
  })
})

describe("PDF text safety", () => {
  it("drops characters the standard font can't draw (Tamil, emoji) and swaps the rupee sign", () => {
    expect(pdfSafeText("ரேவதி Revathi 😀")).toBe("Revathi")
    expect(pdfSafeText("₹350")).toBe("Rs.350")
  })
  it("falls back when nothing printable is left", () => {
    expect(pdfSafeText("ரேவதி", "Customer")).toBe("Customer")
    expect(pdfSafeText(null, "Customer")).toBe("Customer")
  })
  it("formats rupees with Indian grouping", () => {
    expect(formatRs(4400)).toBe("Rs. 4,400.00")
    expect(formatRs(123456.5)).toBe("Rs. 1,23,456.50")
    expect(formatRs(-400)).toBe("-Rs. 400.00")
  })
  it("wraps long names and splits words longer than a line", () => {
    expect(wrapText("ROS INLINE SEDIMENT CARBON CRUZE PUSHFIT", 20)).toEqual(["ROS INLINE SEDIMENT", "CARBON CRUZE PUSHFIT"])
    expect(wrapText("A".repeat(25), 10)).toEqual(["AAAAAAAAAA", "AAAAAAAAAA", "AAAAA"])
  })
})

describe("PDF payment label", () => {
  it("uses the app's words for known methods (UPI, Bank transfer)", () => {
    expect(paymentMethodLabel("upi")).toBe("UPI")
    expect(paymentMethodLabel("transfer")).toBe("Bank transfer")
    expect(paymentMethodLabel("cash")).toBe("Cash")
  })
  it("keeps an unknown method readable", () => {
    expect(paymentMethodLabel("store_credit")).toBe("Store credit")
  })
})

describe("product name on the PDF (product-one-name)", () => {
  it.each([
    ["ROP 2090 BLUE", "RO (spreadsheet import)", "2090 BLUE", "ROP 2090 BLUE"],
    ["RO Purifier", "Kent", "Grand", "RO Purifier Grand Kent"],
    ["Grand Plus RO", "Kent", "Grand Plus", "Grand Plus RO Kent"],
    ["Loose item", null, "—", "Loose item"],
  ])("%s is one line and the same as in the app", (name, brand, model, expected) => {
    expect(fullProductName(name, brand, model)).toBe(expected)
    expect(appProductName(name, brand, model)).toBe(expected)
  })
})
