import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it, vi } from "vitest"

// Technician stock 1.2 installation cap (owner): units of the job's product capped at what the sale allows.
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (k: string, o?: Record<string, unknown>) => (o ? `${k}|${Object.entries(o).map(([a, b]) => `${a}=${b}`).join("|")}` : k) }) }))
vi.mock("@/hooks/useTechnician", () => ({ useProductSearch: () => ({ data: [], isFetching: false }) }))

import { InstallationSelectStep, type SelectedInstallation } from "./InstallationSelectStep"

const render = (selected: SelectedInstallation[], cap: { productId: string; name: string; left: number } | null) =>
  renderToStaticMarkup(createElement(InstallationSelectStep, { orgId: "o", selected, onChange: () => undefined, cap }))

describe("InstallationSelectStep cap", () => {
  it("says how many units can still be logged and caps the qty box", () => {
    const html = render([{ productId: "p1", name: "RO unit", qty: 1 }], { productId: "p1", name: "RO unit", left: 2 })
    expect(html).toContain("technician.onsite.installations.capLeft|count=2|name=RO unit")
    expect(html).toMatch(/max="2"/)
    expect(html).toContain('aria-invalid="false"')
  })
  it("a draft over the cap is marked invalid", () => {
    expect(render([{ productId: "p1", name: "RO unit", qty: 3 }], { productId: "p1", name: "RO unit", left: 2 })).toContain('aria-invalid="true"')
  })
  it("all sold units already logged says so", () => {
    expect(render([], { productId: "p1", name: "RO unit", left: 0 })).toContain("technician.onsite.installations.capReached|count=0|name=RO unit")
  })
  it("another product and no cap known are not capped", () => {
    const html = render([{ productId: "p2", name: "Softener", qty: 5 }], { productId: "p1", name: "RO unit", left: 1 })
    expect(html).not.toMatch(/max="/)
    expect(render([{ productId: "p1", name: "RO unit", qty: 5 }], null)).not.toContain("capLeft")
  })
})

describe("InstallationSelectStep cap - tester edge cases", () => {
  it("CAP edge: a draft line kept after all units were logged (left 0) is marked invalid", () => {
    const html = render([{ productId: "p1", name: "RO unit", qty: 1 }], { productId: "p1", name: "RO unit", left: 0 })
    expect(html).toContain('aria-invalid="true"')
    expect(html).toContain("technician.onsite.installations.capReached")
  })
  it("CAP edge: exactly at the cap is valid", () => {
    expect(render([{ productId: "p1", name: "RO unit", qty: 2 }], { productId: "p1", name: "RO unit", left: 2 })).toContain('aria-invalid="false"')
  })
  it("CAP edge: no sale linked (cap 1) caps the qty box at 1", () => {
    expect(render([{ productId: "p1", name: "RO unit", qty: 1 }], { productId: "p1", name: "RO unit", left: 1 })).toMatch(/max="1"/)
  })
})

describe("InstallationSelectStep cap - UI/UX fix round", () => {
  it("a selected line with no units left tells him to remove it (alert)", () => {
    const html = render([{ productId: "p1", name: "RO unit", qty: 1 }], { productId: "p1", name: "RO unit", left: 0 })
    expect(html).toMatch(/role="alert"[^>]*>.*technician.onsite.installations.capRemove\|count=0\|name=RO unit/)
  })
  it("a draft line above a non-zero cap says how many are allowed (alert)", () => {
    const html = render([{ productId: "p1", name: "RO unit", qty: 3 }], { productId: "p1", name: "RO unit", left: 2 })
    expect(html).toMatch(/role="alert"[^>]*>.*technician.onsite.installations.capLeft\|count=2\|name=RO unit/)
  })
  it("no alert when within the cap", () => {
    expect(render([{ productId: "p1", name: "RO unit", qty: 2 }], { productId: "p1", name: "RO unit", left: 2 })).not.toContain('role="alert"')
  })
  it("remove buttons name the product", () => {
    expect(render([{ productId: "p1", name: "RO unit", qty: 1 }], null)).toContain('aria-label="technician.onsite.installations.removeItem|name=RO unit"')
  })
})
