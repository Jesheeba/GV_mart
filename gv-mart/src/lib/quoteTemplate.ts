import type { Json } from "@/types/database"

// quote-templates: what a product brings onto a quotation, and which wording wins.
// The server (_clean_quote_content) checks the same shapes and limits again on save.

export const CLAUSE_KINDS = ["payment", "delivery", "warranty", "other"] as const
export type ClauseKind = (typeof CLAUSE_KINDS)[number]
export type QuoteClause = { kind: ClauseKind; title: string; body: string }
export type QuoteAdvance = { type: "percent" | "amount"; value: number }
export type SpecRow = { text: string; qty?: number }
export type QuoteTemplate = {
  specs: SpecRow[]
  inclusions: string[]
  exclusions: string[]
  clauses: QuoteClause[]
  advance: QuoteAdvance | null
}

/** Reads the stored template; anything missing becomes empty. */
export function readQuoteTemplate(json: Json | undefined): QuoteTemplate {
  const t = (json ?? {}) as Partial<QuoteTemplate>
  return { specs: t.specs ?? [], inclusions: t.inclusions ?? [], exclusions: t.exclusions ?? [], clauses: t.clauses ?? [], advance: t.advance ?? null }
}

/** Typed quantity / advance box → number, null when blank, NaN when not above 0. */
export function parsePositive(raw: string): number | null {
  if (!raw.trim()) return null
  const n = Number(raw)
  return Number.isFinite(n) && n > 0 ? n : NaN
}

/** The two advance boxes → an advance, null when both are empty, "invalid" when half filled or out of range. */
export function parseAdvance(type: string, value: string): QuoteAdvance | null | "invalid" {
  const n = parsePositive(value)
  if (!type && n === null) return null
  if ((type !== "percent" && type !== "amount") || n === null || Number.isNaN(n) || (type === "percent" && n > 100)) return "invalid"
  return { type, value: Math.round(n * 100) / 100 }
}

/** What is copied onto the quotation line when the product is added. No price: specs carry text and quantity only. */
export function lineDetailsFromProduct(product: { description: string | null; quote_template?: Json }) {
  const { specs, inclusions, exclusions, clauses } = readQuoteTemplate(product.quote_template)
  return { ...(product.description?.trim() ? { description: product.description.trim() } : {}), specs, inclusions, exclusions, clauses }
}

/**
 * The terms to print. A product's clause replaces the quote's clause of the same kind for that product and carries the
 * product's name; the quote's clause still prints while any line has none of its own. "Other" clauses never replace each
 * other: two of them can be about different things.
 */
export function resolveTerms(quoteTerms: QuoteClause[], lines: { name: string; clauses?: QuoteClause[] }[]): QuoteClause[] {
  const replaced = (kind: ClauseKind) => kind !== "other" && lines.length > 0 && lines.every((l) => l.clauses?.some((c) => c.kind === kind))
  return [
    ...quoteTerms.filter((c) => !replaced(c.kind)),
    ...lines.flatMap((l) => (l.clauses ?? []).map((c) => ({ ...c, title: c.title ? `${c.title} (${l.name})` : l.name }))),
  ]
}

export const advanceAmount = (a: QuoteAdvance, payable: number) =>
  a.type === "amount" ? a.value : Math.round(payable * a.value) / 100

/** One advance per quote: the products' largest in ₹, else the organisation's default. `conflict` = products disagree. */
export function resolveAdvance(productAdvances: (QuoteAdvance | null)[], fallback: QuoteAdvance | null, payable: number) {
  const asked = productAdvances.filter((a): a is QuoteAdvance => a !== null).sort((a, b) => advanceAmount(b, payable) - advanceAmount(a, payable))
  if (!asked.length) return { advance: fallback, conflict: false }
  return { advance: asked[0], conflict: advanceAmount(asked[0], payable) !== advanceAmount(asked[asked.length - 1], payable) }
}

/** True when a clause prints the advance or balance, so an advance must be set. */
export const mentionsAdvance = (body: string) => /\{(advance|balance)\}/.test(body)
