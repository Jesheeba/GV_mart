# Feature: Customer Data form (Customer Management Phase 2)

Source: owner spec Part B, sections 1–4, plus the Part A notes (Google review requested date; Incomplete Profile from required fields). The Section 0 defaults were approved 2026-12-21. Branch `feat/customer-management`.

## Purpose
Staff capture a customer's household, water problems, products owned and water tests on a call or visit, in one phone-friendly tab. Phase 3 (suggestions, opportunities) and Phase 4 (paid service) build on this data.

## Decisions (my defaults; the owner can change them)
- The customer page "Water & household" tab becomes **Customer Data**: four sections, each saved on its own, plus the existing recommended-solution / follow-up block. The old panel's source/TDS/pH/hardness/free-text problem inputs leave the detail page, so nothing is entered twice. The New/Edit Customer form keeps its water step unchanged.
- **Who can edit:** master, sales_admin and operation_admin (the existing water-profile rule).
  - Create Problem: master + sales_admin.
  - Create Product = add a product category (the existing master, master-only by its RLS).
- **Property type / ownership** are stored on the **primary address**. Residential is shown as "Individual House", and 'apartment' is a new value. Without an address the two fields are disabled with a hint, so no blank addresses get created.
- **Drinking water source** is the existing `water_source`, which gains `both_mixed` and `both_separate`; 'other' stays for old data. **External source** is a new column (bore / corporation / both mixed / both separate).
- **Problems:**
  - A per-org master `water_problems` (kind problem | want), linked to product categories. Six rows are seeded from the spec.
  - The old free-text `household_problems` stays and is shown read-only as "Earlier notes".
  - Saving the section sets `water_problems_reviewed_at`, even when nothing is ticked.
- **Products owned:**
  - Checklist rows = active product categories.
  - Per row, an answer in `customer_product_answers`: has it; if not, needs it (budget, expected date, variant, notes).
  - Units are kept in the existing `customer_installed_products`, extended with category, brand/model, variant, purchase date, purchased from, want service and source. `product_id` and `installation_date` become nullable, because other-brand units have no GV product and may have no known date. This only relaxes constraints; no column is dropped. All existing readers need a lifetime date or spare schedules, which these units never get.
  - **GV Mart sales fill units automatically:** a trigger on `invoice_items` (product lines, not rent) adds one unit per qty. A cancelled invoice marks its units removed. Existing sale lines are backfilled. The lifecycle module (part schedules) is not triggered, so its behaviour is unchanged.
  - Variant options: Commercial RO 25/50/100/250 LPH; Multi Grade Filter Manual/Automatic.
- **Water tests:**
  - `customer_water_tests` keeps the history: TDS, pH, odour, turbidity, calcium, magnesium, total hardness, date, optional report in a private bucket `water-test-reports` under `<org_id>/…`.
  - Impossible values are rejected. A test newer than the customer's stored values is copied to `water_tds_ppm/ph/hardness`, so technician screens stay current.
  - "Want a test?" opens a task `customer_water_test_request` (one open per customer; assigned to the first master, as water follow-ups are). It closes itself when a result is saved.
  - "Latest" = newest of a staff test or a technician visit reading.
- **Incomplete Profile** = `needs_review` OR a required field missing.
  - The required list lives in `settings.customer_required_fields`, set on Masters → Settings.
  - Allowed keys: mobile, area, location, family_size, property_type, ownership, drinking_water_source, external_water_source, water_problems, products, water_test.
  - Default: mobile, area, family_size, property_type, ownership, drinking_water_source, water_problems, products.
- **Google review requested:** `customers.google_review_requested_at/_by`, set from the Customer Data tab.

## Architecture
- Migration `20270227100000_customer_data_form`. It was renumbered from 20270225100000 after parallel sessions took 225/226 live.
  - New: enum values; columns on customers, customer_installed_products and settings; tables water_problems, water_problem_solutions, customer_water_problems, customer_product_answers, customer_water_tests (all org-scoped, staff SELECT RLS, writes only through definer RPCs, audited by `audit_master_change`); storage bucket and policies; partial unique task index; sale-unit triggers and backfill.
  - Re-issued: `guard_water_profile_edit_roles` (adds the new staff-only columns) and `_customer_card_facts` (required fields). Both are md5-pinned against the live bodies.
- **RPCs** (security definer, role and org checked, audit rows written):
  - Read: `get_customer_data`.
  - Write: `save_customer_household`, `set_customer_water_problems`, `create_water_problem`, `save_customer_product_answer`, `save_customer_unit`, `remove_customer_unit`, `add_customer_water_test`, `request_customer_water_test`, `set_google_review_requested`.
- **App:**
  - `services/customerData.ts` + `hooks/useCustomerData.ts`.
  - UI: `customers/data/*` (one component per section), `CustomerDataPanel`.
  - Settings: required-fields checkbox group.
  - i18n en + ta.

## Impact map
- `customers`: new columns. The guard is re-issued with them added; existing rules are unchanged (checked by test).
- `addresses.address_type` / `water_source_type` enums gain values. Every app option list and label is updated (customer form, address form, customer app address form, list filter, water summary). No SQL code branches on these values.
- `customer_installed_products`: nullable `product_id` and `installation_date`. Readers (lifecycle overview, KPI lifetime tile, customer-app product lookups) are unaffected because they key on `product_id`, a lifetime date or schedules.
- `invoice_items` insert trigger: runs inside `create_sale` and the service bills. Risk: a failure would block a sale. It is a plain insert with `on conflict do nothing` and is tested in the rehearsal through a real `create_sale` call.
- `tasks`: new ref_type and partial unique index. The Tasks page shows it like other system tasks.
- Customer cards: Incomplete Profile changes meaning. With the default list all 15,850 real customers show as incomplete, because none have family size or water problems recorded yet; the owner can shorten the list in Settings. AMC Eligible is unchanged: sale units repeat the invoice line it already counts, and staff units have no product.
- Storage: new private bucket.

## Edge cases
- Concurrent saves: each section writes only its own fields; the answer/unit upserts use unique keys.
- A sale unit's purchase data is locked (it comes from the invoice); only "want service" can be edited. Sale units can't be removed by hand, only through sale cancellation.
- "Has it = No" while units exist: refused ("remove the units first"). Needs-it details are cleared when has_it = yes.
- Customer from another org, or a role without permission: refused.
- Invalid enum or variant, negative budget, expected date in the past, test date in the future or before 2000, pH outside 0–14, and similar: refused, with a field message in the UI.
- Report upload fails: the test is not saved and the user sees the error.
- Problem names are unique per org (case-insensitive); a problem must link at least one category.

## Acceptance criteria
1. The Customer Data tab shows sections 1–4 at phone width (360 px) and desktop; each section saves on its own and survives a reload.
2. Section 1 saves family size, property type, ownership, drinking and external source; "Individual House" and "Apartment" are offered.
3. Section 2 lists the seeded problems with their solutions; ticking and saving persists; Create Problem adds a problem with categories; wants are marked as wants.
4. Section 3 shows every active category. A GV sale appears automatically as a unit (purchased from GV Mart); Yes opens the unit form; No asks "Do you need it?", and Yes opens budget / date / notes. Several units per category are allowed.
5. Section 4 keeps a history, uses units, rejects impossible values, and stores an optional report; "No result → want a test → Yes" creates exactly one open request task, which closes when a result is added.
6. Every write is in audit_log, with the actor.
7. Incomplete Profile follows the required-fields setting; card count == list (existing guarantee).
8. Sales, service bills, sale cancellation, the technician water screens and the customer app keep working (existing tests plus the rehearsal's create_sale check).

## Status (2026-12-21)
- SHIPPED 2026-12-21: migration 20270227100000 APPLIED LIVE on owner "go apply" (guarded single transaction, version registered). Postcheck: 5 tables with RLS, 10 RPCs, no anon execute, bucket private 10 MB, 6 problems per org (8 orgs), real org 10 links, 9 sale units backfilled, 1 problem backfilled, Incomplete Profile 15,850. Merged to main.
- Rehearsal (one transaction, rolled back) on the live DB: 97/97 checks pass. The rollback was exercised and restores all 5 function md5s and the table shape. The residue check is clean.
- Real org timings: facts 537 ms, counts RPC 327 ms, get_customer_data 11 ms.
- App: tsc clean; vitest `customerData.test.ts` 47/47; full suite green.
- Follow-ups, not built:
  - The New/Edit Customer form still has the old water step (source/TDS/free-text problems).
  - Technician screens are unchanged.
  - The storage bucket must be deleted in the Storage UI if the migration is ever rolled back.
