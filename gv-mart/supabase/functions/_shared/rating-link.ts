// Issues the one-time customer rating link sent in the post-service feedback WhatsApp
// (build-docs/features/customer-whatsapp-rating.md). Token hashing lives in rate-visit.handler.ts.
import { hashRatingToken, newRatingToken } from "./rate-visit.handler.ts"

export const RATING_LINK_TTL_DAYS = 14

export type VisitForRating = { id: string; timer_end: string | null; ratings: { id: string } | { id: string }[] | null }

/** The ticket's most recently finished visit: the one the customer is asked to rate. */
export function latestCompletedVisit(visits: VisitForRating[] | null | undefined): { id: string; rated: boolean } | null {
  const done = (visits ?? []).filter((v) => v.timer_end != null)
  if (done.length === 0) return null
  const latest = done.reduce((a, b) => (Date.parse(b.timer_end!) > Date.parse(a.timer_end!) ? b : a))
  const rated = Array.isArray(latest.ratings) ? latest.ratings.length > 0 : latest.ratings != null
  return { id: latest.id, rated }
}

export type RatingLinkRow = { org_id: string; visit_id: string; token_hash: string; expires_at: string; used_at: null; google_opened_at: null }

/** Stores a fresh token for the visit (replacing any older one, so an earlier link stops working) and returns the URL. */
export async function issueRatingLink(
  upsert: (row: RatingLinkRow) => Promise<void>,
  input: { orgId: string; visitId: string; appUrl: string; nowMs?: number }
): Promise<string> {
  const token = newRatingToken()
  await upsert({
    org_id: input.orgId,
    visit_id: input.visitId,
    token_hash: await hashRatingToken(token),
    expires_at: new Date((input.nowMs ?? Date.now()) + RATING_LINK_TTL_DAYS * 86_400_000).toISOString(),
    used_at: null,
    google_opened_at: null,
  })
  return `${input.appUrl.replace(/\/+$/, "")}/rate/${token}`
}
