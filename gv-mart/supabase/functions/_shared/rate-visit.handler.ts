// rate-visit: the public, no-login endpoint behind /rate/:token (build-docs/features/customer-whatsapp-rating.md).
//
// The customer's WhatsApp link carries a random 32-byte token. Only its SHA-256 hash is stored (rating_links.token_hash),
// and every DB call goes through service_role-only SQL functions, so anon gets no table or EXECUTE grant. A malformed
// token is rejected here, before any DB call.
import { corsHeaders, handleCors } from "./cors.ts"

export const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/
export const MAX_REVIEW_CHARS = 1000

export type RateVisitDeps = {
  /** Calls a service_role SQL function and returns its jsonb/boolean result; throws on DB error. */
  rpc: (fn: "get_rating_link_view" | "submit_rating_via_link" | "mark_rating_link_google_opened", args: Record<string, unknown>) => Promise<unknown>
}

function json(body: unknown, status: number): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json", "Cache-Control": "no-store" } })
}

/** A new link token: 32 random bytes, base64url, 43 chars. */
export function newRatingToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
}

export async function hashRatingToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token))
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("")
}

export async function handleRateVisit(req: Request, deps: RateVisitDeps): Promise<Response> {
  const preflight = handleCors(req)
  if (preflight) return preflight

  let token: unknown
  let body: Record<string, unknown> = {}
  if (req.method === "GET") {
    token = new URL(req.url).searchParams.get("t")
  } else if (req.method === "POST") {
    try {
      const parsed = await req.json()
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return json({ error: "invalid_body" }, 400)
      body = parsed as Record<string, unknown>
    } catch {
      return json({ error: "invalid_body" }, 400)
    }
    token = body.t
  } else {
    return json({ error: "method_not_allowed" }, 405)
  }

  if (typeof token !== "string" || !TOKEN_PATTERN.test(token)) return json({ status: "invalid" }, 200)
  const tokenHash = await hashRatingToken(token)

  try {
    if (req.method === "GET") {
      return json(await deps.rpc("get_rating_link_view", { p_token_hash: tokenHash }), 200)
    }
    if (body.action === "google_opened") {
      const recorded = await deps.rpc("mark_rating_link_google_opened", { p_token_hash: tokenHash })
      return json({ recorded: recorded === true }, 200)
    }
    const stars = body.stars
    if (typeof stars !== "number" || !Number.isInteger(stars) || stars < 1 || stars > 5) return json({ error: "invalid_stars" }, 400)
    if (body.review != null && typeof body.review !== "string") return json({ error: "invalid_review" }, 400)
    const review = typeof body.review === "string" ? body.review.trim() : ""
    if (review.length > MAX_REVIEW_CHARS) return json({ error: "review_too_long" }, 400)
    return json(await deps.rpc("submit_rating_via_link", { p_token_hash: tokenHash, p_stars: stars, p_review: review || null }), 200)
  } catch (err) {
    console.error("rate-visit: rpc failed", err)
    return json({ error: "server_error" }, 500)
  }
}
