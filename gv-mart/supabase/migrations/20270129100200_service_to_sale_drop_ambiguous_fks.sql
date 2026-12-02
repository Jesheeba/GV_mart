-- service-to-sale hotfix (2026-12-02). 20270129100100 added FKs service_tickets.replacement_invoice_id -> invoices,
-- service_tickets.replacement_lead_id -> leads and leads.source_ticket_id -> service_tickets. With service_tickets.invoice_id
-- / lead_id already there, PostgREST now sees TWO relationships between those tables and rejects un-hinted embeds such as
-- service_tickets.select("…, invoices(total)") (customer service history, customer-app booking detail) with PGRST201.
-- The three new links are bookkeeping only (the RPCs tolerate a missing row), so the FKs go; columns + index stay.
begin;
alter table public.service_tickets drop constraint if exists service_tickets_replacement_invoice_id_fkey;
alter table public.service_tickets drop constraint if exists service_tickets_replacement_lead_id_fkey;
alter table public.leads drop constraint if exists leads_source_ticket_id_fkey;
notify pgrst, 'reload schema';
commit;
