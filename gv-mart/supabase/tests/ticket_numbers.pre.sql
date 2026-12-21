-- Snapshot for ticket_numbers.test.sql. Runs after the rehearsal helpers and BEFORE the migration body:
-- trigger states + side-effect row counts, so the test can prove the backfill fired nothing and restored every trigger.
create temp table pre_trg as
  select tgname::text as tgname, tgenabled::text as tgenabled from pg_trigger
  where tgrelid = 'public.service_tickets'::regclass and not tgisinternal;
create temp table pre_counts as
  select (select count(*) from public.audit_log where table_name = 'service_tickets') as audit_n,
         (select count(*) from public.whatsapp_outbox) as outbox_n,
         (select max(updated_at) from public.service_tickets) as max_updated,
         (select count(*) from public.service_tickets) as tickets_n;
grant select on pre_trg, pre_counts to public;
