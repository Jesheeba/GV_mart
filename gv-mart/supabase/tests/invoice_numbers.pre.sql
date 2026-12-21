-- Snapshot for invoice_numbers.test.sql. Runs after the rehearsal helpers and BEFORE the migration body:
-- trigger states + side-effect row counts, so the test can prove the backfill fired nothing and restored every trigger.
create temp table pre_inv_trg as
  select tgname::text as tgname, tgenabled::text as tgenabled from pg_trigger
  where tgrelid = 'public.invoices'::regclass and not tgisinternal;
create temp table pre_inv_counts as
  select (select count(*) from public.audit_log where table_name = 'invoices') as audit_n,
         (select count(*) from public.whatsapp_outbox) as outbox_n,
         (select max(updated_at) from public.invoices) as max_updated,
         (select count(*) from public.invoices) as invoices_n,
         (select coalesce(sum(total), 0) from public.invoices) as total_sum;
grant select on pre_inv_trg, pre_inv_counts to public;
