import { describe, expect, it, vi } from "vitest"

vi.mock("@/lib/supabase", () => ({ supabase: {} }))
import { withShareOf } from "@/services/reportsInsights"

// Audit 2026-12-01 (product-categories gap): under a category filter, Share % must be of the filtered revenue.
describe("withShareOf", () => {
  it("recomputes shares within the rows so they sum to 100", () => {
    const rows = withShareOf([{ revenue: 300, sharePercent: 3 }, { revenue: 100, sharePercent: 1 }])
    expect(rows.map((r) => r.sharePercent)).toEqual([75, 25])
  })
  it("rounds to one decimal like the report, and handles zero revenue", () => {
    expect(withShareOf([{ revenue: 1, sharePercent: 0 }, { revenue: 2, sharePercent: 0 }]).map((r) => r.sharePercent)).toEqual([33.3, 66.7])
    expect(withShareOf([{ revenue: 0, sharePercent: 9 }]).map((r) => r.sharePercent)).toEqual([0])
    expect(withShareOf([])).toEqual([])
  })
})
