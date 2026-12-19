/**
 * Location-permission gate for the technician app (feature doc:
 * build-docs/features/location-permission-web.md).
 *
 * A website gets ONE browser location popup: once a technician taps
 * "Don't Allow", the browser blocks the site permanently and the page can
 * never ask again. Asking automatically at login (with no explanation) made
 * accidental denials common, so auto-requests now wait until permission is
 * already granted or the technician has tapped our own "Allow location"
 * button once.
 */

import type { GeoErrorKind } from "./geo"

export type LocationPermission = "granted" | "prompt" | "denied" | "unknown"

type PermissionsLike = { permissions?: Pick<Permissions, "query"> }

/** "unknown" = this browser can't tell us (no Permissions API, e.g. Safari < 16). */
export async function queryLocationPermission(nav: PermissionsLike | undefined): Promise<LocationPermission> {
  if (!nav?.permissions?.query) return "unknown"
  try {
    const status = await nav.permissions.query({ name: "geolocation" as PermissionName })
    return status.state === "granted" || status.state === "prompt" || status.state === "denied" ? status.state : "unknown"
  } catch {
    return "unknown"
  }
}

/** Background watches may start on their own only when this is true. */
export function shouldAutoRequestLocation(state: LocationPermission | null, asked: boolean): boolean {
  return state === "granted" || (state === "unknown" && asked)
}

/**
 * What to show above the page: nothing, the explain-first card, or the
 * "it's blocked, here's how to fix it on your phone" card. `streamDenied`
 * covers phones where the Permissions API says granted/prompt but the actual
 * request is still refused (e.g. iPhone Location Services off for the browser).
 */
export function locationCardMode(state: LocationPermission | null, asked: boolean, streamDenied: boolean): "none" | "explain" | "blocked" {
  if (state === null) return "none" // still checking — don't flash a card
  if (state === "denied" || streamDenied) return "blocked"
  if (state === "prompt" || (state === "unknown" && !asked)) return "explain"
  return "none"
}

export type HelpPlatform = "ios-safari" | "ios-chrome" | "ios-other" | "inapp" | "android-chrome" | "android-samsung" | "android-other" | "desktop"

/** Picks which phone/browser-specific fix steps to show. Pure — UA passed in. */
export function detectLocationHelpPlatform(ua: string): HelpPlatform {
  // In-app browsers (WhatsApp, Facebook, Instagram, LINE) have their own,
  // usually missing, location permission — the fix is to leave them.
  if (/WhatsApp|FBAN|FBAV|FB_IAB|Instagram|\bLine\//i.test(ua)) return "inapp"
  const ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && /Mobile\//.test(ua))
  if (ios) {
    if (/CriOS/.test(ua)) return "ios-chrome"
    if (/FxiOS|EdgiOS|OPiOS|OPT\/|DuckDuckGo|Brave/.test(ua)) return "ios-other"
    return /Safari/.test(ua) ? "ios-safari" : "ios-other"
  }
  if (/Android/.test(ua)) {
    if (/SamsungBrowser/.test(ua)) return "android-samsung"
    if (/; wv\)/.test(ua) || /EdgA|OPR|Firefox|UCBrowser|MiuiBrowser|YaBrowser/.test(ua)) return "android-other"
    return /Chrome\//.test(ua) ? "android-chrome" : "android-other"
  }
  return "desktop"
}

const ASKED_KEY = "gvm.locationAsked"

export function hasAskedForLocation(storage: Pick<Storage, "getItem"> | undefined): boolean {
  try {
    return storage?.getItem(ASKED_KEY) === "1"
  } catch {
    return false // storage blocked (private mode) — explainer shows each visit, which is harmless
  }
}

export function markAskedForLocation(storage: Pick<Storage, "setItem"> | undefined): void {
  try {
    storage?.setItem(ASKED_KEY, "1")
  } catch {
    // storage blocked — see hasAskedForLocation
  }
}

/**
 * "How to fix this" steps for when permission is fine but the phone gives no
 * usable fix (build-docs/features/location-timeout-help.md). One list per
 * OS: the fixes (Precise Location, Wi-Fi, Low Power Mode / Google Location
 * Accuracy) are phone settings, not browser settings.
 */
export function noFixStepsKey(platform: HelpPlatform): "ios" | "android" | "inApp" | "desktop" {
  if (platform === "inapp") return "inApp"
  if (platform.startsWith("ios-")) return "ios"
  if (platform.startsWith("android-")) return "android"
  return "desktop"
}

/**
 * Show those steps on a timeout/unavailable error, or when a fix is rougher
 * than the geofence (its in/out verdict can't be trusted). Denied and the
 * other error kinds have their own help, so never both.
 */
export function showNoFixSteps(errorKind: GeoErrorKind | null, accuracyM: number | null | undefined, radiusM: number): boolean {
  if (errorKind) return errorKind === "timeout" || errorKind === "unavailable"
  return radiusM > 0 && accuracyM != null && accuracyM > radiusM
}
