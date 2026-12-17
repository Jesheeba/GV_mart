# Feature: location-permission-native (Part B — installed app)

## Purpose
- Give the installed app (Capacitor, `com.gvmart.app`) the normal-app flow: explain → system dialog → and if denied, an **"Open Settings"** button that lands on GV Mart's own permission page. When the technician comes back, the app re-checks by itself.
- A website can't do this. That's why Part A alone can't fully remove the struggle.

## Architecture
- Already in place: `@capacitor/geolocation` (has `checkPermissions` / `requestPermissions`), `NSLocationWhenInUseUsageDescription` in `ios/App/App/Info.plist`, `ACCESS_FINE_LOCATION` in the Android manifest, `cordova-plugin-request-location-accuracy` (Android "turn on GPS" dialog).
- New dependency: `capacitor-native-settings@8.2.0` (peer `@capacitor/core >=8.0.2`; we have 8.5).
  - Why: Capacitor has no built-in "open app settings". `@capacitor/app` doesn't do it. `@capacitor/app-launcher` covers iOS only (`app-settings:`). A home-made plugin means Swift + Kotlin code we'd have to maintain.
- `locationPermission.ts` (from Part A), native branch:
  - `getLocationPermission()` → `Geolocation.checkPermissions().location` mapped: `granted→granted`, `prompt|prompt-with-rationale→prompt`, `denied→denied`.
  - `request()` → `Geolocation.requestPermissions({permissions:["location"]})`.
  - `openAppSettings()` → `NativeSettings.open({ optionAndroid: AndroidSettings.ApplicationDetails, optionIOS: IOSSettings.App })`.
- Re-check on return: `App.addListener("resume")` (from `@capacitor/app`, already installed) → `getLocationPermission()`.
- `LocationPermissionCard`, native mode: blocked card shows **"Open Settings"** (primary) + a one-line "turn on Location → While Using" hint. No browser steps.

## Impact map
- `package.json` / lockfile: one new dependency. `npx cap sync` updates `android/` + `ios/` native projects.
- **Native code changed → OTA (`src/lib/ota`, CapacitorUpdater) cannot deliver this.** Needs a new APK (bump `versionCode` in `android/app/build.gradle`) and a new iOS build. An old APK with a new OTA JS bundle must not crash: guard with `Capacitor.isPluginAvailable("NativeSettings")` and fall back to text steps.
- `useLocationPermission` / `LocationPermissionCard` (Part A): native branch added.
- `geo.ts`: unchanged (it already uses `@capacitor/geolocation`).
- Web build: plugin import is tree-safe; every call is guarded by `isNativePlatform()`.

## Edge cases / failure modes
- Android "Don't ask again" / second denial → `requestPermissions` returns `denied` with no dialog → Open Settings.
- Android GPS switched off phone-wide → existing accuracy plugin dialog (unchanged).
- iOS "Precise Location" off → still `granted` (coarse fix). Today's 20 s timeout + low-accuracy retry covers it.
- User opens Settings and doesn't change anything → resume re-check → still denied → card stays.
- Old APK + new JS bundle (plugin missing) → text-steps fallback, no crash.

## Acceptance criteria
1. Android APK, fresh install: explainer → system dialog → Allow → card gone, pings start.
2. Android deny ("Don't allow") → "Open Settings" opens GV Mart's **App info** page. Grant there, come back → card clears with no restart.
3. iOS build (when it can be built): same as 1–2. Open Settings lands on GV Mart's settings page.
4. Old APK running the new OTA bundle → no crash, text fallback.
5. Web behaviour identical to Part A (no native calls on web).

## Tests
- Unit: native permission mapping (`prompt-with-rationale→prompt` etc.) with a mocked `Geolocation`; plugin-missing fallback.
- Manual on a real Android phone with a debug APK: AC1, AC2, AC4.
- iOS: AC3 on a real iPhone — **blocked until a Mac + Apple Developer account are available** (see PLAN open questions).

## Release / distribution (iOS blocker)
- Android: build a signed APK from this repo (Windows OK), share it the same way as current APKs.
- iOS: build needs Xcode (macOS) + an Apple Developer Program account ($99/yr) for signing. Distribution options: TestFlight (internal testers ≤100, builds expire after 90 days), Ad Hoc (≤100 registered devices), or App Store / Apple Business Manager custom app.
- If there's no Mac: a cloud macOS build (GitHub Actions macOS runner or Codemagic) works, but still needs the Apple account + certificates.
