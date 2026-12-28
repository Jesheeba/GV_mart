# AMC renewal (feature 2)

## Purpose
Track each expiring AMC to a clear result: renewed, still being followed up, or declined. Today a renewal is just a second contract with no link to the first, and nobody owns the call.

## Architecture
### Data model
- `amc_contracts.renewed_from_contract_id` (self reference, unique when set).
- `amc_renewals`, one row per contract (primary key `contract_id`):
  `org_id, status (pending | follow_up | renewed | declined), next_followup_date, last_outcome, no_answer_count, promised_amount, reason, remarks, renewed_at, created_at, updated_at`
- Follow-up history = existing `task_logs` (append-only), new kind `call`: `to_value` = result, `from_value` = reason or amount. Last follow-up is read from there, not copied.
- Task: `tasks` row `ref_type = 'amc_renewal'`, `ref_id = contract_id`. Unique index on `(org_id, ref_id)` for this ref_type, any status, so a contract gets one renewal task ever.

### The 10 task fields
| Field | Source |
|---|---|
| Customer name and mobile | customers |
| Product | products |
| Existing plan | amc_plans |
| Expiry date | amc_contracts |
| Renewal amount | same plan's current total (`planTotalOf` rule), before GST setting |
| Last follow-up | newest task log |
| Next follow-up date | amc_renewals |
| Assigned employee | tasks.assignee_id |
| Renewal status | amc_renewals |
| Remarks / reason | amc_renewals |

### State machine
- `pending -> follow_up` any call result other than renewed or declined; see [amc-call-outcomes](amc-call-outcomes.md). Next date set; original due date kept
- `follow_up -> follow_up` each further call is logged
- `pending | follow_up | declined -> renewed` any new contract for the same customer + product, from any sale path; task closes, reminders stop
- `declined -> follow_up` customer changes their mind: Reopen, with a next date
- `pending | follow_up -> declined` customer refused: reason required; task closes; contract stays in "Expired - Not Renewed"
- Online steps (`link opened`, `payment started`, `dropped off`) are kept on `amc_renewals` and do not change this status: see [amc-online-renewal](amc-online-renewal.md)
- `renewed -> follow_up` the new contract is cancelled before the old one's expiry + 30 days: task reopens

### Interfaces
- `list_amc_renewals(p_view, p_from, p_to, p_search, p_contract_id)`, `p_view`: `all | expiring_today | expiring_week | expiring_month | expired_not_renewed | renewed`
- `log_amc_renewal_followup(p_contract_id, p_outcome, note, date, time, reason, amount, person)`: assignee, ops or master
- `renew_amc_contract(p_contract_id, p_plan_id, payment and GST arguments)`: wraps `sell_amc_plan`; start = later of today and old expiry; locks the old contract so a double click cannot sell twice
- Trigger on `amc_contracts` insert links the renewal for New Sale, on-site and customer-app paths.

### View rules (IST)
- Expiring today: expiry = today. This week: today to Sunday. This month: today to month end. All exclude renewed and cancelled.
- Expired - Not Renewed: expiry < today, no renewal, not cancelled. Includes declined.
- Renewed: renewed in the chosen dates, default this month.

## Impact map
- `sell_amc_plan`: called, not changed. Technicians are not allowed to call it; their on-site sale path stays.
- `tasks`: new ref_type. Client completion of a renewal task by hand is refused; the outcome closes it.
- `customer_card_*` counts, Reports, dashboard "AMC due": read `amc_contracts`; one nullable column added, nothing they read changes.
- Second FK on `amc_contracts` points to itself, so customer/product/plan embeds stay unambiguous.

## Edge cases
- Customer has two units of one product: a new contract links to the oldest expiring un-renewed one, and only within 60 days before expiry or after it. Otherwise it is a separate AMC. An open one goes before a declined one.
- The new AMC is cancelled more than 30 days after the old expiry: the old one stays closed, reason "renewal cancelled".
- Plan was deleted or repriced: staff pick the plan; amount recalculates.
- Expired long ago: renewal starts today, not at the old expiry.
- Inactive assignee: task goes back to unassigned and alerts the Operations Head.

## Acceptance criteria
- AC1: all views return exactly the contracts in the rules above, at day and week boundaries in IST.
- AC2: renewing from each of the 4 sale paths marks renewed, closes the task and stops reminders.
- AC3: Not Renewed without a reason or next date is refused.
- AC4: declined closes the task and keeps the contract in Expired - Not Renewed.
- AC5: double submit creates one contract and one invoice.
- AC6: pending visits of the old contract are still listed after renewal.
