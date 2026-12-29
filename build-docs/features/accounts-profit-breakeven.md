# Revenue split, profit and break-even

**Purpose:** what each side earns, and the revenue needed not to lose money.

## Architecture
- One new read-only function `report_accounts(from, to)`, master only. Every Accounts screen reads it, so screens cannot disagree.
- Revenue without GST from `_report_invoice_base` (returns and test customers handled). Sales = product + counter spares. Service = service bills + AMC + rental (A2). Each bill lands in one class only.
- Direct cost = cost of items sold (`_sales_mgmt_lines`) + gifts + direct expenses.
- Gross profit = revenue - direct cost.
- Net profit = gross profit - indirect expenses - depreciation. Common costs are split by revenue share (A3). Category `purchase` is left out: stock counts when sold.
- Variable cost = items sold + gifts + variable expenses. Fixed cost = fixed expenses + depreciation.
- Contribution margin % = (revenue - variable cost) / revenue.
- **Break-even revenue = fixed cost / contribution margin %.** Shown with depreciation and without it (cash).
- For the current month, fixed cost not logged yet (rent, salary) is estimated from the last full month and marked "expected". Otherwise break-even looks easy until salaries are posted.

## Impact map
- `report_pnl` stays as it is for the owner dashboard and KPI tiles in this release. Accounts stops using it. Owner dashboard profit must then move to the new function or be relabelled "cash view", or two profits remain.
- `report_sales_management` net profit has no depreciation: label the difference there.

## Edge cases
- Margin zero or below: "Each sale loses money at present", not a number.
- No revenue: show fixed cost to cover and a margin from the last 3 months, marked as such.
- Bills with an item that has no cost or ₹0 cost take the cost share of that source's other bills. The screen says how much cost is estimated. If a source has no costed bill at all, its cost stays 0 and the screen warns that profit is overstated. Profit and break-even use the same figure, so they always agree.
- Revenue zero on both sides: common cost split equally.
- AMC counts in full in the month it is sold, as in all other reports. This lifts that month; noted on screen.
- Salary is counted by its posted date, as today. Petrol and incentive inside a salary not posted yet are not in the running month's margin.
- Stock bills are left out by their link to the bill, whatever category was picked.
- Technician ESI/PF, food and accommodation typed for the scorecard are still not in Accounts unless logged as expenses.

## Acceptance
- Fixture 9,00,000 revenue, 5,40,000 variable, 3,00,000 fixed: margin 40%, break-even 7,50,000, achieved 120%, profit 60,000 (the figures in the owner's trial).
- Sales + Service = total, for revenue, gross and net profit, to the paisa.
- Revenue equals `report_sales_service` without GST for the same dates.
- Operations Head, sales and technician are refused by the database.
