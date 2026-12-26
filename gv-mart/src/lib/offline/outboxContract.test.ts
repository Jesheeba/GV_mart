import { describe, expect, it } from "vitest"
import { assertRequiredFields, OUTBOX_REQUIRED_FIELDS } from "./outboxContract"
import type { OutboxKind } from "./db"
import en from "@/lib/i18n/en.json"
import ta from "@/lib/i18n/ta.json"

// Pinned snapshot of every kind's required-field set as of 2026-10-29.
// ADDITIVE-ONLY: a future PR may only ADD fields to an existing kind's
// array (update this snapshot to match), or add a brand-new kind. If this
// test fails because a kind's array in outboxContract.ts has FEWER fields
// than listed here, that is exactly the regression this test exists to
// catch — a field silently dropped from a payload shape a technician's
// already-queued, not-yet-synced job may still be relying on.
const GOLDEN_SNAPSHOT: Record<OutboxKind, readonly string[]> = {
  "attendance.mark": ["org_id", "technician_id", "date", "check_in_at", "inside_geofence", "selfie_url", "is_late", "affirmation", "pledge", "meeting"],
  "attendance.lunch": ["technicianId", "date", "patch"],
  "attendance.checkout": ["technicianId", "date", "checkOutAt"],
  "appointment.pass": ["passId", "appointmentId", "reason", "note"],
  "break.start": ["breakId", "kind", "note", "startedAt"],
  "break.end": ["breakId", "endedAt"],
  "issue.report": ["reportId", "appointmentId", "kind", "note", "photoUrl", "minutes"],
  "spare_handover.confirm": ["handoverId", "techSignUrl", "adminSignUrl"],
  "spare_handover.report_discrepancy": ["orgId", "itemId", "receivedQty"],
  "spare_handover.accept": ["handoverId", "techSignUrl", "lines"],
  "spare_return.request": ["requestId", "items", "techSignUrl"],
  "delivery_handover.accept": ["handoverId", "ticketId", "techSignUrl"],
  "service_visit.start": ["id", "org_id", "ticket_id", "technician_id", "timer_start"],
  "service_visit.image": ["visitId", "column", "url"],
  "service_visit.arrive": ["visitId", "patch"],
  "sop_step.complete": ["id", "org_id", "visit_id", "step_name", "expected_minutes", "done_at", "overdue_minutes"],
  "ro_checklist.save": [
    "org_id",
    "visit_id",
    "tds_before",
    "tds_after",
    "tank_cleaned",
    "product_explained",
    "client_name",
    "water_tds_ppm",
    "water_ph",
    "water_hardness_ppm",
    "water_source",
    "water_source_other",
    "water_extra_readings",
  ],
  "service_invoice.create": [
    "orgId",
    "visitId",
    "serviceCharge",
    "discountPercent",
    "spares",
    "paymentMethod",
    "txnId",
    "paymentDescription",
    "isChargeable",
    "amountPaid",
    "installations",
  ],
  "rating.submit": ["orgId", "visitId", "stars", "review", "lowRatingReason"],
  "lead.generate": ["orgId", "customerId", "name", "mobile", "enquiryType", "note", "visitId"],
  "ticket.convert_to_sale": ["ticketId", "reason", "productId", "oldUnit", "note"],
  "trade_in.record": ["tradeInId", "collected", "reason"],
  "warranty.set_serial": ["warrantyId", "serial"],
  "location.ping": ["org_id", "technician_id", "lat", "lng", "recorded_at"],
  "amc.sell_onsite": ["orgId", "customerId", "productId", "planId", "paymentMethod", "txnId", "paymentDescription"],
  "location.arrival_address_confirm": ["orgId", "ticketId", "lat", "lng"],
  "location.arrival_block": ["org_id", "technician_id", "ticket_id", "lat", "lng", "distance_m", "radius_m"],
  "location.pin_correction": ["orgId", "ticketId", "lat", "lng", "accuracyM"],
  "customer_member.google_review": ["orgId", "visitId", "memberId", "stars", "photoUrl"],
  "rating.mark_review_clicked": ["orgId", "visitId"],
  // Product Lifecycle & Automated Service Reminder System (2026-10-29) — see
  // outboxContract.lifecycle.test.ts for this kind's own dedicated contract
  // test; it's also listed here so "no kind is missing from the registry"
  // below keeps covering it like every other kind.
  "product_lifecycle.mark_replaced": ["scheduleId", "replacedDate", "spareUsedId", "visitId"],
}

function payloadFromFields(fields: readonly string[]): Record<string, unknown> {
  const payload: Record<string, unknown> = {}
  for (const f of fields) payload[f] = "x"
  return payload
}

describe("OUTBOX_REQUIRED_FIELDS additive-only guarantee", () => {
  it("every kind's current field set is a superset of the golden snapshot", () => {
    for (const kind of Object.keys(GOLDEN_SNAPSHOT) as OutboxKind[]) {
      const current = new Set(OUTBOX_REQUIRED_FIELDS[kind])
      const missing = GOLDEN_SNAPSHOT[kind].filter((field) => !current.has(field))
      expect.soft(missing, `outboxContract.ts["${kind}"] dropped field(s): ${missing.join(", ")}`).toEqual([])
    }
  })

  it("no kind is missing from the registry", () => {
    expect(Object.keys(OUTBOX_REQUIRED_FIELDS).sort()).toEqual(Object.keys(GOLDEN_SNAPSHOT).sort())
  })
})

describe("assertRequiredFields", () => {
  it("accepts a payload with exactly the required fields, for every kind", () => {
    for (const kind of Object.keys(OUTBOX_REQUIRED_FIELDS) as OutboxKind[]) {
      const payload = payloadFromFields(OUTBOX_REQUIRED_FIELDS[kind])
      expect(() => assertRequiredFields(kind, payload)).not.toThrow()
    }
  })

  it("accepts a payload with extra fields a later app version added", () => {
    const payload = payloadFromFields(OUTBOX_REQUIRED_FIELDS["rating.submit"])
    payload.someFieldAddedLater = "new"
    expect(() => assertRequiredFields("rating.submit", payload)).not.toThrow()
  })

  it("accepts a legacy payload that predates the __v/payloadVersion tag entirely", () => {
    // Simulates a job queued before this change shipped — no payloadVersion
    // on the OutboxJob row at all (see outbox.ts). assertRequiredFields only
    // looks at payload fields, so this must behave identically either way.
    const payload = payloadFromFields(OUTBOX_REQUIRED_FIELDS["attendance.mark"])
    expect(() => assertRequiredFields("attendance.mark", payload)).not.toThrow()
  })

  it("rejects a payload missing a required field — the regression this whole mechanism exists to catch", () => {
    const required = OUTBOX_REQUIRED_FIELDS["service_invoice.create"]
    const payload = payloadFromFields(required.slice(1)) // drop the first required field
    expect(() => assertRequiredFields("service_invoice.create", payload)).toThrow(/missing required field/)
  })

  // technician stock 1.1: the accept op carries every line the technician confirmed; a payload without them is a broken
  // call site (the server would treat missing lines as "received everything given").
  it("spare_handover.accept: the payload sent by acceptHandover passes; one without lines is rejected", () => {
    const sent = { handoverId: "h1", techSignUrl: "data:image/png;base64,x", lines: [{ itemId: "l1", receivedQty: 3 }] }
    expect(() => assertRequiredFields("spare_handover.accept", sent)).not.toThrow()
    expect(() => assertRequiredFields("spare_handover.accept", { handoverId: "h1", techSignUrl: "x" })).toThrow(/lines/)
  })

  it("spare_return.request: the payload sent by requestReturn passes; one without items is rejected", () => {
    expect(() => assertRequiredFields("spare_return.request", { requestId: "r1", items: [], techSignUrl: "x" })).not.toThrow()
    expect(() => assertRequiredFields("spare_return.request", { requestId: "r1", techSignUrl: "x" })).toThrow(/items/)
  })

  // Delivery hand-over (step F): ticketId rides along so the job screen knows the accept is queued for that job.
  it("delivery_handover.accept: the payload sent by acceptDeliveryHandover passes; one without the signature is rejected", () => {
    expect(() => assertRequiredFields("delivery_handover.accept", { handoverId: "d1", ticketId: "t1", techSignUrl: "data:image/png;base64,x" })).not.toThrow()
    expect(() => assertRequiredFields("delivery_handover.accept", { handoverId: "d1", ticketId: "t1" })).toThrow(/techSignUrl/)
  })

  it("old spare_handover.confirm jobs (with the phone-sent adminSignUrl) still pass the contract and replay", () => {
    expect(() => assertRequiredFields("spare_handover.confirm", { handoverId: "h1", techSignUrl: "x", adminSignUrl: "" })).not.toThrow()
  })
})

// StuckJobsPanel shows t(`technician.sync.jobKind.${kind}`) with no fallback. Kinds below shipped without a label
// before this check existed (known gap, listed in build-docs/MEMORY.md); every NEW kind must have one in en and ta.
const UNLABELLED_BEFORE_2026_12_22: readonly string[] = [
  "appointment.pass", "break.start", "break.end", "issue.report", "spare_handover.report_discrepancy", "ticket.convert_to_sale",
  "trade_in.record", "warranty.set_serial", "location.arrival_address_confirm", "location.arrival_block", "location.pin_correction",
  "customer_member.google_review", "product_lifecycle.mark_replaced",
]

describe("stuck-jobs label for every outbox kind", () => {
  const lookup = (dict: unknown, key: string) => key.split(".").reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], dict)
  const kinds = (Object.keys(OUTBOX_REQUIRED_FIELDS) as OutboxKind[]).filter((k) => !UNLABELLED_BEFORE_2026_12_22.includes(k))

  it.each(kinds)("%s has technician.sync.jobKind label in en and ta", (kind) => {
    expect(typeof lookup(en, `technician.sync.jobKind.${kind}`), `en ${kind}`).toBe("string")
    expect(typeof lookup(ta, `technician.sync.jobKind.${kind}`), `ta ${kind}`).toBe("string")
  })
})
