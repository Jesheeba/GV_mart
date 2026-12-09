-- Rollback for 20270213100000_report_sales_management: the four functions are new, so dropping them restores the prior state.
begin;
drop function if exists public.report_sales_monthly_revenue(date, integer);
drop function if exists public.report_sales_category_drill(date, date, uuid);
drop function if exists public.report_sales_management(date, date);
drop function if exists public._sales_mgmt_lines(uuid, timestamptz, timestamptz);
delete from supabase_migrations.schema_migrations where version = '20270213100000';
commit;
