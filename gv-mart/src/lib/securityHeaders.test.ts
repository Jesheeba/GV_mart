import { describe, expect, it } from "vitest"

// Audit 2026-12-01 item 10 (build-docs/features/audit-ops-hardening.md): vercel.json shipped no security headers.
const raw = import.meta.glob("../../vercel.json", { query: "?raw", import: "default", eager: true }) as Record<string, string>
const config = JSON.parse(Object.values(raw)[0]) as { headers: { source: string; headers: { key: string; value: string }[] }[] }
const all = config.headers.find((h) => h.source === "/(.*)")?.headers ?? []
const header = (key: string) => all.find((h) => h.key === key)?.value

describe("vercel.json security headers apply to every path", () => {
  it("AC1 clickjacking, MIME sniffing, referrer and HTTPS headers are enforced", () => {
    expect(header("X-Frame-Options")).toBe("DENY")
    expect(header("X-Content-Type-Options")).toBe("nosniff")
    expect(header("Referrer-Policy")).toBe("strict-origin-when-cross-origin")
    expect(header("Strict-Transport-Security")).toMatch(/max-age=\d{8,}/)
  })
  it("AC1 the device features the app really uses stay allowed for itself (selfie, voice notes, live location)", () => {
    expect(header("Permissions-Policy")).toMatch(/camera=\(self\)/)
    expect(header("Permissions-Policy")).toMatch(/microphone=\(self\)/)
    expect(header("Permissions-Policy")).toMatch(/geolocation=\(self\)/)
  })
  it("AC2 the CSP is report-only until violations have been reviewed, and covers Supabase + Google Maps", () => {
    expect(header("Content-Security-Policy")).toBeUndefined()
    const csp = header("Content-Security-Policy-Report-Only") ?? ""
    expect(csp).toContain("wss://*.supabase.co")
    expect(csp).toContain("https://maps.googleapis.com")
    expect(csp).toContain("frame-ancestors 'none'")
  })
  it("existing cache rules are unchanged", () => {
    expect(config.headers.find((h) => h.source === "/index.html")?.headers[0].value).toBe("no-cache, must-revalidate")
    expect(config.headers.find((h) => h.source === "/assets/(.*)")?.headers[0].value).toContain("immutable")
  })
})
