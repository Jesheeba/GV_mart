import { describe, expect, it, vi } from "vitest"
import { handleRateVisit, hashRatingToken, newRatingToken, TOKEN_PATTERN } from "./rate-visit.handler"

// build-docs/features/customer-whatsapp-rating.md
const TOKEN = "A".repeat(43)
const BASE = "https://x.supabase.co/functions/v1/rate-visit"

function deps(result: unknown = { status: "open" }) {
  const rpc = vi.fn(async () => result)
  return { rpc }
}
const get = (t?: string) => new Request(t == null ? BASE : `${BASE}?t=${encodeURIComponent(t)}`)
const post = (body: unknown) => new Request(BASE, { method: "POST", headers: { "Content-Type": "application/json" }, body: typeof body === "string" ? body : JSON.stringify(body) })

describe("rate-visit tokens", () => {
  it("newRatingToken is 43-char base64url and matches the accepted pattern", () => {
    const t = newRatingToken()
    expect(t).toMatch(TOKEN_PATTERN)
    expect(newRatingToken()).not.toBe(t)
  })
  it("hashRatingToken is a 64-char lowercase hex SHA-256 (matches the table check)", async () => {
    const h = await hashRatingToken(TOKEN)
    expect(h).toMatch(/^[0-9a-f]{64}$/)
    expect(await hashRatingToken(TOKEN)).toBe(h)
  })
})

describe("rate-visit handler", () => {
  it("AC5 missing / malformed token -> invalid, no DB call", async () => {
    for (const req of [get(), get("short"), get("A".repeat(42) + "!"), post({ t: 123, stars: 5 })]) {
      const d = deps()
      const res = await handleRateVisit(req, d)
      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ status: "invalid" })
      expect(d.rpc).not.toHaveBeenCalled()
    }
  })
  it("AC3 GET passes only the token HASH to get_rating_link_view, never the raw token", async () => {
    const d = deps({ status: "open", customer_name: "Meena" })
    const res = await handleRateVisit(get(TOKEN), d)
    expect(await res.json()).toEqual({ status: "open", customer_name: "Meena" })
    expect(d.rpc).toHaveBeenCalledWith("get_rating_link_view", { p_token_hash: await hashRatingToken(TOKEN) })
    expect(JSON.stringify(d.rpc.mock.calls)).not.toContain(TOKEN)
    expect(res.headers.get("Cache-Control")).toBe("no-store")
  })
  it("AC3 POST submit sends integer stars and trimmed review", async () => {
    const d = deps({ status: "ok", google_review_url: "https://g.page/r/x/review" })
    const res = await handleRateVisit(post({ t: TOKEN, stars: 5, review: "  great  " }), d)
    expect(await res.json()).toEqual({ status: "ok", google_review_url: "https://g.page/r/x/review" })
    expect(d.rpc).toHaveBeenCalledWith("submit_rating_via_link", { p_token_hash: await hashRatingToken(TOKEN), p_stars: 5, p_review: "great" })
  })
  it("AC3 empty review is sent as null", async () => {
    const d = deps({ status: "ok" })
    await handleRateVisit(post({ t: TOKEN, stars: 3, review: "   " }), d)
    expect(d.rpc).toHaveBeenCalledWith("submit_rating_via_link", expect.objectContaining({ p_review: null }))
  })
  it("AC5 stars outside 1-5, fractional or non-number -> 400, no DB call", async () => {
    for (const stars of [0, 6, 4.5, "5", null, undefined]) {
      const d = deps()
      const res = await handleRateVisit(post({ t: TOKEN, stars }), d)
      expect(res.status).toBe(400)
      expect(d.rpc).not.toHaveBeenCalled()
    }
  })
  it("edge review over 1000 chars or non-string -> 400", async () => {
    const d = deps()
    expect((await handleRateVisit(post({ t: TOKEN, stars: 5, review: "x".repeat(1001) }), d)).status).toBe(400)
    expect((await handleRateVisit(post({ t: TOKEN, stars: 5, review: { a: 1 } }), d)).status).toBe(400)
    expect(d.rpc).not.toHaveBeenCalled()
  })
  it("AC3 google_opened action calls mark_rating_link_google_opened", async () => {
    const d = deps(true)
    const res = await handleRateVisit(post({ t: TOKEN, action: "google_opened" }), d)
    expect(await res.json()).toEqual({ recorded: true })
    expect(d.rpc).toHaveBeenCalledWith("mark_rating_link_google_opened", { p_token_hash: await hashRatingToken(TOKEN) })
  })
  it("edge bad JSON / array body -> 400; other methods -> 405; OPTIONS -> CORS preflight", async () => {
    expect((await handleRateVisit(post("{not json"), deps())).status).toBe(400)
    expect((await handleRateVisit(post([1]), deps())).status).toBe(400)
    expect((await handleRateVisit(new Request(BASE, { method: "DELETE" }), deps())).status).toBe(405)
    const pre = await handleRateVisit(new Request(BASE, { method: "OPTIONS" }), deps())
    expect(pre.headers.get("Access-Control-Allow-Methods")).toContain("POST")
  })
  it("edge DB error -> 500 server_error without leaking the message", async () => {
    const rpc = vi.fn(async () => { throw new Error("relation secret_x does not exist") })
    const res = await handleRateVisit(get(TOKEN), { rpc })
    expect(res.status).toBe(500)
    expect(await res.text()).not.toContain("secret_x")
  })
})
