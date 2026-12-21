import { describe, expect, it } from "vitest"
import {
  businessTemplateReady,
  canShareInvoice,
  invoiceFileRef,
  invoiceNumber,
  invoiceTemplateParams,
  normalizeMobile,
  TECH_SHARE_WINDOW_MS,
} from "./invoice-share-rules"

const NOW = Date.parse("2026-12-19T12:00:00Z")
const created = (msAgo: number) => new Date(NOW - msAgo).toISOString()

describe("invoice share: who may share (owner rule: technician own job at bill time, office from Service)", () => {
  it("office roles (master, operation_admin) may share any bill", () => {
    for (const role of ["master", "operation_admin"])
      expect(canShareInvoice({ role, isActive: true, isOwnJob: false, invoiceCreatedAt: created(30 * TECH_SHARE_WINDOW_MS), now: NOW })).toEqual({ ok: true })
  })
  it("a technician may share the bill of his own job right after creating it", () => {
    expect(canShareInvoice({ role: "technician", isActive: true, isOwnJob: true, invoiceCreatedAt: created(60_000), now: NOW })).toEqual({ ok: true })
  })
  it("a technician may not share another technician's bill", () => {
    expect(canShareInvoice({ role: "technician", isActive: true, isOwnJob: false, invoiceCreatedAt: created(60_000), now: NOW })).toEqual({ ok: false, reason: "not_own_job" })
  })
  it("a technician may not share an old bill (past the 24 h window)", () => {
    expect(canShareInvoice({ role: "technician", isActive: true, isOwnJob: true, invoiceCreatedAt: created(TECH_SHARE_WINDOW_MS + 1), now: NOW })).toEqual({ ok: false, reason: "window_closed" })
  })
  it("other roles (sales, customer) and inactive users are refused", () => {
    expect(canShareInvoice({ role: "sales", isActive: true, isOwnJob: false, invoiceCreatedAt: created(0), now: NOW }).ok).toBe(false)
    expect(canShareInvoice({ role: "customer", isActive: true, isOwnJob: true, invoiceCreatedAt: created(0), now: NOW }).ok).toBe(false)
    expect(canShareInvoice({ role: "master", isActive: false, isOwnJob: false, invoiceCreatedAt: created(0), now: NOW })).toEqual({ ok: false, reason: "inactive" })
  })
})

describe("invoice share: customer number", () => {
  it("accepts a 10-digit number typed with +91, 0 or spaces", () => {
    for (const raw of ["9876543210", "+91 98765 43210", "098765 43210", "91-9876543210"]) expect(normalizeMobile(raw)).toBe("9876543210")
  })
  it("rejects short, long, landline-like and empty numbers", () => {
    for (const raw of ["", null, "98765", "5876543210", "98765432101", "abc"]) expect(normalizeMobile(raw)).toBeNull()
  })
})

describe("invoice share: business WhatsApp needs an approved PDF template", () => {
  const row = { wasi_name: "gvm_invoice_pdf", status: "approved", header_type: "DOCUMENT", synced_at: created(60_000) }
  it("ready when gvm_invoice_pdf is approved with a DOCUMENT header in a fresh sync", () => {
    expect(businessTemplateReady([row], NOW)).toBe(true)
  })
  it("D5: never uses the header-less gvm_invoice_document, even though it is approved", () => {
    expect(businessTemplateReady([{ ...row, wasi_name: "gvm_invoice_document" }], NOW)).toBe(false)
  })
  it("not ready when the template has no document header (today's Wasi copy: header_type null)", () => {
    expect(businessTemplateReady([{ ...row, header_type: null }], NOW)).toBe(false)
  })
  it("not ready while pending or rejected", () => {
    expect(businessTemplateReady([{ ...row, status: "pending" }], NOW)).toBe(false)
  })
  it("ignores stale rows left from the old WABA and other templates", () => {
    expect(businessTemplateReady([{ ...row, synced_at: created(40 * 24 * 3600_000) }], NOW)).toBe(false)
    expect(businessTemplateReady([{ ...row, wasi_name: "invoice_document" }], NOW)).toBe(false)
  })
})

describe("invoice share: template values", () => {
  it("uses the app's short bill number, IST date and the payable total (Revathi: 4,400.00)", () => {
    expect(invoiceNumber({ id: "92933253-6c22-4222-aadf-1cbc5e89dfaa" })).toBe("92933253")
    // invoice-numbers AC5: the GST number wins; "/" never reaches a file name
    expect(invoiceNumber({ id: "92933253-6c22-4222-aadf-1cbc5e89dfaa", invoice_no: "2026-27/5" })).toBe("2026-27/5")
    expect(invoiceFileRef("2026-27/5")).toBe("2026-27-5")
    expect(invoiceFileRef("TEST/3")).toBe("TEST-3")
    expect(invoiceTemplateParams({ id: "x", invoiceNo: "2026-27/5", createdAt: "2026-12-19T00:00:00Z", total: 10, customerName: "A" }).invoice_number).toBe("2026-27/5")
    expect(invoiceTemplateParams({ id: "92933253-6c22-4222-aadf-1cbc5e89dfaa", createdAt: "2026-12-19T20:30:00Z", total: 4400, customerName: " REVATHI " })).toEqual({
      customer_name: "REVATHI",
      invoice_number: "92933253",
      invoice_date: "20 Dec 2026",
      amount: "4,400.00",
    })
  })
  it("falls back to 'Customer' when the name is blank (Meta rejects empty params)", () => {
    expect(invoiceTemplateParams({ id: "abcdef12-x", createdAt: "2026-12-19T00:00:00Z", total: 10, customerName: "  " }).customer_name).toBe("Customer")
  })
})
