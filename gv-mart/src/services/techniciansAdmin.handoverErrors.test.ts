import { describe, expect, it } from "vitest"
import en from "@/lib/i18n/en.json"
import ta from "@/lib/i18n/ta.json"
import { handoverErrorKey } from "./techniciansAdmin"

// Technician stock 1.1 — admin hand-over screen shows plain text, never the server's raw message (function names, ids).
describe("handoverErrorKey", () => {
  it.each([
    ["create_spare_handover: your signature is required", "technicians.spares.errors.signRequired"],
    ["create_spare_handover: only spares can be handed over for now", "technicians.spares.errors.sparesOnly"],
    ["create_spare_handover: item spare 3f2a-uuid is not an active product, spare or gift, or its quantity is not above 0 (qty 1)", "technicians.spares.errors.itemInactive"],
    ["create_spare_handover: technician not found or inactive", "technicians.spares.errors.technicianNotFound"],
    ["cancel_spare_handover: the technician already accepted this hand-over; take the stock back with a return", "technicians.spares.errors.alreadyAccepted"],
    ["admin_sign_spare_handover: this hand-over is already confirmed", "technicians.spares.errors.notWaiting"],
    ["admin_sign_spare_handover: this hand-over is already signed by the office", "technicians.spares.errors.notWaiting"],
    ["cancel_spare_handover: hand-over 3f2a not found", "technicians.spares.errors.notWaiting"],
    ["something unexpected", "technicians.spares.errors.saveFailed"],
  ])("%s -> %s", (message, key) => {
    expect(handoverErrorKey({ message, code: "P0001" })).toBe(key)
    expect(handoverErrorKey(new Error(message))).toBe(key)
  })

  it("no message at all -> generic key", () => {
    expect(handoverErrorKey(null)).toBe("technicians.spares.errors.saveFailed")
    expect(handoverErrorKey("x")).toBe("technicians.spares.errors.saveFailed")
  })

  it("every key it returns, and the new admin screen keys, exist in en and ta", () => {
    const get = (o: unknown, k: string) => k.split(".").reduce<unknown>((a, p) => (a as Record<string, unknown> | undefined)?.[p], o)
    for (const k of [
      "signRequired", "sparesOnly", "itemInactive", "technicianNotFound", "alreadyAccepted", "notWaiting", "saveFailed",
    ].map((k) => `technicians.spares.errors.${k}`).concat(["technicians.spares.overWarehouse", "technicians.spares.givenColumn", "technicians.spares.receivedColumn"])) {
      expect(typeof get(en, k), `en ${k}`).toBe("string")
      expect(typeof get(ta, k), `ta ${k}`).toBe("string")
    }
  })
})
