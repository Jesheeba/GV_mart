import { beforeEach, describe, expect, it, vi } from "vitest"
import en from "@/lib/i18n/en.json"
import ta from "@/lib/i18n/ta.json"

// Technician stock 1.5 (step E) — suggested hand-over quantities: RPC shape, merging into the form, plain refusals.
// AC9 = feature acceptance criterion 9 ("Suggest fills last-30-days use minus balance"); the arithmetic itself is
// server-side and covered by supabase/tests/tech_stock_suggest.test.sql.
let rpcResult: { data?: unknown; error: { message: string; code?: string } | null } = { data: [], error: null }
const rpc = vi.fn(async (_fn: string, _args: Record<string, unknown>) => rpcResult)
vi.mock("@/lib/supabase", () => ({ supabase: { rpc: (f: string, a: Record<string, unknown>) => rpc(f, a) } }))

import { handoverErrorKey, mergeSuggestedLines, suggestHandoverQty } from "./techniciansAdmin"

const row = (spare_id: string, suggested_qty: number) => ({ spare_id, spare_name: spare_id, spare_sku: null, used_30d: suggested_qty, balance: 0, on_the_way: 0, suggested_qty })

beforeEach(() => {
  vi.clearAllMocks()
  rpcResult = { data: [], error: null }
})

describe("suggestHandoverQty", () => {
  it("AC9 calls suggest_handover_qty for the chosen technician and returns its rows in server order", async () => {
    rpcResult = { data: [row("s3", 4), row("s1", 3)], error: null }
    await expect(suggestHandoverQty("t1")).resolves.toEqual([row("s3", 4), row("s1", 3)])
    expect(rpc).toHaveBeenCalledWith("suggest_handover_qty", { p_technician_id: "t1" })
  })

  it("empty state: nothing to suggest -> empty list (null data too)", async () => {
    rpcResult = { data: null, error: null }
    await expect(suggestHandoverQty("t1")).resolves.toEqual([])
  })

  it("a refusal is thrown, and maps to plain text", async () => {
    rpcResult = { error: { message: "suggest_handover_qty: only master or operation_admin can see suggestions", code: "P0001" } }
    const err = await suggestHandoverQty("t1").catch((e: unknown) => e)
    expect(handoverErrorKey(err)).toBe("technicians.spares.suggest.notAllowed")
    expect(handoverErrorKey({ message: "suggest_handover_qty: technician not found" })).toBe("technicians.spares.errors.technicianNotFound")
  })
})

describe("mergeSuggestedLines", () => {
  const blank = { itemType: "spare", itemId: "", qty: 1 }

  it("AC9 fills a blank form with one editable spare line per suggestion, qty = suggested", () => {
    const r = mergeSuggestedLines([blank], [row("s3", 4), row("s1", 3)])
    expect(r).toEqual({ added: 2, lines: [{ itemType: "spare", itemId: "s3", qty: 4 }, { itemType: "spare", itemId: "s1", qty: 3 }] })
  })

  it("keeps lines the office already filled (any type) and their typed qty; does not add a spare twice", () => {
    const typed = [{ itemType: "spare", itemId: "s1", qty: 10 }, { itemType: "product", itemId: "p1", qty: 1 }, blank]
    const r = mergeSuggestedLines(typed, [row("s3", 4), row("s1", 3)])
    expect(r.added).toBe(1)
    expect(r.lines).toEqual([typed[0], typed[1], { itemType: "spare", itemId: "s3", qty: 4 }])
  })

  it("a product with the same id as a suggested spare does not block the spare", () => {
    const r = mergeSuggestedLines([{ itemType: "product", itemId: "x", qty: 1 }], [row("x", 2)])
    expect(r.added).toBe(1)
  })

  it("nothing new to add -> added 0 (the page then leaves the form alone)", () => {
    expect(mergeSuggestedLines([{ itemType: "spare", itemId: "s1", qty: 2 }], [row("s1", 3)]).added).toBe(0)
    expect(mergeSuggestedLines([blank], []).added).toBe(0)
  })

  it("never adds a zero or negative quantity", () => {
    expect(mergeSuggestedLines([blank], [row("s1", 0), row("s2", -1)]).added).toBe(0)
  })
})

describe("QA step E additions", () => {
  const blank = { itemType: "spare", itemId: "", qty: 1 }

  it("AC9 keeps server order (biggest first) when appending suggestions after filled lines", () => {
    const filled = { itemType: "gift", itemId: "g1", qty: 2 }
    const r = mergeSuggestedLines([filled, blank, blank], [row("s3", 4), row("s1", 3), row("s9", 1)])
    expect(r.lines.map((l) => l.itemId)).toEqual(["g1", "s3", "s1", "s9"])
    expect(r.added).toBe(3)
  })

  it("does not mutate the lines it was given (React state stays untouched until setLines)", () => {
    const lines = [{ itemType: "spare", itemId: "s1", qty: 7 }, blank]
    const copy = structuredClone(lines)
    mergeSuggestedLines(lines, [row("s2", 2)])
    expect(lines).toEqual(copy)
  })

  it("error: an unknown / network failure maps to saveFailed (the page shows suggest.failed)", async () => {
    rpcResult = { error: { message: "Failed to fetch" } }
    const err = await suggestHandoverQty("t1").catch((e: unknown) => e)
    expect(handoverErrorKey(err)).toBe("technicians.spares.errors.saveFailed")
  })

  it("SEC refusal text maps to suggest.notAllowed, not the dispute 'only master' text", () => {
    expect(handoverErrorKey({ message: "suggest_handover_qty: only master or operation_admin can see suggestions" }))
      .toBe("technicians.spares.suggest.notAllowed")
    expect(handoverErrorKey({ message: "resolve: only master or operation_admin can close" }))
      .toBe("technicians.spares.disputeErrors.notAllowed")
  })

  it("i18n: lineMeta and added_* interpolate their placeholders in en and ta", () => {
    for (const lang of [en, ta] as unknown as { technicians: { spares: { suggest: Record<string, string> } } }[]) {
      const s = lang.technicians.spares.suggest
      expect(s.lineMeta).toContain("{{used}}")
      expect(s.lineMeta).toContain("{{held}}")
      expect(s.lineMeta).toContain("{{qty}}")
      expect(s.lineMeta).toContain("{{pending}}")
      expect(s.added_one).toContain("{{count}}")
      expect(s.added_other).toContain("{{count}}")
    }
  })
})

describe("i18n", () => {
  it("every Suggest key exists in en and ta", () => {
    const keys = ["button", "hint", "pickTechnician", "none", "added_one", "added_other", "alreadyOnForm", "lineMeta", "failed", "notAllowed"]
    for (const lang of [en, ta] as unknown as { technicians: { spares: { suggest: Record<string, string> } } }[]) {
      for (const k of keys) expect(lang.technicians.spares.suggest[k], k).toBeTruthy()
    }
  })
})
