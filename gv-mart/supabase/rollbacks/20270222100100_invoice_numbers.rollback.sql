-- Rollback of 20270222100100_invoice_numbers. Run before the ticket numbers rollback (that one drops doc_counters).
-- Invoice numbers are lost; screens fall back to the uuid code. NOTE: once real bills were issued with these numbers,
-- rolling back breaks the GST series — only for a failed apply, not after bills went out.
drop trigger if exists invoice_no_immutable on public.invoices;
drop trigger if exists zz_invoice_assign_no on public.invoices;
drop function if exists public._invoice_no_immutable();
drop function if exists public._invoice_assign_no();
alter table public.invoices drop column if exists invoice_no;
alter table public.invoices drop constraint if exists invoices_org_fy_seq_key;
alter table public.invoices drop column if exists invoice_seq, drop column if exists invoice_fy;
delete from public.doc_counters where kind = 'invoice';
drop function if exists public._fy_label(timestamptz);
