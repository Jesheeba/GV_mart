# Feature: location-permission-web (Part A — website)

## Purpose
- On the website, technicians keep getting stuck on "Location access denied".
- Root cause: on login, `TechnicianShell` → `useLiveLocationStream` → `watchPosition` fires the browser's location popup immediately, with no explanation first. One "Don't Allow" tap and the browser blocks the site for good, with no way for the page to ask again.
- The help text in the banner covers Android Chrome only. iPhone users (Safari/Chrome) can't follow it.
- Goal: (1) stop accidental denials by explaining before the popup; (2) when it's already blocked, show steps for the exact phone and browser.

## Architecture
- `src/lib/offline/locationPermission.ts` (new, pure + small):
  - `getLocationPermission(): Promise<"granted"|"prompt"|"denied"|"unknown">` — web: `navigator.permissions.query({name:"geolocation"})` (iOS Safari 16+, Chrome); errors/unsupported → `"unknown"`. Native: delegates to Part B.
  - `detectLocationHelpPlatform(userAgent): HelpPlatform` — pure UA classifier: `ios-safari | ios-chrome | ios-other | inapp | android-chrome | android-samsung | android-other | desktop`. In-app = WhatsApp / FBAN / FBAV / Instagram / Line tokens.
- `src/hooks/useLocationPermission.ts` (new): holds state, re-checks on permission `change` and visibility (reuses `subscribeGeoRecheck`), and exposes `request()`, which must run inside a tap. `request()` calls `getCurrentPosition()` and sets `localStorage["gvm.locationAsked"]="1"`.
- **Gate rule** (`shouldAutoRequestLocation(state, asked)`, pure): auto-start watches only when `granted`, or when `unknown && asked`. Otherwise wait for the tap.
- `TechnicianShell.tsx`: replace the current error banner with `<LocationPermissionCard>`:
  - `prompt` / `unknown&&!asked` → **explainer card**: why we need it (attendance, directions, office sees you're on the way; only while the app is open) + "Allow location" button + "On the next popup tap **Allow**".
  - `denied` → **blocked card**: numbered steps for `detectLocationHelpPlatform(navigator.userAgent)` + "I've done this — check again" (`location.reload()`). In-app browsers also get a "Copy link" button + "open in Safari/Chrome".
  - Stream errors other than denied (`unavailable`/`timeout`/…) keep today's messages.
- `useLiveLocationStream`: unchanged. The shell passes `technicianId = undefined` while the gate is closed (same no-op path as a deactivated technician).
- `MapPage.tsx`: its mount-time `watchPosition` also respects the gate (reads the same hook), so it can't trigger the popup first.
- On-tap callers (Attendance check-in, PhotoCapture, SearchPage, Map "recenter") stay as they are. They already run on a tap.
- i18n: new keys under `technician.locationPermission.*` in `en.json` + `ta.json`. Steps are `steps.<platform>.step1..stepN` string keys, because the i18n files are string-only trees (`reportsNotes.test.ts` relies on that).
- Map/Attendance `locationPermissionDenied` text now points to the card at the top of the screen (the old text was Android-only).

## Impact map
- `TechnicianShell.tsx`: banner replaced. Risk: the banner never clears, or the gate never opens → no live tracking. Covered by the gate tests.
- `useTechnician.ts` `useLiveLocationStream`: new `enabled` param. Risk: the stream never starts for already-granted users (regression). Must start silently when `granted`.
- `MapPage.tsx`: mount watch gated. Risk: map stays without the blue dot until the tap. Acceptable only in `prompt` state.
- `useGeoPermissionRecheck.ts`: reused, not changed.
- `geo.ts`: not changed.
- Office live-tracking map (admin): gets no pings until the technician taps Allow. Same as today when denied.
- `en.json`/`ta.json`: `keysComplete.test.ts` guard must stay green.
- Native app (Part B): shares the hook; web-only code is guarded by `!Capacitor.isNativePlatform()`.

## Edge cases / failure modes
- Old Safari with no Permissions API → `unknown`: first visit shows the explainer; after one tap, behaves like today.
- iOS Safari "Ask" setting re-asks each day: `prompt` → explainer shows again. That's fine, it's one tap. The blocked steps also suggest switching to "Allow".
- Phone-wide Location Services off on iPhone → browser reports denied. The steps start with the phone-wide switch.
- Permission revoked mid-shift → `change` event / return to tab → blocked card.
- Deactivated technician → no card (existing early return).
- UA spoofing / unknown browser → `android-other`/`ios-other`/`desktop` generic steps, never a crash.
- `localStorage` blocked (private mode) → treat `asked` as false. Explainer shows each visit. No error.
- Accessibility: blocked card `role="alert"`, explainer `role="region"` with heading; buttons ≥44px; steps as `<ol>`.

## Acceptance criteria
1. Fresh site permission: no browser popup on login; explainer card visible; tapping "Allow location" shows the popup; after Allow the card disappears and `ping_live_location` calls start.
2. Already granted: no card, stream starts with no tap (no regression).
3. Denied on iPhone Safari UA → Safari steps (aA → Website Settings → Location → Allow + Settings → Privacy → Location Services → Safari Websites). iPhone Chrome UA → Chrome steps. Android Chrome UA → Android steps. WhatsApp/Instagram UA → open-in-browser steps + Copy link.
4. "Check again" reloads; once permission is fixed the card is gone.
5. Map page does not trigger the popup before the explainer tap.
6. `en` + `ta` keys complete; `tsc` clean; existing geo tests green.

## Tests
- Unit (vitest, no DOM): `detectLocationHelpPlatform` UA fixtures (AC3); `shouldAutoRequestLocation` truth table (AC1/2/5); `getLocationPermission` with fake `navigator.permissions` (granted/prompt/denied/throws).
- E2E (Playwright, Chromium): granted context → no card + ping request seen (AC2); denied → blocked card (AC3, Android UA); prompt → explainer, no auto request (AC1/5).
- Manual: real iPhone (Safari + Chrome) by a technician — AC1/3/4.
