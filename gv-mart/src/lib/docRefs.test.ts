// Ticket numbers (build-docs/features/ticket-numbers.md): AC6 display + search parsing.
import { describe, expect, it } from "vitest"
import { parseTicketNo, ticketRef } from "./docRefs"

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
