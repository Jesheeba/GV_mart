# Customer Dashboard + shared customer metrics (Customer Management Phase 5)

Status: LIVE 2026-12-26 (migration 20270322100000 applied; renumbered from 20270318100000 after a version clash with sale-date).

## Purpose
Management view of the customer base for any period (spec Part E): 14 KPI boxes, Referral Customer List and Rewards. Every number opens the customers behind it. All of it is calculated in one SQL place, so Phase 6 reports reuse the same numbers.

## Architecture
- **`_customer_metrics(org, from, to)`**: the one shared place. It returns one row per customer: the metric keys they belong to, plus their period revenue, rating sum/count and points.
  - As-of = the earlier of `to` and today (IST). The period window is 00:00 IST on `from` to the end of the as-of day.
  - Base = `_customer_card_facts(org, as_of)` (non-test, non-archived, created by the as-of date). So Total, Active/Inactive and AMC Renewal Due equal the Working Dashboard cards when the period ends today (spec note).
- **`report_customer_dashboard(from, to)`** (master only): the count per key, revenue totals, average rating and points.
- **`report_customer_dashboard_list(metric, from, to, limit, offset)`** (master only): `{total, ids}`, newest customers first. It reads the same rows, so the list total = the box count (AC2).
- **`report_customer_referrals(from, to, limit, offset)`** (master only): referrer, referred customer, date and status.
- **UI**: Reports → "Customer Dashboard" tab, shown to master only.
  - Day / Week / Month / Year / Custom (default This Month).
  - Compare With (default same period last year) with a change line on each box.
  - A box opens a dialog with a paginated customer list → customer profile.

## Metric rules (spec Part F calculation rules + Section 0 decisions)
| Key | Rule |
|---|---|
| total | base set |
| new | first non-cancelled invoice (any type) falls in the period. Legacy Optech imports (notes start "Legacy Optech") are never New (Section 0 #1) |
| active / inactive | Working Dashboard rule at the as-of date: invoice or completed service in the last `customer_inactive_months`. Active + Inactive = Total |
| transacting | ≥1 non-cancelled invoice in the period (helper key, used for Repeat) |
| repeat | transacting and had an invoice before the period |
| reactivated | existed before the period, inactive the day before it, had activity in the period, and is not New (AC11) |
| activeAtStart / retained | active the day before the period / and still active at the as-of date. Retention = retained ÷ activeAtStart |
| newRevenue / existingRevenue | customers with bills in the period, New / not New. Amount = net revenue (total − GST, cancellations negative on the approval date) via the shared `_report_invoice_base`. Existing amount = all period revenue − New, so it also includes bills with no customer, archived customers and test-excluded rows, as the sales reports do |
| rated | rated a visit in the period. Average = mean stars of those ratings |
| serviceDue | a paid service due (Phase 4 card rule) or an active AMC whose `next_service_date` ≤ as-of + `paid_service_due_window_days` |
| amcRenewalDue | Working Dashboard rule |
| crossSell | ≥1 sales opportunity open at the as-of date (open or moved to lead; not closed yet) [ASSUMED per spec] |
| escalation | at the as-of date: a ticket past its SLA still unresolved, or a rework escalation approval pending (Section 0 #12) |
| referred | customer with a referrer (staff or customer) whose referral date (else created date) is in the period |
| rewards | customer with referral-points ledger rows in the period (Section 0 #12: Rewards = the points ledger; earned and redeemed shown) |

- A % with a zero denominator shows "–". Average rating with no ratings shows "–".

## Data changes (20270322100000): functions only, no tables or columns
- New: `_customer_metrics`, `report_customer_dashboard`, `report_customer_dashboard_list`, `report_customer_referrals`. Master only (`is_master()`) on top of `_report_org()`; anon has no EXECUTE.
- Test-customer guard manifest: the three `report_*` functions are exempt, because they read only through `_customer_metrics` (base = card facts, which excludes test customers).

## Impact map
- Reads only. Reuses `_customer_card_facts`, `_paid_service_units`, `_report_invoice_base`, `customer_opportunities`, `ratings`, `referral_points`, `approvals`, tickets. Nothing existing is re-issued.
- Reports page: one new tab (master only); other tabs unchanged.
- Phase 6 reports reuse `_customer_metrics`.

## Edge cases
- A period ending in the future is cut at today. A period starting after today is refused (22023).
- from > to, a range over 10 years, an unknown metric, or limit outside 1–200: refused (22023).
- Non-master staff: refused (42501). The tab is hidden.
- Customer created inside the period with a first purchase: New, never Reactivated.
- Compared period with no data: boxes show 0 and the change line says "new" or "same" (existing ChangeLine).
- Speed: the dashboard runs facts twice (period start and as-of), about 1 s on 15,850 customers. A list page re-runs the metrics. Measured in the rehearsal.

## Deferred to Phase 6 (spec build order row 6)
- Area / Product / Customer Type / Source / Status filters, table export, and sort / show / hide columns.

## Acceptance criteria
- AC2: each box count = its list total.
- AC10: a customer with 2 ROs + 1 softener counts once in Total.
- AC11: last activity 13 months ago, then a purchase in the period → Active + Reactivated, not New.
- Total / Inactive / AMC Renewal Due for a period ending today = the Working Dashboard card counts.
- New = first invoice in the period; Legacy import first purchase → not New (Reactivated). Repeat needs an earlier invoice.
- Retention = retained ÷ active at start; zero start → "–".
- Revenue: new + existing = period net revenue (same as `_report_invoice_base` total − GST).
- Non-master refused; anon refused; bad inputs refused.
