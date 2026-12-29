// Call results for one AMC or warranty visit (build-docs/features/amc-call-outcomes.md). The server (log_service_call,
// approve_service_visit) checks the same fields; this only decides what the form asks for.

type Field = "date" | "time" | "note" | "assignee"

/** Required fields per result, in the order shown in the list. */
export const SERVICE_OUTCOMES = {
  another_day: ["date", "note"],
  call_back: ["date", "time"],
  not_in_town: ["date"],
  no_answer: [],
  give_to: ["assignee", "note"],
  wrong_number: ["note"],
  already_serviced: ["date", "note"],
  not_wanted: ["note"],
  tap_mistake: ["note"],
  accept: [],
  refuse: ["note"],
} as const satisfies Record<string, readonly Field[]>
export type ServiceOutcome = keyof typeof SERVICE_OUTCOMES

export type ServiceVisit = {
  commitment_id: string
  status: string
  booking_status: "waiting" | "call_ready" | "confirmed"
  ticket_id: string | null
  visit_no: number
  visit_total: number
  kind: "amc" | "warranty" | "both"
  original_due_date: string
  current_due_date: string
  requested_at: string | null
  confirmed_at: string | null
  confirmed_by: string | null
  last_outcome: string | null
  last_call_at: string | null
  no_answer_count: number
  proposed_outcome: "already_serviced" | "not_wanted" | null
  proposed_date: string | null
  proposed_reason: string | null
  customer_name: string
  customer_mobile: string | null
  product_name: string
  customer_confirmed_at: string | null
  window_from: string | null
  window_to: string | null
  job_started: boolean
  technician_name: string | null
  other_visits: { product_name: string; due_date: string }[]
}

export type ServiceCallInput = { outcome: ServiceOutcome; date: string; time: string; note: string; assigneeId: string }
export type ApprovalInput = { date: string; from: string; to: string; technicianId: string; reason: string }

export const serviceOutcomeAsks = (outcome: ServiceOutcome, field: Field): boolean => (SERVICE_OUTCOMES[outcome] as readonly Field[]).includes(field)

/** Results this visit can take now. "confirm" opens the booking form. */
export function serviceChoicesFor(v: Pick<ServiceVisit, "status" | "booking_status" | "job_started" | "technician_name" | "proposed_outcome">, isOps: boolean): ("confirm" | ServiceOutcome)[] {
  if (v.status !== "pending" || v.job_started) return []
  const close: ServiceOutcome[] = ["already_serviced", "not_wanted"]
  if (v.booking_status === "confirmed") return isOps ? [...(v.technician_name ? [] : (["confirm"] as const)), "another_day", "not_in_town", ...close] : []
  return [
    ...(v.proposed_outcome && isOps ? (["accept", "refuse"] as const) : []),
    "confirm", "another_day", "call_back", "not_in_town", "no_answer", "give_to", "wrong_number", ...close,
    ...(v.booking_status === "call_ready" ? (["tap_mistake"] as const) : []),
  ]
}

/** i18n key of the first problem, or null when it can be saved. */
export function serviceCallProblem(v: ServiceCallInput, currentDue: string, today: string): string | null {
  const asks = (f: Field) => serviceOutcomeAsks(v.outcome, f)
  if (v.outcome === "already_serviced") {
    if (!v.date || v.date > today) return "serviceCall.errors.doneDate"
  } else if (asks("date")) {
    if (!v.date || v.date < today) return "amcRenewal.errors.date"
    if (v.outcome !== "call_back" && v.date === currentDue) return "serviceCall.errors.sameDate"
  }
  if (asks("time") && !v.time) return "amcRenewal.errors.time"
  if (asks("assignee") && !v.assigneeId) return "amcRenewal.errors.assignee"
  if (asks("note") && !v.note.trim()) return "amcRenewal.errors.note"
  return null
}

export function approvalProblem(v: ApprovalInput, currentDue: string, today: string): string | null {
  if (!v.date || v.date < today) return "amcRenewal.errors.date"
  if (!v.from || !v.to || v.from >= v.to) return "serviceCall.errors.window"
  if (v.date !== currentDue && !v.reason.trim()) return "serviceCall.errors.reason"
  return null
}
