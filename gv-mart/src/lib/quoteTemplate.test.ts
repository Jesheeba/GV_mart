import { describe, expect, it } from "vitest"
import { lineDetailsFromProduct, mentionsAdvance, parseAdvance, parsePositive, readQuoteTemplate, resolveAdvance, resolveTerms, type QuoteClause } from "./quoteTemplate"

const clause = (kind: QuoteClause["kind"], body: string, title = kind as string): QuoteClause => ({ kind, title, body })

describe("quote-templates", () => {
  it("no template: product adds with description only, or nothing", () => {
    expect(readQuoteTemplate(undefined)).toEqual({ specs: [], inclusions: [], exclusions: [], clauses: [], advance: null })
    expect(lineDetailsFromProduct({ description: " " })).toEqual({ specs: [], inclusions: [], exclusions: [], clauses: [] })
  })
  it("AC1: picking a product fills its specs, without the advance and without any price", () => {
    const d = lineDetailsFromProduct({ description: "Softener", quote_template: { specs: [{ text: "Tank", qty: 1 }, { text: "Resin 25 L" }], advance: { type: "percent", value: 40 } } })
    expect(d).toEqual({ description: "Softener", specs: [{ text: "Tank", qty: 1 }, { text: "Resin 25 L" }], inclusions: [], exclusions: [], clauses: [] })
  })
  it("AC2: a product clause overrides the default for that product only", () => {
    const terms = [clause("payment", "p"), clause("delivery", "3 days", "Delivery")]
    const softener = { name: "RO Water Softener 50 L", clauses: [clause("delivery", "7 days", "Delivery")] }
    expect(resolveTerms(terms, [softener, { name: "Filter" }])).toEqual([...terms, clause("delivery", "7 days", "Delivery (RO Water Softener 50 L)")])
    expect(resolveTerms(terms, [softener]).map((c) => c.body)).toEqual(["p", "7 days"])
    expect(resolveTerms(terms, [])).toEqual(terms)
  })
  it("'other' clauses never replace each other", () => {
    expect(resolveTerms([clause("other", "a")], [{ name: "X", clauses: [clause("other", "b")] }]).map((c) => c.body)).toEqual(["a", "b"])
  })
  it("advance: product beats default, the larger amount in rupees wins and is flagged", () => {
    const pct = { type: "percent", value: 40 } as const
    const amt = { type: "amount", value: 10000 } as const
    expect(resolveAdvance([null], pct, 46000)).toEqual({ advance: pct, conflict: false })
    expect(resolveAdvance([amt, pct], null, 46000)).toEqual({ advance: pct, conflict: true })
    expect(resolveAdvance([amt, pct], null, 20000)).toEqual({ advance: amt, conflict: true })
    expect(resolveAdvance([pct, pct], null, 46000).conflict).toBe(false)
  })
  it("advance boxes: empty, half filled, out of range", () => {
    expect(parseAdvance("", "")).toBeNull()
    expect(parseAdvance("percent", "40")).toEqual({ type: "percent", value: 40 })
    for (const [t, v] of [["percent", ""], ["", "40"], ["percent", "101"], ["amount", "0"], ["amount", "-1"], ["amount", "x"]]) expect(parseAdvance(t, v)).toBe("invalid")
    expect(parsePositive(" ")).toBeNull()
    expect(parsePositive("0")).toBeNaN()
  })
  it("finds clauses that need an advance", () => {
    expect(mentionsAdvance("Balance {balance} on installation")).toBe(true)
    expect(mentionsAdvance("Within 3 days")).toBe(false)
  })
})
