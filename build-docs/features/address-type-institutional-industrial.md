# Feature: address-type-institutional-industrial (2026-12-04)

Status: BUILT, migration NOT applied. Do not merge to main before the migration is live (picking a new type would fail on save).

## Purpose
- Owner: add **Institutional** and **Industrial** next to Residential / Commercial in Address type. Ownership (Own / Rental) unchanged.

## Architecture
- DB: `20270206100000_address_type_institutional_industrial.sql` — `alter type address_type add value` ×2. Additive; default stays `residential`; no function changes (RPCs cast `p_address->>'address_type'` to the enum, so new values pass through).
- App: one list `ADDRESS_TYPES` in `lib/validation/customer.ts`, used by both zod schemas, admin customer form, shared AddressForm (customer app + pickers). Customers list filter gets 2 options. `types/database.ts` enum hand-patched. en/ta labels in `customers.filters`, `customers.form`, `customerApp.profile.address`.

## Impact map
- Display: CustomerDetailPage, CustomerProfilePage, AddressPickerModal render `t(...${address_type})` — keys added, so no raw keys.
- Filter: `customers.ts` `.eq("address_type", …)` — works for any enum value.
- Nothing in SQL/edge functions branches on address_type values (grep checked).

## Edge cases
- App deployed before DB: save with new value → enum cast error. Hence apply first.
- Unknown value → still rejected by zod.
- Rollback: Postgres can't drop enum values; only if no row uses them, recreate the type. Treat as one-way.

## Acceptance criteria
- AC1 four types listed, old kept. AC2 both forms accept new values. AC3 en+ta labels in all 3 places. AC4 filter lists them.
