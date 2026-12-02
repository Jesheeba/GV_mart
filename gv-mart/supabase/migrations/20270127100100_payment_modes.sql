-- payment-modes (2026-12-02, owner). build-docs/features/payment-modes.md. Needs 20270127100000 first.
-- Card: txn_id = machine reference no., payment_description = last 4 digits. Cheque: txn_id = cheque no.,
-- payment_description = bank. Checked by triggers on invoices + payments, so every save function (create_sale,
-- sell_amc_plan(+_with_referrer, _onsite), create_rental, create_service_invoice, record_additional_payment) is covered
-- without re-issuing them. A cheque counts as paid when taken; a cheque_clearances row + "Has cheque … cleared?" task
-- (taker + master copy, due taken date + 3 days) follow; mark_cheque_cleared / mark_cheque_bounced decide it. Bounced
-- reverses the amount on the bill and opens payment follow-up tasks. record_additional_payment (live md5
-- 9890129780ea4fd0acacb9cff3fe5775, same signature) now stores the reference/description it used to drop.
begin;

alter table public.payments add column if not exists payment_description text;

-- ── what each mode needs ──────────────────────────────────────────────────────────────────────────────────────────────
create or replace function public._check_payment_details(p_method text, p_ref text, p_desc text)
returns void
language plpgsql
immutable
set search_path = public
as $$
begin
  if p_method = 'card' then
    if nullif(btrim(p_ref), '') is null then
      raise exception 'payment: card needs the machine reference number';
    end if;
    if coalesce(btrim(p_desc), '') !~ '^[0-9]{4}$' then
      raise exception 'payment: card needs the last 4 digits of the card';
    end if;
  elsif p_method = 'cheque' then
    if nullif(btrim(p_ref), '') is null then
      raise exception 'payment: cheque needs the cheque number';
    end if;
    if nullif(btrim(p_desc), '') is null then
      raise exception 'payment: cheque needs the bank name';
    end if;
  end if;
  if length(p_ref) > 60 or length(p_desc) > 120 then
    raise exception 'payment: reference (max 60) or description (max 120) is too long';
  end if;
end;
$$;
revoke all on function public._check_payment_details(text, text, text) from public, anon, authenticated;

create or replace function public._trg_invoice_payment_details()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  perform public._check_payment_details(new.payment_method::text, new.txn_id, new.payment_description);
  return new;
end;
$$;
revoke all on function public._trg_invoice_payment_details() from public, anon, authenticated;
drop trigger if exists aa_invoice_payment_details on public.invoices;
create trigger aa_invoice_payment_details
  before insert or update of payment_method, txn_id, payment_description on public.invoices
  for each row execute function public._trg_invoice_payment_details();

create or replace function public._trg_payment_row_details()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  perform public._check_payment_details(new.payment_method::text, new.gateway_reference, new.payment_description);
  return new;
end;
$$;
revoke all on function public._trg_payment_row_details() from public, anon, authenticated;
drop trigger if exists aa_payment_row_details on public.payments;
create trigger aa_payment_row_details
  before insert on public.payments
  for each row execute function public._trg_payment_row_details();

-- ── cheques waiting for the bank ──────────────────────────────────────────────────────────────────────────────────────
create table if not exists public.cheque_clearances (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references public.organizations (id) on delete cascade,
  invoice_id uuid not null references public.invoices (id) on delete cascade,
  payment_id uuid references public.payments (id) on delete cascade,
  customer_id uuid references public.customers (id) on delete set null,
  amount numeric(12, 2) not null check (amount > 0),
  cheque_no text not null,
  bank text not null,
  taken_by uuid references public.profiles (id) on delete set null,
  taken_at timestamptz not null default now(),
  status text not null default 'pending' check (status in ('pending', 'cleared', 'bounced')),
  decided_by uuid references public.profiles (id) on delete set null,
  decided_at timestamptz,
  bounce_reason text,
  created_at timestamptz not null default now(),
  constraint cheque_clearances_decided check ((status = 'pending') = (decided_at is null)),
  constraint cheque_clearances_bounce_reason check (status <> 'bounced' or nullif(btrim(bounce_reason), '') is not null)
);
create unique index if not exists cheque_clearances_payment_uidx on public.cheque_clearances (payment_id) where payment_id is not null;
create unique index if not exists cheque_clearances_invoice_initial_uidx on public.cheque_clearances (invoice_id) where payment_id is null;
create index if not exists cheque_clearances_org_status_idx on public.cheque_clearances (org_id, status);

alter table public.cheque_clearances enable row level security;
revoke all on public.cheque_clearances from public, anon, authenticated;
grant select on public.cheque_clearances to authenticated;
drop policy if exists cheque_clearances_select_staff on public.cheque_clearances;
create policy cheque_clearances_select_staff on public.cheque_clearances
  for select to authenticated
  using (org_id = public.current_org_id() and public.is_staff());

-- one cheque -> its tasks: the person who took it + the master when that person isn't a master
create or replace function public._open_cheque_clearance(
  p_org_id uuid, p_invoice_id uuid, p_payment_id uuid, p_amount numeric, p_cheque_no text, p_bank text, p_taken_by uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_id uuid;
  v_customer_id uuid;
  v_customer text;
  v_role text;
  v_master uuid;
  v_title text;
  v_due date := (now() at time zone 'Asia/Kolkata')::date + 3;
begin
  select i.customer_id, c.name into v_customer_id, v_customer
    from public.invoices i left join public.customers c on c.id = i.customer_id where i.id = p_invoice_id;
  insert into public.cheque_clearances (org_id, invoice_id, payment_id, customer_id, amount, cheque_no, bank, taken_by)
  values (p_org_id, p_invoice_id, p_payment_id, v_customer_id, p_amount, btrim(p_cheque_no), btrim(p_bank), p_taken_by)
  on conflict do nothing
  returning id into v_id;
  if v_id is null then
    return null;
  end if;

  select role::text into v_role from public.profiles where id = p_taken_by;
  if v_role is distinct from 'master' then
    select coalesce(s.default_accounts_owner_id,
             (select p.id from public.profiles p where p.org_id = p_org_id and p.role = 'master' and p.is_active order by p.created_at asc limit 1))
      into v_master from public.settings s where s.org_id = p_org_id;
  end if;
  v_title := format('Has cheque #%s (%s, %s) cleared? — %s, bill %s',
    btrim(p_cheque_no), to_char(p_amount, 'FM999999999990.00'), btrim(p_bank), coalesce(v_customer, 'customer'), upper(left(p_invoice_id::text, 8)));
  if p_taken_by is not null then
    insert into public.tasks (org_id, assignee_id, assigned_by, title, due_date, source, ref_type, ref_id)
    values (p_org_id, p_taken_by, p_taken_by, v_title, v_due, 'system', 'cheque_clearance', v_id);
  end if;
  if v_master is not null and v_master is distinct from p_taken_by then
    insert into public.tasks (org_id, assignee_id, assigned_by, title, due_date, source, ref_type, ref_id)
    values (p_org_id, v_master, coalesce(p_taken_by, v_master), v_title, v_due, 'system', 'cheque_clearance', v_id);
  end if;
  return v_id;
end;
$$;
revoke all on function public._open_cheque_clearance(uuid, uuid, uuid, numeric, text, text, uuid) from public, anon, authenticated;

-- cheque taken at billing: decided at commit, when the bill's final amount_paid is known (create_sale allocates later)
create or replace function public._trg_invoice_cheque_taken()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v public.invoices;
begin
  select * into v from public.invoices where id = new.id;
  if v.id is not null and v.payment_method::text = 'cheque' and v.amount_paid > 0 then
    perform public._open_cheque_clearance(v.org_id, v.id, null, v.amount_paid, v.txn_id, v.payment_description, coalesce(v.sold_by, auth.uid()));
  end if;
  return null;
end;
$$;
revoke all on function public._trg_invoice_cheque_taken() from public, anon, authenticated;
drop trigger if exists zz_invoice_cheque_taken on public.invoices;
create constraint trigger zz_invoice_cheque_taken
  after insert on public.invoices
  deferrable initially deferred
  for each row execute function public._trg_invoice_cheque_taken();

-- cheque taken as a later payment (record_additional_payment)
create or replace function public._trg_payment_cheque_taken()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.payment_method::text = 'cheque' and new.amount > 0 then
    perform public._open_cheque_clearance(new.org_id, new.invoice_id, new.id, new.amount, new.gateway_reference, new.payment_description,
      coalesce(new.confirmed_by, auth.uid()));
  end if;
  return null;
end;
$$;
revoke all on function public._trg_payment_cheque_taken() from public, anon, authenticated;
drop trigger if exists zz_payment_cheque_taken on public.payments;
create trigger zz_payment_cheque_taken
  after insert on public.payments
  for each row execute function public._trg_payment_cheque_taken();

-- ── decide a cheque ───────────────────────────────────────────────────────────────────────────────────────────────────
create or replace function public.mark_cheque_cleared(p_cheque_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v public.cheque_clearances;
begin
  if not public.is_sales_staff() then
    raise exception 'mark_cheque_cleared: only master or sales staff may decide a cheque';
  end if;
  select * into v from public.cheque_clearances where id = p_cheque_id and org_id = public.current_org_id() for update;
  if v.id is null then
    raise exception 'mark_cheque_cleared: cheque not found';
  end if;
  if v.status <> 'pending' then
    raise exception 'mark_cheque_cleared: this cheque is already marked %', v.status;
  end if;
  update public.cheque_clearances set status = 'cleared', decided_by = auth.uid(), decided_at = now() where id = v.id;
  update public.tasks set status = 'done', completed_at = coalesce(completed_at, now())
   where ref_type = 'cheque_clearance' and ref_id = v.id and status in ('open', 'rolled');
end;
$$;
revoke all on function public.mark_cheque_cleared(uuid) from public, anon;
grant execute on function public.mark_cheque_cleared(uuid) to authenticated;

create or replace function public.mark_cheque_bounced(p_cheque_id uuid, p_reason text, p_followup_date date)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v public.cheque_clearances;
  v_inv public.invoices;
  v_reverse numeric(12, 2);
  v_new_paid numeric(12, 2);
  v_role text;
  v_master uuid;
  v_customer text;
  v_title text;
begin
  if not public.is_sales_staff() then
    raise exception 'mark_cheque_bounced: only master or sales staff may decide a cheque';
  end if;
  if nullif(btrim(p_reason), '') is null then
    raise exception 'mark_cheque_bounced: give the reason the cheque bounced';
  end if;
  if p_followup_date is null or p_followup_date < (now() at time zone 'Asia/Kolkata')::date then
    raise exception 'mark_cheque_bounced: a follow-up date (today or later) is required';
  end if;
  select * into v from public.cheque_clearances where id = p_cheque_id and org_id = public.current_org_id() for update;
  if v.id is null then
    raise exception 'mark_cheque_bounced: cheque not found';
  end if;
  if v.status <> 'pending' then
    raise exception 'mark_cheque_bounced: this cheque is already marked %', v.status;
  end if;

  select * into v_inv from public.invoices where id = v.invoice_id for update;
  -- reverse what this cheque paid, never below zero
  v_reverse := least(v.amount, v_inv.amount_paid);
  v_new_paid := v_inv.amount_paid - v_reverse;
  update public.invoices
     set amount_paid = v_new_paid, payment_status = public._derive_payment_status(v_new_paid, total)
   where id = v_inv.id;

  update public.cheque_clearances
     set status = 'bounced', decided_by = auth.uid(), decided_at = now(), bounce_reason = btrim(p_reason)
   where id = v.id;
  update public.tasks set status = 'done', completed_at = coalesce(completed_at, now())
   where ref_type = 'cheque_clearance' and ref_id = v.id and status in ('open', 'rolled');

  -- the money is owed again: payment follow-up for whoever took the cheque (+ master), due the chosen date
  if v_inv.total - v_new_paid > 0 then
    select name into v_customer from public.customers where id = v_inv.customer_id;
    v_title := format('Collect %s from %s — bill %s (cheque #%s bounced)',
      to_char(v_inv.total - v_new_paid, 'FM999999999990.00'), coalesce(v_customer, 'customer'), upper(left(v_inv.id::text, 8)), v.cheque_no);
    if v.taken_by is not null then
      insert into public.tasks (org_id, assignee_id, assigned_by, title, due_date, source, ref_type, ref_id)
      values (v.org_id, v.taken_by, auth.uid(), v_title, p_followup_date, 'system', 'invoice_payment_followup', v_inv.id);
    end if;
    select role::text into v_role from public.profiles where id = v.taken_by;
    if v_role is distinct from 'master' then
      select coalesce(s.default_accounts_owner_id,
               (select p.id from public.profiles p where p.org_id = v.org_id and p.role = 'master' and p.is_active order by p.created_at asc limit 1))
        into v_master from public.settings s where s.org_id = v.org_id;
    end if;
    if v_master is not null and v_master is distinct from v.taken_by then
      insert into public.tasks (org_id, assignee_id, assigned_by, title, due_date, source, ref_type, ref_id)
      values (v.org_id, v_master, auth.uid(), v_title, p_followup_date, 'system', 'invoice_payment_followup', v_inv.id);
    end if;
  end if;
end;
$$;
revoke all on function public.mark_cheque_bounced(uuid, text, date) from public, anon;
grant execute on function public.mark_cheque_bounced(uuid, text, date) to authenticated;

CREATE OR REPLACE FUNCTION public.record_additional_payment(p_org_id uuid, p_invoice_id uuid, p_amount numeric, p_payment_method payment_method, p_txn_id text DEFAULT NULL::text, p_payment_description text DEFAULT NULL::text)
 RETURNS invoices
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_invoice invoices;
  v_new_amount_paid numeric(12, 2);
begin
  if not public.is_sales_staff() then
    raise exception 'record_additional_payment: only master or sales_admin may record a payment';
  end if;
  if p_org_id is distinct from public.current_org_id() then
    raise exception 'record_additional_payment: org mismatch';
  end if;
  if p_amount is null or p_amount <= 0 then
    raise exception 'record_additional_payment: amount must be positive';
  end if;
  if p_payment_method = 'transfer'
     and (nullif(p_txn_id, '') is null or nullif(p_payment_description, '') is null) then
    raise exception 'record_additional_payment: bank transfer requires a transaction ID and description';
  end if;

  select * into v_invoice from public.invoices where id = p_invoice_id and org_id = p_org_id for update;
  if v_invoice.id is null then
    raise exception 'record_additional_payment: invoice % not found in org %', p_invoice_id, p_org_id;
  end if;

  v_new_amount_paid := v_invoice.amount_paid + p_amount;
  if v_new_amount_paid > v_invoice.total then
    raise exception 'record_additional_payment: amount (%) exceeds the remaining balance of %', p_amount, v_invoice.total - v_invoice.amount_paid;
  end if;

  update public.invoices
    set amount_paid = v_new_amount_paid,
        payment_status = public._derive_payment_status(v_new_amount_paid, total)
    where id = p_invoice_id
    returning * into v_invoice;

  -- payment-modes (2026-12-02): keep the transfer ID / card ref+last 4 / cheque no.+bank of a later payment (was dropped).
  insert into public.payments (org_id, invoice_id, amount, payment_method, payment_status, confirmed_by, gateway_reference, payment_description)
  values (p_org_id, p_invoice_id, p_amount, p_payment_method, 'paid', auth.uid(), nullif(btrim(p_txn_id), ''), nullif(btrim(p_payment_description), ''));

  return v_invoice;
end;
$function$;

notify pgrst, 'reload schema';

commit;
