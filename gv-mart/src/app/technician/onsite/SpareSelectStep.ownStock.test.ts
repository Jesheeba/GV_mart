import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"
import type { OwnStockSpare } from "@/lib/ownStock"
import type { SelectedSpare } from "./SpareSelectStep"

// Technician stock 1.2 (build-docs/features/technician-stock.md): "My stock" first; more than held warns (OFF) or is
// blocked (ON); with ON the catalogue search and typed spares are hidden.
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (k: string, o?: Record<string, unknown>) => (o ? `${k}|${Object.entries(o).map(([a, b]) => `${a}=${b}`).join("|")}` : k) }) }))
vi.mock("@tanstack/react-query", () => ({ useQueryClient: () => ({ invalidateQueries: () => undefined }) }))
vi.mock("@/hooks/useTechnician", () => ({ useSpareSearch: () => ({ data: [], isFetching: false }), useSparesForComplaintType: () => ({ data: [] }) }))
vi.mock("@/hooks/useDueParts", () => ({ useDueParts: () => ({ data: [] }), filterDueOrOverdueParts: () => [] }))
vi.mock("@/lib/offline/outbox", () => ({ enqueue: async () => undefined }))

import { SpareSelectStep } from "./SpareSelectStep"

const filter: OwnStockSpare = { spareId: "f", name: "Sediment filter", sku: "SF1", price: 150, standardTimeMinutes: 10, held: 2 }
const line = (qty: number, spareId = "f", name = "Sediment filter"): SelectedSpare => ({ spareId, name, sku: null, price: 150, qty, standardTimeMinutes: null })

const render = (p: { selected?: SelectedSpare[]; myStock?: OwnStockSpare[]; myStockFailed?: boolean; ownStockOnly?: boolean; custom?: { id: string; name: string; qty: number; price: string }[] }) =>
  renderToStaticMarkup(
    createElement(SpareSelectStep, {
      orgId: "o",
      complaintTypeId: null,
      customerId: "c",
      visitId: "v",
      selected: p.selected ?? [],
      onChange: () => undefined,
      custom: p.custom ?? [],
      onCustomChange: () => undefined,
      myStock: "myStock" in p ? p.myStock : [filter],
      myStockFailed: p.myStockFailed ?? false,
      onRetryMyStock: () => undefined,
      ownStockOnly: p.ownStockOnly ?? false,
    })
  )

describe("My stock section", () => {
  it("lists his spares with the quantity he holds, before the search", () => {
    const html = render({})
    expect(html).toContain("technician.onsite.spares.myStockTitle")
    expect(html).toContain("Sediment filter")
    expect(html).toContain("technician.onsite.spares.held|qty=2")
    expect(html.indexOf("technician.onsite.spares.myStockTitle")).toBeLessThan(html.indexOf("technician.onsite.spares.searchPlaceholder"))
  })
  it("empty stock says so; a failed load says so; loading shows a loader", () => {
    expect(render({ myStock: [] })).toContain("technician.onsite.spares.myStockEmpty")
    expect(render({ myStock: undefined, myStockFailed: true })).toContain("technician.onsite.spares.myStockLoadFailed")
    expect(render({ myStock: undefined })).toContain("common.loading")
  })
  // UI/UX fix round: a picked chip stays focusable (not disabled, no aria-pressed), shows a check and says "added".
  it("a spare already on the bill is marked added in My stock (focusable, aria-disabled, check + sr-only text)", () => {
    const html = render({ selected: [line(1)] })
    expect(html).toMatch(/<button type="button" aria-disabled="true" class="[^"]*min-h-11/)
    expect(html).not.toContain("aria-pressed")
    expect(html).toContain("lucide-check")
    expect(html).toContain('<span class="sr-only">, technician.onsite.spares.added</span>')
  })
  it("My stock chips are at least 44px tall (min-h-11)", () => {
    expect(render({})).toMatch(/<button type="button" aria-disabled="false" class="[^"]*min-h-11/)
  })
  it("a failed load offers Try again; red when ON, amber when OFF", () => {
    const on = render({ myStock: undefined, myStockFailed: true, ownStockOnly: true })
    expect(on).toContain("technician.onsite.spares.myStockRetry")
    expect(on).toMatch(/role="alert" class="text-xs text-danger">technician.onsite.spares.myStockLoadFailed/)
    const off = render({ myStock: undefined, myStockFailed: true })
    expect(off).toMatch(/role="alert" class="text-xs text-warning">technician.onsite.spares.myStockLoadFailed/)
  })
  it("remove buttons name the spare", () => {
    expect(render({ selected: [line(1)] })).toContain('aria-label="technician.onsite.spares.removeItem|name=Sediment filter"')
  })
})

describe("switch OFF (default)", () => {
  it("more than held shows a warning, search and typed-spare entry stay", () => {
    const html = render({ selected: [line(3)] })
    expect(html).toContain("technician.onsite.spares.overHeldWarning|name=Sediment filter|held=2")
    expect(html).not.toContain("overHeldBlocked")
    expect(html).toContain("technician.onsite.spares.searchPlaceholder")
    expect(html).toContain("technician.onsite.spares.addCustom")
  })
  it("within what he holds shows no warning", () => {
    expect(render({ selected: [line(2)] })).not.toContain("overHeldWarning")
  })
})

describe("switch ON (own stock only)", () => {
  it("hides the catalogue search, suggestions and typed-spare entry, and says why", () => {
    const html = render({ ownStockOnly: true })
    expect(html).toContain("technician.onsite.spares.ownStockOnly")
    expect(html).not.toContain("technician.onsite.spares.searchPlaceholder")
    expect(html).not.toContain("technician.onsite.spares.addCustom")
  })
  it("more than held is blocked (alert) and the qty box is capped at what he holds", () => {
    const html = render({ ownStockOnly: true, selected: [line(3)] })
    expect(html).toContain("technician.onsite.spares.overHeldBlocked|name=Sediment filter|held=2")
    expect(html).toContain('role="alert"')
    expect(html).toMatch(/max="2"/)
  })
  it("a spare he does not hold at all is blocked", () => {
    expect(render({ ownStockOnly: true, selected: [line(1, "x", "Membrane")] })).toContain("overHeldNoneBlocked|name=Membrane|held=0")
  })
  it("typed spares left over from before are flagged to remove", () => {
    expect(render({ ownStockOnly: true, custom: [{ id: "c1", name: "Pressure switch", qty: 1, price: "" }] })).toContain("technician.onsite.spares.customBlocked")
  })
  it("unknown stock (not loaded) never blocks", () => {
    expect(render({ ownStockOnly: true, myStock: undefined, selected: [line(5)] })).not.toContain("overHeldBlocked")
  })
})
