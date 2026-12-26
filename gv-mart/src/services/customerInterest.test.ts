import { beforeEach, describe, expect, it, vi } from "vitest"
import en from "@/lib/i18n/en.json"
import ta from "@/lib/i18n/ta.json"
import { settingsSchema } from "@/lib/validation/settings"

/**
 * Customer interest, opportunities and Move to Lead (build-docs/features/customer-opportunities.md,
 * 20270316100000_customer_opportunities.sql). The rules engine, the opportunity rules and the lead sync run in SQL and
 * are tested there (rehearsal, 81 checks: AC3, AC4, AC6, lead won / lost / reopen / delete / convert). These tests pin
 * the app side: the answer validation that mirrors the DB (AC5), what a save and a move send, the GV price rule, which
 * suggestions still wait for an answer, the product filter, the threshold settings, and labels in both languages.
 */
const calls: { method: string; args: unknown }[] = []
let rpcResult: { data: unknown; error: unknown } = { data: null, error: null }

vi.mock("@/lib/supabase", () => ({
  supabase: {
    rpc: (name: string, args: unknown) => {
      calls.push({ method: name, args })
      return Promise.resolve(rpcResult)
    },
  },
}))

const { interestError } = await import("@/lib/validation/customerData")
const api = await import("./customerInterest")

const TODAY = "2026-12-21"
const ok = { wants: true, reason: "Hard water spots on taps", budget: null, expectedDate: "2027-01-10", savedDate: null }

beforeEach(() => {
  calls.length = 0
  rpcResult = { data: null, error: null }
})

describe("AC5 interest answer validation (mirrors save_customer_interest)", () => {
  it("AC5 a Yes without a reason is blocked", () => {
    expect(interestError({ ...ok, reason: "" }, TODAY)).toBe("customers.data.interest.errors.reason")
    expect(interestError({ ...ok, reason: "   " }, TODAY)).toBe("customers.data.interest.errors.reason")
  })
  it("AC5 a No without a reason is blocked", () => {
    expect(interestError({ ...ok, wants: false, expectedDate: null, reason: "" }, TODAY)).toBe("customers.data.interest.errors.reason")
  })
  it("a reason under 3 characters (after trimming) is blocked; over 500 too", () => {
    expect(interestError({ ...ok, reason: " ab " }, TODAY)).toBe("customers.data.interest.errors.reason")
    expect(interestError({ ...ok, reason: "x".repeat(501) }, TODAY)).toBe("customers.data.interest.errors.reasonLong")
  })
  it("AC5 a Yes without a date is blocked", () => {
    expect(interestError({ ...ok, expectedDate: null }, TODAY)).toBe("customers.data.interest.errors.date")
  })
  it("no answer yet is blocked", () => {
    expect(interestError({ ...ok, wants: null }, TODAY)).toBe("customers.data.interest.errors.answer")
  })
  it("a No needs no date; a budget is allowed on a No (spec example: MGF Manual, budget 10,000, No)", () => {
    expect(interestError({ ...ok, wants: false, expectedDate: null, budget: 10000 }, TODAY)).toBeNull()
  })
  it("a new date in the past is blocked; a saved date may stay", () => {
    expect(interestError({ ...ok, expectedDate: "2026-12-20" }, TODAY)).toBe("customers.data.products.errors.datePast")
    expect(interestError({ ...ok, expectedDate: "2026-12-20", savedDate: "2026-12-20" }, TODAY)).toBeNull()
    expect(interestError({ ...ok, expectedDate: TODAY }, TODAY)).toBeNull()
  })
  it("budget must be 0 to 10 crore and a number", () => {
    expect(interestError({ ...ok, budget: -1 }, TODAY)).toBe("customers.data.products.errors.budget")
    expect(interestError({ ...ok, budget: Number.NaN }, TODAY)).toBe("customers.data.products.errors.budget")
    expect(interestError({ ...ok, budget: 100000001 }, TODAY)).toBe("customers.data.products.errors.budget")
    expect(interestError({ ...ok, budget: 0 }, TODAY)).toBeNull()
  })
})

describe("saving an answer and Move to Lead: what is sent", () => {
  it("a Yes sends the trimmed reason, product, budget and date", async () => {
    rpcResult = { data: { interest_id: "i1", opportunity_id: "o1", opportunity_status: "open" }, error: null }
    const r = await api.saveInterest({ customerId: "c1", categoryId: "k1", productId: "p1", wants: true, reason: "  Wants softer water  ", budget: 5000, expectedDate: "2027-01-10" })
    expect(calls).toEqual([
      {
        method: "save_customer_interest",
        args: { p_customer_id: "c1", p_category_id: "k1", p_product_id: "p1", p_wants: true, p_reason: "Wants softer water", p_budget: 5000, p_expected_date: "2027-01-10" },
      },
    ])
    expect(r.opportunity_status).toBe("open")
  })
  it("a No never sends a date (the DB rejects one)", async () => {
    await api.saveInterest({ customerId: "c1", categoryId: "k1", productId: null, wants: false, reason: "Not needed", budget: null, expectedDate: "2027-01-10" })
    expect((calls[0].args as { p_expected_date: unknown }).p_expected_date).toBeNull()
  })
  it("AC6 Move to Lead sends only the opportunity id and returns the lead (existing flag for a linked lead)", async () => {
    rpcResult = { data: { lead_id: "l1", existing: true }, error: null }
    expect(await api.moveToLead("o1")).toEqual({ lead_id: "l1", existing: true })
    expect(calls).toEqual([{ method: "move_opportunity_to_lead", args: { p_opportunity_id: "o1" } }])
  })
  it("a server refusal reaches the screen", async () => {
    rpcResult = { data: null, error: new Error("customer data: this opportunity is already closed") }
    await expect(api.moveToLead("o1")).rejects.toThrow("already closed")
  })
})

describe("GV price, pending suggestions, product filter", () => {
  const products = [
    { id: "p1", name: "Jumbo 20", category_id: "k1", price: 6000, is_active: true },
    { id: "p2", name: "Softener", category_id: "k2", price: 0, is_active: true },
  ]
  it("GV price = the product's price; none chosen or price 0 -> null (shown as No data)", () => {
    expect(api.gvPrice(products, "p1")).toBe(6000)
    expect(api.gvPrice(products, "p2")).toBeNull()
    expect(api.gvPrice(products, null)).toBeNull()
    expect(api.gvPrice(products, "missing")).toBeNull()
  })
  it("a suggestion leaves the waiting list once any answer exists for its category (rule 7: answers are never redone)", () => {
    const suggestions = [
      { category_id: "k1", source: "problem" as const, reasons: [] },
      { category_id: "k2", source: "water_test" as const, reasons: [] },
    ]
    const interests = [{ category_id: "k1" }] as Parameters<typeof api.pendingSuggestions>[0]["interests"]
    expect(api.pendingSuggestions({ suggestions, interests }).map((s) => s.category_id)).toEqual(["k2"])
  })
  it("filter by product keeps only that category; empty filter keeps all", () => {
    const opps = [{ id: "a", category_id: "k1" }, { id: "b", category_id: "k2" }] as Parameters<typeof api.filterOpportunities>[0]
    expect(api.filterOpportunities(opps, "k2").map((o) => o.id)).toEqual(["b"])
    expect(api.filterOpportunities(opps, "")).toHaveLength(2)
  })
})

describe("suggestion thresholds in Settings (configurable, as the spec asks)", () => {
  const field = (k: "suggest_scale_remover_hardness_ppm" | "suggest_ro_tds_ppm") => settingsSchema.shape[k]
  it("hardness: 1 to 10000 whole ppm", () => {
    expect(field("suggest_scale_remover_hardness_ppm").safeParse("1500").success).toBe(true)
    expect(field("suggest_scale_remover_hardness_ppm").safeParse("0").success).toBe(false)
    expect(field("suggest_scale_remover_hardness_ppm").safeParse("10001").success).toBe(false)
    expect(field("suggest_scale_remover_hardness_ppm").safeParse("12.5").success).toBe(false)
  })
  it("TDS: 1 to 50000 whole ppm", () => {
    expect(field("suggest_ro_tds_ppm").safeParse(500).success).toBe(true)
    expect(field("suggest_ro_tds_ppm").safeParse(50001).success).toBe(false)
  })
})

describe("every label shown has a translation (en + ta)", () => {
  const get = (o: unknown, path: string) => path.split(".").reduce<unknown>((x, k) => (x as Record<string, unknown> | undefined)?.[k], o)
  const keys = [
    ...["open", "moved_to_lead", "won", "lost"].map((s) => `customers.data.opportunities.status.${s}`),
    ...["sales", "service", "amc"].map((s) => `customers.data.opportunities.type.${s}`),
    ...["problem", "not_owned", "water_test", "manual"].map((s) => `customers.data.opportunities.source.${s}`),
    ...["problem", "need", "tds", "hardness", "hardnessUnknown", "manual"].map((s) => `customers.data.interest.why.${s}`),
    ...["answer", "reason", "reasonLong", "date"].map((s) => `customers.data.interest.errors.${s}`),
    "settings.suggestHardness",
    "settings.suggestTds",
    "settings.errors.hardnessRange",
    "settings.errors.tdsRange",
  ]
  it.each(keys)("%s", (k) => {
    expect(typeof get(en, k)).toBe("string")
    expect(typeof get(ta, k)).toBe("string")
  })
})
