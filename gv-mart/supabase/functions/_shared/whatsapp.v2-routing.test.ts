import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { isDispatchV2Enabled, resetDispatchV2FlagCache, sendMessage } from "./whatsapp"

// Synthetic only: no real number, no real wamid.
const FAKE_WAMID = "wamid.SYNTHETICxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx"
const ORG = "org-1"

type Row = Record<string, unknown>

/** A tiny chainable stand-in for the supabase-js query builder, covering exactly the shapes whatsapp.ts uses. */
function fakeAdmin(cfg: { v2: boolean; scope?: "numbers" | "org"; numbers?: string[]; testMode?: boolean; allowed?: string[]; lastInbound?: string | null; templates?: Row[]; mapping?: Row | null; creds?: boolean; optOut?: "stop" | "stop_all" | "error" }) {
  const outbox = new Map<string, Row>()
  const ops: { op: string; table: string; detail?: unknown }[] = []
  let seq = 0

  const reads: Record<string, () => unknown> = {
    settings: () => ({ wa_dispatch_v2_enabled: cfg.v2, wa_dispatch_v2_scope: cfg.scope ?? "org", wa_dispatch_v2_numbers: cfg.numbers ?? [], wa_test_mode_enabled: cfg.testMode ?? false, wa_test_allowed_numbers: cfg.allowed ?? [] }),
    whatsapp_contacts: () => (cfg.lastInbound ? { last_inbound_at: cfg.lastInbound } : null),
    whatsapp_event_templates: () => cfg.mapping ?? null,
    whatsapp_wasi_templates: () => cfg.templates ?? [],
    whatsapp_provider_credentials: () => (cfg.creds === false ? null : { client_id: "client-x", api_key: "key-x" }),
  }

  const from = (table: string) => {
    const b: Record<string, unknown> = {}
    const chain = () => b
    for (const m of ["select", "eq", "is", "in", "order", "limit", "abortSignal"]) b[m] = chain
    b.maybeSingle = async () => ({ data: reads[table]?.() ?? null, error: null })
    // list-style reads (whatsapp_wasi_templates returns an array) resolve when awaited
    b.then = (resolve: (v: unknown) => unknown) => resolve({ data: reads[table]?.() ?? null, error: null })
    b.insert = (row: Row) => {
      const id = `row-${++seq}`
      if (table === "whatsapp_outbox") outbox.set(id, { ...row })
      ops.push({ op: "insert", table, detail: { ...row } })
      return { select: () => ({ single: async () => ({ data: { id }, error: null }) }), then: (r: (v: unknown) => unknown) => r({ error: null }) }
    }
    b.update = (patch: Row) => ({
      eq: async (_col: string, id: string) => {
        if (table === "whatsapp_outbox") outbox.set(id, { ...(outbox.get(id) ?? {}), ...patch })
        ops.push({ op: "update", table, detail: { id, ...patch } })
        return { error: null }
      },
    })
    return b
  }
  // stands in for public._automation_is_opted_out: STOP covers non_job, STOP ALL covers both classes
  const rpc = (_fn: string, args: { p_class: string }) => ({
    abortSignal: async () => cfg.optOut === "error"
      ? { data: null, error: { message: "db down" } }
      : { data: cfg.optOut === "stop_all" || (cfg.optOut === "stop" && args.p_class === "non_job"), error: null },
  })
  return { admin: { from, rpc } as never, outbox, ops }
}

const fetchMock = vi.fn()
let env: Record<string, string | undefined>

beforeEach(() => {
  env = { WASI_API_BASE_URL: undefined }
  vi.stubGlobal("Deno", { env: { get: (k: string) => env[k] } })
  vi.stubGlobal("fetch", fetchMock)
  fetchMock.mockReset()
  resetDispatchV2FlagCache()
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const input = { orgId: ORG, to: "9000000001", customerId: "c-1", template: "milestone.booked", body: "Hi, your service is booked.", refType: "service_ticket", refId: "tk-1" }

describe("sendMessage routing by settings.wa_dispatch_v2_enabled", () => {
  it("reads the flag from settings and defaults to legacy on any read problem", async () => {
    const { admin } = fakeAdmin({ v2: true })
    expect(await isDispatchV2Enabled(admin, ORG)).toBe(true)
    resetDispatchV2FlagCache()
    const broken = { from: () => ({ select: () => ({ eq: () => ({ abortSignal: () => ({ maybeSingle: async () => ({ data: null, error: { message: "boom" } }) }) }) }) }) } as never
    expect(await isDispatchV2Enabled(broken, ORG)).toBe(false)
  })

  it("flag OFF: today's behaviour exactly: one insert after the send, optimistic 'sent' in stub mode", async () => {
    const { admin, ops, outbox } = fakeAdmin({ v2: false })
    const r = await sendMessage(admin, input)
    const inserts = ops.filter((o) => o.table === "whatsapp_outbox" && o.op === "insert")
    expect(inserts).toHaveLength(1)
    expect([...outbox.values()][0].status).toBe("sent")
    expect(r.dispatched).toBe(false)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("flag ON in stub mode: row is inserted pending and stays pending (never 'sent')", async () => {
    const { admin, outbox } = fakeAdmin({ v2: true })
    const r = await sendMessage(admin, { ...input, purpose: "reply" })
    const row = [...outbox.values()][0]
    expect(row.status).toBe("pending")
    expect(row.error).toBe("not_dispatched_stub")
    expect(r.dispatched).toBe(false)
    expect(r.status).toBe("pending")
  })

  it("flag ON, real transport, approved template: template request, wamid stored, nothing logged with it", async () => {
    env.WASI_API_BASE_URL = "https://wasi.invalid"
    fetchMock.mockResolvedValue({
      status: 201,
      text: async () => JSON.stringify({ id: "wasi-uuid", status: "sent", meta_message_id: FAKE_WAMID }),
      headers: { get: () => "application/json" },
    })
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {})
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {})
    const { admin, outbox } = fakeAdmin({
      v2: true,
      mapping: { wasi_template_name: "shipping_update", param_map: { name: "name" } },
      templates: [{ status: "approved", header_type: null, param_keys: ["name"] }],
    })
    const r = await sendMessage(admin, { ...input, purpose: "notification", language: "en", vars: { name: "GV Mart Test" } })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe("https://wasi.invalid/api/v1/messages")
    expect(JSON.parse(init.body)).toEqual({ client_id: "client-x", to: "919000000001", type: "template", template: "shipping_update", params: { name: "GV Mart Test" } })
    expect(init.headers.Authorization).toBe("Bearer key-x")
    const row = [...outbox.values()][0]
    expect(row.status).toBe("sent")
    expect(row.wa_message_id).toBe(FAKE_WAMID)
    expect(row.wasi_message_id).toBe("wasi-uuid")
    expect(r.waMessageId).toBe(FAKE_WAMID)
    const logged = JSON.stringify([...logSpy.mock.calls, ...errSpy.mock.calls])
    expect(logged).not.toContain("SYNTHETIC")
  })

  it("flag ON, notification with no approved template and no window: skipped, Wasi never called", async () => {
    env.WASI_API_BASE_URL = "https://wasi.invalid"
    const { admin, outbox } = fakeAdmin({ v2: true, mapping: null })
    const r = await sendMessage(admin, { ...input, purpose: "notification" })
    expect(fetchMock).not.toHaveBeenCalled()
    expect(r.status).toBe("skipped_no_template")
    expect([...outbox.values()][0].status).toBe("skipped_no_template")
  })

  it("flag ON: a name that exists in two languages on Wasi is never used (their arbitrary-pick bug)", async () => {
    env.WASI_API_BASE_URL = "https://wasi.invalid"
    const { admin } = fakeAdmin({
      v2: true,
      mapping: { wasi_template_name: "po_quote_request_doc_v3", param_map: {} },
      templates: [
        { status: "approved", header_type: "DOCUMENT", param_keys: ["supplier_name"] },
        { status: "approved", header_type: "DOCUMENT", param_keys: ["supplier_name"] },
      ],
    })
    const r = await sendMessage(admin, { ...input, template: "po.quote_request", purpose: "notification", body: "" })
    expect(fetchMock).not.toHaveBeenCalled()
    expect(r.status).toBe("skipped_no_template")
  })

  it("flag ON, F-08 test mode: a non-listed number is blocked on the same row and nothing is sent", async () => {
    env.WASI_API_BASE_URL = "https://wasi.invalid"
    const { admin, outbox } = fakeAdmin({
      v2: true,
      testMode: true,
      allowed: ["9111111111"],
      mapping: { wasi_template_name: "shipping_update", param_map: { name: "name" } },
      templates: [{ status: "approved", header_type: null, param_keys: ["name"] }],
    })
    const r = await sendMessage(admin, { ...input, purpose: "notification", vars: { name: "A" } })
    expect(fetchMock).not.toHaveBeenCalled()
    expect(outbox.size).toBe(1)
    expect([...outbox.values()][0].status).toBe("failed")
    expect(String([...outbox.values()][0].error)).toBe("blocked: test_mode_not_allow_listed")
    expect(r.dispatched).toBe(false)
  })
})

describe("per-number scope (wa_dispatch_v2_scope / wa_dispatch_v2_numbers)", () => {
  const LISTED = "9000000001"
  const OTHER = "9000000002"

  it("scope numbers: a listed number goes through v2 (row pending first), an unlisted one stays on the legacy path", async () => {
    const a = fakeAdmin({ v2: true, scope: "numbers", numbers: [LISTED] })
    const rA = await sendMessage(a.admin, { ...input, to: LISTED, purpose: "reply" })
    expect([...a.outbox.values()][0].status).toBe("pending")
    expect([...a.outbox.values()][0].error).toBe("not_dispatched_stub")
    expect(rA.status).toBe("pending")

    resetDispatchV2FlagCache()
    const b = fakeAdmin({ v2: true, scope: "numbers", numbers: [LISTED] })
    const rB = await sendMessage(b.admin, { ...input, to: OTHER })
    expect([...b.outbox.values()][0].status).toBe("sent") // legacy optimistic stub row, exactly as today
    expect(rB.status).toBeUndefined()
  })

  it("an EMPTY list means nobody uses v2, even with the flag ON", async () => {
    const { admin, outbox } = fakeAdmin({ v2: true, scope: "numbers", numbers: [] })
    expect(await isDispatchV2Enabled(admin, ORG)).toBe(false)
    const r = await sendMessage(admin, { ...input, purpose: "notification" })
    expect([...outbox.values()][0].status).toBe("sent")
    expect(r.status).toBeUndefined()
  })

  it("scope org is explicit: everyone uses v2", async () => {
    const { admin, outbox } = fakeAdmin({ v2: true, scope: "org", numbers: [] })
    expect(await isDispatchV2Enabled(admin, ORG)).toBe(true)
    await sendMessage(admin, { ...input, to: OTHER })
    expect([...outbox.values()][0].status).toBe("pending")
  })

  it("flag OFF wins over a populated list", async () => {
    const { admin, outbox } = fakeAdmin({ v2: false, scope: "numbers", numbers: [LISTED] })
    await sendMessage(admin, { ...input, to: LISTED })
    expect([...outbox.values()][0].status).toBe("sent")
  })

  it("a non-listed number is UNTOUCHED when the flag is ON for the organisation: identical operations to flag OFF", async () => {
    const off = fakeAdmin({ v2: false })
    await sendMessage(off.admin, { ...input, to: OTHER })
    resetDispatchV2FlagCache()
    const on = fakeAdmin({ v2: true, scope: "numbers", numbers: [LISTED] })
    await sendMessage(on.admin, { ...input, to: OTHER })
    const strip = (ops: { op: string; table: string; detail?: unknown }[]) => ops.filter((o) => o.table === "whatsapp_outbox")
    expect(strip(on.ops)).toEqual(strip(off.ops))
    expect([...on.outbox.values()]).toEqual([...off.outbox.values()])
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it("matches on the last ten digits, so +91 / 91 / bare forms are the same number", async () => {
    const { admin, outbox } = fakeAdmin({ v2: true, scope: "numbers", numbers: [LISTED] })
    await sendMessage(admin, { ...input, to: "91" + LISTED, purpose: "reply" })
    expect([...outbox.values()][0].status).toBe("pending")
  })

  it("a settings row without the scope columns (migration not applied) fails closed to legacy", async () => {
    const old = {
      from: () => ({
        select: () => ({ eq: () => ({ abortSignal: () => ({ maybeSingle: async () => ({ data: { wa_dispatch_v2_enabled: true }, error: null }) }) }) }),
      }),
    } as never
    expect(await isDispatchV2Enabled(old, ORG)).toBe(false)
  })
})

describe.each([["legacy", false], ["v2", true]] as const)("STOP / STOP ALL is enforced (%s path)", (_name, v2) => {
  const send = (template: string, optOut?: "stop" | "stop_all" | "error", extra: object = {}) => {
    env.WASI_API_BASE_URL = "https://wasi.test"
    fetchMock.mockImplementation(async () => new Response(JSON.stringify({ id: "m1", meta_message_id: FAKE_WAMID }), { status: 201 }))
    const f = fakeAdmin({ v2, optOut, lastInbound: new Date().toISOString() })
    return sendMessage(f.admin, { ...input, template, ...extra }).then((r) => ({ r, ...f }))
  }

  it.each(["amc_reminder_7", "feedback_request", "paid_service_due", "segment.abc", "some_future_key"])("AC1 STOP blocks %s", async (template) => {
    const { r, outbox } = await send(template, "stop")
    expect(fetchMock).not.toHaveBeenCalled()
    expect(r.dispatched).toBe(false)
    const row = [...outbox.values()][0]
    expect(row).toMatchObject({ status: "failed", error: "blocked: customer_opted_out" })
    expect(row.retried_at).toBeTruthy() // no retry pass picks it up
  })
  it.each(["milestone.booked", "milestone.invoice", "visit_confirm.amc", "invoice.share"])("AC1 STOP keeps the job message %s", async (template) => {
    await send(template, "stop")
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
  it("AC2 STOP ALL blocks job messages too", async () => {
    await send("milestone.booked", "stop_all")
    expect(fetchMock).not.toHaveBeenCalled()
  })
  it.each(["wa.opt_out.stop_all", "wa.menu.menu_shown", "customer_link_otp", "po.quote_request"])("AC2/AC5 STOP ALL never blocks %s", async (template) => {
    await send(template, "stop_all")
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
  it("AC3 no opt-out on record: sent", async () => {
    await send("amc_reminder_7")
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
  it("AC4 a retry of an old row is checked, and updates that row", async () => {
    const { r, ops } = await send("segment.abc", "stop", { outboxId: "old-row", retryCount: 1 })
    expect(r.outboxId).toBe("old-row")
    expect(ops.filter((o) => o.op === "insert" && o.table === "whatsapp_outbox")).toHaveLength(0)
    expect(fetchMock).not.toHaveBeenCalled()
  })
  it("check fails: a reminder waits with nothing recorded, a job message still goes", async () => {
    const { r, outbox } = await send("amc_reminder_7", "error")
    expect(r).toMatchObject({ deferred: true, dispatched: false })
    expect(outbox.size).toBe(0)
    expect(fetchMock).not.toHaveBeenCalled()
    await send("milestone.booked", "error")
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
  it("check fails on a claimed row: the claim is released, so the next run sends it", async () => {
    const { ops } = await send("segment.abc", "error", { outboxId: "old-row" })
    expect(ops).toContainEqual({ op: "update", table: "whatsapp_outbox", detail: { id: "old-row", claimed_at: null } })
  })
})
