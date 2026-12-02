import { beforeEach, describe, expect, it, vi } from "vitest"

// F2 "Can't finish today" (build-docs/features/tech-pass-job.md) — client side of the pass.
const enqueue = vi.fn(async () => 1)
const draftDelete = vi.fn(async (_key: string) => undefined)
const cacheDelete = vi.fn(async (_key: string) => undefined)
const flushOutbox = vi.fn(async () => undefined)

vi.mock("@/lib/offline/outbox", () => ({ enqueue: (...a: unknown[]) => enqueue(...(a as [])) }))
vi.mock("@/lib/offline/sync", () => ({ flushOutbox: () => flushOutbox() }))
vi.mock("@/lib/offline/db", () => ({
  db: { visitFormDrafts: { delete: (k: string) => draftDelete(k) }, jobsCache: { delete: (k: string) => cacheDelete(k) } },
}))
vi.mock("@/lib/supabase", () => ({ supabase: {} }))

import { openAppointmentOf, PASS_REASONS, passNoteRequired, queuePassJob } from "@/services/technician"
import { OUTBOX_REQUIRED_FIELDS } from "@/lib/offline/outboxContract"

beforeEach(() => {
  vi.clearAllMocks()
  Object.defineProperty(navigator, "onLine", { value: true, configurable: true })
})

describe("F2 reasons", () => {
  it("technician can pick the 5 owner reasons; end_of_day stays system-only", () => {
    expect([...PASS_REASONS]).toEqual(["parts_short", "more_work", "customer_unavailable", "customer_asked_later", "other"])
    expect(PASS_REASONS as readonly string[]).not.toContain("end_of_day")
  })
  it("note required exactly for parts_short and other (same rule as the server)", () => {
    expect(PASS_REASONS.filter(passNoteRequired)).toEqual(["parts_short", "other"])
    expect(passNoteRequired("")).toBe(false)
  })
})

describe("F2 acceptance 1/2: queuePassJob", () => {
  const input = { appointmentId: "appt-1", ticketId: "tk-1", reason: "parts_short" as const, note: "  membrane x1  " }

  it("queues an idempotent outbox job with the contract's fields (trimmed note) and tidies local state", async () => {
    await queuePassJob(input)
    expect(enqueue).toHaveBeenCalledTimes(1)
    const [kind, payload] = enqueue.mock.calls[0] as unknown as [string, Record<string, unknown>]
    expect(kind).toBe("appointment.pass")
    expect(Object.keys(payload).sort()).toEqual([...OUTBOX_REQUIRED_FIELDS["appointment.pass"]].sort())
    expect(payload).toMatchObject({ appointmentId: "appt-1", reason: "parts_short", note: "membrane x1" })
    expect(payload.passId).toMatch(/^[0-9a-f-]{36}$/)
    expect(draftDelete).toHaveBeenCalledWith("tk-1")
    expect(cacheDelete).toHaveBeenCalledWith("appt-1")
    expect(flushOutbox).toHaveBeenCalledTimes(1)
  })

  it("each pass gets its own pass id (a retry of the SAME queued job reuses it server-side)", async () => {
    await queuePassJob(input)
    await queuePassJob(input)
    const ids = enqueue.mock.calls.map((c) => ((c as unknown as [string, { passId: string }])[1]).passId)
    expect(new Set(ids).size).toBe(2)
  })

  it("offline: queued, not flushed", async () => {
    Object.defineProperty(navigator, "onLine", { value: false, configurable: true })
    await queuePassJob(input)
    expect(enqueue).toHaveBeenCalledTimes(1)
    expect(flushOutbox).not.toHaveBeenCalled()
  })

  it("missing note for parts_short / other is refused before anything is queued", async () => {
    await expect(queuePassJob({ ...input, note: "   " })).rejects.toThrow("technician.pass.noteRequired")
    await expect(queuePassJob({ ...input, reason: "other", note: "" })).rejects.toThrow("technician.pass.noteRequired")
    expect(enqueue).not.toHaveBeenCalled()
  })

  it("optional note sent as null; over-long note refused", async () => {
    await queuePassJob({ ...input, reason: "customer_unavailable", note: " " })
    expect((enqueue.mock.calls[0] as unknown as [string, { note: unknown }])[1].note).toBeNull()
    await expect(queuePassJob({ ...input, note: "x".repeat(1001) })).rejects.toThrow("technician.pass.noteTooLong")
  })
})

describe("openAppointmentOf", () => {
  it("picks the open appointment, skipping completed/cancelled history", () => {
    const appts = [
      { id: "old", status: "completed" as const },
      { id: "cx", status: "cancelled" as const },
      { id: "now", status: "in_progress" as const },
    ]
    expect(openAppointmentOf(appts)?.id).toBe("now")
    expect(openAppointmentOf([{ id: "x", status: "completed" as const }])).toBeNull()
    expect(openAppointmentOf(null)).toBeNull()
  })
})
