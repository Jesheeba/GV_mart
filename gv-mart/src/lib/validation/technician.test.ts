import { describe, expect, it } from "vitest"
import {
  returnLinesBlock,
  type ReturnDraftLine,
  discountNeedsApproval,
  enquiryLeadSchema,
  isDiscountBlocked,
  roChecklistSchema,
  servicePaymentSchema,
  handoverAcceptBlock,
} from "./technician"

describe("isDiscountBlocked", () => {
  it("blocks negative percent", () => {
    expect(isDiscountBlocked(-1, 10)).toBe(true)
  })
  it("blocks percent above adminMax", () => {
    expect(isDiscountBlocked(10.01, 10)).toBe(true)
  })
  it("allows percent exactly at adminMax", () => {
    expect(isDiscountBlocked(10, 10)).toBe(false)
  })
  it("allows 0", () => {
    expect(isDiscountBlocked(0, 10)).toBe(false)
  })
  it("allows a normal in-range value", () => {
    expect(isDiscountBlocked(5, 10)).toBe(false)
  })
})

describe("discountNeedsApproval", () => {
  it("does not need approval exactly at techMax", () => {
    expect(discountNeedsApproval(5, 5, 10)).toBe(false)
  })
  it("needs approval just above techMax", () => {
    expect(discountNeedsApproval(5.01, 5, 10)).toBe(true)
  })
  it("needs approval exactly at adminMax", () => {
    expect(discountNeedsApproval(10, 5, 10)).toBe(true)
  })
  it("does not need approval below techMax", () => {
    expect(discountNeedsApproval(2, 5, 10)).toBe(false)
  })
  it("does not need approval (already blocked) above adminMax", () => {
    // discountNeedsApproval alone would be false past adminMax too — blocking
    // is isDiscountBlocked's job, but the band function shouldn't claim
    // "needs approval" once out of its own range either.
    expect(discountNeedsApproval(15, 5, 10)).toBe(false)
  })
})

describe("roChecklistSchema", () => {
  it("accepts a fully-filled valid payload", () => {
    const result = roChecklistSchema.safeParse({
      tdsBefore: 120,
      tdsAfter: 15,
      tankCleaned: true,
      productExplained: false,
      clientName: "Ravi Kumar",
    })
    expect(result.success).toBe(true)
  })

  it("accepts nullable booleans and omitted optional tds fields", () => {
    const result = roChecklistSchema.safeParse({
      tankCleaned: null,
      productExplained: null,
      clientName: "Ravi",
    })
    expect(result.success).toBe(true)
  })

  it("rejects a negative tdsBefore", () => {
    const result = roChecklistSchema.safeParse({
      tdsBefore: -1,
      tankCleaned: true,
      productExplained: true,
      clientName: "Ravi",
    })
    expect(result.success).toBe(false)
  })

  it("rejects an empty/whitespace clientName", () => {
    const result = roChecklistSchema.safeParse({
      tankCleaned: true,
      productExplained: true,
      clientName: "   ",
    })
    expect(result.success).toBe(false)
  })

  it("rejects a missing tankCleaned (booleans are required, only their null-ness is optional)", () => {
    const result = roChecklistSchema.safeParse({
      productExplained: true,
      clientName: "Ravi",
    })
    expect(result.success).toBe(false)
  })
})

describe("servicePaymentSchema", () => {
  it("accepts cash with no txnId/description", () => {
    const result = servicePaymentSchema.safeParse({ method: "cash" })
    expect(result.success).toBe(true)
  })

  it("accepts transfer with txnId and description", () => {
    const result = servicePaymentSchema.safeParse({
      method: "transfer",
      txnId: "TXN123",
      description: "Paid via UPI",
    })
    expect(result.success).toBe(true)
  })

  it("rejects transfer with empty txnId", () => {
    const result = servicePaymentSchema.safeParse({
      method: "transfer",
      txnId: "",
      description: "Paid via UPI",
    })
    expect(result.success).toBe(false)
    if (!result.success) {
      expect(result.error.issues.some((i) => i.path.join(".") === "txnId" && i.message === "technician.errors.txnIdRequired")).toBe(true)
    }
  })

  it("rejects transfer with missing description", () => {
    const result = servicePaymentSchema.safeParse({
      method: "transfer",
      txnId: "TXN123",
    })
    expect(result.success).toBe(false)
    if (!result.success) {
      expect(
        result.error.issues.some((i) => i.path.join(".") === "description" && i.message === "technician.errors.paymentDescriptionRequired")
      ).toBe(true)
    }
  })

  it("rejects an invalid method value", () => {
    const result = servicePaymentSchema.safeParse({ method: "cheque" })
    expect(result.success).toBe(false)
  })

  it("AC-upi: accepts UPI (offered on-site when online payments are enabled)", () => {
    expect(servicePaymentSchema.safeParse({ method: "upi" }).success).toBe(true)
  })

  it("AC-required: rejects a missing method (nothing pre-selected on the invoice step)", () => {
    const result = servicePaymentSchema.safeParse({ method: null, txnId: "", description: "" })
    expect(result.success).toBe(false)
    if (!result.success) expect(result.error.issues[0]?.path[0]).toBe("method")
  })

  it("AC-transfer: transfer still needs a reference before the invoice is created", () => {
    expect(servicePaymentSchema.safeParse({ method: "transfer", txnId: "", description: "" }).success).toBe(false)
  })
})

describe("enquiryLeadSchema", () => {
  it("accepts a valid payload with mobile", () => {
    const result = enquiryLeadSchema.safeParse({
      name: "Ravi Kumar",
      mobile: "9876543210",
      enquiryType: "price",
      note: "wants a discount",
    })
    expect(result.success).toBe(true)
  })

  it("accepts an omitted/empty mobile (optional)", () => {
    const result = enquiryLeadSchema.safeParse({
      name: "Ravi Kumar",
      enquiryType: "online",
    })
    expect(result.success).toBe(true)
    const result2 = enquiryLeadSchema.safeParse({
      name: "Ravi Kumar",
      mobile: "",
      enquiryType: "online",
    })
    expect(result2.success).toBe(true)
  })

  it("rejects a name shorter than 2 characters", () => {
    const result = enquiryLeadSchema.safeParse({ name: "R", enquiryType: "price" })
    expect(result.success).toBe(false)
  })

  it("rejects a mobile that doesn't start with 6-9", () => {
    const result = enquiryLeadSchema.safeParse({
      name: "Ravi Kumar",
      mobile: "5876543210",
      enquiryType: "price",
    })
    expect(result.success).toBe(false)
  })

  it("rejects a mobile with the wrong digit count", () => {
    const result = enquiryLeadSchema.safeParse({
      name: "Ravi Kumar",
      mobile: "98765432100",
      enquiryType: "price",
    })
    expect(result.success).toBe(false)
  })

  it("rejects an invalid enquiryType", () => {
    const result = enquiryLeadSchema.safeParse({
      name: "Ravi Kumar",
      enquiryType: "not_a_real_type",
    })
    expect(result.success).toBe(false)
  })
})

// technician stock 1.1 — bug 1: Accept is disabled with a reason until the hand-over can really go.
describe("handoverAcceptBlock", () => {
  const ok = { adminSigned: true, techSign: "data:image/png;base64,x", lines: [{ id: "l1", given: 4, received: 4 }] }

  it("B1 blocks while the office has not signed", () => {
    expect(handoverAcceptBlock({ ...ok, adminSigned: false })).toBe("technician.spareHandover.blockOfficeNotSigned")
  })
  it("blocks a hand-over with no lines", () => {
    expect(handoverAcceptBlock({ ...ok, lines: [] })).toBe("technician.spareHandover.noItems")
  })
  it("blocks received more than given, negative, blank or a fraction", () => {
    for (const received of [5, -1, null, 1.5]) {
      expect(handoverAcceptBlock({ ...ok, lines: [{ id: "l1", given: 4, received }] })).toBe("technician.spareHandover.blockQty")
    }
  })
  it("blocks until the technician signs", () => {
    expect(handoverAcceptBlock({ ...ok, techSign: null })).toBe("technician.errors.signatureRequired")
  })
  it("allows received less than given, including 0 (difference goes to the office)", () => {
    expect(handoverAcceptBlock({ ...ok, lines: [{ id: "l1", given: 4, received: 0 }, { id: "l2", given: 2, received: 1 }] })).toBeNull()
  })
  it("allows the full quantity once both have signed", () => {
    expect(handoverAcceptBlock(ok)).toBeNull()
  })
})

// Technician stock 1.3 — return lines (technician request + office direct entry), same rules as the server.
describe("returnLinesBlock", () => {
  const available = new Map([["spare:s1", 5], ["gift:g1", 1]])
  const line = (patch: Partial<ReturnDraftLine> = {}): ReturnDraftLine => ({ itemKey: "spare:s1", qty: 1, reason: "unused", note: "", photo: null, ...patch })
  const block = (lines: ReturnDraftLine[], sign: string | null = "data:T", signRequired = true) => returnLinesBlock({ lines, available, sign, signRequired })

  it("a valid unused line with a signature passes", () => expect(block([line()])).toBeNull())
  it("no line / no item picked", () => {
    expect(block([])).toBe("technician.returnStock.block.item")
    expect(block([line({ itemKey: "" })])).toBe("technician.returnStock.block.item")
  })
  it("quantity 0 or a fraction is blocked", () => {
    expect(block([line({ qty: 0 })])).toBe("technician.returnStock.block.qty")
    expect(block([line({ qty: 1.5 })])).toBe("technician.returnStock.block.qty")
  })
  it("reason must be chosen", () => expect(block([line({ reason: "" })])).toBe("technician.returnStock.block.reason"))
  it("damaged needs a photo or a note (blank note does not count)", () => {
    expect(block([line({ reason: "damaged", note: "   " })])).toBe("technician.returnStock.block.damaged")
    expect(block([line({ reason: "damaged", note: "cracked" })])).toBeNull()
    expect(block([line({ reason: "damaged", photo: "data:P" })])).toBeNull()
  })
  it("same item + reason twice is blocked; same item as unused + damaged is fine", () => {
    expect(block([line(), line()])).toBe("technician.returnStock.block.duplicate")
    expect(block([line({ qty: 2 }), line({ reason: "damaged", note: "x", qty: 3 })])).toBeNull()
  })
  it("over-return: unused + damaged of one item summed against what is free (5)", () => {
    expect(block([line({ qty: 3 }), line({ reason: "damaged", note: "x", qty: 3 })])).toBe("technician.returnStock.block.overHeld")
    expect(block([line({ itemKey: "spare:none", qty: 1 })])).toBe("technician.returnStock.block.overHeld")
  })
  it("note over 1000 characters is blocked", () => expect(block([line({ note: "x".repeat(1001) })])).toBe("technician.returnStock.block.noteTooLong"))
  it("technician must sign; office direct entry needs no signature", () => {
    expect(block([line()], null)).toBe("technician.errors.signatureRequired")
    expect(block([line()], null, false)).toBeNull()
  })
  // [tester] edge cases
  it("an item no longer in his stock (not in the free map) is blocked as over-return", () =>
    expect(block([line({ itemKey: "product:gone" })])).toBe("technician.returnStock.block.overHeld"))
  it("damaged with a photo and no note passes (photo OR note rule)", () =>
    expect(block([line({ reason: "damaged", photo: "data:image/jpeg;base64,P" })])).toBeNull())
  it("exactly what is free passes; one more is blocked (gift 1 free)", () => {
    expect(block([line({ itemKey: "gift:g1", qty: 1 })])).toBeNull()
    expect(block([line({ itemKey: "gift:g1", qty: 2 })])).toBe("technician.returnStock.block.overHeld")
  })
})
