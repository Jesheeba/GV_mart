# Fixed assets

**Purpose:** ₹6,00,000 interior used for 5 years = ₹10,000 a month in profit and break-even, not one bad month.

## Architecture
- Table `fixed_assets`: category, name, purchase_date, in_use_date, cost, life_months, residual_value, cost_centre, bill_path, note, disposed_on, disposal_amount, disposal_reason, created_by. Master-only RLS, audit trigger.
- Categories: Interior, Furniture, Computers & Laptops, Printers & Office Equipment, CCTV & Security, Electrical, Name Board, Vehicles, Tools.
- Monthly depreciation = (cost - residual) / life_months, straight line, whole months from the month of `in_use_date`. Rounding is spread so the months always add up exactly.
- `_asset_depreciation(org, from, to)` calculates on read. No monthly job, no stored rows.
- Private storage bucket for bills, using the existing bill-photo pattern.
- RPC `convert_expense_to_asset`: voids the expense and creates the asset in one transaction, so the cost is never in both.

## Impact map
- `accounts-profit-breakeven` reads depreciation. `accounts-cash-flow` reads the purchase as cash out.
- `purge_test_organisation`: the new table must cascade.
- Technician tools issued from stock are not assets here (already a stock cost).

## Edge cases
- Residual above cost, life of 0, or in-use before purchase: refused by the database and the form.
- Part-month ranges: depreciation by days, so a week does not carry a full month.
- Sold or scrapped: depreciation stops after that month; difference from book value shows as gain or loss.
- Already bought years ago: enter the original date; book value comes out right.
- Life suggestions are only suggestions; the auditor's figure wins.

## Acceptance
- 6,00,000 / 60 months / 0 residual = 10,000 a month, 1,20,000 a year, book value 0 after 60 months.
- Sum of all months equals cost minus residual exactly.
- Converting an expense leaves total recorded spending unchanged.
