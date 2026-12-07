import { beforeEach, describe, expect, it, vi } from "vitest"

// F7 "Problem?" (build-docs/features/tech-onsite-problems.md) — client side.
const enqueue = vi.fn(async (_kind: string, _payload: unknown) => 1)
let rpcResult: { error: { message: string; code?: string } | null } = { error: null }
const rpc = vi.fn(async (_fn: string, _args: Record<string, unknown>) => rpcResult)

vi.mock("@/lib/offline/outbox", () => ({ enqueue: (k: string, p: unknown) => enqueue(k, p) }))
vi.mock("@/lib/offline/sync", () => ({ flushOutbox: async () => undefined }))
vi.mock("@/lib/offline/db", () => ({ db: {} }))
vi.mock("@/lib/supabase", () => ({ supabase: { rpc: (f: string, a: Record<string, unknown>) => rpc(f, a) } }))

import {
  ISSUE_KINDS,
  ISSUE_KINDS_BEFORE,
  ISSUE_KINDS_ONSITE,
  ISSUE_LEAVES_JOB,
  issueErrorKey,
  issueNoteRequired,
  reportIssue,
} from "@/services/technician"
import { OUTBOX_REQUIRED_FIELDS } from "@/lib/offline/outboxContract"

const setOnline = (v: boolean) => Object.defineProperty(navigator, "onLine", { value: v, configurable: true })
beforeEach(() => {
  vi.clearAllMocks()
  rpcResult = { error: null }
  setOnline(true)
})

describe("F7 catalogue", () => {
  it("10 kinds; every kind is reachable from at least one stage", () => {
    expect(ISSUE_KINDS).toHaveLength(10)
    expect(new Set([...ISSUE_KINDS_BEFORE, ...ISSUE_KINDS_ONSITE])).toEqual(new Set(ISSUE_KINDS))
  })
  it("before arrival: no on-site-only problems (more time, parts, helper, safety, extra job)", () => {
    for (const k of ["more_time", "parts_short", "needs_helper", "safety", "extra_job"] as const) expect(ISSUE_KINDS_BEFORE).not.toContain(k)
  })
  it("emergency and customer cancelled are available both before and on site", () => {
    expect(ISSUE_KINDS_BEFORE).toEqual(expect.arrayContaining(["emergency", "customer_cancelled"]))
    expect(ISSUE_KINDS_ONSITE).toEqual(expect.arrayContaining(["emergency", "customer_cancelled"]))
  })
  it("note rule mirrors the server", () =>
    expect(ISSUE_KINDS.filter(issueNoteRequired)).toEqual(["parts_short", "more_time", "needs_helper", "customer_cancelled", "wrong_details", "extra_job"]))
  it("kinds that move the job off his list mirror the server's leaves_job", () =>
    expect([...ISSUE_LEAVES_JOB]).toEqual(["customer_unavailable", "parts_short", "customer_cancelled", "safety", "emergency"]))
  it.each([
    ["issue: call the customer twice (2+ minutes apart) or add a note", "technician.issue.errors.callFirst"],
    ["issue: more time needs a visit in progress", "technician.issue.errors.noVisit"],
    ["issue: this job is already closed", "technician.issue.errors.closed"],
    ["boom", "common.actionFailed"],
  ])("refusal %s -> readable", (m, k) => expect(issueErrorKey(m)).toBe(k))
})

describe("F7 reportIssue", () => {
  it("online: direct RPC with the right args; leavesJob for a pass-type kind", async () => {
    const res = await reportIssue({ appointmentId: "a-1", kind: "parts_short", note: " membrane ", photoUrl: null, minutes: null })
    expect(rpc).toHaveBeenCalledWith("technician_report_issue", {
      p_report_id: res.reportId, p_appointment_id: "a-1", p_kind: "parts_short", p_note: "membrane", p_photo_url: null, p_minutes: null,
    })
    expect(res.leavesJob).toBe(true)
    expect(enqueue).not.toHaveBeenCalled()
  })
  it("minutes sent only for running late / more time, and must be one of the offered values", async () => {
    await reportIssue({ appointmentId: "a-1", kind: "running_late", note: "", photoUrl: null, minutes: 20 })
    expect((rpc.mock.calls[0][1] as { p_minutes: number }).p_minutes).toBe(20)
    await expect(reportIssue({ appointmentId: "a-1", kind: "more_time", note: "x", photoUrl: null, minutes: 20 })).rejects.toThrow("technician.issue.errors.minutesRequired")
    await reportIssue({ appointmentId: "a-1", kind: "wrong_details", note: "AC not RO", photoUrl: null, minutes: 45 })
    expect((rpc.mock.calls[1][1] as { p_minutes: unknown }).p_minutes).toBeNull()
  })
  it("server refusal shown (not queued)", async () => {
    rpcResult = { error: { message: "issue: call the customer twice (2+ minutes apart) or add a note", code: "P0001" } }
    await expect(reportIssue({ appointmentId: "a-1", kind: "customer_unavailable", note: "", photoUrl: null, minutes: null })).rejects.toThrow(
      "technician.issue.errors.callFirst"
    )
    expect(enqueue).not.toHaveBeenCalled()
  })
  it("offline: queued with the contract's fields (photo travels too)", async () => {
    setOnline(false)
    await reportIssue({ appointmentId: null, kind: "emergency", note: "", photoUrl: "data:image/jpeg;base64,AA", minutes: null })
    const [kind, payload] = enqueue.mock.calls[0] as [string, Record<string, unknown>]
    expect(kind).toBe("issue.report")
    expect(Object.keys(payload).sort()).toEqual([...OUTBOX_REQUIRED_FIELDS["issue.report"]].sort())
    expect(payload).toMatchObject({ appointmentId: null, kind: "emergency", photoUrl: "data:image/jpeg;base64,AA" })
  })
  it("missing note refused before sending", async () => {
    await expect(reportIssue({ appointmentId: "a-1", kind: "extra_job", note: " ", photoUrl: null, minutes: null })).rejects.toThrow("technician.issue.errors.noteRequired")
    expect(rpc).not.toHaveBeenCalled()
  })
})
