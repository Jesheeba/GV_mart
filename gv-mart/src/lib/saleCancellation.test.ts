import { describe, expect, it } from "vitest"
import { creditNoteNo, deductionLineError, fromDeductions, refundNeedsReference, refundPreview, returnedItemState, toDeductions } from "./saleCancellation"

// build-docs/features/sale-cancellation.md — acceptance criteria mirrored on the screen (the DB enforces the same).
describe("sale cancellation: deduction lines (AC1)", () => {
  it("AC1 a line needs a type, an amount above 0 (paise at most) and a note", () => {
    expect(deductionLineError({ type: "", amount: "100", note: "x" })).toBe("saleCancel.errors.deductionType")
    expect(deductionLineError({ type: "usage", amount: "", note: "x" })).toBe("saleCancel.errors.deductionAmount")
    expect(deductionLineError({ type: "usage", amount: "0", note: "x" })).toBe("saleCancel.errors.deductionAmount")
    expect(deductionLineError({ type: "usage", amount: "-5", note: "x" })).toBe("saleCancel.errors.deductionAmount")
    expect(deductionLineError({ type: "usage", amount: "abc", note: "x" })).toBe("saleCancel.errors.deductionAmount")
    expect(deductionLineError({ type: "usage", amount: "10.005", note: "x" })).toBe("saleCancel.errors.deductionAmount")
    expect(deductionLineError({ type: "usage", amount: "100", note: "   " })).toBe("saleCancel.errors.deductionNote")
    expect(deductionLineError({ type: "usage", amount: "100", note: "x".repeat(201) })).toBe("saleCancel.errors.deductionNoteLong")
    expect(deductionLineError({ type: "delivery_travel", amount: "499.50", note: "Two trips" })).toBeNull()
  })

  it("AC1 toDeductions trims notes and refuses any bad line or more than 10 lines", () => {
    expect(toDeductions([{ type: "usage", amount: "2000", note: " Used 1 month " }])).toEqual([{ type: "usage", amount: 2000, note: "Used 1 month" }])
    expect(toDeductions([{ type: "usage", amount: "2000", note: "ok" }, { type: "", amount: "1", note: "x" }])).toBeNull()
    expect(toDeductions(Array.from({ length: 11 }, () => ({ type: "other" as const, amount: "1", note: "x" })))).toBeNull()
    expect(toDeductions([])).toEqual([])
  })

  it("edge: proposed deductions from the server load back into the form; junk is ignored", () => {
    expect(fromDeductions([{ type: "usage", amount: 2000, note: "Used" }])).toEqual([{ type: "usage", amount: "2000", note: "Used" }])
    expect(fromDeductions([{ type: "weird", amount: 1, note: "x" }, null])).toEqual([{ type: "", amount: "1", note: "x" }])
    expect(fromDeductions(null)).toEqual([])
  })
})

describe("sale cancellation: refund preview (AC3)", () => {
  it("AC3 owner's example: ₹20,000 paid, usage 2,000 + travel 500 → refund 17,500, credit 17,500", () => {
    expect(refundPreview(20000, 20000, [{ amount: 2000 }, { amount: 500 }])).toEqual({ deductionTotal: 2500, refund: 17500, writtenOff: 0, credit: 17500, overCap: false })
  })
  it("AC3 part-paid: 3,000 of 11,800 paid, 500 kept → refund 2,500, written off 8,800, credit 11,300", () => {
    expect(refundPreview(11800, 3000, [{ amount: 500 }])).toEqual({ deductionTotal: 500, refund: 2500, writtenOff: 8800, credit: 11300, overCap: false })
  })
  it("AC3 deductions above the amount paid are flagged (cap) and never make a negative refund", () => {
    const p = refundPreview(11800, 3000, [{ amount: 3500 }])
    expect(p.overCap).toBe(true)
    expect(p.refund).toBe(0)
  })
  it("edge: unpaid bill → nothing to refund, everything written off", () => {
    expect(refundPreview(5000, 0, [])).toEqual({ deductionTotal: 0, refund: 0, writtenOff: 5000, credit: 5000, overCap: false })
  })
  it("edge: paise add up exactly (no floating point drift)", () => {
    expect(refundPreview(0.3, 0.3, [{ amount: 0.1 }, { amount: 0.2 }]).refund).toBe(0)
  })
})

describe("sale cancellation: refund reference, credit note, returned item state", () => {
  it("AC2 every non-cash refund needs a reference", () => {
    expect(refundNeedsReference("cash")).toBe(false)
    expect(refundNeedsReference("transfer")).toBe(true)
    expect(refundNeedsReference("upi")).toBe(true)
    expect(refundNeedsReference(null)).toBe(false)
  })
  it("AC3 credit note numbers are CN-0001 style", () => {
    expect(creditNoteNo(1)).toBe("CN-0001")
    expect(creditNoteNo(12345)).toBe("CN-12345")
    expect(creditNoteNo(null)).toBe("—")
  })
  it("AC5/AC10 returned item state follows the returns row", () => {
    const base = { status: "approved", collected_at: null, stock_action: null, restocked_at: null }
    expect(returnedItemState(base)).toBe("awaitingPickup")
    expect(returnedItemState({ ...base, collected_at: "t" })).toBe("toDecide")
    expect(returnedItemState({ ...base, collected_at: "t", stock_action: "service" })).toBe("inService")
    expect(returnedItemState({ ...base, status: "completed", collected_at: "t", stock_action: "restock", restocked_at: "t" })).toBe("inStock")
    expect(returnedItemState({ ...base, status: "rejected", collected_at: "t", stock_action: "service" })).toBe("scrapped")
  })
})

describe("sale cancellation: server messages", () => {
  it("edge: the RPC name prefix is stripped so people read just the reason", async () => {
    const { rpcMessage } = await import("./saleCancellation")
    expect(rpcMessage(new Error("approve_sale_cancellation: cheque #000777 is not cleared yet — mark it cleared or bounced first, then approve"), "x")).toBe(
      "cheque #000777 is not cleared yet — mark it cleared or bounced first, then approve"
    )
    expect(rpcMessage({ message: "sale cancellation: this sale is already cancelled" }, "x")).toBe("this sale is already cancelled")
    expect(rpcMessage(null, "fallback")).toBe("fallback")
  })
})

describe("sale cancellation: card and cheque refunds (follow-up 2026-12-02)", () => {
  it("card and cheque refunds need their reference (machine ref / cheque no.)", () => {
    expect(refundNeedsReference("card")).toBe(true)
    expect(refundNeedsReference("cheque")).toBe(true)
  })
  it("every refund method has a label and a reference label in English and Tamil", async () => {
    const en = (await import("@/lib/i18n/en.json")).default as unknown as Record<string, Record<string, Record<string, string>>>
    const ta = (await import("@/lib/i18n/ta.json")).default as unknown as Record<string, Record<string, Record<string, string>>>
    for (const lang of [en, ta]) {
      for (const m of ["cash", "transfer", "upi", "card", "cheque"]) expect(lang.sales.payment[m], m).toBeTruthy()
      for (const m of ["transfer", "upi", "card", "cheque"]) expect((lang.saleCancel.refundReferenceBy as unknown as Record<string, string>)[m], m).toBeTruthy()
    }
  })
})
