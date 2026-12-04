import { beforeEach, describe, expect, it, vi } from "vitest"

// F3 breaks (build-docs/features/tech-breaks.md) — client side: online = direct RPC (refusals shown at once),
// offline / network failure = outbox (idempotent on breakId).
const enqueue = vi.fn(async (_kind: string, _payload: unknown) => 1)
let rpcResult: { error: { message: string; code?: string } | null } = { error: null }
const rpc = vi.fn(async (_fn: string, _args: Record<string, unknown>) => rpcResult)

vi.mock("@/lib/offline/outbox", () => ({ enqueue: (k: string, p: unknown) => enqueue(k, p) }))
vi.mock("@/lib/offline/sync", () => ({ flushOutbox: async () => undefined }))
vi.mock("@/lib/offline/db", () => ({ db: {} }))
vi.mock("@/lib/supabase", () => ({ supabase: { rpc: (f: string, a: Record<string, unknown>) => rpc(f, a) } }))

import { BREAK_KINDS, breakErrorKey, breakNoteRequired, endBreak, startBreak } from "@/services/technician"
import { OUTBOX_REQUIRED_FIELDS } from "@/lib/offline/outboxContract"

const setOnline = (v: boolean) => Object.defineProperty(navigator, "onLine", { value: v, configurable: true })

beforeEach(() => {
  vi.clearAllMocks()
  rpcResult = { error: null }
  setOnline(true)
})

describe("F3 kinds and notes", () => {
  it("owner kinds incl. lunch and vehicle problem", () =>
    expect([...BREAK_KINDS]).toEqual(["lunch", "tea", "fuel", "parts_pickup", "vehicle_issue", "other"]))
  it("note required only for other (same as the server)", () => expect(BREAK_KINDS.filter(breakNoteRequired)).toEqual(["other"]))
})

describe("F3 server refusal -> readable message", () => {
  it.each([
    ["break: you are not checked in", "technician.break.errors.notCheckedIn"],
    ["break: finish or pass the current job first", "technician.break.errors.visitOpen"],
    ["break: you are already on a break", "technician.break.errors.alreadyOnBreak"],
    ["break: lunch already taken today", "technician.break.errors.lunchTaken"],
    ["break: time out of range", "technician.break.errors.outOfRange"],
    ["something else", "common.actionFailed"],
  ])("%s", (msg, key) => expect(breakErrorKey(msg)).toBe(key))
})

describe("F3 startBreak / endBreak", () => {
  it("online: calls the RPC directly with the client id + device time, nothing queued", async () => {
    const brk = await startBreak({ kind: "tea", note: "  " })
    expect(rpc).toHaveBeenCalledWith("technician_start_break", { p_break_id: brk.id, p_kind: "tea", p_note: null, p_started_at: brk.started_at })
    expect(enqueue).not.toHaveBeenCalled()
    expect(brk).toMatchObject({ kind: "tea", note: null })
  })

  it("online refusal (visit open) is shown, not queued", async () => {
    rpcResult = { error: { message: "break: finish or pass the current job first", code: "P0001" } }
    await expect(startBreak({ kind: "tea", note: "" })).rejects.toThrow("technician.break.errors.visitOpen")
    expect(enqueue).not.toHaveBeenCalled()
  })

  it("network failure while 'online' -> queued with the contract's fields", async () => {
    rpcResult = { error: { message: "TypeError: Failed to fetch" } }
    const brk = await startBreak({ kind: "fuel", note: "Indian Oil" })
    expect(enqueue).toHaveBeenCalledTimes(1)
    const [kind, payload] = enqueue.mock.calls[0] as [string, Record<string, unknown>]
    expect(kind).toBe("break.start")
    expect(Object.keys(payload).sort()).toEqual([...OUTBOX_REQUIRED_FIELDS["break.start"]].sort())
    expect(payload).toMatchObject({ breakId: brk.id, kind: "fuel", note: "Indian Oil" })
  })

  it("offline -> queued without trying the network", async () => {
    setOnline(false)
    await startBreak({ kind: "lunch", note: "" })
    expect(rpc).not.toHaveBeenCalled()
    expect(enqueue).toHaveBeenCalledTimes(1)
  })

  it("other without a note is refused before anything is sent", async () => {
    await expect(startBreak({ kind: "other", note: " " })).rejects.toThrow("technician.break.errors.noteRequired")
    expect(rpc).not.toHaveBeenCalled()
    expect(enqueue).not.toHaveBeenCalled()
  })

  it("endBreak online -> RPC; offline -> queued break.end", async () => {
    await endBreak("b-1")
    expect(rpc).toHaveBeenCalledWith("technician_end_break", expect.objectContaining({ p_break_id: "b-1" }))
    setOnline(false)
    await endBreak("b-1")
    const [kind, payload] = enqueue.mock.calls[0] as [string, Record<string, unknown>]
    expect(kind).toBe("break.end")
    expect(Object.keys(payload).sort()).toEqual([...OUTBOX_REQUIRED_FIELDS["break.end"]].sort())
  })
})
