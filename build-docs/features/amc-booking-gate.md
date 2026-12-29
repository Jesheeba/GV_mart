# Book now and office approval (feature 4)

Built 2026-12-29, migration `20270402100000_service_booking_gate`, not live (goes live with features 3 and 5).

## Purpose
A customer can ask for the service with one tap, but nothing is booked until staff have called and confirmed.

## Architecture
### State machine (`service_commitments.booking_status`)
- `waiting` (default): message sent or not; task open in the office queue
- `waiting -> call_ready`: customer taps Book now; task comes forward to today, at the top, "Customer asked to book"; assignee alerted; the visit's own date does not change
- `waiting | call_ready -> confirmed`: staff press Approve / Confirm with date, time and technician. Same control for both, so a customer who never taps is handled the same way by phone.
- `call_ready -> waiting`: "Tapped by mistake", with a note
- `confirmed -> waiting`: visit rescheduled without a technician, or the job is passed back

### Interfaces
- `approve_service_visit(p_commitment_id, p_date, p_from, p_to, p_technician_id, p_reason)`, returns approved / assigned / reason_key / technician_name: ops or the sales person holding the task. Technician may be left on Automatic: the existing engine picks a free one for that time. The operations manager can change it later. Moves the appointment and assigns through the existing `assign_ticket_technician` checks (busy, leave). A date other than the promised one needs a reason.
- `mark_visit_call_ready(p_commitment_id)`: service role only.
- `log_service_call(p_commitment_id, p_outcome, p_note, p_date, p_time, p_assignee_id)`: every other call result (list in amc-call-outcomes.md). "Tapped by mistake" is the result `tap_mistake`. "Already serviced" and "not wanted" from a sales person wait for the operations manager (`accept` / `refuse`; a refused report goes back to the person who made it).
- `get_service_visit(p_commitment_id)`: what the task window shows.
- Screen: `ServiceVisitTaskPanel` in the task window.
- Webhook (built in feature 6, amc-whatsapp): "Book now" joins the exact-label matching in `wa-visit-reply.ts`. Accepted only from a phone that got the service message in the last 14 days. Customer gets one reply: "Thanks, our team will call you to confirm."

### Until the new messages are live (release 3)
The present Confirm Date / Change Date message keeps working; staff approve every visit in the same way.

### Auto-assignment is switched off for these visits
- Today the system assigns a technician 7 days ahead. An AMC or warranty visit that is not confirmed now returns `awaitingConfirmation` from `_auto_assign_ticket_internal`, so no path can skip the gate.
- The task moves with the visit: to the technician once one is on the job, to the operations manager when booked without one, back to the caller when the visit needs a new call.
- A visit already due within the service-call days gets its call at once, without waiting for the night run.
- A manual assignment from the Service page counts as the approval and is recorded as such.

## Impact map
- `_auto_assign_ticket_internal`: re-issued from the live body, hash pinned. Paid, installation, delivery and rental jobs unchanged.
- `assign_due_amc_visits` is unchanged: it still tries due visits, the engine answers `awaitingConfirmation`, and no "needs manual assignment" alert is made.
- My Day confirmation calls: AMC and warranty visits leave that list; the task replaces it.
- Customer "assigned" message now goes after approval. Rebooked jobs from pass job and end-of-day keep their approval.
- Customer app: visit shows "Waiting for confirmation"; no app change needed for it to work.

## Edge cases
- Double tap, or tap after approval: one state change, one alert; the reply names the confirmed date.
- Tap on an old message for a finished visit: "already done" reply, no state change.
- One phone with several visits due: the tap doesn't say which one. The task lists them all and staff choose on the call.
- Two staff approve together: row lock, second sees who approved.
- Technician busy or on leave: same warning as now, nothing half saved.

## Acceptance criteria
- AC1: no tap: task stays open in the office queue and carries over.
- AC2: tap: call ready, no date changed, no technician assigned.
- AC3: approve sets date, time and technician together or not at all; the same task moves to the technician.
- AC4: no path assigns a technician to an unconfirmed AMC or warranty visit except approval or a manual assignment.
- AC5: repeated taps create nothing new. AC6: other job types assign as before.
