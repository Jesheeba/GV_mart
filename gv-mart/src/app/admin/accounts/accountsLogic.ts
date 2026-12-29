// Pure rules behind the Accounts screens (build-docs/features/accounts-screens.md). Nothing here works out a profit:
// profit and break-even always come from report_accounts.
import {
  MAIN_GROUPS,
  type AccountsExpenseLine, type AccountsReport, type AssetCategory, type Behaviour, type CostCentre, type ExpenseClass,
  type FixedAsset, type MainGroup, type Nature,
} from "@/services/accounts"

// ── expense class ─────────────────────────────────────────────────────────
/** Null = follow the category. */
export type ClassOverride = { cost_centre: CostCentre | null; nature: Nature | null; behaviour: Behaviour | null }
export const NO_OVERRIDE: ClassOverride = { cost_centre: null, nature: null, behaviour: null }

export function effectiveClass(base: ExpenseClass, own: ClassOverride): ExpenseClass {
  return { cost_centre: own.cost_centre ?? base.cost_centre, nature: own.nature ?? base.nature, behaviour: own.behaviour ?? base.behaviour }
}
/** i18n keys of the "Common · Indirect · Fixed" line, in that order. */
export const classKeys = (c: ExpenseClass) => [`accounts.costCentre.${c.cost_centre}`, `accounts.nature.${c.nature}`, `accounts.behaviour.${c.behaviour}`]

/** Only a real difference is stored, so a later change to the category's own class still reaches this expense. */
export function overrideToSave(base: ExpenseClass, own: ClassOverride): ClassOverride {
  return {
    cost_centre: own.cost_centre === base.cost_centre ? null : own.cost_centre,
    nature: own.nature === base.nature ? null : own.nature,
    behaviour: own.behaviour === base.behaviour ? null : own.behaviour,
  }
}

// ── "Spread this over its life?" ──────────────────────────────────────────
export const LARGE_AMOUNT = 25_000
const LARGE_AMOUNT_GROUPS: MainGroup[] = ["office", "repair", "other"]
/** Running costs of a thing we own (printer ink, laptop repair) are not a new asset. */
const RUNNING_COST = /\b(repairs?|servic(e|ing)|rent|rental|toner|cartridge|ink|recharge|maintenance|amc|paper)\b/i
const ASSET_WORDS: [AssetCategory, RegExp][] = [
  ["interior", /\b(interiors?|false ceiling|partitions?|renovation)\b|இன்டீரியர்/i],
  ["computers", /\b(laptops?|computers?|desktops?|macbook)\b|லேப்டாப்|கம்ப்யூட்டர்|கணினி/i],
  ["cctv", /\b(cctv|cameras?)\b|கேமரா/i],
  ["office_equipment", /\b(printers?|scanners?|projectors?)\b|பிரிண்டர்/i],
  ["signage", /\b(name ?boards?|sign ?boards?|signage)\b|பெயர்(ப்)? ?பலகை/i],
  ["furniture", /\b(furniture|tables?|chairs?|sofas?|cupboards?|racks?|desks?)\b|நாற்காலி|மேசை|பர்னிச்சர்/i],
  ["electrical", /\b(generator|air conditioners?|electrical fittings)\b/i],
  ["vehicles", /\b(new (bike|scooter|van|car)|vehicle purchase)\b/i],
  ["tools", /\b(drilling machine|power tools?|tool ?kit)\b/i],
]
/** Whether to offer the asset form. `category` is null when only the amount is the reason. */
export function suggestAsset(i: { note: string; categoryName: string; mainGroup: MainGroup | undefined; amount: number }): { category: AssetCategory | null } | null {
  const text = `${i.note} ${i.categoryName}`
  const word = RUNNING_COST.test(text) ? undefined : ASSET_WORDS.find(([, re]) => re.test(text))
  if (word) return { category: word[0] }
  return i.mainGroup && LARGE_AMOUNT_GROUPS.includes(i.mainGroup) && i.amount >= LARGE_AMOUNT ? { category: null } : null
}

// ── expense list ──────────────────────────────────────────────────────────
export type ExpenseFilter = { group: MainGroup | ""; costCentre: CostCentre | ""; behaviour: Behaviour | "" }
export const sum = (rows: { amount: number }[]) => rows.reduce((s, r) => s + r.amount, 0)

/** Every group (biggest first) with its lines. Stock purchases are kept apart: they become a cost when sold, so they are in no total. */
export function groupExpenses(lines: AccountsExpenseLine[], f: ExpenseFilter) {
  const counted = lines.filter(
    (l) => !l.is_stock && (!f.group || l.main_group === f.group) && (!f.costCentre || l.cost_centre === f.costCentre) && (!f.behaviour || l.behaviour === f.behaviour)
  )
  const groups = MAIN_GROUPS.filter((g) => !f.group || g === f.group)
    .map((group) => {
      const rows = counted.filter((l) => l.main_group === group)
      return { group, rows, total: sum(rows) }
    })
    .sort((a, b) => b.total - a.total)
  const stock = lines.filter((l) => l.is_stock)
  return { groups, total: sum(counted), count: counted.length, stock, stockTotal: sum(stock) }
}
/** A split salary shares one id between its parts. */
export const lineKey = (l: Pick<AccountsExpenseLine, "id" | "part">) => `${l.id}:${l.part ?? ""}`

/** Categories used most recently, newest first (`lines` come newest first). */
export function recentCategoryIds(lines: AccountsExpenseLine[], max = 4): string[] {
  const typed = lines.filter((l) => !l.locked_by && !l.is_stock && l.category_id)
  return [...new Set(typed.map((l) => l.category_id!))].slice(0, max)
}

// ── break-even ────────────────────────────────────────────────────────────
/** False while some revenue has no known cost at all: the margin, and so the break-even, would look far too good. */
export const breakevenReliable = (a: Pick<AccountsReport["attention"], "no_basis_revenue">) => a.no_basis_revenue <= 0

/** The plain sentence above the bar: i18n key and its raw amounts. */
export function breakevenSentence(r: Pick<AccountsReport, "breakeven" | "running_month">): { key: string; amounts: Record<string, number> } {
  const b = r.breakeven
  if (b.status !== "ok" || b.revenue_needed == null || b.gap == null)
    return { key: `accounts.breakeven.${b.status === "no_margin" ? "noMargin" : "noData"}`, amounts: { fixed: b.fixed_total } }
  const when = r.running_month ? "Month" : "Period"
  return { key: `accounts.breakeven.${b.gap >= 0 ? "above" : "toGo"}${when}`, amounts: { needed: b.revenue_needed, revenue: b.revenue, gap: Math.abs(b.gap) } }
}

// ── needs attention ───────────────────────────────────────────────────────
export type AttentionKey = "uncosted" | "giftsMissingCost" | "categories" | "salaries" | "petrol"
/** What to show under "Needs attention"; empty = hide the block. Stock purchases are normal, so they are not listed. */
export function attentionKeys(a: AccountsReport["attention"]): AttentionKey[] {
  const on: Record<AttentionKey, boolean> = {
    uncosted: a.uncosted_bills > 0 || a.no_basis_revenue > 0,
    giftsMissingCost: a.gifts_missing_cost > 0,
    categories: a.unclassified_categories > 0,
    salaries: a.salaries_not_posted > 0,
    petrol: a.petrol_overlap > 0,
  }
  return (Object.keys(on) as AttentionKey[]).filter((k) => on[k])
}

// ── assets ────────────────────────────────────────────────────────────────
/** Usual life in years. Shown as a suggestion only: the auditor's figure wins. */
export const SUGGESTED_LIFE_YEARS: Record<AssetCategory, number> = {
  interior: 5, furniture: 10, computers: 3, office_equipment: 5, cctv: 5, electrical: 10, signage: 5, vehicles: 8, tools: 5,
}
export type LifeUnit = "years" | "months"
/** Whole months between 1 and 600, else null. 1.5 years = 18 months. */
export function lifeInMonths(value: string, unit: LifeUnit): number | null {
  if (value.trim() === "") return null
  const months = Number(value) * (unit === "years" ? 12 : 1)
  return Number.isInteger(months) && months >= 1 && months <= 600 ? months : null
}

export type AssetDraft = {
  category: AssetCategory | ""
  name: string
  cost: string
  purchaseDate: string
  inUseDate: string
  life: string
  lifeUnit: LifeUnit
  residual: string
  costCentre: CostCentre | ""
  note: string
}
/** Same rules as the fixed_assets table, as field -> i18n key. */
export function assetErrors(d: AssetDraft, disposedOn: string | null = null): Partial<Record<keyof AssetDraft, string>> {
  const e: Partial<Record<keyof AssetDraft, string>> = {}
  const cost = Number(d.cost)
  const residual = Number(d.residual || 0)
  if (!d.name.trim()) e.name = "accounts.errors.assetName"
  if (!d.category) e.category = "common.chooseOption"
  if (!d.costCentre) e.costCentre = "common.chooseOption"
  if (!(cost > 0)) e.cost = "accounts.errors.assetCost"
  if (!d.purchaseDate) e.purchaseDate = "accounts.errors.date"
  if (!d.inUseDate) e.inUseDate = "accounts.errors.date"
  else if (d.inUseDate < d.purchaseDate) e.inUseDate = "accounts.errors.inUseBeforePurchase"
  else if (disposedOn && d.inUseDate > disposedOn) e.inUseDate = "accounts.errors.inUseAfterDisposal"
  if (lifeInMonths(d.life, d.lifeUnit) == null) e.life = "accounts.errors.life"
  if (!(residual >= 0)) e.residual = "accounts.errors.residualNegative"
  else if (cost > 0 && residual > cost) e.residual = "accounts.errors.residualAboveCost"
  return e
}

const monthIndex = (iso: string) => Number(iso.slice(0, 4)) * 12 + Number(iso.slice(5, 7))
/** Still adding a monthly cost in the month of `today` (its last month included). */
export function costsThisMonth(a: Pick<FixedAsset, "in_use_date" | "life_months" | "disposed_on">, today: string): boolean {
  const used = monthIndex(today) - monthIndex(a.in_use_date)
  return used >= 0 && used < a.life_months && (!a.disposed_on || monthIndex(a.disposed_on) >= monthIndex(today))
}

/** Which side panel or dialog is open. */
export type AssetPrefill = { name: string; category: AssetCategory | null; cost: number; date: string; costCentre: CostCentre | ""; note: string; file: File | null }
export type AccountsPanel =
  | { kind: "expense"; line?: AccountsExpenseLine }
  | { kind: "asset"; asset?: FixedAsset; line?: AccountsExpenseLine; prefill?: AssetPrefill }
  | { kind: "categories" }
