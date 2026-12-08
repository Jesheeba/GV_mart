import { describe, expect, it } from "vitest"
import en from "@/lib/i18n/en.json"
import ta from "@/lib/i18n/ta.json"
import { cleanSerial, lineSerials, needsSerialQuestion, serialCount, serialProblems, serialsComplete, serialsPayload, type CartProductLine, type SaleCartState } from "./types"

const line = (over: Partial<CartProductLine> = {}): CartProductLine => ({
  productId: "p", name: "RO", brandName: "B", modelName: "M", category: "ro", price: 100, qty: 1,
  warranty: true, warrantyMonths: 12, installation: false, ...over,
})
const cart = (over: Partial<SaleCartState> = {}): SaleCartState => ({ productLines: [], spareLines: [], amc: null, ...over })

describe("AC6 serial question: when it is asked", () => {
  it("hidden for a spare-only cart and for products without warranty", () => {
    expect(needsSerialQuestion(cart({ spareLines: [{ spareId: "s", name: "S", price: 1, qty: 1 }] }))).toBe(false)
    expect(needsSerialQuestion(cart({ productLines: [line({ warranty: false })] }))).toBe(false)
    expect(serialsComplete(cart({ productLines: [line({ warranty: false })] }))).toBe(true)
  })
  it("asked when any product has warranty; Not set blocks Next", () => {
    const c = cart({ productLines: [line({ warranty: false }), line()] })
    expect(needsSerialQuestion(c)).toBe(true)
    expect(serialsComplete(c)).toBe(false)
    expect(serialsComplete({ ...c, serialsAnswer: "no" })).toBe(true)
    expect(serialsComplete({ ...c, serialsAnswer: "yes" })).toBe(true) // blank boxes allowed (add later)
  })
})

describe("AC6 serial boxes follow qty", () => {
  it("one box per unit; qty grows keeps typed, shrinks hides extras", () => {
    expect(lineSerials(line({ qty: 3, serials: ["A1"] }))).toEqual(["A1", "", ""])
    expect(lineSerials(line({ qty: 1, serials: ["A1", "A2"] }))).toEqual(["A1"])
  })
  it("no boxes without warranty", () => {
    expect(lineSerials(line({ warranty: false, qty: 2, serials: ["A1"] }))).toEqual([])
  })
})

describe("AC2 payload sent to create_sale", () => {
  it("[A1, blank, A3] keeps the gap so unit 2 gets no serial; scanner whitespace trimmed", () => {
    const c = cart({ serialsAnswer: "yes", productLines: [line({ qty: 3, serials: [" A1\r\n", "", "A3\t"] })] })
    expect(serialsPayload(c, 0)).toEqual(["A1", "", "A3"])
  })
  it("nothing sent when the answer is No, all blank, no warranty, or qty shrank past them", () => {
    expect(serialsPayload(cart({ serialsAnswer: "no", productLines: [line({ serials: ["A1"] })] }), 0)).toBeNull()
    expect(serialsPayload(cart({ serialsAnswer: "yes", productLines: [line({ qty: 2, serials: ["", " "] })] }), 0)).toBeNull()
    expect(serialsPayload(cart({ serialsAnswer: "yes", productLines: [line({ warranty: false, serials: ["A1"] })] }), 0)).toBeNull()
    expect(serialsPayload(cart({ serialsAnswer: "yes", productLines: [line({ qty: 1, serials: ["", "A2"] })] }), 0)).toBeNull()
  })
  it("never sends more serials than qty (create_sale refuses that)", () => {
    const p = serialsPayload(cart({ serialsAnswer: "yes", productLines: [line({ qty: 2, serials: ["A", "B", "C"] })] }), 0)
    expect(p).toEqual(["A", "B"])
  })
})

describe("AC3/AC5 serial checks in the cart", () => {
  it("duplicate across lines, any case, names the serial and blocks Next", () => {
    const c = cart({ serialsAnswer: "yes", productLines: [line({ serials: ["ab12"] }), line({ productId: "q", qty: 2, serials: ["X", " AB12 "] })] })
    expect(serialProblems(c)).toEqual({ "1:1": { kind: "duplicate", serial: "AB12" } })
    expect(serialsComplete(c)).toBe(false)
  })
  it("65 characters is too long, 64 is fine", () => {
    const ok = cart({ serialsAnswer: "yes", productLines: [line({ serials: ["x".repeat(64)] })] })
    const long = cart({ serialsAnswer: "yes", productLines: [line({ serials: ["x".repeat(65)] })] })
    expect(serialsComplete(ok)).toBe(true)
    expect(serialProblems(long)["0:0"]?.kind).toBe("tooLong")
  })
  it("control character inside the serial is refused", () => {
    const c = cart({ serialsAnswer: "yes", productLines: [line({ serials: ["A\u0007B"] })] })
    expect(serialProblems(c)["0:0"]?.kind).toBe("invalid")
  })
  it("typed serials are ignored once the answer is No", () => {
    const c = cart({ serialsAnswer: "no", productLines: [line({ qty: 2, serials: ["A", "A"] })] })
    expect(serialsComplete(c)).toBe(true)
  })
  it("cleanSerial trims only spaces, tabs and line breaks at the ends (same as the DB)", () => {
    expect(cleanSerial(" \tA B\r\n")).toBe("A B")
  })
})

describe("AC6 review step count", () => {
  it("2 of 3 entered across warranty lines only", () => {
    const c = cart({ serialsAnswer: "yes", productLines: [line({ qty: 2, serials: ["A", ""] }), line({ productId: "q", serials: ["B"] }), line({ productId: "r", warranty: false, qty: 5 })] })
    expect(serialCount(c)).toEqual({ entered: 2, total: 3 })
  })
})

describe("serial i18n keys exist in en and ta", () => {
  it.each([en, ta])("sales.serials keys", (dict) => {
    const s = (dict as { sales: { serials: Record<string, unknown> } }).sales.serials
    for (const k of ["question", "answerRequired", "hint", "laterNote", "unitLabel", "reviewCount"]) expect(s[k]).toBeTruthy()
    expect(Object.keys(s.errors as object).sort()).toEqual(["duplicate", "invalid", "tooLong"])
  })
})
