import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import "@/lib/i18n"
import { PeriodFilter } from "./PeriodFilter"
import type { PeriodValue } from "@/services/reports"

const noop = () => {}
const render = (props: Partial<Parameters<typeof PeriodFilter>[0]> & { value: PeriodValue }) =>
  renderToStaticMarkup(createElement(PeriodFilter, { onChange: noop, ...props }))
const pressed = (html: string) => [...html.matchAll(/aria-pressed="true"[^>]*>([^<]*)</g)].map((m) => m[1])

describe("service-time-filter PeriodFilter", () => {
  it("AC6 without `all`: no All time button, active mode highlighted, input shown (other screens unchanged)", () => {
    const html = render({ value: { mode: "month", month: "2026-12" } })
    expect(html).not.toContain(">All time<")
    expect(pressed(html)).toEqual(["Month"])
    expect(html).toContain('type="month"')
    expect(html).not.toContain('role="group"')
  })

  it("AC1 all.active: only All time is highlighted and no date inputs are shown", () => {
    const html = render({ value: { mode: "month", month: "2026-12" }, all: { active: true, onSelect: noop }, label: "Raised" })
    expect(pressed(html)).toEqual(["All time"])
    expect(html).not.toContain("<input")
    expect(html).toMatch(/role="group" aria-labelledby="[^"]+"/)
    expect(html).toContain(">Raised<")
  })

  it("Custom with `all`: the duplicate All time preset is hidden, other presets stay", () => {
    const html = render({ value: { mode: "range", range: { from: "2026-12-01", to: "2026-12-10" } }, all: { active: false, onSelect: noop } })
    expect(html.match(/>All time</g)).toHaveLength(1)
    expect(html).toContain(">This month<")
  })

  it("Custom without `all` still shows the All time preset (Reports unchanged)", () => {
    const html = render({ value: { mode: "range", range: { from: "2026-12-01", to: "2026-12-10" } } })
    expect(html.match(/>All time</g)).toHaveLength(1)
  })
})
