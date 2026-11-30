# Customer detail: tabs + family/review counters (2026-11-30)

## Purpose
Owner's handwritten note: customer detail page should read History · Product · Spare · Service · AMC (no Invoices tab), and show how complete the family record is (1/5) and how many family members left a Google review (2/5).

## Decisions (owner, 2026-11-30)
- Header name/address: no change (note's first line was a heading).
- Other tabs (Water, Family, Exemptions, Rentals, WhatsApp, Google link) stay, after AMC.
- Family total entered in the customer Add/Edit form AND editable in the Family tab.
- Family counter = members on record / family total. No total → "Not set".
- Google review counter = members with a logged review / family total. No total → "Not set".

## Architecture
- DB: `customers.family_size smallint null`, check `1..30`. Additive, nullable, no backfill. Migration `20270110100000_customer_family_size.sql` (+ rollback). Needs owner's named go-ahead to apply.
- Writes: direct `customers` UPDATE via new `updateCustomerFamilySize(id, n|null)` — same follow-up-write shape as `setCustomerPreferredLanguage`/`updateCustomerEmail`. Create form: follow-up write after `create_customer_with_details` (no RPC change).
- Pure helper `familyRatio(recorded, total)` → `"1/5"` or `null` (→ "Not set"); used by header chips and Family tab.
- Tabs (CustomerDetailPage):
  - History = existing merged timeline (tickets + AMC + standalone invoices).
  - Product = existing products list.
  - Spare = new `getCustomerSpares`: invoice_items with `item_type='spare'` across all the customer's invoices (incl. service-ticket bills) — name, qty, date, amount.
  - Service = timeline filtered to `kind='ticket'`.
  - AMC = timeline filtered to `kind='amc'`.
  - Invoices tab + `useCustomerInvoices` call removed from this page (service fn left; lifetime value card still shows invoice totals).
- Timeline: final merged `.slice(limit)` removed so Service/AMC filters aren't starved by other kinds (each source still capped at `limit`=20).

## Impact map
- `customers` table: new column; `guard_water_profile_edit_roles` trigger already blocks operation_admin on non-water columns — unchanged, desired.
- `types/database.ts` (hand-patched): add `family_size` to customers Row/Insert/Update.
- `services/customers.ts`: `getCustomerTimeline` (only caller: this page), new `getCustomerSpares`, `updateCustomerFamilySize`.
- `hooks/useCustomers.ts`: new `useCustomerSpares`, `useSetCustomerFamilySize` (invalidates customer query).
- `CustomerFormPage.tsx`: one number input on the people step; edit mode loads/saves it.
- `FamilyMembersPanel.tsx`: title uses family total; small inline total editor.
- i18n `en.json` + `ta.json` (parity test enforces both).
- Risk: if migration isn't applied, selecting/updating `family_size` errors → app code must ship only after apply.

## Edge cases
- Total blank → null → "Not set". 0 / negative / >30 / decimal rejected (zod + DB check).
- Total < members on record (e.g. 4 members, total 3): form rejects with message; DB can't enforce cross-table, display clamps nothing (shows 4/3) if data drifts via member adds — Family tab warns.
- Members cap stays 5; total may exceed 5 (big families) → e.g. 5/7.
- Reviews counted only for members with `google_review_stars` not null.
- Customer with no spares → empty state. Spare item whose master row was deleted → "—".
- Save failure of the follow-up write on create → toast, customer still created (same as language).

## Acceptance criteria
1. Tabs read exactly: History, Product, Spare, Service, AMC, then the existing others; no Invoices tab.
2. History shows tickets, AMC and invoices; Service only tickets; AMC only AMC events; Spare only spare line items.
3. Family total input in Add and Edit customer form; saved value shows on detail page.
4. Family tab label shows "Family (1/5 · ★ 0/5)"; "Family (Not set)" with no total. No header/History chips (owner, 2026-11-30: no duplicates).
5. Google review count (members with a logged review / total) is the ★ part of the Family tab label.
6. Family tab can set/clear the total; invalid values blocked with a message.
7. tsc, vitest (incl. i18n parity/keys) pass.
