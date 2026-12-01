// Proxies the Google Maps Platform for the customer address-picker. The
// Google Maps API key stays a Deno.env secret here — never sent to or held
// by the browser.
//
// verify_jwt stays on (the project default) but that alone does NOT restrict
// this to signed-in users: the public anon key is itself a valid signed JWT
// for this project, so verify_jwt only blocks requests with no/garbage
// Authorization header, not an anonymous caller who copied the anon key out
// of the shipped frontend bundle. Production-readiness audit 2026-09-23
// flagged exactly this gap — without an in-code check, anyone can hit this
// function directly (no app session at all) and run up billed Google Maps
// API calls. The check below requires the token to resolve to a real
// Supabase Auth user via admin.auth.getUser — any signed-in role (customer,
// technician, staff) qualifies, since the address picker is used by
// customers too, not just staff.
//
// That alone is STILL not a real bound in practice: customer_auto_onboard
// grants a 'customer' profile to any Google sign-in with no vetting, so
// "any signed-in role" is, functionally, "anyone with a Google account".
// Right after the getUser check, every action below also passes through a
// per-user rate limit (20261202100100_geocode_rate_limit.sql) -- a burst
// window and a daily window, both enforced server-side in one small table +
// SECURITY DEFINER function. Fails OPEN (never blocks a real request) if the
// rate-limit check itself errors for any reason.
//
// Four actions, matching Google's own two-step Autocomplete flow plus a
// plain-geocode fallback and a driving-distance lookup for live tracking:
//   - "autocomplete": Places Autocomplete API — live-as-you-type predictions
//     (text only, no coordinates). Billed as part of an Autocomplete
//     *session* when a sessionToken is supplied and the session ends with a
//     "details" call using that same token — much cheaper than per-request
//     billing, which is why the token must be threaded through correctly.
//   - "details": Place Details API — resolves a prediction's place_id into
//     coordinates + address components, using the same sessionToken to
//     close out (and bill) the session.
//   - "geocode": Geocoding API — a plain one-shot forward geocode, billed
//     per call with no session concept. Used as a fallback when Autocomplete
//     returns zero predictions (e.g. plus-codes, unusual queries) so the
//     picker still has somewhere to go.
//   - "directions": Directions API (v2.2 §6.6 live tracking) — real driving
//     distance from a technician's current position to a job's address, used
//     by the admin tracking map to compare against the admin-set per-km
//     standard and to flag an off-route technician (driving distance far
//     exceeding the straight-line distance). Requires "Directions API"
//     enabled on the same Google Cloud project/key as the other three.
//   - "reverse": Geocoding API's reverse mode (coordinates -> address) —
//     "Use my current location" in the customer app's address form / Pin my
//     address dialog. Same API, same key, same billing project as "geocode"
//     (forward) above -- no new secret, no new paid API.
import { createClient } from "jsr:@supabase/supabase-js@2"
import { corsHeaders, handleCors } from "../_shared/cors.ts"
import { serverMapsKey } from "../_shared/map-config.handler.ts"

export type GeocodeResult = {
  formatted: string
  lat: number
  lon: number
  city: string | null
  district: string | null
  state: string | null
  postcode: string | null
  suburb: string | null
  // Google's own confidence flag for this match: ROOFTOP (precise premise
  // match) / RANGE_INTERPOLATED (interpolated between two points on a
  // street) are trustworthy; GEOMETRIC_CENTER / APPROXIMATE mean Google
  // couldn't resolve the input past a street/locality/postal-code centroid
  // and is guessing — which is exactly what happens for survey-number/rural
  // addresses ("sy.no. 203/10B, Zamin Pallavaram") that don't match a real
  // premise, and can land the "guess" on an unrelated nearby POI. Threaded
  // through so callers can require extra verification for a low-confidence
  // auto-suggestion instead of treating every geocode result as equally
  // trustworthy.
  locationType: string | null
  // "Use my current location" (reverse geocode) needs finer-grained components
  // than any existing caller did -- street_number/route let the address form
  // prefill door-number/street-name fields separately, instead of only the
  // area/district/state/postcode block the forward-geocode/autocomplete
  // callers have used until now. Null (never invented) when Google's result
  // has no such component -- common outside India or for rural addresses.
  streetNumber: string | null
  route: string | null
}

type AutocompletePrediction = { placeId: string; description: string }

type LatLng = { lat: number; lng: number }

type GeocodeRequest =
  | { action: "autocomplete"; input: string; sessionToken: string }
  | { action: "details"; placeId: string; sessionToken: string }
  | { action: "geocode"; query: string }
  | { action: "directions"; origin: LatLng; destination: LatLng }
  | { action: "reverse"; lat: number; lng: number }

type GoogleAddressComponent = { long_name: string; short_name: string; types: string[] }

function jsonError(message: string, status: number) {
  return new Response(JSON.stringify({ error: message }), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  })
}

function jsonOk(body: unknown) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  })
}

function extractComponents(components: GoogleAddressComponent[]) {
  const find = (type: string) => components.find((c) => c.types.includes(type))?.long_name ?? null
  return {
    city: find("locality") ?? find("administrative_area_level_2"),
    // Kept as its own field (not folded into `city`'s fallback above) so a
    // result with a real `locality` still surfaces India's district-level
    // administrative_area_level_2 separately — the address form has a
    // distinct District input that city's fallback chain was never wired to.
    district: find("administrative_area_level_2"),
    state: find("administrative_area_level_1"),
    postcode: find("postal_code"),
    suburb: find("sublocality_level_1") ?? find("sublocality") ?? find("neighborhood"),
    streetNumber: find("street_number"),
    route: find("route"),
  }
}

function toGeocodeResult(r: {
  formatted_address?: string
  geometry?: { location?: { lat?: number; lng?: number }; location_type?: string }
  address_components?: GoogleAddressComponent[]
}): GeocodeResult | null {
  const lat = r.geometry?.location?.lat
  const lon = r.geometry?.location?.lng
  if (lat == null || lon == null) return null
  const { city, district, state, postcode, suburb, streetNumber, route } = extractComponents(r.address_components ?? [])
  return {
    formatted: r.formatted_address ?? "",
    lat,
    lon,
    city,
    district,
    state,
    postcode,
    suburb,
    streetNumber,
    route,
    locationType: r.geometry?.location_type ?? null,
  }
}

// GV Mart operates out of Chennai — a soft preference (biases ranking, does
// not exclude results elsewhere), matching the same "bias not a hard filter"
// intent the previous Geoapify integration used.
const CHENNAI_LOCATION_BIAS = "circle:50000@13.0827,80.2707"

async function callGoogle(pathname: string, params: Record<string, string>) {
  const url = new URL(`https://maps.googleapis.com/maps/api/${pathname}/json`)
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v)
  let res: Response
  try {
    res = await fetch(url)
  } catch {
    throw new Response(JSON.stringify({ error: "Could not reach the Google Maps service" }), {
      status: 502,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    })
  }
  if (!res.ok) {
    throw new Response(JSON.stringify({ error: `Google Maps service returned ${res.status}` }), {
      status: 502,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    })
  }
  const data = await res.json()
  if (data.status !== "OK" && data.status !== "ZERO_RESULTS") {
    const detail = data.error_message ? `: ${data.error_message}` : ""
    throw new Response(JSON.stringify({ error: `Google Maps error (${data.status})${detail}` }), {
      status: 502,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    })
  }
  return data
}

Deno.serve(async (req) => {
  const preflight = handleCors(req)
  if (preflight) return preflight

  if (req.method !== "POST") {
    return jsonError("Method not allowed", 405)
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL")
  const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")
  if (!supabaseUrl || !serviceRoleKey) {
    return jsonError("Server is not configured (missing Supabase service credentials)", 500)
  }
  const authHeader = req.headers.get("Authorization")
  const token = authHeader?.replace(/^Bearer /i, "")
  if (!token) return jsonError("Missing Authorization header", 401)
  const admin = createClient(supabaseUrl, serviceRoleKey, { auth: { autoRefreshToken: false, persistSession: false } })
  const { data: userRes, error: userErr } = await admin.auth.getUser(token)
  if (userErr || !userRes?.user) return jsonError("Invalid or expired session", 401)

  // Per-user rate limit (20261202100100_geocode_rate_limit.sql) -- covers every action below
  // from this one call site. customer_auto_onboard grants a 'customer' profile to ANY Google
  // sign-in with no vetting, so the auth check above alone does not bound who can run up
  // billed Google Maps calls through this function.
  //
  // ROLE-BASED TIERS (code-only -- the RPC itself is tier-agnostic, just 4 numeric params):
  //   - staff (master / operation_admin / sales_admin): burst 150 calls / 2 min, daily
  //     STAFF_DAILY_MAX. Sized for a dispatcher actively watching the fleet live-tracking map
  //     (TechniciansMapPage.tsx's useDirectionsDistance, several technicians at once, each a
  //     separate `directions` call whenever their rounded position bucket changes -- not
  //     throttled by React Query's staleTime). STAFF_DAILY_MAX was originally 2500, but that
  //     alone exceeds the project's entire Google Cloud Console daily quota for this API
  //     (~1000/day for everyone combined) -- lowered to 800 so even one heavy dispatcher-day
  //     cannot single-handedly exhaust the shared quota, while the real cause (the live-
  //     tracking map re-fetching far more often than the UI actually needs) is fixed
  //     separately on the frontend (throttled refetch, hidden-tab pause, no-active-job skip --
  //     see TechniciansMapPage.tsx/useDirectionsDistance).
  //   - everyone else (customer, technician, or no profile row yet): burst 40 calls / 2 min,
  //     daily 200. The owner's own invariant: a single customer's daily cap must stay at or
  //     under ~1/5 of the Google Cloud Console daily quota set for this project (~1000/day
  //     for everyone combined) -- 200 is exactly that fifth. Comfortably above this
  //     codebase's own measured realistic-heavy-day estimate for one customer (~100-150
  //     calls: several autocomplete/geocode/reverse address-entry sessions in one day), so no
  //     legitimate customer should ever hit it; a single abusive account is capped at 20% of
  //     the entire shared quota, not free to exhaust it alone. Burst (40/2min) matches this
  //     codebase's own measured worst-case single-session address-entry burst. Technician is
  //     deliberately NOT given the staff tier here: a technician's own MapPage shows exactly
  //     one destination at a time (their current job), a far lower volume than a dispatcher
  //     watching many technicians at once -- grouped with "everyone else" as the safe default
  //     until/unless the owner asks for a dedicated technician tier.
  //
  // FAIL OPEN on any error from the rate-limit check itself (RPC missing/not yet migrated,
  // network hiccup, anything) -- a DB hiccup on the counter must never block real address
  // entry. Logged via console.error so it is visible in Supabase function logs without ever
  // surfacing as a hard error to the caller.
  const STAFF_DAILY_MAX = 800
  const STAFF_ROLES = new Set(["master", "operation_admin", "sales_admin"])
  const { data: profileRow } = await admin.from("profiles").select("role").eq("id", userRes.user.id).maybeSingle()
  const isStaff = !!profileRow?.role && STAFF_ROLES.has(profileRow.role)
  const rateLimitParams = isStaff
    ? { p_burst_window_seconds: 120, p_burst_max: 150, p_day_window_seconds: 86400, p_day_max: STAFF_DAILY_MAX }
    : { p_burst_window_seconds: 120, p_burst_max: 40, p_day_window_seconds: 86400, p_day_max: 200 }
  const { data: rateLimitAllowed, error: rateLimitErr } = await admin.rpc("check_and_increment_geocode_rate_limit", {
    p_user_id: userRes.user.id,
    ...rateLimitParams,
  })
  if (rateLimitErr) {
    console.error("geocode rate-limit check failed, failing open:", rateLimitErr.message)
  } else if (rateLimitAllowed === false) {
    return jsonError("Too many location/address lookups. Please wait a few minutes and try again.", 429)
  }

  let body: GeocodeRequest
  try {
    body = await req.json()
  } catch {
    return jsonError("Invalid JSON body", 400)
  }

  // audit 2026-12-01: a separate server key (no Referer on these calls), so the browser key can be referrer-locked
  const apiKey = serverMapsKey((n) => Deno.env.get(n))
  if (!apiKey) {
    return jsonError("Geocoding is not configured (missing GOOGLE_MAPS_SERVER_KEY / GOOGLE_MAPS_API_KEY)", 500)
  }

  try {
    if (body.action === "autocomplete") {
      if (typeof body.input !== "string" || body.input.trim().length < 3) {
        return jsonError("input must be a string of at least 3 characters", 400)
      }
      if (typeof body.sessionToken !== "string" || !body.sessionToken) {
        return jsonError("sessionToken is required", 400)
      }
      const data = await callGoogle("place/autocomplete", {
        input: body.input.trim(),
        key: apiKey,
        sessiontoken: body.sessionToken,
        locationbias: CHENNAI_LOCATION_BIAS,
        language: "en",
      })
      const predictions: AutocompletePrediction[] = (data.predictions ?? []).map(
        (p: { place_id: string; description: string }) => ({ placeId: p.place_id, description: p.description })
      )
      return jsonOk({ predictions })
    }

    if (body.action === "details") {
      if (typeof body.placeId !== "string" || !body.placeId) {
        return jsonError("placeId is required", 400)
      }
      if (typeof body.sessionToken !== "string" || !body.sessionToken) {
        return jsonError("sessionToken is required", 400)
      }
      const data = await callGoogle("place/details", {
        place_id: body.placeId,
        key: apiKey,
        sessiontoken: body.sessionToken,
        fields: "formatted_address,geometry,address_component",
        language: "en",
      })
      const result = data.result ? toGeocodeResult(data.result) : null
      if (!result) return jsonError("Could not resolve that place to a location", 502)
      return jsonOk({ result })
    }

    if (body.action === "geocode") {
      if (typeof body.query !== "string" || body.query.trim().length < 3) {
        return jsonError("query must be a string of at least 3 characters", 400)
      }
      const data = await callGoogle("geocode", {
        address: body.query.trim(),
        key: apiKey,
        region: "in",
        language: "en",
      })
      const results: GeocodeResult[] = (data.results ?? [])
        .map(toGeocodeResult)
        .filter((r: GeocodeResult | null): r is GeocodeResult => r !== null)
      return jsonOk({ results })
    }

    if (body.action === "directions") {
      const isLatLng = (p: unknown): p is LatLng =>
        !!p && typeof p === "object" && typeof (p as LatLng).lat === "number" && typeof (p as LatLng).lng === "number"
      if (!isLatLng(body.origin) || !isLatLng(body.destination)) {
        return jsonError("origin and destination must each be {lat, lng}", 400)
      }
      const data = await callGoogle("directions", {
        origin: `${body.origin.lat},${body.origin.lng}`,
        destination: `${body.destination.lat},${body.destination.lng}`,
        mode: "driving",
        // departure_time=now is required for Google to return
        // duration_in_traffic (live-traffic ETA) instead of just the
        // historical-average duration.
        departure_time: "now",
        key: apiKey,
      })
      const distanceMeters = data.routes?.[0]?.legs?.[0]?.distance?.value ?? null
      // duration_in_traffic (live, if the key has it enabled) beats the
      // plain historical-average duration for a technician's real ETA;
      // fall back to duration when traffic data isn't returned.
      const durationSeconds =
        data.routes?.[0]?.legs?.[0]?.duration_in_traffic?.value ?? data.routes?.[0]?.legs?.[0]?.duration?.value ?? null
      // Premium route-focused tracking map — the actual road-following
      // geometry (Google's encoded polyline algorithm), so the customer map
      // can draw the real route instead of a straight line. Decoded
      // client-side (src/services/maps.ts) rather than here, since the
      // decoded point array would bloat this response for no benefit.
      const overviewPolyline: string | null = data.routes?.[0]?.overview_polyline?.points ?? null
      return jsonOk({
        distanceKm: distanceMeters != null ? distanceMeters / 1000 : null,
        durationMinutes: durationSeconds != null ? durationSeconds / 60 : null,
        overviewPolyline,
      })
    }

    if (body.action === "reverse") {
      const { lat, lng } = body
      if (typeof lat !== "number" || typeof lng !== "number" || !Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
        return jsonError("lat/lng must be finite numbers within valid coordinate ranges", 400)
      }
      const data = await callGoogle("geocode", {
        latlng: `${lat},${lng}`,
        key: apiKey,
        language: "en",
      })
      // Google returns reverse results most-specific-first; the first one is
      // the right pick the same way forward "geocode" above already treats
      // its own results[0] as the best match.
      const result = data.results?.[0] ? toGeocodeResult(data.results[0]) : null
      if (!result) return jsonError("Could not resolve that location to an address", 502)
      return jsonOk({ result })
    }

    return jsonError("action must be one of: autocomplete, details, geocode, directions, reverse", 400)
  } catch (e) {
    if (e instanceof Response) return e
    return jsonError("Unexpected error while geocoding", 500)
  }
})
