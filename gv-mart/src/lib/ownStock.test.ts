import { describe, expect, it } from "vitest"
import { installationQtyCap, installationsOverCap, ownStockShortfalls, sparesStepBlocked, subtractQueuedSpares, type OwnStockSpare } from "./ownStock"

const stock: OwnStockSpare[] = [
  { spareId: "a", name: "Filter", sku: null, price: 100, standardTimeMinutes: null, held: 2 },
  { spareId: "b", name: "Tap", sku: null, price: 50, standardTimeMinutes: null, held: 1 },
]

describe("ownStockShortfalls (job spare picker)", () => {
  it("nothing short when every line is within what he holds", () => {
    expect(ownStockShortfalls([{ spareId: "a", name: "Filter", qty: 2 }, { spareId: "b", name: "Tap", qty: 1 }], stock)).toEqual([])
  })
  it("more than held is short, with need and held", () => {
    expect(ownStockShortfalls([{ spareId: "a", name: "Filter", qty: 3 }], stock)).toEqual([{ spareId: "a", name: "Filter", need: 3, held: 2 }])
  })
  it("a spare he does not hold is short with held 0", () => {
    expect(ownStockShortfalls([{ spareId: "z", name: "Membrane", qty: 1 }], stock)).toEqual([{ spareId: "z", name: "Membrane", need: 1, held: 0 }])
  })
  it("the same spare on two lines is summed, as the server does", () => {
    expect(ownStockShortfalls([{ spareId: "b", name: "Tap", qty: 1 }, { spareId: "b", name: "Tap", qty: 1 }], stock)).toEqual([
      { spareId: "b", name: "Tap", need: 2, held: 1 },
    ])
  })
  it("empty bill or empty stock with no lines is never short", () => {
    expect(ownStockShortfalls([], stock)).toEqual([])
    expect(ownStockShortfalls([], [])).toEqual([])
  })
})

describe("installationQtyCap (installation picker)", () => {
  const cap = { productId: "p1", left: 2 }
  it("the job's product is capped at the units left", () => {
    expect(installationQtyCap("p1", cap)).toBe(2)
  })
  it("another product is not capped", () => {
    expect(installationQtyCap("p2", cap)).toBeNull()
  })
  it("no cap known -> null", () => {
    expect(installationQtyCap("p1", null)).toBeNull()
    expect(installationQtyCap("p1", undefined)).toBeNull()
  })
  it("never negative", () => {
    expect(installationQtyCap("p1", { productId: "p1", left: -1 })).toBe(0)
  })
})

describe("tester edge cases (technician stock 1.2)", () => {
  it("AC5 edge: a line exactly at what he holds is not short", () => {
    expect(ownStockShortfalls([{ spareId: "a", name: "Filter", qty: 2 }], stock)).toEqual([])
  })
  it("AC5 edge: one short spare does not flag the covered ones", () => {
    expect(ownStockShortfalls([{ spareId: "a", name: "Filter", qty: 1 }, { spareId: "b", name: "Tap", qty: 2 }], stock)).toEqual([
      { spareId: "b", name: "Tap", need: 2, held: 1 },
    ])
  })
  it("AC5 edge: empty own stock makes every picked line short", () => {
    expect(ownStockShortfalls([{ spareId: "a", name: "Filter", qty: 1 }], [])).toEqual([{ spareId: "a", name: "Filter", need: 1, held: 0 }])
  })
  it("CAP edge: all sold units already logged -> cap 0", () => {
    expect(installationQtyCap("p1", { productId: "p1", left: 0 })).toBe(0)
  })
})

// Fix round: the Spares step's Next-button rules, moved out of OnSiteVisitPage so they are tested.
describe("sparesStepBlocked (Next on the Spares step)", () => {
  const sel = (qty: number, spareId = "a") => [{ spareId, name: "Filter", qty }]
  it("ON + a typed spare blocks", () => {
    expect(sparesStepBlocked(true, 1, [], stock)).toBe(true)
  })
  it("ON + more than held blocks", () => {
    expect(sparesStepBlocked(true, 0, sel(3), stock)).toBe(true)
  })
  it("ON + within held does not block", () => {
    expect(sparesStepBlocked(true, 0, sel(2), stock)).toBe(false)
  })
  it("ON + stock unknown never blocks on quantities (server re-checks), but a typed spare still does", () => {
    expect(sparesStepBlocked(true, 0, sel(99), undefined)).toBe(false)
    expect(sparesStepBlocked(true, 1, [], undefined)).toBe(true)
  })
  it("OFF never blocks", () => {
    expect(sparesStepBlocked(false, 3, sel(99, "z"), stock)).toBe(false)
    expect(sparesStepBlocked(false, 0, sel(99), undefined)).toBe(false)
  })
})

describe("installationsOverCap (Next on the Spares step)", () => {
  const cap = { productId: "p1", left: 2 }
  it("over the cap blocks", () => {
    expect(installationsOverCap([{ productId: "p1", qty: 3 }], cap)).toBe(true)
  })
  it("at the cap does not block", () => {
    expect(installationsOverCap([{ productId: "p1", qty: 2 }], cap)).toBe(false)
  })
  it("under the cap does not block", () => {
    expect(installationsOverCap([{ productId: "p1", qty: 1 }], cap)).toBe(false)
  })
  it("lines of the job's product are summed, as the server does; other products are not capped", () => {
    expect(installationsOverCap([{ productId: "p1", qty: 1 }, { productId: "p1", qty: 2 }], cap)).toBe(true)
    expect(installationsOverCap([{ productId: "p2", qty: 9 }], cap)).toBe(false)
  })
  it("no cap known never blocks; cap 0 blocks any unit", () => {
    expect(installationsOverCap([{ productId: "p1", qty: 9 }], null)).toBe(false)
    expect(installationsOverCap([{ productId: "p1", qty: 1 }], { productId: "p1", left: 0 })).toBe(true)
  })
})

describe("subtractQueuedSpares (bills still waiting in the outbox)", () => {
  it("held drops by the spares of queued bills, summed across bills", () => {
    const out = subtractQueuedSpares(stock, [{ spares: [{ spare_id: "a", qty: 1 }] }, { spares: [{ spare_id: "a", qty: 1 }, { spare_id: "b", qty: 1 }] }])
    expect(out.map((s) => [s.spareId, s.held])).toEqual([["a", 0], ["b", 0]])
  })
  it("never below 0", () => {
    expect(subtractQueuedSpares(stock, [{ spares: [{ spare_id: "b", qty: 5 }] }]).find((s) => s.spareId === "b")!.held).toBe(0)
  })
  it("bills with no spares, old payloads without the key, and null payloads change nothing", () => {
    expect(subtractQueuedSpares(stock, [{ spares: [] }, {}, null, undefined])).toEqual(stock)
  })
  it("two offline bills for the same held spare: the second one is now short", () => {
    const left = subtractQueuedSpares(stock, [{ spares: [{ spare_id: "b", qty: 1 }] }])
    expect(ownStockShortfalls([{ spareId: "b", name: "Tap", qty: 1 }], left)).toEqual([{ spareId: "b", name: "Tap", need: 1, held: 0 }])
  })
})
