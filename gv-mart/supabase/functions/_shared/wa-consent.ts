// STOP / STOP ALL, enforced (build-docs/features/whatsapp-consent-guard.md). wa-opt-out.ts records what the customer asked
// for; this is the check before a message leaves. sendMessage() is the only caller, so every sender and retry is covered.
import type { SupabaseClient } from "jsr:@supabase/supabase-js@2"

export type MessageClass = "always" | "job" | "non_job"

// Replies to the customer's own message (bot journeys, the STOP confirmation itself), login codes they just asked for,
// and supplier messages (po.*), which are not customer messages at all.
const ALWAYS = /^(wa\.|po\.|customer_link_otp$)/
// About work or a bill the customer already has. STOP keeps these coming; only STOP ALL ends them.
const JOB = /^(milestone\.|visit_confirm\.|warranty_missed_visit$|invoice\.share$)/

/** Anything not listed (renewal reminders, rating requests, paid-service reminders, segments, future keys) is non_job. */
export function messageClass(template: string): MessageClass {
  if (ALWAYS.test(template)) return "always"
  return JOB.test(template) ? "job" : "non_job"
}

/** "unknown" = the check failed and this message may wait: do not send, do not record it as handled, try again later. */
export type ConsentVerdict = "ok" | "opted_out" | "unknown"

export async function evaluateConsent(admin: SupabaseClient, orgId: string, to: string, template: string): Promise<ConsentVerdict> {
  const cls = messageClass(template)
  if (cls === "always") return "ok"
  const { data, error } = await admin
    .rpc("_automation_is_opted_out", { p_org: orgId, p_mobile: to, p_class: cls })
    .abortSignal(AbortSignal.timeout(5_000))
  if (error || typeof data !== "boolean") {
    console.error("wa-consent: opt-out check failed for", template, error?.message ?? "no answer")
    return cls === "job" ? "ok" : "unknown"
  }
  return data ? "opted_out" : "ok"
}
