import { describe, expect, it } from "vitest"
import { minSaleDate, saleDateError } from "./saleDate"

describe("sale date limits (sale-date.md AC1, AC4)", () => {
  it("staff: 30 days back; master: 1 April of this financial year", () => {
    expect(minSaleDate("2026-12-26", false)).toBe("2026-11-26")
    expect(minSaleDate("2026-12-26", true)).toBe("2026-04-01")
    expect(minSaleDate("2027-02-10", true)).toBe("2026-04-01")
  })
  it("never crosses into the previous financial year, for staff either", () => {
    expect(minSaleDate("2027-04-05", false)).toBe("2027-04-01")
    expect(minSaleDate("2027-04-01", true)).toBe("2027-04-01")
    expect(minSaleDate("2027-03-31", true)).toBe("2026-04-01")
  })
  it("untouched, today and the edge day are fine", () => {
    for (const d of ["", "2026-12-26", "2026-12-25", "2026-11-26"]) expect(saleDateError(d, "2026-12-26", false)).toBeNull()
    expect(saleDateError("2026-04-01", "2026-12-26", true)).toBeNull()
  })
  it("future, too old for staff, earlier year", () => {
    expect(saleDateError("2026-12-27", "2026-12-26", true)).toBe("sales.saleDate.future")
    expect(saleDateError("2026-11-25", "2026-12-26", false)).toBe("sales.saleDate.tooOld")
    expect(saleDateError("2026-03-31", "2026-12-26", true)).toBe("sales.saleDate.earlierYear")
    expect(saleDateError("2026-03-31", "2026-12-26", false)).toBe("sales.saleDate.earlierYear")
  })
})
