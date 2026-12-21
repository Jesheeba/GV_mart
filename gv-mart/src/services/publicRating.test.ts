import { describe, expect, it } from "vitest"
import { ratePageState } from "./publicRating"

// build-docs/features/customer-whatsapp-rating.md — what /rate/:token shows
const open = { status: "open", customer_name: "Meena", technician_name: "Ravi", complaint: "No water" } as const

describe("ratePageState", () => {
  it("AC3 open link -> form with names", () => {
    expect(ratePageState(open, null)).toEqual({ kind: "form", customerName: "Meena", technicianName: "Ravi", complaint: "No water" })
  })
  it("AC3 submit ok with Google URL (5 stars) -> thanks + Google", () => {
    expect(ratePageState(open, { status: "ok", google_review_url: "https://g.page/x" })).toEqual({ kind: "thanks", googleUrl: "https://g.page/x" })
  })
  it("AC4 submit ok without Google URL (below threshold) -> thanks, no Google", () => {
    expect(ratePageState(open, { status: "ok", google_review_url: null })).toEqual({ kind: "thanks", googleUrl: null })
  })
  it("AC5 invalid view, invalid or not_completed submit -> invalid", () => {
    expect(ratePageState({ status: "invalid" }, null).kind).toBe("invalid")
    expect(ratePageState(open, { status: "invalid" }).kind).toBe("invalid")
    expect(ratePageState(open, { status: "not_completed" }).kind).toBe("invalid")
  })
  it("AC5 expired view or expired submit -> expired", () => {
    expect(ratePageState({ status: "expired" }, null).kind).toBe("expired")
    expect(ratePageState(open, { status: "expired" }).kind).toBe("expired")
  })
  it("AC5 already rated view -> rated with stars and its Google URL", () => {
    expect(ratePageState({ status: "rated", stars: 5, google_review_url: "https://g.page/x" }, null)).toEqual({ kind: "rated", stars: 5, googleUrl: "https://g.page/x" })
    expect(ratePageState({ status: "rated", stars: 3, google_review_url: null }, null)).toEqual({ kind: "rated", stars: 3, googleUrl: null })
  })
  it("edge already_rated submit keeps the form until the refetched view says rated", () => {
    expect(ratePageState(open, { status: "already_rated" }).kind).toBe("form")
    expect(ratePageState({ status: "rated", stars: 4, google_review_url: null }, { status: "already_rated" }).kind).toBe("rated")
  })
})
