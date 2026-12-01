-- ROLLBACK for 20270123100000_customer_primary_member.sql.
-- Drops the rule. The backfilled rows all share the apply transaction's created_at (recorded in
-- build-docs/features/customer-primary-member.md at apply): set it below before running, or leave the rows (harmless).
begin;
drop trigger if exists zz_ensure_primary_member on public.customers;
drop function if exists public._ensure_customer_primary_member();
-- delete from public.customer_members where is_primary and created_at = '<APPLY_CREATED_AT>'::timestamptz;
commit;
