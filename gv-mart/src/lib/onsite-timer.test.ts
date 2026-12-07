import { describe, expect, it } from "vitest"
import { formatElapsed, planMinutes, stepStartMs, workLeftMinutes, type TimedStep } from "./onsite-timer"

const T0 = Date.parse("2026-12-02T10:00:00Z")
const at = (min: number) => new Date(T0 + min * 60_000).toISOString()

// 2 spares x 10 min + brand sticker 10 min (acceptance 1 in tech-onsite-timer.md)
const steps = (): TimedStep[] => [
  { id: "a", expectedMinutes: 10, doneAt: null },
  { id: "b", expectedMinutes: 10, doneAt: null },
  { id: "sticker", expectedMinutes: 10, doneAt: null },
]

describe("F1 acceptance 1: work left drops when a step is ticked", () => {
  it("plan = sum of all steps", () => expect(planMinutes(steps())).toBe(30))
  it("nothing ticked: work left = plan", () => expect(workLeftMinutes(steps())).toBe(30))
  it("ticking a 10-min step lowers work left by 10", () => {
    const s = steps()
    s[0].doneAt = at(8)
    expect(workLeftMinutes(s)).toBe(20)
  })
  it("owner example: 100 min plan, tick 'Fix ink' (10) -> 90", () => {
    const s: TimedStep[] = [
      { id: "ink", expectedMinutes: 10, doneAt: null },
      { id: "rest", expectedMinutes: 90, doneAt: null },
    ]
    s[0].doneAt = at(5)
    expect(workLeftMinutes(s)).toBe(90)
  })
  it("all ticked: 0", () => expect(workLeftMinutes(steps().map((s) => ({ ...s, doneAt: at(1) })))).toBe(0))
  it("negative expected minutes never reduce the plan", () => expect(planMinutes([{ id: "x", expectedMinutes: -5, doneAt: null }])).toBe(0))
})

describe("F1 acceptance 3: step start is order-independent", () => {
  it("first tick measures from the visit start", () => {
    expect(stepStartMs(steps(), steps()[1], T0, T0 + 12 * 60_000)).toBe(T0)
  })
  it("ticking step 2 before step 1: step 1 starts at step 2's tick, not the visit start", () => {
    const s = steps()
    s[1].doneAt = at(12)
    expect(stepStartMs(s, s[0], T0, T0 + 20 * 60_000)).toBe(Date.parse(at(12)))
  })
  it("uses the latest tick among other steps", () => {
    const s = steps()
    s[0].doneAt = at(9)
    s[1].doneAt = at(21)
    expect(stepStartMs(s, s[2], T0, T0 + 30 * 60_000)).toBe(Date.parse(at(21)))
  })
  it("ignores the step's own tick and ticks after the moment asked about", () => {
    const s = steps()
    s[0].doneAt = at(40)
    s[2].doneAt = at(5)
    expect(stepStartMs(s, s[2], T0, T0 + 30 * 60_000)).toBe(T0)
  })
  it("no visit start and nothing ticked: null", () => expect(stepStartMs(steps(), steps()[0], null, T0)).toBeNull())
})

describe("F1 acceptance 4: elapsed format", () => {
  it("under an hour", () => expect(formatElapsed(45 * 60 + 7)).toBe("45:07"))
  it("just over an hour", () => expect(formatElapsed(62 * 60 + 14)).toBe("1:02:14"))
  it("100 minutes reads 1:40:00", () => expect(formatElapsed(100 * 60)).toBe("1:40:00"))
  it("seconds padded", () => expect(formatElapsed(65)).toBe("1:05"))
  it("negative / fractional input is clamped", () => {
    expect(formatElapsed(-3)).toBe("0:00")
    expect(formatElapsed(59.9)).toBe("0:59")
  })
})
