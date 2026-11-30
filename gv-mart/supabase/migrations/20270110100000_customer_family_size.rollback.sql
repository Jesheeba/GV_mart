-- Rollback of 20270110100000_customer_family_size.
begin;
alter table public.customers drop constraint if exists customers_family_size_range;
alter table public.customers drop column if exists family_size;
commit;
