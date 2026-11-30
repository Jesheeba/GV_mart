-- Customer detail tabs (build-docs/features/customer-detail-tabs.md): total number of people in the
-- customer's family, entered by staff. Drives the "Family 1/5" and "Google review 2/5" counters on the
-- customer detail page. Nullable = not asked yet ("Not set"). Members on record stay capped at 5;
-- the total can be larger. Plain column: existing customers RLS + guard_water_profile_edit_roles apply.
begin;

alter table public.customers add column family_size smallint;
alter table public.customers add constraint customers_family_size_range
  check (family_size is null or family_size between 1 and 30);

comment on column public.customers.family_size is 'Total family members (staff-entered); null = not set.';

commit;
