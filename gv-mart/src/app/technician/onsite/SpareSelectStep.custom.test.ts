import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

// Technician-added spares (build-docs/features/tech-adhoc-spares.md) — AC1 on every job (owner 2026-12-19: all jobs).
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (k: string) => k }) }))
vi.mock("@tanstack/react-query", () => ({ useQueryClient: () => ({ invalidateQueries: () => undefined }) }))
vi.mock("@/hooks/useTechnician", () => ({ useSpareSearch: () => ({ data: [], isFetching: false }), useSparesForComplaintType: () => ({ data: [] }) }))
vi.mock("@/hooks/useDueParts", () => ({ useDueParts: () => ({ data: [] }), filterDueOrOverdueParts: () => [] }))
vi.mock("@/lib/offline/outbox", () => ({ enqueue: async () => undefined }))

import { SpareSelectStep } from "./SpareSelectStep"

const render = (custom: { id: string; name: string; qty: number; price: string }[]) =>
  renderToStaticMarkup(
    createElement(SpareSelectStep, {
      orgId: "o",
      complaintTypeId: null,
      customerId: "c",
      visitId: "v",
      selected: [],
      onChange: () => undefined,
      custom,
      onCustomChange: () => undefined,
      myStock: [],
      myStockFailed: false,
      onRetryMyStock: () => undefined,
      ownStockOnly: false,
    })
  )

describe("AC1 Spares step offers a spare not in inventory", () => {
  it("shows the add button with no ticket/product condition", () => {
    const html = render([])
    expect(html).toContain("technician.onsite.spares.addCustom")
    expect(html).toContain("technician.onsite.spares.noneSelected")
  })
  it("lists an added spare with the not-in-inventory badge and a qty box", () => {
    const html = render([{ id: "c1", name: "Pressure switch 24V", qty: 2, price: "" }])
    expect(html).toContain("Pressure switch 24V")
    expect(html).toContain("technician.onsite.spares.customBadge")
    expect(html).toContain('value="2"')
    expect(html).not.toContain("technician.onsite.spares.noneSelected")
  })
})
