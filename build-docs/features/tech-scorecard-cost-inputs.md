# Feature 1 — Technician cost inputs (photo 1, "3-B Total Employee Cost")

## Purpose
The client's employee-cost sheet has 11 lines; the app records only 4 of them (salary, incentive, petrol, mobile). Without the rest, the cost and profit for each technician are understated.

## Architecture
| Sheet line | Source |
|---|---|
| Salary | `salaries` row for the month: base + revenue_component + bike allowance + shortfall − late − rework deductions |
| Incentive | `salaries.incentives` |
| Petrol | `salaries.petrol_amount` + `maintenance_amount` |
| Mobile | `salaries.recharge_amount` |
| Accommodation, Food, ESI/PF, Other | **new** `technician_cost_profile` (fixed, versioned) |
| Overtime ₹, Travel ₹, Rewards ₹ | **new** `technician_month_costs` (per month) |

- `technician_cost_profile(id, org_id, technician_id → technicians, effective_month date (1st of month), accommodation, food, esi_pf, other numeric(12,2) ≥0, note, created_by, created_at)`, unique(technician_id, effective_month). The amount for month M is the row with the latest effective_month ≤ M. Changing an amount from a given month leaves earlier months unchanged.
- `technician_month_costs(id, org_id, technician_id, period date (1st of month), overtime, travel, rewards numeric(12,2) ≥0, note, updated_by, updated_at)`, unique(technician_id, period).
- RLS: select for master only; no insert/update/delete policies. Writes go only through SECURITY DEFINER RPCs (house style):
  - `set_technician_cost_profile(p_technician_id, p_effective_month, p_accommodation, p_food, p_esi_pf, p_other, p_note)` — upsert.
  - `set_technician_month_costs(p_technician_id, p_period, p_overtime, p_travel, p_rewards, p_note)` — upsert.
  - Both are master-only and same-org checked. The date is normalised to the 1st of the month. Each change goes to the audit trigger.
- Helper `_technician_employee_cost(org, tech, period) returns jsonb`: all 11 lines, the total, and `payroll_computed bool`. It only reads tables and never calls `compute_salary`.
- UI: Technician detail → new "Costs" tab (master only).
  - A "Fixed monthly" form with an "effective from" month picker, plus a history list.
  - A month picker with Overtime / Travel / Rewards inputs.
  - A read-only 11-line breakdown with the total, laid out like photo 1.
- Service functions in `src/services/techniciansAdmin.ts`; zod validation in `src/lib/validation/`.

## Impact map
- `technicians`, `salaries`: read only. Payroll and `compute_salary` are unchanged, so pay is unaffected.
- `TechnicianDetailPage.tsx`: adds one tab. It shares the tab bar with the KPIs tab.
- `types/database.ts`: hand-patched with the 2 tables and 2 RPCs.
- Audit: add the audit trigger to both tables, following `technician_tiers`.
- Grants: the project auto-grants EXECUTE to anon, so the migration must `revoke … from public, anon` on every new function.
- `test-customer-guard.manifest.json`: the helper name doesn't match the guard regex. Check this during the build.

## Edge cases
- No profile row → the fixed items are ₹0 and the screen shows "not set".
- No salaries row for the month → the payroll lines are ₹0, `payroll_computed=false`, and a warning is shown.
- Negative or non-numeric input → zod rejects it, and the DB check constraint is the backstop.
- Two masters editing at once → the upsert is last-write-wins on the unique key, and both edits are audited.
- A technician who is inactive or a test technician can still be edited, but is excluded from the report (feature 3).
- An effective month in the future is allowed; it applies from that month.

## Acceptance criteria
1. A master sets Food ₹2,500 from Dec 2026 → Dec and Jan show 2,500 and Nov shows 0.
2. Changing Food to ₹3,000 from Feb 2027 leaves Dec and Jan at 2,500.
3. Overtime ₹1,000 for Dec appears only in Dec.
4. A non-master calling either RPC, or selecting from either table, is refused or gets 0 rows.
5. A negative amount is rejected by both the UI and the DB.
6. The breakdown total equals the sum of the 11 lines. With payroll computed, it equals `salaries.net` + the fixed items + the month items.
7. `anon` has no EXECUTE on the new functions.
