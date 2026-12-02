# F6 Test technicians kept apart from real work (2026-12-02, owner)

## Purpose
Owner: Aakash, V.A.Subash and P.Barathan are test technicians. They live in the real org (b6822905) next to Karthik and ranjan, and nothing marks them as test:
- The engine treats them as real candidates. Only their 5-minute capacity typo has kept them from getting real jobs.
- Aakash already holds a job for a customer **not** flagged test (ticket 96838702, appointment dc7fdf74, manually assigned 1 Dec), still in progress.
- Their attendance, visits, KPIs, tiers and payroll previews mix with real staff.
Customers already have `is_test` (+ `_ticket_is_test`, `_visit_is_test`, KPI exclusion). Technicians don't.

## Architecture
### DB
- `technicians.is_test boolean not null default false`. Only master can change it (guard trigger, same pattern as `_trg_customer_is_test_guard`).
- Engine rule (all candidate queries in `_auto_assign_ticket_internal`, `_auto_assign_next_ticket_to_technician`, `_next_ticket_available_for_technician`, F4 tick):
  - real ticket → only `is_test = false` technicians
  - test ticket (`_ticket_is_test`) → only `is_test = true` technicians (real technicians are never sent to fake customers)
- `assign_ticket_technician` (manual): mismatch returns `service.assign.testMismatch` unless forced (the office can still deliberately test with a real tech).
- `_visit_is_test` also true when the visit's technician is test → existing KPI/report exclusions pick it up. Payroll/incentive/tier functions skip test technicians (each read is checked in the impact list during build, not assumed).
### App
- Technician form: master-only "Test technician" switch. "TEST" badge on lists, the assign picker, the live map.
- Assign picker hides test technicians for real tickets (show all on demand).

## Data (needs "go apply")
- Set `is_test = true` for Aakash (48a3dc54), V.A.Subash (9c15bf18), P.Barathan (fc5f3f33). Capacity → 480 so they can take test jobs.
- Ticket 96838702 / appt dc7fdf74 (customer not flagged test, open visit since 1 Dec 10:45): **office decides**. If it's test work, flag the customer as test and close the job. If it's real, reassign it to Karthik.

## Impact map
- technicians (column + guard), engine (3 functions + tick), assign_ticket_technician, `_visit_is_test`, KPI/report/payroll/tier readers, TechniciansList/Detail, assign pickers, live map, i18n.

## Edge cases
- No test technician present → a test ticket stays unassigned (the normal "needs manual assignment" ops alert).
- A technician switched from test to real keeps his history flagged by visit date? No: history is recomputed on the flag. Accepted, documented.

## Status / deviations (2026-12-02 build)
- APPLIED LIVE 2026-12-02 (migration renumbered to 20270130*). Post-apply tests in TESTING.md. App not deployed yet.
- Pickers **label** test technicians (" · TEST") instead of hiding them. The server's testMismatch warning + Force reassign is the guard, which is simpler and the same for every picker.
- No master-only "unassigned" alert for test tickets: the existing ops alert is kept, so the engine change stays minimal.
- compute_salary / tier eligibility not re-issued (incentive stream owns them). Test techs still get 0 incentive and no tier progress, because every visit they make is test (`_visit_is_test`). Base salary rows still list them; the master sets base 0 or ignores them.

## Acceptance
1. A real ticket is never auto-assigned to a test tech. A test ticket is never auto-assigned to a real tech.
2. A manual mismatch is warned, and the force override works.
3. A test tech's visits are excluded from KPI tiles and the performance report.
4. Only master can flip the flag.
