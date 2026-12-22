import { describe, expect, it, vi } from "vitest"

vi.mock("@/lib/supabase", () => ({ supabase: {} }))

import { deliveryPickUpPending } from "./technician"
import en from "@/lib/i18n/en.json"
import ta from "@/lib/i18n/ta.json"

describe("AC5 delivery job: pick up at the office before the route/arrival step", () => {
  it("delivery not yet picked up, no visit -> route button hidden", () => {
    expect(deliveryPickUpPending({ includes_delivery: true, delivery_picked_up_at: null }, false)).toBe(true)
  })
  it("picked up -> route button shown", () => {
    expect(deliveryPickUpPending({ includes_delivery: true, delivery_picked_up_at: "2026-12-02T04:00:00Z" }, false)).toBe(false)
  })
  it("edge: a visit already open (started before this rule) is never blocked", () => {
    expect(deliveryPickUpPending({ includes_delivery: true, delivery_picked_up_at: null }, true)).toBe(false)
  })
  it("step F: an accept queued offline opens the route (the outbox sends it before the visit)", () => {
    expect(deliveryPickUpPending({ includes_delivery: true, delivery_picked_up_at: null }, false, true)).toBe(false)
  })
  it("non-delivery jobs are unchanged", () => {
    expect(deliveryPickUpPending({ includes_delivery: false }, false)).toBe(false)
    expect(deliveryPickUpPending({}, false)).toBe(false)
  })
  it("technician + admin strings exist in en and ta", () => {
    for (const k of Object.keys(en.technician.delivery) as (keyof typeof en.technician.delivery)[]) expect(ta.technician.delivery[k]).toBeTruthy()
    expect(ta.service.detail.deliveryPickedUp && ta.service.detail.deliveryNotPickedUp).toBeTruthy()
  })
})
