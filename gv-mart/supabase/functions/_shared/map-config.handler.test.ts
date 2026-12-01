import { describe, expect, it } from "vitest"
import { handleMapConfig, serverMapsKey } from "./map-config.handler"

// Audit 2026-12-01 item 6 (build-docs/features/audit-maps-key-split.md).
const deps = (over: Partial<Parameters<typeof handleMapConfig>[1]> = {}) => ({
  userIdForToken: async (t: string) => (t === "good-jwt" ? "user-1" : null),
  browserKey: "browser-key",
  ...over,
})
const get = (headers: Record<string, string> = {}, method = "GET") => new Request("https://x.supabase.co/functions/v1/map-config", { method, headers })

describe("map-config hands the Maps key to signed-in users only", () => {
  it("AC1 no Authorization header (anon key in apikey only) -> 401, no key", async () => {
    const res = await handleMapConfig(get({ apikey: "anon" }), deps())
    expect(res.status).toBe(401)
    expect(await res.text()).not.toContain("browser-key")
  })
  it("AC1 the public anon key as bearer is not a session -> 401", async () => {
    const res = await handleMapConfig(get({ Authorization: "Bearer anon-key" }), deps())
    expect(res.status).toBe(401)
  })
  it("AC1 a token lookup that throws is treated as invalid -> 401", async () => {
    const res = await handleMapConfig(get({ Authorization: "Bearer good-jwt" }), deps({ userIdForToken: async () => { throw new Error("auth down") } }))
    expect(res.status).toBe(401)
  })
  it("AC2 a signed-in user gets the browser key, privately cached", async () => {
    const res = await handleMapConfig(get({ Authorization: "Bearer good-jwt" }), deps())
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual({ apiKey: "browser-key" })
    expect(res.headers.get("Cache-Control")).toBe("private, max-age=300")
  })
  it("AC2 missing key -> 500 with a clear message", async () => {
    const res = await handleMapConfig(get({ Authorization: "Bearer good-jwt" }), deps({ browserKey: undefined }))
    expect(res.status).toBe(500)
  })
  it("CORS preflight passes without auth; other methods are refused", async () => {
    expect((await handleMapConfig(get({}, "OPTIONS"), deps())).status).toBe(200)
    expect((await handleMapConfig(get({ Authorization: "Bearer good-jwt" }, "POST"), deps())).status).toBe(405)
  })
})

describe("serverMapsKey: geocode uses its own key, falling back until it exists", () => {
  it("AC3 prefers GOOGLE_MAPS_SERVER_KEY", () => {
    const env: Record<string, string> = { GOOGLE_MAPS_SERVER_KEY: "server", GOOGLE_MAPS_API_KEY: "browser" }
    expect(serverMapsKey((n) => env[n])).toBe("server")
  })
  it("AC3 falls back to the browser key when the server key is not set (or empty)", () => {
    expect(serverMapsKey((n) => ({ GOOGLE_MAPS_API_KEY: "browser" } as Record<string, string>)[n])).toBe("browser")
    expect(serverMapsKey((n) => ({ GOOGLE_MAPS_SERVER_KEY: "", GOOGLE_MAPS_API_KEY: "browser" } as Record<string, string>)[n])).toBe("browser")
    expect(serverMapsKey(() => undefined)).toBeUndefined()
  })
})
