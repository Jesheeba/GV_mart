import { supabase } from "@/lib/supabase"
import type { Json, Tables, TablesInsert, TablesUpdate } from "@/types/database"
import { db, type OutboxJob } from "./db"
import { assertRequiredFields } from "./outboxContract"
import { triggerWaDispatchNow } from "@/services/whatsapp"

type AttendanceRow = Tables<"attendance">
type AttendanceSyncListener = (row: AttendanceRow) => void
const attendanceListeners = new Set<AttendanceSyncListener>()

/**
 * Notified with the server's own row (post-trigger, e.g. the `status`/`is_late`
 * computed by the `_attendance_compute_status` trigger in
 * 20260731190000_dynamic_attendance_status.sql) once an attendance outbox job
 * actually lands in Supabase. The optimistic row written to the query cache at
 * mark-time can't know this — it's computed server-side from live `settings`
 * — so callers use this to reconcile the cache with the authoritative value.
 */
export function subscribeAttendanceSync(cb: AttendanceSyncListener) {
  attendanceListeners.add(cb)
  return () => attendanceListeners.delete(cb)
}

function emitAttendanceSync(row: AttendanceRow | null) {
  if (row) attendanceListeners.forEach((l) => l(row))
}

/**
 * Flushes the Dexie outbox to Supabase, in insertion order, on reconnect and
 * on a periodic timer while online. Each job kind maps to exactly one
 * Supabase call (a direct table write where RLS already allows the
 * technician's own row, or one of the Phase 7 RPCs where it doesn't — see
 * `supabase/migrations/20260702120000_technician_phase7_functions.sql`).
 *
 * Failure handling: a job that fails is marked `failed` with the error
 * message and retried (network blips, RLS races) rather than being dropped —
 * offline-first means "eventually consistent", not "best effort". A failed
 * job backs off exponentially (`backoffDelayMs`) instead of being retried on
 * every 20s tick, and after `MAX_ATTEMPTS_BEFORE_STUCK` consecutive refusals by the server
 * (a failure with no server answer never counts, see isTransientSyncError)
 * it's marked `stuck` and stops being auto-retried until the app is next opened (requeueStuckJobs) — but it is NOT dropped:
 * `stuck` means "needs a human to look at it" (surfaced via the sync-status
 * chip's stuck-jobs panel), never "given up on for good". A technician can
 * manually retry a stuck job (`retryStuckJob` in outbox.ts), which puts it
 * straight back in the normal rotation. This still honors "everything must
 * queue and work offline" in the DoD — silently losing a technician's field
 * data would violate that; going quiet about a job that keeps failing would
 * violate it just as much, which is why `stuck` exists.
 */

/** A job that just failed waits at least one full poll tick before its next try — 20s, 40s, 80s, ... capped at 10 minutes. */
const BASE_BACKOFF_MS = 20_000
const MAX_BACKOFF_MS = 10 * 60_000
/**
 * After this many consecutive failures (with the schedule above, roughly 40
 * minutes of retrying — 20+40+80+160+320+600+600+600s), stop auto-retrying
 * and mark the job `stuck` instead of retrying forever indistinguishably
 * from a job that has only just failed once. Chosen to comfortably outlast
 * a flaky connection or a brief Supabase/RLS blip while still surfacing a
 * genuinely broken job (bad payload, permanently revoked access, etc.)
 * within the same shift rather than retrying it silently forever.
 */
const MAX_ATTEMPTS_BEFORE_STUCK = 8

function backoffDelayMs(attempts: number): number {
  return Math.min(BASE_BACKOFF_MS * 2 ** (attempts - 1), MAX_BACKOFF_MS)
}

/** A send with no answer from the database is retried about once a minute for as long as it takes (see below). */
const MAX_TRANSIENT_BACKOFF_MS = 60_000
/** A job left `syncing` this long was cut off mid-send (iOS pauses a backgrounded app) and goes back into the rotation. */
const ORPHANED_SYNCING_MS = 2 * 60_000

/**
 * True when the database never judged the job: no signal or "online" with no data (supabase-js returns code "" for
 * a fetch that failed, timed out or was aborted), a gateway page, or an expired/missing login token (PGRST301-303),
 * or the database was briefly unavailable (08, 53, 57P). These say nothing about the job, so they never count toward
 * `stuck`: on 21 Dec a phone in a weak-signal area burnt its 8 tries in ~40 min and the visit + bill were never sent.
 * A real refusal always carries a Postgres/PostgREST code; an Error we threw ourselves (bad payload) has none and is
 * a real failure too.
 */
export function isTransientSyncError(err: unknown): boolean {
  if (err instanceof TypeError) return true
  if (err instanceof Error && !("code" in err)) return false
  const code = (err as { code?: unknown } | null)?.code
  return typeof code !== "string" || code === "" || /^(PGRST30[123]|08|53|57P)/.test(code)
}

/** supabase-js errors are plain objects, not Errors: `String(err)` gave "[object Object]" in the stuck panel. */
export function syncErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message
  const message = (err as { message?: unknown } | null)?.message
  return typeof message === "string" && message ? message : String(err)
}

type Listener = (state: SyncState) => void
export type SyncState = { syncing: boolean; lastError: string | null; lastSyncedAt: number | null }

let state: SyncState = { syncing: false, lastError: null, lastSyncedAt: null }
const listeners = new Set<Listener>()

function setState(patch: Partial<SyncState>) {
  state = { ...state, ...patch }
  listeners.forEach((l) => l(state))
}

export function subscribeSyncState(cb: Listener) {
  listeners.add(cb)
  cb(state)
  return () => listeners.delete(cb)
}

export function getSyncState() {
  return state
}

async function runJob(job: OutboxJob): Promise<void> {
  const p = job.payload as Record<string, unknown>
  // Guards against a genuinely broken enqueue call site, not against an
  // older/newer app version — see outboxContract.ts for why this never
  // rejects a job merely for lacking a field added after it was queued.
  assertRequiredFields(job.kind, p)
  switch (job.kind) {
    case "attendance.mark": {
      const { data, error } = await supabase
        .from("attendance")
        .upsert(p as unknown as TablesInsert<"attendance">, { onConflict: "technician_id,date" })
        .select()
        .single()
      if (error) throw error
      emitAttendanceSync(data)
      return
    }
    case "attendance.lunch": {
      const { data, error } = await supabase
        .from("attendance")
        .update(p.patch as TablesUpdate<"attendance">)
        .eq("technician_id", p.technicianId as string)
        .eq("date", p.date as string)
        .select()
        .single()
      if (error) throw error
      emitAttendanceSync(data)
      return
    }
    case "attendance.checkout": {
      const { data, error } = await supabase
        .from("attendance")
        .update({ check_out_at: p.checkOutAt } as unknown as TablesUpdate<"attendance">)
        .eq("technician_id", p.technicianId as string)
        .eq("date", p.date as string)
        .select()
        .single()
      if (error) throw error
      emitAttendanceSync(data)
      return
    }
    case "spare_handover.confirm": {
      const { error } = await supabase.rpc("confirm_spare_handover", {
        p_handover_id: p.handoverId as string,
        p_tech_sign_url: p.techSignUrl as string,
        p_admin_sign_url: p.adminSignUrl as string,
      })
      if (error) throw error
      return
    }
    case "spare_handover.accept": {
      const { error } = await supabase.rpc("accept_spare_handover", {
        p_handover_id: p.handoverId as string,
        p_tech_sign_url: p.techSignUrl as string,
        p_lines: (p.lines as { itemId: string; receivedQty: number }[]).map((l) => ({ item_id: l.itemId, received_qty: l.receivedQty })),
      })
      if (error) throw error
      return
    }
    // Technician stock 1.3: items are stored in the RPC's own shape; a replay of a request that landed returns it again.
    case "spare_return.request": {
      const { error } = await supabase.rpc("request_spare_return", {
        p_request_id: p.requestId as string,
        p_items: p.items as Json,
        p_tech_sign_url: p.techSignUrl as string,
      })
      if (error) throw error
      return
    }
    // Delivery hand-over (step F): a replay of an accept that landed returns the same result; a hand-over the office
    // voided meanwhile fails with "cancelled by the office" (shown on the stuck job).
    case "delivery_handover.accept": {
      const { error } = await supabase.rpc("accept_delivery_handover", {
        p_handover_id: p.handoverId as string,
        p_tech_sign_url: p.techSignUrl as string,
      })
      if (error) throw error
      return
    }
    // Old app versions: confirm_spare_handover now accepts the hand-over with the quantities given (the phone-sent admin
    // signature is ignored); report_spare_handover_discrepancy still works while the hand-over is pending.
    case "spare_handover.report_discrepancy": {
      const { error } = await supabase.rpc("report_spare_handover_discrepancy", {
        p_org_id: p.orgId as string,
        p_item_id: p.itemId as string,
        p_received_qty: p.receivedQty as number,
        p_note: (p.note as string | null) ?? null,
      })
      if (error) throw error
      return
    }
    case "issue.report": {
      const { error } = await supabase.rpc("technician_report_issue", {
        p_report_id: p.reportId as string,
        p_appointment_id: (p.appointmentId as string | null) ?? null,
        p_kind: p.kind as string,
        p_note: (p.note as string | null) ?? null,
        p_photo_url: (p.photoUrl as string | null) ?? null,
        p_minutes: (p.minutes as number | null) ?? null,
      })
      if (error) throw error
      return
    }
    case "break.start": {
      const { error } = await supabase.rpc("technician_start_break", {
        p_break_id: p.breakId as string,
        p_kind: p.kind as string,
        p_note: (p.note as string | null) ?? null,
        p_started_at: p.startedAt as string,
      })
      if (error) throw error
      return
    }
    case "break.end": {
      const { error } = await supabase.rpc("technician_end_break", { p_break_id: p.breakId as string, p_ended_at: p.endedAt as string })
      if (error) throw error
      return
    }
    case "appointment.pass": {
      const { error } = await supabase.rpc("technician_pass_job", {
        p_pass_id: p.passId as string,
        p_appointment_id: p.appointmentId as string,
        p_reason: p.reason as string,
        p_note: (p.note as string | null) ?? null,
      })
      if (error) throw error
      return
    }
    case "service_visit.start": {
      const { error } = await supabase.from("service_visits").upsert(p as unknown as TablesInsert<"service_visits">, { onConflict: "id" })
      if (error) throw error
      triggerWaDispatchNow()
      return
    }
    case "service_visit.arrive": {
      const { error } = await supabase
        .from("service_visits")
        .update(p.patch as TablesUpdate<"service_visits">)
        .eq("id", p.visitId as string)
      if (error) throw error
      return
    }
    case "service_visit.image": {
      const patch = { [p.column as string]: p.url as string } as TablesUpdate<"service_visits">
      const { error } = await supabase.from("service_visits").update(patch).eq("id", p.visitId as string)
      if (error) throw error
      return
    }
    case "sop_step.complete": {
      const { error } = await supabase.from("service_sop_steps").upsert(p as unknown as TablesInsert<"service_sop_steps">, { onConflict: "id" })
      if (error) throw error
      return
    }
    case "ro_checklist.save": {
      const { error } = await supabase.from("ro_checklists").upsert(p as unknown as TablesInsert<"ro_checklists">, { onConflict: "visit_id" })
      if (error) throw error
      return
    }
    case "service_invoice.create": {
      const { error } = await supabase.rpc("create_service_invoice", {
        p_org_id: p.orgId as string,
        p_visit_id: p.visitId as string,
        p_service_charge: p.serviceCharge as number,
        p_discount_percent: p.discountPercent as number,
        p_spares: p.spares as Json,
        p_payment_method: p.paymentMethod as "cash" | "transfer" | "upi",
        p_txn_id: (p.txnId as string) ?? null,
        p_payment_description: (p.paymentDescription as string) ?? null,
        p_is_chargeable: p.isChargeable as boolean,
        p_amount_paid: (p.amountPaid as number | undefined) ?? null,
        p_installations: (p.installations as Json | undefined) ?? [],
        // Jobs queued before gst-everywhere have no gstInclusive -> null -> org default, as before.
        p_gst_inclusive: (p.gstInclusive as boolean | null | undefined) ?? null,
        // Jobs queued before no-gst-bill have no noGst -> null -> GST charged, as before.
        p_no_gst: (p.noGst as boolean | null | undefined) ?? null,
        // F8: jobs queued before part payment have no paymentFollowupDate -> null (they were always paid in full / UPI)
        p_payment_followup_date: (p.paymentFollowupDate as string | null | undefined) ?? null,
        // Jobs queued before technician-added spares have no customSpares -> [] (optional key, not in the contract on purpose).
        p_custom_spares: (p.customSpares as Json | undefined) ?? [],
      })
      if (error) throw error
      triggerWaDispatchNow()
      return
    }
    case "rating.submit": {
      const { error } = await supabase.rpc("submit_rating", {
        p_org_id: p.orgId as string,
        p_visit_id: p.visitId as string,
        p_stars: p.stars as number,
        p_review: (p.review as string) ?? null,
        p_low_rating_reason: (p.lowRatingReason as string) ?? null,
      })
      if (error) throw error
      return
    }
    case "lead.generate": {
      const { error } = await supabase.rpc("generate_enquiry_lead", {
        p_org_id: p.orgId as string,
        p_customer_id: (p.customerId as string) ?? null,
        p_name: p.name as string,
        p_mobile: (p.mobile as string) ?? null,
        p_enquiry_type: p.enquiryType as "online" | "price" | "quality" | "customization" | "water_premium" | "budget",
        p_note: (p.note as string) ?? null,
        p_visit_id: (p.visitId as string) ?? null,
      })
      if (error) throw error
      return
    }
    case "ticket.convert_to_sale": {
      // convert_ticket_to_sale returns the same lead on a replay, so a retried item never makes a second lead
      const { error } = await supabase.rpc("convert_ticket_to_sale", {
        p_ticket_id: p.ticketId as string,
        p_reason: p.reason as string,
        p_product_id: (p.productId as string) ?? null,
        p_old_unit: (p.oldUnit as string) ?? "unsure",
        p_note: (p.note as string) ?? null,
      })
      if (error) throw error
      return
    }
    case "trade_in.record": {
      const { error } = await supabase.rpc("record_old_unit_collection", {
        p_trade_in_id: p.tradeInId as string,
        p_collected: p.collected as boolean,
        p_reason: (p.reason as string) ?? null,
      })
      if (error) throw error
      return
    }
    case "warranty.set_serial": {
      // same serial again (replay) is a no-op in the DB; a different one already set is refused and not retried forever (retry cap)
      const { error } = await supabase.rpc("set_warranty_serial", { p_warranty_id: p.warrantyId as string, p_serial: p.serial as string })
      if (error) throw error
      return
    }
    case "rating.mark_review_clicked": {
      const { error } = await supabase.rpc("mark_google_review_clicked", {
        p_org_id: p.orgId as string,
        p_visit_id: p.visitId as string,
      })
      if (error) throw error
      return
    }
    case "location.ping": {
      const { error } = await supabase.from("technician_locations").insert(p as unknown as TablesInsert<"technician_locations">)
      if (error) throw error
      return
    }
    case "location.arrival_address_confirm": {
      const { error } = await supabase.rpc("record_technician_arrival_address", {
        p_org_id: p.orgId as string,
        p_ticket_id: p.ticketId as string,
        p_lat: p.lat as number,
        p_lng: p.lng as number,
        p_accuracy_m: (p.accuracyM as number | null | undefined) ?? null,
      })
      if (error) throw error
      return
    }
    case "location.pin_correction": {
      // Outcome ("corrected" | "locked" | "too_far" | ...) is informational; the visit already started.
      const { error } = await supabase.rpc("record_technician_pin_correction", {
        p_org_id: p.orgId as string,
        p_ticket_id: p.ticketId as string,
        p_lat: p.lat as number,
        p_lng: p.lng as number,
        p_accuracy_m: p.accuracyM as number,
      })
      if (error) throw error
      return
    }
    case "location.arrival_block": {
      const { error } = await supabase.from("technician_arrival_blocks").insert(p as unknown as TablesInsert<"technician_arrival_blocks">)
      if (error) throw error
      return
    }
    case "customer_member.google_review": {
      const { error } = await supabase.rpc("log_technician_google_review", {
        p_org_id: p.orgId as string,
        p_visit_id: p.visitId as string,
        p_member_id: p.memberId as string,
        p_stars: p.stars as number,
        p_photo_url: p.photoUrl as string,
      })
      if (error) throw error
      return
    }
    case "amc.sell_onsite": {
      const { error } = await supabase.rpc("sell_amc_plan_onsite", {
        p_org_id: p.orgId as string,
        p_customer_id: p.customerId as string,
        p_product_id: p.productId as string,
        p_plan_id: p.planId as string,
        p_payment_method: p.paymentMethod as "cash" | "transfer",
        p_txn_id: (p.txnId as string) ?? null,
        p_payment_description: (p.paymentDescription as string) ?? null,
        p_gst_inclusive: (p.gstInclusive as boolean | null | undefined) ?? null,
        // Jobs queued before no-gst-bill have no noGst -> null -> GST charged, as before.
        p_no_gst: (p.noGst as boolean | null | undefined) ?? null,
      })
      if (error) throw error
      triggerWaDispatchNow()
      return
    }
    default: {
      const exhaustive: never = job.kind as never
      throw new Error(`Unknown outbox job kind: ${String(exhaustive)}`)
    }
  }
}

let inflight: Promise<void> | null = null

/** One flush at a time; a caller that arrives mid-flush gets the running one (so it can wait for it to finish). */
export function flushOutbox(): Promise<void> {
  if (!navigator.onLine) return Promise.resolve()
  inflight ??= runFlush().finally(() => {
    inflight = null
  })
  return inflight
}

async function runFlush() {
  setState({ syncing: true })
  try {
    const now = Date.now()
    // "stuck" jobs are excluded here; they come back via requeueStuckJobs (app open / back online) or a technician retry.
    // A job still `syncing` after ORPHANED_SYNCING_MS was cut off mid-send and is due again (sends are idempotent).
    const jobs = await db.outbox.where("status").anyOf(["pending", "failed", "syncing"]).sortBy("createdAt")
    // A job that has never failed has no nextRetryAt and is always due —
    // this is what keeps the happy path (succeeds on 1st/2nd try) exactly as
    // fast as before; only jobs that have already failed at least once wait.
    const due = jobs.filter((job) =>
      job.status === "syncing" ? job.updatedAt <= now - ORPHANED_SYNCING_MS : !job.nextRetryAt || job.nextRetryAt <= now
    )
    for (const job of due) {
      if (!navigator.onLine) break
      try {
        await db.outbox.update(job.id!, { status: "syncing", updatedAt: Date.now() })
        await runJob(job)
        await db.outbox.delete(job.id!)
      } catch (err) {
        const attempts = job.attempts + 1
        const lastError = syncErrorMessage(err)
        const transient = isTransientSyncError(err)
        const stuck = !transient && attempts >= MAX_ATTEMPTS_BEFORE_STUCK
        const delay = transient ? Math.min(backoffDelayMs(attempts), MAX_TRANSIENT_BACKOFF_MS) : backoffDelayMs(attempts)
        await db.outbox.update(job.id!, {
          status: stuck ? "stuck" : "failed",
          attempts,
          lastError,
          firstFailedAt: job.firstFailedAt ?? Date.now(),
          nextRetryAt: stuck ? undefined : Date.now() + delay,
          updatedAt: Date.now(),
        })
        setState({ lastError })
      }
    }
    setState({ lastSyncedAt: Date.now() })
    await reportUnsentWork()
  } finally {
    setState({ syncing: false })
  }
}

/** Visit work and bills: what the office must know about if it cannot reach the server (not location pings etc.). */
const REPORTED_KINDS = new Set<OutboxJob["kind"]>([
  "service_visit.start", "service_visit.arrive", "service_visit.image", "sop_step.complete", "ro_checklist.save",
  "service_invoice.create", "amc.sell_onsite", "ticket.convert_to_sale",
])
/** Reported once stuck, or once still failing this long after its first failure. */
const REPORT_AFTER_MS = 30 * 60_000
const REPORT_EVERY_MS = 15 * 60_000
let lastReportAt = 0

/** The figures a person needs to enter the job by hand; the server resolves ids to ticket, customer and spare names. */
function reportItem(job: OutboxJob) {
  const p = (job.payload ?? {}) as Record<string, unknown>
  const start = job.kind === "service_visit.start"
  return {
    kind: job.kind,
    visit_id: start ? p.id : (p.visitId ?? p.visit_id ?? null),
    ticket_id: start ? p.ticket_id : (p.ticketId ?? null),
    attempts: job.attempts,
    last_error: job.lastError ?? null,
    ...(job.kind === "service_invoice.create"
      ? { service_charge: p.serviceCharge, spares: p.spares, custom_spares: p.customSpares ?? [], payment_method: p.paymentMethod, amount_paid: p.amountPaid ?? null }
      : {}),
  }
}

/**
 * Tells the office (report_technician_unsent_work, 20270302100000) about visit work this phone could not send, with
 * the bill figures, so it can be chased or entered by hand instead of sitting unseen on one phone. At most every
 * REPORT_EVERY_MS (the server also limits it to one per 15 min per technician); a failed report waits for the next one.
 */
async function reportUnsentWork() {
  const now = Date.now()
  if (now - lastReportAt < REPORT_EVERY_MS) return
  try {
    const jobs = await db.outbox
      .filter((j) => REPORTED_KINDS.has(j.kind) && (j.status === "stuck" || (!!j.firstFailedAt && j.firstFailedAt <= now - REPORT_AFTER_MS)))
      .toArray()
    if (jobs.length === 0) return
    lastReportAt = now
    jobs.sort((a, b) => a.createdAt - b.createdAt)
    await supabase.rpc("report_technician_unsent_work", { p_items: jobs.slice(0, 50).map(reportItem) as unknown as Json })
  } catch {
    // Reporting is best effort; the jobs themselves stay queued either way.
  }
}

/** Every outbox job that belongs to this visit: its start, arrival patches, photos, SOP steps, checklist, bill, rating. */
function isVisitJob(job: OutboxJob, visitId: string) {
  const p = (job.payload ?? {}) as { id?: unknown; visitId?: unknown; visit_id?: unknown }
  return (job.kind === "service_visit.start" && p.id === visitId) || p.visitId === visitId || p.visit_id === visitId
}

/**
 * Gives every stuck job one more try. Called every time the app opens, and when it comes back online or returns to
 * the foreground (those two at most every REQUEUE_STUCK_EVERY_MS): a server fix (e.g. the 2026-12-21 no-stock bill fix) then recovers
 * bills the server refused earlier without anyone finding the Retry button. A job refused again goes straight back
 * to `stuck` (its attempts are kept), so this costs one request per stuck job per app open.
 */
export async function requeueStuckJobs() {
  lastRequeueAt = Date.now()
  await db.outbox.where("status").equals("stuck").modify({ status: "pending", nextRetryAt: undefined, updatedAt: Date.now() })
}
const REQUEUE_STUCK_EVERY_MS = 5 * 60_000
let lastRequeueAt = 0

async function requeueAndFlush(always = false) {
  if (!navigator.onLine) return
  if (always || Date.now() - lastRequeueAt >= REQUEUE_STUCK_EVERY_MS) await requeueStuckJobs()
  await flushOutbox()
}

/**
 * Before a visit is closed (OTP step, online only): send this visit's queued bill now, including one that gave up
 * auto-retrying (`stuck`), and report whether it is still unsent and why. verify_visit_otp refuses a visit with no
 * bill (`bill_missing`), so closing the visit is never left to race the background queue.
 */
export async function flushVisitBill(visitId: string): Promise<{ sent: true } | { sent: false; error?: string }> {
  const findBill = () => db.outbox.filter((j) => j.kind === "service_invoice.create" && isVisitJob(j, visitId)).first()
  if (!(await findBill())) return { sent: true }
  // Send the whole visit, not just the bill: a bill can never land while the visit's own start is still unsent.
  // Once the running flush is done, a job of this visit still `syncing` was cut off, so it goes back in too.
  await inflight
  const now = Date.now()
  await db.outbox
    .filter((j) => isVisitJob(j, visitId))
    .modify((j) => {
      if (j.status === "stuck" || j.status === "syncing") j.status = "pending"
      j.nextRetryAt = undefined
      j.updatedAt = now
    })
  await flushOutbox()
  const left = await findBill()
  if (!left) return { sent: true }
  // An earlier job of the visit still unsent (usually its start) is the real reason; report that one first.
  const blocker = await db.outbox.filter((j) => isVisitJob(j, visitId) && j.createdAt < left.createdAt && !!j.lastError).first()
  return { sent: false, error: blocker?.lastError ?? left.lastError }
}

let started = false
let intervalHandle: ReturnType<typeof setInterval> | null = null
const onOnline = () => void requeueAndFlush()
// iOS pauses timers in the background and often fires no `online` event: send as soon as the app is looked at again.
const onVisible = () => {
  if (document.visibilityState === "visible") void requeueAndFlush()
}

/** Wires `online`, foreground and a periodic retry timer. Call once, near app root (technician shell). Idempotent. */
export function startSyncEngine() {
  if (started) return
  started = true
  window.addEventListener("online", onOnline)
  document.addEventListener("visibilitychange", onVisible)
  intervalHandle = setInterval(() => void flushOutbox(), 20_000)
  void requeueAndFlush(true)
}

export function stopSyncEngine() {
  if (intervalHandle) clearInterval(intervalHandle)
  intervalHandle = null
  window.removeEventListener("online", onOnline)
  document.removeEventListener("visibilitychange", onVisible)
  started = false
}
