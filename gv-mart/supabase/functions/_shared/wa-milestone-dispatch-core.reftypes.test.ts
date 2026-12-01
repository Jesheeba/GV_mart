import { beforeEach, describe, expect, it, vi } from "vitest"
import { parseDispatchV2Scope } from "./wa-dispatch-scope"

// Audit 2026-12-01 item 2 (build-docs/features/audit-wa-dispatch-ref-types.md): lifecycle / segment / PO rows were queued but
// never selected by any scan. sendMessage is mocked (nothing is sent). The fake honours .in(ref_type) and .gte(created_at)
// like PostgREST, so a type missing from the scan or a stale row really is invisible here.
const sendMessage = vi.fn(async (_admin: unknown, input: { outboxId?: string }) => ({
  outboxId: input.outboxId ?? "new-row",
  waMessageId: "wamid-1",
  dispatched: true,
  status: "sent",
}))
let scope = parseDispatchV2Scope({ wa_dispatch_v2_enabled: true, wa_dispatch_v2_scope: "org", wa_dispatch_v2_numbers: [] })

vi.mock("./whatsapp.ts", () => ({
  sendMessage: (...a: [unknown, { outboxId?: string }]) => sendMessage(...a),
  getDispatchV2Scope: async () => scope,
}))
vi.mock("./wa-event-context.ts", () => ({
  resolveEventContext: async () => ({ language: "en", vars: {} }),
}))

type Row = Record<string, unknown>
function fakeAdmin(rows: Row[]) {
  const from = (table: string) => {
    const f: Record<string, unknown> = {}
    const b: Record<string, unknown> = {}
    const chain = () => b
    b.select = chain
    b.order = chain
    b.limit = chain
    b.eq = (c: string, v: unknown) => { f[`eq:${c}`] = v; return b }
    b.is = (c: string, v: unknown) => { f[`is:${c}`] = v; return b }
    b.neq = (c: string, v: unknown) => { f[`neq:${c}`] = v; return b }
    b.in = (c: string, v: unknown) => { f[`in:${c}`] = v; return b }
    b.gte = (c: string, v: unknown) => { f[`gte:${c}`] = v; return b }
    b.update = () => {
      const u: Record<string, unknown> = {}
      u.eq = () => u
      u.is = () => u
      u.select = () => u
      u.then = (resolve: (v: unknown) => unknown) => resolve({ data: [{ id: "x" }], error: null })
      return u
    }
    b.insert = async () => ({ error: null })
    b.then = (resolve: (v: unknown) => unknown) => {
      if (table !== "whatsapp_outbox") return resolve({ data: [], error: null })
      let out = rows.filter((r) => r.wa_message_id == null && r.retried_at == null)
      if (f["eq:status"] !== undefined) out = out.filter((r) => r.status === f["eq:status"])
      if (f["neq:status"] !== undefined) out = out.filter((r) => r.status !== f["neq:status"])
      if (f["in:ref_type"] !== undefined) out = out.filter((r) => (f["in:ref_type"] as string[]).includes(String(r.ref_type)))
      if (f["gte:created_at"] !== undefined) out = out.filter((r) => String(r.created_at) >= String(f["gte:created_at"]))
      return resolve({ data: out, error: null })
    }
    return b
  }
  return { from } as never
}

const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString()
const row = (id: string, ref_type: string, extra: Row = {}): Row => ({
  id, org_id: "org-1", to_mobile: "9000000001", customer_id: "c1", template: `milestone.${ref_type}`, type: "text",
  payload: { body: "hello" }, ref_type, ref_id: `${ref_type}-1`, retry_count: 0, status: "pending",
  wa_message_id: null, retried_at: null, claimed_at: null, created_at: hoursAgo(1), ...extra,
})
const NEW_TYPES = ["lead", "quotation", "amc_contract", "payment", "audience_segment_match", "purchase_order"]

beforeEach(() => {
  sendMessage.mockClear()
  vi.spyOn(console, "error").mockImplementation(() => {})
  scope = parseDispatchV2Scope({ wa_dispatch_v2_enabled: true, wa_dispatch_v2_scope: "org", wa_dispatch_v2_numbers: [] })
})

describe("milestone dispatcher covers every queued ref_type", () => {
  it("AC1 MILESTONE_REF_TYPES includes the lifecycle, segment and purchase-order types", async () => {
    const { MILESTONE_REF_TYPES } = await import("./wa-milestone-dispatch-core")
    for (const t of NEW_TYPES) expect(MILESTONE_REF_TYPES).toContain(t)
  })

  it("AC2 v2 on: a fresh pending row of each new type is sent", async () => {
    const { runMilestoneDispatch } = await import("./wa-milestone-dispatch-core")
    const result = await runMilestoneDispatch(fakeAdmin(NEW_TYPES.map((t) => row(`r-${t}`, t))), "org-1")
    expect(sendMessage).toHaveBeenCalledTimes(NEW_TYPES.length)
    expect(result.dispatched).toBe(NEW_TYPES.length)
  })

  it("AC3 a row older than MAX_DISPATCH_AGE_HOURS is never sent (v2 path)", async () => {
    const { runMilestoneDispatch, MAX_DISPATCH_AGE_HOURS } = await import("./wa-milestone-dispatch-core")
    const admin = fakeAdmin([
      row("stale-seg", "audience_segment_match", { created_at: hoursAgo(MAX_DISPATCH_AGE_HOURS + 1) }),
      row("fresh-lead", "lead", { created_at: hoursAgo(MAX_DISPATCH_AGE_HOURS - 1) }),
    ])
    await runMilestoneDispatch(admin, "org-1")
    expect(sendMessage).toHaveBeenCalledTimes(1)
    expect(sendMessage.mock.calls[0][1].outboxId).toBe("fresh-lead")
  })

  it("AC3 a row older than MAX_DISPATCH_AGE_HOURS is never sent (legacy path, v2 off)", async () => {
    scope = parseDispatchV2Scope({ wa_dispatch_v2_enabled: false, wa_dispatch_v2_scope: "numbers", wa_dispatch_v2_numbers: [] })
    const { runMilestoneDispatch, MAX_DISPATCH_AGE_HOURS } = await import("./wa-milestone-dispatch-core")
    const admin = fakeAdmin([
      row("stale-po", "purchase_order", { status: "sent", created_at: hoursAgo(MAX_DISPATCH_AGE_HOURS + 5) }),
      row("fresh-po", "purchase_order", { status: "sent" }),
    ])
    await runMilestoneDispatch(admin, "org-1")
    expect(sendMessage).toHaveBeenCalledTimes(1)
  })

  it("AC4 an explicit refTypes override (as the OTP fast path uses) still sees only its own types", async () => {
    // (an OTP row itself is not used here: it also needs a live challenge row, covered in the customer-link-otp tests)
    const { runMilestoneDispatch } = await import("./wa-milestone-dispatch-core")
    await runMilestoneDispatch(fakeAdmin([row("lead-1", "lead"), row("quote-1", "quotation")]), "org-1", { refTypes: ["quotation"] })
    expect(sendMessage).toHaveBeenCalledTimes(1)
    expect(sendMessage.mock.calls[0][1].outboxId).toBe("quote-1")
  })

  it("dispatchCutoffIso is exactly MAX_DISPATCH_AGE_HOURS before now", async () => {
    const { dispatchCutoffIso, MAX_DISPATCH_AGE_HOURS } = await import("./wa-milestone-dispatch-core")
    const now = new Date("2026-12-01T12:00:00.000Z")
    expect(dispatchCutoffIso(now)).toBe(new Date(now.getTime() - MAX_DISPATCH_AGE_HOURS * 3_600_000).toISOString())
  })
})
