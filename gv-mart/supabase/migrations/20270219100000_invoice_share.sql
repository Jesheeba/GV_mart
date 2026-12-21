-- Share invoice on WhatsApp (2026-12-19, owner-approved plan, build-docs/features/invoice-share.md).
-- Customers get the bill as an attached PDF (never a link), on the customer's mobile or a number they give, only after
-- the sender confirms the customer agreed. Two ways: GV Mart's business number (template gvm_invoice_document, PDF
-- header) or the sender's own phone share sheet.
--
-- 1. invoices.pdf_path / pdf_generated_at: where the built PDF sits in the private bucket and when it was built.
-- 2. Private bucket invoice-pdfs: bills carry name/address/amount, so no public read. The invoice-share Edge Function
--    (service role) writes objects and hands Meta a short-lived signed URL for the template's document header.
-- 3. invoice_shares: one row per share (who, which number, which way, consent). Written only by the function
--    (service role); office staff can read it. consent_confirmed must be true: a share without consent can't be stored.

alter table public.invoices
  add column pdf_path text,
  add column pdf_generated_at timestamptz;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('invoice-pdfs', 'invoice-pdfs', false, 2097152, array['application/pdf'])
on conflict (id) do nothing;

create table public.invoice_shares (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations(id) on delete cascade,
  invoice_id uuid not null references public.invoices(id) on delete cascade,
  to_mobile text not null check (to_mobile ~ '^[6-9][0-9]{9}$'),
  channel text not null check (channel in ('business', 'phone')),
  consent_confirmed boolean not null check (consent_confirmed),
  shared_by uuid not null references public.profiles(id),
  outbox_id uuid references public.whatsapp_outbox(id) on delete set null,
  created_at timestamptz not null default now()
);

create index invoice_shares_invoice_idx on public.invoice_shares (invoice_id, created_at desc);
create index invoice_shares_rate_idx on public.invoice_shares (shared_by, created_at desc);

alter table public.invoice_shares enable row level security;

create policy invoice_shares_select_ops on public.invoice_shares
  for select to authenticated
  using (org_id = public.current_org_id() and public.is_ops_staff());

-- No insert/update/delete policy: only the service role (the Edge Function) writes. Project default privileges grant
-- table rights to anon/authenticated (gv-mart-default-privileges-anon-execute-leak), so revoke them explicitly.
revoke all on public.invoice_shares from anon, authenticated;
grant select on public.invoice_shares to authenticated;
