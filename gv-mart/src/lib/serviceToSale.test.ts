import { describe, expect, it } from "vitest"
import en from "@/lib/i18n/en.json"
import ta from "@/lib/i18n/ta.json"
import { CONVERSION_REASONS, OLD_UNIT_OPTIONS, canReopenService, conversionFormError, officeCanConvert, technicianCanConvert } from "./serviceToSale"
import { CLOSED_TICKET_STATUSES, isClosedTicketStatus } from "./ticketStatus"

describe("form: no prices, only what the customer decided", () => {
  it("reason and old-unit answer are required; product and note optional", () => {
    expect(conversionFormError({ reason: "", productId: "", oldUnit: "yes", note: "" })).toBe("serviceToSale.errors.reasonRequired")
    expect(conversionFormError({ reason: "other", productId: "", oldUnit: "", note: "" })).toBe("serviceToSale.errors.oldUnitRequired")
    expect(conversionFormError({ reason: "other", productId: "", oldUnit: "unsure", note: "" })).toBeNull()
  })
  it("edge: note over 500 characters refused (same cap as the server)", () => {
    expect(conversionFormError({ reason: "other", productId: "", oldUnit: "no", note: "x".repeat(501) })).toBe("serviceToSale.errors.noteTooLong")
  })
  it("reasons + old-unit options match the server's lists", () => {
    expect([...CONVERSION_REASONS]).toEqual(["repair_too_costly", "product_too_old", "customer_choice", "other"])
    expect([...OLD_UNIT_OPTIONS]).toEqual(["yes", "no", "unsure"])
  })
})

describe("AC1 technician button: only on an open visit before the service bill", () => {
  it("open visit, no bill -> shown", () => expect(technicianCanConvert({ visitOpen: true, billMade: false, ticketStatus: "in_progress" })).toBe(true))
  it("bill made (spares already billed) -> hidden; the office converts instead", () =>
    expect(technicianCanConvert({ visitOpen: true, billMade: true, ticketStatus: "in_progress" })).toBe(false))
  it("no open visit / closed ticket -> hidden", () => {
    expect(technicianCanConvert({ visitOpen: false, billMade: false, ticketStatus: "assigned" })).toBe(false)
    for (const s of ["completed", "cancelled", "converted"]) expect(technicianCanConvert({ visitOpen: true, billMade: false, ticketStatus: s })).toBe(false)
  })
})

describe("AC2 office button", () => {
  it("open / assigned / completed (bill stays) -> shown", () => {
    for (const status of ["open", "assigned", "in_progress", "completed"]) expect(officeCanConvert({ status, replacement_lead_id: null })).toBe(true)
  })
  it("cancelled or already converted -> hidden", () => {
    expect(officeCanConvert({ status: "cancelled" })).toBe(false)
    expect(officeCanConvert({ status: "converted", replacement_lead_id: "L" })).toBe(false)
  })
  it("completed ticket converted earlier: hidden while its lead is live, shown again if the lead was lost", () => {
    expect(officeCanConvert({ status: "completed", replacement_lead_id: "L" }, "new")).toBe(false)
    expect(officeCanConvert({ status: "completed", replacement_lead_id: "L" }, "lost")).toBe(true)
  })
})

describe("AC4 Reopen service", () => {
  it("converted + lead lost + not sold -> allowed", () => expect(canReopenService({ status: "converted", replacement_invoice_id: null }, "lost")).toBe(true))
  it("lead still open, or replacement already sold -> not allowed", () => {
    expect(canReopenService({ status: "converted", replacement_invoice_id: null }, "contacted")).toBe(false)
    expect(canReopenService({ status: "converted", replacement_invoice_id: "INV" }, "lost")).toBe(false)
  })
  it("edge: lead deleted (no status) -> allowed, so the ticket never gets stuck", () =>
    expect(canReopenService({ status: "converted", replacement_invoice_id: null }, null)).toBe(true))
})

describe("AC5 converted counts as closed everywhere (one rule)", () => {
  it("completed, cancelled, converted are closed; the rest are open", () => {
    expect([...CLOSED_TICKET_STATUSES].sort()).toEqual(["cancelled", "completed", "converted"])
    for (const s of ["open", "assigned", "in_progress", null, undefined]) expect(isClosedTicketStatus(s)).toBe(false)
    expect(isClosedTicketStatus("converted")).toBe(true)
  })
})

describe("en + ta strings", () => {
  it("every serviceToSale key + the Converted status labels exist in both", () => {
    const flat = (o: object, p = ""): string[] => Object.entries(o).flatMap(([k, v]) => (typeof v === "object" && v ? flat(v, `${p}${k}.`) : [`${p}${k}`]))
    const get = (o: unknown, path: string) => path.split(".").reduce((n: unknown, k) => (n as Record<string, unknown>)?.[k], o)
    for (const key of flat(en.serviceToSale)) expect(get(ta.serviceToSale, key), key).toBeTruthy()
    expect(ta.service.status.converted && ta.customerApp.bookings.status.converted).toBeTruthy()
  })
})
