import { useSyncExternalStore } from "react"
import { Capacitor } from "@capacitor/core"
import { Geolocation } from "@capacitor/geolocation"
import { classifyGeoError, getCurrentPosition } from "@/lib/offline/geo"
import {
  hasAskedForLocation,
  markAskedForLocation,
  queryLocationPermission,
  type LocationPermission,
} from "@/lib/offline/locationPermission"
import { subscribeGeoRecheck } from "@/hooks/useGeoPermissionRecheck"

type Snapshot = {
  /** null while the first check is in flight. */
  state: LocationPermission | null
  asked: boolean
  /** Our own tap-triggered request was refused even though the API didn't say "denied". */
  requestDenied: boolean
  requesting: boolean
}

// One shared store (not per-component state) so the shell's card, the Map
// page and the Attendance page all see the same answer the moment the
// technician taps "Allow location" — no provider needed.
let snapshot: Snapshot = {
  state: null,
  asked: typeof localStorage === "undefined" ? false : hasAskedForLocation(localStorage),
  requestDenied: false,
  requesting: false,
}
const listeners = new Set<() => void>()
let stopRecheck: (() => void) | null = null

function set(patch: Partial<Snapshot>) {
  snapshot = { ...snapshot, ...patch }
  listeners.forEach((l) => l())
}

async function readPermission(): Promise<LocationPermission> {
  if (Capacitor.isNativePlatform()) {
    try {
      const { location } = await Geolocation.checkPermissions()
      return location === "granted" ? "granted" : location === "denied" ? "denied" : "prompt"
    } catch {
      return "unknown"
    }
  }
  return queryLocationPermission(typeof navigator === "undefined" ? undefined : navigator)
}

async function refresh() {
  const state = await readPermission()
  set(state === "granted" ? { state, requestDenied: false } : { state })
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  if (listeners.size === 1) {
    void refresh()
    if (typeof document !== "undefined" && typeof window !== "undefined" && typeof navigator !== "undefined") {
      // Re-check when the technician comes back from Settings or the
      // browser's own permission changes.
      stopRecheck = subscribeGeoRecheck({ document, window, navigator }, () => void refresh())
    }
  }
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) {
      stopRecheck?.()
      stopRecheck = null
    }
  }
}

/** Must be called from a tap: browsers only show the popup for a user gesture. */
export async function requestLocationPermission() {
  if (snapshot.requesting) return
  if (typeof localStorage !== "undefined") markAskedForLocation(localStorage)
  set({ asked: true, requesting: true })
  try {
    await getCurrentPosition()
    set({ requestDenied: false })
  } catch (err) {
    set({ requestDenied: classifyGeoError(err) === "permissionDenied" })
  } finally {
    set({ requesting: false })
    await refresh()
  }
}

export function useLocationPermission(): Snapshot {
  return useSyncExternalStore(subscribe, () => snapshot)
}
