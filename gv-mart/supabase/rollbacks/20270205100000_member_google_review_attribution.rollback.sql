-- Rollback for 20270205100000_member_google_review_attribution.sql. Drops the attribution columns (their data is lost).
drop trigger if exists customer_members_review_attribution on public.customer_members;
drop function if exists public.customer_members_review_attribution();
alter table public.customer_members
  drop column if exists google_review_invoice_id,
  drop column if exists google_review_logged_by;
