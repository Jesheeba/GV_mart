import { describe, expect, it } from "vitest"
import { parseMinNumber } from "./MinNumberInput"

describe("parseMinNumber (quantity boxes: backspace must be able to clear the 1)", () => {
  it("blank text while editing is allowed and commits nothing (bug: the 1 could not be removed)", () => {
    expect(parseMinNumber("")).toBeNull()
    expect(parseMinNumber("  ")).toBeNull()
  })
  it("typing 2 after clearing gives 2, not 12 or 21", () => {
    expect(parseMinNumber("2")).toBe(2)
  })
  it("accepts multi-digit quantities", () => {
    expect(parseMinNumber("20")).toBe(20)
  })
  it("below the minimum commits nothing (0 or negative)", () => {
    expect(parseMinNumber("0")).toBeNull()
    expect(parseMinNumber("-3")).toBeNull()
    expect(parseMinNumber("0", 0)).toBe(0)
  })
  it("decimals round down to a whole number", () => {
    expect(parseMinNumber("2.7")).toBe(2)
  })
  it("caps at max", () => {
    expect(parseMinNumber("5000", 1, 999)).toBe(999)
  })
  it("non-numbers commit nothing", () => {
    expect(parseMinNumber("abc")).toBeNull()
    expect(parseMinNumber("e")).toBeNull()
  })
})
