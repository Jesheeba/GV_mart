import { describe, expect, it } from "vitest"
import { addCatalogLine, cartItems, draftFromQuotation, emptyDraft, lineSuggestions, newLine, printParts, quoteContent, quoteFigures, quoteProblem, removeLine, type QuoteContext, type QuoteDraft } from "./quoteBuilder"
import type { QuotationDetail } from "@/services/quotations"

const softener = { id: "p1", name: "Softener", description: "Hard water", quote_template: { specs: [{ text: "Tank", qty: 1 }], inclusions: ["Fitting", "Transport"], exclusions: ["Plumbing"], clauses: [{ kind: "delivery", title: "Delivery", body: "7 days" }], advance: { type: "percent", value: 40 } } }
const stand = { id: "p2", name: "Stand", description: null, quote_template: { inclusions: ["Transport"], advance: { type: "amount", value: 500 } } }
const ctx = (o: Partial<QuoteContext> = {}): QuoteContext => ({
  prices: new Map([["product:p1", 48000], ["product:p2", 1500]]), products: [softener, stand], defaultAdvance: null,
  discount: { enabled: false, amount: "", reason: "" }, maxPercent: 10, gst: { rate: 18, inclusive: true }, ...o,
})
const add = (d: QuoteDraft, p: typeof softener | typeof stand) => addCatalogLine(d, { itemType: "product", itemId: p.id, name: p.name }, p as typeof softener)
const withPrice = (d: QuoteDraft, price: string): QuoteDraft => ({ ...d, lines: d.lines.map((l, i) => (i ? l : { ...l, price })) })
const problem = (d: QuoteDraft, c = ctx()) => quoteProblem(d, quoteFigures(d, c))?.key ?? null
const base = add(emptyDraft([]), softener)

describe("quote-builder-editor", () => {
  it("picking a product fills its template; picking it again only raises the quantity and leaves edited specs", () => {
    expect(base.lines[0]).toMatchObject({ price: null, description: "Hard water", specs: [{ text: "Tank", qty: "1" }], qty: 1 })
    expect(base.inclusions.map((r) => r.text)).toEqual(["Fitting", "Transport"])
    const edited = { ...base, lines: [{ ...base.lines[0], specs: [] }] }
    expect(add(edited, softener).lines).toMatchObject([{ qty: 2, specs: [] }])
  })
  it("removing a product takes only its own untouched inclusions away", () => {
    const two = add(base, stand)
    const typed = { ...two, inclusions: [...two.inclusions, { text: "Typed", qty: "" }] }
    expect(removeLine(typed, two.lines[0].key, [softener, stand]).inclusions.map((r) => r.text)).toEqual(["Transport", "Typed"])
  })
  it("untouched price follows the catalogue and is not sent; a typed one is", () => {
    expect(cartItems(base)[0].price).toBeUndefined()
    expect(quoteFigures(base, ctx()).subtotal).toBe(48000)
    expect(cartItems(withPrice(base, "46000"))[0].price).toBe(46000)
  })
  it("price cut and discount share the limit; raising a price is free", () => {
    const f = quoteFigures(withPrice(base, "46000"), ctx({ discount: { enabled: true, amount: "2800", reason: "x" } }))
    expect(f).toMatchObject({ cut: 2000, limitUsed: 4800, limitMax: 4800, discountProblem: null })
    expect(problem(withPrice(base, "46000"), ctx({ discount: { enabled: true, amount: "2801", reason: "x" } }))).toBe("quotations.builder.errorLimit")
    expect(problem(withPrice(base, "50000"))).toBeNull()
    expect(problem(base, ctx({ discount: { enabled: true, amount: "-5", reason: "x" } }))).toBe("quotations.discount.errorNegative")
    expect(problem(base, ctx({ discount: { enabled: true, amount: "5", reason: " " } }))).toBe("quotations.discount.errorReason")
    expect(problem(withPrice(base, "46000"))).toBeNull()
  })
  it("a saved line keeps the catalogue price it was quoted against", () => {
    const d = { ...base, lines: [{ ...base.lines[0], id: "l1", price: "46000", savedCatalogPrice: 47000 }] }
    expect(quoteFigures(d, ctx()).cut).toBe(1000)
  })
  it("AC4: advance 40% of 46,000 is 18,400, balance 27,600", () => {
    const f = quoteFigures(withPrice(base, "46000"), ctx())
    expect(f.advance).toEqual({ type: "percent", value: 40 })
    expect(printParts([], quoteContent(base, f), f.payable, String).advance).toEqual({ amount: 18400, balance: 27600 })
  })
  it("two products with different advances: larger ₹ and a note, until staff choose", () => {
    const two = add(base, stand)
    expect(quoteFigures(two, ctx())).toMatchObject({ advance: { type: "percent", value: 40 }, advanceConflict: true })
    expect(quoteFigures({ ...two, advance: { type: "", value: "" } }, ctx())).toMatchObject({ advance: null, advanceConflict: false })
  })
  it("blocks: nothing on the quote, bad price, extra without quantity, advance above the total, unset advance in a term, half a term", () => {
    expect(problem(emptyDraft([]))).toBe("quotations.builder.errorNoItems")
    for (const p of ["", "0", "-1", "abc"]) expect(problem(withPrice(base, p))).toBe("quotations.builder.errorPrice")
    expect(problem({ ...base, lines: [{ ...base.lines[0], extras: [{ text: "Salt", qty: "" }] }] })).toBe("quotations.builder.errorExtra")
    expect(problem({ ...base, lines: [{ ...base.lines[0], specs: [{ text: "", qty: "2" }] }] })).toBe("quotations.builder.errorSpec")
    expect(problem({ ...base, advance: { type: "amount", value: "48001" } })).toBe("quotations.builder.errorAdvanceTooHigh")
    const term = (body: string) => ({ ...base, advance: { type: "", value: "" }, terms: [{ kind: "payment" as const, title: "Payment", body }] })
    expect(problem(term("{advance} now"))).toBe("quotations.builder.errorNoAdvance")
    expect(problem({ ...term("{advance} now"), show: { ...base.show, terms: false } })).toBeNull()
    expect(problem(term(" "))).toBe("quoteTemplate.errors.clause")
  })
  it("a price of 0 is fine only when the catalogue says 0", () => {
    const free = ctx({ prices: new Map([["product:p1", 0]]) })
    expect(problem({ ...base, advance: { type: "", value: "" } }, free)).toBeNull()
  })
  it("AC5: a saved quote opens and saves back unchanged, hidden blocks included", () => {
    const content = { inclusions: ["A"], exclusions: [], terms: [{ kind: "other", title: "T", body: "B" }], advance: { type: "amount", value: 100 }, show: { inclusions: false, exclusions: true, terms: true, advance: false } }
    const details = { description: "D", specs: [{ text: "S" }, { text: "S2", qty: 2 }], extras: [{ text: "E", qty: 3 }], clauses: [], show: { description: false, specs: true } }
    const q = { content, quotation_items: [{ id: "l1", item_type: "product", item_id: null, itemName: "Own", qty: 2, price: 900, catalog_price: null, details }] } as unknown as QuotationDetail
    const d = draftFromQuotation(q)
    expect(quoteContent(d, quoteFigures(d, ctx()))).toEqual(content)
    expect(cartItems(d)).toEqual([{ itemType: "product", itemId: null, qty: 2, id: "l1", name: "Own", price: 900, details }])
  })
  it("print AC1: hidden or empty blocks come back empty", () => {
    const content = { inclusions: ["A"], exclusions: ["B"], terms: [{ kind: "other" as const, title: "", body: "x" }], advance: { type: "percent" as const, value: 50 }, show: { inclusions: false, exclusions: true, terms: false, advance: false } }
    expect(printParts([], content, 100, String)).toEqual({ advance: null, inclusions: [], exclusions: ["B"], terms: [] })
    expect(printParts([], {}, 100, String)).toEqual({ advance: null, inclusions: [], exclusions: [], terms: [] })
  })
  it("print: amounts are filled into terms, and a product's own term names the product", () => {
    const parts = printParts([{ name: "Softener", details: { clauses: [{ kind: "delivery", title: "Delivery", body: "7 days" }] } }], { terms: [{ kind: "payment", title: "Payment", body: "{advance} now, {balance} later" }, { kind: "delivery", title: "Delivery", body: "3 days" }], advance: { type: "percent", value: 40 } }, 1000, (n) => `₹${n}`)
    expect(parts.terms).toEqual([{ title: "Payment", body: "₹400 now, ₹600 later" }, { title: "Delivery (Softener)", body: "7 days" }])
  })
  it("quote-only line: price counts towards the total, never towards the limit", () => {
    const d = { ...emptyDraft([]), lines: [newLine({ itemType: "product", itemId: null, name: "Custom", price: "1400" })] }
    expect(quoteFigures(d, ctx())).toMatchObject({ subtotal: 1400, cut: 0 })
    expect(problem(d)).toBeNull()
  })
})

describe("quote-pick-list", () => {
  const past = [{ inclusions: ["Installation", "fitting "], exclusions: ["Civil work"] }, { inclusions: ["Installation"], exclusions: ["Transport"] }, {}]
  const empty = emptyDraft([])
  it("AC1: own lines first, most used first, then the other box's, each once whatever its case", () => {
    expect(lineSuggestions("inclusions", [softener, stand], past, empty)).toEqual([
      ...["Fitting", "Transport", "Installation"].map((text) => ({ text, other: false })),
      ...["Plumbing", "Civil work"].map((text) => ({ text, other: true })),
    ])
    expect(lineSuggestions("exclusions", [softener], past, empty).map((s) => s.text)).toEqual(["Plumbing", "Civil work", "Transport", "Fitting", "Installation"])
  })
  it("AC2: a line already in either box is not offered", () => {
    const d = { inclusions: [{ text: " installation", qty: "" }], exclusions: [{ text: "Civil work", qty: "" }] }
    expect(lineSuggestions("inclusions", [], past, d).map((s) => s.text)).toEqual(["fitting", "Transport"])
  })
  it("nothing saved yet: no suggestions", () => {
    expect(lineSuggestions("inclusions", [{ quote_template: undefined }], [], empty)).toEqual([])
  })
})
