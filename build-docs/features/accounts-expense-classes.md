# Expense groups and classes

**Purpose:** log a cost in seconds, and still know which business it belongs to and whether it is fixed.

## Architecture
- `expense_categories` gains `main_group`, `cost_centre` (sales / service / common), `nature` (direct / indirect), `behaviour` (fixed / variable). These are defaults for the category.
- `expenses` gains nullable `cost_centre`, `nature`, `behaviour`: set only when a person overrides the default. Read as `coalesce(expense, category)`.
- Eight fixed groups: Employee, Travel & Vehicle, Office & Admin, Rent & Utilities, Sales & Marketing, Repair & Maintenance, Professional & Financial, Other.
- Existing categories are mapped, none renamed or removed: Salary, Incentives -> Employee; Petrol, Parking -> Travel; Stationery -> Office; Rent, Electricity -> Rent & Utilities; Marketing, Ad Campaign, Video Generation -> Sales & Marketing; Other -> Other.
- New ready-made categories: Mobile, Internet & Software, Two-wheeler Maintenance, Housekeeping, Staff Welfare, Repairs, Auditor Fees, Bank Charges, Loan Interest, Insurance, Courier.
- Salary cost centre by role: technician -> Service, sales -> Sales, others -> Common.
- Posted technician salary is split when read, through `expenses.salary_id`: petrol and bike repair -> Travel, mobile -> Office, incentive -> variable, the rest -> fixed salary. Parts always add up to the posted amount; no row is rewritten.
- RPCs, master only: `update_expense`, `void_expense` (reason required).

## Impact map
- `expenses` readers (P&L, KPI tiles, sales management, service dashboard, scorecard): new columns are additive, so their totals must not move.
- `_guard_expense_category_system_locked`: must allow the class columns to change on system rows, and still refuse rename and delete.
- `create_bill_entry`, `log_salary_to_accounts`, `reopen_salary_posting`: not re-issued.
- `expenses_write_ops` lets the Operations Head write directly. Its update and delete need review, so the void trail cannot be bypassed.

## Edge cases
- Salary-linked and supplier-bill expenses cannot be edited or voided here; the message names the right screen.
- Petrol logged by hand in a month where salary already includes petrol: warn, do not block.
- Custom category with no class: Common / Indirect / Fixed, marked "Check".
- Salary row whose parts exceed the net (deductions floored at zero): reduce the salary part first, never go below zero.

## Acceptance
- An expense saves with category, amount and date only, and gets the right class.
- Changing a category default moves its expenses, except those overridden.
- Voided expenses leave every total and keep who, when and why.
- Every existing expense report returns the same totals before and after the migration.
