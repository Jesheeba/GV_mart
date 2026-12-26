# Service ledger, AMC and warranty (feature 1)

## Purpose
Every AMC or warranty visit promised at sale stays on record with its original date, actual date, delay and reasons, whatever happens to the job ticket. Today the promise lives only in `service_tickets` / `appointments`: a reschedule overwrites the date, a deleted ticket removes the visit (both live contracts have 0 visits left).

## Architecture
### Data model
`service_commitments`, one row per promised visit
- `id, org_id, contract_id` or `warranty_id` (exactly one), `visit_no`; unique per contract and per warranty
- `covered_by_commitment_id` null: a warranty visit served by the AMC visit of the same product (D7). Paired when both are for the same customer and product and fall within 15 days; one job, completing it completes both rows; both show "AMC + Warranty". Two warranties on one product are two units: only one pairs, the other keeps its own visit
- `original_due_date date not null`: never changes (trigger refuses, every role)
- `current_due_date date`: moves on reschedule
- `ticket_id` null, `on delete set null`: the job currently serving it
- `status`: `pending | completed | cancelled | not_scheduled`
- `actual_service_date date` null, `completed_at`
- Variance is derived, never stored: actual - original due, in days. Negative = early, 0 = on time, positive = late. A pending past visit counts to today.
- `booking_status`, `booking_requested_at`, `confirmed_at`, `confirmed_by`: see [amc-booking-gate](amc-booking-gate.md)

`service_commitment_delays`, append-only (no update/delete, same trigger as the other append-only logs)
- `commitment_id, from_date, to_date, reason, source (staff | technician | customer | carry_over | system), actor_id, created_at`

RLS: select for staff in the org; no direct client writes. EXECUTE revoked from anon on every new function.

### State machine
- `pending -> pending` reschedule: `current_due_date` moves, one delay row added
- `pending -> completed` ticket completed: actual date = completed visit's IST date
- `pending -> cancelled` warranty voided, contract cancelled (existing `cancel_amc_contract`), or ops cancel the visit with a reason
- `not_scheduled`: back-dated sale; visit was already past at sale (today only an array on the contract)
- Ticket deleted: row stays `pending` with `ticket_id` null and shows "No job". Overdue is derived: `pending` and `current_due_date < today`.
- Expiry and renewal change nothing here.

### Interfaces
- Triggers on `appointments` (insert, `scheduled_at`) and `service_tickets` (`status`, delete) feed the ledger. Covers all sale paths (Sell AMC, New Sale, on-site, customer app) without re-issuing them.
- `reschedule_amc_visit(p_commitment_id, p_new_date, p_reason)`: ops staff or the assigned technician; both fields required; `p_new_date >= today`.
- `create_amc_visit_job(p_commitment_id)`: ops only; new ticket + appointment for a pending visit with no job. Refused if a live job exists.
- `get_amc_service_history(p_contract_id)` returns profile + ledger; `search_amc_customers(p_term)` by name or mobile, max 20.
- Direct `appointments.scheduled_at` update on an AMC visit by a signed-in user: refused with "give a reason". Service-role and definer paths are recorded (`customer_whatsapp` or `system`).

### Backfill (in the migration)
From existing AMC tickets. Contracts with no tickets get their schedule computed with the sale rule (`_amc_visit_date`), visits `pending`, no job created.

## Impact map
- `service_tickets`, `appointments`: new triggers. Risk: a ledger error blocking a sale or completion, so ledger errors are caught and raised as an ops alert, not swallowed.
- `updateAppointmentSchedule` (`src/services/service.ts`) and its screens: AMC visits must use the new RPC.
- Pass job, technician issues, end-of-day release, WhatsApp "Change date": move visits server-side; must still work.
- `delete_service_ticket`: refuses a job that serves an open commitment; staff cancel it with a reason instead. `cancel_amc_contract`: unchanged, ledger follows.
- `create_sale` warranty visits: covered by the same triggers, no re-issue.
- Installed Android builds: no AMC sale or completion call changes. A direct reschedule from an old build would be refused; check callers before apply.

## Edge cases
- Two completions of one ticket (offline replay): first actual date wins.
- Completed ticket reopened: back to `pending`, actual date cleared, delay log kept.
- Early service shows as days early. Moving a visit earlier is logged too.
- Same-date save: no delay row. Two staff rescheduling at once: row lock, both logged in order.
- `visit_no` missing (some sale paths don't set it): next number in the contract, by date.

## Acceptance criteria
- AC1: each of the 4 sale paths creates one row per promised visit with the right original date.
- AC2: `original_due_date` cannot be changed by any role.
- AC3: rescheduling needs a reason and a date; history keeps every step.
- AC4: completing a job fills actual date and delay; the WhatsApp and system moves are logged.
- AC5: a direct database delete of a ticket, expiry and renewal keep the pending row.
- AC6: staff of another organisation, customers and anon cannot read or write it.
- AC7: backfill gives each live contract and warranty its full schedule, and re-running adds none.
- AC8: warranty visits behave the same in AC1-AC6.
