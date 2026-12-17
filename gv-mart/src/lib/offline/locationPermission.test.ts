import { describe, expect, it } from "vitest"
import en from "@/lib/i18n/en.json"
import ta from "@/lib/i18n/ta.json"
import {
  detectLocationHelpPlatform,
  hasAskedForLocation,
  locationCardMode,
  markAskedForLocation,
  queryLocationPermission,
  shouldAutoRequestLocation,
  type HelpPlatform,
} from "./locationPermission"

// Mapped to build-docs/features/location-permission-web.md acceptance criteria (AC#).

const UA = {
  iphoneSafari: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
  iphoneChrome: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1",
  iphoneFirefox: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/133.0 Mobile/15E148 Safari/605.1.15",
  ipadDesktopMode: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
  iphoneWhatsApp: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 WhatsApp/24.23.79",
  androidInstagram: "Mozilla/5.0 (Linux; Android 14; SM-A546E Build/UP1A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.6778.39 Mobile Safari/537.36 Instagram 358.0.0.0",
  androidFacebook: "Mozilla/5.0 (Linux; Android 13; RMX3630; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/130.0 Mobile Safari/537.36 [FB_IAB/FB4A;FBAV/489.0.0.0;]",
  androidChrome: "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
  androidSamsung: "Mozilla/5.0 (Linux; Android 14; SAMSUNG SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/26.0 Chrome/122.0.0.0 Mobile Safari/537.36",
  androidEdge: "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36 EdgA/131.0.0.0",
  androidWebView: "Mozilla/5.0 (Linux; Android 14; Pixel 7; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0 Mobile Safari/537.36",
  windowsChrome: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
}

describe("AC3 — blocked card shows steps for the exact phone/browser", () => {
  const cases: [keyof typeof UA, HelpPlatform][] = [
    ["iphoneSafari", "ios-safari"],
    ["iphoneChrome", "ios-chrome"],
    ["iphoneFirefox", "ios-other"],
    ["ipadDesktopMode", "ios-safari"],
    ["iphoneWhatsApp", "inapp"],
    ["androidInstagram", "inapp"],
    ["androidFacebook", "inapp"],
    ["androidChrome", "android-chrome"],
    ["androidSamsung", "android-samsung"],
    ["androidEdge", "android-other"],
    ["androidWebView", "android-other"],
    ["windowsChrome", "desktop"],
  ]
  it.each(cases)("%s → %s", (ua, expected) => {
    expect(detectLocationHelpPlatform(UA[ua])).toBe(expected)
  })

  it("unknown / empty UA never crashes and falls back to desktop steps", () => {
    expect(detectLocationHelpPlatform("")).toBe("desktop")
  })

  it("every platform has a non-empty step list in both English and Tamil", () => {
    const keys = ["iosSafari", "iosChrome", "iosOther", "inApp", "androidChrome", "androidSamsung", "androidOther", "desktop"] as const
    for (const lang of [en, ta]) {
      const steps = lang.technician.locationPermission.steps
      for (const k of keys) expect(Object.keys(steps[k]).length).toBeGreaterThan(0)
    }
  })
})

describe("AC1/AC2/AC5 — gate: background watches never fire the popup before the tap", () => {
  it("AC2 already granted → auto-start with no tap (no regression)", () => {
    expect(shouldAutoRequestLocation("granted", false)).toBe(true)
  })
  it("AC1/AC5 prompt → wait for the explainer tap, even if asked before (Safari 'Ask' mode)", () => {
    expect(shouldAutoRequestLocation("prompt", false)).toBe(false)
    expect(shouldAutoRequestLocation("prompt", true)).toBe(false)
  })
  it("denied → never auto-request (pointless, and keeps the blocked card stable)", () => {
    expect(shouldAutoRequestLocation("denied", true)).toBe(false)
  })
  it("no Permissions API (old Safari) → wait for first tap, then behave like before", () => {
    expect(shouldAutoRequestLocation("unknown", false)).toBe(false)
    expect(shouldAutoRequestLocation("unknown", true)).toBe(true)
  })
  it("still checking → don't request yet", () => {
    expect(shouldAutoRequestLocation(null, true)).toBe(false)
  })
})

describe("AC1/AC3 — which card is shown", () => {
  it("still checking → no card (no flash)", () => {
    expect(locationCardMode(null, false, false)).toBe("none")
  })
  it("granted and stream fine → no card", () => {
    expect(locationCardMode("granted", true, false)).toBe("none")
  })
  it("prompt → explain card", () => {
    expect(locationCardMode("prompt", false, false)).toBe("explain")
  })
  it("unknown + never asked → explain; unknown + asked → none", () => {
    expect(locationCardMode("unknown", false, false)).toBe("explain")
    expect(locationCardMode("unknown", true, false)).toBe("none")
  })
  it("denied → blocked card", () => {
    expect(locationCardMode("denied", true, false)).toBe("blocked")
  })
  it("API says granted/prompt but the real request was refused (iPhone Location Services off) → blocked", () => {
    expect(locationCardMode("granted", true, true)).toBe("blocked")
    expect(locationCardMode("prompt", true, true)).toBe("blocked")
  })
})

describe("queryLocationPermission", () => {
  const nav = (state: string) => ({ permissions: { query: async () => ({ state }) as PermissionStatus } })
  it.each(["granted", "prompt", "denied"])("returns %s from the Permissions API", async (state) => {
    expect(await queryLocationPermission(nav(state))).toBe(state)
  })
  it("no Permissions API → unknown", async () => {
    expect(await queryLocationPermission({})).toBe("unknown")
    expect(await queryLocationPermission(undefined)).toBe("unknown")
  })
  it("query throws (geolocation not supported by the API) → unknown", async () => {
    expect(await queryLocationPermission({ permissions: { query: async () => Promise.reject(new TypeError("x")) } })).toBe("unknown")
  })
  it("unexpected state value → unknown", async () => {
    expect(await queryLocationPermission(nav("weird"))).toBe("unknown")
  })
})

describe("asked flag survives reloads and tolerates blocked storage", () => {
  it("round-trips through storage", () => {
    const map = new Map<string, string>()
    const storage = { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v) }
    expect(hasAskedForLocation(storage)).toBe(false)
    markAskedForLocation(storage)
    expect(hasAskedForLocation(storage)).toBe(true)
  })
  it("storage that throws (private mode) → treated as not asked, no crash", () => {
    const throwing = {
      getItem: () => {
        throw new Error("SecurityError")
      },
      setItem: () => {
        throw new Error("SecurityError")
      },
    }
    expect(() => markAskedForLocation(throwing)).not.toThrow()
    expect(hasAskedForLocation(throwing)).toBe(false)
  })
})
