import type { DraftRow } from "@/components/shared/QuoteRowsEditor"
import type { ClauseDraft } from "@/components/shared/QuoteClausesEditor"
import type { AdvanceDraft } from "@/components/shared/QuoteAdvanceField"
import { billBreakdown } from "@/lib/sale-calc"
import { maxQuotationDiscount, quotationDiscountProblem, type DiscountProblem } from "@/lib/quotationDiscount"
import {
  advanceAmount, lineDetailsFromProduct, mentionsAdvance, parseAdvance, parsePositive, readQuoteTemplate, resolveAdvance, resolveTerms,
  type QuoteAdvance, type QuoteClause, type SpecRow,
} from "@/lib/quoteTemplate"
import type { QuotationCartItem, QuotationDetail } from "@/services/quotations"
import type { Enums, Json } from "@/types/database"

// quote-builder-editor: the editor's state and its maths. The server repeats every check on save.

/** quotation_items.details / quotations.content as stored (20270321100000). Every key may be missing on an old quote. */
export type LineDetails = {
  description?: string
  specs?: SpecRow[]
  extras?: { text: string; qty: number }[]
  inclusions?: string[]
  exclusions?: string[]
  clauses?: QuoteClause[]
  show?: { description?: boolean; specs?: boolean }
}
export type QuoteContent = {
  inclusions?: string[]
  exclusions?: string[]
  terms?: QuoteClause[]
  advance?: QuoteAdvance
  show?: { inclusions?: boolean; exclusions?: boolean; terms?: boolean; advance?: boolean }
}

export type DraftLine = {
  key: string
  /** saved line id */
  id?: string
  itemType: Enums<"item_type">
  /** null = only on this quote */
  itemId: string | null
  name: string
  qty: number
  /** null = the catalogue price, whatever it is when saved */
  price: string | null
  /** catalogue price stamped when a saved line was added; the server keeps using it */
  savedCatalogPrice?: number | null
  description: string
  specs: DraftRow[]
  extras: DraftRow[]
  clauses: ClauseDraft[]
  show: { description: boolean; specs: boolean }
}
export type QuoteDraft = {
  lines: DraftLine[]
  inclusions: DraftRow[]
  exclusions: DraftRow[]
  terms: ClauseDraft[]
  /** null = not touched: follows the products, else the default from Settings */
  advance: AdvanceDraft | null
  show: { inclusions: boolean; exclusions: boolean; terms: boolean; advance: boolean }
}
export type CatalogProduct = { id: string; name: string; description: string | null; quote_template?: Json }
export type Problem = { key: string; params?: Record<string, string | number> }

const round2 = (n: number) => Math.round(n * 100) / 100
const row = (text: string, qty?: number): DraftRow => ({ text, qty: qty == null ? "" : String(qty) })
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()
const addTexts = (rows: DraftRow[], texts: string[]) => [...rows, ...texts.filter((x) => !rows.some((r) => same(r.text, x))).map((x) => row(x))]
export const catalogKey = (type: string, id: string) => `${type}:${id}`

export const emptyDraft = (terms: QuoteClause[]): QuoteDraft => ({
  lines: [], inclusions: [], exclusions: [], terms, advance: null, show: { inclusions: true, exclusions: true, terms: true, advance: true },
})

export function newLine(line: Pick<DraftLine, "itemType" | "itemId" | "name"> & Partial<DraftLine>): DraftLine {
  return { key: crypto.randomUUID(), qty: 1, price: null, description: "", specs: [], extras: [], clauses: [], show: { description: true, specs: true }, ...line }
}

/** Saved quote → editor. */
export function draftFromQuotation(q: Pick<QuotationDetail, "content" | "quotation_items">): QuoteDraft {
  const c = (q.content ?? {}) as QuoteContent
  const details = q.quotation_items.map((it) => (it.details ?? {}) as LineDetails)
  return {
    lines: q.quotation_items.map((it, i) => {
      const d = details[i]
      return newLine({
        key: it.id, id: it.id, itemType: it.item_type, itemId: it.item_id, name: it.itemName, qty: it.qty,
        price: String(Number(it.price)), savedCatalogPrice: it.catalog_price == null ? null : Number(it.catalog_price),
        description: d.description ?? "", specs: (d.specs ?? []).map((s) => row(s.text, s.qty)), extras: (d.extras ?? []).map((s) => row(s.text, s.qty)),
        clauses: d.clauses ?? [], show: { description: d.show?.description !== false, specs: d.show?.specs !== false },
      })
    }),
    inclusions: addTexts((c.inclusions ?? []).map((x) => row(x)), details.flatMap((d) => d.inclusions ?? [])),
    exclusions: addTexts((c.exclusions ?? []).map((x) => row(x)), details.flatMap((d) => d.exclusions ?? [])),
    terms: c.terms ?? [],
    advance: c.advance ? { type: c.advance.type, value: String(c.advance.value) } : { type: "", value: "" },
    show: { inclusions: c.show?.inclusions !== false, exclusions: c.show?.exclusions !== false, terms: c.show?.terms !== false, advance: c.show?.advance !== false },
  }
}

/** Adds a catalogue item with its template. An item already on the quote gets a higher quantity; its edited text is left alone. */
export function addCatalogLine(draft: QuoteDraft, item: { itemType: Enums<"item_type">; itemId: string; name: string; qty?: number }, product?: CatalogProduct): QuoteDraft {
  const qty = item.qty ?? 1
  if (draft.lines.some((l) => l.itemType === item.itemType && l.itemId === item.itemId)) {
    return { ...draft, lines: draft.lines.map((l) => (l.itemType === item.itemType && l.itemId === item.itemId ? { ...l, qty: l.qty + qty } : l)) }
  }
  const d = lineDetailsFromProduct(product ?? { description: null })
  return {
    ...draft,
    lines: [...draft.lines, newLine({ ...item, qty, description: d.description ?? "", specs: d.specs.map((s) => row(s.text, s.qty)), clauses: d.clauses })],
    inclusions: addTexts(draft.inclusions, d.inclusions),
    exclusions: addTexts(draft.exclusions, d.exclusions),
  }
}

/** Removes a line, and the inclusions/exclusions only that product's template brought in (unless reworded). */
export function removeLine(draft: QuoteDraft, key: string, products: CatalogProduct[]): QuoteDraft {
  const gone = draft.lines.find((l) => l.key === key)
  const lines = draft.lines.filter((l) => l.key !== key)
  const template = (l: DraftLine | undefined) => readQuoteTemplate(l?.itemType === "product" ? products.find((p) => p.id === l.itemId)?.quote_template : undefined)
  const keep = (field: "inclusions" | "exclusions") => {
    const still = lines.flatMap((l) => template(l)[field])
    const drop = template(gone)[field].filter((x) => !still.some((y) => same(x, y)))
    return draft[field].filter((r) => !drop.some((x) => same(x, r.text)))
  }
  return { ...draft, lines, inclusions: keep("inclusions"), exclusions: keep("exclusions") }
}

/**
 * Pick list for the Included / Not included rows: this box's own lines first, then the other box's (`other`), most used
 * first. Taken from the products' templates and past quotations; anything already on this quotation is left out.
 */
export function lineSuggestions(field: "inclusions" | "exclusions", products: Pick<CatalogProduct, "quote_template">[], past: QuoteContent[], draft: Pick<QuoteDraft, "inclusions" | "exclusions">) {
  const sources = [...products.map((p) => readQuoteTemplate(p.quote_template)), ...past]
  const taken = new Set([...draft.inclusions, ...draft.exclusions].map((r) => r.text.trim().toLowerCase()))
  const ranked = (f: "inclusions" | "exclusions", other: boolean) => {
    const seen = new Map<string, { text: string; other: boolean; uses: number }>()
    for (const text of sources.flatMap((s) => s[f] ?? []).map((x) => x.trim()).filter(Boolean)) {
      const key = text.toLowerCase()
      const hit = seen.get(key)
      if (hit) hit.uses++
      else if (!taken.has(key)) seen.set(key, { text, other, uses: 1 })
    }
    for (const key of seen.keys()) taken.add(key)
    return [...seen.values()].sort((a, b) => b.uses - a.uses).map(({ text, other: o }) => ({ text, other: o }))
  }
  return [...ranked(field, false), ...ranked(field === "inclusions" ? "exclusions" : "inclusions", true)]
}

export type QuoteContext = {
  /** catalogKey → today's catalogue price */
  prices: Map<string, number>
  products: CatalogProduct[]
  defaultAdvance: QuoteAdvance | null
  discount: { enabled: boolean; amount: string; reason: string }
  maxPercent: number
  gst: { rate: number; inclusive: boolean | null }
}

/** Everything calculated from the draft: line prices, limit, totals, advance. */
export function quoteFigures(draft: QuoteDraft, ctx: QuoteContext) {
  const lines = draft.lines.map((line) => {
    const catalogPrice = line.itemId === null ? null : (line.savedCatalogPrice ?? ctx.prices.get(catalogKey(line.itemType, line.itemId)) ?? null)
    const price = line.price === null ? (catalogPrice ?? NaN) : line.price.trim() ? round2(Number(line.price)) : NaN
    return { line, catalogPrice, price, priceOk: Number.isFinite(price) && (price > 0 || price === catalogPrice) }
  })
  const sum = (f: (l: (typeof lines)[number], price: number) => number) => round2(lines.reduce((s, l) => s + f(l, l.priceOk ? l.price : 0) * l.line.qty, 0))
  const subtotal = sum((_, p) => p)
  const base = sum((l, p) => l.catalogPrice ?? p)
  const cut = sum((l, p) => (l.priceOk ? Math.max(0, (l.catalogPrice ?? p) - p) : 0))
  const discount = ctx.discount.enabled ? Number(ctx.discount.amount) || 0 : 0
  let discountProblem: DiscountProblem = null
  if (discount < 0) discountProblem = quotationDiscountProblem(base, discount, "", ctx.maxPercent)
  else {
    discountProblem = quotationDiscountProblem(base, round2(cut + discount), discount > 0 ? ctx.discount.reason : "-", ctx.maxPercent)
    if (cut > 0 && discountProblem?.key === "quotations.discount.errorOverCap") discountProblem = { ...discountProblem, key: "quotations.builder.errorLimit" }
  }
  const net = round2(subtotal - discount)
  const bill = billBreakdown(net, 0, ctx.gst.inclusive === null ? 0 : ctx.gst.rate, !!ctx.gst.inclusive)
  // Untouched advance: what the products ask for (largest ₹), else the default.
  const asked = draft.lines.map((l) => (l.itemType === "product" ? readQuoteTemplate(ctx.products.find((p) => p.id === l.itemId)?.quote_template).advance : null))
  const auto = resolveAdvance(asked, ctx.defaultAdvance, bill.total)
  const advanceDraft: AdvanceDraft = draft.advance ?? { type: auto.advance?.type ?? "", value: auto.advance ? String(auto.advance.value) : "" }
  return {
    lines, subtotal, cut, discount, discountProblem, net, gst: bill.gst, payable: bill.total,
    limitUsed: round2(cut + discount), limitMax: maxQuotationDiscount(base, ctx.maxPercent),
    advanceDraft, advance: parseAdvance(advanceDraft.type, advanceDraft.value), advanceConflict: draft.advance === null && auto.conflict,
  }
}
export type QuoteFigures = ReturnType<typeof quoteFigures>

const texts = (rows: DraftRow[]) => rows.map((r) => r.text.trim()).filter(Boolean)
const positive = (raw: string) => parsePositive(raw) || undefined
const cleanClauses = (list: ClauseDraft[]): QuoteClause[] =>
  list.filter((c) => c.body.trim()).map((c) => ({ kind: c.kind || "other", title: c.title.trim(), body: c.body.trim() }))

export function lineDetails(l: DraftLine): LineDetails {
  return {
    ...(l.description.trim() ? { description: l.description.trim() } : {}),
    specs: l.specs.filter((r) => r.text.trim()).map((r) => ({ text: r.text.trim(), ...(positive(r.qty) ? { qty: positive(r.qty) } : {}) })),
    extras: l.extras.filter((r) => r.text.trim()).map((r) => ({ text: r.text.trim(), qty: positive(r.qty) ?? 1 })),
    clauses: cleanClauses(l.clauses),
    show: l.show,
  }
}

export function quoteContent(draft: QuoteDraft, f: QuoteFigures): QuoteContent {
  return {
    inclusions: texts(draft.inclusions),
    exclusions: texts(draft.exclusions),
    terms: cleanClauses(draft.terms),
    ...(f.advance && f.advance !== "invalid" ? { advance: f.advance } : {}),
    show: draft.show,
  }
}

export const cartItems = (draft: QuoteDraft): QuotationCartItem[] =>
  draft.lines.map((l) => ({
    itemType: l.itemType, itemId: l.itemId, qty: l.qty, id: l.id, name: l.name.trim(),
    price: l.price === null ? undefined : round2(Number(l.price)), details: lineDetails(l) as Json,
  }))

/** The first thing that stops a save, in the order the page shows them. */
export function quoteProblem(draft: QuoteDraft, f: QuoteFigures): Problem | null {
  if (!draft.lines.length) return { key: "quotations.builder.errorNoItems" }
  for (const { line, priceOk } of f.lines) {
    const params = { name: line.name.trim() || "?" }
    if (!line.name.trim()) return { key: "quotations.builder.errorName" }
    if (!priceOk) return { key: "quotations.builder.errorPrice", params }
    if (line.specs.some((r) => (r.qty.trim() && !r.text.trim()) || Number.isNaN(parsePositive(r.qty)))) return { key: "quotations.builder.errorSpec", params }
    if (line.extras.some((r) => r.text.trim() && !positive(r.qty))) return { key: "quotations.builder.errorExtra", params }
  }
  if (f.discountProblem) return f.discountProblem
  if (f.advance === "invalid") return { key: "quoteTemplate.errors.advance" }
  if (f.advance?.type === "amount" && f.advance.value > f.payable) return { key: "quotations.builder.errorAdvanceTooHigh" }
  const clauses = [...draft.terms, ...draft.lines.flatMap((l) => l.clauses)].filter((c) => c.title.trim() || c.body.trim())
  if (clauses.some((c) => !c.kind || !c.title.trim() || !c.body.trim())) return { key: "quoteTemplate.errors.clause" }
  if (draft.show.terms && (!f.advance || !draft.show.advance) && clauses.some((c) => mentionsAdvance(c.body))) return { key: "quotations.builder.errorNoAdvance" }
  return null
}

/** What the printed quote shows below the totals. Hidden or empty blocks come back empty, so no heading prints. */
export function printParts(lines: { name: string; details: LineDetails }[], content: QuoteContent, payable: number, money: (n: number) => string) {
  const show = content.show ?? {}
  const amount = content.advance && show.advance !== false ? round2(advanceAmount(content.advance, payable)) : null
  const advance = amount === null ? null : { amount, balance: round2(payable - amount) }
  const fill = (body: string) => (advance ? body.replaceAll("{advance}", () => money(advance.amount)).replaceAll("{balance}", () => money(advance.balance)) : body)
  const list = (field: "inclusions" | "exclusions") => (show[field] === false ? [] : [...(content[field] ?? []), ...lines.flatMap((l) => l.details[field] ?? [])])
  return {
    advance,
    inclusions: list("inclusions"),
    exclusions: list("exclusions"),
    terms: show.terms === false ? [] : resolveTerms(content.terms ?? [], lines.map((l) => ({ name: l.name, clauses: l.details.clauses }))).map((c) => ({ title: c.title, body: fill(c.body) })),
  }
}
