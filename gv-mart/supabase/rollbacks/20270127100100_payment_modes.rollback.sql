-- ROLLBACK for 20270127100100_payment_modes.sql. Restores record_additional_payment (live md5 9890129780… was saved with
-- CRLF line endings; this restores the identical body with LF, md5 ef274dbf… = live with CR removed), drops the
-- checks, cheque table/triggers/RPCs and payments.payment_description. Bills already paid by card/cheque keep their
-- method; the enum values (20270127100000) stay (Postgres can't drop them). Cheque tasks already created stay.
begin;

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

  insert into public.payments (org_id, invoice_id, amount, payment_method, payment_status, confirmed_by)
  values (p_org_id, p_invoice_id, p_amount, p_payment_method, 'paid', auth.uid());

  return v_invoice;
end;
$function$;

drop function if exists public.mark_cheque_bounced(uuid, text, date);
drop function if exists public.mark_cheque_cleared(uuid);
drop trigger if exists zz_payment_cheque_taken on public.payments;
drop function if exists public._trg_payment_cheque_taken();
drop trigger if exists zz_invoice_cheque_taken on public.invoices;
drop function if exists public._trg_invoice_cheque_taken();
drop function if exists public._open_cheque_clearance(uuid, uuid, uuid, numeric, text, text, uuid);
drop table if exists public.cheque_clearances;
drop trigger if exists aa_payment_row_details on public.payments;
drop function if exists public._trg_payment_row_details();
drop trigger if exists aa_invoice_payment_details on public.invoices;
drop function if exists public._trg_invoice_payment_details();
drop function if exists public._check_payment_details(text, text, text);
alter table public.payments drop column if exists payment_description;

notify pgrst, 'reload schema';

commit;
