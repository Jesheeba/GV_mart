# AMC service ledger (feature 1)

## Purpose
Every AMC visit promised at sale stays on record with its original date, actual date, delay and reasons, whatever happens to the job ticket. Today the promise lives only in `service_tickets` / `appointments`: a reschedule overwrites the date, a deleted ticket removes the visit (both live contracts have 0 visits left).

## Architecture
### Data model
`amc_service_commitments`, one row per promised visit
- `id, org_id, contract_id, visit_no`, unique `(contract_id, visit_no)`
- `original_due_date date not null`: never changes (trigger refuses, every role)
- `current_due_date date`: moves on reschedule
- `ticket_id` null, `on delete set null`: the job currently serving it
- `status`: `pending | completed | cancelled | not_scheduled`
- `actual_service_date date` null, `completed_at`
- Delay days are derived, never stored: `greatest(0, coalesce(actual_service_date, today IST) - original_due_date)`

`amc_service_delays`, append-only (no update/delete, same trigger as the other append-only logs)
- `commitment_id, from_date, to_date, reason, source (staff | technician | customer_whatsapp | system), actor_id, created_at`

RLS: select for staff in the org; no direct client writes. EXECUTE revoked from anon on every new function.

### State machine
- `pending -> pending` reschedule: `current_due_date` moves, one delay row added
- `pending -> completed` ticket completed: actual date = completed visit's IST date
- `pending -> cancelled` contract cancelled (existing `cancel_amc_contract`), or ops cancel the visit with a reason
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
- `delete_service_ticket`, `cancel_amc_contract`: unchanged, ledger follows.
- Installed Android builds: no AMC sale or completion call changes. A direct reschedule from an old build would be refused; check callers before apply.

## Edge cases
- Two completions of one ticket (offline replay): first actual date wins.
- Completed ticket reopened: back to `pending`, actual date cleared, delay log kept.
- Early service: delay 0. Rescheduled earlier: logged, delay stays 0.
- Same-date save: no delay row. Two staff rescheduling at once: row lock, both logged in order.
- `visit_no` missing (some sale paths don't set it): next number in the contract, by date.

## Acceptance criteria
- AC1: each of the 4 sale paths creates one row per promised visit with the right original date.
- AC2: `original_due_date` cannot be changed by any role.
- AC3: rescheduling needs a reason and a date; history keeps every step.
- AC4: completing a job fills actual date and delay; the WhatsApp and system moves are logged.
- AC5: deleting a ticket, expiry and renewal keep the pending row.
- AC6: staff of another organisation, customers and anon cannot read or write it.
- AC7: backfill gives both live contracts 4 rows each, and re-running adds none.
