import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"
import type { OwnStockSpare } from "@/lib/ownStock"
import type { SelectedSpare } from "./SpareSelectStep"

// Tester (technician stock 1.2): edge cases of the job spare picker not covered by SpareSelectStep.ownStock.test.ts.
// The complaint-type suggestions return one spare here so the "suggestions hidden when ON" rule can be seen.
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (k: string, o?: Record<string, unknown>) => (o ? `${k}|${Object.entries(o).map(([a, b]) => `${a}=${b}`).join("|")}` : k) }) }))
vi.mock("@tanstack/react-query", () => ({ useQueryClient: () => ({ invalidateQueries: () => undefined }) }))
vi.mock("@/hooks/useTechnician", () => ({
  useSpareSearch: () => ({ data: [], isFetching: false }),
  useSparesForComplaintType: () => ({ data: [{ id: "sug", name: "Suggested membrane", sku: null, price: 900, standard_time_minutes: null }] }),
}))
vi.mock("@/hooks/useDueParts", () => ({ useDueParts: () => ({ data: [] }), filterDueOrOverdueParts: () => [] }))
vi.mock("@/lib/offline/outbox", () => ({ enqueue: async () => undefined }))

import { SpareSelectStep } from "./SpareSelectStep"

const filter: OwnStockSpare = { spareId: "f", name: "Sediment filter", sku: "SF1", price: 150, standardTimeMinutes: 10, held: 2 }
const line = (qty: number, spareId = "f", name = "Sediment filter"): SelectedSpare => ({ spareId, name, sku: null, price: 150, qty, standardTimeMinutes: null })

const render = (p: { selected?: SelectedSpare[]; myStock?: OwnStockSpare[]; ownStockOnly?: boolean }) =>
  renderToStaticMarkup(
    createElement(SpareSelectStep, {
      orgId: "o",
      complaintTypeId: "ct",
      customerId: "c",
      visitId: "v",
      selected: p.selected ?? [],
      onChange: () => undefined,
      custom: [],
      onCustomChange: () => undefined,
      myStock: "myStock" in p ? p.myStock : [filter],
      myStockFailed: false,
      onRetryMyStock: () => undefined,
      ownStockOnly: p.ownStockOnly ?? false,
    })
  )

describe("AC5 edge: switch OFF", () => {
  it("a catalogue spare he does not hold at all warns with held 0 (not blocked)", () => {
    const html = render({ selected: [line(1, "x", "Membrane")] })
    expect(html).toContain("technician.onsite.spares.overHeldNoneWarning|name=Membrane|held=0")
    expect(html).not.toContain("overHeldBlocked")
  })
  it("a warning is not an alert (role=alert only when blocked)", () => {
    expect(render({ selected: [line(3)] })).not.toContain('role="alert"')
  })
  it("unknown stock (not loaded yet) shows no warning", () => {
    expect(render({ myStock: undefined, selected: [line(5)] })).not.toContain("overHeldWarning")
  })
  it("complaint-type suggestions still show", () => {
    expect(render({})).toContain("Suggested membrane")
  })
  it("the qty box is not capped at what he holds", () => {
    expect(render({ selected: [line(1)] })).not.toMatch(/max="/)
  })
})

describe("AC5 edge: switch ON", () => {
  it("complaint-type suggestions are hidden", () => {
    const html = render({ ownStockOnly: true })
    expect(html).not.toContain("Suggested membrane")
    expect(html).not.toContain("technician.onsite.spares.suggestedTitle")
  })
  it("a line within what he holds is not blocked and not marked invalid", () => {
    const html = render({ ownStockOnly: true, selected: [line(2)] })
    expect(html).not.toContain("overHeldBlocked")
    expect(html).toContain('aria-invalid="false"')
  })
  it("the same spare on two lines is summed (1 + 2 > 2) and blocked", () => {
    expect(render({ ownStockOnly: true, selected: [line(1), { ...line(2), spareId: "f" }] })).toContain("overHeldBlocked|name=Sediment filter|held=2")
  })
  it("empty own stock: My stock says so and any picked line is blocked", () => {
    const html = render({ ownStockOnly: true, myStock: [], selected: [line(1)] })
    expect(html).toContain("technician.onsite.spares.myStockEmpty")
    expect(html).toContain("overHeldNoneBlocked|name=Sediment filter|held=0")
  })
})
