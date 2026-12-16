# Feature 3 — `report_technician_scorecard(p_month date)`

## Purpose
One read-only RPC gives everything the Reports tab needs for a month: the five pillar data blocks (photos 1, 2, 3 and 5) and the photo-4 score for every active, non-test technician.

## Architecture
Pattern of `report_service_dashboard`:
- `stable security definer`, `search_path=public`;
- `_report_org()`;
- IST month window `[_report_ist_start(month 1st), _report_ist_start(next month 1st))`;
- excludes `is_test_customer`, `_visit_is_test` and `technicians.is_test`;
- money fields are null unless `is_master()`, with a `can_see_costs` flag;
- `revoke … from public, anon; grant execute … to authenticated`;
- added to `must_exclude` in `test-customer-guard.manifest.json`.

Returns `{month, config_missing, grade_bands, technicians: [ … ]}`. Per technician:

**P1 Attendance & work-time** (photo 2, left)
- Working days, counted as org work weekdays up to today or month end.
- Present (attendance row), leave (approved leave days), absent (working day with no row and no leave), attendance %.
- Late days (`is_late`) and late hours (`technician_late_hours`).
- On-duty hours: check-in → check-out, minus breaks. These are the "paid hours".
- Overtime hours: per day, on-duty beyond `work_end − work_start`.
- Productive hours: visit timers.
- Travel hours (estimate): `technician_km_log` km × `per_km_minutes`.
- Idle hours: on-duty − productive − travel, floored at 0.
- Productive hours %.

**P2 Call productivity** (photo 2, right)
- A call is a service ticket (not a delivery) with its call date in the month, using the service dashboard's rule. Its technician is the one on its latest appointment, or on its latest visit if there is no appointment.
- Assigned; completed, pending and cancelled, each with %; calls per day (completed ÷ present days).
- Paid, AMC, warranty and rework calls, each with %.
- Rework % = reworks where this technician is `rework_responsible_technician_id` ÷ completed.
- First-time-fix % (service dashboard rule).
- **Paid call average** = paid-call bill revenue ex-GST ÷ completed paid calls.

**P3 Employee cost** (photo 1): `_technician_employee_cost()` — 11 lines, total, `payroll_computed`. Master only.

**P4 Cost & profitability** (photo 3, left), master only
- Revenue (ex-GST) = bills on this technician's calls (service + spares) + invoices with `sold_by` = this technician, net of returns and cancellations.
- Spare cost = invoice line cost snapshot (service dashboard `li` rule), plus `missing_cost_lines`.
- Employee cost (P3 total).
- Overhead = month's overhead expenses × (technician revenue ÷ company revenue). Overhead expenses are all non-voided expenses except purchase, petrol, parking, and salaries tagged to a technician.
- Total tech cost, gross profit and net profit, each in ₹ and as % of revenue.
- Average cost per call = total tech cost ÷ completed calls.

**P5 Tech contribution** (photos 3 right and 5)
- Referral leads: leads where `owner_id` = this technician or `referred_by_user_id` = this technician's profile, created in the month.
- Converted (status won) and conversion %.
- Referral revenue in the month from customers this technician referred, split by AMC / Service / Product value. Invoices already counted in P4 (this technician's own calls and sales) are excluded, so nothing is double-counted.
- Average rating and rating count for this technician's visits in the month.
- Google reviews logged (with photo).
- Incentive from `salaries.incentives`, master only.

**Score**: 14 metric values → points (feature 2 rules) → 6 pillar points → total, grade, `points_available`.

## Impact map
- Read only. The tables it reads are attendance, leave requests, breaks, km log, service tickets, visits, appointments, invoices and invoice items, expenses, salaries, ratings, customer members, leads, customers, settings, plus the 2 new cost tables and `scorecard_metrics`.
- Nothing is written, `compute_salary` is never called, and `report_performance` is untouched.
- Must match the Service tab's definitions (call date, ex-GST, spare cost, first-time fix). A test checks that the technicians' total calls equal the Service tab's call count for the same month, apart from unassigned calls.
- Performance: one call per month for about 10 technicians, set-based CTEs and no per-technician loops. Target under 1 s on live data.

## Edge cases
- A future month is refused. The current month runs to date, and the working days stop at today.
- A technician created mid-month: working days count from their created date.
- An unassigned call is counted in no technician's figures, and the total is shown on the tab as "N unassigned calls".
- Change 2026-12-16 (owner, migration 20270217100400): "unassigned" also counts calls held by a test technician, so technicians' calls + unassigned = Service tab calls. Calls held by an inactive non-test technician stay out of the count (owner chose test technicians only).
- Zero revenue with zero cost → profitability has no data and is excluded. Zero revenue with cost → 0 points.
- Company revenue of 0 → overhead share is 0, so there is no division by zero.
- Non-master staff → money keys are removed (not null) and `can_see_costs=false`. The profitability score is still returned as points only. Reports is master-only today anyway.
- Missing `scorecard_metrics` → `config_missing=true`; the data blocks are still returned and the scores are null.

## Acceptance criteria (SQL rehearsal, rolled back, ends in `RAISE EXCEPTION 'RESULTS'`)
1. Synthetic org with 2 technicians and known data. Every P1–P5 figure matches hand-computed values.
2. A test technician and a test customer's calls are excluded.
3. The non-master result has no money keys (cost, profit, pool, paid-call average, referral money, incentive, margin/referral metric values).
4. A metric with no data (e.g. a technician with no attendance: late days, calls/day, productive %) is excluded, and the score is rescaled over the points available.
5. The sum of the technicians' overhead shares is at most the overhead pool (it equals the pool × technician revenue share of company revenue).
6. No referral invoice is counted in both P4 and P5.
7. Future month → error. Missing config → `config_missing=true`.
8. `anon` has no EXECUTE, and the guard-manifest test passes.

## As built (2026-12-15)
- Migration `20270217100200_report_technician_scorecard.sql`: `_ticket_technician`, `_technician_scorecard_rows` (internal, also feeds feature 5), `report_technician_scorecard`.
- Converted (lead conversion) = won leads; review count metric = ratings count (Google photo reviews shown separately, not scored).
- Rental bills count in referral product value. Returns lower revenue but not cost.
- Inactive and test technicians are left out of the list; feature 5 passes the technician id so their own card still works.
- Late hours count only on days marked late (a Sunday/early check-in is not lateness): found by the test fixture.
- A call belongs to the latest appointment's technician, else the latest visit's; a rework is the doing technician's call, and counts against the responsible technician's rework %.
