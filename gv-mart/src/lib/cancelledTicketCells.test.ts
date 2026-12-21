import { describe, expect, it } from "vitest"
import { cancelledTicketCells } from "./cancelledTicketCells"
import { TICKET_SELECT_FOR_TEST } from "@/services/service"

const base = {
  products: { name: "RO X1" },
  unlisted_product_name: null,
  cancellation_reason: "Customer not at home",
  cancelled_by_profile: { full_name: "Ramesh Kumar" },
  cancelled_at: "2026-12-21T09:11:00Z",
}

describe("service-cancelled-columns", () => {
  it("AC2 shows product, reason, cancelled by and cancelled time", () => {
    expect(cancelledTicketCells(base)).toEqual({
      product: "RO X1",
      reason: "Customer not at home",
      cancelledBy: "Ramesh Kumar",
      cancelledAt: "2026-12-21T09:11:00Z",
    })
  })
  it("AC3 falls back to the unlisted product name", () => {
    expect(cancelledTicketCells({ ...base, products: null, unlisted_product_name: " Kent Pearl " }).product).toBe("Kent Pearl")
  })
  it("AC4 missing values become null (shown as —)", () => {
    expect(
      cancelledTicketCells({ products: null, unlisted_product_name: "  ", cancellation_reason: "  ", cancelled_by_profile: null, cancelled_at: null })
    ).toEqual({ product: null, reason: null, cancelledBy: null, cancelledAt: null })
  })
  it("AC5 ticket query names the cancelled_by FK explicitly (service_tickets has several FKs to profiles)", () => {
    expect(TICKET_SELECT_FOR_TEST).toContain("cancelled_by_profile:profiles!service_tickets_cancelled_by_fkey(full_name)")
  })
})
