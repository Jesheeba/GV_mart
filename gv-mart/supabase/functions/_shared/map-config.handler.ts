// map-config: hands the browser the Google Maps JS key at runtime (audit 2026-12-01, build-docs/features/audit-maps-key-split.md).
//
// The Maps JavaScript API must be loaded in the browser, so this key is client-visible by nature. Two things keep it safe:
//   1. Only a signed-in user gets it (before: anyone holding the public anon key). Every page with a map is behind sign-in.
//   2. It is the BROWSER key only. Server-side calls (geocode Edge Function) use GOOGLE_MAPS_SERVER_KEY, so this key can be
//      locked in Google Cloud to the app's HTTP referrers + Maps JavaScript API, which a server key (no Referer) never could.
import { corsHeaders, handleCors } from "./cors.ts"

export type MapConfigDeps = {
  /** Resolves a bearer token to a user id, or null when the token is missing/invalid/expired. */
  userIdForToken: (token: string) => Promise<string | null>
  browserKey: string | undefined
}

function json(body: unknown, status: number, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, "Content-Type": "application/json", ...extra } })
}

export async function handleMapConfig(req: Request, deps: MapConfigDeps): Promise<Response> {
  const preflight = handleCors(req)
  if (preflight) return preflight
  if (req.method !== "GET") return json({ error: "Method not allowed" }, 405)

  const token = req.headers.get("Authorization")?.replace(/^Bearer /i, "").trim()
  if (!token) return json({ error: "Missing Authorization header" }, 401)
  const userId = await deps.userIdForToken(token).catch(() => null)
  if (!userId) return json({ error: "Invalid or expired session" }, 401)

  if (!deps.browserKey) return json({ error: "Maps are not configured (missing GOOGLE_MAPS_API_KEY)" }, 500)
  return json({ apiKey: deps.browserKey }, 200, { "Cache-Control": "private, max-age=300" })
}

/** Key for server-side Google calls (no Referer header, so it must be a separate, IP/API-restricted key). Falls back to
 *  the browser key until the owner creates GOOGLE_MAPS_SERVER_KEY, so nothing breaks on deploy. */
export function serverMapsKey(get: (name: string) => string | undefined): string | undefined {
  return get("GOOGLE_MAPS_SERVER_KEY") || get("GOOGLE_MAPS_API_KEY") || undefined
}
