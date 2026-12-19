# Feature: location-timeout-help (Attendance + Map, website)

## Purpose
- 2026-12-19: technician on iPhone Safari (gv-mart.vercel.app) cannot mark attendance. Card says **"You are outside the office geofence"** and, right below it, **"Couldn't get your location, try again."** These two messages contradict each other.
- Cause 1 (stale verdict): `AttendancePage.refreshLocation` keeps the **old** `position` when a recheck fails. The label only switches to "Location unknown" when `geoError && !position`, so an earlier reading still decides "outside". The red error line also hides that reading's accuracy warning, so the technician can't see the reading was rough.
- Cause 2 (no guidance): a timeout (code 3) means permission is granted but the phone gave no fix within 20 s GPS + 10 s network (`geo.ts`). The message has no fix steps. Last week's help card (`location-permission-web`) only covers the *denied* case.
- Likely device cause, unverified: iPhone **Precise Location OFF** for Safari Websites. iOS then gives a fix several km wide, so the geofence verdict is "outside". The blocked-steps text for `iosSafari` never mentions Precise Location. Contributing factors: Wi-Fi off indoors, Low Power Mode (yellow battery in the screenshot).

## Architecture
- **Fix 1 (AttendancePage only):** in `refreshLocation`'s `catch`, also `setPosition(null)`. The existing `geoError && !position` branches then show "Location unknown", a grey pin, and the disabled reason "Location unknown". No new UI.
  - Map page is unaffected: it live-watches, and a stale blue dot there is useful, not a verdict.
- **Fix 2 — "How to fix" steps under no-fix errors:**
  - New component `technician/components/LocationFixSteps.tsx`: a collapsible `<details>` ("How to fix this") with an `<ol>` of steps for `detectLocationHelpPlatform(navigator.userAgent)`. It reuses the existing classifier, no new detection.
  - New pure helper in `locationPermission.ts`: `noFixStepsKey(platform)` → i18n key `technician.locationHelp.noFix.<key>` (`ios` for all iOS browsers, `android`, `inApp`, `desktop`).
  - Shown when the classified error is `timeout` or `unavailable` (Attendance + Map). **Also** shown on Attendance when a fix arrives but `accuracy > geofence_radius_m`, because the in/out verdict can't be trusted at that accuracy. The existing low-accuracy warning text stays.
  - Steps (en + ta):
    - **iOS:** (1) Settings → Privacy & Security → Location Services → Safari Websites (or Chrome) → "While Using the App" + **Precise Location ON** (Apple Maps has its own setting). (2) aA → Website Settings → Location → Allow, reload. (3) Wi-Fi ON. (4) Low Power Mode off. (5) Move near a door/window, try again.
    - **Android:** (1) Location ON in quick settings. (2) Settings → Location → Location services → Google Location Accuracy ON. (3) Chrome → Permissions → Location → "Use precise location" ON. (4) Wi-Fi ON. (5) Move near a door/window, then tap Recheck.
    - **In-app (WhatsApp etc.):** open the link in Safari/Chrome.
    - **Desktop:** turn on Wi-Fi, or use the phone.
  - Also add Precise Location to the existing `steps.iosSafari.step2` (denied card) text.

## Impact map
- `AttendancePage.tsx`: catch clears position. Risk: a technician with an earlier *inside* reading whose recheck times out can no longer mark. That's intended, since attendance should use a fresh fix. Mark-button logic is unchanged.
- `MapPage.tsx`: renders `LocationFixSteps` under its existing error line. Watch/arrival logic untouched.
- `locationPermission.ts`: one new pure export. `detectLocationHelpPlatform` unchanged.
- `geo.ts`, `TechnicianShell.tsx`, `LocationPermissionCard.tsx`, `useLocationPermission.ts`, `useGeoPermissionRecheck.ts`: unchanged (copy edit to one i18n string only).
- `en.json` / `ta.json`: new `technician.locationHelp.noFix.*` keys. `keysComplete.test.ts` must stay green.
- Native app (Capacitor): same components. UA classifier falls back the same way. No native change, no new APK.
- DB / RPCs: none.

## Edge cases / failure modes
- Permission denied → existing blocked card. The no-fix steps are **not** shown (avoids two help boxes).
- Unknown/spoofed UA → `desktop`/`android` fallback steps, never a crash.
- Recheck succeeds after a failure → error and steps disappear (existing `setGeoError(null)`).
- `geofence_radius_m` missing or 0 → accuracy rule skipped (needs `radius > 0`).
- Accessibility: `<details>`/`<summary>` is keyboard- and screen-reader-native. Steps in `<ol>`. Tap target ≥44 px.

## Acceptance criteria
1. Attendance: a reading exists, then Recheck times out → label "Location unknown", grey pin, Mark disabled, never "outside the office geofence".
2. Timeout or unavailable on Attendance or Map → "How to fix this" shown. The iPhone UA lists the 5 iOS steps incl. Precise Location; an Android Chrome UA lists the Android steps.
3. Attendance fix with accuracy > radius → steps shown alongside the low-accuracy warning.
4. Permission denied → only the existing blocked card. No no-fix steps.
5. Blocked-card iOS Safari step mentions Precise Location.
6. `en` + `ta` keys complete; `tsc` clean; full vitest suite green.

## Tests
- Unit (vitest, pure, no DOM; repo has no testing-library):
  - `noFixStepsKey` per platform (AC2).
  - `showNoFixSteps(kind, accuracy, radiusM)` truth table: timeout/unavailable → true; permissionDenied/unsupported → false; accuracy > radius → true; radius 0 → false (AC2-4).
  - AC1 is a one-line `setPosition(null)`, not unit-tested (no DOM test library). E2E/manual instead.
- i18n completeness guard (AC5/6).
- E2E (Playwright) with `navigator.geolocation` stubbed to return code 3, as the test technician: **needs owner OK**, because logging in writes a `login_sessions` row.
- Manual: the affected technician's iPhone, after the steps.
