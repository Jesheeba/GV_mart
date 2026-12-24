// Confirm Date / Change Date taps on gvm_amc_visit_confirmation, gvm_warranty_visit_confirmation and
// gvm_paid_service_due_reminder (build-docs/features/wa-wire-remaining-stages.md, C). Called from handleMessage next to
// the STOP/START handling, before the supplier branch: the owner's test phone is both a customer and a supplier.
// Acts only on an exact button label from a phone that got one of those messages in the last 7 days; anything else
// returns false and the message goes on to the normal bot.
import type { SupabaseClient } from "jsr:@supabase/supabase-js@2"
import { t, type WaLang } from "./i18n.ts"
import { customerLanguageAndName } from "./wa-event-context.ts"
import { formatIstDate } from "./wa-event-format.ts"
import { istDate } from "./wa-visit-reminders.ts"

export type VisitButton = "confirm" | "change"
export const VISIT_PROMPT_TEMPLATES = ["visit_confirm.amc", "visit_confirm.warranty", "paid_service_due"] as const
export const VISIT_REPLY_WINDOW_DAYS = 7

/** The quick-reply button titles of the three templates, exactly (case and spacing forgiven). */
export function matchVisitButton(text: string | null | undefined): VisitButton | null {
  const s = (text ?? "").trim().replace(/\s+/g, " ").toLowerCase()
  if (s === "confirm date") return "confirm"
  if (s === "change date") return "change"
  return null
}

export type VisitPrompt = { template: string; ticketId: string; customerId: string | null }

export interface VisitReplyStore {
  /** Latest visit/service-due message sent to this 10-digit phone inside the window, newest first. */
  latestPrompt(phone10: string, sinceIso: string): Promise<VisitPrompt | null>
  scheduledAppointment(ticketId: string): Promise<{ id: string; scheduledAt: string } | null>
  markConfirmed(appointmentId: string): Promise<void>
  /** An open/rolled task already raised from a tap on this ticket (repeat taps make one task). */
  openTaskExists(ticketId: string): Promise<boolean>
  createTask(ticketId: string, title: string, dueDate: string): Promise<void>
  language(customerId: string | null): Promise<WaLang>
}

export type VisitReplyOutcome = "confirmed" | "task" | "task_exists"

/** Returns null when this message is not a visit-button reply (the caller carries on). */
export async function handleVisitButtonReply(
  store: VisitReplyStore,
  phone10: string,
  text: string,
  reply: (body: string, customerId: string | null) => Promise<void>,
  nowMs: number = Date.now(),
): Promise<VisitReplyOutcome | null> {
  const button = matchVisitButton(text)
  if (!button) return null
  const prompt = await store.latestPrompt(phone10, new Date(nowMs - VISIT_REPLY_WINDOW_DAYS * 86_400_000).toISOString())
  if (!prompt) return null
  const lang = await store.language(prompt.customerId)
  const isVisit = prompt.template.startsWith("visit_confirm.")
  const appt = isVisit ? await store.scheduledAppointment(prompt.ticketId) : null

  if (isVisit && button === "confirm" && appt) {
    await store.markConfirmed(appt.id)
    await reply(t(lang, "whatsapp.visitReply.confirmed", { date: formatIstDate(appt.scheduledAt) ?? "" }), prompt.customerId)
    return "confirmed"
  }

  // Change Date, a paid-service tap, or a visit that is no longer scheduled: the office calls the customer.
  const title = !isVisit
    ? `WhatsApp: customer tapped "${button === "confirm" ? "Confirm Date" : "Change Date"}" on the paid service reminder. Call to book the service.`
    : button === "change"
      ? "WhatsApp: customer asked to change the visit date. Call to fix a new date."
      : "WhatsApp: customer confirmed a visit that is no longer scheduled. Call the customer."
  const exists = await store.openTaskExists(prompt.ticketId)
  if (!exists) await store.createTask(prompt.ticketId, title, istDate(nowMs))
  await reply(t(lang, isVisit ? "whatsapp.visitReply.change" : "whatsapp.visitReply.paidService"), prompt.customerId)
  return exists ? "task_exists" : "task"
}

const TASK_REF_TYPE = "wa_visit_reply"

export function supabaseVisitReplyStore(admin: SupabaseClient, orgId: string): VisitReplyStore {
  const fail = (what: string, e: { message: string } | null) => {
    if (e) throw new Error(`wa-visit-reply: ${what} failed: ${e.message}`)
  }
  return {
    async latestPrompt(phone10, sinceIso) {
      const { data, error } = await admin.from("whatsapp_outbox")
        .select("template, ref_id, customer_id")
        .eq("org_id", orgId).eq("direction", "outbound").eq("to_mobile", phone10)
        .in("template", [...VISIT_PROMPT_TEMPLATES]).eq("ref_type", "service_tickets")
        .not("ref_id", "is", null).gte("created_at", sinceIso)
        .order("created_at", { ascending: false }).limit(1).maybeSingle()
      fail("prompt lookup", error)
      return data ? { template: data.template as string, ticketId: data.ref_id as string, customerId: (data.customer_id as string | null) ?? null } : null
    },
    async scheduledAppointment(ticketId) {
      const { data, error } = await admin.from("appointments").select("id, scheduled_at")
        .eq("org_id", orgId).eq("ticket_id", ticketId).eq("status", "scheduled").not("scheduled_at", "is", null)
        .order("scheduled_at", { ascending: false }).limit(1).maybeSingle()
      fail("appointment lookup", error)
      return data ? { id: data.id as string, scheduledAt: data.scheduled_at as string } : null
    },
    async markConfirmed(appointmentId) {
      // the same field the office's "confirmation calls" list clears (My Day), so a confirmed visit drops off it
      const { error } = await admin.from("appointments").update({ confirmation_called_at: new Date().toISOString() })
        .eq("org_id", orgId).eq("id", appointmentId)
      fail("confirm", error)
    },
    async openTaskExists(ticketId) {
      const { count, error } = await admin.from("tasks").select("id", { count: "exact", head: true })
        .eq("org_id", orgId).eq("ref_type", TASK_REF_TYPE).eq("ref_id", ticketId).in("status", ["open", "rolled"])
      fail("task lookup", error)
      return (count ?? 0) > 0
    },
    async createTask(ticketId, title, dueDate) {
      // oldest active operation_admin, else the master (same fallback as the other system-raised tasks)
      const { data: people, error: pErr } = await admin.from("profiles").select("id, role")
        .eq("org_id", orgId).eq("is_active", true).in("role", ["operation_admin", "master"]).order("created_at", { ascending: true })
      fail("assignee lookup", pErr)
      const master = (people ?? []).find((p) => p.role === "master")
      const assignee = (people ?? []).find((p) => p.role === "operation_admin") ?? master
      if (!assignee) throw new Error("wa-visit-reply: no active operation_admin or master to assign the call-back task")
      // assigned_by = the master, so someone can still move its deadline (guard_task_transitions)
      const { error } = await admin.from("tasks").insert({
        org_id: orgId, assignee_id: assignee.id, assigned_by: master?.id ?? assignee.id, title, due_date: dueDate,
        source: "system", ref_type: TASK_REF_TYPE, ref_id: ticketId,
      })
      fail("task insert", error)
    },
    async language(customerId) {
      return (await customerLanguageAndName(admin, customerId)).language
    },
  }
}
