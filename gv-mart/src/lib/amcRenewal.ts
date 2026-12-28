// Renewal call results (build-docs/features/amc-call-outcomes.md). The server (log_amc_renewal_followup) checks the same
// fields; this only decides what the form asks for.
import { z } from "zod"
import { addPaymentDetailIssues, OFFICE_PAYMENT_MODES } from "@/lib/paymentModes"

export const AMC_RENEWAL_TASK = "amc_renewal"
/** The call about one AMC or warranty visit; ref_id = service_commitments.id. */
export const AMC_SERVICE_TASK = "service_visit"

export const RENEWAL_DECLINE_REASONS = ["price_high", "service_unhappy", "other_company", "bought_new", "not_in_use", "moved_away", "other"] as const
export type RenewalDeclineReason = (typeof RENEWAL_DECLINE_REASONS)[number]

type Field = "date" | "time" | "note" | "amount" | "assignee" | "reason"

/** Required fields per result, in the order shown in the list. */
export const RENEWAL_OUTCOMES = {
  call_back: ["date", "time"],
  no_answer: [],
  promised_payment: ["date", "amount"],
  other_plan: ["date", "note"],
  give_to: ["assignee", "note"],
  move_day: ["date", "note"],
  wrong_number: ["note"],
  do_not_contact: [],
  declined: ["reason"],
  reopen: ["date"],
} as const satisfies Record<string, readonly Field[]>
export type RenewalOutcome = keyof typeof RENEWAL_OUTCOMES

export type RenewalCallInput = {
  outcome: RenewalOutcome
  date: string
  time: string
  note: string
  amount: string
  assigneeId: string
  reason: RenewalDeclineReason | ""
}

export const outcomeAsks = (outcome: RenewalOutcome, field: Field): boolean => (RENEWAL_OUTCOMES[outcome] as readonly Field[]).includes(field)

/** A closed renewal can only be reopened; an open one takes every other result. */
export function outcomesFor(status: string): RenewalOutcome[] {
  return (Object.keys(RENEWAL_OUTCOMES) as RenewalOutcome[]).filter((o) => (o === "reopen") === (status === "declined"))
}

/** i18n key of the first problem, or null when it can be saved. */
export function renewalCallProblem(v: RenewalCallInput, today: string): string | null {
  const asks = (f: Field) => outcomeAsks(v.outcome, f)
  if (asks("date") && (!v.date || v.date < today)) return "amcRenewal.errors.date"
  if (asks("time") && !v.time) return "amcRenewal.errors.time"
  if (asks("amount") && !(Number(v.amount) > 0)) return "amcRenewal.errors.amount"
  if (asks("assignee") && !v.assigneeId) return "amcRenewal.errors.assignee"
  if (asks("reason") && !v.reason) return "amcRenewal.errors.reason"
  if ((asks("note") || v.reason === "other") && !v.note.trim()) return "amcRenewal.errors.note"
  return null
}

export const renewAmcSchema = z
  .object({
    planId: z.string().uuid("amc.errors.planRequired"),
    paymentMethod: z.enum(OFFICE_PAYMENT_MODES, { message: "sales.errors.paymentMethodRequired" }),
    txnId: z.string(),
    paymentDescription: z.string(),
  })
  .superRefine((v, ctx) => addPaymentDetailIssues(ctx, v.paymentMethod, v.txnId, v.paymentDescription, { ref: "txnId", desc: "paymentDescription" }))
