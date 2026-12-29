import { describe, expect, it } from "vitest"
import en from "@/lib/i18n/en.json"
import ta from "@/lib/i18n/ta.json"
import {
  ASSET_CATEGORIES, BEHAVIOURS, COST_CENTRES, MAIN_GROUPS, monthlyDepreciation, NATURES,
  type AccountsExpenseLine, type AccountsReport, type ExpenseClass,
} from "@/services/accounts"
import {
  assetErrors, attentionKeys, breakevenReliable, breakevenSentence, classKeys, costsThisMonth, effectiveClass, groupExpenses, lifeInMonths, lineKey, NO_OVERRIDE,
  overrideToSave, recentCategoryIds, suggestAsset, type AssetDraft,
} from "./accountsLogic"

const OFFICE: ExpenseClass = { cost_centre: "common", nature: "indirect", behaviour: "fixed" }
const line = (p: Partial<AccountsExpenseLine>): AccountsExpenseLine => ({
  ...OFFICE, id: "e1", part: null, date: "2026-12-10", main_group: "office", category_id: "c1", category_name: "Stationery", amount: 100, is_stock: false,
  note: null, staff_name: null, logged_by_name: null, bill_path: null, own_cost_centre: null, own_nature: null, own_behaviour: null, locked_by: null, ...p,
})
const ALL = { group: "", costCentre: "", behaviour: "" } as const

describe("AC: an expense saved with category, amount and date only gets the right class", () => {
  it("shows the category's class as Common · Indirect · Fixed", () => {
    expect(classKeys(effectiveClass(OFFICE, NO_OVERRIDE))).toEqual(["accounts.costCentre.common", "accounts.nature.indirect", "accounts.behaviour.fixed"])
  })
  it("an override changes only its own part", () => {
    expect(effectiveClass(OFFICE, { ...NO_OVERRIDE, cost_centre: "sales" })).toEqual({ ...OFFICE, cost_centre: "sales" })
  })
  it("choosing the category's own value is not stored, so a later category change still reaches the expense", () => {
    expect(overrideToSave(OFFICE, { cost_centre: "common", nature: "direct", behaviour: null })).toEqual({ cost_centre: null, nature: "direct", behaviour: null })
  })
})

describe("AC: 'Spread this over its life?' is offered for things used for years", () => {
  const ask = (note: string, amount = 100, categoryName = "Stationery", mainGroup: Parameters<typeof suggestAsset>[0]["mainGroup"] = "office") =>
    suggestAsset({ note, amount, categoryName, mainGroup })
  it.each([
    ["Shop interior work", "interior"], ["Dell laptop", "computers"], ["2 computers", "computers"], ["CCTV installation", "cctv"], ["HP printer", "office_equipment"],
    ["Name board for shop", "signage"], ["nameboard", "signage"], ["Office furniture", "furniture"], ["புது லேப்டாப்", "computers"], ["கடை பெயர்ப் பலகை", "signage"],
  ])("%s -> %s", (note, category) => expect(ask(note)).toEqual({ category }))
  it("the category name counts too", () => expect(ask("", 100, "Computers")).toEqual({ category: "computers" }))
  it("running costs of a thing are not a new asset", () => {
    for (const n of ["Laptop repair", "Printer ink", "CCTV service", "Computer rent"]) expect(ask(n)).toBeNull()
  })
  it("25,000 or more in office, repair or other is offered without a guessed type; just below is not", () => {
    for (const g of ["office", "repair", "other"] as const) expect(ask("misc", 25_000, "Misc", g)).toEqual({ category: null })
    expect(ask("misc", 24_999.99)).toBeNull()
  })
  it("a large rent, salary or advert is not offered", () => {
    for (const g of ["rent_utilities", "employee", "marketing"] as const) expect(ask("December", 90_000, "Monthly", g)).toBeNull()
  })
  it("nothing typed yet: no offer", () => expect(suggestAsset({ note: "", categoryName: "", mainGroup: undefined, amount: Number("") })).toBeNull())
})

describe("AC: expense groups, filters and totals", () => {
  const lines = [
    line({ id: "a", amount: 100.5 }),
    line({ id: "b", main_group: "travel", cost_centre: "service", behaviour: "variable", amount: 300 }),
    line({ id: "s", part: "salary", main_group: "employee", cost_centre: "service", amount: 1000, locked_by: "salary" }),
    line({ id: "s", part: "travel", main_group: "travel", cost_centre: "service", behaviour: "variable", amount: 200, locked_by: "salary" }),
    line({ id: "p", main_group: "other", amount: 99_999, is_stock: true, locked_by: "bill" }),
  ]
  it("stock purchases are listed apart and in no total", () => {
    const g = groupExpenses(lines, ALL)
    expect(g.total).toBe(1600.5)
    expect(g.stockTotal).toBe(99_999)
    expect(g.stock.map((l) => l.id)).toEqual(["p"])
    expect(g.groups.find((x) => x.group === "other")).toMatchObject({ total: 0, rows: [] })
  })
  it("always shows the eight groups, biggest first, and they add up to the total", () => {
    const g = groupExpenses(lines, ALL)
    expect(g.groups).toHaveLength(8)
    expect(g.groups.slice(0, 3).map((x) => x.group)).toEqual(["employee", "travel", "office"])
    expect(g.groups.reduce((s, x) => s + x.total, 0)).toBe(g.total)
  })
  it("filters by group, side and fixed / variable, together", () => {
    expect(groupExpenses(lines, { ...ALL, group: "travel" }).groups).toHaveLength(1)
    expect(groupExpenses(lines, { ...ALL, costCentre: "service" }).total).toBe(1500)
    expect(groupExpenses(lines, { group: "travel", costCentre: "service", behaviour: "variable" }).total).toBe(500)
    expect(groupExpenses(lines, { group: "travel", costCentre: "common", behaviour: "" }).count).toBe(0)
  })
  it("the parts of one salary have different row keys", () => {
    expect(new Set(lines.map(lineKey)).size).toBe(lines.length)
  })
  it("recently used categories: newest first, once each, only hand-typed ones", () => {
    const rows = [line({ category_id: "x" }), line({ category_id: "y" }), line({ category_id: "x" }), line({ category_id: "z", locked_by: "salary" }), line({ category_id: "w", is_stock: true }), line({ category_id: null })]
    expect(recentCategoryIds(rows)).toEqual(["x", "y"])
    expect(recentCategoryIds(rows, 1)).toEqual(["x"])
  })
})

describe("AC: the break-even sentence for each status", () => {
  const be = (p: Partial<AccountsReport["breakeven"]>, running_month = true) =>
    breakevenSentence({
      running_month,
      breakeven: {
        status: "ok", margin: 40, margin_basis: "period", variable_cost: 540_000, fixed_logged: 300_000, fixed_expected: 0, depreciation: 0, fixed_total: 300_000,
        revenue_needed: 750_000, revenue_needed_cash: 750_000, revenue: 900_000, achieved: 120, gap: 150_000, ...p,
      },
    })
  it("above: 7,50,000 needed, at 9,00,000, 1,50,000 above", () => {
    expect(be({})).toEqual({ key: "accounts.breakeven.aboveMonth", amounts: { needed: 750_000, revenue: 900_000, gap: 150_000 } })
  })
  it("below: the gap is shown as a positive amount still to go", () => {
    expect(be({ revenue: 700_000, gap: -50_000 })).toEqual({ key: "accounts.breakeven.toGoMonth", amounts: { needed: 750_000, revenue: 700_000, gap: 50_000 } })
  })
  it("exactly reached counts as above", () => expect(be({ gap: 0 }).key).toBe("accounts.breakeven.aboveMonth"))
  it("a past period does not say 'this month'", () => {
    expect(be({}, false).key).toBe("accounts.breakeven.abovePeriod")
    expect(be({ gap: -1 }, false).key).toBe("accounts.breakeven.toGoPeriod")
  })
  it("no margin and no data: words and the fixed costs, never a needed amount", () => {
    const none = { revenue_needed: null, revenue_needed_cash: null, achieved: null, gap: null }
    expect(be({ ...none, status: "no_margin", margin: -5 })).toEqual({ key: "accounts.breakeven.noMargin", amounts: { fixed: 300_000 } })
    expect(be({ ...none, status: "no_data", margin: null })).toEqual({ key: "accounts.breakeven.noData", amounts: { fixed: 300_000 } })
  })
})

describe("AC: needs attention is hidden when everything is in order", () => {
  const zero: AccountsReport["attention"] = {
    uncosted_bills: 0, est_cost: 0, no_basis_revenue: 0, gifts_missing_cost: 0, unclassified_categories: 0, salaries_not_posted: 0, petrol_overlap: 0, stock_purchases: 0,
  }
  it("all zero, or stock purchases only: nothing to show", () => {
    expect(attentionKeys(zero)).toEqual([])
    expect(attentionKeys({ ...zero, stock_purchases: 5000 })).toEqual([])
  })
  it("break-even is not shown as reached while some revenue has no known cost", () => {
    expect(breakevenReliable(zero)).toBe(true)
    expect(breakevenReliable({ ...zero, no_basis_revenue: 56_471.5 })).toBe(false)
  })
  it("lists each problem that is there", () => {
    expect(attentionKeys({ ...zero, no_basis_revenue: 10 })).toEqual(["uncosted"])
    expect(attentionKeys({ ...zero, uncosted_bills: 1, gifts_missing_cost: 1, unclassified_categories: 1, salaries_not_posted: 1, petrol_overlap: 1 }))
      .toEqual(["uncosted", "giftsMissingCost", "categories", "salaries", "petrol"])
  })
})

describe("AC: asset form", () => {
  const ok: AssetDraft = { category: "interior", name: "Interior", cost: "600000", purchaseDate: "2026-12-01", inUseDate: "2026-12-01", life: "5", lifeUnit: "years", residual: "", costCentre: "common", note: "" }
  it("6,00,000 over 5 years shows 10,000 a month", () => {
    expect(assetErrors(ok)).toEqual({})
    expect(monthlyDepreciation(Number(ok.cost), 0, lifeInMonths(ok.life, ok.lifeUnit)!)).toBe(10_000)
  })
  it("life in years or months becomes whole months from 1 to 600", () => {
    expect(lifeInMonths("1.5", "years")).toBe(18)
    expect(lifeInMonths("36", "months")).toBe(36)
    expect(lifeInMonths("50", "years")).toBe(600)
    for (const [v, u] of [["", "years"], ["0", "months"], ["-1", "years"], ["1.5", "months"], ["601", "months"], ["x", "years"]] as const) expect(lifeInMonths(v, u)).toBeNull()
  })
  it("refuses end value above cost, life of 0, use before purchase, and unset choices", () => {
    expect(Object.keys(assetErrors({ ...ok, residual: "600001" }))).toEqual(["residual"])
    expect(Object.keys(assetErrors({ ...ok, residual: "-1" }))).toEqual(["residual"])
    expect(Object.keys(assetErrors({ ...ok, life: "0" }))).toEqual(["life"])
    expect(Object.keys(assetErrors({ ...ok, inUseDate: "2026-11-30" }))).toEqual(["inUseDate"])
    expect(Object.keys(assetErrors({ ...ok, cost: "0", name: " ", category: "", costCentre: "" })).sort()).toEqual(["category", "cost", "costCentre", "name"])
  })
  it("a sold asset cannot be in use from after its sale", () => {
    expect(assetErrors(ok, "2026-11-30").inUseDate).toBe("accounts.errors.inUseAfterDisposal")
  })
  it("cost per month counts the first to the last month of use, not before or after, and not after a sale", () => {
    const a = { in_use_date: "2026-01-20", life_months: 12, disposed_on: null }
    expect(["2025-12-31", "2026-01-01", "2026-12-31", "2027-01-01"].map((d) => costsThisMonth(a, d))).toEqual([false, true, true, false])
    expect(costsThisMonth({ ...a, disposed_on: "2026-06-10" }, "2026-06-30")).toBe(true)
    expect(costsThisMonth({ ...a, disposed_on: "2026-06-10" }, "2026-07-01")).toBe(false)
  })
})

describe("AC: every label exists in English and Tamil", () => {
  const flat = (o: object, prefix = "accounts"): [string, string][] =>
    Object.entries(o).flatMap(([k, v]) => (typeof v === "string" ? [[`${prefix}.${k}`, v] as [string, string]] : flat(v as object, `${prefix}.${k}`)))
  const enKeys = new Map(flat(en.accounts))
  const taKeys = new Map(flat(ta.accounts))
  // Keys built from data at run time, which the source scan in keysComplete.test.ts cannot see.
  const built = [
    ...MAIN_GROUPS.map((k) => `group.${k}`), ...COST_CENTRES.map((k) => `costCentre.${k}`), ...NATURES.map((k) => `nature.${k}`), ...BEHAVIOURS.map((k) => `behaviour.${k}`),
    ...ASSET_CATEGORIES.map((k) => `assetCategory.${k}`), ...["product", "spare", "service", "amc", "rent"].map((k) => `source.${k}`),
    ...["salary", "incentive", "travel", "mobile"].map((k) => `part.${k}`), ...["salary", "bill"].map((k) => `locked.${k}`),
    ...["dashboard", "revenue", "expenses", "assets", "reports"].map((k) => `tabs.${k}`), ...["pnl", "sales", "service", "expenses", "breakeven"].map((k) => `report.${k}`),
    ...["aboveMonth", "abovePeriod", "toGoMonth", "toGoPeriod", "noMargin", "noData", "with", "without"].map((k) => `breakeven.${k}`),
    ...["revenue", "collected", "totalCost", "grossProfit", "netProfit", "itemCost", "directExpenses", "indirectExpenses", "depreciation", "breakeven", "bookValue", "commonShare", "margin", "residual", "class"]
      .flatMap((k) => [`terms.${k}.label`, `terms.${k}.help`]),
    ...["assetName", "assetCost", "date", "inUseBeforePurchase", "inUseAfterDisposal", "life", "residualNegative", "residualAboveCost", "billTooLarge"].map((k) => `errors.${k}`),
  ].map((k) => `accounts.${k}`)
  it.each(built)("%s", (k) => {
    expect(enKeys.get(k)).toBeTruthy()
    expect(taKeys.get(k)).toBeTruthy()
  })
  it("the same placeholders are used in both", () => {
    const holes = (s = "") => [...s.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]).sort()
    expect([...enKeys].filter(([k, v]) => holes(v).join() !== holes(taKeys.get(k)).join()).map(([k]) => k)).toEqual([])
  })
})
