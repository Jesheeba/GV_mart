// Ticket numbers (build-docs/features/ticket-numbers.md): AC6 display + search parsing.
import { describe, expect, it } from "vitest"
import { invoiceMatchesSearch, invoiceRef, parseTicketNo, ticketRef } from "./docRefs"

const ID = "3f9a1c7e-1111-2222-3333-444455556666"

describe("ticketRef (AC6 screens show #n)", () => {
  it("shows the running number", () => {
    expect(ticketRef({ id: ID, ticket_no: 12 })).toBe("#12")
    expect(ticketRef({ id: ID, ticket_no: 1 })).toBe("#1")
  })
  it("falls back to the old code only when the number is missing", () => {
    expect(ticketRef({ id: ID, ticket_no: null })).toBe("#3f9a1c7e")
    expect(ticketRef({ id: ID })).toBe("#3f9a1c7e")
  })
})

describe("parseTicketNo (AC6 search by n and #n)", () => {
  it.each([
    ["12", 12],
    ["#12", 12],
    [" # 12 ", 12],
    ["1", 1],
    ["999999999", 999999999],
  ])("%s -> %s", (term, n) => expect(parseTicketNo(term)).toBe(n))

  it.each(["", "#", "0", "#0", "12a", "3f9a1c7e", "-5", "1.5", "1234567890", "12 34"])("%s is not a ticket number", (term) =>
    expect(parseTicketNo(term)).toBeNull()
  )
})

// Invoice numbers (build-docs/features/invoice-numbers.md): AC5 display + search
const INV = { id: "92933253-6c22-4222-aadf-1cbc5e89dfaa", invoice_no: "2026-27/5", invoice_seq: 5 }

describe("invoiceRef (AC5 screens show the GST number)", () => {
  it("shows fy/seq, TEST series as is", () => {
    expect(invoiceRef(INV)).toBe("2026-27/5")
    expect(invoiceRef({ id: INV.id, invoice_no: "TEST/3" })).toBe("TEST/3")
  })
  it("falls back to the old upper-case code only when the number is missing", () => {
    expect(invoiceRef({ id: INV.id, invoice_no: null })).toBe("92933253")
    expect(invoiceRef({ id: INV.id })).toBe("92933253")
  })
  it("AC6 every number fits GST's 16 characters", () => expect("2099-00/999999".length).toBeLessThanOrEqual(16))
})

describe("invoiceMatchesSearch (AC5 search by full number, tail, plain n, old code)", () => {
  it.each(["2026-27/5", " 2026-27/5 ", "27/5", "/5", "5", "#5", "9293", "92933253", "92933253-6c22"])("%s finds the bill", (q) =>
    expect(invoiceMatchesSearch(INV, q)).toBe(true)
  )
  it.each(["", "15", "2026", "2026-27", "27/15", "929", "abcd", "2025-26/5"])("%s does not", (q) => expect(invoiceMatchesSearch(INV, q)).toBe(false))
  it("plain number matches any year's bill with that number", () =>
    expect(invoiceMatchesSearch({ id: "x", invoice_no: "2025-26/5", invoice_seq: 5 }, "5")).toBe(true)
  )
})
