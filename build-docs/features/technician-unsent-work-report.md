# technician-unsent-work-report

## Purpose
- Visit work that cannot leave a technician's phone was invisible to the office (21 Dec: spares + service charges never reached the bill). Owner 2026-12-22: "fix them" (approval for the office-visibility step proposed in technician-sync-reliability).

## Architecture
- DB 20270302100000 (new function only): `report_technician_unsent_work(p_items jsonb)`, SECURITY DEFINER, technicians only (`current_technician_id`), authenticated + service_role, not anon. Resolves visit → ticket (own org only) → `#no` + customer, spare ids → names; writes one `technician_unsent_work` notification each for operation_admin + master (title "Work not reaching the office: <name>", body = every item with tries, error and, for bills, service Rs / spares x qty / spares not in inventory / payment / paid). ref_id = first ticket.
- Limits: ≤50 items (first 20 listed), body ≤4000 chars, one report per technician per 15 min, identical body not repeated within 24 h. Junk values shown as `?`, never raise.
- App (sync.ts `reportUnsentWork`, end of each flush): visit/bill kinds only (not location pings), when `stuck` or still failing 30 min after first failure; at most every 15 min; best effort (a failed report never affects the queue).
- Notifications page shows it with no UI change (generic title/body list).

## Impact map
- New function + new notification type only; no existing function, table or policy changed. sync.ts flush gains one best-effort call. test-customer-guard manifest: exempt (not a report).
- Needs a connection: a phone that never gets online still reports nothing (it can't send anything); the 30-min rule covers "online but every send fails".

## Edge cases
- Ticket from another org / unknown visit: shown as "unknown job", no lookup, no link. Phone with many jobs: first 20 listed, count says all.
- Report failing (offline): retried after 15 min.
- Spam: client 15 min + server 15 min per technician + 24 h identical-body rule.

## Acceptance criteria
- AC1 A report creates one alert each for operation_admin + master, linked to the ticket, naming technician, ticket, customer and the bill figures.
- AC2 Second report from the same technician within 15 min adds nothing.
- AC3 Non-technician callers refused.
- AC4 Another org's ticket is not looked up; nothing written to another org.
- AC5 >50 items refused; empty list writes nothing.
- AC6 Grants: authenticated + service_role, not anon.
- AC7 Junk values never raise.
- AC8 Phone reports stuck visit/bill jobs, and jobs failing 30+ min, with the bill figures; 5-min failures not reported.
- AC9 At most one report per 15 min from the phone; location pings never reported; a failed report never breaks the flush.
