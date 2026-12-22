import { describe, expect, it, vi } from "vitest"
import { handleVisitButtonReply, matchVisitButton, type VisitPrompt, type VisitReplyStore } from "./wa-visit-reply"

const NOW = Date.parse("2026-12-21T06:00:00Z") // 11:30 IST

function fakeStore(o: { prompt?: VisitPrompt | null; appt?: { id: string; scheduledAt: string } | null; taskExists?: boolean; lang?: "en" | "ta" } = {}) {
  const store = {
    latestPrompt: vi.fn(async () => o.prompt === undefined ? { template: "visit_confirm.amc", ticketId: "t1", customerId: "c1" } : o.prompt),
    scheduledAppointment: vi.fn(async () => o.appt === undefined ? { id: "a1", scheduledAt: "2026-12-23T04:30:00Z" } : o.appt),
    markConfirmed: vi.fn(async () => {}),
    openTaskExists: vi.fn(async () => o.taskExists ?? false),
    createTask: vi.fn(async () => {}),
    language: vi.fn(async () => o.lang ?? "en"),
  } satisfies VisitReplyStore
  const replies: string[] = []
  const reply = vi.fn(async (body: string) => { replies.push(body) })
  return { store, reply, replies }
}

describe("matchVisitButton (AC3: exact button labels only)", () => {
  it("matches the two labels, forgiving case and spacing", () => {
    expect(matchVisitButton("Confirm Date")).toBe("confirm")
    expect(matchVisitButton("  confirm   date ")).toBe("confirm")
    expect(matchVisitButton("Change Date")).toBe("change")
  })
  it("ignores ordinary messages that only contain the words", () => {
    expect(matchVisitButton("confirm")).toBeNull()
    expect(matchVisitButton("I want to change date to Friday")).toBeNull()
    expect(matchVisitButton(null)).toBeNull()
  })
})

describe("handleVisitButtonReply", () => {
  it("AC3 Confirm on a visit: marks the appointment confirmed, replies with the date, no task", async () => {
    const { store, reply, replies } = fakeStore()
    expect(await handleVisitButtonReply(store, "9092766740", "Confirm Date", reply, NOW)).toBe("confirmed")
    expect(store.markConfirmed).toHaveBeenCalledWith("a1")
    expect(store.createTask).not.toHaveBeenCalled()
    expect(replies).toEqual(["Thank you! Your service visit on 23 Dec 2026 is confirmed. Our technician will see you then."])
  })

  it("AC3 Change on a visit: one call-back task for today (IST) + one reply, appointment untouched", async () => {
    const { store, reply, replies } = fakeStore()
    expect(await handleVisitButtonReply(store, "9092766740", "Change Date", reply, NOW)).toBe("task")
    expect(store.markConfirmed).not.toHaveBeenCalled()
    expect(store.createTask).toHaveBeenCalledWith("t1", expect.stringContaining("change the visit date"), "2026-12-21")
    expect(replies).toHaveLength(1)
    expect(replies[0]).toContain("new date")
  })

  it("a repeat tap does not raise a second task, but still answers", async () => {
    const { store, reply, replies } = fakeStore({ taskExists: true })
    expect(await handleVisitButtonReply(store, "9092766740", "Change Date", reply, NOW)).toBe("task_exists")
    expect(store.createTask).not.toHaveBeenCalled()
    expect(replies).toHaveLength(1)
  })

  it("Confirm on a visit that is no longer scheduled: call-back task, never a false 'confirmed'", async () => {
    const { store, reply, replies } = fakeStore({ appt: null })
    expect(await handleVisitButtonReply(store, "9092766740", "Confirm Date", reply, NOW)).toBe("task")
    expect(store.markConfirmed).not.toHaveBeenCalled()
    expect(store.createTask).toHaveBeenCalledWith("t1", expect.stringContaining("no longer scheduled"), "2026-12-21")
    expect(replies[0]).not.toContain("confirmed")
  })

  it("paid service reminder: either button raises a booking call-back task", async () => {
    for (const label of ["Confirm Date", "Change Date"]) {
      const { store, reply, replies } = fakeStore({ prompt: { template: "paid_service_due", ticketId: "t9", customerId: "c9" } })
      expect(await handleVisitButtonReply(store, "9092766740", label, reply, NOW)).toBe("task")
      expect(store.scheduledAppointment).not.toHaveBeenCalled()
      expect(store.createTask).toHaveBeenCalledWith("t9", expect.stringContaining(`"${label}" on the paid service reminder`), "2026-12-21")
      expect(replies[0]).toContain("book your service")
    }
  })

  it("no recent visit/service message to this phone: not handled, the bot answers as usual", async () => {
    const { store, reply } = fakeStore({ prompt: null })
    expect(await handleVisitButtonReply(store, "9092766740", "Confirm Date", reply, NOW)).toBeNull()
    expect(reply).not.toHaveBeenCalled()
  })

  it("asks for prompts only inside the 7-day window", async () => {
    const { store, reply } = fakeStore()
    await handleVisitButtonReply(store, "9092766740", "Confirm Date", reply, NOW)
    expect(store.latestPrompt).toHaveBeenCalledWith("9092766740", "2026-12-14T06:00:00.000Z")
  })

  it("any other text: not handled and nothing is looked up", async () => {
    const { store, reply } = fakeStore()
    expect(await handleVisitButtonReply(store, "9092766740", "hi", reply, NOW)).toBeNull()
    expect(store.latestPrompt).not.toHaveBeenCalled()
  })

  it("replies in Tamil for a Tamil customer", async () => {
    const { store, reply, replies } = fakeStore({ lang: "ta" })
    await handleVisitButtonReply(store, "9092766740", "Confirm Date", reply, NOW)
    expect(replies[0]).toContain("23 Dec 2026")
    expect(replies[0]).toContain("நன்றி")
  })
})
