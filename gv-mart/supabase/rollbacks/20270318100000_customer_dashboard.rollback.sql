-- Rollback for 20270318100000_customer_dashboard.sql (build-docs/features/customer-dashboard.md).
-- The migration only added functions; dropping them removes the Customer Dashboard. No data is touched.
begin;
drop function public.report_customer_referrals(date, date, integer, integer);
drop function public.report_customer_dashboard_list(text, date, date, integer, integer);
drop function public.report_customer_dashboard(date, date);
drop function public._customer_dashboard_org(date, date);
drop function public._customer_metric_keys();
drop function public._customer_metrics(uuid, date, date);
delete from supabase_migrations.schema_migrations where version = '20270318100000';
commit;
notify pgrst, 'reload schema';
