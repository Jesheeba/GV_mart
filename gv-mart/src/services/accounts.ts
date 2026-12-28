// Accounts upgrade (build-docs/features/accounts-*.md, migration 20270329100000). Every Accounts screen reads
// report_accounts / report_accounts_expenses / report_fixed_assets, so no two screens can show different figures.
import { supabase } from "@/lib/supabase"
import { fileToDataUrl, resizeImage } from "@/lib/offline/capture"
import type { DateRange } from "./reports"

export const MAIN_GROUPS = ["employee", "travel", "office", "rent_utilities", "marketing", "repair", "professional", "other"] as const
export const COST_CENTRES = ["sales", "service", "common"] as const
export const NATURES = ["direct", "indirect"] as const
export const BEHAVIOURS = ["fixed", "variable"] as const
export const ASSET_CATEGORIES = ["interior", "furniture", "computers", "office_equipment", "cctv", "electrical", "signage", "vehicles", "tools"] as const
export type MainGroup = (typeof MAIN_GROUPS)[number]
export type CostCentre = (typeof COST_CENTRES)[number]
export type Nature = (typeof NATURES)[number]
export type Behaviour = (typeof BEHAVIOURS)[number]
export type AssetCategory = (typeof ASSET_CATEGORIES)[number]
export type ExpenseClass = { cost_centre: CostCentre; nature: Nature; behaviour: Behaviour }

export type Division = "sales" | "service" | "total"
export type DivisionFigures = {
  revenue: number
  collected: number
  /** items sold (stock counts when sold) + gifts */
  item_cost: number
  direct_expenses: number
  gross_profit: number
  /** percent; null when there is no revenue */
  gross_margin: number | null
  indirect_expenses: number
  depreciation: number
  disposal_gain: number
  /** how much of the costs above is this side's share of common costs */
  common_share: number
  total_cost: number
  net_profit: number
}
export type AccountsReport = {
  from: string
  to: string
  running_month: boolean
  divisions: Record<Division, DivisionFigures>
  sources: { source: "product" | "spare" | "service" | "amc" | "rent"; division: "sales" | "service"; revenue: number; collected: number; item_cost: number; est_cost: number; uncosted_bills: number }[]
  expense_groups: { main_group: MainGroup; amount: number }[]
  gifts_cost: number
  breakeven: {
    /** no_margin = each sale loses money; no_data = nothing billed in the period or the 3 months before */
    status: "ok" | "no_margin" | "no_data"
    margin: number | null
    margin_basis: "period" | "last_3_months"
    variable_cost: number
    fixed_logged: number
    /** running month only: fixed costs of last month not logged yet this month */
    fixed_expected: number
    depreciation: number
    fixed_total: number
    revenue_needed: number | null
    /** same, without depreciation */
    revenue_needed_cash: number | null
    revenue: number
    achieved: number | null
    /** revenue minus revenue needed */
    gap: number | null
  }
  attention: {
    uncosted_bills: number
    est_cost: number
    no_basis_revenue: number
    gifts_missing_cost: number
    unclassified_categories: number
    salaries_not_posted: number
    petrol_overlap: number
    stock_purchases: number
  }
}

export type AccountsExpenseLine = ExpenseClass & {
  id: string
  /** a posted technician salary comes back as up to 4 lines with the same id */
  part: "salary" | "incentive" | "travel" | "mobile" | null
  date: string
  main_group: MainGroup
  category_id: string | null
  category_name: string | null
  amount: number
  /** stock purchase: listed, never counted as an expense */
  is_stock: boolean
  note: string | null
  staff_name: string | null
  logged_by_name: string | null
  bill_path: string | null
  own_cost_centre: CostCentre | null
  own_nature: Nature | null
  own_behaviour: Behaviour | null
  /** set = cannot be edited here: change it in HR > Salary or in Purchase */
  locked_by: "salary" | "bill" | null
}

export type FixedAssetInput = {
  category: AssetCategory
  name: string
  purchase_date: string
  in_use_date: string
  cost: number
  life_months: number
  residual_value: number
  cost_centre: CostCentre
  bill_path?: string | null
  note?: string | null
}
export type FixedAsset = FixedAssetInput & {
  id: string
  source_expense_id: string | null
  disposed_on: string | null
  disposal_amount: number | null
  disposal_reason: string | null
  monthly: number
  months_used: number
  written_off: number
  book_value: number
}

// Hand-typed, like the other report calls: database.ts is not regenerated for these functions.
async function rpc<T>(fn: string, args: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await (supabase.rpc as unknown as (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: Error | null }>)(fn, args)
  if (error) throw error
  return data as T
}
const period = (r: DateRange) => ({ p_from: r.from, p_to: r.to })

export const getAccountsReport = (range: DateRange) => rpc<AccountsReport>("report_accounts", period(range))
export const getAccountsExpenses = (range: DateRange) => rpc<AccountsExpenseLine[]>("report_accounts_expenses", period(range))
export const getFixedAssets = () => rpc<FixedAsset[]>("report_fixed_assets")

export type UpdateExpenseInput = {
  id: string
  categoryId: string
  amount: number
  date: string
  note: string | null
  /** null = the category's own class */
  costCentre: CostCentre | null
  nature: Nature | null
  behaviour: Behaviour | null
  billPath: string | null
}
export const updateExpense = (i: UpdateExpenseInput) =>
  rpc<void>("update_expense", {
    p_id: i.id, p_category_id: i.categoryId, p_amount: i.amount, p_date: i.date, p_note: i.note,
    p_cost_centre: i.costCentre, p_nature: i.nature, p_behaviour: i.behaviour, p_bill_path: i.billPath,
  })
export const voidExpense = (id: string, reason: string) => rpc<void>("void_expense", { p_id: id, p_reason: reason })

export const setExpenseCategoryClass = (i: { id: string; main_group: MainGroup } & ExpenseClass) =>
  rpc<void>("set_expense_category_class", { p_id: i.id, p_main_group: i.main_group, p_cost_centre: i.cost_centre, p_nature: i.nature, p_behaviour: i.behaviour })

export type ConvertExpenseInput = { expenseId: string; category: AssetCategory; name: string; inUseDate: string; lifeMonths: number; residualValue: number; costCentre: CostCentre }
export const convertExpenseToAsset = (i: ConvertExpenseInput) =>
  rpc<string>("convert_expense_to_asset", {
    p_expense_id: i.expenseId, p_category: i.category, p_name: i.name, p_in_use_date: i.inUseDate,
    p_life_months: i.lifeMonths, p_residual_value: i.residualValue, p_cost_centre: i.costCentre,
  })
export const removeFixedAsset = (id: string) => rpc<void>("remove_fixed_asset", { p_id: id })

export async function createFixedAsset(orgId: string, input: FixedAssetInput) {
  const { error } = await supabase.from("fixed_assets").insert({ org_id: orgId, ...input })
  if (error) throw error
}
export async function updateFixedAsset(id: string, patch: Partial<FixedAssetInput> & { disposed_on?: string | null; disposal_amount?: number | null; disposal_reason?: string | null }) {
  const { error } = await supabase.from("fixed_assets").update(patch).eq("id", id).select("id").single()
  if (error) throw error
}

const BILL_BUCKET = "accounts-bills"
export const BILL_TYPES = "image/jpeg,image/png,image/webp,application/pdf"
const BILL_MAX_BYTES = 5 * 1024 * 1024
/** Photos are shrunk first; throws the i18n key accounts.errors.billTooLarge when still over 5 MB. */
export async function uploadAccountsBill(orgId: string, file: File): Promise<string> {
  const isPdf = file.type === "application/pdf"
  const body: Blob = isPdf ? file : await (await fetch(await resizeImage(await fileToDataUrl(file)))).blob()
  if (body.size > BILL_MAX_BYTES) throw new Error("accounts.errors.billTooLarge")
  const path = `${orgId}/${crypto.randomUUID()}.${isPdf ? "pdf" : "jpg"}`
  const { error } = await supabase.storage.from(BILL_BUCKET).upload(path, body, { contentType: isPdf ? "application/pdf" : "image/jpeg" })
  if (error) throw error
  return path
}
export async function getAccountsBillUrl(path: string): Promise<string> {
  const { data, error } = await supabase.storage.from(BILL_BUCKET).createSignedUrl(path, 300)
  if (error) throw error
  return data.signedUrl
}

/** Same monthly figure the database shows, for the form while typing. Null until the input makes sense. */
export function monthlyDepreciation(cost: number, residual: number, lifeMonths: number): number | null {
  if (!(cost > 0) || !(residual >= 0) || residual > cost || !Number.isInteger(lifeMonths) || lifeMonths < 1) return null
  return Math.round(((cost - residual) / lifeMonths) * 100) / 100
}
