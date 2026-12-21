-- Rollback for 20270223100000_sales_kpi_cards: drops the 3 new objects (targets set by master are lost).
begin;
drop function if exists public.report_sales_kpi(date, date);
drop function if exists public.set_sales_target(date, numeric, text);
drop table if exists public.sales_targets;
delete from supabase_migrations.schema_migrations where version = '20270223100000';
commit;
