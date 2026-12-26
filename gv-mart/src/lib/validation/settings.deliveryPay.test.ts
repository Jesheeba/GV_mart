import { describe, expect, it } from "vitest"
import { settingsSchema } from "./settings"

// Delivery hand-over D5: "Delivery-only job pay (Rs)" - 0 = off, same 0..100000 range as the DB check.
const field = settingsSchema.shape.delivery_job_pay

describe("D5 settings.delivery_job_pay", () => {
  it("accepts 0 (off) and a whole rupee amount, coerces the typed text", () => {
    const f = field
    expect(f.safeParse("0")).toMatchObject({ success: true, data: 0 })
    expect(f.safeParse("250")).toMatchObject({ success: true, data: 250 })
  })
  it("refuses negative and above 100000", () => {
    const f = field
    expect(f.safeParse(-1).success).toBe(false)
    expect(f.safeParse(100001).success).toBe(false)
  })
})
