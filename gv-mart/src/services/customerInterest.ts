import { supabase } from "@/lib/supabase"

/**
 * Customer interest (section 5), opportunities and Move to Lead (build-docs/features/customer-opportunities.md).
 * Suggestions are computed by the database rules engine (_customer_suggestions); every read and write goes through the
 * SECURITY DEFINER RPCs of migration 20270301100000.
 */

export type InterestSource = "problem" | "not_owned" | "water_test" | "manual"
export type SuggestionReason =
  | { k: "problem"; name: string }
  | { k: "need" }
  | { k: "tds"; ppm: number; limit: number }
  | { k: "hardness"; ppm: number; limit: number }
  | { k: "hardness_unknown" }
export type OpportunityStatus = "open" | "moved_to_lead" | "won" | "lost"

export type CustomerInterest = {
  suggestions: { category_id: string; source: InterestSource; reasons: SuggestionReason[] }[]
  interests: {
    id: string
    category_id: string
    product_id: string | null
    source: InterestSource
    reasons: SuggestionReason[]
    wants: boolean
    reason: string
    budget: number | null
    expected_date: string | null
    answered_at: string
    answered_by_name: string | null
  }[]
  opportunities: {
    id: string
    type: "sales" | "service" | "amc"
    category_id: string
    product_id: string | null
    source: InterestSource
    gv_price: number | null
    budget: number | null
    reason: string
    expected_date: string | null
    status: OpportunityStatus
    owner_name: string | null
    created_at: string
    closed_at: string | null
    lead: { id: string; status: string } | null
  }[]
  products: { id: string; name: string; category_id: string; price: number | null; is_active: boolean }[]
  can_move_to_lead: boolean
}

export type Suggestion = CustomerInterest["suggestions"][number]
export type Interest = CustomerInterest["interests"][number]
export type Opportunity = CustomerInterest["opportunities"][number]

/** GV price of a product: its price when above 0, else null (shown as "No data"; a 0 price is a missing price). */
export function gvPrice(products: CustomerInterest["products"], productId: string | null): number | null {
  const price = productId ? products.find((p) => p.id === productId)?.price : null
  return price != null && price > 0 ? Number(price) : null
}

/** Suggestions still waiting for an answer: a category counts as answered once any answer exists for it. */
export function pendingSuggestions(data: Pick<CustomerInterest, "suggestions" | "interests">): Suggestion[] {
  const answered = new Set(data.interests.map((i) => i.category_id))
  return data.suggestions.filter((s) => !answered.has(s.category_id))
}

/** Opportunities, optionally only one category ("filter by product"); newest first as the server sends them. */
export function filterOpportunities(opportunities: Opportunity[], categoryId: string): Opportunity[] {
  return categoryId ? opportunities.filter((o) => o.category_id === categoryId) : opportunities
}

export async function getCustomerInterest(customerId: string): Promise<CustomerInterest> {
  const { data, error } = await supabase.rpc("get_customer_interest", { p_customer_id: customerId })
  if (error) throw error
  return data as unknown as CustomerInterest
}

export async function saveInterest(args: {
  customerId: string
  categoryId: string
  productId: string | null
  wants: boolean
  reason: string
  budget: number | null
  expectedDate: string | null
}) {
  const { data, error } = await supabase.rpc("save_customer_interest", {
    p_customer_id: args.customerId,
    p_category_id: args.categoryId,
    p_product_id: args.productId,
    p_wants: args.wants,
    p_reason: args.reason.trim(),
    p_budget: args.budget,
    // a date only belongs to a Yes
    p_expected_date: args.wants ? args.expectedDate : null,
  })
  if (error) throw error
  return data as unknown as { interest_id: string; opportunity_id: string | null; opportunity_status: OpportunityStatus | null }
}

export async function moveToLead(opportunityId: string) {
  const { data, error } = await supabase.rpc("move_opportunity_to_lead", { p_opportunity_id: opportunityId })
  if (error) throw error
  return data as unknown as { lead_id: string; existing: boolean }
}
