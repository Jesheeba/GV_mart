# WhatsApp: no repeat "technician assigned", no "on the way" (2026-12-22)

## Purpose
Live test on ticket #8 (test phone) sent 4 messages in 23 min, one a repeat. Owner: "Stop repeats"; "Technician on the way: no need to send".

## Cause
- Repeat: the job lost its technician ~1 min after assignment (he was not checked in), then check-in auto-assigned it back. Each open→assigned status change queues "assigned".
- "On the way" fired on service_visits INSERT = arrival + selfie, not departure.

## Change (migration 20270304100000)
- `_milestone_ticket_notify`: on 'assigned', read the job's technician (appointments.technician_id, set before the status update in all 4 assign paths); skip if this ticket already has an 'assigned' row for that technician; store technician_id in the payload. Different technician → new message. No technician found → old behaviour.
- Drop trigger `service_visits_milestone_notify` (function kept). The in-app "technician arrived" notification (`service_visits_customer_milestone_notify`) stays.
- Impact: whatsapp_outbox rows (payload gains technician_id), legacy + v2 dispatchers (read ticket_id only), 20270303100000's INSERT trigger WHEN (untouched), sent-guard list (+1, same reason as 20270226100000).
- Not covered: rows queued before the migration have no technician_id, so a reassignment to the same technician on an older job can repeat once.

## Acceptance (tests/wa_assigned_dedupe_no_on_the_way.test.sql)
AC1 booked once · AC2 first assign 1 row with technician_id · AC3 same tech again → still 1 · AC4 new tech → 2nd row · AC5 back to an announced tech → none · AC6 no tech → old behaviour · AC7 visit start → no on_the_way · AC8 completed once · AC9 legacy row shape.

## Status
Built; rehearsal + apply wait for the owner's go. Rollback: rollbacks/20270304100000_*.
