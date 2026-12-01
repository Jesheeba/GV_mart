# Audit item 6: Google Maps key exposure (Medium-High)

## Purpose
`map-config` returned the Maps key to anyone holding the public anon key, and `geocode` used the same key server-side (no Referer), so the key could not be referrer-restricted. Anyone could take it and bill Places/Geocoding/Directions directly, bypassing geocode's per-user rate limit.

## Architecture
- `_shared/map-config.handler.ts`: `handleMapConfig` requires a valid user session (Bearer JWT → `auth.getUser`), else 401; returns only the browser key. `serverMapsKey` = `GOOGLE_MAPS_SERVER_KEY` or fallback `GOOGLE_MAPS_API_KEY`.
- `map-config/index.ts` is a thin wrapper; `geocode` uses `serverMapsKey`.
- `.env.example` documents both keys and their Cloud Console restrictions.

## Impact map
- Client `getMapApiKey` (services/maps.ts) via `functions.invoke` already sends the session JWT; every map page (admin technicians map, technician job route, customer tracking, AddressMapPicker) is behind sign-in. No client change.
- Deploy: `map-config` and `geocode` Edge Functions.

## Edge cases
- Expired session → 401 → map shows its existing load error; re-login fixes it.
- Server key not yet created → geocode keeps working on the old key (fallback).

## Acceptance criteria
- AC1 no/anon/invalid token → 401, key never in body. AC2 signed-in → key, private cache. AC3 geocode prefers the server key, falls back while unset.

## Owner steps (Google Cloud Console)
1. Create a server key restricted to Places, Geocoding, Directions APIs; `supabase secrets set GOOGLE_MAPS_SERVER_KEY=...`.
2. Restrict the existing browser key to HTTP referrers (app domains) + Maps JavaScript API.
