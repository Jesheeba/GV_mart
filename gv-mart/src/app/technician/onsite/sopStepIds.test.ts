import { describe, expect, it } from "vitest"
import { BRAND_STICKER_STEP_ID, toServerSopStepId } from "./sopStepIds"

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

describe("sop step ids sent to service_sop_steps (uuid column)", () => {
  it("brand sticker step ticked with no spares picked syncs with a valid uuid, not the local id", () => {
    const id = toServerSopStepId(BRAND_STICKER_STEP_ID)
    expect(id).toMatch(UUID)
    expect(id).not.toBe(BRAND_STICKER_STEP_ID)
  })
  it("two visits' sticker steps never share a row id (upsert onConflict id)", () => {
    expect(toServerSopStepId(BRAND_STICKER_STEP_ID)).not.toBe(toServerSopStepId(BRAND_STICKER_STEP_ID))
  })
  it("spare-derived / template steps keep their existing uuid unchanged", () => {
    const existing = crypto.randomUUID()
    expect(toServerSopStepId(existing)).toBe(existing)
  })
})
