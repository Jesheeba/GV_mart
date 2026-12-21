# Feature: Sales KPI cards + monthly sales target (Reports → Sales Management)

Source: owner screenshot 2026-12-21 (6 cards). Branch `feat/sales-kpi-cards` off origin/main 5157d276, worktree `_local_only/worktrees/sales-kpi-cards`.

## Purpose
The owner wants one glance at this period's sales: total against target, the split by Product / Spare / AMC, and how much has been collected versus how much is still unpaid.

## Owner decisions (2026-12-21)
- Target = one **monthly total-sales target**, set by master on this tab.
- Outstanding card = unpaid balance **on bills raised in the selected period** (so Collected + Outstanding = Total Sales).
- GST: a **With GST / Without GST** toggle on the cards (owner: "need to see both").
- Placement: a new row at the top of the tab. The existing Revenue / Invoices / Avg / GP / NP cards stay, below it.

## Cards (1 per row on a phone so ₹ amounts never wrap, 2 in a narrow panel, 3 on wider screens)
| Card | Big number | Line under it |
|---|---|---|
| Total Sales | sales in period | `Target ₹X` + progress bar + `N% achieved` (orange bar, green at ≥100%) |
| Product Sales | Product pillar | `Units sold: N` |
| Spare Sales | Spare pillar (counter) | `Invoices: N` |
| AMC Sales | AMC pillar | `AMC sold: N` (one AMC bill = one contract) |
| Sales Amount Collected (green) | paid on this period's bills | `N% of sales` |
| Outstanding Amount (red) | unpaid on this period's bills | `N bills` |
- The count line sits right under the number; then the existing change line vs the Compare With period (Outstanding: a fall is green).
- Service and Rent are not cards. They are in Total Sales and in the pillar table below.

## Calculation rules
- Bill set = `_report_invoice_base`, the same bills every other report uses: test customers excluded, cancellations as negative rows in their approval month.
- With GST = bill `total`. Without GST = `total − gst` (the same number the rest of the tab shows).
- Collected = `amount_paid` as of now, on the period's bills. Outstanding = `total − amount_paid`. Without GST, both are scaled per bill by `(total − gst) ÷ total`.
- Units = Product pillar qty. Invoices / AMC sold = pillar bill counts (returns not counted).
- Target vs achieved: **Month** = that month's target, with month-to-date sales on a running month. **Year** = sum of that year's month targets, plus a note "target set for N of 12 months" if some months are unset. **Day / Week / Custom** = no target line.
- Target basis: master picks **With GST / Without GST** when setting it (dropdown, "Not set" first). Achieved % always compares like with like, whatever the toggle shows.

## Architecture
- **DB (one migration, new objects only):**
  - Table `sales_targets(org_id, month date /* 1st of month */, amount numeric > 0, gst_basis text check in ('incl','excl'), set_by, updated_at)`, unique `(org_id, month)`. RLS on, no policies, all rights revoked: read only through `report_sales_kpi`, written only through `set_sales_target`.
  - `set_sales_target(p_month date, p_amount numeric, p_basis text)`: master only. Upsert. `p_amount` null removes the target. Validates month is the 1st, amount > 0, and basis.
  - `report_sales_kpi(p_from date, p_to date) → jsonb`: totals + pillar sales incl/excl GST, units, bill counts, collected/outstanding incl/excl, and the target(s) overlapping the range. The existing `report_sales_management` is **not** redefined (avoids the parallel-session clobber).
  - EXECUTE revoked from `public, anon`; granted to `authenticated` only for the two public RPCs.
- **App:** `services/salesKpi.ts` (map + pure rules: achievedPct, yearTarget, gstPick), `useSalesKpi` hook, `SalesKpiCards.tsx` (cards + GST toggle), `SalesTargetDialog.tsx` (master: month, amount, basis). Reuses `StatCard`, `ChangeLine`, `formatRupees`, and the existing period/compare state.
- i18n keys in en + ta.

## Impact map
- `SalesManagementReportTab.tsx`: adds the card row and passes `range` / `compared`. Rest unchanged.
- `ReportTiles.StatCard`: gained optional `tone` (green/red value) and `footer` (under the number). Existing callers unchanged.
- `useReports.ts` / React Query keys: new key; the target dialog invalidates it on save.
- `_report_invoice_base`: read only. A change to it later changes these cards too (intended: same numbers as every report).
- `database.ts`: not changed (the service calls the RPCs untyped, same as salesManagement.ts; the table has no client access).
- `supabase/test-customer-guard.manifest.json`: `report_sales_kpi` exempt (reads only through `_report_invoice_base`).
- i18n `en.json` / `ta.json`: new `reports.salesMgmt.kpi.*` keys. The missing-key guard test must stay green.
- No change to: invoices, payments, Accounts outstanding, KPI tile strip, other report tabs.

## Edge cases / failure modes
- No sales in the period: cards show ₹0, and Collected % reads "—" (no divide by zero).
- No target for the month: the line reads "No target set". Master gets a "Set target" link; other staff see nothing extra.
- Target in one basis, toggle on the other: % still uses the target's basis, and the line says "(target with GST)".
- Cancellation in a period whose original bill is in an earlier period: the negative row can make Collected or Outstanding negative for that period. Shown as is with a minus sign (same rule as the rest of the tab).
- Overpaid bill (paid > total): outstanding floors at 0 per bill.
- No-GST bill (gst = 0): both modes show the same number.
- Non-master: Collected / Outstanding show "—" "master only" (same rule as today's Outstanding on this tab). Target is visible to all who can open the tab; only master can set it.
- RPC failure: card row shows the tab's existing "Couldn't load · Retry". A target save failure shows a toast and keeps the dialog open.
- Concurrency: upsert on `(org_id, month)`, so the last save wins. `updated_at` and `set_by` are shown in the dialog.
- Bad input: amount ≤ 0, non-number, or a month not on the 1st is rejected by the RPC and the form. Max amount ₹100 crore.

## Acceptance criteria
1. The 6 cards show at the top of Sales Management for every period mode. Product + Spare + Service + AMC + Rent = Total (both GST modes).
2. With GST: Collected + Outstanding = Total Sales for a period with no cross-period cancellations.
3. Without GST: Total Sales equals the existing "Revenue" card exactly.
4. Toggle switches all 6 cards. The choice is remembered for the session.
5. Month view with a target: Target, bar and % = sales ÷ target (target's basis), rounded to whole %. Year view: sum of set months + the "N of 12" note. Day/Week/Custom: no target line.
6. Master can set, change and remove a month's target. Non-master cannot (RPC rejects), and sees no Set button.
7. Change lines appear when Compare With is on, and hide when the compared period has no data.
8. tsc clean, vitest green, SQL rehearsal in a rolled-back transaction passes, phone + desktop screenshots checked in the real app shell.

## Status (2026-12-21)
- Built on `feat/sales-kpi-cards`. Migration + rollback + `supabase/tests/sales_kpi_cards.test.sql` committed. **Not applied live**: needs the owner's words. Until it is applied, the card row shows "Couldn't load · Retry" (the rest of the tab is unaffected).
