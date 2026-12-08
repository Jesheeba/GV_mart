import { describe, expect, it } from "vitest"
import en from "@/lib/i18n/en.json"
import ta from "@/lib/i18n/ta.json"
import { canEditWarrantySerial, serialErrorText, serialsByProduct } from "./warrantySerial"
import { OUTBOX_REQUIRED_FIELDS } from "@/lib/offline/outboxContract"

describe("S4 AC1: who gets Add/Edit serial on screen (owner D5)", () => {
  it("master and sales person only; operation admin, technician, nobody → no", () => {
    expect(canEditWarrantySerial("master")).toBe(true)
    expect(canEditWarrantySerial("sales_admin")).toBe(true)
    expect(canEditWarrantySerial("operation_admin")).toBe(false)
    expect(canEditWarrantySerial("technician")).toBe(false)
    expect(canEditWarrantySerial(undefined)).toBe(false)
  })
})

describe("S4/S5 errors from the DB read cleanly", () => {
  it("drops the function prefix, keeps the serial named", () => {
    expect(serialErrorText(new Error("set_warranty_serial: serial number A1 is already on another warranty"), "x")).toBe("serial number A1 is already on another warranty")
    expect(serialErrorText({ message: "create_sale: serial number B2 is entered twice" }, "x")).toBe("serial number B2 is entered twice")
  })
  it("no message → fallback", () => {
    expect(serialErrorText(null, "Could not save")).toBe("Could not save")
  })
})

describe("S4 AC3: invoice lists serials per product, blanks and cancelled units left out", () => {
  it("groups by product", () => {
    const m = serialsByProduct([
      { product_id: "ro", serial_no: "A1" },
      { product_id: "ro", serial_no: null },
      { product_id: "ro", serial_no: "A3" },
      { product_id: "fan", serial_no: "F1" },
      { product_id: "fan", serial_no: "F9", voided_at: "2026-12-08T00:00:00Z" },
    ])
    expect(m.get("ro")).toEqual(["A1", "A3"])
    expect(m.get("fan")).toEqual(["F1"])
  })
  it("no serials → nothing printed", () => {
    expect(serialsByProduct([{ product_id: "ro", serial_no: null }]).size).toBe(0)
  })
})

describe("S4 text in en and ta", () => {
  it.each([en, ta])("amc.serial + sales.invoice.serials", (dict) => {
    const d = dict as unknown as { amc: { serial: Record<string, string> }; sales: { invoice: Record<string, string> } }
    for (const k of ["add", "addTitle", "editTitle", "editFor", "for", "scan", "clear"]) expect(d.amc.serial[k]).toBeTruthy()
    expect(d.sales.invoice.serials).toContain("{{list}}")
  })
})

describe("S5 technician fill-in: offline outbox + text", () => {
  it("warranty.set_serial is a registered outbox kind needing warrantyId + serial", () => {
    expect(OUTBOX_REQUIRED_FIELDS["warranty.set_serial"]).toEqual(["warrantyId", "serial"])
  })
  it.each([en, ta])("technician.serials keys", (dict) => {
    const s = (dict as unknown as { technician: { serials: Record<string, string> } }).technician.serials
    for (const k of ["title", "hint", "unit", "required", "tooLong", "queued"]) expect(s[k]).toBeTruthy()
  })
})
