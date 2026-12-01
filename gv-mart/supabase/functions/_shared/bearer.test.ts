import { describe, expect, it } from "vitest"
import { bearerMatches } from "./bearer"

describe("bearerMatches (constant-time cron secret check)", () => {
  it("accepts exactly 'Bearer <secret>'", () => {
    expect(bearerMatches("Bearer s3cret", "s3cret")).toBe(true)
  })
  it("refuses a wrong, shorter, longer, missing or differently-cased header", () => {
    expect(bearerMatches("Bearer s3creT", "s3cret")).toBe(false)
    expect(bearerMatches("Bearer s3cre", "s3cret")).toBe(false)
    expect(bearerMatches("Bearer s3cret!", "s3cret")).toBe(false)
    expect(bearerMatches(null, "s3cret")).toBe(false)
    expect(bearerMatches("", "s3cret")).toBe(false)
    expect(bearerMatches("bearer s3cret", "s3cret")).toBe(false)
  })
})
