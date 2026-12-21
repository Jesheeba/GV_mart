// Google review link rules shared by the customer app and the public WhatsApp rating page
// (build-docs/features/customer-whatsapp-rating.md). The DB applies the same threshold in submit_rating_via_link.

/** Owner decision 2026-12-19: the Google link only at or above settings.review_link_min_stars (default 5). */
export function qualifiesForGoogleReview(stars: number | null | undefined, minStars: number | null | undefined): boolean {
  if (stars == null || !Number.isFinite(stars)) return false
  return stars >= (minStars ?? 5)
}

/** Only an https URL may become a link (the value is admin-set; never render javascript: or similar). */
export function safeGoogleUrl(url: string | null | undefined): string | null {
  if (!url) return null
  try {
    return new URL(url).protocol === "https:" ? url : null
  } catch {
    return null
  }
}
