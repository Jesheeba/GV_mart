-- Rollback for 20270219100000_invoice_share.sql. Removes the share log, the PDF columns and the private bucket.
-- Stored PDFs in the bucket must be emptied first (Storage API or dashboard); the bucket delete fails while objects exist.
drop table if exists public.invoice_shares;
alter table public.invoices drop column if exists pdf_generated_at, drop column if exists pdf_path;
delete from storage.buckets where id = 'invoice-pdfs';
