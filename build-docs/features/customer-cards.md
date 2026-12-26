# Feature: Customer working cards (Customer Management Phase 1)

Source: owner spec "GV Mart Customer Management upgrade", Part A, approved 2026-12-21 with the Section 0 defaults. Branch `feat/customer-management`.
Status: migration 20270223100000 APPLIED LIVE 2026-12-21; merged to main.

## Purpose
Admin → Customers quick cards become the staff "working dashboard". Each card is an actionable customer list. Today the counts and lists disagree: test and archived customers are handled differently, and "Has AMC" counts expired contracts. The lists also collect IDs in the browser, which breaks once a set is about 15k customers (the URL gets too long for `.in("id", …)`).

## Cards (Phase 1: 10 cards; Phase 4 adds Paid Service Due, so 11)
Base set: the org's customers with `is_test = false`, `archived_at is null`, and created on or before the as-of date. As-of = today in IST.

| Key | Label | Rule |
|---|---|---|
| total | Total Customers | the base set |
| activeAmc | Active AMC | ≥1 AMC (not cancelled) with start ≤ today ≤ expiry |
| amcRenewalDue | AMC Renewal Due | an active AMC ending within `settings.amc_book_window_days` (the existing "due soon" window, default 15), with no later AMC for the same product |
| inactive | Inactive Customers | no qualifying activity in the last `settings.customer_inactive_months` (new, default 12) months. Activity = a non-cancelled invoice (any type) or a completed service ticket. Completion time = latest `service_visits.timer_end`, else `ticket.updated_at`. |
| appInstalled | App Installed | `source = 'customer_app'` OR `primary_profile_id` set (has an app login) |
| incompleteProfile | Incomplete Profile | `needs_review = true` (existing logic; Phase 2 adds required fields) |
| pinned / notPinned | Location Pinned | any address with lat + lng. A Pinned / Not pinned toggle sits on the card. |
| paidServiceDue | Paid Service Due | a unit's paid service is overdue or due within `settings.paid_service_due_window_days` (default 7). Rules: `features/paid-service-schedule.md` (20270317100000) |
| amcExpired | AMC Expired | an AMC for product P ended before today, and no AMC for P covers today or later |
| amcEligible | AMC Eligible | owns product P (invoice product line not on a rent invoice and not cancelled, a non-voided warranty, or an active installed product) and has never had a non-cancelled AMC for P |
| googleReview | Google Reviews Received | ≥1 current (not moved-out) family member with `google_review_stars` set |

Assumptions: every product counts as serviceable (until Phase 4 adds per-category service intervals). Cancelled AMCs count as "never had". Card lists now leave out test customers, which changes the 2026-10-26 "test customers stay visible" decision. No test customers exist live today.

## Architecture
- **One rule source:** `_customer_card_facts(p_org, p_as_of)` (internal, no EXECUTE for clients) returns one row per base customer with all card flags plus `last_activity_at`. The flags are computed "as of" a date, so Phase 5 reuses the same function.
- `customer_card_counts()` returns jsonb counts for every card (staff only, via `_report_org()`).
- `customer_card_list(p_card, p_filters, p_limit, p_offset)` returns `{ total, ids }` ordered by created_at desc, id desc.
  - The card name must be on a fixed allow-list.
  - Allowed filter keys: search, addressType, area, pincode, hasWarranty. Unknown keys raise.
  - Limit 1–1000, offset ≥ 0.
- **App side:** `listCustomers` calls the list RPC, then loads only that page's rows by ID (existing select/embed) and keeps the RPC order. Counts come from `customer_card_counts`.
- **Retired from the app:** `customer_filter_counts` (the SQL function stays; migrations only add), the client-side ID helpers, the is_test count, and `computeCustomersListCount`.
- **Settings:** `customer_inactive_months` (1–60), editable on Masters → Settings.

## Impact map
- `customers.ts` (listCustomers, counts), `useCustomers.ts`, `CustomersListPage.tsx` (chips, export, stats line), `customers-list-count.ts` (deleted with its test), `types/database.ts` (settings column + 2 functions), `SettingsTab.tsx` and the masters settings type, `en.json` and `ta.json` (`customers.filters.*`, guarded by keysComplete).
- **DB:** new column on `settings` (default value; existing reads use `select *`, so no breakage) and 3 new functions. No existing function, table or trigger changes. Reads: customers, addresses, customer_members, invoices, invoice_items, service_tickets, service_visits, amc_contracts, warranties, customer_installed_products.
- **Unchanged:** customer detail, the Sales/Service/AMC/Lead flows, the other reports.
- **Export:** the CSV now pages through the RPC 200 at a time, one page after another (it used to fire every page at once).

## Edge cases
- Empty org: all counts are 0 and lists are empty.
- Customer with no address: Not pinned, and area filters don't match.
- AMC with an unknown product (`product_id` null): matched with `is not distinct from`.
- Search text containing `%`, `_` or `\`: escaped. Empty search is ignored.
- Bad card or filter key, or limit/offset out of range: the RPC raises and the UI shows the existing error/Retry.
- Non-staff caller: `_report_org()` raises. anon has no EXECUTE.
- Sale cancelled after the as-of date: still counts as activity on that date.

## Acceptance criteria
1. The six old labels are gone; the 10 Phase 1 cards are shown with counts.
2. For every card, the count equals the RPC list total, and the list shows exactly those customers (SQL test on fixtures).
3. Each flag rule above is verified on fixtures, including: activity 13 months ago → Inactive; a purchase today → Active.
4. Combining a card with search, area, type or warranty filters narrows the list, and the total stays exact.
5. A 15k-customer list pages server-side (no ID list in the URL).
6. Non-staff and anon cannot call the RPCs; the internal helper isn't executable by clients.
7. Settings shows "Inactive after (months)" and saves within 1–60.
