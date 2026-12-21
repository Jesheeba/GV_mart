# Ticket numbers (2026-12-19, approved; built 2026-12-21)

## Purpose
Tickets are shown as `#3f9a1c7e` (first 8 chars of the uuid). Staff and customers can't say or remember it. Owner wants `#1, #2 …`.

## Architecture
### DB: `20270222100000_ticket_numbers.sql` (not applied; needs the owner's words)
- `doc_counters(org_id, kind, period, last_no, primary key (org_id, kind, period))`: RLS on, no policies, no grants to app roles. `kind` in ('ticket','invoice'); tickets use `period = ''`.
- `_next_doc_no(org, kind, period) returns int`: `insert … on conflict do update set last_no = last_no + 1 returning last_no`. The row lock makes parallel inserts wait in turn, and a rolled-back insert rolls the counter back too, so no duplicates and no gaps. Internal only: EXECUTE revoked from public/anon/authenticated.
- `service_tickets.ticket_no int`: a BEFORE INSERT trigger always sets it, ignoring any value sent in. A BEFORE UPDATE trigger refuses changes. `unique (org_id, ticket_no)`.
- Backfill: `row_number() over (partition by org_id order by created_at, id)`; counter seeded to the max per org. Then `not null`.
- The backfill UPDATE runs with the table's own triggers off (audit, WhatsApp milestones, rework guards, updated_at would otherwise fire on every old ticket); each trigger's previous enabled state is restored exactly.
- `list_my_tickets_filtered` (customer bookings) re-issued from 20260804210000: adds `ticket_no`; Booking number filter also matches `12`/`#12`. Rehearsal pins the live body md5 first.

### App
- `ticketRef(t)` helper → `#${t.ticket_no}` (old code only if the number is missing, e.g. a stale cache).
- Add `ticket_no` to the selects behind every ticket display: Service list/kanban/detail, header search, rework panel, lead "replacement for", New Sale "sale for ticket", New Complaint rework hint, system pages, customer bookings.
- Header search: `#12` or `12` → `ticket_no = 12`; the 8-char code still matches as today.
- `database.ts` (hand-maintained) gets the column.

### WhatsApp
- `wa-event-context.ts` `ticket_ref`/`complaint_number` and `wa-scheduled-tasks` `ticket_ref` → the ticket number. Template wording unchanged; check each live template that uses the variable reads well with `12` (e.g. "Ticket #12").

## Impact map
- `service_tickets`: new column + 2 triggers. Every insert path (≈15 definer functions, WhatsApp bot wrappers) gets a number with no change to them. Risk: a function that inserts many tickets in one statement. The trigger is per row, so it works.
- `purge_test_organisation`: counters must be deleted with the org (FK `on delete cascade`).
- Offline technician app: does not create tickets → unaffected.
- Reports/exports showing ticket ids: check and switch to `#n` where shown to people.

## Edge cases
- A transaction that creates a ticket and an invoice in opposite orders to another could deadlock on the two counter rows; Postgres aborts one and it can be retried. Rare at this volume.
- WhatsApp bot `wa_get_service_ticket_status` (AI answer layer, off since the zero-AI pivot) still matches the uuid prefix; not changed.
- Two tickets created in the same instant → the second waits on the counter row; numbers 7 and 8, never both 7.
- Insert fails after the number is taken → whole transaction rolls back, counter too → no gap.
- Deleted ticket → its number is not reused (gap is fine for tickets).
- Number sent by a client in the insert is overwritten; update of `ticket_no` is refused.
- Separate businesses (orgs) each start at 1.

## Acceptance criteria
- AC1 New ticket from each path (admin complaint, WhatsApp bot, AMC visit, rework) gets the next number.
- AC2 Existing tickets numbered 1…N per org in creation order; no duplicates; column not null.
- AC3 Parallel inserts never duplicate; a rolled-back insert leaves no gap.
- AC4 `ticket_no` can't be set or changed by insert/update.
- AC5 App roles can't read/write `doc_counters` or call `_next_doc_no`.
- AC6 Every listed screen shows `#n`; search by `n`, `#n` and the old code finds the ticket.
- AC7 WhatsApp ticket ref shows the number.
