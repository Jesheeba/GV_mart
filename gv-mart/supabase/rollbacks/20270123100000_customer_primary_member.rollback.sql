-- ROLLBACK for 20270123100000_customer_primary_member.sql.
-- Drops the rule. The backfilled rows all share the apply transaction's created_at (recorded in
-- build-docs/features/customer-primary-member.md at apply): set it below before running, or leave the rows (harmless).
begin;
drop trigger if exists zz_ensure_primary_member on public.customers;
drop function if exists public._ensure_customer_primary_member();
-- Applied 2026-12-01: backfill created_at = 2026-12-01 12:50:28.682915+00 (15,630 rows). Uncomment to remove them:
-- delete from public.customer_members where is_primary and created_at = '2026-12-01 12:50:28.682915+00'::timestamptz;
commit;
