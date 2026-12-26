# Customer reports (Customer Management Phase 6)

Status: BUILT on branch feat/customer-management. Migration 20270325100000 NOT applied; the rehearsal is waiting for the owner's OK.

## Purpose
These are the reports the owner approved from spec Part F: 1 Base & Growth, 2 Retention & Loyalty, 3C Value segmentation, 4A–D Segmentation & Intelligence, 6B Rating distribution and 6D Dissatisfaction. They come with the common filters, tables, export and audit. Reports 3A, 3B, 5, 6A and 6C are not built and appear nowhere (AC12).

## Architecture
- **One shared place.** `_customer_report_keys(org, from, to, filters)` takes the Phase 5 `_customer_metrics` and adds every bucket a customer falls in:
  - `inact:*` (last activity: 0–6, 6–12, 12–18, 18–24, over 24 months, none)
  - `value:0..4|none` (lifetime revenue band)
  - `own:/ownAmc:/ownDue:/ownUp:<category>`
  - `prob:/probSol:/probOpen:<problem|tds>`
  - `seg:<dim>:<value>`
  - `missing:<group>`
  - `churned`
- **Count = list.** A report number is the count of one key. Its list (`report_customer_reports_list`, which takes up to 3 keys that must all match, e.g. `seg:area:X` + `active`) pages the customers that hold the key. So the count always equals the list (AC2).
- **Helpers:**
  - `_customer_units`: active units with their category.
  - `_customer_dims`: area, type and source from the primary address and the customer; owned categories = active unit or "has it" answer; water problems.
  - `_customer_filters_check` and `_customer_filter_match`: the filters.
  - `_customer_filter_options`: the filter choices.
- **RPCs (all master only, through `_customer_dashboard_org`):**
  - `report_customer_reports`: one payload with counts, purchases, segments, units, feedback, problems, settings and filter options.
  - `report_customer_reports_list`.
  - `report_customer_new_by_month(year)`: the chart. Each bar uses the same rule as the `new` key for that month.
  - `report_customer_inactive_list`: sorts on 8 columns, server-side; up to 20,000 rows for the CSV.
  - `report_customer_feedback_list`: by stars, by reason, or all.
- **Writes (master only, audited through `_cdf_audit`):**
  - `set_customer_inactivity`: reason and next follow-up.
  - `set_rating_dissatisfaction_reason`: only for ratings of 3★ or fewer.
  - `log_customer_report_export`: writes an audit_log row with action `EXPORT`.
- **Dashboard:** the 3 dashboard RPCs are re-issued with an optional `p_filters`. The old 2-argument calls still work. They also return `filter_options`.
- **New columns:**
  - `settings.customer_value_bands numeric[]`: 4 thresholds that fall from first to last, giving 5 ranges with no gap or overlap (DB check).
  - `settings.upgrade_eligible_years` (default 5) [ASSUMED].
  - `customers.inactivity_reason`.
  - `customers.next_follow_up_date`.
  - `ratings.dissatisfaction_reason`, limited to 5 values.
- **App:**
  - Reports → **Customer Reports** tab (master only) with 5 sections. Code: `CustomerReportsTab`, `customerReportParts` (ReportTable, CustomerKeysDialog, CustomerFiltersBar, ExportButtons), `customerReportLists` (inactive list, feedback dialog), `services/customerReports.ts`.
  - `useColumnPrefs` and `ColumnPicker` gained column re-ordering (optional; other reports are unchanged).
  - Settings → Customer profile: value ranges and upgrade age.

## Rules
- Active / New / Repeat / Reactivated / Retention follow Phase 5 (customer-dashboard.md).
- Churn = active at the period start and inactive at its end, ÷ active at the start.
- Purchase frequency per year = bills in the period ÷ transacting customers × 365 ÷ days [ASSUMED].
- Lifetime revenue = `_report_invoice_base` net (excl. GST, approved returns negative) from the first bill to today. "No purchase yet" is a sixth row, so the bands add up to Total.
- Product ownership is counted per category: a customer counts once per category (AC10). Active units count units, not customers, so that cell has no list. AMC covered, service due and upgrade eligible count customers.
- Water: a problem's solution = owning a category linked in `water_problem_solutions`. High TDS = latest reading ≥ `settings.suggest_ro_tds_ppm`, with the solution being an RO category (Phase 3 rules).
- Segment by Customer type (address type), Area, Product, Water problem or Source. Branch is dropped (Section 0 decision 13). A customer with several products or problems appears in each row.
- Data completeness (current state):
  - basic = mobile + area
  - product = answers or units
  - source = drinking source
  - test = a reading + problems reviewed
  - household = family size + type + ownership
  - Overall = the average of the five.
- 6D reasons go on low ratings (Section 0 decision 15). "Reason not recorded" is shown as its own row.

## Impact map
- `_customer_metrics` is re-issued (2 more columns plus the `churned` key). The dashboard counts are unchanged; it gains one extra `churned` count.
- The dashboard RPC signatures change (drop + create with a defaulted param). PostgREST calls without `p_filters` still resolve.
- Settings save sends the new columns only when the row has them, so an app deployed before the DB doesn't break saves.
- customers and ratings get new nullable columns. Ratings still have no direct writes; only the new definer RPC writes them.
- The testCustomerGuard manifest has exemptions for the 5 new report_* RPCs.

## Edge cases
- Division by zero shows "–" (`ratio`). A key nobody holds shows 0.
- Bad filters, an unknown sort, more than 3 keys or an empty key list are refused with 22023. Non-master callers get 42501. A rating above 3★ refuses a reason.
- A period ending in the future is cut at today (as of). The chart leaves future months empty.
- If logging an export fails, nothing is downloaded or printed.

## Acceptance
AC2 (every number = its list), AC10 (per-product count), AC12 (only approved reports), every common filter, sort / show / hide / re-arrange columns, CSV + print export with filters, export and edit logging, server-side paging at 15,850 customers. Checked by the rehearsal (2026-12-26_customer_reports.*) and `customerReports.test.ts`.
