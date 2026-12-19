import { describe, expect, it, vi } from "vitest"
import { isFeedbackQuietHourIst, issueRatingLink, latestCompletedVisit, RATING_LINK_TTL_DAYS, type RatingLinkRow } from "./rating-link"
import { hashRatingToken, TOKEN_PATTERN } from "./rate-visit.handler"

// build-docs/features/customer-whatsapp-rating.md, AC2
describe("latestCompletedVisit", () => {
  it("picks the most recently finished visit and ignores an open one", () => {
    expect(latestCompletedVisit([
      { id: "old", timer_end: "2026-12-18T05:00:00Z", ratings: null },
      { id: "new", timer_end: "2026-12-19T05:00:00Z", ratings: null },
      { id: "open", timer_end: null, ratings: null },
    ])).toEqual({ id: "new", rated: false })
  })
  it("reports rated for an object or non-empty array embed", () => {
    expect(latestCompletedVisit([{ id: "v", timer_end: "2026-12-19T05:00:00Z", ratings: { id: "r" } }])?.rated).toBe(true)
    expect(latestCompletedVisit([{ id: "v", timer_end: "2026-12-19T05:00:00Z", ratings: [{ id: "r" }] }])?.rated).toBe(true)
    expect(latestCompletedVisit([{ id: "v", timer_end: "2026-12-19T05:00:00Z", ratings: [] }])?.rated).toBe(false)
  })
  it("edge no finished visit / null -> null (nothing to rate, nothing sent)", () => {
    expect(latestCompletedVisit([{ id: "open", timer_end: null, ratings: null }])).toBeNull()
    expect(latestCompletedVisit(null)).toBeNull()
  })
})

describe("issueRatingLink", () => {
  it("AC2 stores only the hash with a 14-day expiry and returns {appUrl}/rate/{token}", async () => {
    const rows: RatingLinkRow[] = []
    const now = Date.parse("2026-12-19T10:00:00Z")
    const url = await issueRatingLink(async (r) => { rows.push(r) }, { orgId: "o1", visitId: "v1", appUrl: "https://app.gvmart.in//", nowMs: now })
    const token = url.split("/rate/")[1]
    expect(url.startsWith("https://app.gvmart.in/rate/")).toBe(true)
    expect(token).toMatch(TOKEN_PATTERN)
    expect(rows).toEqual([{
      org_id: "o1", visit_id: "v1", token_hash: await hashRatingToken(token),
      expires_at: new Date(now + RATING_LINK_TTL_DAYS * 86_400_000).toISOString(), used_at: null, google_opened_at: null,
    }])
    expect(JSON.stringify(rows)).not.toContain(token)
  })
  it("edge a failed store propagates (caller skips the send rather than sending a dead link)", async () => {
    const upsert = vi.fn(async () => { throw new Error("db down") })
    await expect(issueRatingLink(upsert, { orgId: "o", visitId: "v", appUrl: "https://a" })).rejects.toThrow("db down")
  })
})

describe("isFeedbackQuietHourIst (owner Q12: 9 pm - 8 am IST)", () => {
  const ist = (h: number, m = 0) => Date.UTC(2026, 11, 19, h, m) - 5.5 * 3_600_000
  it("sends in the day: 08:00, 13:30, 20:59 IST", () => {
    expect(isFeedbackQuietHourIst(ist(8))).toBe(false)
    expect(isFeedbackQuietHourIst(ist(13, 30))).toBe(false)
    expect(isFeedbackQuietHourIst(ist(20, 59))).toBe(false)
  })
  it("holds at night: 21:00, 01:36, 07:59 IST", () => {
    expect(isFeedbackQuietHourIst(ist(21))).toBe(true)
    expect(isFeedbackQuietHourIst(ist(1, 36))).toBe(true)
    expect(isFeedbackQuietHourIst(ist(7, 59))).toBe(true)
  })
})
