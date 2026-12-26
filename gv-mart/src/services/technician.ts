import { supabase } from "@/lib/supabase"
import { isClosedTicketStatus } from "@/lib/ticketStatus"
import type { ConversionReason, OldUnitHandover } from "@/lib/serviceToSale"
import { getIstNow, istDayStartIso, istDayEndIso } from "@/lib/ist"
import { db, type OutboxKind } from "@/lib/offline/db"
import { enqueue } from "@/lib/offline/outbox"
import { flushOutbox } from "@/lib/offline/sync"
import { distanceKm, expectedMinutes, type GeoPoint } from "@/lib/offline/geo"
import { computeAllowedDurationMinutes, sumItemStandardMinutes } from "@/lib/job-allowance"
import { isTicketOverdue } from "@/lib/ticketOverdue"
import { isUndefinedColumnError } from "@/lib/supabaseErrors"
import type { DayVisitInput, RouteTrailPoint } from "@/lib/routeColor"
import type { Enums, Tables } from "@/types/database"
import { subtractQueuedSpares, type OwnStockSpare, type QueuedBillPayload } from "@/lib/ownStock"
import { stockItemKey, stockItemNames, type StockItemName } from "./inventory"
import type { DateRange } from "./reports"

export type AttendanceRow = Tables<"attendance">
export type SpareHandoverRow = Tables<"spare_handovers">
export type SpareHandoverItemRow = Tables<"spare_handover_items">
export type ServiceVisitRow = Tables<"service_visits">
export type ServiceTicketRow = Tables<"service_tickets">
export type AppointmentRow = Tables<"appointments">
export type RatingRow = Tables<"ratings">
export type SettingsRow = Tables<"settings">
// `is_active` (migration 20260702200000_technicians_admin_schema.sql)
// post-dates the last database.ts regen — widened locally the same way
// techniciansAdmin.ts's TechnicianRow already does (see that file's header
// for why this project hand-widens instead of editing the generated file).
// Technician Lifecycle Management Phase 3: TechnicianShell reads this to
// block a deactivated technician's own dashboard.
export type TechnicianRow = Tables<"technicians"> & { is_active: boolean }

// v2.2 §6.5 "Touching the number starts the call, and calls are tracked and
// recorded." A `tel:` link itself can't be observed completing (the OS owns
// the call), so this logs the tap — best-effort, fire-and-forget so a
// logging failure never blocks the actual call. Not queued offline: a
// missed log while offline is an acceptable degradation for a reporting
// figure, unlike attendance/invoice data.
export async function logCall(input: { orgId: string; technicianId: string | null; customerId: string | null; ticketId: string | null }) {
  try {
    await supabase.from("call_logs").insert({
      org_id: input.orgId,
      technician_id: input.technicianId,
      customer_id: input.customerId,
      ticket_id: input.ticketId,
    })
  } catch {
    // best-effort — see comment above
  }
}

// ── Profile / settings (read-through cached) ────────────────────────────

export async function getMyTechnician(profileId: string): Promise<TechnicianRow> {
  if (navigator.onLine) {
    const { data, error } = await supabase.from("technicians").select("*").eq("profile_id", profileId).single()
    if (!error && data) {
      const row = data as unknown as TechnicianRow
      await db.technicianCache.put({ profileId, data: row, updatedAt: Date.now() })
      return row
    }
  }
  const cached = await db.technicianCache.get(profileId)
  if (cached) return cached.data as TechnicianRow
  throw new Error("technician_unavailable_offline")
}

/** QR Payment (2026-08-06): whether UPI is offered on the Payment step — payment_settings_select_staff RLS covers any org member, technicians included. */
export async function getPaymentSettingsForTechnician(orgId: string): Promise<Tables<"payment_settings"> | null> {
  const { data, error } = await supabase.from("payment_settings").select("*").eq("org_id", orgId).maybeSingle()
  if (error) throw error
  return data
}

export async function getSettings(orgId: string): Promise<SettingsRow> {
  if (navigator.onLine) {
    const { data, error } = await supabase.from("settings").select("*").eq("org_id", orgId).single()
    if (!error && data) {
      await db.settingsCache.put({ orgId, data, updatedAt: Date.now() })
      return data
    }
  }
  const cached = await db.settingsCache.get(orgId)
  if (cached) return cached.data as SettingsRow
  throw new Error("settings_unavailable_offline")
}

// Last-resort fallback origin for the Map page's distance-reach indicator
// (TECH-04) when GPS hasn't returned a fix yet — NOT the attendance
// geofence center. Attendance (TECH-01) reads the real, admin-editable
// office coordinate from settings.office_lat/office_lng instead (v2.2
// §6.8: "inside office" only, no distance figure ever shown to the user).
export const OFFICE_LOCATION = { lat: 13.0827, lng: 80.2707 } // matches settings' office_lat/lng default

// ── TECH-01 Attendance ───────────────────────────────────────────────────

export async function getTodayAttendance(technicianId: string, date: string): Promise<AttendanceRow | null> {
  const cacheId = `${technicianId}:${date}`
  if (navigator.onLine) {
    const { data, error } = await supabase
      .from("attendance")
      .select("*")
      .eq("technician_id", technicianId)
      .eq("date", date)
      .maybeSingle()
    if (!error) {
      if (data) await db.attendanceCache.put({ id: cacheId, technicianId, date, data, updatedAt: Date.now() })
      return data
    }
  }
  const cached = await db.attendanceCache.get(cacheId)
  return cached ? (cached.data as AttendanceRow) : null
}

export type MarkAttendanceInput = {
  orgId: string
  technicianId: string
  date: string
  checkInAt: string
  insideGeofence: boolean
  selfieUrl: string
  isLate: boolean
  affirmation: boolean
  pledge: boolean
  meeting: boolean
}

/**
 * Queues attendance through the offline outbox — never calls Supabase directly
 * (DoD: "everything must queue"). Returns the merged row so callers can push
 * it straight into the query cache: the outbox only flushes to Supabase on
 * its ~20s interval, so a network refetch triggered right after this resolves
 * would still read the old, not-yet-synced server row and appear to silently
 * discard the tap.
 */
export async function queueMarkAttendance(input: MarkAttendanceInput): Promise<AttendanceRow> {
  const row = {
    org_id: input.orgId,
    technician_id: input.technicianId,
    date: input.date,
    check_in_at: input.checkInAt,
    inside_geofence: input.insideGeofence,
    selfie_url: input.selfieUrl,
    is_late: input.isLate,
    affirmation: input.affirmation,
    pledge: input.pledge,
    meeting: input.meeting,
  }
  const cacheId = `${input.technicianId}:${input.date}`
  const existing = await db.attendanceCache.get(cacheId)
  const merged = { ...(existing?.data as AttendanceRow | undefined), ...row } as AttendanceRow
  await db.attendanceCache.put({ id: cacheId, technicianId: input.technicianId, date: input.date, data: merged, updatedAt: Date.now() })
  await enqueue("attendance.mark", row)
  return merged
}

// ── F3 breaks (build-docs/features/tech-breaks.md) ─────────────────────────
/** Lunch is one kind of break: technician_start_break also writes attendance.lunch_start/lunch_end (reports keep working). */
export const BREAK_KINDS = ["lunch", "tea", "fuel", "parts_pickup", "vehicle_issue", "other"] as const
export type BreakKind = (typeof BREAK_KINDS)[number]
export type OpenBreak = { id: string; kind: BreakKind; started_at: string; note: string | null }
export function breakNoteRequired(kind: BreakKind | ""): boolean {
  return kind === "other"
}

// server refusal text -> i18n key (the RPCs raise "break: <reason>")
const BREAK_ERRORS: readonly [string, string][] = [
  ["not checked in", "technician.break.errors.notCheckedIn"],
  ["finish or pass", "technician.break.errors.visitOpen"],
  ["already on a break", "technician.break.errors.alreadyOnBreak"],
  ["lunch already taken", "technician.break.errors.lunchTaken"],
  ["note is required", "technician.break.errors.noteRequired"],
  ["out of range", "technician.break.errors.outOfRange"],
]
export function breakErrorKey(message: string): string {
  return BREAK_ERRORS.find(([m]) => message.includes(m))?.[1] ?? "common.actionFailed"
}

/** A fetch that never reached the server (offline / flaky network) — safe to queue; anything else is a real refusal. */
function isNetworkError(error: { message: string; code?: string }): boolean {
  return !error.code && /fetch|network|load failed/i.test(error.message)
}

/**
 * Online: direct RPC, so a refusal ("finish or pass the current job first") shows at once. Offline or network failure:
 * the outbox replays it later; the client-made id makes the replay idempotent.
 */
async function sendOrQueue(
  kind: OutboxKind,
  payload: Record<string, unknown>,
  call: () => PromiseLike<{ error: { message: string; code?: string } | null }>,
  errorKey: (message: string) => string = breakErrorKey
): Promise<"sent" | "queued"> {
  if (navigator.onLine) {
    let error: { message: string; code?: string } | null = null
    try {
      error = (await call()).error
    } catch (e) {
      error = { message: e instanceof Error ? e.message : String(e) }
    }
    if (!error) return "sent"
    if (!isNetworkError(error)) throw new Error(errorKey(error.message))
  }
  await enqueue(kind, payload)
  return "queued"
}

// ── F7 "Problem?" (build-docs/features/tech-onsite-problems.md) ─────────────
export const ISSUE_KINDS = [
  "running_late", "customer_unavailable", "parts_short", "more_time", "needs_helper",
  "customer_cancelled", "safety", "emergency", "wrong_details", "extra_job",
] as const
export type IssueKind = (typeof ISSUE_KINDS)[number]
/** Which problems make sense at each moment: on the way / before starting vs. on site with the visit running. */
export const ISSUE_KINDS_BEFORE: readonly IssueKind[] = ["running_late", "customer_unavailable", "customer_cancelled", "wrong_details", "emergency"]
export const ISSUE_KINDS_ONSITE: readonly IssueKind[] = [
  "parts_short", "more_time", "needs_helper", "customer_cancelled", "safety", "wrong_details", "extra_job", "emergency",
]
/** Same rules as technician_report_issue. */
export function issueNoteRequired(kind: IssueKind | ""): boolean {
  return kind === "parts_short" || kind === "more_time" || kind === "needs_helper" || kind === "customer_cancelled" || kind === "wrong_details" || kind === "extra_job"
}
export const ISSUE_MINUTES: Partial<Record<IssueKind, readonly number[]>> = { running_late: [10, 15, 20, 30, 45, 60], more_time: [15, 30, 45, 60] }
export const ISSUE_TAKES_PHOTO: readonly IssueKind[] = ["customer_unavailable", "wrong_details", "safety"]
/** Kinds after which the job is no longer his today (passed / he left). */
export const ISSUE_LEAVES_JOB: readonly IssueKind[] = ["customer_unavailable", "parts_short", "customer_cancelled", "safety", "emergency"]

const ISSUE_ERRORS: readonly [string, string][] = [
  ["call the customer twice", "technician.issue.errors.callFirst"],
  ["note is required", "technician.issue.errors.noteRequired"],
  ["visit in progress", "technician.issue.errors.noVisit"],
  ["already closed", "technician.issue.errors.closed"],
  ["not assigned to you", "technician.issue.errors.notYours"],
  ["photo is too large", "technician.issue.errors.photoTooLarge"],
]
export function issueErrorKey(message: string): string {
  return ISSUE_ERRORS.find(([m]) => message.includes(m))?.[1] ?? "common.actionFailed"
}

export async function reportIssue(input: { appointmentId: string | null; kind: IssueKind; note: string; photoUrl: string | null; minutes: number | null }) {
  const note = input.note.trim()
  if (issueNoteRequired(input.kind) && !note) throw new Error("technician.issue.errors.noteRequired")
  if (note.length > 1000) throw new Error("technician.issue.errors.noteTooLong")
  const minutesNeeded = ISSUE_MINUTES[input.kind]
  if (minutesNeeded && (input.minutes == null || !minutesNeeded.includes(input.minutes))) throw new Error("technician.issue.errors.minutesRequired")
  const reportId = crypto.randomUUID()
  const payload = { reportId, appointmentId: input.appointmentId, kind: input.kind, note: note || null, photoUrl: input.photoUrl, minutes: minutesNeeded ? input.minutes : null }
  await sendOrQueue(
    "issue.report",
    payload,
    () =>
      supabase.rpc("technician_report_issue", {
        p_report_id: reportId,
        p_appointment_id: payload.appointmentId,
        p_kind: payload.kind,
        p_note: payload.note,
        p_photo_url: payload.photoUrl,
        p_minutes: payload.minutes,
      }),
    issueErrorKey
  )
  return { reportId, leavesJob: ISSUE_LEAVES_JOB.includes(input.kind) }
}

export async function getOpenBreak(technicianId: string): Promise<OpenBreak | null> {
  const { data, error } = await supabase
    .from("technician_breaks")
    .select("id, kind, started_at, note")
    .eq("technician_id", technicianId)
    .is("ended_at", null)
    .gte("started_at", istDayStartIso(getIstNow().date))
    .maybeSingle()
  if (error) throw error
  return (data as OpenBreak | null) ?? null
}

export async function startBreak(input: { kind: BreakKind; note: string }): Promise<OpenBreak> {
  const note = input.note.trim()
  if (breakNoteRequired(input.kind) && !note) throw new Error("technician.break.errors.noteRequired")
  if (note.length > 500) throw new Error("technician.break.errors.noteTooLong")
  const brk: OpenBreak = { id: crypto.randomUUID(), kind: input.kind, started_at: new Date().toISOString(), note: note || null }
  await sendOrQueue("break.start", { breakId: brk.id, kind: brk.kind, note: brk.note, startedAt: brk.started_at }, () =>
    supabase.rpc("technician_start_break", { p_break_id: brk.id, p_kind: brk.kind, p_note: brk.note, p_started_at: brk.started_at })
  )
  return brk
}

export async function endBreak(breakId: string): Promise<void> {
  const endedAt = new Date().toISOString()
  await sendOrQueue("break.end", { breakId, endedAt }, () => supabase.rpc("technician_end_break", { p_break_id: breakId, p_ended_at: endedAt }))
}

/**
 * Requirement 7 — real Attendance check-out (a genuine `check_out_at`
 * timestamp, not a derived/estimated one). `check_out_at` doesn't exist on
 * the generated `AttendanceRow` type yet (`src/types/database.ts` is
 * integrator-owned / regenerated centrally — see services/service.ts's
 * `SettingsWithSla` for the established precedent of locally widening a
 * stale generated row type instead of editing that file directly); the
 * migration adding the column already exists
 * (20260716120000_attendance_checkout.sql). Same queued-patch pattern as
 * queueLunchToggle above and for the identical reason: an immediate refetch
 * right after this resolves would otherwise race the offline outbox's ~20s
 * sync and read back the stale, not-yet-checked-out server row.
 */
export type AttendanceRowWithCheckOut = AttendanceRow & { check_out_at: string | null; shift_end_prompt_pending: boolean }

export async function queueCheckOut(technicianId: string, date: string): Promise<AttendanceRowWithCheckOut | null> {
  const checkOutAt = new Date().toISOString()
  const cacheId = `${technicianId}:${date}`
  const cached = await db.attendanceCache.get(cacheId)
  let merged: AttendanceRowWithCheckOut | null = null
  if (cached) {
    merged = { ...(cached.data as AttendanceRow), check_out_at: checkOutAt, shift_end_prompt_pending: false }
    await db.attendanceCache.put({ ...cached, data: merged, updatedAt: Date.now() })
  }
  await enqueue("attendance.checkout", { technicianId, date, checkOutAt })
  return merged
}

/** Today's attendance row, read fresh (not the offline cache) — used by
 * ShiftEndPromptModal's on-load fallback to catch a prompt that landed
 * while the app was closed (the realtime subscription only catches it if
 * the app was open at the moment the notification was inserted). */
export async function getTodayAttendanceFresh(orgId: string, technicianId: string, date: string): Promise<AttendanceRowWithCheckOut | null> {
  const { data, error } = await supabase
    .from("attendance")
    .select("*")
    .eq("org_id", orgId)
    .eq("technician_id", technicianId)
    .eq("date", date)
    .maybeSingle()
  if (error) throw error
  return data as unknown as AttendanceRowWithCheckOut | null
}

/** technician_respond_shift_end_prompt (20260831140000) — a direct RPC, not
 * offline-queued: unlike checkout/invoice-create, this needs a live
 * server-side decision (real assignment logic, real admin notification), so
 * it can't be meaningfully deferred. Not yet in the generated database.ts
 * types (same reasoning as techniciansAdmin.ts's `rpc()` helper — a
 * minimally-scoped cast on just the call, not the whole client). */
export type ShiftEndPromptResponse =
  | { ok: false; reason_key: string }
  | { ok: true; decision: "continue"; assigned: { assigned: boolean; reason_key?: string } }
  | { ok: true; decision: "check_out"; job_was_waiting: boolean }

export async function respondToShiftEndPrompt(decision: "continue" | "check_out"): Promise<ShiftEndPromptResponse> {
  const { data, error } = await supabase.rpc("technician_respond_shift_end_prompt" as never, { p_decision: decision } as never)
  if (error) throw error
  return data as unknown as ShiftEndPromptResponse
}

// ── TECH-02 Spare receipt ────────────────────────────────────────────────

export type HandoverLine = SpareHandoverItemRow & { item: StockItemName | null }
export type HandoverWithLines = SpareHandoverRow & { spare_handover_items: HandoverLine[] }

/** Joins product / spare / gift names onto every line (item_id has no FK to embed). */
export async function withItemNames<T extends { spare_handover_items: SpareHandoverItemRow[] }>(
  handovers: T[]
): Promise<(Omit<T, "spare_handover_items"> & { spare_handover_items: HandoverLine[] })[]> {
  const names = await stockItemNames(handovers.flatMap((h) => h.spare_handover_items))
  return handovers.map((h) => ({
    ...h,
    spare_handover_items: h.spare_handover_items.map((i) => ({ ...i, item: names.get(stockItemKey(i)) ?? null })),
  }))
}

/** Every hand-over still waiting for this technician to accept, any date (was: today's only, which broke on two a day). */
export async function listPendingHandovers(technicianId: string): Promise<HandoverWithLines[]> {
  const { data, error } = await supabase
    .from("spare_handovers")
    .select("*, spare_handover_items(*)")
    .eq("technician_id", technicianId)
    .eq("status", "pending")
    .order("date")
    .order("created_at")
  if (error) throw error
  return withItemNames(data ?? [])
}

const ACCEPT_ERRORS: [string, string][] = [
  ["has not signed", "technician.spareHandover.blockOfficeNotSigned"],
  ["cancelled by the office", "technician.spareHandover.acceptCancelled"],
  ["cannot be more", "technician.spareHandover.blockQty"],
  ["signature is required", "technician.errors.signatureRequired"],
]

/** Online: straight to accept_spare_handover so a refusal shows at once. Offline: queued ("queued": nothing has moved
 * yet); the server ignores a repeat. */
export async function acceptHandover(input: { handoverId: string; techSignUrl: string; lines: { itemId: string; receivedQty: number }[] }) {
  return sendOrQueue(
    "spare_handover.accept",
    input,
    () =>
      supabase.rpc("accept_spare_handover", {
        p_handover_id: input.handoverId,
        p_tech_sign_url: input.techSignUrl,
        p_lines: input.lines.map((l) => ({ item_id: l.itemId, received_qty: l.receivedQty })),
      }),
    (message) => ACCEPT_ERRORS.find(([m]) => message.includes(m))?.[1] ?? "technician.spareHandover.acceptFailed"
  )
}

/** Hand-overs whose accept is waiting in the outbox (not stuck: a stuck one is shown in the stuck-jobs panel and can be
 * accepted again online, which gives the server's real answer). */
export async function queuedHandoverAcceptIds(): Promise<Set<string>> {
  const jobs = await db.outbox.where("kind").equals("spare_handover.accept").toArray()
  return new Set(
    jobs.flatMap((j) => {
      const id = (j.payload as { handoverId?: unknown } | null)?.handoverId
      return j.status !== "stuck" && typeof id === "string" ? [id] : []
    })
  )
}

export type MyStockItem = Tables<"technician_stock_levels"> & { item: StockItemName | null }

/** Online: fetch and keep the answer on the phone. Offline, or the fetch fails: the last kept answer (the server
 * re-checks everything). Same read-through cache as getMySpareBalances, under its own key. */
async function readThrough<T>(key: string, fetch: () => Promise<T>): Promise<T> {
  if (navigator.onLine) {
    try {
      const data = await fetch()
      await db.myStockCache.put({ technicianId: key, data, updatedAt: Date.now() })
      return data
    } catch (err) {
      const cached = await db.myStockCache.get(key)
      if (cached) return cached.data as T
      throw err
    }
  }
  const cached = await db.myStockCache.get(key)
  if (cached) return cached.data as T
  throw new Error("my_stock_unavailable_offline")
}

/** "My stock": the technician's own balance of every item type (RLS: technician_stock_levels_select_own); offline the
 * last known balances, so a return can still be queued. */
export async function getMyStock(technicianId: string): Promise<MyStockItem[]> {
  return readThrough(`${technicianId}:stock`, async () => {
    const { data, error } = await supabase
      .from("technician_stock_levels")
      .select("*")
      .eq("technician_id", technicianId)
      .gt("stock_qty", 0)
      .order("updated_at", { ascending: false })
    if (error) throw error
    const rows = data ?? []
    const names = await stockItemNames(rows)
    return rows.map((row) => ({ ...row, item: names.get(stockItemKey(row)) ?? null }))
  })
}

export type MyStockMovement = {
  moved_at: string
  item_type: Enums<"item_type">
  item_id: string
  item_name: string
  /** handed_over | used | returned | damaged */
  kind: "handed_over" | "used" | "returned" | "damaged"
  /** Change to his stock: + in, - out. */
  qty: number
  ref_id: string | null
}

/** Technician stock 1.4: his own stock movements for the last 30 days (my_stock_ledger; he cannot read
 * inventory_movements). Cached on the phone like My stock, so it still shows offline. */
export async function getMyStockLedger(technicianId: string): Promise<MyStockMovement[]> {
  return readThrough(`${technicianId}:ledger`, async () => {
    const { data, error } = await supabase.rpc("my_stock_ledger", {})
    if (error) throw error
    return (data ?? []) as MyStockMovement[]
  })
}

/** Job spare picker's "My stock" (technician stock 1.2): his spare balances with price / SKU / standard time, cached for
 * offline use like getSettings (last known balances; the server re-checks every bill), minus the spares of bills for
 * OTHER visits still waiting in the outbox. A bill mid-sync can be counted twice for a moment (never too generous). */
export async function getMySpareStock(technicianId: string, currentVisitId?: string | null): Promise<OwnStockSpare[]> {
  const rows = await getMySpareBalances(technicianId)
  const queued = await db.outbox
    .filter((j) => j.kind === "service_invoice.create" && (j.payload as { visitId?: unknown } | null)?.visitId !== (currentVisitId ?? undefined))
    .toArray()
  return subtractQueuedSpares(rows, queued.map((j) => j.payload as QueuedBillPayload))
}

async function getMySpareBalances(technicianId: string): Promise<OwnStockSpare[]> {
  if (navigator.onLine) {
    const { data, error } = await supabase
      .from("technician_stock_levels")
      .select("item_id,stock_qty")
      .eq("technician_id", technicianId)
      .eq("item_type", "spare")
      .gt("stock_qty", 0)
    const ids = (data ?? []).map((r) => r.item_id)
    const spares = !error && ids.length
      ? await supabase.from("spares").select("id,name,sku,price,standard_time_minutes").in("id", ids)
      : { data: [], error: null }
    if (!error && !spares.error) {
      const byId = new Map((spares.data ?? []).map((s) => [s.id, s]))
      const rows = (data ?? []).flatMap((r): OwnStockSpare[] => {
        const s = byId.get(r.item_id)
        return s ? [{ spareId: s.id, name: s.name, sku: s.sku, price: Number(s.price), standardTimeMinutes: s.standard_time_minutes, held: r.stock_qty }] : []
      })
      rows.sort((a, b) => a.name.localeCompare(b.name))
      await db.myStockCache.put({ technicianId, data: rows, updatedAt: Date.now() })
      return rows
    }
  }
  const cached = await db.myStockCache.get(technicianId)
  if (cached) return cached.data as OwnStockSpare[]
  throw new Error("my_stock_unavailable_offline")
}

// ── Technician stock 1.3: returns ───────────────────────────────────────────────────────────────────────────────────

/** One return line in request_spare_return's own shape (stored as-is in the outbox). */
export type ReturnRequestItem = {
  item_type: Enums<"item_type">
  item_id: string
  qty: number
  reason: "unused" | "damaged"
  note: string | null
  photo_url: string | null
}

const RETURN_REQUEST_ERRORS: [string, string][] = [
  ["cannot return", "technician.returnStock.block.overHeld"],
  ["needs a photo or a note", "technician.returnStock.block.damaged"],
  ["listed twice", "technician.returnStock.block.duplicate"],
  ["photo is too large", "technician.returnStock.photoTooLarge"],
  ["photo must be taken in the app", "technician.returnStock.photoInvalid"],
  ["signature is required", "technician.errors.signatureRequired"],
  ["signature must be drawn in the app", "technician.errors.signatureRequired"],
]

/** Online: straight to request_spare_return so a refusal shows at once. Offline: queued with a phone-made request id,
 * so a replay of a request that already landed is answered with the same return, never a second one. */
export async function requestReturn(input: { items: ReturnRequestItem[]; techSignUrl: string }) {
  const payload = { requestId: crypto.randomUUID(), items: input.items, techSignUrl: input.techSignUrl }
  return sendOrQueue(
    "spare_return.request",
    payload,
    () => supabase.rpc("request_spare_return", { p_request_id: payload.requestId, p_items: payload.items, p_tech_sign_url: payload.techSignUrl }),
    (message) => RETURN_REQUEST_ERRORS.find(([m]) => message.includes(m))?.[1] ?? "technician.returnStock.failed"
  )
}

export type MyReturn = Tables<"spare_returns"> & { spare_return_items: (Tables<"spare_return_items"> & { item: StockItemName | null })[] }

/** His own return requests and office entries, newest first (RLS: spare_returns_select_own). Every open request is
 * read (they hold his stock back), plus the 30 newest of any status. Damage photos are not downloaded (he took them).
 * Offline: the last known list, so "can return" still counts his open requests. */
export async function listMyReturns(technicianId: string): Promise<MyReturn[]> {
  return readThrough(`${technicianId}:returns`, async () => {
    const query = () =>
      supabase
        .from("spare_returns")
        .select("*, spare_return_items(id,org_id,return_id,spare_id,item_type,item_id,qty_returned,reason,note,qty_received,created_at)")
        .eq("technician_id", technicianId)
        .order("created_at", { ascending: false })
    const [open, recent] = await Promise.all([query().eq("status", "requested"), query().limit(30)])
    if (open.error) throw open.error
    if (recent.error) throw recent.error
    const byId = new Map([...(recent.data ?? []), ...(open.data ?? [])].map((r) => [r.id, r]))
    const rows = [...byId.values()].sort((a, b) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : 0))
    const names = await stockItemNames(rows.flatMap((r) => r.spare_return_items))
    return rows.map((r) => ({
      ...r,
      spare_return_items: r.spare_return_items.map((i) => ({ ...i, photo_url: null, item: names.get(stockItemKey(i)) ?? null })),
    }))
  })
}

/** Return requests in the outbox: those still waiting to send (so the form never offers the same stock twice
 * offline) and how many are stuck (refused or failed too often; shown so a request never vanishes quietly). */
export async function queuedReturnRequests(): Promise<{ queued: ReturnRequestItem[][]; stuck: number }> {
  const jobs = await db.outbox.where("kind").equals("spare_return.request").toArray()
  return {
    queued: jobs.flatMap((j) => (j.status !== "stuck" ? [((j.payload as { items?: ReturnRequestItem[] }).items ?? [])] : [])),
    stuck: jobs.filter((j) => j.status === "stuck").length,
  }
}

/** Per item ("type:id"): held minus open requests on the server minus requests waiting in the outbox (never below 0). */
export function returnableQty(stock: { item_type: string; item_id: string; stock_qty: number }[], returns: MyReturn[], queued: ReturnRequestItem[][]) {
  const free = new Map(stock.map((s) => [`${s.item_type}:${s.item_id}`, s.stock_qty]))
  const take = (key: string, qty: number) => free.has(key) && free.set(key, Math.max(0, free.get(key)! - qty))
  for (const r of returns) if (r.status === "requested") for (const i of r.spare_return_items) take(`${i.item_type}:${i.item_id}`, i.qty_returned)
  for (const items of queued) for (const i of items) take(`${i.item_type}:${i.item_id}`, i.qty)
  return free
}

/** Past hand-overs (any date, any status) — SpareHandoverHistoryPage's find-and-print list. */
export async function listMyHandovers(technicianId: string): Promise<HandoverWithLines[]> {
  const { data, error } = await supabase
    .from("spare_handovers")
    .select("*, spare_handover_items(*)")
    .eq("technician_id", technicianId)
    .order("date", { ascending: false })
    .limit(50)
  if (error) throw error
  return withItemNames(data ?? [])
}

// ── TECH-03 Home / Today's jobs ──────────────────────────────────────────

export type JobCard = AppointmentRow & {
  service_tickets: ServiceTicketRow & {
    customers: { id: string; name: string; mobile: string } | null
    addresses: { area: string | null; door_no: string | null; full_address: string | null; lat: number | null; lng: number | null; location_verified_at: string | null } | null
    products: { name: string } | null
    // Added for Build Order A4 (job-overrun red styling on the home list) —
    // the open visit's timer, alongside estimated_duration_minutes which
    // already rides in on `service_tickets`' own `*` below. GV.md 1.2 extends
    // this with the same allowed-time inputs getJobDetail uses, so the home
    // list's red state agrees with the job-detail page's.
    service_visits: {
      id: string
      timer_start: string | null
      timer_end: string | null
      service_spares_used: { qty: number; spares: { standard_time_minutes: number | null } | null }[]
      ratings: { google_review_clicked: boolean } | null
      leads: { id: string }[]
    }[]
  }
}

/** Every open (scheduled / in_progress) appointment of this technician, any date. Cached for offline use. */
async function listOpenJobs(technicianId: string): Promise<JobCard[]> {
  if (navigator.onLine) {
    const { data, error } = await supabase
      .from("appointments")
      .select(
        "*, service_tickets!inner(*, customers(id,name,mobile), addresses(area,door_no,full_address,lat,lng,location_verified_at), products(name), service_visits(id,timer_start,timer_end, service_spares_used(qty, spares(standard_time_minutes)), ratings(google_review_clicked), leads(id)))"
      )
      .eq("technician_id", technicianId)
      .in("status", ["scheduled", "in_progress"])
      .order("scheduled_at", { ascending: true, nullsFirst: true })
    if (!error && data) {
      const rows = data as unknown as JobCard[]
      // F5: replace the cache, so a job completed/reassigned since the last fetch doesn't come back offline
      await db.transaction("rw", db.jobsCache, async () => {
        await db.jobsCache.clear()
        await db.jobsCache.bulkPut(rows.map((r) => ({ id: r.id, ticketId: r.ticket_id, data: r, updatedAt: Date.now() })))
      })
      return rows
    }
  }
  const cached = await db.jobsCache.toArray()
  return cached.map((c) => c.data as JobCard)
}

/** F5: a job belongs on "Today" when it is dated today or earlier (overdue / carried over) or has no time ("always"). */
export function isDueByToday(job: { scheduled_at: string | null }, endOfTodayMs: number): boolean {
  return job.scheduled_at == null || Date.parse(job.scheduled_at) <= endOfTodayMs
}

/** Today's work for the home list, counts and the Map route — never a visit dated days/months ahead. */
export async function listTodaysJobs(technicianId: string): Promise<JobCard[]> {
  const endOfToday = Date.parse(istDayEndIso(getIstNow().date))
  return (await listOpenJobs(technicianId)).filter((j) => isDueByToday(j, endOfToday))
}

/** Jobs already assigned for later days (read-only "Upcoming" list on home). */
export async function listUpcomingJobs(technicianId: string): Promise<JobCard[]> {
  const endOfToday = Date.parse(istDayEndIso(getIstNow().date))
  return (await listOpenJobs(technicianId)).filter((j) => !isDueByToday(j, endOfToday))
}

/**
 * Bug 2/3 (technician home overdue highlighting) — thin re-export of the
 * shared isTicketOverdue predicate (src/lib/ticketOverdue.ts, also used by
 * the admin list/kanban), kept under this name so existing call sites here
 * don't need to change.
 */
export const isOverdueJob = isTicketOverdue

export type TodaysJobCounts = {
  total: number
  pending: number
  completed: number
  cancelled: number
  overdue: number
}

/**
 * Requirement 6 — Today's Jobs / Pending / Completed / Cancelled / Overdue
 * counts row on TechnicianHomePage. `listTodaysJobs` only ever returns
 * appointments still in status scheduled/in_progress dated today or earlier
 * (F5: future-dated ones are "Upcoming", not today's), so total/pending/overdue are
 * derived from that same result: pending = every open job (scheduled or
 * in_progress both count as "not yet completed today"), overdue = the subset
 * whose ticket already breached SLA. completed/cancelled appointments don't
 * appear in that query at all once they leave scheduled/in_progress, so they
 * need their own date-windowed queries — same `count: "exact", head: true` +
 * a today [00:00, 23:59:59.999] window pattern getDaySheetSummary uses in
 * services/workspace.ts, using `updated_at` as the completion/cancellation
 * timestamp proxy (appointments has no dedicated "closed_at" column).
 */
export async function getTodaysJobCounts(orgId: string, technicianId: string): Promise<TodaysJobCounts> {
  const date = getIstNow().date
  const dayStartIso = istDayStartIso(date)
  const dayEndIso = istDayEndIso(date)
  const now = Date.now()

  const [openJobs, completedRes, cancelledRes] = await Promise.all([
    listTodaysJobs(technicianId),
    supabase
      .from("appointments")
      .select("id", { count: "exact", head: true })
      .eq("org_id", orgId)
      .eq("technician_id", technicianId)
      .eq("status", "completed")
      .gte("updated_at", dayStartIso)
      .lte("updated_at", dayEndIso),
    supabase
      .from("appointments")
      .select("id", { count: "exact", head: true })
      .eq("org_id", orgId)
      .eq("technician_id", technicianId)
      .eq("status", "cancelled")
      .gte("updated_at", dayStartIso)
      .lte("updated_at", dayEndIso),
  ])
  if (completedRes.error) throw completedRes.error
  if (cancelledRes.error) throw cancelledRes.error

  const pending = openJobs.length
  const overdue = openJobs.filter((job) => job.service_tickets && isOverdueJob(job.service_tickets, now)).length
  const completed = completedRes.count ?? 0
  const cancelled = cancelledRes.count ?? 0

  return { total: pending + completed + cancelled, pending, completed, cancelled, overdue }
}

// ── TECH-06 Job detail / history ─────────────────────────────────────────

export type JobDetail = ServiceTicketRow & {
  /** Technician stock 1.2: installation units still allowed on this ticket (installation_units_left RPC), fetched and
   * cached with the job for offline use; null / absent = no cap known (the server still enforces it). */
  installation_units_left?: number | null
  customers: {
    id: string
    name: string
    mobile: string
    // Water and household profile (20261108100000_customer_water_profile.sql) — read-only
    // here (technicians have no write access). null both when genuinely unset and when the
    // migration hasn't been applied yet (deploy-order safety, see getJobDetail below).
    water_source: Enums<"water_source_type"> | null
    water_source_other: string | null
    water_tds_ppm: number | null
    water_ph: number | null
    water_hardness_ppm?: number | null
    household_problems?: string[]
    customer_members: {
      id: string
      name: string
      mobile: string
      is_primary: boolean
      // Technician KPI review attribution (2026-09-22) — lets HistoryDetailPage
      // show a member's existing review claim (if any) before logging a new one.
      google_review_stars: number | null
      google_review_photo_url: string | null
    }[]
  } | null
  addresses: Tables<"addresses"> | null
  products: { name: string; warranty_months: number; category: Enums<"brand_category"> } | null
  brands: { name: string } | null
  models: { name: string } | null
  appointments: {
    id: string
    scheduled_at: string | null
    mode: Enums<"appointment_mode">
    status: Enums<"appointment_status">
    next_day_priority: boolean
    technician_id: string | null
    // Task 5 (2026-07-30/31) — admin-logged, phone-confirmed availability
    // (exception path on top of unchanged auto-assignment); most recent
    // entry is what the technician needs to see. See
    // 20260731090000_admin_confirmed_availability.sql.
    appointment_availability_calls: {
      id: string
      reason: string
      confirmed_date: string
      confirmed_from: string
      confirmed_to: string
      note: string | null
      created_at: string
    }[]
  }[]
  service_visits: {
    id: string
    timer_start: string | null
    timer_end: string | null
    /** F7 "Need more time" minutes added to the allowed time */
    extra_minutes: number
    service_charge: number
    before_image_url: string | null
    after_image_url: string | null
    // Technician module audit, Phase F (2026-07-31) — arrival_selfie_url
    // (required before MapPage's "I've Arrived" fires) and
    // evidence_photo_urls (multi-photo capture on the After Photo step) both
    // post-date the last database.ts regen, widened locally same as every
    // other post-regen column in this file.
    arrival_selfie_url: string | null
    evidence_photo_urls: string[] | null
    // GV.md 1.2: the allowed-time calculation's inputs — the job's actual
    // items (base estimate, see src/lib/job-allowance.ts), whether this
    // visit's rating collected a Google review click, and whether an
    // enquiry was logged during this visit. `ratings` is 1:1 (ratings.
    // visit_id is unique — see techniciansAdmin.ts's identical comment), so
    // a single nested object/null, not an array.
    service_spares_used: { qty: number; spares: { standard_time_minutes: number | null } | null }[]
    ratings: { google_review_clicked: boolean } | null
    leads: { id: string }[]
  }[]
}

const JOB_DETAIL_CUSTOMER_COLUMNS_BASE = "id,name,mobile,customer_members(id,name,mobile,is_primary,google_review_stars,google_review_photo_url)"
const JOB_DETAIL_CUSTOMER_COLUMNS_WITH_WATER = "id,name,mobile,water_source,water_source_other,water_tds_ppm,water_ph,water_hardness_ppm,household_problems,water_recommended_solution,customer_members(id,name,mobile,is_primary,google_review_stars,google_review_photo_url)"
const JOB_DETAIL_REST =
  "addresses(*), products(name, warranty_months, category), brands(name), models(name), appointments(id, scheduled_at, mode, status, technician_id, next_day_priority, appointment_availability_calls(id, reason, confirmed_date, confirmed_from, confirmed_to, note, created_at)), service_visits(id, timer_start, timer_end, extra_minutes, service_charge, before_image_url, after_image_url, arrival_selfie_url, evidence_photo_urls, service_spares_used(qty, spares(standard_time_minutes)), ratings(google_review_clicked), leads(id))"

/** sale-delivery: a delivery job hides its route/arrival button until the products are accepted (delivery hand-over,
 * step F; accepted offline = queued accept counts) unless a visit already started. */
export function deliveryPickUpPending(
  ticket: { includes_delivery?: boolean | null; delivery_picked_up_at?: string | null },
  hasOpenVisit: boolean,
  acceptQueued = false
): boolean {
  return !!ticket.includes_delivery && !ticket.delivery_picked_up_at && !hasOpenVisit && !acceptQueued
}

// ── Delivery hand-over (step F, 20270315100000) ──────────────────────────
export type MyDeliveryHandover = Tables<"delivery_handovers"> & {
  delivery_handover_units: (Tables<"delivery_handover_units"> & { products: { name: string } | null })[]
}

/** The office's open hand-over for this job (pending or accepted), cached on the phone for offline accept. */
export async function getMyDeliveryHandover(ticketId: string): Promise<MyDeliveryHandover | null> {
  return readThrough(`delivery_handover:${ticketId}`, async () => {
    const { data, error } = await supabase
      .from("delivery_handovers")
      .select("*, delivery_handover_units(*, products(name))")
      .eq("ticket_id", ticketId)
      .in("status", ["pending", "accepted"])
      .maybeSingle()
    if (error) throw error
    return (data as unknown as MyDeliveryHandover | null) ?? null
  })
}

const DELIVERY_ACCEPT_ERRORS: [string, string][] = [
  ["cancelled by the office", "technician.delivery.acceptCancelled"],
  ["no longer assigned", "technician.delivery.acceptNotYours"],
  ["you hold only", "technician.delivery.acceptNotHeld"],
  ["signature", "technician.errors.signatureRequired"],
]

/** Online: straight to accept_delivery_handover so a refusal shows at once. Offline: queued; the server ignores a repeat. */
export async function acceptDeliveryHandover(input: { handoverId: string; ticketId: string; techSignUrl: string }) {
  return sendOrQueue(
    "delivery_handover.accept",
    input,
    () => supabase.rpc("accept_delivery_handover", { p_handover_id: input.handoverId, p_tech_sign_url: input.techSignUrl }),
    (message) => DELIVERY_ACCEPT_ERRORS.find(([m]) => message.includes(m))?.[1] ?? "technician.delivery.acceptFailed"
  )
}

/** Tickets whose delivery accept is waiting in the outbox (a stuck one is not counted: he can accept again online). */
export async function queuedDeliveryAcceptTicketIds(): Promise<Set<string>> {
  const jobs = await db.outbox.where("kind").equals("delivery_handover.accept").toArray()
  return new Set(
    jobs.flatMap((j) => {
      const id = (j.payload as { ticketId?: unknown } | null)?.ticketId
      return j.status !== "stuck" && typeof id === "string" ? [id] : []
    })
  )
}

export async function getJobDetail(ticketId: string): Promise<JobDetail> {
  if (navigator.onLine) {
    let { data, error } = await supabase
      .from("service_tickets")
      .select(`*, customers(${JOB_DETAIL_CUSTOMER_COLUMNS_WITH_WATER}), ${JOB_DETAIL_REST}`)
      .eq("id", ticketId)
      // Moved-out members are not family any more (same rule as the admin getCustomer).
      .is("customers.customer_members.moved_out_at", null)
      .single()
    if (error && isUndefinedColumnError(error)) {
      // Deploy-order safety (§6): the water-profile columns migration hasn't landed on the
      // customers table yet — fall back so the job-detail page still loads.
      ;({ data, error } = await supabase
        .from("service_tickets")
        .select(`*, customers(${JOB_DETAIL_CUSTOMER_COLUMNS_BASE}), ${JOB_DETAIL_REST}`)
        .eq("id", ticketId)
        .is("customers.customer_members.moved_out_at", null)
        .single())
    }
    if (!error && data) {
      const row = data as unknown as JobDetail
      if (row.type === "installation" && row.product_id) {
        // Not fatal: before 20270311100000 is live (or on a blip) the picker simply shows no cap.
        const left = await supabase.rpc("installation_units_left", { p_ticket_id: ticketId })
        row.installation_units_left = left.error ? null : left.data
      }
      await db.jobDetailCache.put({ ticketId, data: row, updatedAt: Date.now() })
      return row
    }
  }
  const cached = await db.jobDetailCache.get(ticketId)
  if (cached) return cached.data as JobDetail
  throw new Error("job_detail_unavailable_offline")
}

export type CustomerHistoryEntry = {
  id: string
  name_of_complaint: string | null
  nature_of_complaint: string | null
  type: Enums<"ticket_type"> | null
  status: Enums<"ticket_status">
  created_at: string
  service_visits: {
    id: string
    timer_start: string | null
    timer_end: string | null
    service_charge: number
    // Meeting spec D6: the previous technician's on-site notes — already
    // captured on every visit (see VisitDraftData.visitNotes -> endVisit),
    // just never selected/shown here before.
    notes: string | null
    // Build Order A3: optional voice note recorded on-site, alongside the
    // text note — same data-URL convention as before/after images and
    // signatures (see 20260724110000_service_visit_voice_notes.sql).
    voice_note_url: string | null
    service_spares_used: { id: string; qty: number; spares: { name: string } | null }[]
  }[]
}

/**
 * Previous service history for a customer (TECH-06 "previous history timeline"), most recent first.
 * Meeting spec D6: owner wants at least the last 2 services shown, with parts changed and the
 * previous technician's notes — not just dates — so a technician opening a job sees the full
 * picture, including visits a *different* technician handled (see the
 * `service_tickets_select_customer_history_technician` RLS policy this depends on).
 *
 * Build Order A3 fix: this was scoped to `customer_id` only, so a customer with more than one
 * product serviced would have every product's notes/parts interleaved regardless of which
 * product the *current* job is for — noisy, and actively misleading (a note about a different
 * appliance surfacing on this one). `productId` (the current ticket's `product_id`) narrows the
 * read to that same product's history when known; tickets with no product_id keep the previous
 * customer-wide behavior since there's nothing to scope to. No RLS change needed — see
 * 20260724110000_service_visit_voice_notes.sql's header for why: the existing
 * `is_technician_customer` policies already gate access at the customer level, and this filters
 * narrower within that same already-permitted row set.
 */
export async function getCustomerHistory(
  customerId: string,
  productId?: string | null,
  excludeTicketId?: string
): Promise<CustomerHistoryEntry[]> {
  let query = supabase
    .from("service_tickets")
    .select(
      "id, name_of_complaint, nature_of_complaint, type, status, created_at, service_visits(id, timer_start, timer_end, service_charge, notes, voice_note_url, service_spares_used(id, qty, spares(name)))"
    )
    .eq("customer_id", customerId)
    .neq("id", excludeTicketId ?? "")
  if (productId) query = query.eq("product_id", productId)
  const { data, error } = await query.order("created_at", { ascending: false }).limit(2)
  if (error) throw error
  return (data ?? []) as unknown as CustomerHistoryEntry[]
}

/** TECH-06 costing rule: Paid -> qty & cost from master; Warranty/AMC -> cost 0 but qty still captured. */
export function isChargeableTicketType(type: Enums<"ticket_type"> | null) {
  return type === "paid" || type === "installation"
}

// ── TECH-04 Map / location tracking ──────────────────────────────────────

export async function queueLocationPing(orgId: string, technicianId: string, lat: number, lng: number) {
  await enqueue("location.ping", {
    org_id: orgId,
    technician_id: technicianId,
    lat,
    lng,
    recorded_at: new Date().toISOString(),
  })
}

// Group C (technician arrival geofence) — called only from MapPage's
// handleArrived() success path, i.e. only once the technician is already
// proven inside the job-visit radius. Not a workaround for being out of
// range: that case can never reach this call at all, since handleArrived's
// own guard (insideArrivalGeofence) blocks it first.
// accuracyM (metres) lets the server refuse to lock the address on a poor fix (> 75m) — see
// 20261214100000_arrival_location_lock.sql. Optional: items queued before this change omit it.
export async function queueArrivalAddressConfirm(orgId: string, ticketId: string, lat: number, lng: number, accuracyM?: number) {
  await enqueue("location.arrival_address_confirm", { orgId, ticketId, lat, lng, accuracyM: accuracyM ?? null })
}

/** Pin auto-correct: the technician is at the customer but the pin is wrong or missing. Server re-checks everything. */
export async function queuePinCorrection(orgId: string, ticketId: string, lat: number, lng: number, accuracyM: number) {
  await enqueue("location.pin_correction", { orgId, ticketId, lat, lng, accuracyM })
}

/**
 * Best-effort visibility log, not a gate — a `technician_arrival_blocks` row
 * per "stuck outside the job radius for a while" episode, so admin can spot
 * a technician or address that's a repeat offender. No approval/notification
 * flow attached (see 20260915170000_technician_arrival_geofence_and_blocks.sql's
 * header comment for why that idea was dropped).
 */
export async function queueArrivalBlock(
  orgId: string,
  technicianId: string,
  ticketId: string,
  lat: number,
  lng: number,
  distanceM: number,
  radiusM: number
) {
  await enqueue("location.arrival_block", {
    org_id: orgId,
    technician_id: technicianId,
    ticket_id: ticketId,
    lat,
    lng,
    distance_m: distanceM,
    radius_m: radiusM,
  })
}

/**
 * Continuous live-tracking stream (v2.2 §6.6) — a direct, best-effort write,
 * unlike queueLocationPing's offline-queued "arrived" event. A stale
 * position replayed minutes later from the outbox is worse than useless for
 * a "where is the technician right now" admin map, so a ping dropped while
 * offline is simply skipped rather than queued for later delivery.
 *
 * heading/speed/accuracy (Premium Live Tracking) are the device's own
 * GeolocationCoordinates values, straight from watchPosition — all
 * optional/nullable since browsers frequently don't report them (e.g. no
 * heading while stationary). The customer tracking map prefers this real
 * device heading over the bearing it would otherwise compute from
 * consecutive lat/lng points, falling back to that computation when null.
 */
export async function pingLiveLocation(
  orgId: string,
  technicianId: string,
  lat: number,
  lng: number,
  extra?: { heading?: number | null; speed?: number | null; accuracy?: number | null }
) {
  const { error } = await supabase.from("technician_locations").insert({
    org_id: orgId,
    technician_id: technicianId,
    lat,
    lng,
    heading: extra?.heading ?? null,
    speed: extra?.speed ?? null,
    accuracy: extra?.accuracy ?? null,
  })
  // Best-effort (see doc comment above) — logged, not swallowed, so a real
  // RLS/network failure is diagnosable instead of just silently never
  // appearing on the admin map with no trace of why.
  if (error) console.error("Failed to send live location ping:", error)
}

// ── A5: route trail colour classification (own journey view) ─────────────
// Feeds src/lib/routeColor.ts's classifyRouteTrail/buildDayLegs, reused
// as-is by both this technician-side "customer journey" view and the admin
// "Track today's movement" map (techniciansAdmin.ts's mirror of these two
// queries) — see routeColor.ts's file header.

/** Today's technician_locations trail, ordered ascending — the raw input to
 * classifyRouteTrail. Local-midnight-to-now bound, matching the date-range
 * convention already used elsewhere in this file (getTodaysJobCounts). */
export async function getTodaysTechnicianTrail(technicianId: string): Promise<RouteTrailPoint[]> {
  const dayStart = new Date()
  dayStart.setHours(0, 0, 0, 0)
  const { data, error } = await supabase
    .from("technician_locations")
    .select("lat, lng, recorded_at")
    .eq("technician_id", technicianId)
    .gte("recorded_at", dayStart.toISOString())
    .order("recorded_at", { ascending: true })
  if (error) throw error
  return (data ?? []).map((r) => ({ lat: r.lat, lng: r.lng, recordedAt: r.recorded_at }))
}

/** Today's service_visits timing (timer_start/timer_end) for this
 * technician — the DayVisitInput half of routeColor.ts's mergeDayLegs; the
 * DayJobInput half comes straight from useTodaysJobs (JobCard[]), already
 * fetched by every screen that needs it. */
export async function listTodaysVisitTimings(technicianId: string): Promise<DayVisitInput[]> {
  const dayStart = new Date()
  dayStart.setHours(0, 0, 0, 0)
  const { data, error } = await supabase
    .from("service_visits")
    .select("ticket_id, timer_start, timer_end")
    .eq("technician_id", technicianId)
    .gte("created_at", dayStart.toISOString())
  if (error) throw error
  return (data ?? []).map((v) => ({ ticketId: v.ticket_id, timerStart: v.timer_start, timerEnd: v.timer_end }))
}

// ── Build Order STEP 5 / Assignment spec Phase 4 — route ordering ────────

/**
 * Loosest shape computeRouteOrder/selectNextJob actually need — same
 * "don't force a wider import just for typing" reasoning as isOverdueJob
 * above. Both are generic over `T extends RoutableJob`, so a real caller
 * passing JobCard[] gets JobCard[]/JobCard back, not this narrowed type.
 */
export type RoutableJob = {
  available_from: string | null
  available_to: string | null
  service_tickets: {
    estimated_duration_minutes: number | null
    addresses: { lat: number | null; lng: number | null } | null
  }
}

/**
 * `available_from`/`available_to` on `appointments` are plain nullable
 * `time` columns (only meaningful when `mode = 'datetime'`; `mode =
 * 'always'` keeps both null — see
 * 20260721091000_appointment_availability_window.sql). Permissive-when-
 * unknown: NULL on EITHER bound reads as "no constraint / always open", not
 * a half-open window — same precedent as the zone/skill/capacity hard
 * filters documented in
 * 20260721100000_technician_assignment_phase2_hard_filter.sql's header
 * comment. `atMinutes` is minutes-since-midnight of the projected arrival.
 */
function isWindowOpenAt(job: RoutableJob, atMinutes: number): boolean {
  if (job.available_from == null || job.available_to == null) return true
  const from = timeStringToMinutes(job.available_from)
  const to = timeStringToMinutes(job.available_to)
  if (from == null || to == null) return true
  return atMinutes >= from && atMinutes <= to
}

function timeStringToMinutes(value: string): number | null {
  const m = /^(\d{1,2}):(\d{2})/.exec(value)
  if (!m) return null
  return Number(m[1]) * 60 + Number(m[2])
}

/**
 * Build Order STEP 5 / Assignment spec Phase 4 (verification gate 4) —
 * orders a technician's remaining jobs into a route starting from their
 * current position: nearest-first by straight-line distance (the same
 * Haversine metric MapPage already shows on its live distance/ETA card — no
 * need for a second distance model just to pick an order), but a job whose
 * customer-availability window isn't open yet at the projected arrival is
 * skipped for the next-closest job whose window IS open, and reconsidered
 * again from the next stop onward — producing an A -> C -> back-to-B route
 * instead of a strict nearest-only greedy order.
 *
 * Each step advances the simulated clock by travel time plus
 * `estimated_duration_minutes` (0 when null — same legacy-null-contributes-0
 * convention the Phase 2 capacity filter uses) before evaluating the next
 * stop, so a deferred job's projected arrival accounts for time actually
 * spent at the stops visited ahead of it, not just travel time from "now" —
 * the spec's own stated reason Phase 4 needs Phase 1.3's duration data.
 * Jobs missing geocoded coordinates can't have a distance computed; they
 * sort last but stay eligible (never silently dropped from the route). If
 * NO remaining job's window is open yet (e.g. only one job left and it isn't
 * due for hours), falls back to nearest overall rather than stalling the
 * route with nothing selected — the window is a preference for ordering,
 * not a hard eligibility gate (unlike zone/skill/capacity at assignment
 * time).
 *
 * Deliberately myopic/recomputed rather than a persisted plan: callers
 * (MapPage) re-run this from the technician's live GPS position and the
 * current clock on every render, so "return to B once C is done" falls out
 * naturally from the technician's actual movement instead of a stale
 * upfront route.
 */
export function computeRouteOrder<T extends RoutableJob>(jobs: T[], startPosition: GeoPoint, startTime: Date, perKmMinutes: number): T[] {
  const remaining = jobs.slice()
  const ordered: T[] = []
  let position = startPosition
  let clockMinutes = startTime.getHours() * 60 + startTime.getMinutes()

  while (remaining.length > 0) {
    const candidates = remaining.map((job, index) => {
      const addr = job.service_tickets.addresses
      const dest = addr?.lat != null && addr?.lng != null ? { lat: addr.lat, lng: addr.lng } : null
      const km = dest ? distanceKm(position, dest) : null
      const arrivalMinutes = clockMinutes + (km != null ? expectedMinutes(km, perKmMinutes) : 0)
      return { index, job, km, dest, arrivalMinutes }
    })

    // Nearest first; jobs without resolvable coordinates sort last but stay eligible.
    candidates.sort((a, b) => {
      if (a.km == null && b.km == null) return 0
      if (a.km == null) return 1
      if (b.km == null) return -1
      return a.km - b.km
    })

    const pick = candidates.find((c) => isWindowOpenAt(c.job, c.arrivalMinutes)) ?? candidates[0]

    ordered.push(pick.job)
    remaining.splice(pick.index, 1)
    if (pick.dest) position = pick.dest
    clockMinutes = pick.arrivalMinutes + (pick.job.service_tickets.estimated_duration_minutes ?? 0)
  }

  return ordered
}

/** The route's first stop — what MapPage sends the technician to when no specific job is chosen. */
export function selectNextJob<T extends RoutableJob>(jobs: T[], position: GeoPoint, now: Date, perKmMinutes: number): T | null {
  return computeRouteOrder(jobs, position, now, perKmMinutes)[0] ?? null
}

// ── TECH-05 Customer search & call ────────────────────────────────────────

export async function searchAddressesForTechnician(orgId: string, term: string) {
  const q = term.trim().replace(/[%,]/g, "")
  if (!q) return []
  // Pulls each customer's most recent open/assigned/in-progress ticket so the
  // result card can show "only the Service/Product relevant to this job"
  // (TECH-05 BuildSpec) without a new RPC — same table, wider select.
  const { data, error } = await supabase
    .from("addresses")
    .select(
      "id, door_no, full_address, area, pincode, lat, lng, customers(id, name, mobile, service_tickets(id, name_of_complaint, type, status, products(name), created_at))"
    )
    .eq("org_id", orgId)
    .or(`area.ilike.%${q}%,door_no.ilike.%${q}%,pincode.ilike.%${q}%,full_address.ilike.%${q}%`)
    .limit(10)
  if (error) throw error
  return data ?? []
}

// ── TECH-07 On-site stepper ───────────────────────────────────────────────

/**
 * A visit can now be started from two places — MapPage's arrival detection
 * (auto or the "I've arrived" fallback tap) and OnSiteVisitPage's own mount
 * effect, reached directly from JobDetailPage's "Start visit" without going
 * through Map at all. Both must check for an already-open visit first (timer
 * started, not yet ended) so arriving-then-continuing doesn't create a
 * second, orphaned service_visits row with none of the on-site work attached
 * to it.
 */
export function findOpenVisit<T extends { timer_start: string | null; timer_end: string | null }>(visits: T[]): T | null {
  return visits.find((v) => v.timer_start && !v.timer_end) ?? null
}

/**
 * GV.md 1.2: the "allowed time" shown to the technician / compared against
 * for the overrun red state — see src/lib/job-allowance.ts for the formula
 * and the design notes on why review/enquiry are conditional. Shared here so
 * JobDetailPage and TechnicianHomePage (the two technician-side call sites)
 * compute it identically from the same JobDetail/JobCard visit shape instead
 * of re-deriving it per screen.
 */
export function computeTicketAllowedDuration(
  ticket: { estimated_duration_minutes: number | null },
  visit: {
    service_spares_used: { qty: number; spares: { standard_time_minutes: number | null } | null }[]
    // 1:1 (ratings.visit_id unique) — a single nested object/null, not an array.
    ratings: { google_review_clicked: boolean } | null
    leads: { id: string }[]
  } | null | undefined,
  settings: { review_time_allowance_minutes: number; enquiry_time_allowance_minutes: number } | null | undefined
): number | null {
  const itemsStandardMinutesSum = sumItemStandardMinutes(
    (visit?.service_spares_used ?? []).map((s) => ({ qty: s.qty, standardTimeMinutes: s.spares?.standard_time_minutes }))
  )
  return computeAllowedDurationMinutes({
    itemsStandardMinutesSum,
    ticketEstimatedDurationMinutes: ticket.estimated_duration_minutes,
    reviewAllowanceMinutes: settings?.review_time_allowance_minutes ?? 0,
    enquiryAllowanceMinutes: settings?.enquiry_time_allowance_minutes ?? 0,
    reviewCollected: visit?.ratings?.google_review_clicked ?? false,
    enquiryLoggedThisVisit: (visit?.leads?.length ?? 0) > 0,
  })
}

/**
 * `completed`/`cancelled` are terminal — once a ticket reaches either, no
 * screen should let a technician start a *new* service_visits row for it.
 * Callers (MapPage, JobDetailPage, OnSiteVisitPage) all gate on this before
 * offering "Navigate"/"Start visit"/arrival auto-start, since findOpenVisit
 * alone only stops a duplicate of the *current* visit, not re-opening a job
 * that already finished (e.g. via a stale ?ticketId= URL or browser back).
 */
export function isTicketClosed(status: Enums<"ticket_status"> | null | undefined) {
  return isClosedTicketStatus(status)
}

export async function queueStartVisit(visit: {
  id: string
  orgId: string
  ticketId: string
  technicianId: string
  timerStart: string
  // Task 6 — captured on MapPage right before arrival is confirmed, so it
  // rides along in the same insert as everything else this row is created
  // with, rather than a second queued patch job.
  arrivalSelfieUrl?: string
}) {
  const row = {
    id: visit.id,
    org_id: visit.orgId,
    ticket_id: visit.ticketId,
    technician_id: visit.technicianId,
    timer_start: visit.timerStart,
    ...(visit.arrivalSelfieUrl ? { arrival_selfie_url: visit.arrivalSelfieUrl } : {}),
  }
  await db.draftVisits.put({ clientId: visit.id, ticketId: visit.ticketId, serverId: visit.id, data: row, updatedAt: Date.now() })
  await enqueue("service_visit.start", row)
  // Arrival also triggers the productivity timer; appointment flips to
  // in_progress — scoped to appointments still scheduled/in_progress so this
  // can never silently resurrect an appointment already flipped to
  // completed/cancelled by create_service_invoice, as a last line of defense
  // if a UI guard elsewhere has a gap.
  if (navigator.onLine) {
    await supabase
      .from("appointments")
      .update({ status: "in_progress" })
      .eq("ticket_id", visit.ticketId)
      .eq("technician_id", visit.technicianId)
      .in("status", ["scheduled", "in_progress"])
  }
}

// ── F2 "Can't finish today" ───────────────────────────────────────────────
/** Reasons a technician may pick (safety/emergency/needs_helper come with F7's problem menu; end_of_day is system-only). */
/** The ticket's open appointment (a ticket keeps old completed/cancelled ones in the list). */
export function openAppointmentOf<T extends { status: Enums<"appointment_status"> }>(appointments: T[] | null | undefined): T | null {
  return appointments?.find((a) => a.status === "scheduled" || a.status === "in_progress") ?? null
}

export const PASS_REASONS = ["parts_short", "more_work", "customer_unavailable", "customer_asked_later", "other"] as const
export type PassReason = (typeof PASS_REASONS)[number]
/** Same rule as the server: a note is required for these. */
export function passNoteRequired(reason: PassReason | ""): boolean {
  return reason === "parts_short" || reason === "other"
}

/**
 * Queues technician_pass_job through the outbox (works offline; the client-made passId makes a replay idempotent),
 * then tidies local state so the job doesn't linger: the visit draft is dropped (nothing was billed, no stock moved)
 * and the job leaves the offline Today cache until the next online fetch shows it on its new date.
 */
export async function queuePassJob(input: { appointmentId: string; ticketId: string; reason: PassReason; note: string }) {
  const note = input.note.trim()
  if (passNoteRequired(input.reason) && !note) throw new Error("technician.pass.noteRequired")
  if (note.length > 1000) throw new Error("technician.pass.noteTooLong")
  await enqueue("appointment.pass", { passId: crypto.randomUUID(), appointmentId: input.appointmentId, reason: input.reason, note: note || null })
  await db.visitFormDrafts.delete(input.ticketId)
  await db.jobsCache.delete(input.appointmentId)
  if (navigator.onLine) await flushOutbox()
}

export async function queueVisitImage(visitId: string, kind: "before" | "after", url: string) {
  await enqueue("service_visit.image", { visitId, column: kind === "before" ? "before_image_url" : "after_image_url", url })
}

// Task 6 — extra evidence photos (damaged/replaced/installed parts) beyond
// the single before/after image. Full-array replace on every add/remove
// through the same generic `service_visit.arrive` patch job cacheVisitSignature
// already uses — safe because only one technician ever writes to a given
// visit, so queued patches applying in enqueue order never race each other.
export async function queueVisitEvidencePhotos(visitId: string, urls: string[]) {
  await enqueue("service_visit.arrive", { visitId, patch: { evidence_photo_urls: urls } })
}

// Technician KPI section (2026-09-22) — logs a Google review claim against a
// specific closed visit (HistoryDetailPage). Member/ticket/technician are all
// known from context, so attribution is automatic; the server-side RPC
// (log_technician_google_review) re-validates that the visit belongs to the
// calling technician and rejects a missing photo.
export async function queueGoogleReviewLog(input: { orgId: string; visitId: string; memberId: string; stars: number; photoUrl: string }) {
  await enqueue("customer_member.google_review", {
    orgId: input.orgId,
    visitId: input.visitId,
    memberId: input.memberId,
    stars: input.stars,
    photoUrl: input.photoUrl,
  })
}

// ── OTP completion confirmation (GV.md §2) ──────────────────────────────
// Unlike every other on-site write, these two are NOT queued through the
// offline outbox (see 20260725110000_otp_completion_confirmation.sql's
// design decision #6): "never trust a client-supplied code" means the
// right/wrong answer must come from a live round-trip, not a fire-and-
// forget queued write that resolves minutes later with no way to tell the
// technician "wrong code, try again" in the moment. Same "not queued
// offline" precedent as logCall() above. verifyVisitOtp is what actually
// closes the visit (timer_end) now — this replaces the old queueEndVisit()
// that used to fire from OnSiteVisitPage's Payment step.

export type GenerateVisitOtpResult = { generated_at: string; expires_at: string; reused: boolean }

/** Mints (or, unless `force`, reuses the still-valid) code for a visit — see the migration's design decision #4 for the reuse/expiry/attempts policy. */
export async function generateVisitOtp(orgId: string, visitId: string, force = false): Promise<GenerateVisitOtpResult> {
  const { data, error } = await supabase.rpc("generate_visit_otp", { p_org_id: orgId, p_visit_id: visitId, p_force: force })
  if (error) throw error
  return data as unknown as GenerateVisitOtpResult
}

export type VerifyVisitOtpResult =
  | { ok: true; visit_id: string; timer_end: string }
  | { ok: false; reason: "incorrect"; remaining_attempts: number }

/** Checks the code server-side and, only if correct, closes the visit (timer_end) in the same call — see the migration's design decision #2. `notes` carries the technician's free-text on-site findings, same as the old queueEndVisit did. `enquiryGenerated` (Task 5 — mandatory enquiry confirmation) is validated server-side as required; the RPC itself rejects a null value. */
export async function verifyVisitOtp(orgId: string, visitId: string, code: string, enquiryGenerated: boolean, notes?: string): Promise<VerifyVisitOtpResult> {
  const { data, error } = await supabase.rpc("verify_visit_otp", {
    p_org_id: orgId,
    p_visit_id: visitId,
    p_code: code,
    p_enquiry_generated: enquiryGenerated,
    p_notes: notes?.trim() || null,
  })
  if (error) throw error
  return data as unknown as VerifyVisitOtpResult
}

// ── QR Payment (2026-08-06) ─────────────────────────────────────────────
// Same "not queued offline" posture as the OTP pair above: a technician has
// no direct SELECT/UPDATE policy on `invoices`, and payment confirmation
// must be a live round-trip, never a fire-and-forget queued write.

export type VisitPaymentState =
  | { invoice_found: false }
  | { invoice_found: true; invoice_id: string; payment_method: Enums<"payment_method">; payment_status: Enums<"payment_status">; total: number }

/** Learns the visit's invoice payment state — technicians have no direct read access to `invoices`. */
export async function getVisitPaymentState(orgId: string, visitId: string): Promise<VisitPaymentState> {
  const { data, error } = await supabase.rpc("get_visit_payment_state", { p_org_id: orgId, p_visit_id: visitId })
  if (error) throw error
  return data as unknown as VisitPaymentState
}

export type RecordUpiPaymentResult = { ok: true; invoice_id: string; total: number; already_paid: boolean }

/** Records the technician's on-site confirmation that a UPI payment was received — idempotent, see the migration for why. */
export async function recordUpiPayment(orgId: string, visitId: string): Promise<RecordUpiPaymentResult> {
  const { data, error } = await supabase.rpc("record_upi_payment", { p_org_id: orgId, p_visit_id: visitId })
  if (error) throw error
  return data as unknown as RecordUpiPaymentResult
}

/**
 * TECH-07 step 9 captures technician + customer on-screen signatures.
 * `service_visits.tech_sign_url`/`customer_sign_url` now exist
 * (20260702160000_phase7_visit_signatures.sql) — this both keeps the local
 * media cache (offline redisplay/retry) and queues the same generic
 * `service_visit.arrive` patch job `queueEndVisit` uses, so the signature
 * reaches the server exactly like every other on-site write, through the
 * existing outbox rather than a new job kind.
 */
export async function cacheVisitSignature(visitId: string, kind: "signature_tech" | "signature_customer", dataUrl: string) {
  await db.media.put({ id: `${visitId}:${kind}`, kind, dataUrl, meta: { capturedAt: new Date().toISOString() }, createdAt: Date.now() })
  const column = kind === "signature_tech" ? "tech_sign_url" : "customer_sign_url"
  await enqueue("service_visit.arrive", { visitId, patch: { [column]: dataUrl } })
}

/**
 * Build Order A3 — optional on-site voice note, captured/cleared immediately
 * (not batched into the end-of-visit patch like the text `notes` field) so
 * it survives the app being closed mid-visit, same as the signatures above.
 * `dataUrl: null` clears an already-recorded note (re-record/remove).
 */
export async function cacheVisitVoiceNote(visitId: string, dataUrl: string | null) {
  if (dataUrl) {
    await db.media.put({ id: `${visitId}:voice_note`, kind: "voice_note", dataUrl, meta: { capturedAt: new Date().toISOString() }, createdAt: Date.now() })
  } else {
    await db.media.delete(`${visitId}:voice_note`)
  }
  await enqueue("service_visit.arrive", { visitId, patch: { voice_note_url: dataUrl } })
}

export async function queueSopStepComplete(step: {
  id: string
  orgId: string
  visitId: string
  stepName: string
  expectedMinutes: number
  doneAt: string
  overdueMinutes: number
}) {
  await enqueue("sop_step.complete", {
    id: step.id,
    org_id: step.orgId,
    visit_id: step.visitId,
    step_name: step.stepName,
    expected_minutes: step.expectedMinutes,
    done_at: step.doneAt,
    overdue_minutes: step.overdueMinutes,
  })
}

export async function queueRoChecklist(input: {
  orgId: string
  visitId: string
  tdsBefore?: number
  tdsAfter?: number
  tankCleaned: boolean | null
  productExplained: boolean | null
  clientName: string
  waterTds?: number
  waterPh?: number
  waterHardness?: number
  waterSource: "corporation" | "borewater" | "other" | null
  waterSourceOther?: string
  extraReadings: { label: string; value: string }[]
}) {
  await enqueue("ro_checklist.save", {
    org_id: input.orgId,
    visit_id: input.visitId,
    tds_before: input.tdsBefore ?? null,
    tds_after: input.tdsAfter ?? null,
    tank_cleaned: input.tankCleaned,
    product_explained: input.productExplained,
    client_name: input.clientName,
    water_tds_ppm: input.waterTds ?? null,
    water_ph: input.waterPh ?? null,
    water_hardness_ppm: input.waterHardness ?? null,
    water_source: input.waterSource,
    water_source_other: input.waterSource === "other" ? (input.waterSourceOther ?? null) : null,
    water_extra_readings: input.extraReadings,
  })
}

export type CreateServiceInvoiceInput = {
  orgId: string
  visitId: string
  serviceCharge: number
  discountPercent: number
  spares: { spareId: string; qty: number }[]
  paymentMethod: Enums<"payment_method">
  txnId?: string
  paymentDescription?: string
  isChargeable: boolean
  /** QR Payment (2026-08-06): pass 0 for `paymentMethod: "upi"` so the invoice starts unpaid instead of defaulting to "fully paid" — see create_service_invoice's p_amount_paid. Omitted for cash/transfer, unchanged existing behavior. */
  amountPaid?: number
  /** Installation Tracking + Incentive (2026-09-25): products newly installed on this visit — logged for incentive counting only, no invoice line. */
  installations?: { productId: string; qty: number }[]
  /** Per-bill GST switch (gst-everywhere): true = prices include GST. Omitted -> org default. */
  gstInclusive?: boolean
  /** No GST on this bill (no-gst-bill): rate 0. Optional in the outbox payload. */
  noGst?: boolean
  /** F8: required by the server when more than Rs 1 is left unpaid (not UPI). */
  paymentFollowupDate?: string | null
  /** Technician-added spares (not in inventory), priced by the technician; see lib/customSpares. */
  customSpares?: { name: string; qty: number; price: number }[]
}

export async function queueCreateServiceInvoice(input: CreateServiceInvoiceInput) {
  await enqueue("service_invoice.create", {
    orgId: input.orgId,
    visitId: input.visitId,
    serviceCharge: input.serviceCharge,
    discountPercent: input.discountPercent,
    spares: input.spares.map((s) => ({ spare_id: s.spareId, qty: s.qty })),
    paymentMethod: input.paymentMethod,
    txnId: input.txnId,
    paymentDescription: input.paymentDescription,
    isChargeable: input.isChargeable,
    amountPaid: input.amountPaid,
    installations: (input.installations ?? []).map((i) => ({ product_id: i.productId, qty: i.qty })),
    gstInclusive: input.gstInclusive,
    noGst: input.noGst,
    paymentFollowupDate: input.paymentFollowupDate ?? null,
    customSpares: input.customSpares ?? [],
  })
}

/**
 * Issue-based spare suggestions (2026-08-06) — spares mapped to the job's
 * complaint_type (not its product; see 20260806130000_complaint_type_
 * spares.sql), surfaced as quick-add suggestions in SpareSelectStep ahead
 * of free search. Same query shape as the old product-based version this
 * replaces — complaint_type_spares carries the same select-org RLS policy
 * as product_spares.
 */
export async function listSparesForComplaintType(complaintTypeId: string) {
  const { data, error } = await supabase
    .from("complaint_type_spares")
    .select("spares!inner(id, name, sku, price, standard_time_minutes, is_active)")
    .eq("complaint_type_id", complaintTypeId)
    .eq("spares.is_active", true)
  if (error) throw error
  return (data ?? []).map((row) => row.spares).filter((s): s is NonNullable<typeof s> => !!s)
}

export async function searchSpares(orgId: string, term: string) {
  const q = term.trim().replace(/[%,]/g, "")
  // GV.md 1.1/D4: standard_time_minutes rides along so SpareSelectStep can
  // seed the SOP checklist with each selected item's admin-set time.
  // Task 6 (2026-07-30): a technician shouldn't be able to log a
  // discontinued spare against a job — see 20260730170000_product_spare_
  // mapping_and_active_flags.sql.
  let query = supabase.from("spares").select("id, name, sku, price, standard_time_minutes").eq("org_id", orgId).eq("is_active", true).limit(15)
  if (q) query = query.or(`name.ilike.%${q}%,sku.ilike.%${q}%`)
  const { data, error } = await query
  if (error) throw error
  return data ?? []
}

// Installation Tracking + Incentive (2026-09-25) — product search for
// InstallationSelectStep, sourcing the products catalog (what gets
// installed) rather than spares (what gets consumed as repair parts). Same
// org-scoped, debounced free-search shape as searchSpares.
export async function searchProducts(orgId: string, term: string) {
  const q = term.trim().replace(/[%,]/g, "")
  // Installation-tracking picker (InstallationSelectStep) — active-only, same
  // as searchSpares' is_active filter above: a technician should never be
  // able to log an install against a discontinued/archived product.
  // audit 2026-12-01 (product-categories AC8): label and search include brand/model/category like every other picker.
  const SELECT = "id, name, brands(name), models(name), product_categories(name)"
  let query = supabase.from("products").select(SELECT).eq("org_id", orgId).eq("is_active", true).limit(15)
  if (q) query = query.ilike("name", `%${q}%`)
  const { data, error } = await query
  if (error) throw error
  if (!q) return data ?? []
  // typing a category ("Softener") also finds its products
  const { data: cats, error: catError } = await supabase.from("product_categories").select("id").eq("org_id", orgId).ilike("name", `%${q}%`)
  if (catError) throw catError
  const catIds = (cats ?? []).map((c: { id: string }) => c.id)
  if (catIds.length === 0) return data ?? []
  const { data: byCat, error: byCatError } = await supabase
    .from("products").select(SELECT).eq("org_id", orgId).eq("is_active", true).in("product_category_id", catIds).limit(15)
  if (byCatError) throw byCatError
  const seen = new Set<string>()
  return [...(data ?? []), ...(byCat ?? [])].filter((p) => !seen.has(p.id) && !!seen.add(p.id)).slice(0, 15)
}

// service-to-sale (2026-12-02): the visit ends as "customer wants a new product"; queued so it works offline.

export async function queueConvertTicketToSale(input: { ticketId: string; reason: ConversionReason; productId?: string; oldUnit: OldUnitHandover; note?: string }) {
  await enqueue("ticket.convert_to_sale", {
    ticketId: input.ticketId,
    reason: input.reason,
    productId: input.productId,
    oldUnit: input.oldUnit,
    note: input.note,
  })
}

// old-unit exchange (2026-12-04): queued so the delivery technician can record it offline; must run before the job's bill
export async function queueRecordOldUnit(input: { tradeInId: string; collected: boolean; reason?: string }) {
  await enqueue("trade_in.record", { tradeInId: input.tradeInId, collected: input.collected, reason: input.reason })
}

// serial numbers S5 (2026-12-08): the bill's warranties on this delivery/installation job (technicians can't read
// warranties directly). Empty when the technician isn't on the job or it is finished.
export async function getJobWarranties(ticketId: string): Promise<{ id: string; product_name: string; serial_no: string | null }[]> {
  const { data, error } = await supabase.rpc("technician_job_warranties", { p_ticket_id: ticketId })
  if (error) throw error
  return data ?? []
}

/** Queued so it works offline; set_warranty_serial lets the job technician fill an empty serial only. */
export async function queueSetWarrantySerial(input: { warrantyId: string; serial: string }) {
  await enqueue("warranty.set_serial", { warrantyId: input.warrantyId, serial: input.serial.trim() })
}

export async function queueGenerateEnquiry(input: {
  orgId: string
  customerId?: string
  name: string
  mobile?: string
  enquiryType: Enums<"enquiry_type">
  note?: string
  // GV.md 1.2: threaded through so generate_enquiry_lead can stamp
  // leads.visit_id — the real "was this logged on THIS visit" link the
  // enquiry-time allowance condition checks.
  visitId?: string
}) {
  await enqueue("lead.generate", {
    orgId: input.orgId,
    customerId: input.customerId,
    name: input.name,
    mobile: input.mobile,
    enquiryType: input.enquiryType,
    note: input.note,
    visitId: input.visitId,
  })
}

// ── Build Order A2 — on-site AMC sell ───────────────────────────────────────
// Deliberately separate from services/amc.ts's admin-scoped sellAmcPlan (same
// "kept apart from the staff-facing version even though several queries
// touch the same tables" convention as services/customerApp.ts) — this goes
// through the outbox like every other technician write (queueCreateServiceInvoice
// above), not a direct RPC call, and hits the technician-only
// sell_amc_plan_onsite RPC (20260724100000_technician_onsite_amc_sale.sql),
// not the sales-staff-gated sell_amc_plan/create_sale.

export type AmcPlanForTechnician = Tables<"amc_plans">

/** amc_plans is readable by any org member under RLS (amc_plans_select_org) — no RPC needed. */
export async function listAmcPlansForTechnician(orgId: string): Promise<AmcPlanForTechnician[]> {
  const { data, error } = await supabase.from("amc_plans").select("*").eq("org_id", orgId).order("years")
  if (error) throw error
  return data ?? []
}

export async function queueSellAmcOnsite(input: {
  orgId: string
  customerId: string
  productId: string
  planId: string
  paymentMethod: Enums<"payment_method">
  txnId?: string
  paymentDescription?: string
  /** Per-bill GST switch (gst-everywhere). Omitted -> org default. */
  gstInclusive?: boolean
  /** No GST on this bill (no-gst-bill). */
  noGst?: boolean
}) {
  await enqueue("amc.sell_onsite", {
    orgId: input.orgId,
    customerId: input.customerId,
    productId: input.productId,
    planId: input.planId,
    paymentMethod: input.paymentMethod,
    txnId: input.txnId,
    paymentDescription: input.paymentDescription,
    gstInclusive: input.gstInclusive,
    noGst: input.noGst,
  })
}

// ── TECH-09 History ────────────────────────────────────────────────────────

export type MyHistoryEntry = {
  id: string
  ticket_id: string
  timer_start: string | null
  timer_end: string | null
  service_charge: number
  service_tickets: {
    name_of_complaint: string | null
    type: Enums<"ticket_type"> | null
    status: Enums<"ticket_status">
    customers: { name: string } | null
  } | null
}

export async function listMyHistory(technicianId: string, filters: { from?: string; to?: string; type?: Enums<"ticket_type"> }): Promise<MyHistoryEntry[]> {
  let query = supabase
    .from("service_visits")
    .select("id, ticket_id, timer_start, timer_end, service_charge, service_tickets(name_of_complaint, type, status, customers(name))")
    .eq("technician_id", technicianId)
    .order("timer_start", { ascending: false })
    .limit(50)
  if (filters.from) query = query.gte("timer_start", filters.from)
  if (filters.to) query = query.lte("timer_start", filters.to)
  const { data, error } = await query
  if (error) throw error
  const rows = (data ?? []) as unknown as MyHistoryEntry[]
  return filters.type ? rows.filter((r) => r.service_tickets?.type === filters.type) : rows
}

// ── Pending reviews ──────────────────────────────────────────────────────────
// "Pending reviews": customers from THIS technician's own completed visits
// (service_visits.technician_id = his technicians.id, same "completed" test
// get_technician_public_stats uses -- timer_end is not null) who have not
// yet left a rating. Display-only: nothing is sent/messaged from this list,
// it just tells the technician who to follow up with in person.
//
// Ownership is enforced server-side (RLS + an explicit filter inside
// public.list_technician_pending_reviews(), a SECURITY INVOKER function --
// see 20261112100000_technician_pending_reviews.sql), not here: this is a
// plain, unparameterised RPC call, so there is no technicianId argument a
// caller could tamper with to see another technician's customers.
export type PendingReviewEntry = {
  visit_id: string
  ticket_id: string
  customer_id: string
  customer_name: string
  complaint: string | null
  visit_completed_at: string
}

export async function listMyPendingReviews(): Promise<PendingReviewEntry[]> {
  const { data, error } = await supabase.rpc("list_technician_pending_reviews")
  if (error) throw error
  return data ?? []
}

// ── TECH-10 Profile / stats ────────────────────────────────────────────────

/** Owner request 2026-07-29: `range` used to be hardcoded to a trailing
 *  30-day window baked into this function; ProfilePage.tsx now offers a
 *  preset picker (Last 30 days / This month / This year) and passes the
 *  result straight through — `defaultDateRange(30)` reproduces the exact
 *  original window as the picker's own default. */
export async function getTechnicianStats(technicianId: string, orgId: string, range: DateRange) {
  // Same yyyy-mm-dd → inclusive-ISO-timestamp conversion as reports.ts's
  // (unexported) rangeToTimestamps — duplicated per this codebase's
  // convention of not centralizing small date-math helpers into a shared util.
  const fromIso = istDayStartIso(range.from)
  const toIso = istDayEndIso(range.to)

  const [visitsRes, ratingsRes] = await Promise.all([
    supabase
      .from("service_visits")
      .select("service_charge, timer_start")
      .eq("technician_id", technicianId)
      .gte("timer_start", fromIso)
      .lte("timer_start", toIso),
    supabase
      .from("ratings")
      .select("stars, service_visits!inner(technician_id)")
      .eq("service_visits.technician_id", technicianId),
  ])
  if (visitsRes.error) throw visitsRes.error
  if (ratingsRes.error) throw ratingsRes.error

  const periodRevenue = (visitsRes.data ?? []).reduce((sum, v) => sum + (v.service_charge ?? 0), 0)
  const periodJobs = (visitsRes.data ?? []).length
  const ratings = (ratingsRes.data ?? []) as unknown as { stars: number }[]
  const avgRating = ratings.length ? ratings.reduce((s, r) => s + r.stars, 0) / ratings.length : null

  void orgId
  return { periodRevenue, periodJobs, avgRating, ratingCount: ratings.length }
}
